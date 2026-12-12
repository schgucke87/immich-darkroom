"""Minimal Immich v3.4 API mock for end-to-end tests (not a full server).

Usage: MOCK_DIR=/path/with/images uvicorn tests.mock_immich:app --port 2283
"""
import hashlib, io, json, os, uuid, base64
from datetime import datetime, timezone
from pathlib import Path
from fastapi import FastAPI, Request, HTTPException, Form, UploadFile, File
from fastapi.responses import Response, JSONResponse

app = FastAPI()
KEY = os.environ.get("MOCK_KEY", "test-key")
ASSETS, ALBUMS, STACKS, META, TAGS = {}, {}, {}, {}, {}
LOG = []

def now(): return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")

CAMS = {"jpg": {"make": "Google", "model": "Pixel 10 Pro"},
        "cr2": {"make": "Canon", "model": "EOS 5D", "lensModel": "EF24-105mm f/4L IS USM", "focalLength": 24, "fNumber": 4},
        "nef": {"make": "Nikon", "model": "Z 6", "lensModel": "NIKKOR Z 24-70mm f/4 S", "focalLength": 35, "fNumber": 5.6}}

def add_asset(name, data, created="2023-05-01T10:00:00.000Z", fav=False):
    aid = str(uuid.uuid4())
    ASSETS[aid] = {"id": aid, "originalFileName": name, "data": data, "type": "IMAGE",
        "checksum": base64.b64encode(hashlib.sha1(data).digest()).decode(), "fileCreatedAt": created,
        "fileModifiedAt": created, "localDateTime": created, "isFavorite": fav, "isTrashed": False,
        "stackId": None, "albums": set(), "tags": set(), "createdAt": now(),
        "exifInfo": {**CAMS.get(name.rsplit(".", 1)[-1].lower(), {"make": "Test", "model": "Cam"}), "description": "", "fileSizeInByte": len(data), "rating": None,
                     "city": None, "country": None,
                     "dateTimeOriginal": created, "latitude": None, "longitude": None,
                     # like Immich: phones write a time zone, many cameras do not
                     "timeZone": "Europe/Berlin" if name.lower().endswith(".jpg") else None}}
    return aid

@app.middleware("http")
async def auth(request: Request, call_next):
    if request.headers.get("x-api-key") != KEY:
        return JSONResponse({"message": "Invalid API key"}, status_code=401)
    LOG.append(f"{request.method} {request.url.path}")
    return await call_next(request)

def dto(a, with_stack=True):
    # like Immich: search results carry no stack information
    st = STACKS.get(a["stackId"]) if a["stackId"] and with_stack else None
    return {k: v for k, v in a.items() if k not in ("data", "albums", "stackId", "tags", "dims")} | {
        "tags": [tag_dto(TAGS[t]) for t in sorted(a["tags"])],
        "originalMimeType": "image/jpeg", "width": _dims(a)[0], "height": _dims(a)[1], "ownerId": "u1", "thumbhash": None,
        "stack": {"id": st["id"], "primaryAssetId": st["primaryAssetId"], "assetCount": len(st["assets"])} if st else None}

def _dims(a):
    """like Immich: the photo's pixel size"""
    if "dims" not in a:
        w = h = 100
        try:
            if a["originalFileName"].lower().endswith((".jpg", ".jpeg", ".png")):
                from PIL import Image
                w, h = Image.open(io.BytesIO(a["data"])).size
            else:
                import rawpy
                with rawpy.imread(io.BytesIO(a["data"])) as r:
                    w, h = r.sizes.width, r.sizes.height
        except Exception:
            pass
        a["dims"] = (w, h)
    return a["dims"]

@app.on_event("startup")
def load():
    d = Path(os.environ.get("MOCK_DIR", "."))
    for i, f in enumerate(sorted(d.iterdir())):
        if f.is_file():
            add_asset(f.name, f.read_bytes(), created=f"2023-05-{i+1:02d}T10:00:00.000Z", fav=(i == 0))
    ids = list(ASSETS)
    ALBUMS["a1"] = {"id": str(uuid.uuid4()), "albumName": "Urlaub", "assets": set(ids[:1])}
    for aid in ids[:1]: ASSETS[aid]["albums"].add(ALBUMS["a1"]["id"])

@app.get("/api/server/version")
def version(): return {"major": 3, "minor": 4, "patch": 2}

@app.get("/api/users/me")
def me(): return {"id": "u1", "name": "Test", "email": "t@example.com"}

@app.post("/api/search/smart")
def smart(): return JSONResponse({"message": "Smart search is not enabled"}, status_code=400)

@app.post("/api/search/metadata")
async def search(req: Request):
    b = await req.json()
    items = [a for a in ASSETS.values() if not a["isTrashed"]]
    if b.get("originalFileName"): items = [a for a in items if b["originalFileName"].lower() in a["originalFileName"].lower()]
    if b.get("albumIds"): items = [a for a in items if set(b["albumIds"]) & {al["id"] for al in ALBUMS.values() if a["id"] in al["assets"]}]
    if b.get("isFavorite"): items = [a for a in items if a["isFavorite"]]
    if b.get("takenAfter"): items = [a for a in items if a["fileCreatedAt"] >= b["takenAfter"][:19]]
    if b.get("takenBefore"): items = [a for a in items if a["fileCreatedAt"] <= b["takenBefore"][:19] + "Z"]
    if b.get("createdAfter"): items = [a for a in items if a["createdAt"] >= b["createdAfter"][:19]]
    for k in ("make", "model", "lensModel", "city", "country"):
        if k in b: items = [a for a in items if a["exifInfo"].get(k) == b[k]]
    if "rating" in b: items = [a for a in items if a["exifInfo"].get("rating") == b["rating"]]
    if b.get("tagIds"): items = [a for a in items if set(b["tagIds"]) <= a["tags"]]
    if b.get("description"): items = [a for a in items if b["description"].lower() in (a["exifInfo"].get("description") or "").lower()]
    if b.get("isNotInAlbum"): items = [a for a in items if not any(a["id"] in al["assets"] for al in ALBUMS.values())]
    items.sort(key=lambda a: a["fileCreatedAt"], reverse=b.get("order") != "asc")
    page, size = b.get("page", 1), b.get("size", 100)
    chunk = items[(page - 1) * size: page * size]
    return {"albums": {"items": [], "count": 0, "total": 0, "facets": []}, "assets": {"items": [dto(a, with_stack=False) for a in chunk], "count": len(chunk), "total": len(items), "facets": [], "nextPage": str(page + 1) if page * size < len(items) else None, "nextCursor": None}}

@app.get("/api/search/suggestions")
def suggestions(type: str, make: str = None, model: str = None, country: str = None):
    key = {"camera-make": "make", "camera-model": "model", "camera-lens-model": "lensModel", "country": "country", "city": "city", "state": "state"}[type]
    vals = {a["exifInfo"].get(key) for a in ASSETS.values() if not a["isTrashed"] and (not make or a["exifInfo"].get("make") == make)}
    return sorted(v for v in vals if v)

@app.put("/api/albums/{alid}/assets")
async def album_add(alid: str, req: Request):
    b = await req.json()
    al = next(x for x in ALBUMS.values() if x["id"] == alid)
    out = []
    for i in b["ids"]:
        out.append({"id": i, "success": i not in al["assets"], **({} if i not in al["assets"] else {"error": "duplicate"})})
        al["assets"].add(i)
    return out

@app.delete("/api/albums/{alid}/assets")
async def album_remove(alid: str, req: Request):
    b = await req.json()
    al = next(x for x in ALBUMS.values() if x["id"] == alid)
    for i in b["ids"]: al["assets"].discard(i)
    return [{"id": i, "success": True} for i in b["ids"]]

@app.post("/api/albums")
async def album_create(req: Request):
    b = await req.json()
    aid = str(uuid.uuid4())
    ALBUMS[aid] = {"id": aid, "albumName": b["albumName"], "assets": set(b.get("assetIds") or [])}
    return {"id": aid, "albumName": b["albumName"], "assetCount": len(ALBUMS[aid]["assets"])}

@app.get("/api/albums")
def albums(assetId: str | None = None):
    return [{"id": al["id"], "albumName": al["albumName"], "assetCount": len(al["assets"]), "updatedAt": now(), "albumThumbnailAssetId": next(iter(sorted(al["assets"])), None)}
            for al in ALBUMS.values() if not assetId or assetId in al["assets"]]

def get(aid):
    if aid not in ASSETS: raise HTTPException(404, "not found")
    return ASSETS[aid]

@app.get("/api/assets/{aid}")
def asset(aid: str): return dto(get(aid))

@app.get("/api/assets/{aid}/original")
def original(aid: str): return Response(get(aid)["data"], media_type="application/octet-stream")

THUMBS = {}
@app.get("/api/assets/{aid}/thumbnail")
def thumbnail(aid: str, size: str = "thumbnail"):
    a = get(aid)
    key = (aid, size == "preview")
    if key not in THUMBS:
        import sys; sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
        from app import engine as E
        dec = E.decode_bytes(a["data"], a["originalFileName"])
        # like Immich: thumbnail 250 px (here 400), preview 1440 px
        p = E.resize_long(dec.img, 1440 if size == "preview" else 400)
        THUMBS[key] = E.to_jpeg(E.render(p, E.blur_maps(p), dec.mode, E.default_recipe(dec.mode), spatial=False), 90 if size == "preview" else 80)
    return Response(THUMBS[key], media_type="image/jpeg")

@app.post("/api/assets")
async def upload(assetData: UploadFile = File(...), fileCreatedAt: str = Form(...), fileModifiedAt: str = Form(...),
                 filename: str = Form(None), metadata: str = Form(None), deviceAssetId: str = Form(None), deviceId: str = Form(None)):
    data = await assetData.read()
    aid = add_asset(filename or assetData.filename, data, created=fileCreatedAt)
    if metadata:
        for it in json.loads(metadata): META[(aid, it["key"])] = it["value"]
    return JSONResponse({"id": aid, "status": "created"}, status_code=201)

@app.put("/api/assets/copy")
async def copy(req: Request):
    b = await req.json()
    s, t = get(b["sourceId"]), get(b["targetId"])
    if b.get("albums", True):
        for al in ALBUMS.values():
            if s["id"] in al["assets"]: al["assets"].add(t["id"])
    if b.get("favorite", True): t["isFavorite"] = s["isFavorite"]
    return Response(status_code=204)

@app.put("/api/assets/{aid}")
async def update(aid: str, req: Request):
    b = await req.json(); a = get(aid)
    if "description" in b: a["exifInfo"]["description"] = b["description"]
    if "isFavorite" in b: a["isFavorite"] = b["isFavorite"]
    if "rating" in b: a["exifInfo"]["rating"] = b["rating"]
    if "latitude" in b: a["exifInfo"]["latitude"], a["exifInfo"]["longitude"] = b["latitude"], b["longitude"]
    return dto(a)

@app.put("/api/assets")
async def bulk_update(req: Request):
    b = await req.json()
    for i in b["ids"]:
        a = get(i)
        if "isFavorite" in b: a["isFavorite"] = b["isFavorite"]
        if "rating" in b: a["exifInfo"]["rating"] = b["rating"]
        if "description" in b: a["exifInfo"]["description"] = b["description"]
    return Response(status_code=204)

@app.post("/api/stacks")
async def stack(req: Request):
    ids = (await req.json())["assetIds"]
    assert len(ids) >= 2
    for st in list(STACKS.values()):
        if st["primaryAssetId"] in ids:
            ids += [x for x in st["assets"] if x not in ids]; del STACKS[st["id"]]
    sid = str(uuid.uuid4())
    STACKS[sid] = {"id": sid, "primaryAssetId": ids[0], "assets": ids}
    for st in STACKS.values():
        if st["id"] != sid: st["assets"] = [x for x in st["assets"] if x not in ids]
    for i in ids: get(i)["stackId"] = sid
    return JSONResponse({"id": sid, "primaryAssetId": ids[0], "assets": [dto(get(i)) for i in ids]}, status_code=201)

@app.get("/api/stacks")
def list_stacks():
    return [{"id": st["id"], "primaryAssetId": st["primaryAssetId"], "assets": [dto(get(i)) for i in st["assets"]]} for st in STACKS.values()]

@app.delete("/api/stacks/{sid}")
def delete_stack(sid: str):
    for i in STACKS.pop(sid)["assets"]: get(i)["stackId"] = None
    return Response(status_code=204)

@app.get("/api/stacks/{sid}")
def get_stack(sid: str):
    st = STACKS[sid]
    return {"id": sid, "primaryAssetId": st["primaryAssetId"], "assets": [dto(get(i)) for i in st["assets"]]}

@app.delete("/api/assets")
async def delete(req: Request):
    for i in (await req.json())["ids"]: get(i)["isTrashed"] = True
    return Response(status_code=204)

@app.get("/api/assets/{aid}/metadata/{key}")
def meta_get(aid: str, key: str):
    if (aid, key) not in META: raise HTTPException(404, "Asset metadata not found")
    return {"key": key, "value": META[(aid, key)], "updatedAt": now()}

@app.put("/api/assets/{aid}/metadata")
async def meta_put(aid: str, req: Request):
    for it in (await req.json())["items"]: META[(aid, it["key"])] = it["value"]
    return [{"key": k[1], "value": v, "updatedAt": now()} for k, v in META.items() if k[0] == aid]

def tag_dto(t): return {"id": t["id"], "name": t["value"].rsplit("/", 1)[-1], "value": t["value"], "parentId": t.get("parentId"), "createdAt": now(), "updatedAt": now()}

@app.get("/api/tags")
def tags(): return [tag_dto(t) for t in TAGS.values()]

@app.put("/api/tags")
async def tags_upsert(req: Request):
    out = []
    for name in (await req.json())["tags"]:
        parent = None
        parts = [p for p in name.split("/") if p]
        for i in range(len(parts)):
            v = "/".join(parts[:i + 1])
            t = next((x for x in TAGS.values() if x["value"] == v), None)
            if not t:
                tid = str(uuid.uuid4()); t = TAGS[tid] = {"id": tid, "value": v, "parentId": parent}
            parent = t["id"]
        out.append(tag_dto(t))
    return out

@app.put("/api/tags/assets")
async def tags_bulk(req: Request):
    b = await req.json(); n = 0
    for aid in b["assetIds"]:
        for tid in b["tagIds"]:
            if tid not in TAGS: raise HTTPException(400, "bad tag")
            if tid not in get(aid)["tags"]: get(aid)["tags"].add(tid); n += 1
    return {"count": n}

@app.delete("/api/tags/{tid}/assets")
async def tag_untag(tid: str, req: Request):
    ids = (await req.json())["ids"]
    for i in ids: get(i)["tags"].discard(tid)
    return [{"id": i, "success": True} for i in ids]

@app.get("/mock/state")
def state():
    return {"assets": {k: dto(v) | {"albums": [al["albumName"] for al in ALBUMS.values() if k in al["assets"]], "size": len(v["data"])} for k, v in ASSETS.items()},
            "stacks": STACKS, "tags": {t["id"]: t["value"] for t in TAGS.values()}, "meta": {f"{a}:{k}": v for (a, k), v in META.items()}, "log": LOG[-50:]}
