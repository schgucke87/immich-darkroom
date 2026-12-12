// Editable preview built in the browser from Immich's ready-made preview
// image (JPEG, ~1440 px), so a photo can be edited at once without waiting for
// the server to decode the original.  Produces the same structure as
// parseProxy() (linear Rec.2020 as float16 + blurred log-luminance maps, see
// app/main.py build_proxy and engine.blur_maps).
//
// Photos that are not RAW: the preview is the photo itself, so this is the
// same data the server would send (only smaller).
// RAW: the preview is the camera's own JPEG.  It is brought back through the
// inverse of Darkroom's default RAW tone curve, so the RAW sliders act on it
// as on the real development - until that arrives and replaces it.
import { defaultRecipe, toneParams } from './recipe.js';

const YC = [0.2627, 0.678, 0.0593];
const GREY = 0.18, YG = 0.4614;
const SIGMA_TEXTURE = 0.0015, SIGMA_CLARITY = 0.012, SIGMA_BASE = 0.04;
const M709_2020 = [[0.6274, 0.3293, 0.0433], [0.0691, 0.9195, 0.0114], [0.0164, 0.088, 0.8956]];

const srgbDec = (y) => (y <= 0.04045 ? y / 12.92 : ((y + 0.055) / 1.055) ** 2.4);
const srgbEnc = (x) => (x <= 0.0031308 ? x * 12.92 : 1.055 * x ** (1 / 2.4) - 0.055);

// float32 -> float16 bits
const f32 = new Float32Array(1), u32 = new Uint32Array(f32.buffer);
export function toHalf(v) {
  f32[0] = v;
  const x = u32[0];
  const s = (x >>> 16) & 0x8000;
  const e = ((x >>> 23) & 0xff) - 112;
  let m = x & 0x7fffff;
  if (e <= 0) {
    if (e < -10) return s;
    m = (m | 0x800000) >> (1 - e);
    return s | ((m + 0x1000) >> 13);
  }
  if (e >= 31) return s | 0x7c00;
  return s | ((e << 10) + ((m + 0x1000) >> 13));
}

/** engine.tone_raw for one value */
function toneRaw(c, tp) {
  const u = Math.log2(Math.max(c, 2 ** -20) / GREY);
  if (u < 0) {
    const s = Math.min(1, Math.max(0, (u - tp.lo) / -tp.lo));
    return YG * ((3 - tp.al) * s * s + (tp.al - 2) * s * s * s);
  }
  const s = Math.min(1, Math.max(0, u / tp.hi));
  return YG + (1 - YG) * (tp.ar * s + (3 - 2 * tp.ar) * s * s + (tp.ar - 2) * s * s * s);
}

let invLut = null;
/** encoded value (0..1) -> linear value that the default RAW tone curve maps to it */
function inverseToneLut(n = 4096) {
  if (invLut) return invLut;
  const tp = toneParams(defaultRecipe('raw'));
  const N = 8192, us = new Float64Array(N), ys = new Float64Array(N);
  for (let i = 0; i < N; i++) { us[i] = tp.lo + ((tp.hi - tp.lo) * i) / (N - 1); ys[i] = toneRaw(GREY * 2 ** us[i], tp); }
  invLut = new Float32Array(n);
  let j = 0;
  for (let k = 0; k < n; k++) {
    const y = k / (n - 1);
    while (j < N - 2 && ys[j + 1] < y) j++;
    const t = ys[j + 1] > ys[j] ? Math.min(1, Math.max(0, (y - ys[j]) / (ys[j + 1] - ys[j]))) : 0;
    invLut[k] = GREY * 2 ** (us[j] + (us[j + 1] - us[j]) * t);
  }
  invLut[0] = 0;
  return invLut;
}

/** separable gaussian, edges clamped */
function gauss(src, w, h, sigma) {
  if (sigma < 0.3) return src.slice();
  const r = Math.max(1, Math.ceil(sigma * 3));
  const k = new Float32Array(2 * r + 1);
  let sum = 0;
  for (let i = -r; i <= r; i++) { k[i + r] = Math.exp(-(i * i) / (2 * sigma * sigma)); sum += k[i + r]; }
  for (let i = 0; i < k.length; i++) k[i] /= sum;
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      let a = 0;
      for (let i = -r; i <= r; i++) { const xx = x + i < 0 ? 0 : x + i >= w ? w - 1 : x + i; a += src[row + xx] * k[i + r]; }
      tmp[row + x] = a;
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let a = 0;
      for (let i = -r; i <= r; i++) { const yy = y + i < 0 ? 0 : y + i >= h ? h - 1 : y + i; a += tmp[yy * w + x] * k[i + r]; }
      out[y * w + x] = a;
    }
  }
  return out;
}

/** box-average down by an integer factor (like cv2.INTER_AREA) */
function shrink(src, w, h, f) {
  const qw = Math.max(1, Math.ceil(w / f)), qh = Math.max(1, Math.ceil(h / f));
  const out = new Float32Array(qw * qh), cnt = new Float32Array(qw * qh);
  for (let y = 0; y < h; y++) {
    const qy = Math.floor(y / f) * qw;
    for (let x = 0; x < w; x++) { const q = qy + Math.floor(x / f); out[q] += src[y * w + x]; cnt[q]++; }
  }
  for (let i = 0; i < out.length; i++) out[i] /= cnt[i];
  return { a: out, qw, qh };
}
const HAS_F16 = typeof Float16Array !== 'undefined';
/** float32 array -> float16 bits (native where the browser has Float16Array) */
const halves = (a) => {
  if (HAS_F16) return new Uint16Array(new Float16Array(a).buffer);
  const o = new Uint16Array(a.length);
  for (let i = 0; i < a.length; i++) o[i] = toHalf(a[i]);
  return o;
};

/**
 * img: a loaded HTMLImageElement / ImageBitmap (Immich preview, sRGB).
 * raw: the photo is a RAW file.  full: [w, h] of the original (oriented) or null.
 */
export function buildQuickProxy(img, raw, full) {
  const w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
  const cv = document.createElement('canvas');
  cv.width = w; cv.height = h;
  const g = cv.getContext('2d', { willReadFrequently: true });
  g.drawImage(img, 0, 0);
  const px = g.getImageData(0, 0, w, h).data;
  const dec = new Float32Array(256);
  for (let i = 0; i < 256; i++) dec[i] = srgbDec(i / 255);
  const inv = raw ? inverseToneLut() : null;
  const n = w * h;
  const lin = new Float32Array(n * 3), ll = new Float32Array(n);
  const M = M709_2020;
  // RAW: linear Rec.2020 -> encoded -> inverse tone curve, as one table over the linear value
  let rawLut = null;
  const RL = 4096;
  if (inv) {
    rawLut = new Float32Array(RL + 1);
    const L = inv.length - 1;
    for (let k = 0; k <= RL; k++) {
      const p = Math.min(1, Math.max(0, srgbEnc((k / RL) ** 2))) * L; // denser near black
      const j = Math.min(L - 1, p | 0);
      rawLut[k] = inv[j] + (inv[j + 1] - inv[j]) * (p - j);
    }
  }
  const tr = (v) => { const p = Math.sqrt(Math.min(1, Math.max(0, v))) * RL; const k = Math.min(RL - 1, p | 0); return rawLut[k] + (rawLut[k + 1] - rawLut[k]) * (p - k); };
  const ln2 = Math.LN2, floor = 2 ** -20;
  for (let i = 0; i < n; i++) {
    const r = dec[px[i * 4]], gg = dec[px[i * 4 + 1]], b = dec[px[i * 4 + 2]];
    let c0 = M[0][0] * r + M[0][1] * gg + M[0][2] * b;
    let c1 = M[1][0] * r + M[1][1] * gg + M[1][2] * b;
    let c2 = M[2][0] * r + M[2][1] * gg + M[2][2] * b;
    if (rawLut) { c0 = tr(c0); c1 = tr(c1); c2 = tr(c2); }
    lin[i * 3] = c0; lin[i * 3 + 1] = c1; lin[i * 3 + 2] = c2;
    ll[i] = Math.log(Math.max(c0 * YC[0] + c1 * YC[1] + c2 * YC[2], floor)) / ln2;
  }
  const rgb = halves(lin);
  const Lmax = Math.max(w, h);
  const t = gauss(ll, w, h, SIGMA_TEXTURE * Lmax);
  // clarity / base maps: quarter size, blurred there (sigma / 4)
  const q = shrink(ll, w, h, 4);
  const c = gauss(q.a, q.qw, q.qh, (SIGMA_CLARITY * Lmax) / 4);
  const bb = gauss(q.a, q.qw, q.qh, (SIGMA_BASE * Lmax) / 4);
  // Immich's preview is never larger than the photo: a smaller stored size is wrong
  let [fw, fh] = full && full[0] && full[1] && Math.max(full[0], full[1]) >= Math.max(w, h) ? full : [w, h];
  if ((fw >= fh) !== (w >= h)) [fw, fh] = [fh, fw]; // the stored size may ignore the orientation
  return {
    w, h, qw: q.qw, qh: q.qh, mode: raw ? 'raw' : 'display', fullW: fw, fullH: fh, quick: true,
    rgb, t: halves(t), c: halves(c), b: halves(bb),
  };
}

/** load an image URL (with cookies) */
export function loadImage(url, cached) {
  return new Promise((resolve, reject) => {
    const im = cached && cached.src.endsWith(url) ? cached : new Image();
    if (im.complete && im.naturalWidth) { resolve(im); return; }
    im.onload = () => resolve(im);
    im.onerror = () => reject(new Error('Vorschau nicht verfügbar'));
    if (im !== cached) im.src = url;
  });
}
