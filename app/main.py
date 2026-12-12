"""Immich Darkroom - web app for developing / editing photos stored in Immich."""
from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import math
import os
import shutil
import struct
import subprocess
import tempfile
import threading
import time
import uuid
from collections import OrderedDict
from datetime import datetime, timedelta, timezone
from pathlib import Path

import numpy as np
from fastapi import Body, FastAPI, HTTPException, Request
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from starlette.background import BackgroundTask
from starlette.concurrency import run_in_threadpool

from . import engine as E
from . import lens as LZ
from . import merge as MG
from . import denoise as DN
from . import depth as DP
from .auth import Auth, safe_next, slow_fail
from .cleanup import Cleanup
from .geotag import DawarichError, Geotagger
from .immich import Immich, ImmichError, from_env

log = logging.getLogger("darkroom")
logging.basicConfig(level=os.environ.get("LOG_LEVEL", "INFO"))

DATA = Path(os.environ.get("DATA_DIR", "/data"))
PROXY_SIZE = int(os.environ.get("PROXY_SIZE", "2048"))
CACHE_MB = int(os.environ.get("CACHE_MB", "2000"))
PROXY_CACHE_MB = int(os.environ.get("PROXY_CACHE_MB", "1500"))  # ready previews (~5-12 MB each)
MEM_IMAGES = int(os.environ.get("MEM_IMAGES", "2"))
APP_PASSWORD = os.environ.get("APP_PASSWORD", "")
META_KEY = "darkroom"
STATIC = Path(__file__).resolve().parent.parent / "static"


def _app_version() -> str:
    """Fingerprint of the shipped code: changes with every new image."""
    h = hashlib.sha256()
    root = Path(__file__).resolve().parent.parent
    for f in sorted([*STATIC.rglob("*"), *(root / "app").glob("*.py")]):
        if f.is_file():
            h.update(str(f.relative_to(root)).encode())
            h.update(f.read_bytes())
    return h.hexdigest()[:12]


APP_VERSION = os.environ.get("APP_VERSION") or _app_version()

(DATA / "originals").mkdir(parents=True, exist_ok=True)
(DATA / "drafts").mkdir(parents=True, exist_ok=True)
(DATA / "proxies").mkdir(parents=True, exist_ok=True)
(DATA / "depth").mkdir(parents=True, exist_ok=True)

app = FastAPI(title="Immich Darkroom")
app.add_middleware(GZipMiddleware, minimum_size=1024, compresslevel=4)
immich: Immich | None = None


@app.on_event("startup")
async def _startup():
    global immich
    immich = from_env()
    geotag.start()


@app.on_event("shutdown")
async def _shutdown():
    if immich:
        await immich.close()
    if geotag.dawarich:
        await geotag.dawarich.close()


# ------------------------------------------------------------------ auth
auth = Auth(APP_PASSWORD, DATA, float(os.environ.get("SESSION_DAYS", "30") or 30), os.environ.get("APP_USERNAME", ""))
if auth.enabled and not auth.username:
    log.warning("APP_USERNAME ist nicht gesetzt – empfohlen: Benutzername zusätzlich zum Passwort")
if not auth.enabled:
    log.warning("APP_PASSWORD ist nicht gesetzt - die App ist ohne Anmeldung erreichbar")


@app.middleware("http")
async def auth_guard(request: Request, call_next):
    stop = await auth.guard(request)
    if stop is not None:
        return stop
    try:
        resp = await call_next(request)
    except ImmichError as e:
        return JSONResponse({"error": str(e)}, status_code=502 if e.status >= 500 else e.status)
    # App code must never be served stale from a browser or proxy cache:
    # revalidate every time (cheap 304 thanks to ETag). Icons may be cached.
    path = request.url.path
    if path.startswith("/static/") and not path.startswith("/static/icons/"):
        resp.headers["Cache-Control"] = "no-cache"
    return resp


@app.get("/login")
async def login_form(next: str = "/"):
    if not auth.enabled:
        return RedirectResponse("/", status_code=303)
    return auth.login_page(safe_next(next))


@app.post("/login")
async def login(request: Request):
    if not auth.enabled:
        return RedirectResponse("/", status_code=303)
    form = await request.form()
    nxt = safe_next(str(form.get("next") or "/"))
    cid = auth.client_id(request)
    wait = auth.locked(cid)
    if wait:
        log.warning("login locked for %s (%ss)", cid, wait)
        return auth.login_page(nxt, f"Zu viele Fehlversuche. Bitte in {max(1, wait // 60)} Minuten erneut versuchen.", 429)
    if not auth.check(str(form.get("username") or ""), str(form.get("password") or "")):
        auth.fail(cid)
        log.warning("failed login from %s", cid)
        await slow_fail()
        return auth.login_page(nxt, "Benutzername oder Passwort falsch." if auth.username else "Falsches Passwort.", 401)
    auth.succeed(cid)
    resp = RedirectResponse(nxt, status_code=303)
    auth.set_cookie(resp, request, remember=form.get("remember") == "1")
    return resp


@app.post("/api/logout")
async def logout():
    resp = JSONResponse({"ok": True})
    auth.clear_cookie(resp)
    return resp


@app.exception_handler(ImmichError)
async def _immich_error(_req, e: ImmichError):
    return JSONResponse({"error": str(e)}, status_code=502 if e.status >= 500 else e.status)


# ------------------------------------------------------------------ image cache
class Loaded:
    def __init__(self, asset: dict, dec: E.Decoded):
        self.asset = asset
        self.img = dec.img
        self.mode = dec.mode
        self._maps = None
        self._proxy: dict[int, bytes] = {}
        self.lock = asyncio.Lock()
        self._depth = None
        self._lb = None
        self._dlock = threading.Lock()

    @property
    def maps(self):
        if self._maps is None:
            self._maps = E.blur_maps(self.img)
        return self._maps

    def lens_profile(self, recipe: dict, lens_id: str | None = None) -> dict | None:
        """lensfun correction grids for this photo, if the recipe uses them."""
        ln = (recipe or {}).get("lens") or {}
        if not ln.get("profile") and lens_id is None:
            return None
        H, W = self.img.shape[:2]
        return LZ.profile(self.asset.get("exifInfo") or {}, W, H, lens_id or ln.get("lensId"))

    def depth(self) -> np.ndarray:
        """depth map for the lens blur (computed once, kept on disk)"""
        with self._dlock:
            if self._depth is None:
                H, W = self.img.shape[:2]
                lw, lh = DP.lb_size(W, H)
                p = _depth_path(self.asset)
                d = DP.decode(p.read_bytes()) if p.exists() else None
                if d is None or d.shape != (lh, lw):
                    d = DP.estimate(self.img)
                    tmp = p.with_suffix(".tmp")
                    tmp.write_bytes(DP.encode(d))
                    tmp.replace(p)
                self._depth = d
            return self._depth

    def lens_blur(self, recipe: dict) -> np.ndarray | None:
        """blur layer for the recipe's lens blur (None when off / no model)"""
        if not E.lens_blur_on(recipe) or not DP.info()["available"]:
            return None
        lb = recipe["lensBlur"]
        key = (lb["amount"], lb["focus"], lb["range"], lb.get("boost", 0))
        d = self.depth()
        with self._dlock:
            if self._lb and self._lb[0] == key:
                return self._lb[1]
        lay = E.lens_blur_layer(self.img, d, recipe)
        with self._dlock:
            self._lb = (key, lay)
        return lay

    def proxy_payload(self, size: int = PROXY_SIZE) -> bytes:
        if size not in self._proxy:
            H, W = self.img.shape[:2]
            self._proxy[size] = build_proxy(self.img, self.mode, W, H, size)
        return self._proxy[size]


def _pack_plane(a: np.ndarray, ch: int) -> bytes:
    """float16 plane -> row-wise delta (per channel) -> high bytes, low bytes.
    Neighbouring pixels are similar, so this compresses far better."""
    u = np.ascontiguousarray(a, np.float16).view(np.uint16).reshape(a.shape[0], -1)
    d = u.copy()
    d[:, ch:] -= u[:, :-ch]
    by = d.reshape(-1).view(np.uint8).reshape(-1, 2)
    return by[:, 1].tobytes() + by[:, 0].tobytes()


def build_proxy(img: np.ndarray, mode: str, full_w: int, full_h: int, size: int) -> bytes:
    """Preview payload for the browser (format DRK2, gzip-compressed):
    linear RGB + blur maps as float16, delta + byte-split encoded."""
    import cv2
    import zlib

    p = E.resize_long(img, size)
    m = E.blur_maps(p)
    h, w = p.shape[:2]
    qw, qh = max(1, math.ceil(w / 4)), max(1, math.ceil(h / 4))
    c = cv2.resize(m["c"], (qw, qh), interpolation=cv2.INTER_AREA)
    b = cv2.resize(m["b"], (qw, qh), interpolation=cv2.INTER_AREA)
    parts = [_pack_plane(p, 3), _pack_plane(m["t"], 1), _pack_plane(c, 1), _pack_plane(b, 1)]
    header = {"w": w, "h": h, "qw": qw, "qh": qh, "mode": mode, "fullW": full_w, "fullH": full_h, "enc": "delta-split"}
    offs, pos = {}, 0
    for name, part in zip(("rgb", "t", "c", "b"), parts):
        offs[name] = pos
        pos += len(part)
    header["offsets"] = offs
    hj = json.dumps(header).encode()
    hj += b" " * ((-len(hj) - 8) % 4)
    body = b"DRK2" + struct.pack("<I", len(hj)) + hj + b"".join(parts)
    co = zlib.compressobj(3, zlib.DEFLATED, 31)  # gzip container -> browser decompresses
    return co.compress(body) + co.flush()


def _depth_path(asset: dict) -> Path:
    key = asset.get("checksum") or asset["id"]
    name = hashlib.sha1(f"{key}:depth:1".encode()).hexdigest()[:12]
    return DATA / "depth" / f"{asset['id']}-{name}.png"


def _proxy_cache_path(asset: dict, size: int) -> Path:
    key = asset.get("checksum") or asset["id"]
    name = hashlib.sha1(f"{key}:{size}:2".encode()).hexdigest()[:16]
    return DATA / "proxies" / f"{asset['id']}-{name}.drk"


_proxy_locks: dict[str, asyncio.Lock] = {}


async def proxy_bytes(asset_id: str, size: int) -> bytes:
    """Preview payload: disk cache -> photo in memory -> fast preview decode."""
    if asset_id in _mem:
        ld = _mem[asset_id]
        path = _proxy_cache_path(ld.asset, size)
        if path.exists():
            os.utime(path)
            return path.read_bytes()
        data = await run_in_threadpool(ld.proxy_payload, size)
        _write_proxy(path, data)
        return data
    asset = await immich.asset(asset_id)
    if asset.get("type") != "IMAGE":
        raise HTTPException(400, "Nur Fotos können bearbeitet werden")
    path = _proxy_cache_path(asset, size)
    async with _proxy_locks.setdefault(f"{asset_id}:{size}", asyncio.Lock()):
        if path.exists():
            os.utime(path)
            return path.read_bytes()
        raw = await original_bytes(asset)
        t = time.time()

        def work():
            dec, fw, fh = E.decode_preview(raw, asset.get("originalFileName", ""), size)
            return build_proxy(dec.img, dec.mode, fw, fh, size), dec.mode

        data, mode = await run_in_threadpool(work)
        log.info("preview %s (%s) in %.1fs, %d KB", asset_id, mode, time.time() - t, len(data) // 1024)
        _write_proxy(path, data)
        return data


def _write_proxy(path: Path, data: bytes):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".part")
    tmp.write_bytes(data)
    tmp.replace(path)
    _trim_dir(DATA / "proxies", PROXY_CACHE_MB)


_mem: "OrderedDict[str, Loaded]" = OrderedDict()
_loading: dict[str, asyncio.Lock] = {}


def _orig_path(asset: dict) -> Path:
    ext = asset.get("originalFileName", "x.bin").rsplit(".", 1)[-1].lower()[:8]
    key = asset.get("checksum") or asset["id"]
    name = hashlib.sha1(key.encode()).hexdigest()
    return DATA / "originals" / f"{asset['id']}-{name[:12]}.{ext}"


def _trim_disk_cache():
    _trim_dir(DATA / "originals", CACHE_MB)


def _trim_dir(d: Path, mb: int):
    files = sorted(d.glob("*"), key=lambda p: p.stat().st_mtime)
    total = sum(p.stat().st_size for p in files)
    while files and total > mb * 1024 * 1024:
        p = files.pop(0)
        total -= p.stat().st_size
        p.unlink(missing_ok=True)


async def original_bytes(asset: dict) -> bytes:
    path = _orig_path(asset)
    if path.exists():
        os.utime(path)
        return path.read_bytes()
    data = await immich.download_original(asset["id"])
    tmp = path.with_suffix(".part")
    tmp.write_bytes(data)
    tmp.replace(path)
    _trim_disk_cache()
    return data


async def load(asset_id: str, cache: bool = True) -> Loaded:
    """Decoded photo. cache=False (background saves) uses a cached copy if there
    is one but does not push the photo being edited out of memory."""
    if asset_id in _mem:
        _mem.move_to_end(asset_id)
        return _mem[asset_id]
    lock = _loading.setdefault(asset_id, asyncio.Lock())
    async with lock:
        if asset_id in _mem:
            return _mem[asset_id]
        asset = await immich.asset(asset_id)
        if asset.get("type") != "IMAGE":
            raise HTTPException(400, "Nur Fotos können bearbeitet werden")
        data = await original_bytes(asset)
        t = time.time()
        dec = await run_in_threadpool(E.decode_bytes, data, asset.get("originalFileName", ""))
        log.info("decoded %s (%s) in %.1fs", asset_id, dec.mode, time.time() - t)
        ld = Loaded(asset, dec)
        if not cache:
            return ld
        _mem[asset_id] = ld
        while len(_mem) > MEM_IMAGES:
            _mem.popitem(last=False)
        return ld


# ------------------------------------------------------------------ drafts / presets
def _draft_path(asset_id: str) -> Path:
    if not all(c in "0123456789abcdef-" for c in asset_id.lower()):
        raise HTTPException(400, "bad id")
    return DATA / "drafts" / f"{asset_id}.json"


def read_draft(asset_id: str) -> dict | None:
    """{recipe, editId}; older drafts were the bare recipe."""
    p = _draft_path(asset_id)
    if not p.exists():
        return None
    d = json.loads(p.read_text())
    return d if d.get("draftV") == 2 else {"draftV": 2, "recipe": d, "editId": None}


# ------------------------------------------------------------------ API
@app.get("/healthz")
async def healthz():
    return {"ok": True}


@app.get("/api/status")
async def status():
    try:
        v = await immich.version()
        me = await immich.me()
        public = os.environ.get("IMMICH_PUBLIC_URL") or os.environ.get("IMMICH_URL", "")
        public = public.rstrip("/").removesuffix("/api")
        return {"ok": True, "immich": v, "user": {"name": me.get("name")}, "publicUrl": public, "auth": auth.enabled}
    except Exception as e:
        return {"ok": False, "error": str(e), "auth": auth.enabled}


# Immich's search does not report stacks, so the library would show every
# stack member. One GET /stacks gives all of them; cached briefly.
_stacks_cache: dict = {"t": 0.0, "map": {}}


async def stack_map(force: bool = False) -> dict[str, tuple[str, int]]:
    """asset id -> (primary asset id, number of assets) for every stacked asset."""
    if force or time.time() - _stacks_cache["t"] > 60:
        m: dict[str, tuple[str, int]] = {}
        try:
            for st in await immich.stacks():
                ids = [x["id"] for x in st.get("assets", []) if not x.get("isTrashed")]
                for i in ids:
                    m[i] = (st["primaryAssetId"], len(ids))
        except ImmichError as e:
            log.warning("could not read stacks: %s", e)
            return _stacks_cache["map"]
        _stacks_cache.update(t=time.time(), map=m)
    return _stacks_cache["map"]


def _stacks_changed():
    _stacks_cache["t"] = 0.0


def _slim(a: dict) -> dict:
    return {
        "id": a["id"],
        "name": a.get("originalFileName"),
        "mime": a.get("originalMimeType"),
        "favorite": a.get("isFavorite"),
        "rating": (a.get("exifInfo") or {}).get("rating"),
        "w": a.get("width"),
        "h": a.get("height"),
        "date": a.get("localDateTime") or a.get("fileCreatedAt"),
        "stack": (a.get("stack") or {}).get("assetCount") if a.get("stack") else None,
        "raw": E.is_raw_name(a.get("originalFileName") or ""),
        "thumbhash": a.get("thumbhash"),
        # None = unknown (no EXIF in the response)
        "gps": (a["exifInfo"].get("latitude") is not None) if a.get("exifInfo") else None,
    }


def _filters(f: dict) -> tuple[dict, list]:
    """Library filters -> Immich search fields + checks done here (Immich has
    no field for them)."""
    native, post = {}, []
    gps = f.get("gps")
    if gps == "no":
        native["city"] = None  # narrows the search; exact check below
        post.append(lambda a: not _has_gps(a))
    elif gps == "yes":
        post.append(_has_gps)
    kind = f.get("kind")
    if kind == "raw":
        post.append(lambda a: E.is_raw_name(a.get("originalFileName") or ""))
    elif kind == "other":
        post.append(lambda a: not E.is_raw_name(a.get("originalFileName") or ""))
    if f.get("rating"):
        n = int(f["rating"])
        native["rating"] = 5 if n == 5 else None
        if n < 5:
            native.pop("rating")
            post.append(lambda a, n=n: ((a.get("exifInfo") or {}).get("rating") or 0) >= n)
    elif f.get("unrated"):
        post.append(lambda a: (a.get("exifInfo") or {}).get("rating") in (None, 0))
    flag = f.get("flag")
    if flag == "pick":
        native["isFavorite"] = True
    elif flag == "rejected":
        post.append(lambda a: (a.get("exifInfo") or {}).get("rating") == -1)
    elif flag == "notrejected":
        post.append(lambda a: (a.get("exifInfo") or {}).get("rating") != -1)
    for k in ("make", "model", "lensModel", "country", "city"):
        if f.get(k):
            native[k] = f[k]
    if f.get("from"):
        native["takenAfter"] = f["from"] + "T00:00:00.000Z" if len(f["from"]) == 10 else f["from"]
    if f.get("to"):
        native["takenBefore"] = f["to"] + "T23:59:59.999Z" if len(f["to"]) == 10 else f["to"]
    if f.get("day"):
        # one calendar day in the photo's local time (like Immich's timeline):
        # wide UTC window, exact check on localDateTime
        d0 = datetime.fromisoformat(f["day"][:10])
        native["takenAfter"] = (d0 - timedelta(hours=14)).strftime("%Y-%m-%dT%H:%M:%S.000Z")
        native["takenBefore"] = (d0 + timedelta(hours=38)).strftime("%Y-%m-%dT%H:%M:%S.000Z")
        post.append(lambda a, d=f["day"][:10]: _local_day(a) == d)
    if f.get("tag"):
        native["tagIds"] = [f["tag"]]
    if f.get("notInAlbum"):
        native["isNotInAlbum"] = True
    if f.get("edited") == "yes":
        post.append(lambda a: a["id"] in _edited_cache["ids"])
    elif f.get("edited") == "no":
        post.append(lambda a: a["id"] not in _edited_cache["ids"])
    return native, post


def _local_day(a: dict) -> str:
    return (a.get("localDateTime") or a.get("fileCreatedAt") or "")[:10]


def _has_gps(a: dict) -> bool:
    e = a.get("exifInfo") or {}
    return e.get("latitude") is not None and e.get("longitude") is not None


_edited_cache = {"t": 0.0, "ids": set()}


async def _edited_ids() -> set:
    """Photos edited with Darkroom (originals and their versions)."""
    if time.time() - _edited_cache["t"] > 120:
        ids = set()
        try:
            data = cleanup.result if cleanup.result and time.time() - cleanup.result.get("scannedAt", 0) < 600 else await cleanup.scan()
            for it in data.get("items", []):
                ids.add(it["original"]["id"])
                ids.add(it["edit"]["id"])
                ids.update(it.get("editIds") or [])
        except Exception as e:
            log.warning("edited scan failed: %s", e)
        _edited_cache.update(t=time.time(), ids=ids)
    return _edited_cache["ids"]


@app.post("/api/search")
async def search(body: dict = Body(...)):
    page = int(body.get("page") or 1)
    size = min(int(body.get("size") or 100), 250)
    q = (body.get("query") or "").strip()
    if body.get("drafts"):
        return await _draft_items()
    native, post = _filters(body.get("filters") or {})
    if (body.get("filters") or {}).get("edited"):
        await _edited_ids()
    base = {"size": size, "type": "IMAGE", "withExif": True, **native}
    if body.get("albumId"):
        base["albumIds"] = [body["albumId"]]
    if body.get("favorites"):
        base["isFavorite"] = True
    smap = await stack_map(force=page == 1)
    drafts = {f.stem for f in (DATA / "drafts").glob("*.json")}
    draft_stacks = {smap[d][0] for d in drafts if d in smap}
    items, next_page = [], page
    # filters checked here can thin out a page: read on until it is reasonably full
    for _ in range(12 if post else 1):
        res = None
        b = {**base, "page": next_page}
        if q:
            try:
                res = await immich.search_smart({**b, "query": q})
            except ImmichError:
                res = None  # smart search unavailable (no ML) -> filename search
            if res is None or (next_page == 1 and not res["assets"]["items"]):
                res = await immich.search_metadata({**b, "originalFileName": q, "order": "desc"})
        else:
            res = await immich.search_metadata({**b, "order": "desc"})
        assets = res["assets"]
        for a in assets["items"]:
            primary, count = smap.get(a["id"], (None, 0))
            if primary and primary != a["id"]:
                continue  # shown as part of its stack (like the Immich timeline)
            if any(not ok(a) for ok in post):
                continue
            it = _slim(a)
            if primary:
                it["stack"] = count
            if a["id"] in drafts or a["id"] in draft_stacks:
                it["draft"] = True  # unsaved changes waiting in Darkroom
            items.append(it)
        nxt = assets.get("nextPage")
        next_page = int(nxt) if nxt else None
        if not next_page or len(items) >= size // 2:
            break
    return {"items": items, "nextPage": next_page}


_memories_cache: dict[str, tuple[float, list]] = {}


@app.get("/api/memories")
async def memories(date: str = ""):
    """"Vor … Jahren" (like Immich's memories): photos taken on this calendar
    day in earlier years.  date = the viewer's local today (YYYY-MM-DD)."""
    try:
        today = datetime.fromisoformat(date[:10]) if date else datetime.now()
    except ValueError:
        raise HTTPException(400, "bad date")
    key = today.strftime("%Y-%m-%d")
    hit = _memories_cache.get(key)
    if hit and time.time() - hit[0] < 600:
        return hit[1]
    smap = await stack_map()

    async def year(n: int):
        try:
            d = today.replace(year=today.year - n)
        except ValueError:  # 29 February
            return None
        day = d.strftime("%Y-%m-%d")
        native, post = _filters({"day": day})
        try:
            res = await immich.search_metadata({"size": 200, "page": 1, "type": "IMAGE", "withExif": True, "order": "desc", **native})
        except ImmichError:
            return None
        items = []
        for a in res["assets"]["items"]:
            primary, count = smap.get(a["id"], (None, 0))
            if primary and primary != a["id"]:
                continue
            if not all(ok(a) for ok in post):
                continue
            it = _slim(a)
            if primary:
                it["stack"] = count
            items.append(it)
        if not items:
            return None
        # cover: a favourite or the best rated photo, else the first
        cover = max(items, key=lambda it: (bool(it.get("favorite")), it.get("rating") or 0))
        return {"years": n, "day": day, "count": len(items), "cover": cover["id"], "ids": [it["id"] for it in items[:12]]}

    out = []
    for chunk in range(1, 31, 10):
        out += await asyncio.gather(*(year(n) for n in range(chunk, chunk + 10)))
    out = [m for m in out if m]
    _memories_cache[key] = (time.time(), out)
    return out


@app.get("/api/suggestions")
async def suggestions(type: str, make: str = "", model: str = "", country: str = ""):
    if type not in ("country", "state", "city", "camera-make", "camera-model", "camera-lens-model"):
        raise HTTPException(400, "bad type")
    params = {"type": type}
    for k, v in (("make", make), ("model", model), ("country", country)):
        if v:
            params[k] = v
    try:
        res = await immich.suggestions(params)
    except ImmichError:
        return []
    return sorted({x for x in res if x}, key=str.lower)


async def _with_versions(ids: list[str]) -> list[str]:
    """Originals plus their saved Darkroom versions."""
    out = []
    for i in ids:
        out.append(i)
        meta = await immich.get_metadata(i, META_KEY) or {}
        if meta.get("versions"):
            out += [v["editId"] for v in await _live_versions(meta)]
    return list(dict.fromkeys(out))


@app.post("/api/flags")
async def set_flags(body: dict = Body(...)):
    """Stars (1-5, None), rejected (-1) and favourite ("pick") - stored in Immich,
    for the photo and its saved Darkroom versions."""
    ids = [i for i in body.get("ids") or [] if isinstance(i, str)]
    if not ids:
        raise HTTPException(400, "Keine Fotos")
    upd = {}
    if "rating" in body:
        r = body["rating"]
        r = None if r in (None, 0, "") else int(r)
        if r is not None and not (r == -1 or 1 <= r <= 5):
            raise HTTPException(400, "Bewertung ungültig")
        upd["rating"] = r
    if "favorite" in body:
        upd["isFavorite"] = bool(body["favorite"])
    if not upd:
        raise HTTPException(400, "Nichts zu ändern")
    if body.get("withVersions", True):
        ids = await _with_versions(ids)
    await immich.update_assets(ids, upd)
    return {"ok": True, "count": len(ids), **({"rating": upd["rating"]} if "rating" in upd else {}),
            **({"favorite": upd["isFavorite"]} if "isFavorite" in upd else {})}


@app.get("/api/asset-albums/{asset_id}")
async def asset_albums(asset_id: str):
    al = await immich.albums(asset_id)
    return [{"id": a["id"], "name": a.get("albumName")} for a in al]


@app.post("/api/albums/add")
async def albums_add(body: dict = Body(...)):
    ids = [str(i) for i in body.get("ids") or []]
    if not ids:
        raise HTTPException(400, "Keine Fotos ausgewählt")
    for i in ids:
        _draft_path(i)  # validates the id
    if body.get("withVersions"):
        ids = await _with_versions(ids)
    name = (body.get("albumName") or "").strip()
    if name:
        al = await immich.album_create(name, ids)
        return {"ok": True, "albumId": al["id"], "albumName": name, "count": len(ids), "created": True}
    album_id = str(body.get("albumId") or "")
    if not album_id:
        raise HTTPException(400, "Kein Album gewählt")
    res = await immich.album_add(album_id, ids)
    added = sum(1 for r in res if r.get("success")) if isinstance(res, list) else len(ids)
    dup = sum(1 for r in res if r.get("error") == "duplicate") if isinstance(res, list) else 0
    return {"ok": True, "albumId": album_id, "count": added, "already": dup}


@app.post("/api/albums/remove")
async def albums_remove(body: dict = Body(...)):
    ids = [str(i) for i in body.get("ids") or []]
    album_id = str(body.get("albumId") or "")
    if not ids or not album_id:
        raise HTTPException(400, "Album oder Fotos fehlen")
    if body.get("withVersions"):
        ids = await _with_versions(ids)
    await immich.album_remove(album_id, ids)
    return {"ok": True}


@app.get("/api/albums")
async def albums():
    al = await immich.albums()
    al.sort(key=lambda a: a.get("updatedAt") or "", reverse=True)
    return [
        {"id": a["id"], "name": a.get("albumName"), "count": a.get("assetCount"), "thumb": a.get("albumThumbnailAssetId")}
        for a in al
    ]


# ------------------------------------------------------------------ keywords + description
def _tag_list(tags) -> list[dict]:
    return sorted(({"id": t["id"], "value": t.get("value") or t.get("name")} for t in tags or []), key=lambda t: t["value"].lower())


@app.get("/api/tags")
async def tags_list():
    try:
        return _tag_list(await immich.tags())
    except ImmichError as e:
        log.warning("tags: %s", e)
        return []


def _clean_tag(name) -> str:
    parts = [p.strip() for p in str(name).replace("\\", "/").split("/")]
    return "/".join(p for p in parts if p)[:200]


@app.post("/api/meta")
async def set_meta(body: dict = Body(...)):
    """Keywords (Immich tags) and description for photos and their saved versions.
    addTags: names ("Urlaub/Italien" makes a hierarchy), removeTags: tag ids."""
    ids = [i for i in body.get("ids") or [] if isinstance(i, str)]
    if not ids:
        raise HTTPException(400, "no photos")
    if body.get("withVersions", True):
        ids = await _with_versions(ids)
    out = {"ids": ids, "added": []}
    if isinstance(body.get("description"), str):
        await immich.update_assets(ids, {"description": body["description"][:5000]})
    names = list(dict.fromkeys(n for n in (_clean_tag(x) for x in body.get("addTags") or []) if n))
    if names:
        made = await immich.tags_upsert(names)
        tids = [t["id"] for t in made]
        await immich.tags_assign(tids, ids)
        out["added"] = _tag_list(made)
    for tid in body.get("removeTags") or []:
        await immich.tag_remove(str(tid), ids)
    return out


@app.get("/api/thumb/{asset_id}")
async def thumb(asset_id: str, size: str = "thumbnail"):
    if size not in ("thumbnail", "preview", "fullsize"):
        size = "thumbnail"
    r = await immich.stream_thumbnail(asset_id, size)
    if r.status_code >= 400:
        await r.aclose()
        raise HTTPException(r.status_code, "thumbnail unavailable")
    headers = {"Cache-Control": "private, max-age=86400"}
    return StreamingResponse(
        r.aiter_bytes(), media_type=r.headers.get("content-type", "image/jpeg"), headers=headers,
        background=BackgroundTask(r.aclose),
    )


def _versions(meta: dict) -> list[dict]:
    """Saved versions of an original (oldest first). Older metadata only knew one edit."""
    vs = meta.get("versions")
    if isinstance(vs, list):
        return [v for v in vs if isinstance(v, dict) and v.get("editId")]
    if meta.get("editId"):
        return [{"editId": meta["editId"], "n": 1, "savedAt": meta.get("savedAt"), "recipe": meta.get("recipe")}]
    return []


async def _live_versions(meta: dict) -> list[dict]:
    """Drop versions whose edit was deleted or trashed in Immich."""
    vs = _versions(meta)

    async def alive(v):
        try:
            e = await immich.asset(v["editId"])
            return not e.get("isTrashed")
        except ImmichError as e:
            return e.status not in (400, 404)  # unknown error: keep it

    flags = await asyncio.gather(*(alive(v) for v in vs))
    return [v for v, ok in zip(vs, flags) if ok]


def _vname(v: dict) -> str:
    return f"Version {v.get('n') or 1}"


def _recipe_key(r: dict | None) -> str:
    return json.dumps(E.merge_recipe(r, "raw"), sort_keys=True)


def _same_recipe_version(recipe: dict, versions: list[dict]) -> dict | None:
    """the saved version with exactly these settings, if any"""
    k = _recipe_key(recipe)
    return next((v for v in versions if v and v.get("recipe") and _recipe_key(v["recipe"]) == k), None)


@app.delete("/api/version/{asset_id}/{edit_id}")
async def delete_version(asset_id: str, edit_id: str):
    """Delete a saved version: its file goes to Immich's trash (restorable there),
    the stack and the version list are updated. The original is never touched."""
    async with _export_locks.setdefault(asset_id, asyncio.Lock()):
        meta = await immich.get_metadata(asset_id, META_KEY) or {}
        versions = await _live_versions(meta) if meta else []
        v = next((x for x in versions if x["editId"] == edit_id), None)
        if not v or edit_id == asset_id:
            raise HTTPException(404, "Version nicht gefunden")
        warnings = []

        async def step(name, coro):
            try:
                return await coro
            except Exception as e:  # keep going, report
                log.warning("%s failed: %s", name, e)
                warnings.append(f"{name}: {e}")

        rest = [x for x in versions if x["editId"] != edit_id]
        # stack: rebuild it without the version (newest stacked version on top)
        a = await step("asset read", immich.asset(asset_id)) or {}
        stack = a.get("stack")
        if stack and stack.get("id"):
            st = await step("stack read", immich.stack(stack["id"]))
            if st:
                live = [m["id"] for m in st.get("assets", []) if m["id"] != edit_id and not m.get("isTrashed")]
                if len(live) < 2:
                    await step("unstack", immich.delete_stack(stack["id"]))
                elif st.get("primaryAssetId") == edit_id:
                    stacked = sorted((x for x in rest if x.get("stacked", True) and x["editId"] in live),
                                     key=lambda x: x.get("savedAt") or "", reverse=True)
                    top = stacked[0]["editId"] if stacked else asset_id
                    await step("stack", immich.create_stack([top] + [i for i in live if i != top]))
                _stacks_changed()
        await immich.trash([edit_id])
        latest = max(rest, key=lambda x: x.get("savedAt") or "") if rest else None
        new_meta = {**meta, "versions": rest,
                    "editId": latest["editId"] if latest else None,
                    "recipe": latest.get("recipe") if latest else None,
                    "savedAt": latest.get("savedAt") if latest else None}
        await step("metadata", immich.put_metadata(asset_id, META_KEY, new_meta))
        d = read_draft(asset_id)
        if d and d.get("editId") == edit_id:  # unsaved changes of that version: keep them as a new one
            _draft_path(asset_id).write_text(json.dumps({**d, "editId": None}))
        _edited_cache["ids"].discard(edit_id)
        if not rest:
            _edited_cache["ids"].discard(asset_id)
        log.info("deleted %s of %s", _vname(v), asset_id)
        return {"ok": True, "editId": new_meta["editId"], "versions": [{**x, "name": _vname(x)} for x in rest], "warnings": warnings}


_EXIF_SKIP_GROUPS = {"ExifTool", "System"}  # tool version, paths and permissions inside the container


def _exiftool_dump(path: Path) -> dict | None:
    """Every tag exiftool can read, grouped (IFD0, ExifIFD, Canon, XMP-…, GPS …).
    None when exiftool is not installed."""
    if not shutil.which("exiftool"):
        return None
    r = subprocess.run(["exiftool", "-j", "-G1", "-a", "-q", "-q", "-m", "-c", "%.6f", "--", str(path)],
                       capture_output=True, timeout=90)
    if not r.stdout.strip():
        raise RuntimeError((r.stderr.decode(errors="replace") or "exiftool lieferte nichts")[:200])
    items = json.loads(r.stdout)[0]
    groups: dict[str, dict[str, str]] = {}
    for k, v in items.items():
        if k == "SourceFile":
            continue
        g, _, t = k.partition(":") if ":" in k else ("Sonstige", "", k)
        if g in _EXIF_SKIP_GROUPS:
            continue
        v = json.dumps(v, ensure_ascii=False) if isinstance(v, (list, dict)) else str(v)
        groups.setdefault(g, {})[t] = v if len(v) <= 400 else v[:400] + " …"
    return groups


@app.get("/api/exif/{asset_id}")
async def exif_details(asset_id: str, full: int = 0):
    """Metadata of one photo for the viewer and the EXIF dialog: Immich's EXIF
    summary, whether it is a Darkroom edit, and (full=1) every tag of the file."""
    a = await immich.asset(asset_id)
    meta = await immich.get_metadata(asset_id, META_KEY) or {}
    dr = None
    if meta.get("sourceId"):
        dr = {"edit": True, "sourceId": meta["sourceId"], "version": meta.get("version"), "savedAt": meta.get("savedAt")}
    elif _versions(meta):
        dr = {"versions": len(await _live_versions(meta))}
    out = {"asset": _slim(a), "exif": a.get("exifInfo") or {}, "darkroom": dr}
    if full:
        try:
            await original_bytes(a)  # kept on disk, also used when the photo is edited
            out["tags"] = await run_in_threadpool(_exiftool_dump, _orig_path(a))
        except Exception as e:  # the summary is still useful
            log.warning("exif %s: %s", asset_id, e)
            out["tagsError"] = str(getattr(e, "detail", e))[:200]
    return out


@app.get("/api/asset/{asset_id}")
async def asset_info(asset_id: str):
    a = await immich.asset(asset_id)
    meta = await immich.get_metadata(asset_id, META_KEY) or {}
    source_id = meta.get("sourceId")
    note = None
    if source_id:  # this is an edit we produced -> open the source instead
        try:
            src = await immich.asset(source_id)
        except ImmichError:
            src = None
        if src and not src.get("isTrashed"):
            return {"redirect": source_id, "editOf": source_id, "version": asset_id}
        note = "Das Original wurde gelöscht – die Bearbeitung wird als eigenständiges Foto geöffnet."
        meta = {}
    draft = read_draft(asset_id)
    exif = a.get("exifInfo") or {}
    versions = await _live_versions(meta) if meta else []
    cur = next((v for v in versions if v["editId"] == meta.get("editId")), versions[-1] if versions else None)
    return {
        "asset": _slim(a),
        "exif": {k: exif.get(k) for k in ("make", "model", "lensModel", "fNumber", "exposureTime", "iso", "focalLength", "dateTimeOriginal",
                                          "latitude", "longitude", "city", "state", "country", "timeZone",
                                          "fileSizeInByte", "exifImageWidth", "exifImageHeight", "lensMake")},
        "geotag": bool(geotag.dawarich),
        "description": exif.get("description") or "",
        "merged": meta.get("merged"),
        "tags": _tag_list(a.get("tags")),
        "versions": [{**v, "name": _vname(v)} for v in versions],
        "saved": cur.get("recipe") if cur else None,
        "editId": cur["editId"] if cur else None,
        "note": note,
        "savedAt": cur.get("savedAt") if cur else None,
        "draft": draft and draft.get("recipe"),
        "draftEditId": draft and draft.get("editId"),
    }


@app.get("/api/proxy/{asset_id}")
async def proxy(asset_id: str, size: int = 0):
    # Smaller previews for phones: snap to 256 px steps so the cache stays small.
    size = PROXY_SIZE if size <= 0 else max(512, min(PROXY_SIZE, round(size / 256) * 256))
    data = await proxy_bytes(asset_id, size)
    return Response(data, media_type="application/octet-stream", headers={"Cache-Control": "no-store", "Content-Encoding": "gzip"})


_prefetch_tasks: set = set()


@app.post("/api/prefetch/{asset_id}")
async def prefetch(asset_id: str, size: int = 0, full: int = 0):
    """Prepare the next photo in the background (download, decode, preview)
    so that switching to it is quick. Returns immediately."""
    size = PROXY_SIZE if size <= 0 else max(512, min(PROXY_SIZE, round(size / 256) * 256))

    async def work():
        try:
            target = asset_id
            meta = await immich.get_metadata(asset_id, META_KEY) or {}
            if meta.get("sourceId"):  # a saved edit opens its original
                src = await immich.asset(meta["sourceId"])
                if not src.get("isTrashed"):
                    target = meta["sourceId"]
            if full:  # the photo is open with Immich's preview: load the original for zooming
                await load(target)
            else:
                await proxy_bytes(target, size)
            log.info("prefetched %s%s", target, " (full)" if full else "")
        except Exception as e:  # only a hint, never an error for the user
            log.info("prefetch %s failed: %s", asset_id, e)

    t = asyncio.create_task(work())
    _prefetch_tasks.add(t)
    t.add_done_callback(_prefetch_tasks.discard)
    return {"ok": True, "ready": False}


@app.post("/api/tile/{asset_id}")
async def tile(asset_id: str, body: dict = Body(...)):
    """Render part of the output at (close to) full resolution - used for the
    100% view.  region = [x0,y0,x1,y1] in output-normalised coords, scale =
    output pixels per full-res pixel (<=1)."""
    ld = await load(asset_id)
    recipe = E.merge_recipe(body.get("recipe"), ld.mode)
    scale = float(min(1.0, max(0.05, body.get("scale", 1.0))))
    H, W = ld.img.shape[:2]
    ow, oh = E.output_size(W, H, recipe["geometry"], scale)
    x0, y0, x1, y1 = body["region"]
    reg = (
        max(0, int(math.floor(x0 * ow))), max(0, int(math.floor(y0 * oh))),
        min(ow, int(math.ceil(x1 * ow))), min(oh, int(math.ceil(y1 * oh))),
    )
    if (reg[2] - reg[0]) * (reg[3] - reg[1]) > 9_000_000 or reg[2] <= reg[0] or reg[3] <= reg[1]:
        raise HTTPException(400, "region too large")

    def work():
        y = E.render_parallel(ld.img, ld.maps, ld.mode, recipe, scale=scale, region=reg, lens=ld.lens_profile(recipe), lblur=ld.lens_blur(recipe))
        return E.to_jpeg(y, 92)

    async with ld.lock:
        jpg = await run_in_threadpool(work)
    return Response(
        jpg, media_type="image/jpeg",
        headers={"X-Region": json.dumps([reg[0] / ow, reg[1] / oh, reg[2] / ow, reg[3] / oh]), "Cache-Control": "no-store"},
    )


@app.get("/api/lens/{asset_id}")
async def lens_info(asset_id: str, w: int, h: int, lensId: str = ""):
    """Lens profile (lensfun) for a photo: correction grids for the preview.
    w/h: full size of the (oriented) photo, from the preview header."""
    a = await immich.asset(asset_id)
    exif = a.get("exifInfo") or {}
    cam, auto = (None, None)
    if LZ.available():
        cam, auto = await run_in_threadpool(LZ.find, exif)
    prof = await run_in_threadpool(LZ.profile, exif, w, h, lensId or None)
    return {
        "available": LZ.available(),
        "exifLens": exif.get("lensModel"),
        "camera": (cam.model if cam.model.lower().startswith(cam.maker.lower()) else f"{cam.maker} {cam.model}") if cam else None,
        "autoLens": f"{auto.maker}|{auto.model}" if auto else None,
        "profile": LZ.public(prof),
    }


@app.get("/api/depth/{asset_id}")
async def depth_map(asset_id: str):
    """Depth map for the lens blur preview: 8-bit PNG (255 = near), at the
    blur's working size, in source orientation."""
    inf = DP.info()
    if not inf["available"]:
        raise HTTPException(503, inf["reason"])
    ld = await load(asset_id)
    d = await run_in_threadpool(ld.depth)
    return Response(DP.encode(d), media_type="image/png", headers={"Cache-Control": "no-store"})


@app.get("/api/lens-search")
async def lens_search(q: str = ""):
    return await run_in_threadpool(LZ.search, q)


@app.post("/api/upright/{asset_id}")
async def upright(asset_id: str, body: dict = Body(...)):
    """Automatic perspective (like Lightroom's Upright): finds straight lines and
    returns the transform that makes them vertical / horizontal."""
    ld = await load(asset_id)
    recipe = E.merge_recipe(body.get("recipe"), ld.mode)
    mode = body.get("mode", "auto")

    def work():
        g = recipe["geometry"]
        probe = E.default_recipe(ld.mode)
        probe["lens"] = recipe["lens"]
        probe["geometry"] = {**probe["geometry"], "rot": g["rot"], "flip": g["flip"]}
        H, W = ld.img.shape[:2]
        sc = min(1.0, 1200 / max(W, H))
        small = E.resize_long(ld.img, 1200)
        y = E.render(small, E.blur_maps(small), ld.mode, probe, spatial=False, lens=ld.lens_profile(recipe),
                     ref_long_edge=max(W, H))
        return E.upright(y, mode)

    async with ld.lock:
        res = await run_in_threadpool(work)
    if res is None:
        raise HTTPException(422, "Keine geraden Linien gefunden")
    return res


@app.put("/api/draft/{asset_id}")
async def put_draft(asset_id: str, body: dict = Body(...)):
    p = _draft_path(asset_id)
    if body.get("recipe") is None:
        p.unlink(missing_ok=True)
    else:
        p.write_text(json.dumps({"draftV": 2, "recipe": body["recipe"], "editId": body.get("editId")}))
    return {"ok": True}


@app.get("/api/presets")
async def get_presets():
    p = DATA / "presets.json"
    return json.loads(p.read_text()) if p.exists() else []


@app.put("/api/presets")
async def put_presets(body: list = Body(...)):
    (DATA / "presets.json").write_text(json.dumps(body))
    return {"ok": True}


# ------------------------------------------------------------------ drafts: list, sync, batch save
def _draft_ids() -> list[str]:
    files = sorted((DATA / "drafts").glob("*.json"), key=lambda f: f.stat().st_mtime, reverse=True)
    return [f.stem for f in files]


async def _draft_items() -> dict:
    """Library collection "Entwürfe": every photo with unsaved changes."""
    sem = asyncio.Semaphore(8)

    async def one(i):
        async with sem:
            try:
                a = await immich.asset(i)
            except ImmichError:
                return None
            if a.get("isTrashed"):
                return None
            it = _slim(a)
            it["draft"] = True
            return it

    items = [x for x in await asyncio.gather(*(one(i) for i in _draft_ids())) if x]
    return {"items": items, "nextPage": None}


@app.get("/api/drafts")
async def drafts_list():
    ids = _draft_ids()
    return {"count": len(ids), "ids": ids}


async def _original_of(asset_id: str) -> str:
    """A saved edit stands for its original (drafts and recipes live there)."""
    meta = await immich.get_metadata(asset_id, META_KEY) or {}
    src = meta.get("sourceId")
    if src:
        try:
            if not (await immich.asset(src)).get("isTrashed"):
                return src
        except ImmichError:
            pass
    return asset_id


@app.post("/api/sync")
async def sync_settings(body: dict = Body(...)):
    """Apply settings (like Lightroom "Synchronisieren") to several photos.
    They become drafts; crop/rotation of each photo is kept."""
    ids = [str(i) for i in body.get("ids") or []]
    part = body.get("recipe")
    if not ids or not isinstance(part, dict):
        raise HTTPException(400, "Keine Fotos oder Einstellungen")
    part = {k: v for k, v in part.items() if k != "geometry"}
    replace = body.get("replace", True)  # True: like "paste" (other settings back to default)
    done, originals = [], []
    for i in ids:
        oid = await _original_of(i)
        if oid in originals:
            continue
        originals.append(oid)
        d = read_draft(oid)
        if d:
            base, edit_id = d.get("recipe") or {}, d.get("editId")
        else:
            meta = await immich.get_metadata(oid, META_KEY) or {}
            vs = await _live_versions(meta) if meta else []
            cur = next((v for v in vs if v["editId"] == meta.get("editId")), vs[-1] if vs else None)
            base, edit_id = (cur.get("recipe") or {}) if cur else {}, cur["editId"] if cur else None
        rec = dict(part) if replace else _deep_merge(json.loads(json.dumps(base)), part)
        if base.get("geometry"):
            rec["geometry"] = base["geometry"]
        _draft_path(oid).write_text(json.dumps({"draftV": 2, "recipe": rec, "editId": edit_id}))
        done.append(oid)
    return {"ok": True, "count": len(done), "ids": done}


def _deep_merge(d: dict, s: dict) -> dict:
    for k, v in s.items():
        if isinstance(v, dict) and isinstance(d.get(k), dict):
            _deep_merge(d[k], v)
        else:
            d[k] = v
    return d


class Batch:
    """Background queue that saves drafts to Immich one after the other."""

    def __init__(self):
        self.queue: list[dict] = []
        self.running: dict | None = None
        self.done = 0
        self.failed: list[dict] = []
        self.saved: list[str] = []
        self.task: asyncio.Task | None = None
        self.seq = 0  # changes whenever something finished

    def state(self) -> dict:
        return {
            "queue": [j["id"] for j in self.queue],
            "running": self.running and self.running["id"],
            "done": self.done,
            "failed": self.failed[-20:],
            "saved": self.saved[-200:],
            "pending": len(self.queue) + (1 if self.running else 0),
            "seq": self.seq,
        }

    def add(self, ids: list[str], opts: dict):
        known = {j["id"] for j in self.queue} | ({self.running["id"]} if self.running else set())
        if not self.queue and not self.running:
            self.done, self.failed, self.saved = 0, [], []
        for i in ids:
            if i not in known:
                self.queue.append({"id": i, **opts})
                known.add(i)
        if not self.task or self.task.done():
            self.task = asyncio.create_task(self.run())

    async def run(self):
        while self.queue:
            job = self.running = self.queue.pop(0)
            try:
                await self.save(job)
                self.done += 1
            except Exception as e:
                log.warning("background save %s failed: %s", job["id"], e)
                name = job["id"]
                try:
                    name = (await immich.asset(job["id"])).get("originalFileName") or name
                except Exception:
                    pass
                self.failed.append({"id": job["id"], "name": name, "error": str(getattr(e, "detail", e))[:300]})
            finally:
                self.running = None
                self.seq += 1

    async def save(self, job: dict):
        oid = await _original_of(job["id"])
        d = read_draft(oid)
        if not d or not d.get("recipe"):
            return  # nothing to save (already saved meanwhile)
        meta = await immich.get_metadata(oid, META_KEY) or {}
        vs = await _live_versions(meta) if meta else []
        cur = next((v for v in vs if v["editId"] == d.get("editId")), None)
        # the same settings are saved already (e.g. the photo was reopened with a
        # stale draft while it was being saved): nothing to do
        same = _same_recipe_version(d["recipe"], [cur] if cur else vs)
        if same:
            log.info("background save %s: identical to %s, skipped", oid, _vname(same))
            if read_draft(oid) == d:
                _draft_path(oid).unlink(missing_ok=True)
            self.saved.append(oid)
            return
        body = {
            "recipe": d["recipe"],
            "format": job.get("format", "jpeg"),
            "quality": job.get("quality", 95),
            "mode": "replace" if cur else "duplicate",
            "editId": cur["editId"] if cur else None,
            "stack": cur.get("stacked", True) if cur else job.get("stack", True),
        }
        async with _export_locks.setdefault(oid, asyncio.Lock()):
            await _export(oid, body, cache=False, draft=d)
        self.saved.append(oid)


batch = Batch()


@app.post("/api/batch")
async def batch_add(body: dict = Body(...)):
    """Save drafts in the background. ids: photos (or "all" for every draft)."""
    ids = body.get("ids")
    ids = _draft_ids() if ids == "all" else [str(i) for i in ids or []]
    for i in ids:
        _draft_path(i)  # validates the id
    opts = {
        "format": "tiff" if body.get("format") == "tiff" else "jpeg",
        "quality": max(50, min(100, int(body.get("quality") or 95))),
        "stack": bool(body.get("stack", True)),
    }
    batch.add(ids, opts)
    return batch.state()


@app.get("/api/batch")
async def batch_state():
    return batch.state()


# ------------------------------------------------------------------ export
def _exiftool_copy(src: bytes, src_name: str, dst: bytes, dst_ext: str, w: int, h: int, uid: str,
                   extra: list[str] | None = None) -> bytes:
    """Copy EXIF/XMP/GPS from the original into the rendered file."""
    if not shutil.which("exiftool"):
        return dst
    with tempfile.TemporaryDirectory() as td:
        sp = Path(td) / ("src." + src_name.rsplit(".", 1)[-1].lower())
        dp = Path(td) / ("out." + dst_ext)
        sp.write_bytes(src)
        dp.write_bytes(dst)
        cmd = [
            "exiftool", "-q", "-q", "-overwrite_original", "-m",
            "-TagsFromFile", str(sp),
            "-all:all", "--ICC_Profile:all", "--ThumbnailImage", "--PreviewImage", "--JpgFromRaw",
            "--OtherImage", "--MakerNotes", "--MakerNotes:all", "--Orientation",
            "-Orientation=1", "-n",
            f"-ExifImageWidth={w}", f"-ExifImageHeight={h}",
            "-Software=Immich Darkroom",
            f"-ImageUniqueID={uid}",
            *(extra or []),
            str(dp),
        ]
        r = subprocess.run(cmd, capture_output=True, timeout=120)
        if r.returncode != 0:
            log.warning("exiftool failed: %s", r.stderr.decode()[:300])
            return dst
        return dp.read_bytes()


_export_locks: dict[str, asyncio.Lock] = {}


@app.post("/api/export/{asset_id}")
async def export(asset_id: str, body: dict = Body(...)):
    async with _export_locks.setdefault(asset_id, asyncio.Lock()):
        return await _export(asset_id, body)


async def _export(asset_id: str, body: dict, cache: bool = True, draft: dict | None = None) -> dict:
    """Render at full size, upload, stack and record the version.
    draft: the draft this export was made from (background save) - it is only
    removed if it has not been changed in the meantime."""
    ld = await load(asset_id, cache=cache)
    a = ld.asset
    recipe = E.merge_recipe(body.get("recipe"), ld.mode)
    fmt = body.get("format", "jpeg")
    quality = int(body.get("quality", 95))
    stack_it = bool(body.get("stack", True))
    t0 = time.time()

    # unique per export: Immich de-duplicates by checksum, and an identical
    # re-export could otherwise resolve to an earlier (trashed) edit
    uid = uuid.uuid4().hex

    def work():
        y = E.render_parallel(ld.img, ld.maps, ld.mode, recipe, scale=1.0, lens=ld.lens_profile(recipe), lblur=ld.lens_blur(recipe))
        h, w = y.shape[:2]
        if fmt == "tiff":
            out, ext, mime = E.to_tiff16(y), "tif", "image/tiff"
        else:
            out, ext, mime = E.to_jpeg(y, quality, comment=f"darkroom:{uid}"), "jpg", "image/jpeg"
        src = _orig_path(a).read_bytes() if _orig_path(a).exists() else None
        if src:
            out = _exiftool_copy(src, a.get("originalFileName", "x.jpg"), out, ext, w, h, uid)
        return out, ext, mime, w, h

    async with ld.lock:
        if not _orig_path(a).exists():
            await original_bytes(a)
        out, ext, mime, w, h = await run_in_threadpool(work)
    log.info("rendered %s %dx%d in %.1fs", asset_id, w, h, time.time() - t0)

    now = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
    prev = (await immich.get_metadata(asset_id, META_KEY)) or {}
    versions = await _live_versions(prev)
    # "replace": overwrite the version being edited (its old file goes to the
    # trash); "duplicate": keep it and add a new version next to it.
    mode = body.get("mode") or ("replace" if body.get("replacePrevious", True) else "duplicate")
    target = body.get("editId", prev.get("editId"))
    old = next((v for v in versions if v["editId"] == target), None) if mode == "replace" else None
    n = old["n"] if old and old.get("n") else max([v.get("n") or 1 for v in versions] + [0]) + 1

    stem = (a.get("originalFileName") or "photo").rsplit(".", 1)[0]
    filename = f"{stem}_edit{'' if n == 1 else n}.{ext}"
    up = await immich.upload(
        out, filename, mime,
        file_created_at=a.get("fileCreatedAt") or now,
        file_modified_at=now,
        metadata=[{"key": META_KEY, "value": {"sourceId": asset_id, "savedAt": now, "version": n}}],
    )
    new_id = up["id"]
    if up.get("status") == "duplicate":
        log.info("upload was a duplicate of %s", new_id)

    warnings = []

    async def step(name, coro):
        try:
            return await coro
        except Exception as e:  # keep going, report
            log.warning("%s failed: %s", name, e)
            warnings.append(f"{name}: {e}")

    # albums, favourite, shared links from the original
    await step("copy", immich.copy_asset(asset_id, new_id))
    # tags, description and location set in Immich are not in the original file
    cur_a = await step("asset read", immich.asset(asset_id)) or a
    if tids := [t["id"] for t in cur_a.get("tags") or []]:
        await step("tags", immich.tags_assign(tids, [new_id]))
    fx = cur_a.get("exifInfo") or {}
    upd = {"description": fx["description"]} if fx.get("description") else {}
    if fx.get("rating") is not None:
        upd["rating"] = fx["rating"]
    if fx.get("latitude") is not None and fx.get("longitude") is not None:
        upd |= {"latitude": fx["latitude"], "longitude": fx["longitude"]}
    if upd:
        await step("metadata copy", immich.update_asset(new_id, upd))

    # stack: newest stacked version on top, original, other stacked versions and
    # former stack mates below. Versions saved "unstacked" stay separate photos.
    prev_edit = old["editId"] if old and old["editId"] != new_id else None
    others = [v for v in versions if v["editId"] not in (new_id, prev_edit)]
    stacked = sorted((v for v in others if v.get("stacked", True)), key=lambda v: v.get("savedAt") or "", reverse=True)
    loose = {v["editId"] for v in others if not v.get("stacked", True)}
    fresh = await step("asset read", immich.asset(asset_id))  # cached copy may predate earlier saves
    stack = (fresh or a).get("stack")
    mates, primary = [], None
    if stack and stack.get("id"):
        primary = stack.get("primaryAssetId")
        st = await step("stack read", immich.stack(stack["id"]))
        if st:
            primary = st.get("primaryAssetId", primary)
            known = {asset_id, new_id, prev_edit, *loose, *(v["editId"] for v in stacked)}
            mates = [m["id"] for m in st.get("assets", []) if m["id"] not in known and not m.get("isTrashed")]
    rest = [v["editId"] for v in stacked] + mates
    if stack_it:
        await step("stack", immich.create_stack([new_id, asset_id] + rest))
    elif prev_edit and stack and primary == prev_edit:
        # the replaced version was on top of the stack: rebuild it without it
        if rest:
            await step("stack", immich.create_stack([rest[0], asset_id] + rest[1:]))
        else:
            await step("unstack", immich.delete_stack(stack["id"]))
    _stacks_changed()
    if prev_edit:
        await step("trash previous edit", immich.trash([prev_edit]))

    entry = {"editId": new_id, "n": n, "savedAt": now, "recipe": recipe, "stacked": stack_it}
    versions = [v for v in versions if v["editId"] not in (new_id, prev_edit)]
    versions.append(entry)
    versions.sort(key=lambda v: v.get("n") or 1)
    await step(
        "metadata",
        immich.put_metadata(asset_id, META_KEY, {"recipe": recipe, "editId": new_id, "savedAt": now, "versions": versions}),
    )
    if draft is None or read_draft(asset_id) == draft:
        _draft_path(asset_id).unlink(missing_ok=True)
    _edited_cache["ids"].update({asset_id, new_id})  # "bearbeitet" filter, without a new scan
    return {
        "ok": True, "editId": new_id, "version": n, "versions": [{**v, "name": _vname(v)} for v in versions],
        "width": w, "height": h, "seconds": round(time.time() - t0, 1), "warnings": warnings,
    }


# ------------------------------------------------------------------ download (export to files)
DL_DIR = DATA / "downloads"


def _meta_args(a: dict, strip_gps: bool) -> list[str]:
    """Immich metadata (set in Immich, not in the original file) for exiftool."""
    x = a.get("exifInfo") or {}
    out = []
    if strip_gps:
        out += ["-gps:all=", "-XMP:GPS*=", "-XMP-exif:GPS*="]
    elif x.get("latitude") is not None and x.get("longitude") is not None:
        lat, lon = float(x["latitude"]), float(x["longitude"])
        out += [f"-GPSLatitude={abs(lat)}", f"-GPSLatitudeRef={'N' if lat >= 0 else 'S'}",
                f"-GPSLongitude={abs(lon)}", f"-GPSLongitudeRef={'E' if lon >= 0 else 'W'}"]
    if x.get("description"):
        d = x["description"].replace("\n", " ")
        out += [f"-ImageDescription={d}", f"-XMP-dc:Description={d}"]
    if x.get("rating") is not None and x["rating"] >= 0:
        out.append(f"-XMP-xmp:Rating={x['rating']}")
    for t in a.get("tags") or []:
        v = t.get("value") or t.get("name")
        out += [f"-XMP-dc:Subject+={v.rsplit('/', 1)[-1]}", f"-XMP-lr:HierarchicalSubject+={v.replace('/', '|')}"]
    return out


class Downloads:
    """Render photos to files (JPEG/TIFF, size, watermark) and hand them out as
    one file or a ZIP. One job at a time; files are kept for two hours."""

    def __init__(self):
        self.jobs: dict[str, dict] = {}
        self.lock = asyncio.Lock()

    def public(self, j: dict) -> dict:
        return {k: j[k] for k in ("id", "state", "done", "total", "current", "errors", "name", "size")}

    def start(self, ids: list[str], opts: dict) -> dict:
        DL_DIR.mkdir(parents=True, exist_ok=True)
        for f in DL_DIR.iterdir():
            if time.time() - f.stat().st_mtime > 7200:
                f.unlink(missing_ok=True)
        for k in [k for k, j in self.jobs.items() if time.time() - j["t"] > 7200]:
            del self.jobs[k]
        jid = uuid.uuid4().hex[:12]
        j = self.jobs[jid] = {"id": jid, "state": "queued", "done": 0, "total": len(ids), "current": None, "errors": [],
                              "name": None, "size": 0, "path": None, "t": time.time(), "cancel": False}
        j["task"] = asyncio.create_task(self.run(j, ids, opts))
        return self.public(j)

    async def recipe_for(self, aid: str, use_drafts: bool) -> tuple[str, dict | None]:
        oid = await _original_of(aid)
        d = read_draft(oid) if use_drafts else None
        if d and d.get("recipe"):
            return oid, d["recipe"]
        meta = await immich.get_metadata(oid, META_KEY) or {}
        if aid != oid:
            v = next((v for v in meta.get("versions") or [] if v.get("editId") == aid), None)
            if v and v.get("recipe"):
                return oid, v["recipe"]
        return oid, meta.get("recipe")

    async def one(self, aid: str, opts: dict) -> tuple[str, bytes]:
        fmt = opts["format"]
        if fmt == "original":
            a = await immich.asset(aid)
            return a.get("originalFileName") or f"{aid}.bin", await original_bytes(a)
        oid, recipe = await self.recipe_for(aid, opts["drafts"])
        ld = await load(oid, cache=False)
        a = await immich.asset(oid)  # fresh: tags, description, location
        recipe = E.merge_recipe(recipe, ld.mode)
        uid = uuid.uuid4().hex

        def work():
            y = E.render_parallel(ld.img, ld.maps, ld.mode, recipe, scale=1.0, lens=ld.lens_profile(recipe), lblur=ld.lens_blur(recipe))
            if opts["long"]:
                y = E.resize_long(y, opts["long"])
            wm = opts.get("watermark") or {}
            if wm.get("text"):
                y = E.watermark(y, wm["text"], float(wm.get("size") or 4), wm.get("pos") or "br", float(wm.get("opacity") or 0.6))
            h, w = y.shape[:2]
            if fmt == "tiff":
                out, ext = E.to_tiff16(y), "tif"
            else:
                out, ext = E.to_jpeg(y, opts["quality"]), "jpg"
            src = _orig_path(a)
            if src.exists():
                out = _exiftool_copy(src.read_bytes(), a.get("originalFileName", "x.jpg"), out, ext, w, h, uid,
                                     extra=_meta_args(a, opts["stripGps"]))
            return out, ext

        if not _orig_path(a).exists():
            await original_bytes(a)
        async with ld.lock:
            out, ext = await run_in_threadpool(work)
        stem = (a.get("originalFileName") or "photo").rsplit(".", 1)[0]
        return f"{stem}{opts['suffix']}.{ext}", out

    async def run(self, j: dict, ids: list[str], opts: dict):
        import zipfile

        async with self.lock:  # one job at a time (memory)
            j["state"] = "running"
            files: list[tuple[str, Path]] = []
            tmp = DL_DIR / f"{j['id']}.parts"
            tmp.mkdir(exist_ok=True)
            used: set[str] = set()
            try:
                for aid in ids:
                    if j["cancel"]:
                        break
                    j["current"] = aid
                    try:
                        name, data = await self.one(aid, opts)
                    except Exception as e:
                        log.warning("download %s failed: %s", aid, e)
                        j["errors"].append({"id": aid, "error": str(getattr(e, "detail", e))[:200]})
                        j["done"] += 1
                        continue
                    base, ext = name.rsplit(".", 1) if "." in name else (name, "")
                    k, n = name, 2
                    while k.lower() in used:
                        k, n = f"{base}-{n}.{ext}", n + 1
                    used.add(k.lower())
                    p = tmp / f"{len(files):05d}"
                    await run_in_threadpool(p.write_bytes, data)
                    files.append((k, p))
                    j["done"] += 1
                if j["cancel"]:
                    j["state"] = "cancelled"
                    return
                if not files:
                    j["state"] = "failed"
                    return
                if len(files) == 1:
                    name, p = files[0]
                    dest = DL_DIR / f"{j['id']}.file"
                    p.replace(dest)
                else:
                    name = f"darkroom-export-{datetime.now().strftime('%Y%m%d-%H%M')}.zip"
                    dest = DL_DIR / f"{j['id']}.zip"

                    def zipit():
                        with zipfile.ZipFile(dest, "w", zipfile.ZIP_STORED, allowZip64=True) as z:
                            for k, p in files:
                                z.write(p, k)
                    await run_in_threadpool(zipit)
                j.update(state="done", name=name, path=str(dest), size=dest.stat().st_size, current=None)
            except Exception as e:
                log.exception("download job failed")
                j["state"] = "failed"
                j["errors"].append({"id": None, "error": str(e)[:200]})
            finally:
                shutil.rmtree(tmp, ignore_errors=True)


downloads = Downloads()


@app.post("/api/download")
async def download_start(body: dict = Body(...)):
    ids = [i for i in body.get("ids") or [] if isinstance(i, str)][:2000]
    if not ids:
        raise HTTPException(400, "no photos")
    fmt = body.get("format") if body.get("format") in ("jpeg", "tiff", "original") else "jpeg"
    wm = body.get("watermark") or {}
    opts = {
        "format": fmt,
        "quality": max(30, min(100, int(body.get("quality") or 90))),
        "long": max(0, min(20000, int(body.get("long") or 0))),
        "watermark": {"text": str(wm.get("text") or "")[:200], "size": wm.get("size"), "pos": wm.get("pos") if wm.get("pos") in ("tl", "tr", "bl", "br", "c") else "br",
                      "opacity": wm.get("opacity")},
        "stripGps": bool(body.get("stripGps")),
        "drafts": bool(body.get("drafts", True)),
        "suffix": "".join(c for c in str(body.get("suffix") or "") if c.isalnum() or c in "-_ ")[:40],
    }
    return downloads.start(ids, opts)


def _dl_job(jid: str) -> dict:
    j = downloads.jobs.get(jid)
    if not j:
        raise HTTPException(404, "Export nicht gefunden (abgelaufen?)")
    return j


@app.get("/api/download/{jid}")
async def download_state(jid: str):
    return downloads.public(_dl_job(jid))


@app.delete("/api/download/{jid}")
async def download_cancel(jid: str):
    j = _dl_job(jid)
    j["cancel"] = True
    return downloads.public(j)


@app.get("/api/download/{jid}/file")
async def download_file(jid: str):
    j = _dl_job(jid)
    if j["state"] != "done" or not j["path"] or not Path(j["path"]).exists():
        raise HTTPException(409, "Export noch nicht fertig")
    ext = j["name"].rsplit(".", 1)[-1].lower()
    mime = {"jpg": "image/jpeg", "tif": "image/tiff", "zip": "application/zip"}.get(ext, "application/octet-stream")
    return FileResponse(j["path"], media_type=mime, filename=j["name"])


# ------------------------------------------------------------------ photo merge (HDR / panorama)
_DNG_TAGS = ("UniqueCameraModel", "LocalizedCameraModel", "DNGVersion", "DNGBackwardVersion", "ColorMatrix1", "ColorMatrix2",
             "ColorMatrix3", "CameraCalibration1", "CameraCalibration2", "ForwardMatrix1", "ForwardMatrix2", "ReductionMatrix1",
             "ReductionMatrix2", "AnalogBalance", "AsShotNeutral", "AsShotWhiteXY", "BaselineExposure", "BaselineNoise",
             "BaselineSharpness", "LinearResponseLimit", "CalibrationIlluminant1", "CalibrationIlluminant2", "BlackLevel",
             "BlackLevelRepeatDim", "BlackLevelDeltaH", "BlackLevelDeltaV", "WhiteLevel", "DefaultScale", "DefaultCropOrigin",
             "DefaultCropSize", "BestQualityScale", "LinearizationTable", "ActiveArea", "MaskedAreas", "OpcodeList1", "OpcodeList2",
             "OpcodeList3", "ProfileName", "ProfileCalibrationSignature", "ProfileHueSatMapData1", "ProfileHueSatMapData2",
             "ProfileLookTableData", "ProfileToneCurve", "ProfileEmbedPolicy", "DefaultBlackRender", "NewRawImageDigest",
             "RawDataUniqueID", "OriginalRawFileName", "CameraCalibrationSig", "AsShotProfileName", "NoiseProfile",
             "BaselineExposureOffset", "DefaultUserCrop", "CFAPattern", "CFARepeatPatternDim", "CFAPlaneColor", "CFALayout")


def _exif_into_dng(src: bytes, src_name: str, dng: bytes, w: int, h: int, keep_lens: bool, extra: list[str]) -> bytes:
    """Camera, date, GPS etc. from the source photo into a merged DNG (without
    touching the DNG's own colour tags)."""
    if not shutil.which("exiftool"):
        return dng
    with tempfile.TemporaryDirectory() as td:
        sp = Path(td) / ("src." + src_name.rsplit(".", 1)[-1].lower())
        dp = Path(td) / "out.dng"
        sp.write_bytes(src)
        dp.write_bytes(dng)
        lens = [] if keep_lens else [f"--{t}" for t in ("LensModel", "Lens", "LensInfo", "LensMake", "LensSerialNumber", "LensID", "LensType", "XMP-aux:Lens", "XMP-aux:LensID", "XMP-aux:LensInfo")]
        cmd = [
            "exiftool", "-q", "-q", "-overwrite_original", "-m",
            "-TagsFromFile", str(sp),
            "-EXIF:all", "-XMP:all", "-IPTC:all", "-GPS:all",
            "--MakerNotes", "--MakerNotes:all", "--Orientation", "--ImageWidth", "--ImageHeight", "--ExifImageWidth", "--ExifImageHeight",
            "--Software", "--ThumbnailImage", "--PreviewImage", "--JpgFromRaw", "--OtherImage",
            *[f"--{t}" for t in _DNG_TAGS],
            "-Orientation=1", "-n", f"-ExifImageWidth={w}", f"-ExifImageHeight={h}",
            *lens, *extra,
            str(dp),
        ]
        r = subprocess.run(cmd, capture_output=True, timeout=180)
        if r.returncode != 0:
            log.warning("exiftool (dng) failed: %s", r.stderr.decode()[:300])
            return dng
        out = dp.read_bytes()
        back = MG.read_dng(out)  # our colour tags must have survived
        if back is None or back.shape[:2] != (h, w):
            log.warning("exiftool changed the DNG structure - keeping it without camera metadata")
            return dng
        return out


class Merges:
    """HDR and panorama merges in the background; the result is uploaded to
    Immich as a new linear DNG (the sources stay untouched)."""

    def __init__(self):
        self.jobs: dict[str, dict] = {}
        self.lock = asyncio.Lock()

    def public(self, j: dict) -> dict:
        return {k: j.get(k) for k in ("id", "kind", "state", "progress", "step", "error", "newId", "name", "newIds", "done", "total", "device", "fellBack")}

    def start(self, kind: str, ids: list[str], opts: dict) -> dict:
        for k in [k for k, j in self.jobs.items() if time.time() - j["t"] > 7200]:
            del self.jobs[k]
        jid = uuid.uuid4().hex[:12]
        j = self.jobs[jid] = {"id": jid, "kind": kind, "state": "queued", "progress": 0.0, "step": "Wartet…", "error": None,
                              "newId": None, "name": None, "t": time.time()}
        asyncio.create_task(self.run(j, ids, opts))
        return self.public(j)

    async def run(self, j: dict, ids: list[str], opts: dict):
        async with self.lock:  # one merge at a time (memory)
            j["state"] = "running"
            try:
                await (self._denoise(j, ids, opts) if j["kind"] == "denoise" else self._run(j, ids, opts))
                j.update(state="done", progress=1.0, step="Fertig")
            except Exception as e:
                log.exception("merge failed")
                j.update(state="failed", error=str(getattr(e, "detail", e))[:300])

    async def _run(self, j: dict, ids: list[str], opts: dict):
        kind = j["kind"]
        src_ids = list(dict.fromkeys([await _original_of(i) for i in ids]))
        if len(src_ids) < 2:
            raise ValueError("Mindestens zwei verschiedene Fotos auswählen")
        assets = [await immich.asset(i) for i in src_ids]
        n = len(assets)
        j["step"] = "Fotos werden geladen…"
        cache: dict[int, np.ndarray] = {}
        keep_all = n <= 4
        use_lens = bool(opts.get("lens", True))

        async def decode(i: int) -> np.ndarray:
            if i in cache:
                return cache[i]
            a = assets[i]
            data = await original_bytes(a)
            dec = await run_in_threadpool(E.decode_bytes, data, a.get("originalFileName", ""))
            img = dec.img
            if use_lens:
                H, W = img.shape[:2]
                prof = LZ.profile(a.get("exifInfo") or {}, W, H)
                if prof:
                    img = await run_in_threadpool(MG.lens_correct, img, prof)
            if keep_all:
                cache[i] = img
            return img

        loop = asyncio.get_running_loop()

        def prog(f, t=""):
            j["progress"] = round(0.1 + 0.75 * float(f), 3)
            if t:
                j["step"] = t

        if kind == "hdr":
            frames = []
            for i in range(n):
                frames.append(await decode(i))
                j["progress"] = round(0.1 * (i + 1) / n, 3)
            out = await run_in_threadpool(MG.hdr_merge, frames, bool(opts.get("align", True)), int(opts.get("deghost", 0)), prog)
            del frames
        else:
            # the stitcher calls load() from its worker thread
            def load_sync(i):
                return asyncio.run_coroutine_threadsafe(decode(i), loop).result()

            out = await run_in_threadpool(MG.pano_merge, load_sync, n, opts.get("projection", "spherical"), bool(opts.get("autoCrop", True)), prog)
        cache.clear()
        h, w = out.shape[:2]
        j["step"] = "DNG wird geschrieben…"
        j["progress"] = 0.88
        dng = await run_in_threadpool(MG.write_dng, out)
        del out
        # metadata from the middle photo (by time)
        assets_t = sorted(assets, key=lambda a: a.get("fileCreatedAt") or "")
        ref = assets_t[len(assets_t) // 2]
        src = _orig_path(ref)
        if not src.exists():
            await original_bytes(ref)
        label = "HDR" if kind == "hdr" else "Panorama"
        rx = ref.get("exifInfo") or {}
        extra = [f"-XMP-dc:Description=Darkroom {label} aus {n} Fotos"] if not rx.get("description") else []
        if kind == "hdr" and rx.get("lensModel"):  # often only in the maker notes, which are not copied
            extra.append(f"-EXIF:LensModel={rx['lensModel']}")
        dng = await run_in_threadpool(_exif_into_dng, src.read_bytes(), ref.get("originalFileName", "x.jpg"), dng, w, h, kind == "hdr", extra)
        stem = (assets_t[0].get("originalFileName") or "photo").rsplit(".", 1)[0]
        name = f"{stem}-{'HDR' if kind == 'hdr' else 'Pano'}.dng"
        j["step"] = "Wird zu Immich hochgeladen…"
        j["progress"] = 0.93
        now = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
        up = await immich.upload(dng, name, "image/x-adobe-dng", file_created_at=ref.get("fileCreatedAt") or now, file_modified_at=now,
                                 metadata=[{"key": META_KEY, "value": {"merged": {"kind": kind, "sources": src_ids, "savedAt": now, "options": opts}}}])
        new_id = up["id"]
        j.update(newId=new_id, name=name)
        try:
            await immich.copy_asset(ref["id"], new_id)  # albums, shared links
            tids = list(dict.fromkeys(t["id"] for a in assets for t in a.get("tags") or []))
            if tids:
                await immich.tags_assign(tids, [new_id])
            x = ref.get("exifInfo") or {}
            if x.get("latitude") is not None and x.get("longitude") is not None:
                await immich.update_asset(new_id, {"latitude": x["latitude"], "longitude": x["longitude"]})
            if opts.get("stack", kind == "hdr"):
                await immich.create_stack([new_id] + src_ids)
                _stacks_changed()
        except ImmichError as e:
            log.warning("merge post-processing: %s", e)


    async def _denoise(self, j: dict, ids: list[str], opts: dict):
        """One new DNG per photo ("…-Enhanced-NR.dng"), stacked with it; the
        photo's develop settings are carried over as a draft."""
        src_ids = list(dict.fromkeys([await _original_of(i) for i in ids]))
        j.update(total=len(src_ids), done=0, newIds=[], device=DN.info().get("device"))
        for n, sid in enumerate(src_ids):
            a = await immich.asset(sid)
            base = n / len(src_ids)
            span = 1 / len(src_ids)

            def prog(f, t="", base=base, span=span, n=n):
                j["progress"] = round(base + span * (0.1 + 0.75 * float(f)), 3)
                j["step"] = f"Foto {n + 1} von {len(src_ids)}: {t or 'Entrauschen…'}"
                j["device"] = DN.info().get("device")
                if DN.info().get("fellBack"):
                    j["fellBack"] = True

            prog(0, "wird geladen…")
            data = await original_bytes(a)
            dec = await run_in_threadpool(E.decode_bytes, data, a.get("originalFileName", ""))
            out = await run_in_threadpool(DN.denoise, dec.img, float(opts.get("strength", 50)), prog)
            j["device"] = DN.info().get("device")
            del dec
            h, w = out.shape[:2]
            prog(1, "DNG wird geschrieben…")
            dng = await run_in_threadpool(MG.write_dng, out)
            del out
            src = _orig_path(a)
            if not src.exists():
                await original_bytes(a)
            rx = a.get("exifInfo") or {}
            extra = [f"-EXIF:LensModel={rx['lensModel']}"] if rx.get("lensModel") else []
            dng = await run_in_threadpool(_exif_into_dng, src.read_bytes(), a.get("originalFileName", "x.jpg"), dng, w, h, True, extra)
            stem = (a.get("originalFileName") or "photo").rsplit(".", 1)[0]
            name = f"{stem}-Enhanced-NR.dng"
            now = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
            up = await immich.upload(dng, name, "image/x-adobe-dng", file_created_at=a.get("fileCreatedAt") or now, file_modified_at=now,
                                     metadata=[{"key": META_KEY, "value": {"merged": {"kind": "denoise", "sources": [sid], "savedAt": now, "options": opts}}}])
            new_id = up["id"]
            j["newIds"].append(new_id)
            j.update(newId=new_id, name=name)
            try:
                await immich.copy_asset(sid, new_id)
                if tids := [t["id"] for t in a.get("tags") or []]:
                    await immich.tags_assign(tids, [new_id])
                upd = {k: rx[k] for k in ("description", "rating") if rx.get(k) not in (None, "")}
                if rx.get("latitude") is not None and rx.get("longitude") is not None:
                    upd |= {"latitude": rx["latitude"], "longitude": rx["longitude"]}
                if upd:
                    await immich.update_asset(new_id, upd)
                if opts.get("stack", True):
                    # on top of the photo's stack, keeping what is already in it
                    mates = []
                    if (a.get("stack") or {}).get("id"):
                        st = await immich.stack(a["stack"]["id"])
                        mates = [m["id"] for m in st.get("assets", []) if m["id"] not in (sid, new_id) and not m.get("isTrashed")]
                    await immich.create_stack([new_id, sid] + mates)
                    _stacks_changed()
            except ImmichError as e:
                log.warning("denoise post-processing: %s", e)
            # development continues on the new file: the photo's settings (raw
            # sources), with the manual noise reduction off like in Lightroom
            rec = None
            if E.is_raw_name(a.get("originalFileName") or ""):
                d = read_draft(sid)
                meta = await immich.get_metadata(sid, META_KEY) or {}
                rec = (d or {}).get("recipe") or meta.get("recipe")
            rec = E.merge_recipe(rec, "raw")
            rec["nr"] = {"luma": 0, "color": 0}
            _draft_path(new_id).write_text(json.dumps({"draftV": 2, "recipe": rec, "editId": None}))
            j["done"] = n + 1


merges = Merges()


@app.post("/api/merge")
async def merge_start(body: dict = Body(...)):
    ids = [i for i in body.get("ids") or [] if isinstance(i, str)]
    kind = body.get("kind")
    if kind not in ("hdr", "pano"):
        raise HTTPException(400, "kind: hdr oder pano")
    if not 2 <= len(ids) <= (9 if kind == "hdr" else 60):
        raise HTTPException(400, "HDR: 2–9 Fotos, Panorama: 2–60 Fotos")
    o = body.get("options") or {}
    opts = {"lens": bool(o.get("lens", kind == "pano")), "stack": bool(o.get("stack", kind == "hdr")),
            "autoTone": bool(o.get("autoTone", kind == "hdr"))}
    if kind == "hdr":
        opts |= {"align": bool(o.get("align", True)), "deghost": max(0, min(3, int(o.get("deghost") or 0)))}
    else:
        opts |= {"projection": o.get("projection") if o.get("projection") in ("spherical", "cylindrical", "perspective") else "spherical",
                 "autoCrop": bool(o.get("autoCrop", True))}
    return merges.start(kind, ids, opts)


@app.get("/api/denoise")
async def denoise_info():
    return DN.info()


@app.post("/api/denoise")
async def denoise_start(body: dict = Body(...)):
    ids = [i for i in body.get("ids") or [] if isinstance(i, str)][:500]
    if not ids:
        raise HTTPException(400, "no photos")
    inf = DN.info()
    if not inf["available"]:
        raise HTTPException(503, inf["reason"])
    opts = {"strength": max(0, min(100, float(body.get("strength", 50)))), "stack": bool(body.get("stack", True))}
    return merges.start("denoise", ids, opts)


@app.get("/api/merge/{jid}")
async def merge_state(jid: str):
    j = merges.jobs.get(jid)
    if not j:
        raise HTTPException(404, "nicht gefunden")
    return merges.public(j)


# ------------------------------------------------------------------ cleanup
cleanup = Cleanup(lambda: immich, DATA)


@app.get("/api/cleanup")
async def cleanup_list(refresh: bool = False):
    if refresh or cleanup.result is None:
        return await cleanup.scan()
    return cleanup.result


@app.post("/api/cleanup/trash")
async def cleanup_trash(body: dict = Body(...)):
    ids = [str(i) for i in body.get("ids") or []]
    if not ids:
        raise HTTPException(400, "Keine Fotos ausgewählt")
    try:
        res = await cleanup.trash(ids)
    except ValueError as e:
        raise HTTPException(400, str(e))
    for oid in res["trashed"]:
        _draft_path(oid).unlink(missing_ok=True)
        _mem.pop(oid, None)
    _stacks_changed()
    return res


# ------------------------------------------------------------------ geotagging (Dawarich)
geotag = Geotagger(lambda: immich, DATA, os.environ.get("DAWARICH_URL", ""), os.environ.get("DAWARICH_API_KEY", ""))


@app.get("/api/geotag")
async def geotag_info(check: bool = False):
    info = geotag.info()
    if check and geotag.dawarich:
        try:
            info["dawarich"] = await geotag.dawarich.health()
        except DawarichError as e:
            info["dawarich"] = {"ok": False, "error": str(e)}
    return info


@app.put("/api/geotag/settings")
async def geotag_settings(body: dict = Body(...)):
    try:
        geotag.update_settings(body)
    except (ValueError, TypeError) as e:
        raise HTTPException(400, str(e))
    return geotag.info()


@app.post("/api/geotag/scan")
async def geotag_scan(body: dict = Body(...)):
    try:
        return await geotag.scan(body.get("start") or None, body.get("end") or None)
    except DawarichError as e:
        raise HTTPException(502, str(e))


@app.post("/api/geotag/apply")
async def geotag_apply(body: dict = Body(...)):
    items = body.get("items") or []
    if not items:
        raise HTTPException(400, "Keine Fotos ausgewählt")
    return await geotag.apply(items)


@app.get("/api/geotag/suggest/{asset_id}")
async def geotag_suggest(asset_id: str):
    """Where was I when this photo was taken? (develop view)"""
    if not geotag.dawarich:
        raise HTTPException(400, "Dawarich ist nicht eingerichtet")
    a = await immich.asset(asset_id)
    try:
        return await geotag.suggest(a)
    except DawarichError as e:
        raise HTTPException(502, str(e))


@app.put("/api/geotag/asset/{asset_id}")
async def geotag_set(asset_id: str, body: dict = Body(...)):
    """Set the location of a photo and of its saved versions."""
    try:
        lat, lon = float(body["lat"]), float(body["lon"])
    except (KeyError, TypeError, ValueError):
        raise HTTPException(400, "lat/lon fehlen")
    if not (-90 <= lat <= 90 and -180 <= lon <= 180):
        raise HTTPException(400, "ungültige Koordinaten")
    meta = await immich.get_metadata(asset_id, META_KEY) or {}
    ids = [asset_id] + [v["editId"] for v in await _live_versions(meta)] if meta else [asset_id]
    res = await geotag.apply([{"id": i, "lat": lat, "lon": lon} for i in ids])
    if asset_id not in res["tagged"]:
        raise HTTPException(502, res["failed"][0]["error"] if res["failed"] else "fehlgeschlagen")
    return {"ok": True, "tagged": res["tagged"], "lat": lat, "lon": lon}


@app.post("/api/geotag/run")
async def geotag_run():
    if not geotag.dawarich:
        raise HTTPException(400, "Dawarich ist nicht eingerichtet")
    res = await geotag.run_auto(force=True)
    if res is None:
        raise HTTPException(409, "Läuft bereits")
    return {**geotag.info(), "result": res}


# ------------------------------------------------------------------ static
_NO_STORE = {"Cache-Control": "no-cache, no-store, must-revalidate"}


@app.get("/")
async def index():
    html = (STATIC / "index.html").read_text(encoding="utf-8")
    html = html.replace("{{VERSION}}", APP_VERSION)
    return Response(html, media_type="text/html; charset=utf-8", headers=_NO_STORE)


@app.get("/favicon.ico")
async def favicon():
    return FileResponse(STATIC / "icons" / "icon-192.png", media_type="image/png")


@app.get("/version.json")
async def version():
    return JSONResponse({"version": APP_VERSION}, headers=_NO_STORE)


@app.get("/sw.js")
async def service_worker():
    js = (STATIC / "sw.js").read_text(encoding="utf-8").replace("{{VERSION}}", APP_VERSION)
    return Response(js, media_type="text/javascript", headers={**_NO_STORE, "Service-Worker-Allowed": "/"})


@app.get("/manifest.webmanifest")
async def manifest():
    return FileResponse(STATIC / "manifest.webmanifest", media_type="application/manifest+json", headers={"Cache-Control": "no-cache"})


app.mount("/static", StaticFiles(directory=STATIC), name="static")
