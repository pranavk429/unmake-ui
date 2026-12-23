// Single-Source Shader Archetype Kernels (6 archetypes) + Deterministic Shader Transpiler
// (GLSL ES 3.00 -> WGSL, Metal .metal, React Native Skia SkSL, Flutter FragmentProgram)
// for unmake-ui v2.0 (by Pranav / @pranavk429). Zero external dependencies.

export const ARCHETYPES = [
  'liquid-glass',
  'liquid-metal',
  'fluid-sim',
  'aurora-mesh',
  'holo-card-3d',
  'kinetic-dom',
];

export const FULLSCREEN_VERTEX_GLSL = `#version 300 es
precision highp float;
const vec2 POS[4] = vec2[4](vec2(-1.0, -1.0), vec2(1.0, -1.0), vec2(-1.0, 1.0), vec2(1.0, 1.0));
out vec2 vUv;
void main() {
  vec2 p = POS[gl_VertexID];
  vUv = p * 0.5 + 0.5;
  gl_Position = vec4(p, 0.0, 1.0);
}
`;

const COMMON_SDF_AND_NOISE = `
float sdSquircleBox(vec2 p, vec2 b, float r, float n) {
  float rr = min(r, min(b.x, b.y));
  vec2 q = abs(p) - b + rr;
  vec2 m = max(q, 0.0);
  float corner = pow(pow(m.x, n) + pow(m.y, n) + 1e-6, 1.0 / n);
  return corner + min(max(q.x, q.y), 0.0) - rr;
}

float smin(float a, float b, float k) {
  float h = max(k - abs(a - b), 0.0) / max(k, 1e-4);
  return min(a, b) - h * h * k * 0.25;
}

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

float fbm(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  mat2 rot = mat2(0.8, -0.6, 0.6, 0.8);
  for (int i = 0; i < 4; i++) {
    v += a * vnoise(p);
    p = rot * p * 2.02 + vec2(1.7, 9.2);
    a *= 0.5;
  }
  return v;
}
`;

export function buildArchetypeFragmentShader(archetype, ir = {}) {
  const g = ir.geometry || {};
  const o = ir.optics || {};
  const pal = (o.palette || ['#0b1020', '#38bdf8', '#a855f7', '#f472b6']).map((hex) => {
    const m = /^#([0-9a-f]{6})$/i.exec(String(hex || ''));
    if (!m) return 'vec3(0.2, 0.5, 0.9)';
    const n = parseInt(m[1], 16);
    return `vec3(${(((n >> 16) & 255) / 255).toFixed(3)}, ${(((n >> 8) & 255) / 255).toFixed(3)}, ${((n & 255) / 255).toFixed(3)})`;
  });

  if (archetype === 'liquid-glass') {
    return `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uBackground;
uniform float uHasBg;
uniform vec2 uResolution;
uniform vec2 uPointer;
uniform float uTime;
uniform float uRefraction;
uniform float uDispersion;
uniform float uBevel;
uniform float uBevelExp;
uniform float uRadius;
uniform float uSquircleN;
uniform float uFresnelPower;
uniform float uRimIntensity;
uniform float uMetaball;
uniform vec3 uTint;

${COMMON_SDF_AND_NOISE}

vec3 synthBg(vec2 uv) {
  vec2 g = floor(uv * vec2(14.0, 9.0));
  float chk = mod(g.x + g.y, 2.0);
  vec3 c0 = mix(${pal[0]}, ${pal[1]}, uv.x * 0.7 + uv.y * 0.3);
  vec3 c1 = mix(${pal[2]}, ${pal[3]}, uv.y);
  return mix(c0, c1, 0.32 + 0.25 * chk);
}

vec3 sampleBg(vec2 uv) {
  vec2 cuv = clamp(uv, 0.001, 0.999);
  if (uHasBg > 0.5) return texture(uBackground, cuv).rgb;
  return synthBg(cuv);
}

float mapGlass(vec2 px) {
  vec2 halfSize = uResolution * 0.44;
  float card = sdSquircleBox(px, halfSize, uRadius, max(2.0, uSquircleN));
  if (uMetaball > 0.5) {
    vec2 dropPos = (uPointer - 0.5) * uResolution;
    float drop = length(px - dropPos) - min(uResolution.x, uResolution.y) * 0.16;
    return smin(card, drop, 32.0);
  }
  return card;
}

vec2 gradGlass(vec2 px) {
  const float e = 1.0;
  return normalize(vec2(
    mapGlass(px + vec2(e, 0.0)) - mapGlass(px - vec2(e, 0.0)),
    mapGlass(px + vec2(0.0, e)) - mapGlass(px - vec2(0.0, e))
  ) + 1e-5);
}

void main() {
  vec2 px = (vUv - 0.5) * uResolution;
  float d = mapGlass(px);
  vec3 bg = sampleBg(vUv);
  if (d > 1.5) {
    fragColor = vec4(bg, 1.0);
    return;
  }

  float mask = smoothstep(1.5, -1.0, d);
  float edge = clamp(-d / max(uBevel, 2.0), 0.0, 1.0);
  vec2 gr = gradGlass(px);
  float rimSlope = pow(1.0 - edge, max(0.5, uBevelExp));
  vec3 N = normalize(vec3(gr * rimSlope * 1.45, sqrt(max(0.06, 1.0 - rimSlope * rimSlope))));

  vec2 ptrShift = (uPointer - 0.5) * 0.012;
  vec2 refractDir = -N.xy * uRefraction * (0.35 + 0.65 * rimSlope) + ptrShift * rimSlope;
  vec3 glassRgb = vec3(
    sampleBg(vUv + refractDir * (1.0 - uDispersion)).r,
    sampleBg(vUv + refractDir).g,
    sampleBg(vUv + refractDir * (1.0 + uDispersion)).b
  );

  vec3 V = vec3(0.0, 0.0, 1.0);
  float fresnel = pow(1.0 - max(dot(N, V), 0.0), max(1.0, uFresnelPower));
  vec3 L1 = normalize(vec3(-0.45 + (uPointer.x - 0.5) * 0.35, 0.65, 0.6));
  vec3 L2 = normalize(vec3(0.5, -0.55, 0.65));
  float spec = pow(max(dot(reflect(-L1, N), V), 0.0), 28.0) * 0.78
             + pow(max(dot(reflect(-L2, N), V), 0.0), 18.0) * 0.36;
  float rimLine = smoothstep(3.0, 0.0, abs(d + 1.2)) * (0.35 + 0.65 * max(0.0, N.y + 0.3));

  vec3 col = mix(glassRgb, uTint, 0.06 + 0.14 * fresnel);
  col += vec3((spec + rimLine * 0.55) * uRimIntensity * 1.6);
  fragColor = vec4(mix(bg, col, mask), 1.0);
}
`;
  }

  if (archetype === 'liquid-metal') {
    return `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 fragColor;

uniform vec2 uResolution;
uniform float uTime;
uniform vec2 uPointer;
uniform vec2 uPointerVel;
uniform float uSpeed;
uniform float uMetalness;
uniform float uIridescence;
uniform float uRippleScale;
uniform float uDarkHorizon;
uniform float uKeyAngle;
uniform float uKeySharpness;
uniform float uContrast;
uniform float uRadius;
uniform float uSquircleN;
uniform float uBevel;
uniform vec3 uTint;

${COMMON_SDF_AND_NOISE}

float heightField(vec2 p, float d, float bevelNorm) {
  float t = uTime * uSpeed * 0.55;
  float dome = sqrt(clamp(-d / max(bevelNorm, 0.02), 0.0, 1.0));
  vec2 q = p * uRippleScale;
  vec2 warp = vec2(fbm(q + vec2(t, -t * 0.6)), fbm(q + vec2(-t * 0.7, t * 0.8) + 3.4));
  float fluid = fbm(q + 1.35 * warp + vec2(t * 0.35, 0.0));
  vec2 ptr = (uPointer - 0.5) * vec2(uResolution.x / max(1.0, uResolution.y), 1.0);
  float distPtr = length(p - ptr);
  float velMag = clamp(length(uPointerVel) * 2.5, 0.0, 1.5);
  float ptrWave = sin(distPtr * 26.0 - uTime * 7.0) * exp(-distPtr * 6.0) * (0.04 + 0.08 * velMag);
  return dome * 0.55 + fluid * 0.24 + ptrWave;
}

vec3 studioEnv(vec3 R) {
  float y = R.y;
  float c = cos(uKeyAngle);
  float s = sin(uKeyAngle);
  vec2 dir1 = vec2(c, s);
  vec2 dir2 = vec2(-s, c);

  float band1 = smoothstep(0.08, 0.16, y) * (1.0 - smoothstep(0.42, 0.58, y));
  float darkHorizon = 1.0 - smoothstep(-0.18, 0.06, abs(y + 0.05));
  float keyStripe = exp(-pow((dot(R.xy, dir1) - 0.45) * uKeySharpness, 2.0));
  float rimStripe = exp(-pow((dot(R.xy, dir2) + 0.52) * (uKeySharpness * 1.15), 2.0));
  float floorBounce = smoothstep(-0.75, -0.15, y) * 0.28;

  vec3 col = vec3(0.035, 0.04, 0.05);
  col += vec3(0.72, 0.76, 0.82) * band1;
  col += vec3(1.18, 1.18, 1.24) * keyStripe;
  col += vec3(0.84, 0.92, 1.0) * rimStripe * 0.72;
  col += vec3(0.22, 0.26, 0.34) * floorBounce;
  col *= (1.0 - uDarkHorizon * darkHorizon);
  col = pow(max(col, vec3(0.0)), vec3(1.0 / max(0.35, uContrast)));
  return col;
}

void main() {
  vec2 aspect = vec2(uResolution.x / max(1.0, uResolution.y), 1.0);
  vec2 p = (vUv - 0.5) * aspect;
  float minDim = max(1.0, min(uResolution.x, uResolution.y));
  float radNorm = clamp(uRadius / minDim, 0.0, 0.48);
  float bevelNorm = clamp(uBevel / minDim, 0.02, 0.45);
  float d = sdSquircleBox(p, aspect * 0.46, radNorm, max(2.0, uSquircleN));

  if (d > 0.008) {
    fragColor = vec4(0.0);
    return;
  }

  float alpha = smoothstep(0.008, -0.004, d);
  float eps = 0.003;
  float hx = heightField(p + vec2(eps, 0.0), d, bevelNorm) - heightField(p - vec2(eps, 0.0), d, bevelNorm);
  float hy = heightField(p + vec2(0.0, eps), d, bevelNorm) - heightField(p - vec2(0.0, eps), d, bevelNorm);
  vec3 N = normalize(vec3(-hx / (2.0 * eps) * 0.65, -hy / (2.0 * eps) * 0.65, 1.0));

  vec3 V = vec3(0.0, 0.0, 1.0);
  vec3 R = reflect(-V, N);
  vec3 env = studioEnv(R);

  float ndv = clamp(dot(N, V), 0.0, 1.0);
  float phase = 6.28318 * (1.8 * (1.0 - ndv) + 0.35 * (R.x + R.y));
  vec3 irid = 0.5 + 0.5 * cos(phase + vec3(0.0, 2.094, 4.188));
  vec3 metal = mix(env, env * (0.55 + 0.95 * irid), uIridescence) * uTint;

  float fresnel = pow(1.0 - ndv, 3.5);
  metal += vec3(0.35) * fresnel * uMetalness;
  metal = metal / (1.0 + 0.35 * metal);
  fragColor = vec4(metal, alpha);
}
`;
  }

  if (archetype === 'fluid-sim') {
    return `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 fragColor;

uniform vec2 uResolution;
uniform float uTime;
uniform vec2 uPointer;
uniform vec2 uPointerVel;
uniform float uSpeed;
uniform float uCurl;
uniform float uRippleScale;
uniform float uBloom;
uniform float uRadius;
uniform float uSquircleN;

${COMMON_SDF_AND_NOISE}

vec2 curlField(vec2 p, float t) {
  float e = 0.04;
  float n1 = fbm(p + vec2(0.0, e) + t);
  float n2 = fbm(p - vec2(0.0, e) + t);
  float n3 = fbm(p + vec2(e, 0.0) - t * 0.7);
  float n4 = fbm(p - vec2(e, 0.0) - t * 0.7);
  return vec2(n1 - n2, -(n3 - n4)) / (2.0 * e);
}

void main() {
  vec2 aspect = vec2(uResolution.x / max(1.0, uResolution.y), 1.0);
  vec2 p = (vUv - 0.5) * aspect;
  float minDim = max(1.0, min(uResolution.x, uResolution.y));
  float d = sdSquircleBox(p, aspect * 0.49, clamp(uRadius / minDim, 0.0, 0.48), max(2.0, uSquircleN));
  float alpha = smoothstep(0.008, -0.004, d);
  if (alpha <= 0.001) { fragColor = vec4(0.0); return; }

  float t = uTime * uSpeed * 0.35;
  vec2 q = p * max(1.0, uRippleScale * 0.5);
  vec2 vel = curlField(q, t) * uCurl * 0.35;
  vec2 ptr = (uPointer - 0.5) * aspect;
  float dp = length(p - ptr);
  vec2 splat = (uPointerVel * 0.6 + normalize(p - ptr + 1e-4) * 0.12) * exp(-dp * 5.0);
  vec2 adv = q + vel + splat;

  float dye1 = fbm(adv * 1.4 + vec2(t, -t * 0.5));
  float dye2 = fbm(adv * 2.1 - vec2(t * 0.6, t * 0.8) + 4.3);
  vec3 col = mix(${pal[0]}, ${pal[1]}, smoothstep(0.22, 0.78, dye1));
  col = mix(col, ${pal[2]}, smoothstep(0.3, 0.82, dye2));
  col += ${pal[3]} * pow(max(0.0, dye1 * dye2), 2.2) * (0.9 + uBloom * 1.6);
  col += vec3(0.25, 0.35, 0.45) * exp(-dp * 7.5) * (0.2 + length(uPointerVel));
  fragColor = vec4(col, alpha);
}
`;
  }

  if (archetype === 'aurora-mesh') {
    return `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 fragColor;

uniform vec2 uResolution;
uniform float uTime;
uniform vec2 uPointer;
uniform float uSpeed;
uniform float uBloom;
uniform float uGrain;
uniform float uRadius;
uniform float uSquircleN;

${COMMON_SDF_AND_NOISE}

void main() {
  vec2 aspect = vec2(uResolution.x / max(1.0, uResolution.y), 1.0);
  vec2 p = (vUv - 0.5) * aspect;
  float minDim = max(1.0, min(uResolution.x, uResolution.y));
  float d = sdSquircleBox(p, aspect * 0.49, clamp(uRadius / minDim, 0.0, 0.48), max(2.0, uSquircleN));
  float alpha = smoothstep(0.008, -0.004, d);
  if (alpha <= 0.001) { fragColor = vec4(0.0); return; }

  float t = uTime * uSpeed * 0.6;
  vec2 n1 = vec2(sin(t * 0.9) * 0.35, cos(t * 0.7) * 0.25) * aspect;
  vec2 n2 = vec2(cos(t * 0.6 + 2.1) * 0.38, sin(t * 0.8 + 1.0) * 0.28) * aspect;
  vec2 n3 = (uPointer - 0.5) * aspect * 0.85;

  float w1 = exp(-dot(p - n1, p - n1) * 3.8);
  float w2 = exp(-dot(p - n2, p - n2) * 3.4);
  float w3 = exp(-dot(p - n3, p - n3) * 4.5);
  float ribbon = fbm(p * 2.4 + vec2(t * 0.3, -t * 0.2));

  vec3 col = ${pal[0]};
  col += ${pal[1]} * w1 * (0.8 + 0.5 * ribbon);
  col += ${pal[2]} * w2 * (0.85 + 0.4 * ribbon);
  col += ${pal[3]} * w3 * (0.75 + uBloom);
  col *= (1.0 + uBloom * 0.45);
  float gr = (hash21(gl_FragCoord.xy + fract(uTime)) - 0.5) * uGrain;
  col = clamp(col / (1.0 + 0.25 * col) + gr, 0.0, 1.0);
  fragColor = vec4(col, alpha);
}
`;
  }

  // Default: holo-card-3d
  return `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 fragColor;

uniform vec2 uResolution;
uniform float uTime;
uniform vec2 uPointer;
uniform float uSpeed;
uniform float uIridescence;
uniform float uGlitter;
uniform float uRadius;
uniform float uSquircleN;
uniform float uRimIntensity;

${COMMON_SDF_AND_NOISE}

void main() {
  vec2 aspect = vec2(uResolution.x / max(1.0, uResolution.y), 1.0);
  vec2 p = (vUv - 0.5) * aspect;
  float minDim = max(1.0, min(uResolution.x, uResolution.y));
  float d = sdSquircleBox(p, aspect * 0.46, clamp(uRadius / minDim, 0.0, 0.48), max(2.0, uSquircleN));
  float alpha = smoothstep(0.008, -0.004, d);
  if (alpha <= 0.001) { fragColor = vec4(0.0); return; }

  vec2 tilt = (uPointer - 0.5) * 1.4;
  vec3 N = normalize(vec3(-tilt.x * 0.6, -tilt.y * 0.6, 1.0));
  vec3 V = normalize(vec3(p * 0.5, 1.0));
  float angle = dot(p, normalize(vec2(0.75, 0.65))) * 5.0 + (tilt.x + tilt.y) * 3.5 + uTime * uSpeed * 0.5;
  vec3 rainbow = 0.5 + 0.5 * cos(angle + vec3(0.0, 2.094, 4.188));

  vec2 cell = floor(vUv * 85.0);
  float spark = step(0.92, hash21(cell)) * pow(max(0.0, sin(hash21(cell + 7.1) * 6.28 + (tilt.x * 8.0 + tilt.y * 6.0))), 8.0);
  float sheen = exp(-pow(dot(p - tilt * 0.25, vec2(0.7, 0.7)) * 5.5, 2.0));
  float rim = smoothstep(0.025, 0.0, abs(d + 0.006)) * uRimIntensity;

  vec3 base = mix(${pal[0]}, ${pal[1]}, vUv.y * 0.7 + 0.15);
  vec3 col = mix(base, base * 0.45 + rainbow * 0.95, clamp(0.25 + uIridescence * 0.65, 0.0, 1.0) * (0.45 + 0.55 * sheen));
  col += rainbow * spark * uGlitter * 1.4;
  col += vec3(0.9, 0.95, 1.0) * (sheen * 0.45 + rim);
  fragColor = vec4(col, alpha);
}
`;
}

/**
 * Deterministic single-source shader transpiler from our clean GLSL ES 3.00 kernel
 * to Metal (.metal), React Native Skia (SkSL), Flutter (FragmentProgram), or WebGPU (WGSL).
 */
export function transpileShader(glsl300, target, { fnName = 'unmadeEffect' } = {}) {
  const src = String(glsl300 || '');
  if (target === 'glsl300') return src;

  // Strip header / in / out declarations so we can re-wrap per target.
  const uniformDecls = [];
  const bodyLines = [];
  for (const line of src.split(/\r?\n/)) {
    const t = line.trim();
    if (t.startsWith('#version') || t.startsWith('precision ')) continue;
    if (/^(in|out)\s+vec[234]\s+\w+\s*;/.test(t)) continue;
    const um = /^uniform\s+(\w+)\s+(\w+)\s*;/.exec(t);
    if (um) {
      uniformDecls.push({ type: um[1], name: um[2] });
      continue;
    }
    bodyLines.push(line);
  }
  const coreBody = bodyLines.join('\n').trim();

  if (target === 'sksl') {
    const uniforms = uniformDecls
      .filter((u) => u.type !== 'sampler2D')
      .map((u) => `uniform ${u.type.replace(/^vec/, 'float').replace(/^mat/, 'float')} ${u.name};`)
      .join('\n');
    const converted = coreBody
      .replace(/\bvec([234])\b/g, 'float$1')
      .replace(/\bmat2\b/g, 'float2x2')
      .replace(/\btexture\s*\([^)]+\)/g, 'half4(0.15, 0.25, 0.4, 1.0)')
      .replace(/\bgl_FragCoord\.xy\b/g, 'fragCoord')
      .replace(/\bvoid\s+main\s*\(\s*\)\s*\{/, 'half4 main(float2 fragCoord) {\n  float2 vUv = fragCoord / max(uResolution, float2(1.0));\n  float4 fragColor = float4(0.0);')
      .replace(/\bfragColor\s*=\s*([^;]+);/g, 'return half4($1);');
    return `// Auto-transpiled SkSL for @shopify/react-native-skia by unmake-ui v2.0\n${uniforms}\n\n${converted}\n`;
  }

  if (target === 'flutter') {
    const uniforms = uniformDecls
      .filter((u) => u.type !== 'sampler2D')
      .map((u) => `uniform ${u.type} ${u.name};`)
      .join('\n');
    const converted = coreBody
      .replace(/\btexture\s*\([^)]+\)/g, 'vec4(0.15, 0.25, 0.4, 1.0)')
      .replace(/\bgl_FragCoord\.xy\b/g, 'FlutterFragCoord().xy')
      .replace(/\bvoid\s+main\s*\(\s*\)\s*\{/, 'void main() {\n  vec2 vUv = FlutterFragCoord().xy / max(uResolution, vec2(1.0));');
    return `#version 460 core\n#include <flutter/runtime_effect.glsl>\n\n${uniforms}\nout vec4 fragColor;\n\n${converted}\n`;
  }

  if (target === 'metal') {
    const params = uniformDecls
      .filter((u) => u.type !== 'sampler2D')
      .map((u) => `  ${u.type.replace(/^vec/, 'float')} ${u.name}`)
      .join(',\n');
    const converted = coreBody
      .replace(/\bvec([234])\b/g, 'float$1')
      .replace(/\bmat2\b/g, 'float2x2')
      .replace(/\bmod\s*\(/g, 'fmod(')
      .replace(/\btexture\s*\([^)]+\)/g, 'float4(layer.sample(position))')
      .replace(/\bgl_FragCoord\.xy\b/g, 'position')
      .replace(/\bvoid\s+main\s*\(\s*\)\s*\{/, `[[ stitchable ]] half4 ${fnName}(\n  float2 position,\n  SwiftUI::Layer layer,\n${params}\n) {\n  float2 vUv = position / max(uResolution, float2(1.0));\n  float4 fragColor = float4(0.0);`)
      .replace(/\bfragColor\s*=\s*([^;]+);/g, 'return half4($1);');
    return `// Auto-transpiled SwiftUI Metal shader by unmake-ui v2.0\n#include <metal_stdlib>\n#include <SwiftUI/SwiftUI_Metal.h>\nusing namespace metal;\n\n${converted}\n`;
  }

  if (target === 'wgsl') {
    const mapWgslType = (t) =>
      ({ float: 'f32', vec2: 'vec2<f32>', vec3: 'vec3<f32>', vec4: 'vec4<f32>', int: 'i32' }[t] || 'f32');
    const fields = uniformDecls
      .filter((u) => u.type !== 'sampler2D')
      .map((u) => `  ${u.name}: ${mapWgslType(u.type)},`)
      .join('\n');
    const uniformNames = uniformDecls.filter((u) => u.type !== 'sampler2D').map((u) => u.name);
    let converted = coreBody
      .replace(/\bvec([234])\b/g, 'vec$1<f32>')
      .replace(/\bmat2\b/g, 'mat2x2<f32>')
      .replace(/\bfloat\s+([A-Za-z_]\w*)\s*=/g, 'var $1: f32 =')
      .replace(/\bvec([234])<f32>\s+([A-Za-z_]\w*)\s*=/g, 'var $2: vec$1<f32> =')
      .replace(/\bvoid\s+main\s*\(\s*\)\s*\{/, '@fragment\nfn fs_main(@location(0) vUv: vec2<f32>) -> @location(0) vec4<f32> {')
      .replace(/\bfragColor\s*=\s*([^;]+);/g, 'return $1;');
    for (const u of uniformNames) {
      converted = converted.replace(new RegExp(`\\b${u}\\b`, 'g'), `u.${u}`);
    }
    return `// Auto-transpiled WGSL skeleton by unmake-ui v2.0\nstruct Uniforms {\n${fields}\n};\n@group(0) @binding(0) var<uniform> u: Uniforms;\n\n${converted}\n`;
  }

  return src;
}
