// WebGL2 live preview renderer.  The maths mirrors app/engine.py render()
// (minus sharpening / noise reduction, which only the server does).
import { curveLut, wbMult, toneParams, gradingUniforms, HSL_CENTERS } from './recipe.js';
import { geoMatrix, lensManualK, lensManualScale } from './geo.js';

const VS = `#version 300 es
in vec2 aPos;
void main(){ gl_Position = vec4(aPos, 0.0, 1.0); }`;

const FS = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

uniform sampler2D uSrc, uLt, uLc, uLb, uLut, uLensA, uLensB;
uniform vec2 uCanvas;
uniform vec4 uView;      // visible part of the output, normalised x0,y0,x1,y1
uniform vec4 uCrop;      // x,y,w,h in oriented-image normalised coords
uniform vec2 uW1H1;      // oriented image size (px)
uniform int uRot;
uniform bool uFlip;
uniform mat3 uGeoM;      // straighten + transform: output px -> image px (oriented)
uniform vec3 uBg;
// lens: profile grids + manual corrections (see engine.lens_uv)
uniform bool uLensOn;
uniform vec3 uLensAmt;   // distortion, vignetting, chromatic aberration
uniform float uLensK, uLensS, uLensMV, uFr, uFb;
uniform vec2 uHD;        // (W, H) / half diagonal

uniform int uMode;       // 0 raw, 1 display
uniform vec3 uWB;
uniform float uEV, uSH, uHL, uClar, uTex, uDehaze;
uniform float uLo, uHi, uAl, uAr;
uniform float uContrast, uBlacks, uWhites;
uniform float uVib, uSat;
uniform float uHslHue[8], uHslSat[8], uHslLum[8], uHslC[8];
uniform vec3 uGrad[4];
uniform float uGradP, uGradK;
uniform float uVigAmt, uVigMid, uVigFeather;
uniform float uGrainAmt, uGrainCell, uAspect;
uniform int uClip;       // 1 highlights, 2 shadows

out vec4 outColor;

const vec3 YC = vec3(0.2627, 0.6780, 0.0593);
const float GREY = 0.18;
const float YG = 0.4614;

vec3 m2020to709(vec3 c){
  return vec3(dot(vec3(1.6605,-0.5876,-0.0728), c),
              dot(vec3(-0.1246,1.1329,-0.0083), c),
              dot(vec3(-0.0182,-0.1006,1.1187), c));
}
float srgbDec(float y){ return y <= 0.04045 ? y/12.92 : pow((max(y,0.04045)+0.055)/1.055, 2.4); }
float srgbEnc(float x){ x = max(x, 0.0); return x <= 0.0031308 ? x*12.92 : 1.055*pow(max(x,0.0031308), 1.0/2.4) - 0.055; }
vec3 srgbDec3(vec3 y){ return vec3(srgbDec(y.r), srgbDec(y.g), srgbDec(y.b)); }
vec3 srgbEnc3(vec3 x){ return vec3(srgbEnc(x.r), srgbEnc(x.g), srgbEnc(x.b)); }
float cbrt(float x){ return sign(x)*pow(abs(x), 1.0/3.0); }

vec3 toOklab(vec3 c){
  float l = cbrt(0.4122214708*c.r + 0.5363325363*c.g + 0.0514459929*c.b);
  float m = cbrt(0.2119034982*c.r + 0.6806995451*c.g + 0.1073969566*c.b);
  float s = cbrt(0.0883024619*c.r + 0.2817188376*c.g + 0.6299787005*c.b);
  return vec3(0.2104542553*l + 0.7936177850*m - 0.0040720468*s,
              1.9779984951*l - 2.4285922050*m + 0.4505937099*s,
              0.0259040371*l + 0.7827717662*m - 0.8086757660*s);
}
vec3 fromOklab(vec3 o){
  float l = o.x + 0.3963377774*o.y + 0.2158037573*o.z;
  float m = o.x - 0.1055613458*o.y - 0.0638541728*o.z;
  float s = o.x - 0.0894841775*o.y - 1.2914855480*o.z;
  l = l*l*l; m = m*m*m; s = s*s*s;
  return vec3( 4.0767416621*l - 3.3077115913*m + 0.2309699292*s,
              -1.2684380046*l + 2.6097574011*m - 0.3413193965*s,
              -0.0041960863*l - 0.7034186147*m + 1.7076147010*s);
}

float toneRaw(float c){
  float u = log2(max(c, exp2(-20.0)) / GREY);
  if (u < 0.0) {
    float s = clamp((u - uLo) / (-uLo), 0.0, 1.0);
    return YG * ((3.0 - uAl)*s*s + (uAl - 2.0)*s*s*s);
  }
  float s = clamp(u / uHi, 0.0, 1.0);
  return YG + (1.0 - YG) * (uAr*s + (3.0 - 2.0*uAr)*s*s + (uAr - 2.0)*s*s*s);
}
float toneDisp(float c){
  float y = clamp(srgbEnc(c), 0.0, 1.0);
  float S = y*y*(3.0 - 2.0*y);
  y = y + uContrast*0.8*(S - y);
  float bk = -uBlacks*0.15;
  float wt = 1.0 - uWhites*0.2;
  return (y - bk) / (wt - bk);
}

float hslInterp(float h, float vals[8]){
  float outv = 0.0;
  for (int i = 0; i < 8; i++) {
    float c0 = uHslC[i];
    float c1 = uHslC[(i+1)%8];
    float span = mod(c1 - c0, 360.0);
    float dh = mod(h - c0, 360.0);
    float t = clamp(dh / span, 0.0, 1.0);
    t = t*t*(3.0 - 2.0*t);
    float v = vals[i] + (vals[(i+1)%8] - vals[i]) * t;
    if (dh < span) outv = v;
  }
  return outv;
}

float lut(float x, int ch){
  float f = clamp(x, 0.0, 1.0) * 1023.0;
  int i0 = int(floor(f));
  int i1 = min(i0 + 1, 1023);
  float t = f - float(i0);
  vec4 a = texelFetch(uLut, ivec2(i0, 0), 0);
  vec4 b = texelFetch(uLut, ivec2(i1, 0), 0);
  return mix(a[ch], b[ch], t);
}

uint hash2(uint x, uint y){
  uint h = (x * 0x8DA6B343u) ^ (y * 0xD8163841u) ^ 0u;
  h ^= h >> 15u; h *= 0x2C1B3C6Du;
  h ^= h >> 12u; h *= 0x297A2D39u;
  h ^= h >> 15u;
  return h >> 8u;
}
float hashf(int x, int y){ return float(hash2(uint(x), uint(y))) * (1.0/16777216.0); }
float grainNoise(vec2 uv){
  float gx = uv.x * uAspect / uGrainCell;
  float gy = uv.y / uGrainCell;
  float x0 = floor(gx), y0 = floor(gy);
  float fx = gx - x0, fy = gy - y0;
  fx = fx*fx*(3.0 - 2.0*fx); fy = fy*fy*(3.0 - 2.0*fy);
  int xi = int(x0) + 100000, yi = int(y0) + 100000;
  float n00 = hashf(xi, yi), n10 = hashf(xi+1, yi), n01 = hashf(xi, yi+1), n11 = hashf(xi+1, yi+1);
  return (n00*(1.0-fx) + n10*fx)*(1.0-fy) + (n01*(1.0-fx) + n11*fx)*fy;
}

void lensUV(vec2 uv, out vec2 ur, out vec2 ug, out vec2 ub, out float gain){
  vec2 d = (uv - 0.5) * uHD;
  float r2 = dot(d, d);
  gain = 1.0;
  if (uLensK != 0.0) uv = 0.5 + (uv - 0.5) * ((1.0 + uLensK*r2) * uLensS);
  if (uLensMV != 0.0) gain = exp2(uLensMV * r2);
  ur = uv; ub = uv;
  if (uLensOn) {
    vec4 a = texture(uLensA, uv);
    vec4 b = texture(uLensB, uv);
    uv += a.xy * uLensAmt.x;
    ur = uv; ub = uv;
    if (uLensAmt.z > 0.0) { ur = uv + b.xy; ub = uv + b.zw; }
    if (uLensAmt.y > 0.0) gain *= pow(max(a.z, 1e-3), uLensAmt.y);
  }
  if (uFr != 0.0) ur = 0.5 + (ur - 0.5) * (1.0 + uFr);
  if (uFb != 0.0) ub = 0.5 + (ub - 0.5) * (1.0 + uFb);
  ug = uv;
}

void main(){
  vec2 f = gl_FragCoord.xy / uCanvas;
  vec2 uvo = vec2(mix(uView.x, uView.z, f.x), mix(uView.y, uView.w, 1.0 - f.y));

  // ---- geometry: output -> source
  vec2 p = (uCrop.xy + uCrop.zw * uvo) * uW1H1;
  vec3 q3 = uGeoM * vec3(p, 1.0);
  vec2 uv = q3.xy / q3.z / uW1H1;
  for (int i = 0; i < 3; i++) { if (i < uRot) uv = vec2(uv.y, 1.0 - uv.x); }
  if (uFlip) uv.x = 1.0 - uv.x;
  // uv: source position before lens correction

  vec2 ur, ug, ub; float vg;
  lensUV(uv, ur, ug, ub, vg);
  if (ug.x < 0.0 || ug.y < 0.0 || ug.x > 1.0 || ug.y > 1.0) { outColor = vec4(uBg, 1.0); return; }
  vec3 rgb = vec3(texture(uSrc, ur).r, texture(uSrc, ug).g, texture(uSrc, ub).b) * vg;
  float lt = texture(uLt, ug).r, lc = texture(uLc, ug).r, lb = texture(uLb, ug).r;

  // ---- white balance, exposure
  rgb = rgb * uWB * exp2(uEV);
  float Y = dot(rgb, YC);
  float v = log2(max(Y, 1e-7) / GREY);

  // ---- local tone (shadows/highlights/clarity/texture/dehaze)
  float off = uEV - log2(GREY);
  float bt = lt + off, bc = lc + off, bb = lb + off;
  float bb2 = bb + uSH*1.6*(1.0 - smoothstep(-6.0, 0.5, bb)) + uHL*1.6*smoothstep(-1.5, 2.5, bb);
  float v2 = bb2 + (v - bb);
  float mid = smoothstep(-8.0, -3.0, v) * (1.0 - smoothstep(1.5, 3.5, v));
  v2 += uClar*0.7*(v - bc)*mid + uTex*0.8*(v - bt) + uDehaze*0.5*(v - bb);
  rgb *= exp2(clamp(v2 - v, -12.0, 12.0));

  // ---- tone mapping
  vec3 y;
  if (uMode == 0) y = vec3(toneRaw(rgb.r), toneRaw(rgb.g), toneRaw(rgb.b));
  else y = vec3(toneDisp(rgb.r), toneDisp(rgb.g), toneDisp(rgb.b));

  // ---- colour (Oklab)
  vec3 lin = m2020to709(srgbDec3(clamp(y, 0.0, 1.0)));
  vec3 lab = toOklab(lin);
  float L = lab.x;
  float C = length(lab.yz);
  float h = mod(degrees(atan(lab.z, lab.y)), 360.0);
  float hs = hslInterp(h, uHslHue), ss = hslInterp(h, uHslSat), ls = hslInterp(h, uHslLum);
  h = h + hs*30.0;
  C = C * (1.0 + ss);
  L = L + ls*0.2*smoothstep(0.02, 0.12, C);
  C = C * (1.0 + uVib*1.2*(1.0 - smoothstep(0.0, 0.2, C)));
  C = C * (1.0 + uSat) * (1.0 + uDehaze*0.2);
  C = max(C, 0.0);
  float hr = radians(h);
  float A = C*cos(hr), B = C*sin(hr);

  float ws = 1.0 - smoothstep(uGradP - 0.2 - uGradK, uGradP - 0.2 + uGradK, L);
  float wh = smoothstep(uGradP + 0.2 - uGradK, uGradP + 0.2 + uGradK, L);
  float wm = clamp(1.0 - ws - wh, 0.0, 1.0);
  vec3 g = ws*uGrad[0] + wm*uGrad[1] + wh*uGrad[2] + uGrad[3];
  A += g.x; B += g.y; L += g.z;

  lin = fromOklab(vec3(L, A, B));

  // ---- point curves
  y = srgbEnc3(clamp(lin, 0.0, 1.0));
  y = vec3(lut(y.r, 0), lut(y.g, 0), lut(y.b, 0));
  y = vec3(lut(y.r, 1), lut(y.g, 2), lut(y.b, 3));

  // ---- vignette
  if (uVigAmt != 0.0) {
    float rr = length((uvo - 0.5)*2.0) / sqrt(2.0);
    float w = smoothstep(uVigMid - uVigFeather*0.5, uVigMid + uVigFeather*0.5 + 0.01, rr);
    vec3 l2 = srgbDec3(y);
    if (uVigAmt < 0.0) l2 = l2 * (1.0 + uVigAmt*w);
    else l2 = l2 + (1.0 - l2)*(uVigAmt*w);
    y = srgbEnc3(l2);
  }

  // ---- grain
  if (uGrainAmt > 0.0) {
    float n = grainNoise(uvo);
    float yl = dot(y, vec3(0.2126, 0.7152, 0.0722));
    float wgt = 0.3 + 0.7*4.0*yl*(1.0 - yl);
    y += (n - 0.5)*uGrainAmt*0.25*wgt;
  }
  y = clamp(y, 0.0, 1.0);
  if ((uClip & 1) != 0 && max(y.r, max(y.g, y.b)) >= 0.998) y = vec3(1.0, 0.1, 0.1);
  else if ((uClip & 2) != 0 && max(y.r, max(y.g, y.b)) <= 0.004) y = vec3(0.15, 0.4, 1.0);
  outColor = vec4(y, 1.0);
}`;

function compile(gl, type, src) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
  return s;
}

/** undo the server's transport encoding: high/low byte planes, row-wise delta per channel */
function unpackPlane(buf, off, rows, cols, ch) {
  const n = rows * cols;
  const hi = new Uint8Array(buf, off, n), lo = new Uint8Array(buf, off + n, n);
  const out = new Uint16Array(n);
  for (let r = 0, i = 0; r < rows; r++) {
    const end = i + cols;
    for (let k = 0; k < ch && i < end; k++, i++) out[i] = (hi[i] << 8) | lo[i];
    for (; i < end; i++) out[i] = (((hi[i] << 8) | lo[i]) + out[i - ch]) & 0xffff;
  }
  return out;
}
export function parseProxy(buf) {
  const dv = new DataView(buf);
  const magic = String.fromCharCode(...new Uint8Array(buf, 0, 4));
  if (magic !== 'DRK1' && magic !== 'DRK2') throw new Error('bad proxy');
  const hl = dv.getUint32(4, true);
  const header = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 8, hl)));
  const base = 8 + hl;
  const o = header.offsets;
  const { w, h, qw, qh } = header;
  if (header.enc === 'delta-split') {
    return {
      ...header,
      rgb: unpackPlane(buf, base + o.rgb, h, w * 3, 3),
      t: unpackPlane(buf, base + o.t, h, w, 1),
      c: unpackPlane(buf, base + o.c, qh, qw, 1),
      b: unpackPlane(buf, base + o.b, qh, qw, 1),
    };
  }
  return {
    ...header,
    rgb: new Uint16Array(buf, base + o.rgb, w * h * 3),
    t: new Uint16Array(buf, base + o.t, w * h),
    c: new Uint16Array(buf, base + o.c, qw * qh),
    b: new Uint16Array(buf, base + o.b, qw * qh),
  };
}

export class Renderer {
  constructor(canvas) {
    this.canvas = canvas;
    const gl = canvas.getContext('webgl2', { preserveDrawingBuffer: true, antialias: false, premultipliedAlpha: false });
    if (!gl) throw new Error('WebGL2 wird von diesem Browser nicht unterstützt');
    this.gl = gl;
    gl.getExtension('EXT_color_buffer_float');
    const p = gl.createProgram();
    gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, VS));
    gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, FS));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    this.prog = p;
    const vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const loc = gl.getAttribLocation(p, 'aPos');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    this.vao = vao;
    this.u = {};
    const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) {
      const info = gl.getActiveUniform(p, i);
      const name = info.name.replace(/\[0\]$/, '');
      this.u[name] = gl.getUniformLocation(p, info.name);
    }
    this.tex = {};
    this.lutKey = '';
    this.lens = null;
    this.setLens(null);
  }

  /** lens profile from /api/lens (grids), or null */
  setLens(prof) {
    const gl = this.gl;
    this.lens = prof;
    const one = new Float32Array([0, 0, 1, 0]);
    if (!prof) {
      this._tex('lensA', 5, gl.RGBA16F, gl.RGBA, gl.FLOAT, 1, 1, one, gl.LINEAR);
      this._tex('lensB', 6, gl.RGBA16F, gl.RGBA, gl.FLOAT, 1, 1, new Float32Array(4), gl.LINEAR);
      return;
    }
    this._tex('lensA', 5, gl.RGBA16F, gl.RGBA, gl.FLOAT, prof.nx, prof.ny, new Float32Array(prof.a), gl.LINEAR);
    this._tex('lensB', 6, gl.RGBA16F, gl.RGBA, gl.FLOAT, prof.nx, prof.ny, new Float32Array(prof.b), gl.LINEAR);
  }

  _tex(name, unit, ifmt, fmt, type, w, h, data, filter) {
    const gl = this.gl;
    if (this.tex[name]) gl.deleteTexture(this.tex[name]);
    const t = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, ifmt, w, h, 0, fmt, type, data);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.tex[name] = t;
  }

  setProxy(px) {
    const gl = this.gl;
    this.px = px;
    this._tex('src', 0, gl.RGB16F, gl.RGB, gl.HALF_FLOAT, px.w, px.h, px.rgb, gl.LINEAR);
    this._tex('t', 1, gl.R16F, gl.RED, gl.HALF_FLOAT, px.w, px.h, px.t, gl.LINEAR);
    this._tex('c', 2, gl.R16F, gl.RED, gl.HALF_FLOAT, px.qw, px.qh, px.c, gl.LINEAR);
    this._tex('b', 3, gl.R16F, gl.RED, gl.HALF_FLOAT, px.qw, px.qh, px.b, gl.LINEAR);
    this.lutKey = '';
  }

  _setLut(curve) {
    const key = JSON.stringify(curve);
    if (key === this.lutKey) return;
    this.lutKey = key;
    const m = curveLut(curve.master), r = curveLut(curve.r), g = curveLut(curve.g), b = curveLut(curve.b);
    const data = new Float32Array(1024 * 4);
    for (let i = 0; i < 1024; i++) {
      data[i * 4] = m[i]; data[i * 4 + 1] = r[i]; data[i * 4 + 2] = g[i]; data[i * 4 + 3] = b[i];
    }
    const gl = this.gl;
    this._tex('lut', 4, gl.RGBA32F, gl.RGBA, gl.FLOAT, 1024, 1, data, gl.NEAREST);
  }

  /** Output size (in proxy pixels) for a geometry. */
  outputSize(geo) {
    const [w1, h1] = geo.rot % 2 ? [this.px.h, this.px.w] : [this.px.w, this.px.h];
    return [geo.crop[2] * w1, geo.crop[3] * h1];
  }

  /**
   * opts: { view:[x0,y0,x1,y1], geometry override, bg:[r,g,b], target:{fbo,w,h} }
   */
  render(recipe, mode, opts = {}) {
    const gl = this.gl;
    const px = this.px;
    if (!px) return;
    const geo = opts.geometry || recipe.geometry;
    const W = opts.target ? opts.target.w : this.canvas.width;
    const H = opts.target ? opts.target.h : this.canvas.height;
    gl.bindFramebuffer(gl.FRAMEBUFFER, opts.target ? opts.target.fbo : null);
    gl.viewport(0, 0, W, H);
    gl.useProgram(this.prog);
    gl.bindVertexArray(this.vao);
    this._setLut(recipe.curve);
    const names = ['src', 't', 'c', 'b', 'lut', 'lensA', 'lensB'];
    const unames = ['uSrc', 'uLt', 'uLc', 'uLb', 'uLut', 'uLensA', 'uLensB'];
    names.forEach((n, i) => {
      gl.activeTexture(gl.TEXTURE0 + i);
      gl.bindTexture(gl.TEXTURE_2D, this.tex[n]);
      gl.uniform1i(this.u[unames[i]], i);
    });
    const U = this.u;
    const r = recipe;
    const [w1, h1] = geo.rot % 2 ? [px.h, px.w] : [px.w, px.h];
    gl.uniform2f(U.uCanvas, W, H);
    gl.uniform4fv(U.uView, opts.view || [0, 0, 1, 1]);
    gl.uniform4fv(U.uCrop, geo.crop);
    gl.uniform2f(U.uW1H1, w1, h1);
    gl.uniform1i(U.uRot, geo.rot % 4);
    gl.uniform1i(U.uFlip, geo.flip ? 1 : 0);
    const M = geoMatrix(geo, w1, h1);
    gl.uniformMatrix3fv(U.uGeoM, false, [M[0], M[3], M[6], M[1], M[4], M[7], M[2], M[5], M[8]]);
    const ln = r.lens || {};
    const prof = ln.profile && this.lens ? this.lens : null;
    const k = lensManualK(ln.manual || 0);
    gl.uniform1i(U.uLensOn, prof ? 1 : 0);
    gl.uniform3f(U.uLensAmt, prof && prof.distortion ? (ln.distortion ?? 100) / 100 : 0,
      prof && prof.vignetting ? (ln.vignette ?? 100) / 100 : 0, prof && prof.tca && ln.ca !== false ? 1 : 0);
    gl.uniform1f(U.uLensK, k);
    gl.uniform1f(U.uLensS, lensManualScale(k));
    gl.uniform1f(U.uLensMV, (ln.manualVig || 0) / 100);
    gl.uniform1f(U.uFr, ((ln.fringeR || 0) / 100) * 0.003);
    gl.uniform1f(U.uFb, ((ln.fringeB || 0) / 100) * 0.003);
    const hd = 0.5 * Math.hypot(px.w, px.h);
    gl.uniform2f(U.uHD, px.w / hd, px.h / hd);
    gl.uniform3fv(U.uBg, opts.bg || [0, 0, 0]);

    gl.uniform1i(U.uMode, mode === 'raw' ? 0 : 1);
    gl.uniform3fv(U.uWB, wbMult(r.temp, r.tint));
    gl.uniform1f(U.uEV, r.exposure);
    gl.uniform1f(U.uSH, r.shadows / 100);
    gl.uniform1f(U.uHL, r.highlights / 100);
    gl.uniform1f(U.uClar, r.clarity / 100);
    gl.uniform1f(U.uTex, r.texture / 100);
    gl.uniform1f(U.uDehaze, r.dehaze / 100);
    const tp = toneParams(r);
    gl.uniform1f(U.uLo, tp.lo); gl.uniform1f(U.uHi, tp.hi); gl.uniform1f(U.uAl, tp.al); gl.uniform1f(U.uAr, tp.ar);
    gl.uniform1f(U.uContrast, r.contrast / 100);
    gl.uniform1f(U.uBlacks, r.blacks / 100);
    gl.uniform1f(U.uWhites, r.whites / 100);
    gl.uniform1f(U.uVib, r.vibrance / 100);
    gl.uniform1f(U.uSat, r.saturation / 100);
    gl.uniform1fv(U.uHslHue, r.hsl.hue.map((x) => x / 100));
    gl.uniform1fv(U.uHslSat, r.hsl.sat.map((x) => x / 100));
    gl.uniform1fv(U.uHslLum, r.hsl.lum.map((x) => x / 100));
    gl.uniform1fv(U.uHslC, HSL_CENTERS);
    const gu = gradingUniforms(r.grading);
    gl.uniform3fv(U.uGrad, gu.zones.flat());
    gl.uniform1f(U.uGradP, gu.p);
    gl.uniform1f(U.uGradK, gu.k);
    gl.uniform1f(U.uVigAmt, r.vignette.amount / 100);
    gl.uniform1f(U.uVigMid, r.vignette.midpoint / 100);
    gl.uniform1f(U.uVigFeather, r.vignette.feather / 100);
    const [ow, oh] = this.outputSize(geo);
    gl.uniform1f(U.uGrainAmt, r.grain.amount / 100);
    gl.uniform1f(U.uGrainCell, 0.0005 + 0.0025 * r.grain.size / 100);
    gl.uniform1f(U.uAspect, ow / oh);
    gl.uniform1i(U.uClip, opts.clip || 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  /** Render the whole output into a small offscreen buffer, return RGBA bytes. */
  readSmall(recipe, mode, maxEdge = 256) {
    const gl = this.gl;
    const [ow, oh] = this.outputSize(recipe.geometry);
    const s = Math.min(1, maxEdge / Math.max(ow, oh));
    const w = Math.max(1, Math.round(ow * s)), h = Math.max(1, Math.round(oh * s));
    if (!this.small || this.small.w !== w || this.small.h !== h) {
      if (this.small) { gl.deleteFramebuffer(this.small.fbo); gl.deleteTexture(this.small.tex); }
      const tex = gl.createTexture();
      gl.activeTexture(gl.TEXTURE7);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      const fbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      this.small = { fbo, tex, w, h };
    }
    this.render(recipe, mode, { target: this.small });
    const out = new Uint8Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, out);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return { data: out, w, h };
  }
}
