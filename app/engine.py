"""Image engine: decoding (RAW + regular formats) and the full-resolution
development pipeline.

The per-pixel maths here is mirrored 1:1 in static/js/shader.js (WebGL2 live
preview).  If you change one, change the other - tests/parity.mjs compares both.

Working space: scene-linear Rec.2020 (float32).  Output: sRGB, gamma encoded.
"""
from __future__ import annotations

import io
import math
from dataclasses import dataclass, field

import cv2
import numpy as np
from PIL import Image, ImageCms, ImageOps

try:  # HEIC/HEIF/AVIF support for Pillow
    import pillow_heif

    pillow_heif.register_heif_opener()
except Exception:  # pragma: no cover
    pass

import rawpy

cv2.setNumThreads(0)

# ---------------------------------------------------------------- constants
YC = np.array([0.2627, 0.6780, 0.0593], np.float32)  # Rec.2020 luminance
M_2020_TO_709 = np.array(
    [[1.6605, -0.5876, -0.0728], [-0.1246, 1.1329, -0.0083], [-0.0182, -0.1006, 1.1187]], np.float32
)
M_709_TO_2020 = np.array(
    [[0.6274, 0.3293, 0.0433], [0.0691, 0.9195, 0.0114], [0.0164, 0.0880, 0.8956]], np.float32
)
GREY = 0.18
RAW_BASELINE = 2.0**0.5
YG = 0.4614  # sRGB encoding of 0.18

# blur radii for local adjustments, as a fraction of the image's long edge
SIGMA_TEXTURE = 0.0015
SIGMA_CLARITY = 0.012
SIGMA_BASE = 0.04

# lens blur: working size (long edge) and largest blur radius (fraction of the
# long edge at amount 100)
LB_EDGE = 1024
LB_MAX = 0.025

# HSL band centres (Oklab hue, degrees): red orange yellow green aqua blue purple magenta
HSL_CENTERS = [20.0, 50.0, 100.0, 140.0, 190.0, 250.0, 290.0, 335.0]

RAW_EXTENSIONS = {
    "3fr", "ari", "arw", "bay", "cap", "cr2", "cr3", "crw", "dcr", "dng", "erf", "fff", "iiq",
    "k25", "kdc", "mef", "mos", "mrw", "nef", "nrw", "orf", "ori", "pef", "raf", "raw", "rw2",
    "rwl", "sr2", "srf", "srw", "x3f",
}


# ---------------------------------------------------------------- recipe
def default_recipe(mode: str = "raw") -> dict:
    raw = mode == "raw"
    return {
        "version": 1,
        "temp": 0, "tint": 0,
        "exposure": 0.0, "contrast": 0, "highlights": 0, "shadows": 0, "whites": 0, "blacks": 0,
        "texture": 0, "clarity": 0, "dehaze": 0, "vibrance": 0, "saturation": 0,
        "curve": {"master": [[0, 0], [1, 1]], "r": [[0, 0], [1, 1]], "g": [[0, 0], [1, 1]], "b": [[0, 0], [1, 1]]},
        "hsl": {"hue": [0] * 8, "sat": [0] * 8, "lum": [0] * 8},
        "grading": {
            "shadows": {"h": 220, "s": 0, "l": 0},
            "midtones": {"h": 30, "s": 0, "l": 0},
            "highlights": {"h": 50, "s": 0, "l": 0},
            "global": {"h": 0, "s": 0, "l": 0},
            "blending": 50, "balance": 0,
        },
        "sharpen": {"amount": 40 if raw else 0, "radius": 1.0, "masking": 0},
        "nr": {"luma": 0, "color": 25 if raw else 0},
        "vignette": {"amount": 0, "midpoint": 50, "feather": 50},
        "grain": {"amount": 0, "size": 25},
        "geometry": {"rot": 0, "flip": False, "angle": 0.0, "crop": [0.0, 0.0, 1.0, 1.0],
                     "persp": {"v": 0, "h": 0, "aspect": 0, "scale": 100, "x": 0, "y": 0}},
        "lens": {"profile": False, "lensId": None, "distortion": 100, "vignette": 100, "ca": True,
                 "manual": 0, "manualVig": 0, "fringeR": 0, "fringeB": 0},
        "lensBlur": {"amount": 0, "focus": 50, "range": 20, "boost": 0, "fx": None, "fy": None},
        "masks": [],
        "spots": [],
    }


def merge_recipe(r: dict | None, mode: str) -> dict:
    """Fill missing keys with defaults (recipes from older versions / partial)."""
    base = default_recipe(mode)

    def merge(d, s):
        for k, v in s.items():
            if k in d and isinstance(d[k], dict) and isinstance(v, dict):
                merge(d[k], v)
            else:
                d[k] = v
        return d

    return merge(base, r or {})


# ---------------------------------------------------------------- decoding
@dataclass
class Decoded:
    img: np.ndarray  # HxWx3 float32 linear Rec.2020
    mode: str  # "raw" | "display"
    exif_source: bytes = field(default=b"", repr=False)


def is_raw_name(name: str) -> bool:
    return name.rsplit(".", 1)[-1].lower() in RAW_EXTENSIONS


def _darkroom_dng(data: bytes, filename: str) -> Decoded | None:
    """Linear DNGs written by Darkroom (HDR, panorama, denoise)."""
    if not filename.lower().endswith(".dng"):
        return None
    from .merge import read_dng

    img = read_dng(data)
    return Decoded(img=img, mode="raw") if img is not None else None


def decode_bytes(data: bytes, filename: str) -> Decoded:
    if (own := _darkroom_dng(data, filename)) is not None:
        return own
    if is_raw_name(filename):
        try:
            return _decode_raw(data)
        except rawpy.LibRawError:
            pass
    try:
        return _decode_pillow(data)
    except Exception:
        # last resort: maybe it's a raw with an unusual extension
        return _decode_raw(data)


def _decode_raw(data: bytes) -> Decoded:
    with rawpy.imread(io.BytesIO(data)) as raw:
        rgb = raw.postprocess(
            output_color=rawpy.ColorSpace.Rec2020,
            output_bps=16,
            gamma=(1, 1),
            no_auto_bright=True,
            use_camera_wb=True,
            highlight_mode=rawpy.HighlightMode.Blend,
            user_flip=None,  # honour the camera orientation
        )
    # baseline exposure (+0.5 EV) similar to what other raw converters apply
    img = rgb.astype(np.float32) * np.float32(RAW_BASELINE / 65535.0)
    return Decoded(img=img, mode="raw")


def decode_preview(data: bytes, filename: str, long_edge: int) -> tuple[Decoded, int, int]:
    """Fast decode for the preview only: RAWs are developed at half size
    (no demosaicing, about twice as fast) when that is still large enough.
    Returns the decoded image and the full-resolution output size."""
    if (own := _darkroom_dng(data, filename)) is not None:
        h, w = own.img.shape[:2]
        return own, w, h
    if is_raw_name(filename):
        try:
            with rawpy.imread(io.BytesIO(data)) as raw:
                s = raw.sizes
                full_w, full_h = (s.height, s.width) if s.flip in (5, 6) else (s.width, s.height)
                if max(full_w, full_h) // 2 >= long_edge * 0.9:
                    rgb = raw.postprocess(
                        output_color=rawpy.ColorSpace.Rec2020, output_bps=16, gamma=(1, 1),
                        no_auto_bright=True, use_camera_wb=True,
                        highlight_mode=rawpy.HighlightMode.Blend, user_flip=None, half_size=True,
                    )
                    img = rgb.astype(np.float32) * np.float32(RAW_BASELINE / 65535.0)
                    return Decoded(img=img, mode="raw"), full_w, full_h
        except rawpy.LibRawError:
            pass
    dec = decode_bytes(data, filename)
    h, w = dec.img.shape[:2]
    return dec, w, h


def _decode_pillow(data: bytes) -> Decoded:
    im = Image.open(io.BytesIO(data))
    im = ImageOps.exif_transpose(im)
    icc = im.info.get("icc_profile")
    if im.mode in ("I;16", "I;16B", "I;16L", "I", "F"):
        arr = np.asarray(im).astype(np.float32)
        arr /= 65535.0 if im.mode.startswith("I") else 1.0
        enc = np.repeat(arr[..., None], 3, axis=2)
    else:
        im = im.convert("RGB")
        if icc:
            try:
                src = ImageCms.ImageCmsProfile(io.BytesIO(icc))
                dst = ImageCms.createProfile("sRGB")
                im = ImageCms.profileToProfile(im, src, dst, outputMode="RGB")
            except Exception:
                pass
        enc = np.asarray(im).astype(np.float32) * (1.0 / 255.0)
    lin = srgb_decode(enc)
    img = (lin.reshape(-1, 3) @ M_709_TO_2020.T).reshape(lin.shape)
    return Decoded(img=np.ascontiguousarray(img, dtype=np.float32), mode="display")


# ---------------------------------------------------------------- helpers
def srgb_decode(y):
    y = np.asarray(y, np.float32)
    return np.where(y <= 0.04045, y / 12.92, ((np.maximum(y, 0.04045) + 0.055) / 1.055) ** 2.4).astype(np.float32)


def srgb_encode(x):
    x = np.maximum(np.asarray(x, np.float32), 0.0)
    return np.where(x <= 0.0031308, x * 12.92, 1.055 * np.power(np.maximum(x, 0.0031308), 1 / 2.4) - 0.055).astype(
        np.float32
    )


def smoothstep(e0, e1, x):
    t = np.clip((x - e0) / (e1 - e0), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def resize_long(img: np.ndarray, long_edge: int) -> np.ndarray:
    h, w = img.shape[:2]
    s = long_edge / max(h, w)
    if s >= 1:
        return img
    return cv2.resize(img, (max(1, round(w * s)), max(1, round(h * s))), interpolation=cv2.INTER_AREA)


def gauss(img: np.ndarray, sigma: float) -> np.ndarray:
    """Gaussian blur; large sigmas via down-sample / blur / up-sample."""
    if sigma < 0.3:
        return img
    h, w = img.shape[:2]
    f = max(1.0, sigma / 4.0)
    if f > 1.0:
        sw, sh = max(1, round(w / f)), max(1, round(h / f))
        small = cv2.resize(img, (sw, sh), interpolation=cv2.INTER_AREA)
        small = cv2.GaussianBlur(small, (0, 0), sigma / f, borderType=cv2.BORDER_REFLECT)
        return cv2.resize(small, (w, h), interpolation=cv2.INTER_LINEAR)
    return cv2.GaussianBlur(img, (0, 0), sigma, borderType=cv2.BORDER_REFLECT)


def log_lum(img: np.ndarray) -> np.ndarray:
    y = img @ YC
    return np.log2(np.maximum(y, 2.0**-20)).astype(np.float32)


def blur_maps(img: np.ndarray) -> dict[str, np.ndarray]:
    """Blurred log2 luminance at three scales (sigmas relative to long edge)."""
    ll = log_lum(img)
    L = max(img.shape[:2])
    return {
        "t": gauss(ll, SIGMA_TEXTURE * L),
        "c": gauss(ll, SIGMA_CLARITY * L),
        "b": gauss(ll, SIGMA_BASE * L),
    }


# ---------------------------------------------------------------- curves
def monotone_lut(points, n: int = 1024) -> np.ndarray:
    """Fritsch-Carlson monotone cubic through control points -> LUT on [0,1].
    Mirrored in static/js/recipe.js (curveLut)."""
    pts = sorted((float(x), float(y)) for x, y in points)
    xs = [p[0] for p in pts]
    ys = [p[1] for p in pts]
    k = len(pts)
    out = np.empty(n, np.float32)
    if k < 2:
        return np.linspace(0, 1, n, dtype=np.float32)
    d = [(ys[i + 1] - ys[i]) / max(xs[i + 1] - xs[i], 1e-9) for i in range(k - 1)]
    m = [0.0] * k
    m[0], m[-1] = d[0], d[-1]
    for i in range(1, k - 1):
        m[i] = 0.0 if d[i - 1] * d[i] <= 0 else (d[i - 1] + d[i]) / 2
    for i in range(k - 1):
        if d[i] == 0:
            m[i] = m[i + 1] = 0.0
        else:
            a, b = m[i] / d[i], m[i + 1] / d[i]
            s = a * a + b * b
            if s > 9:
                t = 3 / math.sqrt(s)
                m[i], m[i + 1] = t * a * d[i], t * b * d[i]
    for j in range(n):
        x = j / (n - 1)
        if x <= xs[0]:
            y = ys[0]
        elif x >= xs[-1]:
            y = ys[-1]
        else:
            i = 0
            while x > xs[i + 1]:
                i += 1
            h = xs[i + 1] - xs[i]
            t = (x - xs[i]) / h
            t2, t3 = t * t, t * t * t
            y = (
                (2 * t3 - 3 * t2 + 1) * ys[i]
                + (t3 - 2 * t2 + t) * h * m[i]
                + (-2 * t3 + 3 * t2) * ys[i + 1]
                + (t3 - t2) * h * m[i + 1]
            )
        out[j] = min(1.0, max(0.0, y))
    return out


def apply_lut(x: np.ndarray, lut: np.ndarray) -> np.ndarray:
    """Linear interpolation in a LUT on [0,1] (same as the shader's lut())."""
    n = len(lut)
    f = np.clip(x, 0, 1) * np.float32(n - 1)
    i0 = np.minimum(f.astype(np.int32), n - 2)
    t = f - i0
    lut = lut.astype(np.float32)
    a = lut[i0]
    return (a + (lut[i0 + 1] - a) * t).astype(np.float32)


def is_identity_curve(points) -> bool:
    return len(points) == 2 and list(map(list, points)) == [[0, 0], [1, 1]]


# ---------------------------------------------------------------- Oklab
def to_oklab(rgb):
    r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
    l = np.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
    m = np.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
    s = np.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
    return (
        0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
        1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
        0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s,
    )


def from_oklab(L, a, b):
    l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3
    m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3
    s = (L - 0.0894841775 * a - 1.2914855480 * b) ** 3
    return np.stack(
        [
            4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
            -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
            -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s,
        ],
        axis=-1,
    )


# ---------------------------------------------------------------- grain hash
def _hash2(ix: np.ndarray, iy: np.ndarray, seed: int = 0) -> np.ndarray:
    """uint32 hash -> [0,1); identical to hash2() in the shader."""
    x = ix.astype(np.uint32)
    y = iy.astype(np.uint32)
    with np.errstate(over="ignore"):
        h = x * np.uint32(0x8DA6B343) ^ y * np.uint32(0xD8163841) ^ np.uint32(seed * 0x2C1B3C6D)
        h ^= h >> np.uint32(15)
        h *= np.uint32(0x2C1B3C6D)
        h ^= h >> np.uint32(12)
        h *= np.uint32(0x297A2D39)
        h ^= h >> np.uint32(15)
    return (h >> np.uint32(8)).astype(np.float32) * (1.0 / 16777216.0)


def grain_noise(u: np.ndarray, v: np.ndarray, cell: float, aspect: float) -> np.ndarray:
    """Value noise in output-normalised coords (resolution independent)."""
    gx = u * aspect / cell
    gy = v / cell
    x0 = np.floor(gx)
    y0 = np.floor(gy)
    fx = gx - x0
    fy = gy - y0
    fx = fx * fx * (3 - 2 * fx)
    fy = fy * fy * (3 - 2 * fy)
    xi = x0.astype(np.int64) + 100000
    yi = y0.astype(np.int64) + 100000
    n00 = _hash2(xi, yi)
    n10 = _hash2(xi + 1, yi)
    n01 = _hash2(xi, yi + 1)
    n11 = _hash2(xi + 1, yi + 1)
    return (n00 * (1 - fx) + n10 * fx) * (1 - fy) + (n01 * (1 - fx) + n11 * fx) * fy


# ---------------------------------------------------------------- geometry
def oriented_dims(w: int, h: int, rot: int) -> tuple[int, int]:
    return (h, w) if rot % 2 else (w, h)


def output_size(src_w: int, src_h: int, geo: dict, scale: float = 1.0) -> tuple[int, int]:
    w1, h1 = oriented_dims(src_w, src_h, geo["rot"])
    cx, cy, cw, ch = geo["crop"]
    return max(1, round(cw * w1 * scale)), max(1, round(ch * h1 * scale))


DEFAULT_PERSP = {"v": 0, "h": 0, "aspect": 0, "scale": 100, "x": 0, "y": 0}


def forward_matrix(geo: dict) -> np.ndarray:
    """Straighten + perspective (Transform) in centred coordinates, units of
    half the long edge.  Mirrored in static/js/geo.js (forwardMatrix)."""
    p = {**DEFAULT_PERSP, **(geo.get("persp") or {})}
    kv, kh = p["v"] / 100.0 * 0.5, -p["h"] / 100.0 * 0.5
    a = math.radians(float(geo["angle"]))
    c, s = math.cos(a), math.sin(a)
    sa, sc = 2.0 ** (p["aspect"] / 100.0 * 0.5), p["scale"] / 100.0
    Hm = np.array([[1, 0, 0], [0, 1, 0], [kh, kv, 1]], np.float64)
    Rm = np.array([[c, -s, 0], [s, c, 0], [0, 0, 1]], np.float64)
    Am = np.array([[sa * sc, 0, p["x"] / 100.0], [0, sc / sa, p["y"] / 100.0], [0, 0, 1]], np.float64)
    return Am @ Rm @ Hm


def geo_matrix(geo: dict, w1: float, h1: float) -> np.ndarray:
    """p (oriented output px, before crop) -> o (oriented image px), homogeneous."""
    L = max(w1, h1)
    K = np.array([[2 / L, 0, -w1 / L], [0, 2 / L, -h1 / L], [0, 0, 1]], np.float64)
    Ki = np.array([[L / 2, 0, w1 / 2], [0, L / 2, h1 / 2], [0, 0, 1]], np.float64)
    return Ki @ np.linalg.inv(forward_matrix(geo)) @ K


def source_uv(src_w, src_h, geo, out_w, out_h, region=None):
    """For every output pixel: normalised (u, v) in the *source* image, before
    lens correction ("corrected" coordinates - masks and spots live here).
    region = (x0, y0, x1, y1) in output pixels (default: all)."""
    rot = geo["rot"] % 4
    flip = bool(geo["flip"])
    cx, cy, cw, ch = geo["crop"]
    w1, h1 = oriented_dims(src_w, src_h, rot)
    x0, y0, x1, y1 = region or (0, 0, out_w, out_h)
    i = (np.arange(x0, x1, dtype=np.float32) + 0.5) / out_w
    j = (np.arange(y0, y1, dtype=np.float32) + 0.5) / out_h
    U, V = np.meshgrid(i, j)
    # crop -> oriented image pixels
    px = (cx + cw * U) * w1
    py = (cy + ch * V) * h1
    # straighten + transform (homography)
    M = geo_matrix(geo, w1, h1).astype(np.float32)
    w = M[2, 0] * px + M[2, 1] * py + M[2, 2]
    qx = (M[0, 0] * px + M[0, 1] * py + M[0, 2]) / w
    qy = (M[1, 0] * px + M[1, 1] * py + M[1, 2]) / w
    # normalised oriented coords -> undo clockwise 90deg rotations
    u, v = qx / w1, qy / h1
    for _ in range(rot):
        u, v = v, 1.0 - u
    if flip:
        u = 1.0 - u
    return u.astype(np.float32), v.astype(np.float32), U, V


def source_coords(src_w, src_h, geo, out_w, out_h, region=None):
    """Like source_uv, in source pixels (no lens correction)."""
    u, v, U, V = source_uv(src_w, src_h, geo, out_w, out_h, region)
    return u * src_w - 0.5, v * src_h - 0.5, U, V


# ---------------------------------------------------------------- lens
def lens_ctx(r: dict, profile: dict | None, W: int, H: int) -> dict | None:
    """Everything the lens step needs, or None when it does nothing.
    Grids are rounded to float16 like the browser's textures."""
    ln = r.get("lens") or {}
    k = -float(ln.get("manual", 0)) / 100.0 * 0.15
    mv = float(ln.get("manualVig", 0)) / 100.0
    fr = float(ln.get("fringeR", 0)) / 100.0 * 0.003
    fb = float(ln.get("fringeB", 0)) / 100.0 * 0.003
    prof = profile if (ln.get("profile") and profile) else None
    if not (k or mv or fr or fb or prof):
        return None
    ctx = {"k": k, "s": 1.0 / (1.0 + k) if k > 0 else 1.0, "mv": mv, "fr": fr, "fb": fb, "W": W, "H": H, "prof": None}
    if prof:
        ctx["prof"] = {
            "a": prof["a"].astype(np.float16).astype(np.float32),
            "b": prof["b"].astype(np.float16).astype(np.float32),
            "nx": prof["nx"], "ny": prof["ny"],
            "dist": float(ln.get("distortion", 100)) / 100.0 if prof["distortion"] else 0.0,
            "vig": float(ln.get("vignette", 100)) / 100.0 if prof["vignetting"] else 0.0,
            "ca": 1.0 if (ln.get("ca", True) and prof["tca"]) else 0.0,
        }
    return ctx


def lens_uv(u, v, ctx):
    """corrected uv -> per channel sample uv [(ur,vr),(ug,vg),(ub,vb)] and a
    vignetting gain (or None).  Mirrored in the shader (lensUV)."""
    if ctx is None:
        return [(u, v)] * 3, None
    W, H = ctx["W"], ctx["H"]
    hd = 0.5 * math.hypot(W, H)
    du, dv = (u - 0.5) * (W / hd), (v - 0.5) * (H / hd)
    r2 = du * du + dv * dv
    gain = None
    if ctx["k"]:
        f = (1.0 + ctx["k"] * r2) * ctx["s"]
        u, v = 0.5 + (u - 0.5) * f, 0.5 + (v - 0.5) * f
    if ctx["mv"]:
        gain = np.exp2(ctx["mv"] * r2).astype(np.float32)
    ur, vr, ub, vb = u, v, u, v
    p = ctx["prof"]
    if p:
        gx, gy = u * p["nx"] - 0.5, v * p["ny"] - 0.5
        a = cv2.remap(p["a"], gx, gy, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
        u, v = u + a[..., 0] * p["dist"], v + a[..., 1] * p["dist"]
        ur, vr, ub, vb = u, v, u, v
        if p["ca"]:
            b = cv2.remap(p["b"], gx, gy, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
            ur, vr, ub, vb = u + b[..., 0], v + b[..., 1], u + b[..., 2], v + b[..., 3]
        if p["vig"]:
            g = np.power(np.maximum(a[..., 2], 1e-3), p["vig"]).astype(np.float32)
            gain = g if gain is None else gain * g
    if ctx["fr"]:
        ur, vr = 0.5 + (ur - 0.5) * (1 + ctx["fr"]), 0.5 + (vr - 0.5) * (1 + ctx["fr"])
    if ctx["fb"]:
        ub, vb = 0.5 + (ub - 0.5) * (1 + ctx["fb"]), 0.5 + (vb - 0.5) * (1 + ctx["fb"])
    return [(ur, vr), (u, v), (ub, vb)], gain


def lens_blur_on(r: dict) -> bool:
    return (r.get("lensBlur") or {}).get("amount", 0) > 0


def lb_coc(depth: np.ndarray, lb: dict, L: int) -> np.ndarray:
    """blur radius in working pixels from the depth (0..1, 1 = near): grows
    linearly with the disparity distance from the focal range"""
    max_r = float(lb["amount"]) / 100.0 * LB_MAX * L
    half = float(lb["range"]) / 100.0 * 0.5
    dd = np.abs(depth - np.float32(lb["focus"] / 100.0)) - np.float32(half)
    return (max_r * np.clip(dd / 0.35, 0.0, 1.0)).astype(np.float32)


def lb_boost(Y: np.ndarray, boost: float) -> np.ndarray:
    """sample weight of bright pixels: light sources become bokeh discs"""
    return (1.0 + boost / 100.0 * 8.0 * smoothstep(1.0, 4.0, Y)).astype(np.float32)


def _disk(r: float) -> np.ndarray:
    n = int(math.ceil(r + 0.5))
    y, x = np.mgrid[-n : n + 1, -n : n + 1].astype(np.float32)
    return np.clip(r + 0.5 - np.hypot(x, y), 0.0, 1.0)


def lens_blur_layer(img: np.ndarray, depth: np.ndarray, recipe: dict) -> np.ndarray:
    """Background (and foreground) blur from a depth map, like a wide open
    lens.  Works at the depth map's size (long edge LB_EDGE): returns RGBA with
    the blurred photo and how much of it to use (alpha); in focus alpha = 0 so
    the full-resolution photo stays.

    For each pixel the photo is averaged over a disc of its own blur radius
    (several radii, interpolated); samples that are sharper than about half that
    radius do not count, so a subject in focus does not bleed into the blurred
    background.  shader.js does the same as a gather with mip-mapped samples."""
    lb = recipe["lensBlur"]
    lh, lw = depth.shape[:2]
    wk = img if img.shape[:2] == (lh, lw) else cv2.resize(img, (lw, lh), interpolation=cv2.INTER_AREA)
    wk = np.ascontiguousarray(wk, np.float32)
    d = depth.astype(np.float32) / 255.0 if depth.dtype == np.uint8 else depth.astype(np.float32)
    coc = lb_coc(d, lb, max(lw, lh))
    wb = lb_boost(wk @ YC, float(lb.get("boost", 0)))
    top = float(coc.max())
    out = wk.copy()
    prev_r, prev = 0.0, wk
    r = 1.0
    while prev_r < top:
        k = _disk(r)
        w = (smoothstep(0.3 * r, 0.6 * r, coc) * wb).astype(np.float32)
        num = cv2.filter2D(wk * w[..., None], -1, k, borderType=cv2.BORDER_REFLECT)
        den = cv2.filter2D(w, -1, k, borderType=cv2.BORDER_REFLECT)
        cur = np.where(den[..., None] > 1e-6, num / np.maximum(den, 1e-6)[..., None], wk)
        sel = (coc > prev_r) & (coc <= r)
        if r >= top:
            sel = coc > prev_r
        t = np.clip((coc - prev_r) / (r - prev_r), 0, 1)[..., None]
        out = np.where(sel[..., None], prev + (cur - prev) * t, out)
        prev_r, prev = r, cur
        r *= 1.5
    a = smoothstep(0.25, 1.5, coc)
    return np.concatenate([out, a[..., None]], axis=-1).astype(np.float32)


def apply_lens_blur(rgb, lt, layer, uv, gain):
    """mix the blur layer in (sampled at the lens-corrected position)"""
    lh, lw = layer.shape[:2]
    xs = (uv[0] * lw - 0.5).astype(np.float32)
    ys = (uv[1] * lh - 0.5).astype(np.float32)
    s = cv2.remap(layer, xs, ys, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
    b = s[..., :3] if gain is None else s[..., :3] * gain[..., None]
    a = s[..., 3]
    rgb = rgb + (b - rgb) * a[..., None]
    # the texture map follows the blurred photo (no fine detail is left there)
    lt = lt + (np.log2(np.maximum(b @ YC, 2.0**-20)) - lt) * a
    return rgb.astype(np.float32), lt.astype(np.float32)


def sample(img, maps, uvs, gain):
    """Sample the photo and the blur maps at lens-corrected positions."""
    H, W = img.shape[:2]
    px = lambda uv: ((uv[0] * W - 0.5).astype(np.float32), (uv[1] * H - 0.5).astype(np.float32))
    rm = lambda a, xy: cv2.remap(a, xy[0], xy[1], cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT, borderValue=0)
    g = px(uvs[1])
    if uvs[0] is uvs[1] and uvs[2] is uvs[1]:
        rgb = rm(img, g)
    else:
        rgb = np.stack([rm(np.ascontiguousarray(img[..., 0]), px(uvs[0])), rm(np.ascontiguousarray(img[..., 1]), g),
                        rm(np.ascontiguousarray(img[..., 2]), px(uvs[2]))], axis=-1)
    if gain is not None:
        rgb = rgb * gain[..., None]
    lt, lc, lb = rm(maps["t"], g), rm(maps["c"], g), rm(maps["b"], g)
    inside = rm(np.ones((H, W), np.float32), g)
    return rgb, lt, lc, lb, inside


# ---------------------------------------------------------------- params
def wb_mult(temp: float, tint: float) -> np.ndarray:
    a = temp / 100.0 * 0.9
    t = tint / 100.0 * 0.6
    m = np.array([2.0**a, 2.0**-t, 2.0**-a], np.float32)
    return m / float(m @ YC)


def tone_params(r: dict) -> dict:
    return tone_params_v(r["contrast"], r["whites"], r["blacks"])


def tone_params_v(contrast, whites, blacks) -> dict:
    """Tone curve parameters; scalars or per-pixel arrays (local adjustments)."""
    m = 0.16 * np.exp2(np.asarray(contrast, np.float32) / 100.0 * 0.85)
    hi = np.minimum(5.0, np.maximum(0.6, 2.6 - np.asarray(whites, np.float32) / 100.0 * 1.5))
    lo = -np.minimum(10.0, 2.9 * YG / m) - np.asarray(blacks, np.float32) / 100.0 * 2.5
    lo = np.minimum(lo, -1.0)
    al = np.minimum(3.0, m * (-lo) / YG)
    ar = np.minimum(3.0, m * hi / (1.0 - YG))
    f = (lambda x: float(x)) if np.ndim(m) == 0 else (lambda x: x.astype(np.float32))
    return {"lo": f(lo), "hi": f(hi), "al": f(al), "ar": f(ar)}


def tone_raw(c: np.ndarray, tp: dict) -> np.ndarray:
    u = np.log2(np.maximum(c, 2.0**-20) / GREY)
    ex = (lambda x: x[..., None]) if np.ndim(tp["lo"]) and np.ndim(c) == np.ndim(tp["lo"]) + 1 else (lambda x: x)
    lo, hi, al, ar = ex(tp["lo"]), ex(tp["hi"]), ex(tp["al"]), ex(tp["ar"])
    s = np.clip((u - lo) / (-lo), 0, 1)
    below = YG * ((3 - al) * s * s + (al - 2) * s * s * s)
    s = np.clip(u / hi, 0, 1)
    above = YG + (1 - YG) * (ar * s + (3 - 2 * ar) * s * s + (ar - 2) * s * s * s)
    return np.where(u < 0, below, above).astype(np.float32)


def tone_display(c: np.ndarray, r: dict) -> np.ndarray:
    return tone_display_v(c, r["contrast"], r["whites"], r["blacks"])


def tone_display_v(c, contrast, whites, blacks) -> np.ndarray:
    ex = (lambda x: x[..., None]) if np.ndim(contrast) and np.ndim(c) == np.ndim(contrast) + 1 else (lambda x: x)
    y = np.clip(srgb_encode(c), 0, 1)
    k = ex(np.asarray(contrast, np.float32) / 100.0)
    S = y * y * (3 - 2 * y)
    y = y + k * 0.8 * (S - y)
    bk = ex(-np.asarray(blacks, np.float32) / 100.0 * 0.15)
    wt = ex(1.0 - np.asarray(whites, np.float32) / 100.0 * 0.2)
    return ((y - bk) / (wt - bk)).astype(np.float32)


def wb_mult_v(temp, tint):
    """wb_mult for per-pixel temp/tint arrays -> (..., 3)."""
    a = np.asarray(temp, np.float32) / 100.0 * 0.9
    t = np.asarray(tint, np.float32) / 100.0 * 0.6
    m = np.stack([np.exp2(a), np.exp2(-t), np.exp2(-a)], axis=-1)
    return (m / (m @ YC)[..., None]).astype(np.float32)


# ---------------------------------------------------------------- masks (local adjustments)
MASK_ADJ = ("exposure", "contrast", "highlights", "shadows", "whites", "blacks",
            "temp", "tint", "saturation", "clarity", "dehaze", "texture")
MAX_MASKS = 8
MAX_SPOTS = 32
BRUSH_RES = 1024  # brush masks are rasterised at this size (long edge)


def default_mask(kind: str = "radial") -> dict:
    return {"id": "", "name": "", "type": kind, "on": True, "invert": False, "geo": {}, "strokes": [],
            "range": {"on": False, "lo": 0, "hi": 100, "smooth": 20}, "adj": {k: 0 for k in MASK_ADJ}}


def _gauss_kernel(sig: float) -> np.ndarray:
    rad = max(1, int(math.ceil(3 * sig)))
    x = np.arange(-rad, rad + 1, dtype=np.float64)
    k = np.exp(-x * x / (2 * sig * sig))
    return (k / k.sum()).astype(np.float32)


def brush_size(W: int, H: int) -> tuple[int, int]:
    L = max(W, H)
    return max(1, round(BRUSH_RES * W / L)), max(1, round(BRUSH_RES * H / L))


def _seg_dist(xs, ys, x0, y0, x1, y1):
    dx, dy = x1 - x0, y1 - y0
    ll = dx * dx + dy * dy
    t = np.clip(((xs - x0) * dx + (ys - y0) * dy) / ll, 0, 1) if ll > 1e-12 else 0.0
    return np.hypot(xs - (x0 + t * dx), ys - (y0 + t * dy))


def brush_layer(strokes: list, bw: int, bh: int, ax: float, ay: float) -> np.ndarray:
    """Brush strokes -> value in [-1, 1] (add minus erase), quantised like the
    browser's 8-bit texture.  Mirrored in static/js/local.js (rasterBrush)."""
    acc = np.zeros((bh, bw), np.float32)
    era = np.zeros((bh, bw), np.float32)
    sx, sy = bw / ax, bh / ay
    for st in strokes or []:
        pts = st.get("pts") or []
        if len(pts) < 2:
            continue
        P = np.asarray(pts, np.float64).reshape(-1, 2)
        P = np.stack([P[:, 0] * sx - 0.5, P[:, 1] * sy - 0.5], axis=-1)
        rpx = float(st.get("r", 0.02)) * sx
        f = float(st.get("feather", 50)) / 100.0
        flow = float(st.get("flow", 100)) / 100.0
        core = rpx * (1 - 0.5 * f)
        sig = max(0.5, 0.35 * rpx * f)
        pad = core + 3 * sig + 2
        x0, y0 = max(0, int(math.floor(P[:, 0].min() - pad))), max(0, int(math.floor(P[:, 1].min() - pad)))
        x1, y1 = min(bw, int(math.ceil(P[:, 0].max() + pad)) + 1), min(bh, int(math.ceil(P[:, 1].max() + pad)) + 1)
        if x1 <= x0 or y1 <= y0:
            continue
        ys, xs = np.mgrid[y0:y1, x0:x1].astype(np.float64)
        d = np.full(xs.shape, np.inf)
        if len(P) == 1:
            d = np.hypot(xs - P[0, 0], ys - P[0, 1])
        for i in range(len(P) - 1):
            d = np.minimum(d, _seg_dist(xs, ys, P[i, 0], P[i, 1], P[i + 1, 0], P[i + 1, 1]))
        lay = np.clip(core - d + 0.5, 0, 1).astype(np.float32)
        k = _gauss_kernel(sig)
        lay = cv2.sepFilter2D(lay, -1, k, k, borderType=cv2.BORDER_CONSTANT)
        tgt = era if st.get("erase") else acc
        sub = tgt[y0:y1, x0:x1]
        tgt[y0:y1, x0:x1] = sub + flow * lay * (1 - sub)
    e = np.clip(acc - era, -1, 1)
    return (np.round((e + 1) * 127.5) / 255.0 * 2 - 1).astype(np.float32)


_brush_cache: dict = {}


def _brush_cached(strokes, bw, bh, ax, ay):
    import json as _json

    key = (_json.dumps(strokes, sort_keys=True), bw, bh, round(ax, 6), round(ay, 6))
    if key not in _brush_cache:
        if len(_brush_cache) > 16:
            _brush_cache.clear()
        _brush_cache[key] = brush_layer(strokes, bw, bh, ax, ay)
    return _brush_cache[key]


def mask_weight(m: dict, Px, Py, lum, W: int, H: int, cu, cv):
    """Weight in [0, 1] of one mask.  Mirrored in the shader (maskW)."""
    t = m.get("type")
    g = m.get("geo") or {}
    if t == "linear" and g:
        ax_, ay_, bx_, by_ = g.get("ax", 0), g.get("ay", 0), g.get("bx", 0), g.get("by", 0.1)
        dx, dy = bx_ - ax_, by_ - ay_
        ll = max(dx * dx + dy * dy, 1e-9)
        tt = ((Px - ax_) * dx + (Py - ay_) * dy) / ll
        w = 1 - smoothstep(0.0, 1.0, tt)
    elif t == "radial" and g:
        a = math.radians(float(g.get("angle", 0)))
        c, s = math.cos(a), math.sin(a)
        dx, dy = Px - g.get("cx", 0.5), Py - g.get("cy", 0.5)
        qx, qy = c * dx + s * dy, -s * dx + c * dy
        e = np.hypot(qx / max(g.get("rx", 0.1), 1e-6), qy / max(g.get("ry", 0.1), 1e-6))
        f = max(float(g.get("feather", 50)) / 100.0, 0.001)
        w = 1 - smoothstep(1 - f, 1.0, e)
    else:
        w = np.zeros_like(Px)
    if m.get("strokes"):
        L = max(W, H)
        bw, bh = brush_size(W, H)
        lay = _brush_cached(m["strokes"], bw, bh, W / L, H / L)
        e = cv2.remap(lay, (cu * bw - 0.5).astype(np.float32), (cv * bh - 0.5).astype(np.float32),
                      cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
        w = np.clip(w + e, 0, 1)
    if m.get("invert"):
        w = 1 - w
    rg = m.get("range") or {}
    if rg.get("on"):
        lo, hi, sm = rg.get("lo", 0) / 100.0, rg.get("hi", 100) / 100.0, max(rg.get("smooth", 20) / 100.0, 0.001)
        w = w * smoothstep(lo - sm, lo, lum) * (1 - smoothstep(hi, hi + sm, lum))
    return np.asarray(w, np.float32)


def active_masks(r: dict) -> list:
    return [m for m in (r.get("masks") or [])[:MAX_MASKS] if m.get("on", True) and any((m.get("adj") or {}).get(k) for k in MASK_ADJ)]


def local_totals(r, mode, cu, cv, rgb, W, H) -> dict:
    """Global settings + the weighted sum of all masks' adjustments
    (scalars when there are no masks, else per-pixel arrays)."""
    tot = {k: float(r[k]) for k in MASK_ADJ}
    masks = active_masks(r)
    if not masks:
        return tot
    L = max(W, H)
    Px, Py = cu * (W / L), cv * (H / L)
    need_lum = any((m.get("range") or {}).get("on") for m in masks)
    lum = None
    if need_lum:
        Yg = (rgb * wb_mult(r["temp"], r["tint"]) * np.float32(2.0 ** float(r["exposure"]))) @ YC
        lum = np.clip(tone_raw(Yg, tone_params(r)) if mode == "raw" else tone_display(Yg, r), 0, 1)
    for m in masks:
        w = mask_weight(m, Px, Py, lum, W, H, cu, cv)
        adj = m.get("adj") or {}
        for k in MASK_ADJ:
            if adj.get(k):
                tot[k] = tot[k] + w * float(adj[k])
    return tot


# ---------------------------------------------------------------- spot removal
def apply_spots(img, maps, spots, cu, cv, lctx, rgb, lt, lc, lb, W, H):
    """Heal / clone circles (in source coords, before lens correction).
    Mirrored in the shader.  Each spot copies from its source position; heal
    spots also carry a colour gain g (destination / source surroundings)."""
    L = max(W, H)
    ax, ay = W / L, H / L
    Px, Py = cu * ax, cv * ay
    for sp in (spots or [])[:MAX_SPOTS]:
        r = float(sp.get("r", 0.01))
        x, y = float(sp.get("x", 0)), float(sp.get("y", 0))
        d = np.hypot(Px - x, Py - y)
        sel = d < r
        if not sel.any():
            continue
        f = max(float(sp.get("feather", 50)) / 100.0, 0.001)
        op = float(sp.get("opacity", 100)) / 100.0
        wgt = ((1 - smoothstep(r * (1 - f), r, d[sel])) * op).astype(np.float32)
        ou = cu[sel] + (float(sp.get("sx", x)) - x) / ax
        ov = cv[sel] + (float(sp.get("sy", y)) - y) / ay
        uvs, gain = lens_uv(ou[None, :].astype(np.float32), ov[None, :].astype(np.float32), lctx)
        s_rgb, s_t, s_c, s_b, _ = sample(img, maps, uvs, gain)
        s_rgb, s_t, s_c, s_b = s_rgb[0], s_t[0], s_c[0], s_b[0]
        g = np.asarray(sp.get("g") or [1, 1, 1], np.float32) if sp.get("mode", "heal") == "heal" else np.ones(3, np.float32)
        lg = float(np.log2(max(float(g @ YC), 1e-6)))
        s_rgb = s_rgb * g
        w3 = wgt[:, None]
        rgb[sel] = rgb[sel] + (s_rgb - rgb[sel]) * w3
        lt[sel] = lt[sel] + (s_t + lg - lt[sel]) * wgt
        lc[sel] = lc[sel] + (s_c + lg - lc[sel]) * wgt
        lb[sel] = lb[sel] + (s_b + lg - lb[sel]) * wgt
    return rgb, lt, lc, lb


def hsl_interp(h_deg: np.ndarray, values: list) -> np.ndarray:
    """Interpolate the 8 band values by hue (smoothstep between centres).
    Large arrays go through a 0.05 degree lookup table."""
    if not any(values):
        return np.zeros_like(h_deg)
    if h_deg.size > 100_000:
        grid = np.arange(0, 360, 0.05, dtype=np.float32)
        table = _hsl_interp_exact(grid, values)
        table = np.append(table, table[0])
        return apply_lut(h_deg / np.float32(360.0), table)
    return _hsl_interp_exact(h_deg, values)


def _hsl_interp_exact(h_deg: np.ndarray, values: list) -> np.ndarray:
    out = np.zeros_like(h_deg)
    for i in range(8):
        c0 = HSL_CENTERS[i]
        c1 = HSL_CENTERS[(i + 1) % 8]
        span = (c1 - c0) % 360.0
        dh = (h_deg - c0) % 360.0
        t = np.clip(dh / span, 0, 1)
        t = t * t * (3 - 2 * t)
        val = values[i] + (values[(i + 1) % 8] - values[i]) * t
        out = np.where(dh < span, val, out)
    return out


# ---------------------------------------------------------------- render
def render(
    img: np.ndarray,
    maps: dict[str, np.ndarray],
    mode: str,
    recipe: dict,
    scale: float = 1.0,
    region=None,
    spatial: bool = True,
    ref_long_edge: int | None = None,
    lens: dict | None = None,
    lblur: np.ndarray | None = None,
) -> np.ndarray:
    """Develop `img` (linear Rec.2020, already at the resolution to sample
    from) with `recipe`.  `scale` = output pixels per source pixel.  Returns
    sRGB-encoded float32 HxWx3 in [0,1].

    spatial=False skips sharpening / noise reduction (the live preview does
    not do them) - used for parity tests.
    """
    r = merge_recipe(recipe, mode)
    geo = r["geometry"]
    H, W = img.shape[:2]
    ow, oh = output_size(W, H, geo, scale)
    reg = region or (0, 0, ow, oh)

    # spatial ops need some margin around a region
    pad = 0
    if spatial and region is not None:
        pad = int(math.ceil(8 * max(1.0, r["sharpen"]["radius"]) + 12))
        reg = (max(0, reg[0] - pad), max(0, reg[1] - pad), min(ow, reg[2] + pad), min(oh, reg[3] + pad))

    cu, cv, U, V = source_uv(W, H, geo, ow, oh, reg)
    lctx = lens_ctx(r, lens, W, H)
    uvs, gain = lens_uv(cu, cv, lctx)
    rgb, lt, lc, lb, inside = sample(img, maps, uvs, gain)
    if r.get("spots"):
        rgb, lt, lc, lb = apply_spots(img, maps, r["spots"], cu, cv, lctx, rgb, lt, lc, lb, W, H)
    if lblur is not None and lens_blur_on(r):
        rgb, lt = apply_lens_blur(rgb, lt, lblur, uvs[1], gain)
    loc = local_totals(r, mode, cu, cv, rgb, W, H)
    col = lambda x: x[..., None] if np.ndim(x) else x
    oscale = scale  # output px per source px
    ref = ref_long_edge or max(W, H)
    px_full = oscale * max(W, H) / ref  # output px per *full-res* px

    # --- white balance + exposure
    ev = loc["exposure"]
    wbm = wb_mult_v(loc["temp"], loc["tint"]) if np.ndim(loc["temp"]) or np.ndim(loc["tint"]) else wb_mult(loc["temp"], loc["tint"])
    rgb = rgb * wbm * col(np.exp2(np.float32(ev)) if np.ndim(ev) else np.float32(2.0**ev))
    Y = rgb @ YC
    v = np.log2(np.maximum(Y, 1e-7) / GREY).astype(np.float32)

    # --- luminance noise reduction (spatial)
    if spatial and r["nr"]["luma"] > 0:
        amt = r["nr"]["luma"] / 100.0
        vb = cv2.bilateralFilter(v, d=0, sigmaColor=0.15 + 0.6 * amt, sigmaSpace=max(1.0, 3.0 * px_full))
        v_nr = v + (vb - v) * min(1.0, amt * 1.5)
        rgb = rgb * (2.0 ** (v_nr - v))[..., None]
        v = v_nr

    off = np.float32(ev - math.log2(GREY)) if not np.ndim(ev) else (ev - math.log2(GREY)).astype(np.float32)
    bt, bc, bb = lt + off, lc + off, lb + off
    sh, hl = loc["shadows"] / 100.0, loc["highlights"] / 100.0
    bb2 = bb + sh * 1.6 * (1 - smoothstep(-6.0, 0.5, bb)) + hl * 1.6 * smoothstep(-1.5, 2.5, bb)
    v2 = bb2 + (v - bb)
    mid = smoothstep(-8.0, -3.0, v) * (1 - smoothstep(1.5, 3.5, v))
    v2 = (
        v2
        + loc["clarity"] / 100.0 * 0.7 * (v - bc) * mid
        + loc["texture"] / 100.0 * 0.8 * (v - bt)
        + loc["dehaze"] / 100.0 * 0.5 * (v - bb)
    )

    # --- sharpening (spatial, on log luminance)
    sp = r["sharpen"]
    if spatial and sp["amount"] > 0:
        rad = max(0.3, float(sp["radius"]) * px_full)
        hp = v - cv2.GaussianBlur(v, (0, 0), rad, borderType=cv2.BORDER_REFLECT)
        mask = 1.0
        if sp["masking"] > 0:
            t = sp["masking"] / 100.0 * 0.4
            edge = np.abs(v - cv2.GaussianBlur(v, (0, 0), rad * 2.5, borderType=cv2.BORDER_REFLECT))
            mask = smoothstep(t * 0.5, t + 1e-4, edge)
        v2 = v2 + sp["amount"] / 100.0 * 1.5 * hp * mask

    rgb = rgb * (2.0 ** np.clip(v2 - v, -12, 12))[..., None]

    # --- tone mapping (per channel)
    if mode == "raw":
        y = tone_raw(rgb, tone_params_v(loc["contrast"], loc["whites"], loc["blacks"]))
    else:
        y = tone_display_v(rgb, loc["contrast"], loc["whites"], loc["blacks"])

    # --- colour, in Oklab (display-linear sRGB primaries)
    lin = srgb_decode(np.clip(y, 0, 1)) @ M_2020_TO_709.T
    L, a, b = to_oklab(lin)
    C = np.hypot(a, b)
    h = np.degrees(np.arctan2(b, a)) % 360.0

    hsl = r["hsl"]
    h0 = h
    if any(hsl["hue"]):
        h = h0 + hsl_interp(h0, hsl["hue"]) / 100.0 * 30.0
    if any(hsl["sat"]):
        C = C * (1 + hsl_interp(h0, hsl["sat"]) / 100.0)
    if any(hsl["lum"]):
        L = L + hsl_interp(h0, hsl["lum"]) / 100.0 * 0.2 * smoothstep(0.02, 0.12, C)
    C = C * (1 + r["vibrance"] / 100.0 * 1.2 * (1 - smoothstep(0.0, 0.2, C)))
    C = C * (1 + loc["saturation"] / 100.0) * (1 + loc["dehaze"] / 100.0 * 0.2)
    C = np.maximum(C, 0)
    hr = np.radians(h)
    a = C * np.cos(hr)
    b = C * np.sin(hr)

    g = r["grading"]
    p = 0.5 - g["balance"] / 100.0 * 0.2
    k = 0.08 + 0.3 * g["blending"] / 100.0
    ws = 1 - smoothstep(p - 0.2 - k, p - 0.2 + k, L)
    wh = smoothstep(p + 0.2 - k, p + 0.2 + k, L)
    wm = np.clip(1 - ws - wh, 0, 1)
    for w, z in ((ws, g["shadows"]), (wm, g["midtones"]), (wh, g["highlights"]), (1.0, g["global"])):
        zr = math.radians(z["h"])
        a = a + w * (z["s"] / 100.0 * 0.1 * math.cos(zr))
        b = b + w * (z["s"] / 100.0 * 0.1 * math.sin(zr))
        L = L + w * (z["l"] / 100.0 * 0.15)

    # --- colour noise reduction (spatial)
    if spatial and r["nr"]["color"] > 0:
        amt = r["nr"]["color"] / 100.0
        sig = max(0.5, (1.0 + 4.0 * amt) * px_full)
        mix = min(1.0, amt * 2.0)
        a = a + (cv2.GaussianBlur(a.astype(np.float32), (0, 0), sig) - a) * mix
        b = b + (cv2.GaussianBlur(b.astype(np.float32), (0, 0), sig) - b) * mix

    lin = from_oklab(L, a, b)

    # --- point curves (master, then per channel) in encoded space
    y = srgb_encode(np.clip(lin, 0, 1))
    cv = r["curve"]
    if not is_identity_curve(cv["master"]):
        y = apply_lut(y, monotone_lut(cv["master"]))
    if not all(is_identity_curve(cv[ch]) for ch in "rgb"):
        y = np.stack([apply_lut(y[..., i], monotone_lut(cv[ch])) for i, ch in enumerate("rgb")], axis=-1)

    # --- vignette (post crop)
    vg = r["vignette"]
    if vg["amount"] != 0:
        rr = np.hypot((U - 0.5) * 2, (V - 0.5) * 2) / math.sqrt(2)
        mp, fe = vg["midpoint"] / 100.0, vg["feather"] / 100.0
        w = smoothstep(mp - fe * 0.5, mp + fe * 0.5 + 0.01, rr)
        amt = vg["amount"] / 100.0
        lin = srgb_decode(y)
        if amt < 0:
            lin = lin * (1 + amt * w)[..., None]
        else:
            lin = lin + (1 - lin) * (amt * w)[..., None]
        y = srgb_encode(lin)

    # --- grain
    gr = r["grain"]
    if gr["amount"] > 0:
        aspect = ow / oh
        cell = 0.0005 + 0.0025 * gr["size"] / 100.0
        n = grain_noise(U, V, cell, aspect)
        yl = y @ np.array([0.2126, 0.7152, 0.0722], np.float32)
        wgt = 0.3 + 0.7 * 4 * yl * (1 - yl)
        y = y + ((n - 0.5) * gr["amount"] / 100.0 * 0.25 * wgt)[..., None]

    y = np.clip(y, 0, 1) * inside[..., None]
    if pad:
        rx0, ry0 = region[0] - reg[0], region[1] - reg[1]
        y = y[ry0 : ry0 + (region[3] - region[1]), rx0 : rx0 + (region[2] - region[0])]
    return y.astype(np.float32)


def render_parallel(img, maps, mode, recipe, scale=1.0, region=None, workers=None, ref_long_edge=None, lens=None,
                    lblur=None):
    """render() split into horizontal strips rendered in threads (numpy and
    OpenCV release the GIL).  Spatial ops get padding per strip, so the result
    matches a single render()."""
    import concurrent.futures as cf
    import os

    r = merge_recipe(recipe, mode)
    H, W = img.shape[:2]
    ow, oh = output_size(W, H, r["geometry"], scale)
    x0, y0, x1, y1 = region or (0, 0, ow, oh)
    workers = workers or min(8, os.cpu_count() or 2)
    rows = y1 - y0
    n = max(1, min(workers * 2, rows // 64))
    bounds = [y0 + rows * i // n for i in range(n + 1)]
    jobs = [(x0, bounds[i], x1, bounds[i + 1]) for i in range(n)]
    with cf.ThreadPoolExecutor(workers) as ex:
        parts = list(ex.map(lambda reg: render(img, maps, mode, r, scale, reg, True, ref_long_edge, lens, lblur), jobs))
    return np.concatenate(parts, axis=0)


# ---------------------------------------------------------------- encoding
def to_jpeg(y: np.ndarray, quality: int = 95, comment: str | None = None) -> bytes:
    arr = (np.clip(y, 0, 1) * 255.0 + 0.5).astype(np.uint8)
    im = Image.fromarray(arr, "RGB")
    buf = io.BytesIO()
    icc = ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes()
    extra = {"comment": comment.encode()} if comment else {}
    im.save(buf, "JPEG", quality=int(quality), subsampling=0 if quality >= 90 else 2, icc_profile=icc, optimize=True, **extra)
    return buf.getvalue()


def watermark(y: np.ndarray, text: str, size: float = 4.0, pos: str = "br", opacity: float = 0.6) -> np.ndarray:
    """Text watermark (white with a soft shadow). size: % of the short edge,
    pos: tl/tr/bl/br/c."""
    from PIL import ImageDraw, ImageFilter, ImageFont

    text = (text or "").strip()[:200]
    if not text:
        return y
    hgt, wid = y.shape[:2]
    px = max(8, round(min(hgt, wid) * max(0.5, min(20.0, size)) / 100))
    try:
        font = ImageFont.load_default(px)
    except Exception:  # Pillow without FreeType
        font = ImageFont.load_default()
    layer = Image.new("L", (wid, hgt), 0)
    d = ImageDraw.Draw(layer)
    x0, y0, x1, y1 = d.textbbox((0, 0), text, font=font)
    tw, th = x1 - x0, y1 - y0
    m = round(px * 0.8)
    x = {"l": m, "r": wid - tw - m, "c": (wid - tw) // 2}[pos[1] if len(pos) == 2 else "c"] - x0
    yy = {"t": m, "b": hgt - th - m, "c": (hgt - th) // 2}[pos[0] if len(pos) == 2 else "c"] - y0
    d.text((x, yy), text, fill=255, font=font)
    a = np.asarray(layer, np.float32) / 255.0
    sh = np.asarray(layer.filter(ImageFilter.GaussianBlur(max(1, px / 12))), np.float32) / 255.0
    sh = np.roll(np.roll(sh, max(1, px // 20), 0), max(1, px // 20), 1)
    op = max(0.0, min(1.0, opacity))
    out = y * (1 - (sh * 0.5 * op)[..., None])
    return out * (1 - (a * op)[..., None]) + (a * op)[..., None]


def to_tiff16(y: np.ndarray) -> bytes:
    arr = (np.clip(y, 0, 1) * 65535.0 + 0.5).astype(np.uint16)
    ok, enc = cv2.imencode(".tif", arr[..., ::-1].copy())
    if not ok:
        raise RuntimeError("TIFF encoding failed")
    return enc.tobytes()


# ---------------------------------------------------------------- upright
def upright(y: np.ndarray, mode: str = "auto") -> dict | None:
    """Find line segments in a (sRGB, oriented, lens corrected) image and the
    straighten/perspective values that make them vertical and horizontal.
    mode: level (angle only), vertical (angle + vertical), auto / full (all)."""
    g = cv2.cvtColor((np.clip(y, 0, 1) * 255).astype(np.uint8), cv2.COLOR_RGB2GRAY)
    h1, w1 = g.shape
    L = max(w1, h1)
    try:
        lsd = cv2.createLineSegmentDetector()
        segs = lsd.detect(g)[0]
    except Exception:
        segs = None
    if segs is None or len(segs) < 3:
        return None
    s = segs.reshape(-1, 4).astype(np.float64)
    ln = np.hypot(s[:, 2] - s[:, 0], s[:, 3] - s[:, 1])
    keep = ln > L * 0.04
    s, ln = s[keep], ln[keep]
    if len(s) < 3:
        return None
    order = np.argsort(-ln)[:400]
    s, ln = s[order], ln[order]
    # centred coordinates (half long edge = 1), like forward_matrix
    c = lambda x, y: ((x - w1 / 2) / (L / 2), (y - h1 / 2) / (L / 2))
    x0, y0 = c(s[:, 0], s[:, 1])
    x1, y1 = c(s[:, 2], s[:, 3])
    wgt = ln / ln.sum()

    def cost(v, h, a):
        v = np.asarray(v, np.float64)[..., None]
        h = np.asarray(h, np.float64)[..., None]
        a = np.radians(np.asarray(a, np.float64))[..., None]
        kv, kh = v / 100 * 0.5, -h / 100 * 0.5
        ca, sa = np.cos(a), np.sin(a)

        def fwd(x, y):
            w = 1 + kh * x + kv * y
            xp, yp = x / w, y / w
            return ca * xp - sa * yp, sa * xp + ca * yp

        ax, ay = fwd(x0, y0)
        bx, by = fwd(x1, y1)
        ang = np.degrees(np.arctan2(by - ay, bx - ax)) % 180.0
        dv = np.abs(ang - 90.0)  # from vertical
        dh = np.minimum(ang, 180.0 - ang)  # from horizontal
        tol = 20.0
        if mode == "level":
            e = np.where(dh < tol, np.minimum(dh, 8.0) ** 2, tol**2 * 0.5)
        elif mode == "vertical":
            e = np.where(dv < tol, np.minimum(dv, 8.0) ** 2, np.where(dh < tol, 0.3 * np.minimum(dh, 8.0) ** 2, tol**2 * 0.5))
        else:
            e = np.where(dv < tol, np.minimum(dv, 8.0) ** 2, np.where(dh < tol, np.minimum(dh, 8.0) ** 2, tol**2 * 0.5))
        out = (e * wgt).sum(-1)
        if mode == "auto":  # prefer moderate corrections
            out = out + 0.0008 * (v[..., 0] ** 2 + h[..., 0] ** 2)
        return out

    use_v = mode in ("vertical", "auto", "full")
    use_h = mode in ("auto", "full")
    best = (0.0, 0.0, 0.0)
    span = (60.0 if use_v else 0.0, 60.0 if use_h else 0.0, 10.0)
    steps = (4.0, 4.0, 0.5)
    for _ in range(4):
        vs = np.arange(best[0] - span[0], best[0] + span[0] + 1e-9, steps[0]) if use_v else np.array([0.0])
        hs = np.arange(best[1] - span[1], best[1] + span[1] + 1e-9, steps[1]) if use_h else np.array([0.0])
        As = np.arange(best[2] - span[2], best[2] + span[2] + 1e-9, steps[2])
        V, Hh, A = np.meshgrid(np.clip(vs, -100, 100), np.clip(hs, -100, 100), np.clip(As, -45, 45), indexing="ij")
        cst = cost(V.ravel(), Hh.ravel(), A.ravel())
        i = int(np.argmin(cst))
        best = (float(V.ravel()[i]), float(Hh.ravel()[i]), float(A.ravel()[i]))
        span = tuple(x * 0.25 for x in span)
        steps = tuple(x * 0.25 for x in steps)
    return {"v": round(best[0], 1), "h": round(best[1], 1), "angle": round(best[2], 2), "lines": int(len(s))}
