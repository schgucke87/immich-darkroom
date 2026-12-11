"""Photo merge (like Lightroom's "Photo Merge"): HDR from exposure brackets and
panoramas.  Both work on the scene-linear Rec.2020 data the engine decodes and
produce a linear DNG, so the result is developed like a raw file afterwards.

DNG layout (read back by read_dng, other raw software via LibRaw/Adobe):
  uncompressed 16 bit LinearRaw, RGB = linear Rec.2020, white balance already
  applied (AsShotNeutral 1,1,1), normalised to the brightest value; the
  BaselineExposure tag holds the EV to undo that.
"""
from __future__ import annotations

import io
import logging
import math

import cv2
import numpy as np

from . import engine as E

log = logging.getLogger("darkroom.merge")

M2020_XYZ = np.array([[0.636958, 0.144617, 0.168881],
                      [0.262700, 0.677998, 0.059302],
                      [0.000000, 0.028073, 1.060985]], np.float64)
CAMERA_MODEL = "Immich Darkroom Linear"


# ---------------------------------------------------------------- DNG
def write_dng(lin: np.ndarray, software: str = "Immich Darkroom", camera_model: str = CAMERA_MODEL) -> bytes:
    import tifffile

    lin = np.nan_to_num(lin, nan=0.0, posinf=0.0, neginf=0.0)
    mx = float(np.percentile(lin.max(axis=2), 99.999)) if lin.size else 1.0
    be = math.ceil(math.log2(max(mx, 1.0)) * 100) / 100  # never darker than the reference white
    data = (np.clip(lin / np.float32(2.0**be), 0, 1) * 65535.0 + 0.5).astype(np.uint16)
    cm = np.linalg.inv(M2020_XYZ)
    srat = lambda v: (int(round(v * 1_000_000)), 1_000_000)
    cm_vals = [x for v in cm.reshape(-1) for x in srat(v)]
    extratags = [
        (50706, 1, 4, (1, 4, 0, 0), True),  # DNGVersion
        (50707, 1, 4, (1, 1, 0, 0), True),  # DNGBackwardVersion
        (50708, 2, 0, camera_model, True),  # UniqueCameraModel
        (50717, 3, 3, (65535, 65535, 65535), True),  # WhiteLevel
        (50721, 10, 9, cm_vals, True),  # ColorMatrix1 (XYZ -> "camera" = Rec.2020)
        (50778, 3, 1, 21, True),  # CalibrationIlluminant1 = D65
        (50728, 5, 3, (1, 1, 1, 1, 1, 1), True),  # AsShotNeutral
        (50730, 10, 1, srat(be), True),  # BaselineExposure
    ]
    buf = io.BytesIO()
    tifffile.imwrite(buf, data, photometric=34892, planarconfig="contig", compression=None,
                     subfiletype=0, extratags=extratags, software=software, metadata=None, rowsperstrip=64)
    return buf.getvalue()


def read_dng(data: bytes) -> np.ndarray | None:
    """Our own linear DNGs (exact, with BaselineExposure); None for others."""
    import tifffile

    try:
        with tifffile.TiffFile(io.BytesIO(data)) as tf:
            p = tf.pages[0]
            ucm = p.tags.get(50708)
            if not ucm or ucm.value != CAMERA_MODEL:
                return None
            be_t = p.tags.get(50730)
            be = be_t.value[0] / be_t.value[1] if be_t else 0.0
            wl = p.tags.get(50717)
            white = float(np.max(wl.value)) if wl else 65535.0
            arr = p.asarray()
    except Exception:
        return None
    if arr.ndim != 3 or arr.shape[2] != 3:
        return None
    return arr.astype(np.float32) * np.float32(2.0**be / white)


# ---------------------------------------------------------------- helpers
def _lum(img):
    return img @ E.YC


def _gray8(img, gain=1.0, long=1600):
    small = E.resize_long(img, long)
    y = np.clip(_lum(small) * gain / E.RAW_BASELINE, 0, 1) ** (1 / 2.2)
    return (y * 255 + 0.5).astype(np.uint8), small.shape[1] / img.shape[1]


def lens_correct(img: np.ndarray, prof: dict | None) -> np.ndarray:
    """Undistort + devignette + TCA with a lens profile (engine grids)."""
    if not prof:
        return img
    H, W = img.shape[:2]
    lens = {"profile": True, "distortion": 100, "vignette": 100, "ca": True}
    ctx = E.lens_ctx({"lens": lens}, prof, W, H)
    if ctx is None:
        return img
    out = np.empty_like(img)
    step = 512  # strips keep the coordinate arrays small
    xs = ((np.arange(W, dtype=np.float32) + 0.5) / W)[None, :]
    for y0 in range(0, H, step):
        y1 = min(H, y0 + step)
        v = ((np.arange(y0, y1, dtype=np.float32) + 0.5) / H)[:, None]
        u = np.broadcast_to(xs, (y1 - y0, W)).copy()
        vv = np.broadcast_to(v, (y1 - y0, W)).copy()
        uvs, gain = E.lens_uv(u, vv, ctx)
        for c in range(3):
            mx = (uvs[c][0] * W - 0.5).astype(np.float32)
            my = (uvs[c][1] * H - 0.5).astype(np.float32)
            out[y0:y1, :, c] = cv2.remap(np.ascontiguousarray(img[..., c]), mx, my, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
        if gain is not None:
            out[y0:y1] *= gain[..., None]
    return out


# ---------------------------------------------------------------- HDR
def _ratio(a, b, clip_a, clip_b):
    """Brightness factor k with a ~= k * b (both linear), from pixels well
    exposed in both."""
    ya, yb = a.max(axis=2), b.max(axis=2)
    m = (ya > 0.03 * clip_a) & (ya < 0.8 * clip_a) & (yb > 0.03 * clip_b) & (yb < 0.8 * clip_b)
    if m.sum() < 200:
        return None
    la, lb = _lum(a)[m], _lum(b)[m]
    ok = (la > 1e-6) & (lb > 1e-6)
    return float(np.exp(np.median(np.log(la[ok] / lb[ok])))) if ok.sum() > 100 else None


def _homography(src8, dst8, min_inliers=25):
    sift = cv2.SIFT_create(4000)
    k1, d1 = sift.detectAndCompute(src8, None)
    k2, d2 = sift.detectAndCompute(dst8, None)
    if d1 is None or d2 is None or len(k1) < 8 or len(k2) < 8:
        return None
    m = cv2.BFMatcher(cv2.NORM_L2).knnMatch(d1, d2, k=2)
    good = [a for a, b in (x for x in m if len(x) == 2) if a.distance < 0.75 * b.distance]
    if len(good) < min_inliers:
        return None
    p1 = np.float32([k1[g.queryIdx].pt for g in good])
    p2 = np.float32([k2[g.trainIdx].pt for g in good])
    H, inl = cv2.findHomography(p1, p2, cv2.RANSAC, 2.5)
    if H is None or inl.sum() < min_inliers:
        return None
    return H


def hdr_merge(frames: list[np.ndarray], align: bool = True, deghost: int = 0, progress=lambda f, t="": None) -> np.ndarray:
    """frames: linear Rec.2020 (engine units), same size.  Returns the merged
    radiance in the units of the reference (middle) exposure."""
    n = len(frames)
    if n < 2:
        raise ValueError("Mindestens zwei Belichtungen nötig")
    shapes = {f.shape for f in frames}
    if len(shapes) != 1:
        raise ValueError("Die Fotos haben unterschiedliche Größen")
    clips = [max(float(f.max()), 1e-6) for f in frames]
    smalls = [E.resize_long(f, 1200) for f in frames]
    # brightness order + factors relative to the middle exposure
    mean = [float(np.median(_lum(s))) for s in smalls]
    order = sorted(range(n), key=lambda i: mean[i])
    ref = order[n // 2]
    k = [1.0] * n
    for i in range(n):
        if i != ref:
            r = _ratio(smalls[i], smalls[ref], clips[i], clips[ref])
            k[i] = r if r else mean[i] / max(mean[ref], 1e-9)
    progress(0.15, "Belichtungen ausgewertet")
    # alignment (homography to the reference), on brightness-matched 8 bit
    H, W = frames[0].shape[:2]
    aligned = list(frames)
    valid = [None] * n
    if align:
        g_ref, s = _gray8(frames[ref], 1.0)
        S = np.diag([s, s, 1.0])
        for j, i in enumerate(order):
            if i == ref:
                continue
            g, _ = _gray8(frames[i], 1.0 / k[i])
            Hm = _homography(g, g_ref)
            if Hm is not None:
                Hf = np.linalg.inv(S) @ Hm @ S
                aligned[i] = cv2.warpPerspective(frames[i], Hf, (W, H), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT)
                # a few pixels in: the edge pixels were interpolated with the black border
                valid[i] = cv2.erode(cv2.warpPerspective(np.ones((H, W), np.uint8), Hf, (W, H), flags=cv2.INTER_NEAREST),
                                     np.ones((7, 7), np.uint8)) > 0
            progress(0.15 + 0.4 * (j + 1) / n, "Ausgerichtet")
    # weights: hat over the exposure range, zero near clipping, more weight
    # for longer exposures (less noise)
    lr = aligned[ref] / np.float32(k[ref])
    acc = np.zeros_like(lr)
    wsum = np.zeros(lr.shape[:2], np.float32)
    ref_v = aligned[ref].max(axis=2) / clips[ref]
    ref_ok = (ref_v > 0.02) & (ref_v < 0.92)
    thr = {1: 0.9, 2: 0.55, 3: 0.3}.get(int(deghost), None)
    darkest = order[0]
    for i in range(n):
        img = aligned[i]
        v = img.max(axis=2) / clips[i]
        w = np.clip(1.0 - np.abs(2.0 * v - 1.0) ** 6, 0, 1).astype(np.float32)
        w[v > 0.92] = 0.0
        w *= np.float32(k[i] / max(k) + 0.05)
        if valid[i] is not None:
            w[~valid[i]] = 0.0
        rad = img / np.float32(k[i])
        if thr is not None and i != ref:
            d = np.abs(np.log(_lum(rad) + 1e-4) - np.log(_lum(lr) + 1e-4))
            ghost = ((d > thr) & ref_ok & (v > 0.02) & (v < 0.92)).astype(np.float32)
            ghost = cv2.GaussianBlur(cv2.dilate(ghost, np.ones((9, 9), np.uint8)), (0, 0), 6)
            w *= np.clip(1.0 - 2.0 * ghost, 0, 1)
        w = cv2.GaussianBlur(w, (0, 0), 1.5)
        if i == darkest:  # fallback where everything else is clipped
            w += 1e-4
        if i == ref:
            w += 1e-5
        acc += rad * w[..., None]
        wsum += w
        progress(0.55 + 0.4 * (i + 1) / n, "Zusammengeführt")
    out = acc / wsum[..., None]
    # crop away the borders the alignment left without data
    m = np.ones((H, W), bool)
    for vm in valid:
        if vm is not None:
            m &= vm
    if not m.all():
        x0, y0, x1, y1 = _max_rect(m)
        out = out[y0:y1, x0:x1]
    return np.ascontiguousarray(out, dtype=np.float32)


# ---------------------------------------------------------------- panorama
def _max_rect(mask: np.ndarray, long: int = 600) -> tuple[int, int, int, int]:
    """Largest axis-aligned rectangle inside mask (x0, y0, x1, y1)."""
    H, W = mask.shape
    s = min(1.0, long / max(H, W))
    m = cv2.resize(mask.astype(np.uint8), (max(1, round(W * s)), max(1, round(H * s))), interpolation=cv2.INTER_AREA) >= 1
    h, w = m.shape
    heights = np.zeros(w, np.int32)
    best = (0, 0, 0, 0, 0)
    for y in range(h):
        heights = np.where(m[y], heights + 1, 0)
        stack = []
        for x in range(w + 1):
            cur = heights[x] if x < w else 0
            start = x
            while stack and stack[-1][1] >= cur:
                sx, sh = stack.pop()
                area = sh * (x - sx)
                if area > best[0]:
                    best = (area, sx, y - sh + 1, x, y + 1)
                start = sx
            stack.append((start, cur))
    _, x0, y0, x1, y1 = best
    if best[0] == 0:
        return 0, 0, W, H
    # back to full size, a pixel inside
    X0, Y0 = math.ceil(x0 / s) + 1, math.ceil(y0 / s) + 1
    X1, Y1 = math.floor(x1 / s) - 1, math.floor(y1 / s) - 1
    return max(0, X0), max(0, Y0), min(W, X1), min(H, Y1)


def pano_merge(load, n: int, projection: str = "spherical", auto_crop: bool = True,
               progress=lambda f, t="": None, max_mp: float = 250.0) -> np.ndarray:
    """load(i) -> linear frame i (already lens corrected).  Frames are loaded
    twice (features, then composing) so only one full frame is in memory."""
    if n < 2:
        raise ValueError("Mindestens zwei Fotos nötig")
    work_mp = 0.6
    feats, sizes, smalls = [], [], []
    finder = cv2.SIFT_create(3000)
    work_scale = None
    for i in range(n):
        img = load(i)
        h, w = img.shape[:2]
        sizes.append((w, h))
        if work_scale is None:
            work_scale = min(1.0, math.sqrt(work_mp * 1e6 / (w * h)))
        small = cv2.resize(img, (max(1, round(w * work_scale)), max(1, round(h * work_scale))), interpolation=cv2.INTER_AREA)
        smalls.append(small)
        g = (np.clip(_lum(small) / max(float(np.percentile(_lum(small), 99)), 1e-6), 0, 1) ** (1 / 2.2) * 255).astype(np.uint8)
        feats.append(cv2.detail.computeImageFeatures2(finder, g))
        del img
        progress(0.3 * (i + 1) / n, "Merkmale gesucht")
    matcher = cv2.detail.BestOf2NearestMatcher(False, 0.3)
    pairs = matcher.apply2(feats)
    matcher.collectGarbage()
    keep = cv2.detail.leaveBiggestComponent(feats, pairs, 1.0)
    keep = [int(x) for x in np.asarray(keep).reshape(-1)]
    if len(keep) < 2:
        raise ValueError("Die Fotos überlappen zu wenig – kein Panorama gefunden")
    if len(keep) < n:
        log.info("pano: using %d of %d photos", len(keep), n)
    feats = [feats[i] for i in keep]
    smalls = [smalls[i] for i in keep]
    sizes = [sizes[i] for i in keep]
    pairs = matcher.apply2(feats)
    est = cv2.detail.HomographyBasedEstimator()
    ok, cams = est.apply(feats, pairs, None)
    if not ok:
        raise ValueError("Panorama konnte nicht berechnet werden")
    for c in cams:
        c.R = c.R.astype(np.float32)
    adj = cv2.detail.BundleAdjusterRay()
    adj.setConfThresh(1.0)
    adj.setRefinementMask(np.ones((3, 3), np.uint8))
    ok, cams = adj.apply(feats, pairs, cams)
    if not ok:
        raise ValueError("Panorama: Ausgleichsrechnung fehlgeschlagen")
    rmats = cv2.detail.waveCorrect([np.copy(c.R) for c in cams], cv2.detail.WAVE_CORRECT_HORIZ)
    for c, r in zip(cams, rmats):
        c.R = r
    focal = float(np.median([c.focal for c in cams]))
    proj = {"spherical": "spherical", "cylindrical": "cylindrical", "perspective": "plane"}.get(projection, "spherical")
    progress(0.4, "Ausgerichtet")

    # exposure compensation on the small linear frames
    sw = cv2.PyRotationWarper(proj, focal)
    rois, wsm = [], []
    for c, sm in zip(cams, smalls):
        K = c.K().astype(np.float32)
        corner, warped = sw.warp(sm, K, c.R, cv2.INTER_LINEAR, cv2.BORDER_CONSTANT)
        _, mk = sw.warp(np.full(sm.shape[:2], 255, np.uint8), K, c.R, cv2.INTER_NEAREST, cv2.BORDER_CONSTANT)
        rois.append((corner, warped.shape[1], warped.shape[0]))
        wsm.append((_lum(warped), cv2.erode(mk, np.ones((3, 3), np.uint8)) > 0))
    gains = _gains(rois, wsm)

    # compose at full resolution (capped)
    scale = 1.0 / work_scale
    total = 0.0
    for c, (w, h) in zip(cams, sizes):
        total += w * h
    if total / 1e6 > max_mp:
        scale *= math.sqrt(max_mp * 1e6 / total)
    warper = cv2.PyRotationWarper(proj, focal * scale)
    Ks = []
    for c in cams:
        K = c.K().astype(np.float32)
        K[0, 0] *= scale; K[0, 1] *= scale; K[0, 2] *= scale
        K[1, 1] *= scale; K[1, 2] *= scale
        Ks.append(K)
    full_rois = []
    for K, c, (w, h) in zip(Ks, cams, sizes):
        sz = (round(w * work_scale * scale), round(h * work_scale * scale))
        full_rois.append((warper.warpRoi(sz, K, c.R), sz))
    x0 = min(r[0] for r, _ in full_rois); y0 = min(r[1] for r, _ in full_rois)
    x1 = max(r[0] + r[2] for r, _ in full_rois); y1 = max(r[1] + r[3] for r, _ in full_rois)
    PW, PH = x1 - x0, y1 - y0
    if PW * PH > 600e6:
        raise ValueError("Panorama wäre zu groß")
    acc = np.zeros((PH, PW, 3), np.float32)
    wsum = np.zeros((PH, PW), np.float32)
    for j, (i, K, c) in enumerate(zip(keep, Ks, cams)):
        img = load(i)
        sz = full_rois[j][1]
        if (img.shape[1], img.shape[0]) != sz:
            img = cv2.resize(img, sz, interpolation=cv2.INTER_AREA if sz[0] < img.shape[1] else cv2.INTER_LINEAR)
        corner, warped = warper.warp(img, K, c.R, cv2.INTER_LINEAR, cv2.BORDER_CONSTANT)
        del img
        _, mk = warper.warp(np.full((sz[1], sz[0]), 255, np.uint8), K, c.R, cv2.INTER_NEAREST, cv2.BORDER_CONSTANT)
        mk = cv2.erode(mk, np.ones((3, 3), np.uint8))
        d = cv2.distanceTransform((mk > 0).astype(np.uint8), cv2.DIST_L2, 3)
        d /= max(float(d.max()), 1.0)
        w = d ** 4  # feathering that leans towards each photo's centre (less ghosting)
        ox, oy = corner[0] - x0, corner[1] - y0
        hh, ww = warped.shape[:2]
        acc[oy:oy + hh, ox:ox + ww] += warped * (w * gains[j])[..., None]
        wsum[oy:oy + hh, ox:ox + ww] += w
        del warped
        progress(0.45 + 0.5 * (j + 1) / len(keep), "Zusammengesetzt")
    covered = wsum > 0
    out = acc / np.maximum(wsum, 1e-12)[..., None]
    del acc
    if auto_crop:
        cx0, cy0, cx1, cy1 = _max_rect(covered)
        out = out[cy0:cy1, cx0:cx1]
    return np.ascontiguousarray(out, dtype=np.float32)


def _gains(rois, warped) -> list[float]:
    """Per-photo exposure gains from the overlaps (least squares in log)."""
    n = len(rois)
    A, b = [], []
    for i in range(n):
        for j in range(i + 1, n):
            (ci, wi, hi), (cj, wj, hj) = rois[i], rois[j]
            ax0, ay0 = max(ci[0], cj[0]), max(ci[1], cj[1])
            ax1, ay1 = min(ci[0] + wi, cj[0] + wj), min(ci[1] + hi, cj[1] + hj)
            if ax1 <= ax0 or ay1 <= ay0:
                continue
            li, mi = warped[i]; lj, mj = warped[j]
            si = (slice(ay0 - ci[1], ay1 - ci[1]), slice(ax0 - ci[0], ax1 - ci[0]))
            sj = (slice(ay0 - cj[1], ay1 - cj[1]), slice(ax0 - cj[0], ax1 - cj[0]))
            m = mi[si] & mj[sj]
            if m.sum() < 500:
                continue

            a, c = li[si][m], lj[sj][m]
            ok = (a > 1e-4) & (c > 1e-4) & (a < 0.9 * E.RAW_BASELINE) & (c < 0.9 * E.RAW_BASELINE)
            if ok.sum() < 300:
                continue
            r = float(np.median(np.log(a[ok] / c[ok])))
            row = np.zeros(n); row[i], row[j] = -1.0, 1.0  # g_i * a = g_j * c  ->  log g_j - log g_i = r
            wgt = math.sqrt(ok.sum())
            A.append(row * wgt); b.append(r * wgt)
    lam = 2.0
    for i in range(n):
        row = np.zeros(n); row[i] = lam
        A.append(row); b.append(0.0)
    x, *_ = np.linalg.lstsq(np.array(A), np.array(b), rcond=None)
    g = np.exp(x - np.median(x))
    return [float(np.clip(v, 0.25, 4.0)) for v in g]
