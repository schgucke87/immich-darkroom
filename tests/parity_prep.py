"""Build a proxy + expected numpy render for the WebGL parity test."""
import json, sys, struct, math, pathlib
import numpy as np, cv2
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent))
from app import engine as E, lens as LZ

src, outdir = sys.argv[1], pathlib.Path(sys.argv[2])
outdir.mkdir(parents=True, exist_ok=True)
dec = E.decode_bytes(open(src, 'rb').read(), src)
p = E.resize_long(dec.img, 900)
m = E.blur_maps(p)
h, w = p.shape[:2]
qw, qh = math.ceil(w / 4), math.ceil(h / 4)
c = cv2.resize(m['c'], (qw, qh), interpolation=cv2.INTER_AREA)
b = cv2.resize(m['b'], (qw, qh), interpolation=cv2.INTER_AREA)
# what the GPU effectively sees (half floats, quarter-res maps upsampled)
p16 = p.astype(np.float16).astype(np.float32)
maps = {'t': m['t'].astype(np.float16).astype(np.float32),
        'c': cv2.resize(c.astype(np.float16).astype(np.float32), (w, h), interpolation=cv2.INTER_LINEAR),
        'b': cv2.resize(b.astype(np.float16).astype(np.float32), (w, h), interpolation=cv2.INTER_LINEAR)}
parts = [np.ascontiguousarray(a, np.float16).tobytes() for a in (p, m['t'], c, b)]
hdr = {"w": w, "h": h, "qw": qw, "qh": qh, "mode": dec.mode, "fullW": w, "fullH": h}
offs, pos = {}, 0
for n, part in zip(("rgb", "t", "c", "b"), parts):
    offs[n] = pos; pos += len(part)
hdr["offsets"] = offs
hj = json.dumps(hdr).encode(); hj += b" " * ((-len(hj) - 8) % 4)
(outdir / 'proxy.bin').write_bytes(b"DRK1" + struct.pack("<I", len(hj)) + hj + b"".join(parts))

recipes = []
r = E.default_recipe(dec.mode); recipes.append(r)
r = E.default_recipe(dec.mode)
r.update(temp=25, tint=-10, exposure=1.3, contrast=30, highlights=-60, shadows=50, whites=20, blacks=-15,
         texture=30, clarity=40, dehaze=20, vibrance=30, saturation=-10)
r['curve']['master'] = [[0, 0.03], [0.3, 0.25], [0.7, 0.8], [1, 1]]
r['curve']['b'] = [[0, 0], [0.5, 0.45], [1, 1]]
r['hsl'] = {'hue': [10, 0, -20, 30, 0, -15, 0, 5], 'sat': [20, -30, 0, 40, 0, 25, 0, 0], 'lum': [0, 10, 0, -20, 0, -30, 0, 0]}
r['grading']['shadows'] = {'h': 200, 's': 30, 'l': -10}
r['grading']['highlights'] = {'h': 40, 's': 20, 'l': 5}
r['grading']['balance'] = 20
r['vignette'] = {'amount': -40, 'midpoint': 40, 'feather': 60}
r['grain'] = {'amount': 30, 'size': 40}
r['geometry'] = {'rot': 1, 'flip': True, 'angle': 4.5, 'crop': [0.1, 0.05, 0.75, 0.85]}
recipes.append(r)
# transform + lens (profile + manual)
prof = LZ.profile({'make': 'Canon', 'model': 'Canon EOS 5D Mark II', 'lensModel': 'EF24-105mm f/4L IS USM', 'focalLength': 24, 'fNumber': 4}, w, h)
r = E.default_recipe(dec.mode)
r['geometry']['persp'] = {'v': 35, 'h': -20, 'aspect': 10, 'scale': 92, 'x': 3, 'y': -2}
r['geometry']['angle'] = -3
r['lens'].update(profile=True, distortion=80, vignette=100, ca=True, manual=25, manualVig=-20, fringeR=30, fringeB=-20)
recipes.append(r)
r = E.default_recipe(dec.mode)
r['lens'].update(profile=False, manual=-40, manualVig=40)
recipes.append(r)
# masks + spots
L = max(w, h); ax, ay = w / L, h / L
r = E.default_recipe(dec.mode)
lin = E.default_mask('linear'); lin['geo'] = {'ax': 0.2, 'ay': 0.0, 'bx': 0.2, 'by': 0.4}; lin['adj'].update(exposure=-1.2, temp=-30, saturation=20)
rad = E.default_mask('radial'); rad['geo'] = {'cx': 0.55 * ax, 'cy': 0.5 * ay, 'rx': 0.2, 'ry': 0.12, 'angle': 20, 'feather': 60}
rad['invert'] = True; rad['range'] = {'on': True, 'lo': 30, 'hi': 80, 'smooth': 15}; rad['adj'].update(exposure=0.8, contrast=40, clarity=50, shadows=30)
bru = E.default_mask('brush'); bru['strokes'] = [
    {'erase': False, 'r': 0.05, 'feather': 70, 'flow': 80, 'pts': [0.1 * ax, 0.7 * ay, 0.3 * ax, 0.8 * ay, 0.5 * ax, 0.75 * ay]},
    {'erase': True, 'r': 0.03, 'feather': 40, 'flow': 100, 'pts': [0.3 * ax, 0.7 * ay, 0.3 * ax, 0.9 * ay]}]
bru['adj'].update(exposure=1.5, whites=30, blacks=-20, dehaze=30, texture=40, tint=20, highlights=-50)
r['masks'] = [lin, rad, bru]
r['spots'] = [{'x': 0.3 * ax, 'y': 0.3 * ay, 'sx': 0.4 * ax, 'sy': 0.3 * ay, 'r': 0.03, 'feather': 50, 'opacity': 100, 'mode': 'heal', 'g': [1.1, 0.95, 0.9]},
              {'x': 0.7 * ax, 'y': 0.6 * ay, 'sx': 0.75 * ax, 'sy': 0.7 * ay, 'r': 0.05, 'feather': 30, 'opacity': 80, 'mode': 'clone'}]
r['lens'].update(profile=True)
recipes.append(r)
(outdir / 'recipes.json').write_text(json.dumps({'mode': dec.mode, 'recipes': recipes, 'lens': LZ.public(prof)}))
for i, rr in enumerate(recipes):
    y = E.render(p16, maps, dec.mode, rr, spatial=False, lens=prof)
    np.save(outdir / f'expected{i}.npy', y)
    print('expected', i, y.shape)
