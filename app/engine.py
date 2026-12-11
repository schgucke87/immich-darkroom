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
        "geometry": {"rot": 0, "flip": False, "angle": 0.0, "crop": [0.0, 0.0, 1.0, 1.0]},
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


def decode_bytes(data: bytes, filename: str) -> Decoded:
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


def source_coords(src_w, src_h, geo, out_w, out_h, region=None):
    """For every output pixel: (x, y) float pixel coordinates in the *source*
    image.  region = (x0, y0, x1, y1) in output pixels (default: all)."""
    rot = geo["rot"] % 4
    flip = bool(geo["flip"])
    ang = math.radians(float(geo["angle"]))
    cx, cy, cw, ch = geo["crop"]
    w1, h1 = oriented_dims(src_w, src_h, rot)
    x0, y0, x1, y1 = region or (0, 0, out_w, out_h)
    i = (np.arange(x0, x1, dtype=np.float32) + 0.5) / out_w
    j = (np.arange(y0, y1, dtype=np.float32) + 0.5) / out_h
    U, V = np.meshgrid(i, j)
    # crop -> oriented image pixels
    px = (cx + cw * U) * w1
    py = (cy + ch * V) * h1
    # straighten: rotate around centre of oriented image
    c, s = math.cos(ang), math.sin(ang)
    dx, dy = px - w1 / 2, py - h1 / 2
    qx = c * dx + s * dy + w1 / 2
    qy = -s * dx + c * dy + h1 / 2
    # normalised oriented coords -> undo clockwise 90deg rotations
    u, v = qx / w1, qy / h1
    for _ in range(rot):
        u, v = v, 1.0 - u
    if flip:
        u = 1.0 - u
    return u * src_w - 0.5, v * src_h - 0.5, U, V


# ---------------------------------------------------------------- params
def wb_mult(temp: float, tint: float) -> np.ndarray:
    a = temp / 100.0 * 0.9
    t = tint / 100.0 * 0.6
    m = np.array([2.0**a, 2.0**-t, 2.0**-a], np.float32)
    return m / float(m @ YC)


def tone_params(r: dict) -> dict:
    m = 0.16 * 2.0 ** (r["contrast"] / 100.0 * 0.85)
    hi = min(5.0, max(0.6, 2.6 - r["whites"] / 100.0 * 1.5))
    lo = -min(10.0, 2.9 * YG / m) - r["blacks"] / 100.0 * 2.5
    lo = min(lo, -1.0)
    al = min(3.0, m * (-lo) / YG)
    ar = min(3.0, m * hi / (1.0 - YG))
    return {"lo": lo, "hi": hi, "al": al, "ar": ar}


def tone_raw(c: np.ndarray, tp: dict) -> np.ndarray:
    u = np.log2(np.maximum(c, 2.0**-20) / GREY)
    lo, hi, al, ar = tp["lo"], tp["hi"], tp["al"], tp["ar"]
    s = np.clip((u - lo) / (-lo), 0, 1)
    below = YG * ((3 - al) * s * s + (al - 2) * s * s * s)
    s = np.clip(u / hi, 0, 1)
    above = YG + (1 - YG) * (ar * s + (3 - 2 * ar) * s * s + (ar - 2) * s * s * s)
    return np.where(u < 0, below, above).astype(np.float32)


def tone_display(c: np.ndarray, r: dict) -> np.ndarray:
    y = np.clip(srgb_encode(c), 0, 1)
    k = r["contrast"] / 100.0
    S = y * y * (3 - 2 * y)
    y = y + k * 0.8 * (S - y)
    bk = -r["blacks"] / 100.0 * 0.15
    wt = 1.0 - r["whites"] / 100.0 * 0.2
    return ((y - bk) / (wt - bk)).astype(np.float32)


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

    sx, sy, U, V = source_coords(W, H, geo, ow, oh, reg)
    sx = sx.astype(np.float32)
    sy = sy.astype(np.float32)
    remap = lambda a: cv2.remap(a, sx, sy, cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT, borderValue=0)
    rgb = remap(img)
    lt, lc, lb = remap(maps["t"]), remap(maps["c"]), remap(maps["b"])
    inside = remap(np.ones((H, W), np.float32))
    oscale = scale  # output px per source px
    ref = ref_long_edge or max(W, H)
    px_full = oscale * max(W, H) / ref  # output px per *full-res* px

    # --- white balance + exposure
    ev = float(r["exposure"])
    rgb = rgb * wb_mult(r["temp"], r["tint"]) * np.float32(2.0**ev)
    Y = rgb @ YC
    v = np.log2(np.maximum(Y, 1e-7) / GREY).astype(np.float32)

    # --- luminance noise reduction (spatial)
    if spatial and r["nr"]["luma"] > 0:
        amt = r["nr"]["luma"] / 100.0
        vb = cv2.bilateralFilter(v, d=0, sigmaColor=0.15 + 0.6 * amt, sigmaSpace=max(1.0, 3.0 * px_full))
        v_nr = v + (vb - v) * min(1.0, amt * 1.5)
        rgb = rgb * (2.0 ** (v_nr - v))[..., None]
        v = v_nr

    off = np.float32(ev - math.log2(GREY))
    bt, bc, bb = lt + off, lc + off, lb + off
    sh, hl = r["shadows"] / 100.0, r["highlights"] / 100.0
    bb2 = bb + sh * 1.6 * (1 - smoothstep(-6.0, 0.5, bb)) + hl * 1.6 * smoothstep(-1.5, 2.5, bb)
    v2 = bb2 + (v - bb)
    mid = smoothstep(-8.0, -3.0, v) * (1 - smoothstep(1.5, 3.5, v))
    v2 = (
        v2
        + r["clarity"] / 100.0 * 0.7 * (v - bc) * mid
        + r["texture"] / 100.0 * 0.8 * (v - bt)
        + r["dehaze"] / 100.0 * 0.5 * (v - bb)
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
        y = tone_raw(rgb, tone_params(r))
    else:
        y = tone_display(rgb, r)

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
    C = C * (1 + r["saturation"] / 100.0) * (1 + r["dehaze"] / 100.0 * 0.2)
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


def render_parallel(img, maps, mode, recipe, scale=1.0, region=None, workers=None, ref_long_edge=None):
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
        parts = list(ex.map(lambda reg: render(img, maps, mode, r, scale, reg, True, ref_long_edge), jobs))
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


def to_tiff16(y: np.ndarray) -> bytes:
    arr = (np.clip(y, 0, 1) * 65535.0 + 0.5).astype(np.uint16)
    ok, enc = cv2.imencode(".tif", arr[..., ::-1].copy())
    if not ok:
        raise RuntimeError("TIFF encoding failed")
    return enc.tobytes()
