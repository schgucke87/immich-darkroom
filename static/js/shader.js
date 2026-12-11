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
// local adjustments: masks (rows 0-7) and spots (rows 8-39) in a data texture
uniform sampler2D uPar, uBr0, uBr1;
uniform int uMaskN, uSpotN, uMkShow;
uniform vec2 uSrcAsp;    // (W, H) / long edge
uniform float uTemp, uTint;
// lens blur: blurred layer (rgb, alpha) and depth map, see engine.lens_blur_layer
uniform sampler2D uLbTex, uDepth;
uniform int uLbOn, uDepthShow;
uniform vec3 uLbP;       // focus, half focal range, max radius (working px)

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

// tone curve parameters (lo, hi, al, ar) from contrast/whites/blacks (/100)
vec4 toneP(float con, float wh, float bl){
  float m = 0.16 * exp2(con * 0.85);
  float hi = min(5.0, max(0.6, 2.6 - wh * 1.5));
  float lo = min(-min(10.0, 2.9 * YG / m) - bl * 2.5, -1.0);
  return vec4(lo, hi, min(3.0, m * (-lo) / YG), min(3.0, m * hi / (1.0 - YG)));
}
float toneRaw(float c, vec4 tp){
  float u = log2(max(c, exp2(-20.0)) / GREY);
  if (u < 0.0) {
    float s = clamp((u - tp.x) / (-tp.x), 0.0, 1.0);
    return YG * ((3.0 - tp.z)*s*s + (tp.z - 2.0)*s*s*s);
  }
  float s = clamp(u / tp.y, 0.0, 1.0);
  return YG + (1.0 - YG) * (tp.w*s + (3.0 - 2.0*tp.w)*s*s + (tp.w - 2.0)*s*s*s);
}
float toneDisp(float c, float con, float wh, float bl){
  float y = clamp(srgbEnc(c), 0.0, 1.0);
  float S = y*y*(3.0 - 2.0*y);
  y = y + con*0.8*(S - y);
  float bk = -bl*0.15;
  float wt = 1.0 - wh*0.2;
  return (y - bk) / (wt - bk);
}
vec3 wbM(float temp, float tint){
  float a = temp / 100.0 * 0.9, t = tint / 100.0 * 0.6;
  vec3 m = vec3(exp2(a), exp2(-t), exp2(-a));
  return m / dot(m, YC);
}
vec4 par(int row, int col){ return texelFetch(uPar, ivec2(col, row), 0); }
// weight of mask i (see engine.mask_weight)
float maskW(int i, vec2 P, vec2 uv, float lum){
  vec4 inf = par(i, 0);           // type (1 linear, 2 radial, 0 brush), invert, has strokes, -
  vec4 g = par(i, 1);
  vec4 g2 = par(i, 2);            // radial cos, sin, feather; range on
  float w = 0.0;
  if (inf.x == 1.0) {
    vec2 d = g.zw - g.xy;
    float t = dot(P - g.xy, d) / max(dot(d, d), 1e-9);
    w = 1.0 - smoothstep(0.0, 1.0, t);
  } else if (inf.x == 2.0) {
    vec2 d = P - g.xy;
    vec2 q = vec2(g2.x*d.x + g2.y*d.y, -g2.y*d.x + g2.x*d.y);
    float e = length(q / max(g.zw, vec2(1e-6)));
    w = 1.0 - smoothstep(1.0 - g2.z, 1.0, e);
  }
  if (inf.z > 0.0) {
    vec4 b = i < 4 ? texture(uBr0, uv) : texture(uBr1, uv);
    int k = i - (i < 4 ? 0 : 4);
    w = clamp(w + b[k] * 2.0 - 1.0, 0.0, 1.0);
  }
  if (inf.y > 0.0) w = 1.0 - w;
  if (g2.w > 0.0) {
    vec4 rg = par(i, 3);
    w *= smoothstep(rg.x - rg.z, rg.x, lum) * (1.0 - smoothstep(rg.y, rg.y + rg.z, lum));
  }
  return w;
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

  // ---- spot removal: copy from the source circle (heal: with colour gain)
  vec2 P = uv * uSrcAsp;
  for (int i = 0; i < 32; i++) {
    if (i >= uSpotN) break;
    vec4 a = par(8 + i, 0), b = par(8 + i, 1);
    float d = distance(P, a.xy);
    if (d >= b.x) continue;
    float wgt = (1.0 - smoothstep(b.x * (1.0 - b.y), b.x, d)) * b.z;
    vec3 gn = par(8 + i, 2).rgb;
    vec2 sr, sg, sb; float sv;
    lensUV(uv + (a.zw - a.xy) / uSrcAsp, sr, sg, sb, sv);
    vec3 rs = vec3(texture(uSrc, sr).r, texture(uSrc, sg).g, texture(uSrc, sb).b) * sv * gn;
    float lg = log2(max(dot(gn, YC), 1e-6));
    rgb = mix(rgb, rs, wgt);
    lt = mix(lt, texture(uLt, sg).r + lg, wgt);
    lc = mix(lc, texture(uLc, sg).r + lg, wgt);
    lb = mix(lb, texture(uLb, sg).r + lg, wgt);
  }

  // ---- lens blur
  if (uLbOn == 1) {
    vec4 bl = texture(uLbTex, ug);
    vec3 bb = bl.rgb * vg;
    rgb = mix(rgb, bb, bl.a);
    lt = mix(lt, log2(max(dot(bb, YC), exp2(-20.0))), bl.a);
  }

  // ---- masks: global settings + weighted mask adjustments
  float ev = uEV, con = uContrast, hl = uHL, sh = uSH, whi = uWhites, blk = uBlacks;
  float temp = uTemp, tint = uTint, sat = uSat, clar = uClar, dhz = uDehaze, tex = uTex;
  float lum = 0.0;
  if (uMaskN > 0) {
    float Yg = dot(rgb * uWB * exp2(uEV), YC);
    lum = clamp(uMode == 0 ? toneRaw(Yg, vec4(uLo, uHi, uAl, uAr)) : toneDisp(Yg, uContrast, uWhites, uBlacks), 0.0, 1.0);
  }
  for (int i = 0; i < 8; i++) {
    if (i >= uMaskN) break;
    if (par(i, 0).w == 0.0) continue; // off or without adjustments
    float w = maskW(i, P, uv, lum);
    vec4 a1 = par(i, 4), a2 = par(i, 5), a3 = par(i, 6);
    ev += w * a1.x; con += w * a1.y; hl += w * a1.z; sh += w * a1.w;
    whi += w * a2.x; blk += w * a2.y; clar += w * a2.z; dhz += w * a2.w;
    tex += w * a3.x; sat += w * a3.y; temp += w * a3.z; tint += w * a3.w;
  }

  // ---- white balance, exposure
  rgb = rgb * (uMaskN > 0 ? wbM(temp, tint) : uWB) * exp2(ev);
  float Y = dot(rgb, YC);
  float v = log2(max(Y, 1e-7) / GREY);

  // ---- local tone (shadows/highlights/clarity/texture/dehaze)
  float off = ev - log2(GREY);
  float bt = lt + off, bc = lc + off, bb = lb + off;
  float bb2 = bb + sh*1.6*(1.0 - smoothstep(-6.0, 0.5, bb)) + hl*1.6*smoothstep(-1.5, 2.5, bb);
  float v2 = bb2 + (v - bb);
  float mid = smoothstep(-8.0, -3.0, v) * (1.0 - smoothstep(1.5, 3.5, v));
  v2 += clar*0.7*(v - bc)*mid + tex*0.8*(v - bt) + dhz*0.5*(v - bb);
  rgb *= exp2(clamp(v2 - v, -12.0, 12.0));

  // ---- tone mapping
  vec3 y;
  if (uMode == 0) {
    vec4 tp = uMaskN > 0 ? toneP(con, whi, blk) : vec4(uLo, uHi, uAl, uAr);
    y = vec3(toneRaw(rgb.r, tp), toneRaw(rgb.g, tp), toneRaw(rgb.b, tp));
  } else y = vec3(toneDisp(rgb.r, con, whi, blk), toneDisp(rgb.g, con, whi, blk), toneDisp(rgb.b, con, whi, blk));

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
  C = C * (1.0 + sat) * (1.0 + dhz*0.2);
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
  if (uMkShow >= 0) y = mix(y, vec3(1.0, 0.12, 0.12), 0.55 * maskW(uMkShow, P, uv, lum));
  if (uDepthShow == 1) {
    float dv = texture(uDepth, ug).r;
    float c = uLbP.z * clamp((abs(dv - uLbP.x) - uLbP.y) / 0.35, 0.0, 1.0);
    y = mix(vec3(0.08 + 0.84 * dv), vec3(0.3, 0.9, 0.45), 0.55 * (1.0 - smoothstep(0.25, 1.5, c)));
  }
  if ((uClip & 1) != 0 && max(y.r, max(y.g, y.b)) >= 0.998) y = vec3(1.0, 0.1, 0.1);
  else if ((uClip & 2) != 0 && max(y.r, max(y.g, y.b)) <= 0.004) y = vec3(0.15, 0.4, 1.0);
  outColor = vec4(y, 1.0);
}`;

// lens blur pass 1: photo at the working size (area average, like
// cv2.INTER_AREA) + blur radius from the depth map in alpha
const FS_LB_PREP = `#version 300 es
precision highp float;
precision highp sampler2D;
uniform sampler2D uSrc, uDepth;
uniform vec2 uSrcSize, uOutSize;
uniform vec3 uLbP;
out vec4 outColor;
void main(){
  vec2 o = floor(gl_FragCoord.xy);
  vec2 sc = uSrcSize / uOutSize;
  vec2 a = o * sc, b = (o + 1.0) * sc;
  vec3 acc = vec3(0.0); float wsum = 0.0;
  for (int j = 0; j < 12; j++) {
    float y = floor(a.y) + float(j);
    if (y >= b.y) break;
    float wy = min(b.y, y + 1.0) - max(a.y, y);
    for (int i = 0; i < 12; i++) {
      float x = floor(a.x) + float(i);
      if (x >= b.x) break;
      float w = (min(b.x, x + 1.0) - max(a.x, x)) * wy;
      acc += texelFetch(uSrc, ivec2(min(vec2(x, y), uSrcSize - 1.0)), 0).rgb * w;
      wsum += w;
    }
  }
  float d = texelFetch(uDepth, ivec2(o), 0).r;
  float coc = uLbP.z * clamp((abs(d - uLbP.x) - uLbP.y) / 0.35, 0.0, 1.0);
  outColor = vec4(acc / max(wsum, 1e-6), coc);
}`;

// lens blur pass 2: gather over a disc of the pixel's own radius (golden-angle
// spiral, mip-mapped samples); sharper samples do not count
const FS_LB_BLUR = `#version 300 es
precision highp float;
precision highp sampler2D;
uniform sampler2D uW;
uniform vec2 uOutSize;
uniform float uBoost;
out vec4 outColor;
const vec3 YC = vec3(0.2627, 0.6780, 0.0593);
const int N = 64;
void main(){
  vec2 c = gl_FragCoord.xy;
  vec4 c0 = textureLod(uW, c / uOutSize, 0.0);
  float R = c0.a;
  if (R < 0.25) { outColor = vec4(c0.rgb, 0.0); return; }
  float lod = log2(max(1.0, R * 0.2216));
  vec3 acc = vec3(0.0); float ws = 0.0;
  for (int i = 0; i < N; i++) {
    float t = (float(i) + 0.5) / float(N);
    float an = float(i) * 2.39996323;
    vec2 p = (c + R * sqrt(t) * vec2(cos(an), sin(an))) / uOutSize;
    vec4 s0 = textureLod(uW, p, 0.0);
    float w = smoothstep(0.3 * R, 0.6 * R, s0.a) * (1.0 + uBoost * 8.0 * smoothstep(1.0, 4.0, dot(s0.rgb, YC)));
    acc += textureLod(uW, p, lod).rgb * w;
    ws += w;
  }
  vec3 rgb = ws > 1e-6 ? acc / ws : c0.rgb;
  outColor = vec4(rgb, smoothstep(0.25, 1.5, R));
}`;

/** lens blur parameters (see engine.lb_coc): focus, half range, max radius in working px */
export function lbParams(lb, L) {
  return [(lb.focus ?? 50) / 100, ((lb.range ?? 20) / 100) * 0.5, ((lb.amount || 0) / 100) * 0.025 * L];
}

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
    // float render targets: needed for the lens blur passes
    this.lbOk = !!(gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float'));
    const link = (fs) => {
      const q = gl.createProgram();
      gl.attachShader(q, compile(gl, gl.VERTEX_SHADER, VS));
      gl.attachShader(q, compile(gl, gl.FRAGMENT_SHADER, fs));
      gl.bindAttribLocation(q, 0, 'aPos');
      gl.linkProgram(q);
      if (!gl.getProgramParameter(q, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(q));
      return q;
    };
    const p = link(FS);
    this.prog = p;
    this.lbProgs = null;
    if (this.lbOk) {
      try {
        const prep = link(FS_LB_PREP), blur = link(FS_LB_BLUR);
        const uni = (q, names) => Object.fromEntries(names.map((n) => [n, gl.getUniformLocation(q, n)]));
        this.lbProgs = {
          prep, blur,
          up: uni(prep, ['uSrc', 'uDepth', 'uSrcSize', 'uOutSize', 'uLbP']),
          ub: uni(blur, ['uW', 'uOutSize', 'uBoost']),
        };
      } catch (e) { console.warn('lens blur unavailable', e); this.lbOk = false; }
    }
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
    this.localKey = null;
    const mid = new Uint8Array([128, 128, 128, 128]);
    this.setBrush(mid, mid, 1, 1);
    this.depth = null;
    this.lbKey = '';
    this.lb = null;
    this.setDepth(null);
    this._tex('lb', 12, gl.RGBA16F, gl.RGBA, gl.FLOAT, 1, 1, new Float32Array(4), gl.LINEAR);
  }

  /** depth map for the lens blur: {w, h, data: Uint8Array (255 = near)} or null */
  setDepth(d) {
    const gl = this.gl;
    this.depth = d;
    this.lbKey = '';
    this._tex('depth', 11, gl.R8, gl.RED, gl.UNSIGNED_BYTE, d ? d.w : 1, d ? d.h : 1, d ? d.data : new Uint8Array(1), gl.LINEAR);
    this.depthSeq = (this.depthSeq || 0) + 1;
  }

  /** lens blur layer (two passes into float textures); false when off */
  _updateLb(recipe) {
    const lb = recipe.lensBlur;
    if (!lb || !(lb.amount > 0) || !this.depth || !this.lbProgs) return false;
    const key = JSON.stringify([lb.amount, lb.focus, lb.range, lb.boost, this.depthSeq, this.pxSeq]);
    if (key === this.lbKey) return true;
    const gl = this.gl, P = this.lbProgs;
    const { w, h } = this.depth;
    if (!this.lb || this.lb.w !== w || this.lb.h !== h) {
      if (this.lb) { gl.deleteTexture(this.lb.wt); gl.deleteFramebuffer(this.lb.fw); gl.deleteFramebuffer(this.lb.fb); }
      const levels = Math.floor(Math.log2(Math.max(w, h))) + 1;
      const wt = gl.createTexture();
      gl.activeTexture(gl.TEXTURE13);
      gl.bindTexture(gl.TEXTURE_2D, wt);
      gl.texStorage2D(gl.TEXTURE_2D, levels, gl.RGBA16F, w, h);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      this._tex('lb', 12, gl.RGBA16F, gl.RGBA, gl.FLOAT, w, h, null, gl.LINEAR);
      const fw = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fw);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, wt, 0);
      const fb = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.tex.lb, 0);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        this.lbProgs = null; this.lbOk = false;
        return false;
      }
      this.lb = { w, h, wt, fw, fb };
    }
    gl.bindVertexArray(this.vao);
    gl.viewport(0, 0, w, h);
    // pass 1: working image + radius
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.lb.fw);
    gl.useProgram(P.prep);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.tex.src);
    gl.activeTexture(gl.TEXTURE11); gl.bindTexture(gl.TEXTURE_2D, this.tex.depth);
    gl.uniform1i(P.up.uSrc, 0); gl.uniform1i(P.up.uDepth, 11);
    gl.uniform2f(P.up.uSrcSize, this.px.w, this.px.h);
    gl.uniform2f(P.up.uOutSize, w, h);
    gl.uniform3fv(P.up.uLbP, lbParams(lb, Math.max(w, h)));
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.activeTexture(gl.TEXTURE13); gl.bindTexture(gl.TEXTURE_2D, this.lb.wt);
    gl.generateMipmap(gl.TEXTURE_2D);
    // pass 2: gather
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.lb.fb);
    gl.useProgram(P.blur);
    gl.uniform1i(P.ub.uW, 13);
    gl.uniform2f(P.ub.uOutSize, w, h);
    gl.uniform1f(P.ub.uBoost, (lb.boost || 0) / 100);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.lbKey = key;
    return true;
  }

  /** masks + spots -> parameter texture (see maskW / spot loop in the shader) */
  _setLocal(r) {
    const masks = (r.masks || []).slice(0, 8), spots = (r.spots || []).slice(0, 32);
    const key = JSON.stringify([masks.map((m) => [m.type, m.on, m.invert, m.geo, m.range, m.adj, (m.strokes || []).length]), spots]);
    if (key === this.localKey) return;
    this.localKey = key;
    const d = new Float32Array(8 * 40 * 4);
    const set = (row, col, v) => d.set(v, (row * 8 + col) * 4);
    const ADJ = ['exposure', 'contrast', 'highlights', 'shadows', 'whites', 'blacks', 'clarity', 'dehaze', 'texture', 'saturation', 'temp', 'tint'];
    masks.forEach((m, i) => {
      const a = m.adj || {};
      const active = m.on !== false && ADJ.some((k) => a[k]);
      const g = m.geo || {};
      const type = m.type === 'linear' && m.geo ? 1 : m.type === 'radial' && m.geo ? 2 : 0;
      set(i, 0, [type, m.invert ? 1 : 0, (m.strokes || []).length ? 1 : 0, active ? 1 : 0]);
      if (type === 1) set(i, 1, [g.ax ?? 0, g.ay ?? 0, g.bx ?? 0, g.by ?? 0.1]);
      if (type === 2) set(i, 1, [g.cx ?? 0.5, g.cy ?? 0.5, g.rx ?? 0.1, g.ry ?? 0.1]);
      const an = ((g.angle || 0) * Math.PI) / 180;
      const rg = m.range || {};
      set(i, 2, [Math.cos(an), Math.sin(an), Math.max((g.feather ?? 50) / 100, 0.001), rg.on ? 1 : 0]);
      set(i, 3, [(rg.lo ?? 0) / 100, (rg.hi ?? 100) / 100, Math.max((rg.smooth ?? 20) / 100, 0.001), 0]);
      const q = (k) => (a[k] || 0) / 100;
      set(i, 4, [a.exposure || 0, q('contrast'), q('highlights'), q('shadows')]);
      set(i, 5, [q('whites'), q('blacks'), q('clarity'), q('dehaze')]);
      set(i, 6, [q('texture'), q('saturation'), a.temp || 0, a.tint || 0]);
    });
    spots.forEach((p, i) => {
      set(8 + i, 0, [p.x, p.y, p.sx ?? p.x, p.sy ?? p.y]);
      set(8 + i, 1, [p.r, Math.max((p.feather ?? 50) / 100, 0.001), (p.opacity ?? 100) / 100, 0]);
      set(8 + i, 2, p.mode === 'clone' ? [1, 1, 1, 0] : [...(p.g || [1, 1, 1]), 0]);
    });
    const gl = this.gl;
    this._tex('par', 8, gl.RGBA32F, gl.RGBA, gl.FLOAT, 8, 40, d, gl.NEAREST);
    this.maskN = masks.length; this.spotN = spots.length;
  }

  /** brush masks: two RGBA8 images (4 masks each), value = (e + 1) / 2 */
  setBrush(a, b, w, h) {
    const gl = this.gl;
    this._tex('br0', 9, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, w, h, a, gl.LINEAR);
    this._tex('br1', 10, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, w, h, b, gl.LINEAR);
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
    this.pxSeq = (this.pxSeq || 0) + 1;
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
    const lbOn = this._updateLb(recipe);
    const W = opts.target ? opts.target.w : this.canvas.width;
    const H = opts.target ? opts.target.h : this.canvas.height;
    gl.bindFramebuffer(gl.FRAMEBUFFER, opts.target ? opts.target.fbo : null);
    gl.viewport(0, 0, W, H);
    gl.useProgram(this.prog);
    gl.bindVertexArray(this.vao);
    this._setLut(recipe.curve);
    this._setLocal(recipe);
    const names = ['src', 't', 'c', 'b', 'lut', 'lensA', 'lensB', null, 'par', 'br0', 'br1', 'depth', 'lb'];
    const unames = ['uSrc', 'uLt', 'uLc', 'uLb', 'uLut', 'uLensA', 'uLensB', null, 'uPar', 'uBr0', 'uBr1', 'uDepth', 'uLbTex'];
    names.forEach((n, i) => {
      if (!n) return;
      gl.activeTexture(gl.TEXTURE0 + i);
      gl.bindTexture(gl.TEXTURE_2D, this.tex[n]);
      gl.uniform1i(this.u[unames[i]], i);
    });
    gl.uniform1i(this.u.uMaskN, this.maskN);
    gl.uniform1i(this.u.uSpotN, this.spotN);
    gl.uniform1i(this.u.uMkShow, opts.showMask ?? -1);
    gl.uniform1i(this.u.uLbOn, lbOn ? 1 : 0);
    gl.uniform1i(this.u.uDepthShow, opts.showDepth && this.depth ? 1 : 0);
    gl.uniform3fv(this.u.uLbP, lbParams(recipe.lensBlur || {}, this.depth ? Math.max(this.depth.w, this.depth.h) : 1));
    const Ls = Math.max(px.w, px.h);
    gl.uniform2f(this.u.uSrcAsp, px.w / Ls, px.h / Ls);
    gl.uniform1f(this.u.uTemp, recipe.temp);
    gl.uniform1f(this.u.uTint, recipe.tint);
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
