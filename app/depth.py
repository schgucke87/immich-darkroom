"""Depth estimation for the lens blur ("Objektivunschärfe"), like Lightroom's
Lens Blur: a pretrained monocular depth network (Depth Anything V2 Small,
Apache-2.0) run with onnxruntime on the CPU.

The network returns relative inverse depth (disparity: larger = nearer). The
blur of a real lens grows linearly with the disparity difference to the focus
plane, so the map is used as it is, only normalised to 0..1 (1 = nearest).  It
is computed once per photo at the working size of the blur (long edge
LB_EDGE), its edges are snapped to the photo with a guided filter, and it is
stored as 8 bit.
"""
from __future__ import annotations

import logging
import os
import threading
import time
from pathlib import Path

import cv2
import numpy as np

from . import engine as E

log = logging.getLogger("darkroom.depth")

MODEL = Path(os.environ.get("DEPTH_MODEL", "/app/models/depth_anything_v2_vits.onnx"))
NET_EDGE = 518  # the network's training size (multiple of 14)
MEAN = np.array([0.485, 0.456, 0.406], np.float32)
STD = np.array([0.229, 0.224, 0.225], np.float32)

_sess = None
_lock = threading.Lock()


def info() -> dict:
    try:
        import onnxruntime  # noqa: F401
    except Exception:
        return {"available": False, "reason": "onnxruntime ist nicht installiert."}
    if not MODEL.exists():
        return {"available": False, "reason": f"Tiefenmodell fehlt ({MODEL.name}). Es wird beim Bauen des Docker-Images geladen."}
    return {"available": True, "model": "Depth Anything V2 Small"}


def session():
    global _sess
    with _lock:
        if _sess is None:
            import onnxruntime as ort

            inf = info()
            if not inf["available"]:
                raise RuntimeError(inf["reason"])
            so = ort.SessionOptions()
            so.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
            so.intra_op_num_threads = int(os.environ.get("DENOISE_THREADS") or os.cpu_count() or 4)
            _sess = ort.InferenceSession(str(MODEL), sess_options=so, providers=["CPUExecutionProvider"])
        return _sess


def _display(lin: np.ndarray) -> np.ndarray:
    """linear Rec.2020 -> roughly exposed sRGB 0..1 (what the network expects)"""
    y = lin @ E.YC
    med = float(np.median(y)) / E.RAW_BASELINE
    gain = float(np.clip(0.18 / max(med, 1e-4), 0.25, 16.0)) / E.RAW_BASELINE
    rgb = np.clip(lin @ E.M_2020_TO_709.T * np.float32(gain), 0, None)
    rgb = rgb / (1 + rgb * 0.15)  # soft shoulder, keeps bright skies readable
    return E.srgb_encode(np.clip(rgb, 0, 1))


def guided(I: np.ndarray, p: np.ndarray, r: int, eps: float) -> np.ndarray:
    """He et al. guided filter (gray guide): edges of p follow edges of I."""
    box = lambda a: cv2.boxFilter(a, -1, (2 * r + 1, 2 * r + 1), borderType=cv2.BORDER_REFLECT)
    mI, mp = box(I), box(p)
    a = (box(I * p) - mI * mp) / (box(I * I) - mI * mI + eps)
    b = mp - a * mI
    return box(a) * I + box(b)


def lb_size(w: int, h: int) -> tuple[int, int]:
    """working size of the lens blur (and of the depth map) for a WxH source"""
    s = min(1.0, E.LB_EDGE / max(w, h))
    return max(1, round(w * s)), max(1, round(h * s))


def estimate(lin: np.ndarray) -> np.ndarray:
    """lin: linear Rec.2020 source -> uint8 depth (255 = nearest), lb_size()"""
    t0 = time.time()
    H, W = lin.shape[:2]
    small = E.resize_long(lin, 1600)
    disp = _display(small)
    s = NET_EDGE / max(disp.shape[:2])
    nw = max(14, int(round(disp.shape[1] * s / 14)) * 14)
    nh = max(14, int(round(disp.shape[0] * s / 14)) * 14)
    x = cv2.resize(disp, (nw, nh), interpolation=cv2.INTER_AREA if s < 1 else cv2.INTER_CUBIC)
    x = ((x - MEAN) / STD).transpose(2, 0, 1)[None].astype(np.float32)
    sess = session()
    d = sess.run(None, {sess.get_inputs()[0].name: x})[0]
    d = np.asarray(d, np.float32).reshape(d.shape[-2], d.shape[-1])
    lo, hi = np.percentile(d, [0.5, 99.5])
    d = np.clip((d - lo) / max(hi - lo, 1e-6), 0, 1)
    lw, lh = lb_size(W, H)
    d = cv2.resize(d, (lw, lh), interpolation=cv2.INTER_CUBIC)
    g = cv2.resize(disp, (lw, lh), interpolation=cv2.INTER_AREA) @ np.array([0.2126, 0.7152, 0.0722], np.float32)
    r = max(2, round(max(lw, lh) / 160))
    d = guided(g.astype(np.float32), d.astype(np.float32), r, 1e-3)
    d = cv2.medianBlur(np.clip(d * 255 + 0.5, 0, 255).astype(np.uint8), 3)
    log.info("depth %dx%d in %.1fs", lw, lh, time.time() - t0)
    return d


def encode(d: np.ndarray) -> bytes:
    ok, png = cv2.imencode(".png", d)
    return png.tobytes()


def decode(b: bytes) -> np.ndarray:
    return cv2.imdecode(np.frombuffer(b, np.uint8), cv2.IMREAD_GRAYSCALE)
