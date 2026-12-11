// Recipe defaults + parameter maths shared by the renderer.
// Mirrors app/engine.py (default_recipe, monotone_lut, wb_mult, tone_params).

export const HSL_CENTERS = [20, 50, 100, 140, 190, 250, 290, 335];
export const HSL_NAMES = ['Rot', 'Orange', 'Gelb', 'Grün', 'Aquamarin', 'Blau', 'Lila', 'Magenta'];
export const HSL_COLORS = ['#e0453a', '#ec8a2f', '#e6cf3a', '#4fb548', '#3fbfbf', '#3d6fe0', '#8a52d6', '#d64fb0'];
const YC = [0.2627, 0.678, 0.0593];
const YG = 0.4614;

export function defaultRecipe(mode = 'raw') {
  const raw = mode === 'raw';
  const id = () => [[0, 0], [1, 1]];
  return {
    version: 1,
    temp: 0, tint: 0,
    exposure: 0, contrast: 0, highlights: 0, shadows: 0, whites: 0, blacks: 0,
    texture: 0, clarity: 0, dehaze: 0, vibrance: 0, saturation: 0,
    curve: { master: id(), r: id(), g: id(), b: id() },
    hsl: { hue: Array(8).fill(0), sat: Array(8).fill(0), lum: Array(8).fill(0) },
    grading: {
      shadows: { h: 220, s: 0, l: 0 },
      midtones: { h: 30, s: 0, l: 0 },
      highlights: { h: 50, s: 0, l: 0 },
      global: { h: 0, s: 0, l: 0 },
      blending: 50, balance: 0,
    },
    sharpen: { amount: raw ? 40 : 0, radius: 1.0, masking: 0 },
    nr: { luma: 0, color: raw ? 25 : 0 },
    vignette: { amount: 0, midpoint: 50, feather: 50 },
    grain: { amount: 0, size: 25 },
    geometry: { rot: 0, flip: false, angle: 0, crop: [0, 0, 1, 1], persp: { v: 0, h: 0, aspect: 0, scale: 100, x: 0, y: 0 } },
    lens: { profile: false, lensId: null, distortion: 100, vignette: 100, ca: true, manual: 0, manualVig: 0, fringeR: 0, fringeB: 0 },
    lensBlur: { amount: 0, focus: 50, range: 20, boost: 0, fx: null, fy: null },
    masks: [],
    spots: [],
  };
}

export function mergeRecipe(r, mode) {
  const base = defaultRecipe(mode);
  const merge = (d, s) => {
    for (const [k, v] of Object.entries(s || {})) {
      if (d[k] && typeof d[k] === 'object' && !Array.isArray(d[k]) && v && typeof v === 'object' && !Array.isArray(v)) merge(d[k], v);
      else d[k] = v;
    }
    return d;
  };
  return merge(base, r);
}

export const clone = (o) => JSON.parse(JSON.stringify(o));

/** Fritsch-Carlson monotone cubic -> Float32Array LUT on [0,1]. */
export function curveLut(points, n = 1024) {
  const pts = points.map(([x, y]) => [+x, +y]).sort((a, b) => a[0] - b[0]);
  const out = new Float32Array(n);
  const k = pts.length;
  if (k < 2) { for (let j = 0; j < n; j++) out[j] = j / (n - 1); return out; }
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  const d = [];
  for (let i = 0; i < k - 1; i++) d.push((ys[i + 1] - ys[i]) / Math.max(xs[i + 1] - xs[i], 1e-9));
  const m = new Array(k).fill(0);
  m[0] = d[0]; m[k - 1] = d[k - 2];
  for (let i = 1; i < k - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
  for (let i = 0; i < k - 1; i++) {
    if (d[i] === 0) { m[i] = 0; m[i + 1] = 0; }
    else {
      const a = m[i] / d[i], b = m[i + 1] / d[i], s = a * a + b * b;
      if (s > 9) { const t = 3 / Math.sqrt(s); m[i] = t * a * d[i]; m[i + 1] = t * b * d[i]; }
    }
  }
  let i = 0;
  for (let j = 0; j < n; j++) {
    const x = j / (n - 1);
    let y;
    if (x <= xs[0]) y = ys[0];
    else if (x >= xs[k - 1]) y = ys[k - 1];
    else {
      i = 0;
      while (x > xs[i + 1]) i++;
      const h = xs[i + 1] - xs[i], t = (x - xs[i]) / h, t2 = t * t, t3 = t2 * t;
      y = (2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * h * m[i] + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * h * m[i + 1];
    }
    out[j] = Math.min(1, Math.max(0, y));
  }
  return out;
}

export function wbMult(temp, tint) {
  const a = (temp / 100) * 0.9, t = (tint / 100) * 0.6;
  const m = [2 ** a, 2 ** -t, 2 ** -a];
  const s = m[0] * YC[0] + m[1] * YC[1] + m[2] * YC[2];
  return m.map((x) => x / s);
}

/** temp/tint that make the given (input, linear) colour neutral. */
export function wbFromNeutral([r, g, b]) {
  r = Math.max(r, 1e-6); g = Math.max(g, 1e-6); b = Math.max(b, 1e-6);
  const a = 0.5 * Math.log2(b / r);
  const t = Math.log2(g / Math.sqrt(r * b));
  const clampv = (v) => Math.max(-200, Math.min(200, Math.round(v)));
  return { temp: clampv((a / 0.9) * 100), tint: clampv((t / 0.6) * 100) };
}

export function toneParams(r) {
  const m = 0.16 * 2 ** ((r.contrast / 100) * 0.85);
  const hi = Math.min(5, Math.max(0.6, 2.6 - (r.whites / 100) * 1.5));
  let lo = -Math.min(10, (2.9 * YG) / m) - (r.blacks / 100) * 2.5;
  lo = Math.min(lo, -1);
  const al = Math.min(3, (m * -lo) / YG);
  const ar = Math.min(3, (m * hi) / (1 - YG));
  return { lo, hi, al, ar };
}

export function gradingUniforms(g) {
  const z = (o) => {
    const hr = (o.h * Math.PI) / 180;
    return [(o.s / 100) * 0.1 * Math.cos(hr), (o.s / 100) * 0.1 * Math.sin(hr), (o.l / 100) * 0.15];
  };
  return {
    zones: [z(g.shadows), z(g.midtones), z(g.highlights), z(g.global)],
    p: 0.5 - (g.balance / 100) * 0.2,
    k: 0.08 + (0.3 * g.blending) / 100,
  };
}

export function isDefaultCurve(c) {
  return c.length === 2 && c[0][0] === 0 && c[0][1] === 0 && c[1][0] === 1 && c[1][1] === 1;
}
