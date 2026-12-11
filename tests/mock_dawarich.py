"""Minimal Dawarich mock: GET /api/v1/points (api_key, start_at, end_at, paging).

Track: a point every 10 minutes on 2023-05-01 and 2023-05-03 (none on 05-02).
latitude = 50 + UTC hour/100 (so the matched time can be read from it),
longitude = 10 + day/100.  Usage: uvicorn tests.mock_dawarich:app --port 2284
"""
import math
from datetime import datetime, timedelta, timezone
from fastapi import FastAPI, Query
from fastapi.responses import JSONResponse

app = FastAPI()
KEY = "dw-key"
POINTS = []
for day in (1, 3):
    t0 = datetime(2023, 5, day, tzinfo=timezone.utc)
    for k in range(0, 24 * 6):
        t = t0 + timedelta(minutes=10 * k)
        POINTS.append({"id": len(POINTS) + 1, "timestamp": int(t.timestamp()),
                       "latitude": str(round(50 + (t.hour + t.minute / 60) / 100, 6)),
                       "longitude": str(round(10 + day / 100, 6)), "accuracy": 10})


def parse(s):
    return datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp()


@app.get("/api/v1/points")
def points(api_key: str = "", start_at: str = None, end_at: str = None, page: int = 1, per_page: int = 100, order: str = "desc"):
    if api_key != KEY:
        return JSONResponse({"error": "unauthorized"}, status_code=401)
    pts = POINTS
    if start_at: pts = [p for p in pts if p["timestamp"] >= parse(start_at)]
    if end_at: pts = [p for p in pts if p["timestamp"] <= parse(end_at)]
    pts = sorted(pts, key=lambda p: p["timestamp"], reverse=order != "asc")
    pages = max(1, math.ceil(len(pts) / per_page))
    chunk = pts[(page - 1) * per_page: page * per_page]
    return JSONResponse(chunk, headers={"X-Current-Page": str(page), "X-Total-Pages": str(pages)})
