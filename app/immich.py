"""Thin async client for the parts of the Immich API (v3.x) we need."""
from __future__ import annotations

import json
import os
import uuid

import httpx


class ImmichError(RuntimeError):
    def __init__(self, status: int, message: str):
        super().__init__(f"Immich {status}: {message}")
        self.status = status


class Immich:
    def __init__(self, base_url: str, api_key: str):
        base = base_url.rstrip("/")
        if not base.endswith("/api"):
            base += "/api"
        self.base = base
        self.client = httpx.AsyncClient(
            base_url=base,
            headers={"x-api-key": api_key, "Accept": "application/json"},
            timeout=httpx.Timeout(30.0, read=300.0, write=300.0),
            follow_redirects=True,
        )

    async def close(self):
        await self.client.aclose()

    async def _req(self, method: str, path: str, **kw):
        r = await self.client.request(method, path, **kw)
        if r.status_code >= 400:
            try:
                msg = r.json().get("message", r.text)
            except Exception:
                msg = r.text
            raise ImmichError(r.status_code, str(msg)[:500])
        if r.status_code == 204 or not r.content:
            return None
        if r.headers.get("content-type", "").startswith("application/json"):
            return r.json()
        return r.content

    # ------------------------------------------------------------- reads
    async def version(self):
        return await self._req("GET", "/server/version")

    async def me(self):
        return await self._req("GET", "/users/me")

    async def asset(self, asset_id: str):
        return await self._req("GET", f"/assets/{asset_id}")

    async def albums(self, asset_id: str | None = None):
        params = {"assetId": asset_id} if asset_id else None
        return await self._req("GET", "/albums", params=params)

    async def suggestions(self, params: dict):
        return await self._req("GET", "/search/suggestions", params=params)

    async def album_add(self, album_id: str, ids: list[str]):
        return await self._req("PUT", f"/albums/{album_id}/assets", json={"ids": ids})

    async def album_remove(self, album_id: str, ids: list[str]):
        return await self._req("DELETE", f"/albums/{album_id}/assets", json={"ids": ids})

    async def album_create(self, name: str, ids: list[str]):
        return await self._req("POST", "/albums", json={"albumName": name, "assetIds": ids})

    async def search_metadata(self, body: dict):
        return await self._req("POST", "/search/metadata", json=body)

    async def search_smart(self, body: dict):
        return await self._req("POST", "/search/smart", json=body)

    async def stack(self, stack_id: str):
        return await self._req("GET", f"/stacks/{stack_id}")

    async def download_original(self, asset_id: str) -> bytes:
        return await self._req("GET", f"/assets/{asset_id}/original")

    async def stream_thumbnail(self, asset_id: str, size: str):
        req = self.client.build_request("GET", f"/assets/{asset_id}/thumbnail", params={"size": size})
        return await self.client.send(req, stream=True)

    async def get_metadata(self, asset_id: str, key: str):
        try:
            res = await self._req("GET", f"/assets/{asset_id}/metadata/{key}")
            return res.get("value") if res else None
        except ImmichError as e:
            if e.status in (400, 404):
                return None
            raise

    # ------------------------------------------------------------- writes
    async def put_metadata(self, asset_id: str, key: str, value: dict):
        return await self._req("PUT", f"/assets/{asset_id}/metadata", json={"items": [{"key": key, "value": value}]})

    async def upload(
        self,
        data: bytes,
        filename: str,
        mime: str,
        file_created_at: str,
        file_modified_at: str,
        metadata: list | None = None,
    ) -> dict:
        form = {
            "deviceAssetId": f"darkroom-{uuid.uuid4()}",
            "deviceId": "immich-darkroom",
            "fileCreatedAt": file_created_at,
            "fileModifiedAt": file_modified_at,
            "filename": filename,
        }
        if metadata:
            form["metadata"] = json.dumps(metadata)
        files = {"assetData": (filename, data, mime)}
        return await self._req("POST", "/assets", data=form, files=files)

    async def copy_asset(self, source_id: str, target_id: str):
        body = {
            "sourceId": source_id,
            "targetId": target_id,
            "albums": True,
            "sharedLinks": True,
            "favorite": True,
            "stack": False,
            "sidecar": False,
        }
        return await self._req("PUT", "/assets/copy", json=body)

    async def update_asset(self, asset_id: str, body: dict):
        return await self._req("PUT", f"/assets/{asset_id}", json=body)

    async def update_assets(self, ids: list[str], body: dict):
        return await self._req("PUT", "/assets", json={"ids": ids, **body})

    async def tags(self):
        return await self._req("GET", "/tags")

    async def tags_upsert(self, names: list[str]):
        return await self._req("PUT", "/tags", json={"tags": names})

    async def tags_assign(self, tag_ids: list[str], asset_ids: list[str]):
        return await self._req("PUT", "/tags/assets", json={"tagIds": tag_ids, "assetIds": asset_ids})

    async def tag_remove(self, tag_id: str, asset_ids: list[str]):
        return await self._req("DELETE", f"/tags/{tag_id}/assets", json={"ids": asset_ids})

    async def stacks(self):
        return await self._req("GET", "/stacks")

    async def delete_stack(self, stack_id: str):
        return await self._req("DELETE", f"/stacks/{stack_id}")

    async def create_stack(self, asset_ids: list[str]):
        return await self._req("POST", "/stacks", json={"assetIds": asset_ids})

    async def trash(self, asset_ids: list[str]):
        return await self._req("DELETE", "/assets", json={"ids": asset_ids, "force": False})


def from_env() -> Immich:
    url = os.environ.get("IMMICH_URL", "").strip()
    key = os.environ.get("IMMICH_API_KEY", "").strip()
    if not url or not key:
        raise SystemExit("IMMICH_URL and IMMICH_API_KEY must be set")
    return Immich(url, key)
