"""'Aufräumen': find originals that have a saved Darkroom edit, so they can be
moved to the Immich trash (e.g. to free the space used by RAW files).

An edit is recognised by its asset metadata `darkroom.sourceId`, which every
export writes.  Candidates are found via the filename search (`_edit`), so
the scan also covers edits saved before this feature existed.
"""
from __future__ import annotations

import asyncio
import json
import logging
import time
from pathlib import Path

from . import engine as E
from .immich import Immich, ImmichError

log = logging.getLogger("darkroom.cleanup")
META_KEY = "darkroom"
CONCURRENCY = 8


async def _gather_limited(coros, limit=CONCURRENCY):
    sem = asyncio.Semaphore(limit)

    async def run(c):
        async with sem:
            return await c

    return await asyncio.gather(*(run(c) for c in coros), return_exceptions=True)


def _size(asset: dict) -> int | None:
    return (asset.get("exifInfo") or {}).get("fileSizeInByte")


def _slim(asset: dict) -> dict:
    return {
        "id": asset["id"],
        "name": asset.get("originalFileName"),
        "size": _size(asset),
        "date": asset.get("localDateTime") or asset.get("fileCreatedAt"),
        "raw": E.is_raw_name(asset.get("originalFileName") or ""),
        "external": bool(asset.get("libraryId")),
        "favorite": asset.get("isFavorite"),
    }


class Cleanup:
    def __init__(self, immich_getter, data_dir: Path):
        self._immich = immich_getter
        self.path = data_dir / "cleanup.json"
        self.result: dict | None = None
        self.lock = asyncio.Lock()
        if self.path.exists():
            try:
                self.result = json.loads(self.path.read_text())
            except Exception:
                self.result = None

    @property
    def immich(self) -> Immich:
        return self._immich()

    async def _edit_candidates(self) -> list[dict]:
        out, page = [], 1
        while True:
            res = await self.immich.search_metadata(
                {"originalFileName": "_edit", "type": "IMAGE", "withExif": True, "page": page, "size": 1000}
            )
            items = res["assets"]["items"]
            out.extend(items)
            if not res["assets"].get("nextPage") or not items:
                return out
            page += 1

    async def scan(self) -> dict:
        async with self.lock:
            t0 = time.time()
            cands = await self._edit_candidates()
            metas = await _gather_limited(self.immich.get_metadata(a["id"], META_KEY) for a in cands)
            edits: dict[str, list] = {}
            for a, m in zip(cands, metas):
                if isinstance(m, Exception) or not m or not m.get("sourceId"):
                    continue
                if a.get("isTrashed"):
                    continue
                edits.setdefault(m["sourceId"], []).append((m.get("savedAt") or "", a))

            src_ids = list(edits)
            originals = await _gather_limited(self.immich.asset(i) for i in src_ids)
            items = []
            for sid, orig in zip(src_ids, originals):
                if isinstance(orig, Exception) or not orig or orig.get("isTrashed"):
                    continue
                saved_at, edit = max(edits[sid], key=lambda x: x[0])
                items.append({
                    "original": _slim(orig),
                    "edit": _slim(edit),
                    "editCount": len(edits[sid]),
                    "editIds": [e["id"] for _, e in edits[sid]],
                    "savedAt": saved_at,
                })
            items.sort(key=lambda x: x["original"]["date"] or "", reverse=True)
            self.result = {"items": items, "scannedAt": time.time(), "seconds": round(time.time() - t0, 1)}
            self.path.write_text(json.dumps(self.result))
            log.info("cleanup scan: %d candidates, %d originals with edits (%.1fs)", len(cands), len(items), time.time() - t0)
            return self.result

    async def trash(self, original_ids: list[str]) -> dict:
        """Move originals to the Immich trash - only those that (still) have a
        non-trashed Darkroom edit.  Everything is re-checked against Immich."""
        if not self.result:
            raise ValueError("Bitte zuerst scannen")
        known = {it["original"]["id"]: it for it in self.result["items"]}
        wanted = [i for i in dict.fromkeys(original_ids) if i in known]
        skipped = [i for i in original_ids if i not in known]

        async def check(oid):
            try:
                return await _check(oid)
            except Exception as e:  # missing asset, network ...
                log.warning("cleanup check %s failed: %s", oid, e)
                return oid, False

        async def _check(oid):
            it = known[oid]
            orig = await self.immich.asset(oid)
            edit = await self.immich.asset(it["edit"]["id"])
            meta = await self.immich.get_metadata(edit["id"], META_KEY) or {}
            ok = (
                not orig.get("isTrashed")
                and not edit.get("isTrashed")
                and meta.get("sourceId") == oid
            )
            return oid, ok

        checks = await _gather_limited(check(i) for i in wanted)
        ok_ids = []
        for oid, ok in checks:
            (ok_ids if ok else skipped).append(oid)

        freed = 0
        for i in range(0, len(ok_ids), 200):
            chunk = ok_ids[i : i + 200]
            await self.immich.trash(chunk)
            freed += sum(known[o]["original"]["size"] or 0 for o in chunk)
        self.result["items"] = [it for it in self.result["items"] if it["original"]["id"] not in set(ok_ids)]
        self.path.write_text(json.dumps(self.result))
        log.info("cleanup: moved %d originals to trash (%d bytes), skipped %d", len(ok_ids), freed, len(skipped))
        return {"trashed": ok_ids, "skipped": skipped, "bytes": freed}
