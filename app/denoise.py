"""AI noise reduction (like Lightroom's "Denoise"): a pretrained network
(SCUNet, real-noise model) run with onnxruntime on the GPU (CUDA) when there
is one, else on the CPU.

The network was trained on sRGB images, so the linear data is brought into
that range first: an automatic exposure lift for dark photos, a soft and
invertible highlight roll-off (nothing is clipped) and the sRGB curve.  The
result goes back the same way, mixed with the input by the strength.
"""
from __future__ import annotations

import logging
import math
import os
import time
from pathlib import Path

import numpy as np

from . import engine as E

log = logging.getLogger("darkroom.denoise")

MODEL = Path(os.environ.get("DENOISE_MODEL", "/app/models/scunet_real_256.onnx"))
TILE = 256
PAD = 32  # overlap on each side
KNEE = 0.8

_sess = None
_info: dict | None = None


def _ort():
    try:
        import onnxruntime as ort

        return ort
    except Exception as e:  # pragma: no cover - optional dependency
        log.info("onnxruntime not available: %s", e)
        return None


def info() -> dict:
    """What the UI shows: available?, CPU/GPU, why not."""
    global _info
    if _info is not None:
        return _info
    ort = _ort()
    if ort is None:
        _info = {"available": False, "reason": "onnxruntime ist nicht installiert."}
    elif not MODEL.exists():
        _info = {"available": False, "reason": f"Modell fehlt ({MODEL.name}). Es wird beim Bauen des Docker-Images erzeugt."}
    else:
        provs = ort.get_available_providers()
        gpu = "CUDAExecutionProvider" in provs and os.environ.get("DENOISE_DEVICE", "auto") != "cpu"
        _info = {"available": True, "device": "gpu" if gpu else "cpu", "model": "SCUNet (real noise)", "providers": provs}
    return _info


def session():
    """onnxruntime session, CUDA first (with a memory cap for small GPUs)."""
    global _sess
    if _sess is not None:
        return _sess
    ort = _ort()
    inf = info()
    if not inf["available"]:
        raise RuntimeError(inf["reason"])
    if hasattr(ort, "preload_dlls"):
        try:
            ort.preload_dlls()  # CUDA/cuDNN from the nvidia-* wheels
        except Exception as e:
            log.info("preload_dlls: %s", e)
    so = ort.SessionOptions()
    so.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
    so.intra_op_num_threads = int(os.environ.get("DENOISE_THREADS") or os.cpu_count() or 4)
    providers = ["CPUExecutionProvider"]
    if inf["device"] == "gpu":
        mem = int(float(os.environ.get("DENOISE_GPU_MB", "1500")) * 1024 * 1024)
        providers = [("CUDAExecutionProvider", {"gpu_mem_limit": mem, "arena_extend_strategy": "kSameAsRequested",
                                                "cudnn_conv_algo_search": "HEURISTIC"}), "CPUExecutionProvider"]
    try:
        _sess = ort.InferenceSession(str(MODEL), sess_options=so, providers=providers)
    except Exception as e:
        if inf["device"] != "gpu":
            raise
        log.warning("CUDA session failed (%s) - using the CPU", e)
        inf["device"] = "cpu"
        inf["gpuError"] = str(e)[:300]
        _sess = ort.InferenceSession(str(MODEL), sess_options=so, providers=["CPUExecutionProvider"])
    used = _sess.get_providers()
    inf["device"] = "gpu" if "CUDAExecutionProvider" in used else "cpu"
    log.info("denoise session: %s", used)
    return _sess


def _on_gpu(sess) -> bool:
    try:
        return "CUDAExecutionProvider" in sess.get_providers()
    except Exception:
        return False


def cpu_fallback(err: Exception):
    """The GPU failed while running (out of memory, driver error): drop the
    CUDA session, keep going on the CPU for this and all later photos."""
    global _sess
    ort = _ort()
    inf = info()
    log.warning("GPU failed during denoise (%s) - continuing on the CPU", err)
    inf["device"] = "cpu"
    inf["gpuError"] = str(err)[:300]
    inf["fellBack"] = True
    so = ort.SessionOptions()
    so.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
    so.intra_op_num_threads = int(os.environ.get("DENOISE_THREADS") or os.cpu_count() or 4)
    _sess = ort.InferenceSession(str(MODEL), sess_options=so, providers=["CPUExecutionProvider"])
    return _sess


# ---------------------------------------------------------------- tone mapping in/out of the network range
def _srgb(x):
    return np.where(x <= 0.0031308, 12.92 * x, 1.055 * np.power(np.maximum(x, 0.0031308), 1 / 2.4) - 0.055)


def _lin(y):
    return np.where(y <= 0.04045, y / 12.92, np.power((np.maximum(y, 0.04045) + 0.055) / 1.055, 2.4))


def _roll(v):
    """identity below KNEE, then a tanh shoulder that never reaches 1"""
    k = KNEE
    return np.where(v < k, v, k + (1 - k) * np.tanh((v - k) / (1 - k)))


def _unroll(y):
    k = KNEE
    t = np.clip((y - k) / (1 - k), -0.999999, 0.999999)
    return np.where(y < k, y, k + (1 - k) * np.arctanh(t))


def lift_for(lin: np.ndarray) -> float:
    """Exposure lift so the network sees a normally bright photo (shadow
    noise is what it should clean up)."""
    y = E.resize_long(lin, 512) @ E.YC
    med = float(np.median(y)) / E.RAW_BASELINE
    return float(np.clip(0.18 / max(med, 1e-4), 1.0, 16.0))


def to_net(lin: np.ndarray, gain: float) -> np.ndarray:
    v = np.maximum(lin, 0) * np.float32(gain / E.RAW_BASELINE)
    return _srgb(_roll(v)).astype(np.float32)


def from_net(y: np.ndarray, gain: float) -> np.ndarray:
    return (_unroll(_lin(np.clip(y, 0, 1))) * np.float32(E.RAW_BASELINE / gain)).astype(np.float32)


# ---------------------------------------------------------------- tiling
def _window(n: int, pad: int) -> np.ndarray:
    """1 in the middle, cosine ramps over the overlap"""
    w = np.ones(n, np.float32)
    r = 0.5 - 0.5 * np.cos(np.pi * (np.arange(pad, dtype=np.float32) + 0.5) / pad)
    w[:pad] = r
    w[-pad:] = r[::-1]
    return w


def run_tiles(x: np.ndarray, sess, progress=lambda f: None, batch: int | None = None) -> np.ndarray:
    """x: HxWx3 in 0..1 -> network output, same size (tiles TILE with PAD overlap)."""
    H, W = x.shape[:2]
    step = TILE - 2 * PAD
    nx, ny = max(1, math.ceil((W + 0) / step)), max(1, math.ceil((H + 0) / step))
    # padded canvas: PAD reflect border + room for the last tile
    PW, PH = nx * step + 2 * PAD, ny * step + 2 * PAD
    src = np.pad(x, ((PAD, PH - H - PAD), (PAD, PW - W - PAD), (0, 0)), mode="reflect")
    out = np.zeros((PH, PW, 3), np.float32)
    wsum = np.zeros((PH, PW), np.float32)
    win = np.outer(_window(TILE, PAD), _window(TILE, PAD))
    name_in = sess.get_inputs()[0].name
    if batch is None:
        batch = 1 if _on_gpu(sess) else 4
    coords = [(j * step, i * step) for j in range(ny) for i in range(nx)]
    for b0 in range(0, len(coords), batch):
        cs = coords[b0:b0 + batch]
        inp = np.stack([src[y:y + TILE, x0:x0 + TILE].transpose(2, 0, 1) for y, x0 in cs]).astype(np.float32)
        try:
            res = sess.run(None, {name_in: inp})[0]
        except Exception as e:
            if not _on_gpu(sess):
                raise
            sess = cpu_fallback(e)
            name_in = sess.get_inputs()[0].name
            res = sess.run(None, {name_in: inp})[0]
        for (y, x0), r in zip(cs, res):
            out[y:y + TILE, x0:x0 + TILE] += r.transpose(1, 2, 0) * win[..., None]
            wsum[y:y + TILE, x0:x0 + TILE] += win
        progress(min(1.0, (b0 + len(cs)) / len(coords)))
    out /= np.maximum(wsum, 1e-6)[..., None]
    return out[PAD:PAD + H, PAD:PAD + W]


def denoise(lin: np.ndarray, strength: float = 50.0, progress=lambda f, t="": None) -> np.ndarray:
    """lin: linear Rec.2020 (engine units).  strength 0..100 like Lightroom's
    amount: 100 = network output, 50 = half way (keeps some grain)."""
    sess = session()
    t0 = time.time()
    gain = lift_for(lin)
    x = to_net(lin, gain)
    y = run_tiles(x, sess, lambda f: progress(f, "Entrauschen…"))
    den = from_net(y, gain)
    a = float(np.clip(strength, 0, 100)) / 100.0
    # amount as Lightroom does it: >50 removes more, mapped so 50 is already clean
    a = min(1.0, a * 1.4)
    out = lin + (den - lin) * np.float32(a)
    log.info("denoised %dx%d in %.1fs (%s, lift %.2f)", lin.shape[1], lin.shape[0], time.time() - t0,
             info().get("device"), gain)
    return out.astype(np.float32)
