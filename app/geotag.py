"""Geotagging from a Dawarich location history.

Photos in Immich without a location get the position Dawarich recorded at the
moment the photo was taken (nearest point, or interpolated between the points
before and after). The location is written through the Immich API
(PUT /assets/{id} latitude/longitude); Immich stores it in its database and
the XMP sidecar, the original file is not touched.

Time: if the photo carries a time zone, Immich's dateTimeOriginal is the real
instant. Cameras often write no zone - Immich then stores the wall-clock time
as if it were UTC. For those photos the wall-clock time (localDateTime) is
interpreted in the configured default time zone.
"""
from __future__ import annotations

import asyncio
import bisect
import json
import logging
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import httpx

log = logging.getLogger("darkroom.geotag")

DEFAULTS = {
    "tolerance": 30,  # minutes: max. distance in time to a Dawarich point
    "timezone": "Europe/Berlin",  # for photos without time zone in their EXIF data
    "auto": False,  # tag new uploads automatically
    "interval": 6,  # hours between automatic runs
    "maxAccuracy": 0,  # m; ignore points less accurate than this (0 = all)
}


class DawarichError(Exception):
    pass


class Dawarich:
    def __init__(self, url: str, api_key: str):
        self.url = url.rstrip("/")
        self.key = api_key
        self.client = httpx.AsyncClient(base_url=self.url, timeout=httpx.Timeout(30.0, read=120.0))

    async def close(self):
        await self.client.aclose()

    async def health(self) -> dict:
        try:
            r = await self.client.get("/api/v1/points", params={"api_key": self.key, "per_page": 1, "order": "desc"})
        except httpx.HTTPError as e:
            raise DawarichError(f"Dawarich nicht erreichbar: {e}") from e
        if r.status_code == 401:
            raise DawarichError("Dawarich: API-Key ungültig")
        if r.status_code >= 400:
            raise DawarichError(f"Dawarich: HTTP {r.status_code}")
        pts = r.json()
        last = pts[0] if pts else None
        return {"ok": True, "lastPoint": last and _ts(last)}

    async def points(self, start: float, end: float) -> list[tuple[float, float, float, float | None]]:
        """(timestamp, lat, lon, accuracy) between two unix times, sorted."""
        out, page = [], 1
        fmt = lambda t: datetime.fromtimestamp(t, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")  # noqa: E731
        while True:
            params = {"api_key": self.key, "start_at": fmt(start), "end_at": fmt(end),
                      "per_page": 2000, "page": page, "order": "asc"}
            try:
                r = await self.client.get("/api/v1/points", params=params)
            except httpx.HTTPError as e:
                raise DawarichError(f"Dawarich nicht erreichbar: {e}") from e
            if r.status_code == 401:
                raise DawarichError("Dawarich: API-Key ungültig")
            if r.status_code >= 400:
                raise DawarichError(f"Dawarich: HTTP {r.status_code} {r.text[:200]}")
            for p in r.json():
                try:
                    lat, lon = float(p["latitude"]), float(p["longitude"])
                except (KeyError, TypeError, ValueError):
                    continue
                t = _ts(p)
                if t is not None:
                    out.append((t, lat, lon, p.get("accuracy")))
            total = int(r.headers.get("X-Total-Pages") or 1)
            if page >= total:
                break
            page += 1
        out.sort()
        return out


def _ts(p: dict) -> float | None:
    t = p.get("timestamp")
    if isinstance(t, (int, float)):
        return float(t)
    if isinstance(t, str):
        try:
            return float(t) if t.replace(".", "", 1).isdigit() else datetime.fromisoformat(t.replace("Z", "+00:00")).timestamp()
        except ValueError:
            return None
    return None


def _parse(s: str | None) -> datetime | None:
    if not s:
        return None
    try:
        return datetime.fromisoformat(s.replace("Z", "+00:00"))
    except ValueError:
        return None


def taken_at(asset: dict, default_tz: str) -> float | None:
    """Unix time when the photo was taken (see module docstring)."""
    exif = asset.get("exifInfo") or {}
    if exif.get("timeZone"):
        d = _parse(exif.get("dateTimeOriginal")) or _parse(asset.get("fileCreatedAt"))
        return d.timestamp() if d else None
    local = _parse(asset.get("localDateTime")) or _parse(exif.get("dateTimeOriginal"))
    if not local:
        return None
    try:
        tz = ZoneInfo(default_tz)
    except (ZoneInfoNotFoundError, ValueError):
        tz = timezone.utc
    return local.replace(tzinfo=None).replace(tzinfo=tz).timestamp()


def has_location(asset: dict) -> bool:
    e = asset.get("exifInfo") or {}
    return e.get("latitude") is not None and e.get("longitude") is not None


def match(points: list, t: float, tol: float, max_acc: float = 0) -> dict | None:
    """Location at time t: interpolated between the neighbouring points if both
    are within the tolerance, otherwise the nearest one."""
    if max_acc:
        points = [p for p in points if p[3] is None or p[3] <= max_acc]
    if not points:
        return None
    ts = [p[0] for p in points]
    i = bisect.bisect_left(ts, t)
    before = points[i - 1] if i > 0 else None
    after = points[i] if i < len(points) else None
    if before and after and t - before[0] <= tol and after[0] - t <= tol:
        span = after[0] - before[0]
        k = 0 if span <= 0 else (t - before[0]) / span
        lat = before[1] + (after[1] - before[1]) * k
        lon = before[2] + (after[2] - before[2]) * k
        return {"lat": round(lat, 6), "lon": round(lon, 6), "dt": round(min(t - before[0], after[0] - t)), "method": "interpoliert"}
    best = min((p for p in (before, after) if p), key=lambda p: abs(p[0] - t))
    if abs(best[0] - t) > tol:
        return None
    return {"lat": round(best[1], 6), "lon": round(best[2], 6), "dt": round(abs(best[0] - t)), "method": "nächster Punkt"}


class Geotagger:
    def __init__(self, immich_getter, data_dir: Path, url: str, api_key: str):
        self.immich = immich_getter
        self.path = data_dir / "geotag.json"
        self.dawarich = Dawarich(url, api_key) if url and api_key else None
        self.state = {"settings": dict(DEFAULTS), "lastRun": None, "lastResult": None, "lastCheck": None}
        try:
            saved = json.loads(self.path.read_text())
            self.state.update({k: v for k, v in saved.items() if k != "settings"})
            self.state["settings"].update(saved.get("settings") or {})
        except (OSError, ValueError):
            pass
        self.running = False
        self.task: asyncio.Task | None = None

    @property
    def settings(self) -> dict:
        return self.state["settings"]

    def save(self):
        self.path.write_text(json.dumps(self.state))

    def update_settings(self, s: dict):
        cur = self.settings
        if "tolerance" in s:
            cur["tolerance"] = max(1, min(720, int(s["tolerance"])))
        if "timezone" in s:
            try:
                ZoneInfo(str(s["timezone"]))
            except (ZoneInfoNotFoundError, ValueError):
                raise ValueError(f"Unbekannte Zeitzone: {s['timezone']}")
            cur["timezone"] = str(s["timezone"])
        if "auto" in s:
            cur["auto"] = bool(s["auto"])
        if "interval" in s:
            cur["interval"] = max(1, min(168, int(s["interval"])))
        if "maxAccuracy" in s:
            cur["maxAccuracy"] = max(0, int(s["maxAccuracy"] or 0))
        self.save()

    # -------------------------------------------------------------- scan / apply
    async def _assets(self, body: dict, limit: int = 20000) -> list[dict]:
        """Immich assets without a location (photos and videos)."""
        out, page = [], 1
        while len(out) < limit:
            res = await self.immich().search_metadata({**body, "page": page, "size": 500, "withExif": True, "isOffline": False})
            a = res["assets"]
            out += [x for x in a["items"] if not has_location(x) and not x.get("isTrashed")]
            if not a.get("nextPage"):
                break
            page = int(a["nextPage"])
        return out

    async def scan(self, start: str | None = None, end: str | None = None, created_after: str | None = None) -> dict:
        if not self.dawarich:
            raise DawarichError("Dawarich ist nicht eingerichtet (DAWARICH_URL / DAWARICH_API_KEY)")
        s = self.settings
        tol = s["tolerance"] * 60
        body: dict = {"order": "asc"}
        if start:
            body["takenAfter"] = start
        if end:
            body["takenBefore"] = end
        if created_after:
            body["createdAfter"] = created_after
        assets = await self._assets(body)
        items = []
        for a in assets:
            t = taken_at(a, s["timezone"])
            if t is not None:
                items.append((t, a))
        items.sort(key=lambda x: x[0])
        # one Dawarich request per cluster of photos close in time
        clusters: list[list] = []
        for t, a in items:
            if clusters and t - clusters[-1][-1][0] <= 2 * tol + 6 * 3600:
                clusters[-1].append((t, a))
            else:
                clusters.append([(t, a)])
        matches, unmatched = [], 0
        for cl in clusters:
            pts = await self.dawarich.points(cl[0][0] - tol, cl[-1][0] + tol)
            for t, a in cl:
                m = match(pts, t, tol, s.get("maxAccuracy") or 0)
                if not m:
                    unmatched += 1
                    continue
                matches.append({
                    "id": a["id"], "name": a.get("originalFileName"), "type": a.get("type"),
                    "taken": datetime.fromtimestamp(t, timezone.utc).isoformat().replace("+00:00", "Z"),
                    "zone": (a.get("exifInfo") or {}).get("timeZone") or s["timezone"] + " (angenommen)",
                    **m,
                })
        return {"matches": matches, "withoutLocation": len(items), "unmatched": unmatched, "scannedAt": time.time()}

    async def suggest(self, asset: dict) -> dict:
        """Dawarich location for one photo (also when it already has one)."""
        s = self.settings
        tol = s["tolerance"] * 60
        t = taken_at(asset, s["timezone"])
        zone = (asset.get("exifInfo") or {}).get("timeZone") or s["timezone"] + " (angenommen)"
        if t is None:
            return {"match": None, "reason": "Kein Aufnahmedatum"}
        taken = datetime.fromtimestamp(t, timezone.utc).isoformat().replace("+00:00", "Z")
        # look wider than the tolerance to tell the user how far the nearest point is
        pts = await self.dawarich.points(t - max(tol, 6 * 3600), t + max(tol, 6 * 3600))
        m = match(pts, t, tol, s.get("maxAccuracy") or 0)
        out = {"match": m, "taken": taken, "zone": zone, "tolerance": s["tolerance"]}
        if not m:
            near = min(pts, key=lambda p: abs(p[0] - t)) if pts else None
            out["reason"] = (f"Nächster Dawarich-Punkt {round(abs(near[0] - t) / 60)} min entfernt (erlaubt: {s['tolerance']} min)"
                             if near else "Keine Dawarich-Punkte in ±6 Stunden um die Aufnahmezeit")
            if near:
                out["nearest"] = {"lat": round(near[1], 6), "lon": round(near[2], 6), "dt": round(abs(near[0] - t)), "method": "nächster Punkt (außerhalb der Toleranz)"}
        return out

    async def apply(self, items: list[dict]) -> dict:
        sem = asyncio.Semaphore(4)
        done, failed = [], []

        async def one(it):
            async with sem:
                try:
                    lat, lon = float(it["lat"]), float(it["lon"])
                    if not (-90 <= lat <= 90 and -180 <= lon <= 180):
                        raise ValueError("ungültige Koordinaten")
                    await self.immich().update_asset(str(it["id"]), {"latitude": lat, "longitude": lon})
                    done.append(it["id"])
                except Exception as e:
                    failed.append({"id": it.get("id"), "error": str(e)[:200]})

        await asyncio.gather(*(one(it) for it in items))
        return {"tagged": done, "failed": failed}

    # -------------------------------------------------------------- automatic mode
    async def run_auto(self, force: bool = False) -> dict | None:
        """Tag photos uploaded since the last run (first run: last 30 days)."""
        if self.running or not self.dawarich:
            return None
        self.running = True
        try:
            since = self.state.get("lastCheck")
            start = datetime.now(timezone.utc)
            created_after = since or (start - timedelta(days=30)).isoformat().replace("+00:00", "Z")
            # a little overlap: uploads still being processed by Immich
            ca = (_parse(created_after) - timedelta(hours=2)).isoformat().replace("+00:00", "Z")
            res = await self.scan(created_after=ca)
            applied = await self.apply(res["matches"]) if res["matches"] else {"tagged": [], "failed": []}
            self.state["lastCheck"] = start.isoformat().replace("+00:00", "Z")
            self.state["lastRun"] = time.time()
            self.state["lastResult"] = {
                "checked": res["withoutLocation"], "tagged": len(applied["tagged"]),
                "failed": len(applied["failed"]), "unmatched": res["unmatched"],
            }
            self.save()
            log.info("geotag auto run: %s", self.state["lastResult"])
            return self.state["lastResult"]
        except Exception as e:
            log.warning("geotag auto run failed: %s", e)
            self.state["lastRun"] = time.time()
            self.state["lastResult"] = {"error": str(e)[:300]}
            self.save()
            return self.state["lastResult"]
        finally:
            self.running = False

    async def loop(self):
        await asyncio.sleep(60)  # let the app start
        while True:
            s = self.settings
            due = (self.state.get("lastRun") or 0) + s["interval"] * 3600
            if s["auto"] and time.time() >= due:
                await self.run_auto()
            await asyncio.sleep(300)

    def start(self):
        if self.dawarich and not self.task:
            self.task = asyncio.create_task(self.loop())

    def info(self) -> dict:
        return {
            "configured": bool(self.dawarich),
            "url": self.dawarich.url if self.dawarich else None,
            "settings": self.settings,
            "lastRun": self.state.get("lastRun"),
            "lastResult": self.state.get("lastResult"),
            "running": self.running,
        }
