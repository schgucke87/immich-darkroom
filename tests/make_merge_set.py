"""Test material for photo merge: three exposure brackets (linear DNG, shifted
a little like handheld shots) and three overlapping panorama tiles (JPEG),
cut from one of the mock photos.  Usage: python tests/make_merge_set.py SRC OUTDIR"""
import sys
from pathlib import Path

import cv2
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from app import engine as E, merge as MG  # noqa: E402

src, out = Path(sys.argv[1]), Path(sys.argv[2])
out.mkdir(parents=True, exist_ok=True)
dec = E.decode_bytes(src.read_bytes(), src.name)
img = E.resize_long(dec.img, 1800).astype(np.float32)
scene = img.copy()
h, w = scene.shape[:2]
scene[h // 10: h // 3, w // 10: w // 2] *= 10.0  # a bright window the middle exposure clips
for name, ev, (dx, dy) in (("BRK_1.dng", -2, (5, -3)), ("BRK_2.dng", 0, (0, 0)), ("BRK_3.dng", 2, (-4, 6))):
    f = np.clip(scene * 2.0**ev, 0, E.RAW_BASELINE)
    M = np.float32([[1, 0, dx], [0, 1, dy]])
    f = cv2.warpAffine(f, M, (w, h), borderMode=cv2.BORDER_REFLECT)
    (out / name).write_bytes(MG.write_dng(f / E.RAW_BASELINE, software="Test", camera_model="Test Bracket Cam"))
srgb = E.to_jpeg  # noqa
y = np.clip(img @ E.M_2020_TO_709.T / E.RAW_BASELINE * 2.0, 0, 1)
y = np.where(y <= 0.0031308, 12.92 * y, 1.055 * np.power(y, 1 / 2.4) - 0.055)
for i, (a, b) in enumerate(((0.0, 0.45), (0.3, 0.75), (0.6, 1.0))):
    t = y[:, int(w * a): int(w * b)]
    cv2.imwrite(str(out / f"PANO_{i + 1}.jpg"), (t[..., ::-1] * 255 + 0.5).astype(np.uint8), [cv2.IMWRITE_JPEG_QUALITY, 92])
print("ok")
