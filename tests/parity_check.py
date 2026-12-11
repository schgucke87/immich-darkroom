import json, sys, pathlib
import numpy as np
d = pathlib.Path(sys.argv[1]); fail = False
for i in range(len(json.loads((d / 'recipes.json').read_text())['recipes'])):
    exp = np.load(d / f'expected{i}.npy')
    meta = json.loads((d / f'gl{i}.json').read_text())
    gl = np.frombuffer((d / f'gl{i}.bin').read_bytes(), np.uint8).reshape(meta['h'], meta['w'], 4)[::-1, :, :3] / 255.0
    if gl.shape != exp.shape:
        print(i, 'shape mismatch', gl.shape, exp.shape); fail = True; continue
    # ignore a 2px border (edge sampling differs slightly)
    e = np.abs(gl - exp)[2:-2, 2:-2]
    print(f'recipe {i}: mean abs err {e.mean()*255:.2f}/255, p99 {np.percentile(e,99)*255:.1f}/255, max {e.max()*255:.0f}/255')
    if e.mean() * 255 > 1.5 or np.percentile(e, 99) * 255 > 8: fail = True
sys.exit(1 if fail else 0)
