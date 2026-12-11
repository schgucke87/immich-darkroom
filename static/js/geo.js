// Geometry maths shared by the renderer and the UI (crop, masks, spots).
// Mirrors app/engine.py (geo_matrix, lens_manual).
//
// Chain, from an output pixel back to the photo:
//   output (U,V) -> crop -> p (oriented px) -> M -> o (oriented px, before
//   straighten/transform) -> undo 90° turns / flip -> uv (source, "corrected")
//   -> [spots] -> lens (manual + profile) -> sampled position.

export const DEFAULT_PERSP = { v: 0, h: 0, aspect: 0, scale: 100, x: 0, y: 0 };

export function mul3(a, b) {
  const o = new Array(9).fill(0);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) o[i * 3 + j] += a[i * 3 + k] * b[k * 3 + j];
  return o;
}
export function inv3(m) {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
  const det = a * A + b * B + c * C;
  return [A / det, -(b * i - c * h) / det, (b * f - c * e) / det,
    B / det, (a * i - c * g) / det, -(a * f - c * d) / det,
    C / det, -(a * h - b * g) / det, (a * e - b * d) / det];
}
export function applyH(m, x, y) {
  const w = m[6] * x + m[7] * y + m[8];
  return [(m[0] * x + m[1] * y + m[2]) / w, (m[3] * x + m[4] * y + m[5]) / w];
}

/** Forward transform in centred coordinates (units: half the long edge). */
export function forwardMatrix(geo) {
  const p = { ...DEFAULT_PERSP, ...(geo.persp || {}) };
  const kv = (p.v / 100) * 0.5, kh = (-p.h / 100) * 0.5;
  const a = (geo.angle * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  const sa = 2 ** ((p.aspect / 100) * 0.5), sc = p.scale / 100;
  const H = [1, 0, 0, 0, 1, 0, kh, kv, 1];
  const R = [c, -s, 0, s, c, 0, 0, 0, 1];
  const A = [sa * sc, 0, p.x / 100, 0, sc / sa, p.y / 100, 0, 0, 1];
  return mul3(A, mul3(R, H));
}

/** Matrix taking p (oriented output px, before crop) to o (oriented image px). */
export function geoMatrix(geo, w1, h1) {
  const L = Math.max(w1, h1);
  const K = [2 / L, 0, -w1 / L, 0, 2 / L, -h1 / L, 0, 0, 1];
  const Ki = [L / 2, 0, w1 / 2, 0, L / 2, h1 / 2, 0, 0, 1];
  return mul3(Ki, mul3(inv3(forwardMatrix(geo)), K));
}

/** oriented normalised -> source normalised (undo 90° turns and flip) */
export function orientedToSource(u, v, geo) {
  for (let i = 0; i < geo.rot % 4; i++) [u, v] = [v, 1 - u];
  if (geo.flip) u = 1 - u;
  return [u, v];
}
export function sourceToOriented(u, v, geo) {
  if (geo.flip) u = 1 - u;
  for (let i = 0; i < geo.rot % 4; i++) [u, v] = [1 - v, u];
  return [u, v];
}

/** output (U,V) -> source uv ("corrected", before lens) */
export function outToSrc([U, V], geo, w, h) {
  const [w1, h1] = geo.rot % 2 ? [h, w] : [w, h];
  const [cx, cy, cw, ch] = geo.crop;
  const M = geoMatrix(geo, w1, h1);
  const [ox, oy] = applyH(M, (cx + cw * U) * w1, (cy + ch * V) * h1);
  return orientedToSource(ox / w1, oy / h1, geo);
}
/** source uv -> output (U,V) */
export function srcToOut([u, v], geo, w, h) {
  const [w1, h1] = geo.rot % 2 ? [h, w] : [w, h];
  const [cx, cy, cw, ch] = geo.crop;
  const [ou, ov] = sourceToOriented(u, v, geo);
  const Mi = inv3(geoMatrix(geo, w1, h1));
  const [px, py] = applyH(Mi, ou * w1, ov * h1);
  return [(px / w1 - cx) / cw, (py / h1 - cy) / ch];
}

/** manual lens distortion: corrected uv -> distorted uv (radial, auto zoom) */
export function lensManualK(amount) { return (-amount / 100) * 0.15; } // + removes barrel distortion
export function lensManualScale(k) { return k > 0 ? 1 / (1 + k) : 1; }
