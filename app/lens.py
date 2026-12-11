"""Lens profile corrections (distortion, chromatic aberration, vignetting)
from the lensfun database.

A profile is turned into two small grids over the (oriented) source image,
sampled at texel centres u = (i + 0.5) / nx:
  a[..., 0:2]  G-channel offset (distorted - corrected) in normalised coords
  a[..., 2]    vignetting gain (multiply the linear image)
  b[..., 0:2]  R-channel offset, b[..., 2:4] B-channel offset
The browser uploads them as textures (bilinear), engine.py samples them the
same way, so preview and export match.
"""
from __future__ import annotations

import logging
import math
from functools import lru_cache

import numpy as np

log = logging.getLogger("darkroom.lens")

try:
    import lensfunpy

    _db = lensfunpy.Database()
except Exception as e:  # pragma: no cover - lensfun missing
    lensfunpy = None
    _db = None
    log.warning("lensfun not available: %s", e)

GRID = 40  # grid points along the long edge


def available() -> bool:
    return _db is not None


def _num(v, default=None):
    try:
        f = float(v)
        return f if math.isfinite(f) and f > 0 else default
    except (TypeError, ValueError):
        return default


def _lens_key(l) -> str:
    return f"{l.maker}|{l.model}"


_keys: dict = {}


def _by_key(key: str):
    if not _keys and _db:
        for l in _db.lenses:
            _keys.setdefault(_lens_key(l), l)
    return _keys.get(key)


def find(exif: dict, lens_id: str | None = None):
    """(camera, lens) for the EXIF data, or a lens chosen by the user."""
    if not _db:
        return None, None
    make, model = (exif.get("make") or "").strip(), (exif.get("model") or "").strip()
    cams = _db.find_cameras(make, model, loose_search=True) if make else []
    cam = cams[0] if cams else None
    lens = None
    if lens_id:
        lens = _by_key(lens_id)  # chosen by hand: any mount
    else:
        name = (exif.get("lensModel") or "").strip()
        if name and cam:
            found = _db.find_lenses(cam, None, name, loose_search=True)
            lens = found[0] if found else None
            if lens and lens.score < 15:  # loose match on very little: not trustworthy
                lens = None
        elif cam and cam.mount and "fixed lens" in cam.mount.lower():
            found = _db.find_lenses(cam)
            lens = found[0] if found else None
    return cam, lens


def search(q: str, limit: int = 40) -> list[dict]:
    if not _db or len(q.strip()) < 2:
        return []
    words = q.lower().split()
    out = []
    for l in _db.lenses:
        name = f"{l.maker} {l.model}".lower()
        if all(w in name for w in words):
            out.append({"id": _lens_key(l), "name": f"{l.maker} {l.model}" if l.maker.lower() not in l.model.lower() else l.model})
            if len(out) >= limit:
                break
    return out


@lru_cache(maxsize=64)
def _grids(lens_id: str, cam_key: str, crop: float, focal: float, aperture: float, w: int, h: int):
    cam = None
    if cam_key:
        mk, _, md = cam_key.partition("|")
        cams = _db.find_cameras(mk, md, loose_search=True)
        cam = cams[0] if cams else None
    lens = _by_key(lens_id)
    if lens is None:
        return None
    L = max(w, h)
    nx = max(4, round(GRID * w / L))
    ny = max(4, round(GRID * h / L))
    mod = lensfunpy.Modifier(lens, crop, w, h)
    mod.initialize(focal, aperture, 1000.0, scale=0.0, pixel_format=np.float32)
    a = np.zeros((ny, nx, 4), np.float32)
    b = np.zeros((ny, nx, 4), np.float32)
    has_geo = False
    for j in range(ny):
        v = (j + 0.5) / ny
        for i in range(nx):
            u = (i + 0.5) / nx
            x, y = u * w - 0.5, v * h - 0.5
            c = mod.apply_subpixel_geometry_distortion(x, y, 1, 1)
            if c is None:
                break
            has_geo = True
            c = c[0, 0]  # (3, 2): R, G, B -> (x, y) in pixels
            nu = (c[:, 0] + 0.5) / w - u
            nv = (c[:, 1] + 0.5) / h - v
            a[j, i, 0], a[j, i, 1] = nu[1], nv[1]
            b[j, i] = (nu[0] - nu[1], nv[0] - nv[1], nu[2] - nu[1], nv[2] - nv[1])
    # vignetting: modifier on a small image of the same shape (smooth, so the
    # size does not matter), applied to ones -> gain
    vm = lensfunpy.Modifier(lens, crop, nx, ny)
    vm.initialize(focal, aperture, 1000.0, scale=1.0, pixel_format=np.float32, flags=lensfunpy.ModifyFlags.VIGNETTING)
    ones = np.ones((ny, nx, 3), np.float32)
    has_vig = bool(vm.apply_color_modification(ones))
    a[..., 2] = ones[..., 1] if has_vig else 1.0
    a[..., 3] = 0.0
    has_tca = bool(np.abs(b).max() > 1e-7)
    return {
        "nx": nx, "ny": ny, "a": a, "b": b,
        "distortion": has_geo, "vignetting": has_vig, "tca": has_tca,
        "lens": f"{lens.maker} {lens.model}" if lens.maker.lower() not in lens.model.lower() else lens.model,
        "lensId": lens_id,
    }


def profile(exif: dict, w: int, h: int, lens_id: str | None = None) -> dict | None:
    """Correction grids for a photo of (oriented) size w x h, or None."""
    if not _db:
        return None
    cam, lens = find(exif, lens_id)
    if lens is None:
        return None
    focal = _num(exif.get("focalLength"), lens.min_focal or 50.0)
    aperture = _num(exif.get("fNumber"), lens.min_aperture or 5.6)
    crop = cam.crop_factor if cam else (lens.crop_factor or 1.0)
    cam_key = f"{cam.maker}|{cam.model}" if cam else ""
    try:
        g = _grids(_lens_key(lens), cam_key, float(crop), float(focal), float(aperture), int(w), int(h))
    except Exception as e:  # lensfun can choke on odd data: no correction then
        log.info("lens profile failed: %s", e)
        return None
    if g is None or not (g["distortion"] or g["vignetting"] or g["tca"]):
        return None
    camera = (cam.model if cam.model.lower().startswith(cam.maker.lower()) else f"{cam.maker} {cam.model}") if cam else None
    return {**g, "camera": camera, "focal": focal, "aperture": aperture}


def public(p: dict | None) -> dict | None:
    """JSON for the browser."""
    if not p:
        return None
    return {
        "nx": p["nx"], "ny": p["ny"],
        "a": [round(float(x), 7) for x in p["a"].reshape(-1)],
        "b": [round(float(x), 8) for x in p["b"].reshape(-1)],
        "distortion": p["distortion"], "vignetting": p["vignetting"], "tca": p["tca"],
        "lens": p["lens"], "lensId": p["lensId"], "camera": p["camera"], "focal": p["focal"], "aperture": p["aperture"],
    }
