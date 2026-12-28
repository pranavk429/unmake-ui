// Single-Source Shader Archetype Kernels (5 WebGL shader archetypes) + Uniform Schema Manifest
// + Deterministic Multi-Target Shader Transpiler
// (GLSL ES 3.00 -> Metal .metal, React Native Skia SkSL, Flutter GLSL 460, WebGPU WGSL)
// for unmake-ui v3.0 (by Pranav / @pranavk429). Zero external dependencies.

export const SHADER_ARCHETYPES = [
  'liquid-glass',
  'liquid-metal',
  'fluid-sim',
  'aurora-mesh',
  'holo-card-3d',
];

// Preserved for v2 backwards compatibility (includes legacy 'kinetic-dom' entry).
export const ARCHETYPES = [
  ...SHADER_ARCHETYPES,
  'kinetic-dom',
];

export function isShaderArchetype(archetype) {
  return SHADER_ARCHETYPES.includes(archetype);
}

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

const DEFAULT_FALLBACK_HEX = '#0f172a';

const COMMON_SDF_AND_NOISE = `
float sdSquircleBox(vec2 p, vec2 b, float r, float n) {
  float rr = min(r, min(b.x, b.y));
  vec2 q = abs(p) - b + rr;
  vec2 m = max(q, vec2(0.0));
  float s = max(m.x, m.y);
  float corner = 0.0;
  if (s > 1e-6) {
    m = m / s;
    corner = s * pow(pow(max(m.x, 1e-6), n) + pow(max(m.y, 1e-6), n), 1.0 / max(n, 1.0));
  }
  return corner + min(max(q.x, q.y), 0.0) - rr;
}

float smin(float a, float b, float k) {
  float h = max(k - abs(a - b), 0.0) / max(k, 1e-4);
  return min(a, b) - h * h * k * 0.25;
}

float hash21(vec2 p) {
  vec2 q = fract(p * vec2(123.34, 456.21));
  q += vec2(dot(q, q + vec2(45.32)));
  return fract(q.x * q.y);
}

float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (vec2(3.0) - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

float fbm(vec2 p) {
  vec2 q = p;
  float v = 0.0;
  float a = 0.5;
  mat2 rot = mat2(0.8, -0.6, 0.6, 0.8);
  for (int i = 0; i < 4; i++) {
    v += a * vnoise(q);
    q = rot * q * 2.02 + vec2(1.7, 9.2);
    a *= 0.5;
  }
  return v;
}
`;

function hexToGlslVec3(hex) {
  const s = String(hex || '').trim();
  const m6 = /^#([0-9a-f]{6})$/i.exec(s);
  if (m6) {
    const n = parseInt(m6[1], 16);
    return `vec3(${(((n >> 16) & 255) / 255).toFixed(3)}, ${(((n >> 8) & 255) / 255).toFixed(3)}, ${((n & 255) / 255).toFixed(3)})`;
  }
  const m3 = /^#([0-9a-f]{3})$/i.exec(s);
  if (m3) {
    const [r, g, b] = m3[1].split('').map((c) => parseInt(c + c, 16) / 255);
    return `vec3(${r.toFixed(3)}, ${g.toFixed(3)}, ${b.toFixed(3)})`;
  }
  return null;
}

function normalizePaletteVec3(palette) {
  const list = Array.isArray(palette) ? palette : [];
  const valid = [];
  for (const hex of list) {
    const v = hexToGlslVec3(hex);
    if (v) valid.push(v);
  }
  if (valid.length === 0) {
    valid.push(hexToGlslVec3(DEFAULT_FALLBACK_HEX));
  }
  while (valid.length < 4) {
    valid.push(valid[valid.length - 1]);
  }
  return valid.slice(0, 4);
}

const UNIFORM_TYPE_META = {
  float: { metalType: 'float', skslType: 'float', wgslType: 'f32', floatCount: 1, kind: 'scalar', wgslAlign: 4, wgslSize: 4 },
  int: { metalType: 'int', skslType: 'int', wgslType: 'i32', floatCount: 1, kind: 'scalar', wgslAlign: 4, wgslSize: 4 },
  uint: { metalType: 'uint', skslType: 'int', wgslType: 'u32', floatCount: 1, kind: 'scalar', wgslAlign: 4, wgslSize: 4 },
  bool: { metalType: 'bool', skslType: 'bool', wgslType: 'u32', floatCount: 1, kind: 'scalar', wgslAlign: 4, wgslSize: 4 },
  vec2: { metalType: 'float2', skslType: 'float2', wgslType: 'vec2<f32>', floatCount: 2, kind: 'vector', wgslAlign: 8, wgslSize: 8 },
  vec3: { metalType: 'float3', skslType: 'float3', wgslType: 'vec3<f32>', floatCount: 3, kind: 'vector', wgslAlign: 16, wgslSize: 12 },
  vec4: { metalType: 'float4', skslType: 'float4', wgslType: 'vec4<f32>', floatCount: 4, kind: 'vector', wgslAlign: 16, wgslSize: 16 },
  ivec2: { metalType: 'int2', skslType: 'int2', wgslType: 'vec2<i32>', floatCount: 2, kind: 'vector', wgslAlign: 8, wgslSize: 8 },
  ivec3: { metalType: 'int3', skslType: 'int3', wgslType: 'vec3<i32>', floatCount: 3, kind: 'vector', wgslAlign: 16, wgslSize: 12 },
  ivec4: { metalType: 'int4', skslType: 'int4', wgslType: 'vec4<i32>', floatCount: 4, kind: 'vector', wgslAlign: 16, wgslSize: 16 },
  uvec2: { metalType: 'uint2', skslType: 'int2', wgslType: 'vec2<u32>', floatCount: 2, kind: 'vector', wgslAlign: 8, wgslSize: 8 },
  uvec3: { metalType: 'uint3', skslType: 'int3', wgslType: 'vec3<u32>', floatCount: 3, kind: 'vector', wgslAlign: 16, wgslSize: 12 },
  uvec4: { metalType: 'uint4', skslType: 'int4', wgslType: 'vec4<u32>', floatCount: 4, kind: 'vector', wgslAlign: 16, wgslSize: 16 },
  mat2: { metalType: 'float2x2', skslType: 'float2x2', wgslType: 'mat2x2<f32>', floatCount: 4, kind: 'matrix', wgslAlign: 8, wgslSize: 16 },
  mat3: { metalType: 'float3x3', skslType: 'float3x3', wgslType: 'mat3x3<f32>', floatCount: 9, kind: 'matrix', wgslAlign: 16, wgslSize: 48 },
  mat4: { metalType: 'float4x4', skslType: 'float4x4', wgslType: 'mat4x4<f32>', floatCount: 16, kind: 'matrix', wgslAlign: 16, wgslSize: 64 },
  sampler2D: { metalType: 'SwiftUI::Layer', skslType: 'shader', wgslType: 'texture_2d<f32>', floatCount: 0, kind: 'sampler', wgslAlign: 0, wgslSize: 0 },
  samplerCube: { metalType: 'texturecube<float>', skslType: 'shader', wgslType: 'texture_cube<f32>', floatCount: 0, kind: 'sampler', wgslAlign: 0, wgslSize: 0 },
  sampler3D: { metalType: 'texture3d<float>', skslType: 'shader', wgslType: 'texture_3d<f32>', floatCount: 0, kind: 'sampler', wgslAlign: 0, wgslSize: 0 },
};

const KNOWN_UNIFORM_SOURCES = {
  uBackground: 'runtime.background',
  uHasBg: 'runtime.hasBg',
  uResolution: 'runtime.resolution',
  uPointer: 'runtime.pointer',
  uPointerVel: 'runtime.pointerVel',
  uTime: 'runtime.time',
  uRefraction: 'optics.refraction',
  uDispersion: 'optics.dispersion',
  uBevel: 'geometry.bevelWidth',
  uBevelExp: 'optics.bevelExponent',
  uRadius: 'geometry.radius',
  uSquircleN: 'geometry.squircleN',
  uFresnelPower: 'optics.fresnelPower',
  uRimIntensity: 'optics.rimIntensity',
  uMetaball: 'geometry.metaball',
  uTint: 'optics.tint',
  uSpeed: 'optics.speed',
  uMetalness: 'optics.metalness',
  uIridescence: 'optics.iridescence',
  uRippleScale: 'optics.rippleScale',
  uDarkHorizon: 'optics.darkHorizon',
  uKeyAngle: 'optics.keyAngle',
  uKeySharpness: 'optics.keySharpness',
  uContrast: 'optics.contrast',
  uBloom: 'optics.bloom',
  uGrain: 'optics.grain',
  uGlitter: 'optics.glitter',
  uCurl: 'optics.curl',
};

function stripCommentsPreserveLines(src) {
  let out = '';
  let i = 0;
  const len = src.length;
  while (i < len) {
    if (src[i] === '/' && src[i + 1] === '/') {
      while (i < len && src[i] !== '\n') i++;
    } else if (src[i] === '/' && src[i + 1] === '*') {
      i += 2;
      while (i < len && !(src[i] === '*' && src[i + 1] === '/')) {
        if (src[i] === '\n') out += '\n';
        i++;
      }
      if (i < len) i += 2;
    } else {
      out += src[i++];
    }
  }
  return out;
}

/**
 * Extracts ordered uniform metadata directly from any GLSL fragment shader
 * (built-in archetype kernel or captured custom shader).
 */
export function extractUniformManifest(fragmentGlsl) {
  const clean = stripCommentsPreserveLines(String(fragmentGlsl || ''));
  const uniforms = [];
  let floatOffset = 0;
  let samplerIndex = 0;

  // Match simple uniform declarations (excluding uniform interface blocks `uniform Foo { ... };`).
  const declRe = /(?:^|[\n;])\s*(?:layout\s*\([^)]*\)\s*)?uniform\s+(?:(?:highp|mediump|lowp)\s+)?([A-Za-z_]\w*)\s+([^;{}]+);/g;
  let m;
  while ((m = declRe.exec(clean)) !== null) {
    const glslType = m[1];
    const namesPart = m[2];
    const meta = UNIFORM_TYPE_META[glslType] || (
      /sampler/i.test(glslType)
        ? UNIFORM_TYPE_META.sampler2D
        : { metalType: glslType, skslType: glslType, wgslType: 'f32', floatCount: 1, kind: 'scalar', wgslAlign: 4, wgslSize: 4 }
    );

    const declarators = namesPart.split(',').map((s) => s.trim()).filter(Boolean);
    for (const decl of declarators) {
      const dm = /^([A-Za-z_]\w*)(?:\s*\[\s*(\d+)\s*\])?/.exec(decl);
      if (!dm) continue;
      const name = dm[1];
      const arrayLength = dm[2] ? Math.max(1, parseInt(dm[2], 10)) : 1;
      const isSampler = meta.kind === 'sampler';
      const floatCount = isSampler ? 0 : meta.floatCount * arrayLength;
      const entry = {
        name,
        glslType,
        metalType: meta.metalType,
        skslType: meta.skslType,
        wgslType: meta.wgslType,
        floatCount,
        floatOffset,
        kind: meta.kind,
        source: KNOWN_UNIFORM_SOURCES[name] || (isSampler ? 'runtime.sampler' : 'custom'),
        samplerIndex: isSampler ? samplerIndex++ : null,
        ...(arrayLength > 1 ? { arrayLength } : {}),
      };
      uniforms.push(entry);
      floatOffset += floatCount;
    }
  }
  return uniforms;
}

export function buildArchetypeFragmentShader(archetype, ir = {}) {
  if (!isShaderArchetype(archetype)) {
    throw new Error(
      `Archetype "${archetype}" is a DOM/SVG/non-shader archetype and cannot be compiled as a built-in WebGL shader. ` +
      `Use one of the shader archetypes (${SHADER_ARCHETYPES.join(', ')}) or route DOM/SVG archetypes to the DOM/SVG emitter.`,
    );
  }

  const o = ir.optics || {};
  const pal = normalizePaletteVec3(o.palette);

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
  vec2 cuv = clamp(uv, vec2(0.001), vec2(0.999));
  if (uHasBg > 0.5) {
    return texture(uBackground, cuv).rgb;
  }
  return synthBg(cuv);
}

float mapGlass(vec2 px) {
  vec2 halfSize = uResolution * 0.44;
  float card = sdSquircleBox(px, halfSize, uRadius, max(2.0, uSquircleN));
  if (uMetaball > 0.5) {
    vec2 dropPos = (uPointer - vec2(0.5)) * uResolution;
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
  ) + vec2(1e-5));
}

void main() {
  vec2 px = (vUv - vec2(0.5)) * uResolution;
  float d = mapGlass(px);
  vec3 bg = sampleBg(vUv);
  if (d > 1.5) {
    fragColor = vec4(bg, 1.0);
    return;
  }

  float mask = 1.0 - smoothstep(-1.0, 1.5, d);
  float edge = clamp(-d / max(uBevel, 2.0), 0.0, 1.0);
  vec2 gr = gradGlass(px);
  float rimSlope = pow(max(1.0 - edge, 1e-6), max(0.5, uBevelExp));
  vec3 N = normalize(vec3(gr * rimSlope * 1.45, sqrt(max(0.06, 1.0 - rimSlope * rimSlope))));

  float timeActive = step(0.0001, abs(uTime));
  float tPhase = uTime * 1.6;
  vec2 livePtr = uPointer + vec2(0.025 * sin(uTime * 1.3), 0.015 * cos(uTime * 1.1)) * timeActive;
  vec2 ptrShift = (livePtr - vec2(0.5)) * 0.012;
  vec2 refractDir = -N.xy * uRefraction * (0.35 + 0.65 * rimSlope) + ptrShift * rimSlope;
  vec3 glassRgb = vec3(
    sampleBg(vUv + refractDir * (1.0 - uDispersion)).r,
    sampleBg(vUv + refractDir).g,
    sampleBg(vUv + refractDir * (1.0 + uDispersion)).b
  );

  vec3 V = vec3(0.0, 0.0, 1.0);
  float fresnel = pow(max(1.0 - max(dot(N, V), 0.0), 1e-6), max(1.0, uFresnelPower));
  vec3 L1 = normalize(vec3(
    -0.45 + (livePtr.x - 0.5) * 0.35 + 0.14 * sin(tPhase) * timeActive,
    0.65 + 0.08 * cos(tPhase * 0.85) * timeActive,
    0.6
  ));
  vec3 L2 = normalize(vec3(
    0.5 - 0.1 * cos(tPhase * 0.7) * timeActive,
    -0.55 + 0.08 * sin(tPhase * 0.9) * timeActive,
    0.65
  ));
  float spec = pow(max(dot(reflect(-L1, N), V), 1e-6), 28.0) * 0.78
             + pow(max(dot(reflect(-L2, N), V), 1e-6), 18.0) * 0.36;
  float rimLine = (1.0 - smoothstep(0.0, 3.0, abs(d + 1.2))) * (0.35 + 0.65 * max(0.0, N.y + 0.3));
  float bevelMask = rimSlope;
  float shimmer = 0.06 * sin(tPhase + vUv.x * 6.0 - vUv.y * 4.0) * bevelMask * timeActive;

  vec3 col = mix(glassRgb, uTint, 0.06 + 0.14 * fresnel);
  col += vec3((spec + rimLine * 0.55) * uRimIntensity * 1.6 + shimmer);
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

float heightField(vec2 pos, vec2 halfSize, float radius, float squircleN, float bevelNorm) {
  float d = sdSquircleBox(pos, halfSize, radius, squircleN);
  float t = uTime * uSpeed * 0.55;
  float dome = sqrt(clamp(-d / max(bevelNorm, 0.02), 0.0, 1.0));
  vec2 q = pos * uRippleScale;
  vec2 warp = vec2(fbm(q + vec2(t, -t * 0.6)), fbm(q + vec2(-t * 0.7, t * 0.8) + vec2(3.4)));
  float fluid = fbm(q + 1.35 * warp + vec2(t * 0.35, 0.0));
  vec2 ptr = (uPointer - vec2(0.5)) * vec2(uResolution.x / max(1.0, uResolution.y), 1.0);
  float distPtr = length(pos - ptr);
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
  float keyDist = (dot(R.xy, dir1) - 0.45) * uKeySharpness;
  float rimDist = (dot(R.xy, dir2) + 0.52) * (uKeySharpness * 1.15);
  float keyStripe = exp(-(keyDist * keyDist));
  float rimStripe = exp(-(rimDist * rimDist));
  float floorBounce = smoothstep(-0.75, -0.15, y) * 0.28;

  vec3 col = vec3(0.035, 0.04, 0.05);
  col += vec3(0.72, 0.76, 0.82) * band1;
  col += vec3(1.18, 1.18, 1.24) * keyStripe;
  col += vec3(0.84, 0.92, 1.0) * rimStripe * 0.72;
  col += vec3(0.22, 0.26, 0.34) * floorBounce;
  col *= (1.0 - uDarkHorizon * darkHorizon);
  col = pow(max(col, vec3(1e-6)), vec3(1.0 / max(0.35, uContrast)));
  return col;
}

void main() {
  vec2 aspect = vec2(uResolution.x / max(1.0, uResolution.y), 1.0);
  vec2 p = (vUv - vec2(0.5)) * aspect;
  float minDim = max(1.0, min(uResolution.x, uResolution.y));
  float radNorm = clamp(uRadius / minDim, 0.0, 0.48);
  float bevelNorm = clamp(uBevel / minDim, 0.02, 0.45);
  vec2 halfSize = aspect * 0.46;
  float squircleN = max(2.0, uSquircleN);
  float d = sdSquircleBox(p, halfSize, radNorm, squircleN);

  if (d > 0.008) {
    fragColor = vec4(0.0);
    return;
  }

  float alpha = 1.0 - smoothstep(-0.004, 0.008, d);
  float eps = 0.003;
  float hx = heightField(p + vec2(eps, 0.0), halfSize, radNorm, squircleN, bevelNorm)
           - heightField(p - vec2(eps, 0.0), halfSize, radNorm, squircleN, bevelNorm);
  float hy = heightField(p + vec2(0.0, eps), halfSize, radNorm, squircleN, bevelNorm)
           - heightField(p - vec2(0.0, eps), halfSize, radNorm, squircleN, bevelNorm);
  vec3 N = normalize(vec3(-hx / (2.0 * eps) * 0.65, -hy / (2.0 * eps) * 0.65, 1.0));

  vec3 V = vec3(0.0, 0.0, 1.0);
  vec3 R = reflect(-V, N);
  vec3 env = studioEnv(R);

  float ndv = clamp(dot(N, V), 0.0, 1.0);
  float phase = 6.28318 * (1.8 * (1.0 - ndv) + 0.35 * (R.x + R.y));
  vec3 irid = vec3(0.5) + 0.5 * cos(vec3(phase) + vec3(0.0, 2.094, 4.188));
  vec3 metal = mix(env, env * (vec3(0.55) + 0.95 * irid), uIridescence) * uTint;

  float fresnel = pow(max(1.0 - ndv, 1e-6), 3.5);
  metal += vec3(0.35) * fresnel * uMetalness;
  metal = metal / (vec3(1.0) + 0.35 * metal);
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
  float n1 = fbm(p + vec2(0.0, e) + vec2(t));
  float n2 = fbm(p - vec2(0.0, e) + vec2(t));
  float n3 = fbm(p + vec2(e, 0.0) - vec2(t * 0.7));
  float n4 = fbm(p - vec2(e, 0.0) - vec2(t * 0.7));
  return vec2(n1 - n2, -(n3 - n4)) / (2.0 * e);
}

void main() {
  vec2 aspect = vec2(uResolution.x / max(1.0, uResolution.y), 1.0);
  vec2 p = (vUv - vec2(0.5)) * aspect;
  float minDim = max(1.0, min(uResolution.x, uResolution.y));
  float d = sdSquircleBox(p, aspect * 0.49, clamp(uRadius / minDim, 0.0, 0.48), max(2.0, uSquircleN));
  float alpha = 1.0 - smoothstep(-0.004, 0.008, d);
  if (alpha <= 0.001) {
    fragColor = vec4(0.0);
    return;
  }

  float t = uTime * uSpeed * 0.35;
  vec2 q = p * max(1.0, uRippleScale * 0.5);
  vec2 vel = curlField(q, t) * uCurl * 0.35;
  vec2 ptr = (uPointer - vec2(0.5)) * aspect;
  float dp = length(p - ptr);
  vec2 splat = (uPointerVel * 0.6 + normalize(p - ptr + vec2(1e-4)) * 0.12) * exp(-dp * 5.0);
  vec2 adv = q + vel + splat;

  float dye1 = fbm(adv * 1.4 + vec2(t, -t * 0.5));
  float dye2 = fbm(adv * 2.1 - vec2(t * 0.6, t * 0.8) + vec2(4.3));
  vec3 col = mix(${pal[0]}, ${pal[1]}, smoothstep(0.22, 0.78, dye1));
  col = mix(col, ${pal[2]}, smoothstep(0.3, 0.82, dye2));
  col += ${pal[3]} * pow(max(1e-6, dye1 * dye2), 2.2) * (0.9 + uBloom * 1.6);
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
  vec2 p = (vUv - vec2(0.5)) * aspect;
  float minDim = max(1.0, min(uResolution.x, uResolution.y));
  float d = sdSquircleBox(p, aspect * 0.49, clamp(uRadius / minDim, 0.0, 0.48), max(2.0, uSquircleN));
  float alpha = 1.0 - smoothstep(-0.004, 0.008, d);
  if (alpha <= 0.001) {
    fragColor = vec4(0.0);
    return;
  }

  float t = uTime * uSpeed * 0.6;
  vec2 n1 = vec2(sin(t * 0.9) * 0.35, cos(t * 0.7) * 0.25) * aspect;
  vec2 n2 = vec2(cos(t * 0.6 + 2.1) * 0.38, sin(t * 0.8 + 1.0) * 0.28) * aspect;
  vec2 n3 = (uPointer - vec2(0.5)) * aspect * 0.85;

  float w1 = exp(-dot(p - n1, p - n1) * 3.8);
  float w2 = exp(-dot(p - n2, p - n2) * 3.4);
  float w3 = exp(-dot(p - n3, p - n3) * 4.5);
  float ribbon = fbm(p * 2.4 + vec2(t * 0.3, -t * 0.2));

  vec3 col = ${pal[0]};
  col += ${pal[1]} * w1 * (0.8 + 0.5 * ribbon);
  col += ${pal[2]} * w2 * (0.85 + 0.4 * ribbon);
  col += ${pal[3]} * w3 * (0.75 + uBloom);
  col *= (1.0 + uBloom * 0.45);
  float gr = (hash21(gl_FragCoord.xy + vec2(fract(uTime))) - 0.5) * uGrain;
  col = clamp(col / (vec3(1.0) + 0.25 * col) + vec3(gr), vec3(0.0), vec3(1.0));
  fragColor = vec4(col, alpha);
}
`;
  }

  // holo-card-3d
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
  vec2 p = (vUv - vec2(0.5)) * aspect;
  float minDim = max(1.0, min(uResolution.x, uResolution.y));
  float d = sdSquircleBox(p, aspect * 0.46, clamp(uRadius / minDim, 0.0, 0.48), max(2.0, uSquircleN));
  float alpha = 1.0 - smoothstep(-0.004, 0.008, d);
  if (alpha <= 0.001) {
    fragColor = vec4(0.0);
    return;
  }

  vec2 tilt = (uPointer - vec2(0.5)) * 1.4;
  vec3 N = normalize(vec3(-tilt.x * 0.6, -tilt.y * 0.6, 1.0));
  vec3 V = normalize(vec3(p * 0.5, 1.0));
  float angle = dot(p, normalize(vec2(0.75, 0.65))) * 5.0 + (tilt.x + tilt.y) * 3.5 + uTime * uSpeed * 0.5;
  vec3 rainbow = vec3(0.5) + 0.5 * cos(vec3(angle) + vec3(0.0, 2.094, 4.188));

  vec2 cell = floor(vUv * 85.0);
  float spark = step(0.92, hash21(cell)) * pow(max(1e-6, sin(hash21(cell + vec2(7.1)) * 6.28 + (tilt.x * 8.0 + tilt.y * 6.0))), 8.0);
  float sheenDist = dot(p - tilt * 0.25, vec2(0.7, 0.7)) * 5.5;
  float sheen = exp(-(sheenDist * sheenDist));
  float rim = (1.0 - smoothstep(0.0, 0.025, abs(d + 0.006))) * uRimIntensity;

  vec3 base = mix(${pal[0]}, ${pal[1]}, vUv.y * 0.7 + 0.15);
  vec3 col = mix(base, base * 0.45 + rainbow * 0.95, clamp(0.25 + uIridescence * 0.65, 0.0, 1.0) * (0.45 + 0.55 * sheen));
  col += rainbow * spark * uGlitter * 1.4;
  col += vec3(0.9, 0.95, 1.0) * (sheen * 0.45 + rim);
  fragColor = vec4(col, alpha);
}
`;
}

/**
 * Returns the complete shader kernel manifest for a built-in shader archetype,
 * including vertex GLSL, fragment GLSL, and exact ordered uniform schema.
 */
export function getKernelManifest(archetype, ir = {}) {
  const fragment = buildArchetypeFragmentShader(archetype, ir);
  const uniforms = extractUniformManifest(fragment);
  return {
    archetype,
    vertex: FULLSCREEN_VERTEX_GLSL,
    fragment,
    uniforms,
  };
}

// ============================================================================
// Comment-Aware Parsing & Transpilation Primitives
// ============================================================================

function isIdentChar(ch) {
  return ch !== undefined && /[A-Za-z0-9_]/.test(ch);
}

/**
 * Applies `transformFn` only to non-comment code segments so comments are never corrupted.
 */
function transformCodeOutsideComments(src, transformFn) {
  let out = '';
  let codeStart = 0;
  let i = 0;
  const len = src.length;
  while (i < len) {
    if (src[i] === '/' && src[i + 1] === '/') {
      if (i > codeStart) out += transformFn(src.slice(codeStart, i));
      const cStart = i;
      while (i < len && src[i] !== '\n') i++;
      out += src.slice(cStart, i);
      codeStart = i;
    } else if (src[i] === '/' && src[i + 1] === '*') {
      if (i > codeStart) out += transformFn(src.slice(codeStart, i));
      const cStart = i;
      i += 2;
      while (i < len && !(src[i] === '*' && src[i + 1] === '/')) i++;
      if (i < len) i += 2;
      out += src.slice(cStart, i);
      codeStart = i;
    } else {
      i++;
    }
  }
  if (codeStart < len) out += transformFn(src.slice(codeStart));
  return out;
}

/**
 * Balanced-parenthesis function call replacer.
 * Handles nested parentheses and comments cleanly, processing arguments inside-out.
 */
function replaceFunctionCalls(src, fnName, replacer) {
  let out = '';
  let i = 0;
  const len = src.length;
  const fnLen = fnName.length;

  while (i < len) {
    // Preserve single-line comments
    if (src[i] === '/' && src[i + 1] === '/') {
      const start = i;
      while (i < len && src[i] !== '\n') i++;
      out += src.slice(start, i);
      continue;
    }
    // Preserve block comments
    if (src[i] === '/' && src[i + 1] === '*') {
      const start = i;
      i += 2;
      while (i < len && !(src[i] === '*' && src[i + 1] === '/')) i++;
      if (i < len) i += 2;
      out += src.slice(start, i);
      continue;
    }

    // Check for `<fnName>(` not preceded by an identifier char or `.`
    const prev = i > 0 ? src[i - 1] : '';
    if (
      src.startsWith(fnName, i) &&
      !isIdentChar(prev) &&
      prev !== '.' &&
      !isIdentChar(src[i + fnLen])
    ) {
      let j = i + fnLen;
      while (j < len && /\s/.test(src[j])) j++;
      if (src[j] === '(') {
        const openParen = j;
        let depth = 1;
        j++;
        const rawArgs = [];
        let argStart = j;

        while (j < len && depth > 0) {
          if (src[j] === '/' && src[j + 1] === '/') {
            while (j < len && src[j] !== '\n') j++;
            continue;
          }
          if (src[j] === '/' && src[j + 1] === '*') {
            j += 2;
            while (j < len && !(src[j] === '*' && src[j + 1] === '/')) j++;
            if (j < len) j += 2;
            continue;
          }
          if (src[j] === '(') {
            depth++;
          } else if (src[j] === ')') {
            depth--;
            if (depth === 0) {
              const tail = src.slice(argStart, j).trim();
              if (tail.length > 0 || rawArgs.length > 0) rawArgs.push(tail);
            }
          } else if (src[j] === ',' && depth === 1) {
            rawArgs.push(src.slice(argStart, j).trim());
            argStart = j + 1;
          }
          j++;
        }

        if (depth === 0) {
          const processedArgs = rawArgs.map((arg) => replaceFunctionCalls(arg, fnName, replacer));
          const rawMatch = src.slice(i, j);
          out += replacer(processedArgs, rawMatch, openParen - i);
          i = j;
          continue;
        }
      }
    }

    out += src[i++];
  }

  return out;
}

/**
 * Prefixes matching standalone identifiers in code (outside comments, not after `.`, not shadowed).
 */
function prefixIdentifiers(src, targetSet, prefix, shadowedSet = new Set()) {
  if (targetSet.size === 0) return src;
  return transformCodeOutsideComments(src, (code) => {
    let out = '';
    let i = 0;
    const len = code.length;
    while (i < len) {
      if (/[A-Za-z_]/.test(code[i])) {
        const start = i;
        while (i < len && isIdentChar(code[i])) i++;
        const ident = code.slice(start, i);
        const prev = start > 0 ? code[start - 1] : '';
        if (prev !== '.' && targetSet.has(ident) && !shadowedSet.has(ident)) {
          out += `${prefix}${ident}`;
        } else {
          out += ident;
        }
      } else {
        out += code[i++];
      }
    }
    return out;
  });
}

function collectShadowedLocals(body, paramNames) {
  const shadowed = new Set(paramNames);
  const clean = stripCommentsPreserveLines(body);
  const declRe = /\b(?:const\s+)?(?:float|int|uint|bool|vec[234]|ivec[234]|uvec[234]|mat[234]|float[234]|float[234]x[234]|int[234]|half[234]?)\s+([A-Za-z_]\w*)\b/g;
  let m;
  while ((m = declRe.exec(clean)) !== null) {
    shadowed.add(m[1]);
  }
  return shadowed;
}

function parseParamList(paramsRaw) {
  const trimmed = paramsRaw.trim();
  if (!trimmed || trimmed === 'void') return [];
  return trimmed.split(',').map((part) => {
    const tokens = part.trim().split(/\s+/).filter(Boolean);
    const name = tokens.pop() || '';
    const type = tokens.pop() || '';
    const qual = tokens.join(' ');
    return { qual, type, name };
  });
}

/**
 * Splits a GLSL body (after stripping headers/uniforms) into top-level functions and raw segments.
 */
function splitTopLevelItems(coreBody) {
  const items = [];
  let i = 0;
  const len = coreBody.length;
  let chunkStart = 0;

  const pushRaw = (endIdx) => {
    const text = coreBody.slice(chunkStart, endIdx);
    if (text.length > 0) items.push({ kind: 'raw', text });
  };

  while (i < len) {
    // Skip whitespace & comments while looking for a top-level function signature
    while (i < len) {
      if (/\s/.test(coreBody[i])) {
        i++;
      } else if (coreBody[i] === '/' && coreBody[i + 1] === '/') {
        while (i < len && coreBody[i] !== '\n') i++;
      } else if (coreBody[i] === '/' && coreBody[i + 1] === '*') {
        i += 2;
        while (i < len && !(coreBody[i] === '*' && coreBody[i + 1] === '/')) i++;
        if (i < len) i += 2;
      } else {
        break;
      }
    }
    if (i >= len) break;

    const rest = coreBody.slice(i);
    const fnMatch = /^([A-Za-z_]\w*)\s+([A-Za-z_]\w*)\s*\(([^)]*)\)\s*\{/.exec(rest);
    if (fnMatch && !['if', 'for', 'while', 'switch', 'return', 'struct'].includes(fnMatch[1])) {
      pushRaw(i);
      const returnType = fnMatch[1];
      const name = fnMatch[2];
      const paramsRaw = fnMatch[3];
      const bodyStart = i + fnMatch[0].length;
      let j = bodyStart;
      let depth = 1;
      while (j < len && depth > 0) {
        if (coreBody[j] === '/' && coreBody[j + 1] === '/') {
          while (j < len && coreBody[j] !== '\n') j++;
          continue;
        }
        if (coreBody[j] === '/' && coreBody[j + 1] === '*') {
          j += 2;
          while (j < len && !(coreBody[j] === '*' && coreBody[j + 1] === '/')) j++;
          if (j < len) j += 2;
          continue;
        }
        if (coreBody[j] === '{') depth++;
        else if (coreBody[j] === '}') depth--;
        j++;
      }
      const bodyEnd = j - 1;
      items.push({
        kind: 'function',
        returnType,
        name,
        paramsRaw,
        params: parseParamList(paramsRaw),
        body: coreBody.slice(bodyStart, bodyEnd),
      });
      i = j;
      chunkStart = j;
      continue;
    }

    // Not a function: advance past statement (`;` or `{...}` block or `#directive` line)
    if (coreBody[i] === '#') {
      while (i < len && coreBody[i] !== '\n') i++;
    } else {
      let depth = 0;
      while (i < len) {
        if (coreBody[i] === '/' && coreBody[i + 1] === '/') {
          while (i < len && coreBody[i] !== '\n') i++;
          continue;
        }
        if (coreBody[i] === '/' && coreBody[i + 1] === '*') {
          i += 2;
          while (i < len && !(coreBody[i] === '*' && coreBody[i + 1] === '/')) i++;
          if (i < len) i += 2;
          continue;
        }
        if (coreBody[i] === '{') depth++;
        else if (coreBody[i] === '}') {
          depth--;
          if (depth <= 0) {
            i++;
            if (coreBody[i] === ';') i++;
            break;
          }
        } else if (coreBody[i] === ';' && depth === 0) {
          i++;
          break;
        }
        i++;
      }
    }
  }

  pushRaw(len);
  return items;
}

function stripHeaderAndUniforms(glsl300) {
  const lines = String(glsl300 || '').split(/\r?\n/);
  const bodyLines = [];
  for (const line of lines) {
    const t = line.trim();
    if (t.startsWith('#version') || t.startsWith('precision ')) continue;
    if (/^(?:(?:flat|smooth|centroid)\s+)?(?:in|out)\s+(?:(?:highp|mediump|lowp)\s+)?\w+\s+\w+\s*;/.test(t)) continue;
    if (/^(?:layout\s*\([^)]*\)\s*)?uniform\s+(?:(?:highp|mediump|lowp)\s+)?[A-Za-z_]\w*\s+[^;{}]+;/.test(t)) continue;
    bodyLines.push(line);
  }
  return bodyLines.join('\n').trim();
}

function mapGlslTypesToSkslOrMetal(code) {
  return transformCodeOutsideComments(code, (seg) =>
    seg
      .replace(/\bvec([234])\b/g, 'float$1')
      .replace(/\bivec([234])\b/g, 'int$1')
      .replace(/\buvec([234])\b/g, 'uint$1')
      .replace(/\bmat2\b/g, 'float2x2')
      .replace(/\bmat3\b/g, 'float3x3')
      .replace(/\bmat4\b/g, 'float4x4'),
  );
}

function mapSingleType(glslType, target) {
  if (glslType === 'void') return 'void';
  const meta = UNIFORM_TYPE_META[glslType];
  if (meta) {
    if (target === 'metal') return meta.metalType;
    if (target === 'sksl') return meta.skslType;
    if (target === 'wgsl') return meta.wgslType;
  }
  return glslType;
}

function inferMetalExprVectorType(expr, varTypes) {
  const e = expr.trim();
  const ctor = /^(float[234])\s*\(/.exec(e);
  if (ctor) return ctor[1];
  // Check swizzle at end (e.g. `foo.xy` -> float2, `foo.x` -> scalar null)
  const swiz = /\.([xyzwrgba]{1,4})$/.exec(e);
  if (swiz) {
    if (swiz[1].length === 1) return null;
    return `float${swiz[1].length}`;
  }
  const bareIdent = /^(?:u\.)?([A-Za-z_]\w*)$/.exec(e);
  if (bareIdent) {
    const t = varTypes.get(bareIdent[1]);
    return t && /^float[234]$/.test(t) ? t : null;
  }
  // Binary expressions containing a known vector variable (and no dot/length scalar reduction)
  if (!/\b(?:dot|length|distance)\s*\(/.test(e)) {
    for (const [name, type] of varTypes.entries()) {
      if (/^float[234]$/.test(type) && new RegExp(`(?<!\\.)\\b${name}\\b(?!\\.[xyzwrgba]\\b)`).test(e)) {
        return type;
      }
    }
  }
  return null;
}

function isBareScalarExpr(expr, varTypes) {
  const e = expr.trim();
  if (/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?f?$/.test(e)) return true;
  const bareIdent = /^(?:u\.)?([A-Za-z_]\w*)$/.exec(e);
  if (bareIdent && varTypes.get(bareIdent[1]) === 'float') return true;
  return false;
}

function fixMetalVectorScalarMinMaxClamp(code, varTypes) {
  let out = code;
  for (const fn of ['max', 'min']) {
    out = replaceFunctionCalls(out, fn, (args) => {
      if (args.length !== 2) return `${fn}(${args.join(', ')})`;
      const t0 = inferMetalExprVectorType(args[0], varTypes);
      const t1 = inferMetalExprVectorType(args[1], varTypes);
      let [a0, a1] = args;
      if (t0 && !t1 && isBareScalarExpr(a1, varTypes)) a1 = `${t0}(${a1})`;
      else if (t1 && !t0 && isBareScalarExpr(a0, varTypes)) a0 = `${t1}(${a0})`;
      return `${fn}(${a0}, ${a1})`;
    });
  }
  out = replaceFunctionCalls(out, 'clamp', (args) => {
    if (args.length !== 3) return `clamp(${args.join(', ')})`;
    const t0 = inferMetalExprVectorType(args[0], varTypes);
    if (!t0) return `clamp(${args.join(', ')})`;
    const a1 = !inferMetalExprVectorType(args[1], varTypes) && isBareScalarExpr(args[1], varTypes)
      ? `${t0}(${args[1]})`
      : args[1];
    const a2 = !inferMetalExprVectorType(args[2], varTypes) && isBareScalarExpr(args[2], varTypes)
      ? `${t0}(${args[2]})`
      : args[2];
    return `clamp(${args[0]}, ${a1}, ${a2})`;
  });
  return out;
}

function collectMetalVarTypes(fnBody, fnParams, nonSamplerUniforms) {
  const map = new Map();
  for (const u of nonSamplerUniforms) map.set(u.name, u.metalType);
  for (const p of fnParams) map.set(p.name, mapSingleType(p.type, 'metal'));
  map.set('vUv', 'float2');
  map.set('position', 'float2');
  const clean = stripCommentsPreserveLines(fnBody);
  const declRe = /\b(float[234]?|int[234]?|uint[234]?)\s+([A-Za-z_]\w*)\b/g;
  let m;
  while ((m = declRe.exec(clean)) !== null) {
    map.set(m[2], m[1]);
  }
  return map;
}

function alignUp(offset, alignment) {
  if (!alignment || alignment <= 1) return offset;
  return Math.ceil(offset / alignment) * alignment;
}

function transpileToSksl(coreBody, uniformManifest, notes) {
  const nonSamplers = uniformManifest.filter((u) => u.kind !== 'sampler');
  const samplers = uniformManifest.filter((u) => u.kind === 'sampler');
  const hasResolution = nonSamplers.some((u) => u.name === 'uResolution');

  const uniformLines = [];
  for (const s of samplers) {
    uniformLines.push(`// sampler2D ${s.name} (stubbed in SkSL; bind via child shader if sampling external content)`);
    notes.push(`SkSL: stubbed sampler2D ${s.name}`);
  }
  for (const u of nonSamplers) {
    uniformLines.push(`uniform ${u.skslType} ${u.name};`);
  }

  let body = replaceFunctionCalls(coreBody, 'texture', () => 'float4(0.15, 0.25, 0.4, 1.0)');
  body = mapGlslTypesToSkslOrMetal(body);
  body = transformCodeOutsideComments(body, (seg) =>
    seg
      .replace(/\bgl_FragCoord\.xy\b/g, 'fragCoord')
      .replace(/\bgl_FragCoord\b/g, 'float4(fragCoord, 0.0, 1.0)')
      .replace(
        /\bvoid\s+main\s*\(\s*(?:void)?\s*\)\s*\{/,
        hasResolution
          ? 'half4 main(float2 fragCoord) {\n  float2 vUv = float2(fragCoord.x / max(uResolution.x, 1.0), 1.0 - fragCoord.y / max(uResolution.y, 1.0));'
          : 'half4 main(float2 fragCoord) {\n  float2 vUv = float2(fragCoord.x, 1.0 - fragCoord.y);',
      )
      .replace(/\bfragColor\s*=\s*([^;]+);\s*return\s*;/g, 'return half4($1);')
      .replace(/\bfragColor\s*=\s*([^;]+);/g, 'return half4($1);'),
  );
  notes.push('SkSL: flipped Y coordinate (1.0 - fragCoord.y / uResolution.y) to match WebGL Y-up');

  return `// Auto-transpiled SkSL for @shopify/react-native-skia by unmake-ui v3.0\n${uniformLines.join('\n')}\n\n${body}\n`;
}

function transpileToFlutter(coreBody, uniformManifest, notes) {
  const nonSamplers = uniformManifest.filter((u) => u.kind !== 'sampler');
  const samplers = uniformManifest.filter((u) => u.kind === 'sampler');
  const hasResolution = nonSamplers.some((u) => u.name === 'uResolution');

  const uniformLines = [];
  for (const s of samplers) {
    uniformLines.push(`// sampler2D ${s.name} (sampler slot ${s.samplerIndex}, stubbed)`);
    notes.push(`Flutter: stripped sampler2D ${s.name} (slot ${s.samplerIndex}) and stubbed texture() calls`);
  }
  for (const u of nonSamplers) {
    uniformLines.push(`uniform ${u.glslType} ${u.name};`);
  }

  let body = replaceFunctionCalls(coreBody, 'texture', () => 'vec4(0.15, 0.25, 0.4, 1.0)');
  body = transformCodeOutsideComments(body, (seg) =>
    seg
      .replace(/\bgl_FragCoord\.xy\b/g, 'FlutterFragCoord().xy')
      .replace(/\bgl_FragCoord\b/g, 'vec4(FlutterFragCoord().xy, 0.0, 1.0)')
      .replace(
        /\bvoid\s+main\s*\(\s*(?:void)?\s*\)\s*\{/,
        hasResolution
          ? 'void main() {\n  vec2 vUv = vec2(FlutterFragCoord().x / max(uResolution.x, 1.0), 1.0 - FlutterFragCoord().y / max(uResolution.y, 1.0));'
          : 'void main() {\n  vec2 vUv = vec2(FlutterFragCoord().x, 1.0 - FlutterFragCoord().y);',
      ),
  );
  notes.push('Flutter: flipped Y coordinate via FlutterFragCoord() to match WebGL Y-up');

  return `#version 460 core\n#include <flutter/runtime_effect.glsl>\n\n${uniformLines.join('\n')}\nout vec4 fragColor;\n\n${body}\n`;
}

function transpileToMetal(coreBody, uniformManifest, { fnName = 'unmadeEffect' }, notes) {
  const nonSamplers = uniformManifest.filter((u) => u.kind !== 'sampler');
  const uniformNames = new Set(nonSamplers.map((u) => u.name));
  const hasResolution = uniformNames.has('uResolution');
  const items = splitTopLevelItems(coreBody);

  // Identify helper functions and compute direct + transitive dependencies on UuiParams & SwiftUI::Layer.
  const helperMap = new Map();
  for (const item of items) {
    if (item.kind !== 'function' || item.name === 'main') continue;
    const cleanBody = stripCommentsPreserveLines(item.body);
    const shadowed = collectShadowedLocals(item.body, item.params.map((p) => p.name));
    let usesUniforms = false;
    for (const uName of uniformNames) {
      if (!shadowed.has(uName) && new RegExp(`(?<!\\.)\\b${uName}\\b`).test(cleanBody)) {
        usesUniforms = true;
        break;
      }
    }
    const usesLayer = /\btexture\s*\(/.test(cleanBody);
    if (usesLayer && hasResolution) usesUniforms = true;
    helperMap.set(item.name, { item, usesUniforms, usesLayer });
  }

  // Transitive closure over helper-to-helper call graph.
  let changed = true;
  while (changed) {
    changed = false;
    for (const [, info] of helperMap) {
      const cleanBody = stripCommentsPreserveLines(info.item.body);
      for (const [calleeName, calleeInfo] of helperMap) {
        if (calleeName === info.item.name) continue;
        if (new RegExp(`(?<!\\.)\\b${calleeName}\\s*\\(`).test(cleanBody)) {
          if (calleeInfo.usesUniforms && !info.usesUniforms) {
            info.usesUniforms = true;
            changed = true;
          }
          if (calleeInfo.usesLayer && !info.usesLayer) {
            info.usesLayer = true;
            changed = true;
          }
        }
      }
    }
  }

  const anyUsesLayer = /\btexture\s*\(/.test(stripCommentsPreserveLines(coreBody));

  // Build struct UuiParams
  const structFields = nonSamplers.length > 0
    ? nonSamplers.map((u) => `  ${u.metalType} ${u.name};`).join('\n')
    : '  float _unused;';
  const structDecl = `struct UuiParams {\n${structFields}\n};`;

  const layerHelper = anyUsesLayer
    ? (hasResolution
        ? `\ninline float4 uuiSampleLayer(SwiftUI::Layer layer, float2 uv, float2 res) {\n  float2 samplePos = float2(uv.x * res.x, (1.0 - uv.y) * res.y);\n  return float4(layer.sample(samplePos));\n}\n`
        : `\ninline float4 uuiSampleLayer(SwiftUI::Layer layer, float2 uv) {\n  return float4(layer.sample(uv));\n}\n`)
    : '';

  if (anyUsesLayer) {
    notes.push('Metal: mapped texture(sampler, uv) to SwiftUI::Layer.sample with Y-flipped pixel coordinates');
  }
  notes.push('Metal: hoisted uniforms into struct UuiParams and passed thread const UuiParams& u to helpers');

  const convertBodyCommon = (rawBody, params, isMain) => {
    const shadowed = collectShadowedLocals(rawBody, params.map((p) => p.name));
    let body = replaceFunctionCalls(rawBody, 'texture', (args) => {
      const uvArg = args[1] || 'vUv';
      return hasResolution
        ? `uuiSampleLayer(layer, ${uvArg}, uResolution)`
        : `uuiSampleLayer(layer, ${uvArg})`;
    });

    // Update calls to helper functions to pass layer and/or u
    for (const [hName, hInfo] of helperMap) {
      if (!hInfo.usesLayer && !hInfo.usesUniforms) continue;
      body = replaceFunctionCalls(body, hName, (args) => {
        const nextArgs = [...args];
        if (hInfo.usesLayer) nextArgs.push('layer');
        if (hInfo.usesUniforms) nextArgs.push('u');
        return `${hName}(${nextArgs.join(', ')})`;
      });
    }

    body = mapGlslTypesToSkslOrMetal(body);
    body = transformCodeOutsideComments(body, (seg) =>
      seg
        .replace(/\bmod\s*\(/g, 'fmod(')
        .replace(/\bgl_FragCoord\.xy\b/g, 'position')
        .replace(/\bgl_FragCoord\b/g, 'float4(position, 0.0, 1.0)'),
    );
    body = prefixIdentifiers(body, uniformNames, 'u.', shadowed);

    const varTypes = collectMetalVarTypes(body, params, nonSamplers);
    body = fixMetalVectorScalarMinMaxClamp(body, varTypes);

    if (isMain) {
      body = transformCodeOutsideComments(body, (seg) =>
        seg
          .replace(/\bfragColor\s*=\s*([^;]+);\s*return\s*;/g, 'return half4($1);')
          .replace(/\bfragColor\s*=\s*([^;]+);/g, 'return half4($1);'),
      );
    }
    return body;
  };

  const renderedParts = [];
  for (const item of items) {
    if (item.kind === 'raw') {
      renderedParts.push(mapGlslTypesToSkslOrMetal(item.text));
      continue;
    }
    if (item.name === 'main') {
      const paramLines = [
        '  float2 position',
        '  SwiftUI::Layer layer',
        ...nonSamplers.map((u) => `  ${u.metalType} ${u.name}`),
      ].join(',\n');
      const initList = nonSamplers.length > 0
        ? nonSamplers.map((u) => u.name).join(', ')
        : '0.0';
      const vUvLine = hasResolution
        ? '  float2 vUv = float2(position.x / max(u.uResolution.x, 1.0), 1.0 - position.y / max(u.uResolution.y, 1.0));'
        : '  float2 vUv = float2(position.x, 1.0 - position.y);';
      const mainBody = convertBodyCommon(item.body, [], true);
      renderedParts.push(
        `[[ stitchable ]] half4 ${fnName}(\n${paramLines}\n) {\n  UuiParams u = { ${initList} };\n${vUvLine}${mainBody}}`,
      );
    } else {
      const info = helperMap.get(item.name);
      const retType = mapSingleType(item.returnType, 'metal');
      const mappedParams = item.params.map((p) => {
        const t = mapSingleType(p.type, 'metal');
        return `${p.qual ? `${p.qual} ` : ''}${t} ${p.name}`;
      });
      if (info.usesLayer) mappedParams.push('SwiftUI::Layer layer');
      if (info.usesUniforms) mappedParams.push('thread const UuiParams& u');
      const helperBody = convertBodyCommon(item.body, item.params, false);
      renderedParts.push(`${retType} ${item.name}(${mappedParams.join(', ')}) {${helperBody}}`);
    }
  }

  return `// Auto-transpiled SwiftUI Metal shader by unmake-ui v3.0\n#include <metal_stdlib>\n#include <SwiftUI/SwiftUI_Metal.h>\nusing namespace metal;\n\n${structDecl}${layerHelper}\n\n${renderedParts.join('').trim()}\n`;
}

function transpileToWgsl(coreBody, uniformManifest, notes) {
  const nonSamplers = uniformManifest.filter((u) => u.kind !== 'sampler');
  const samplers = uniformManifest.filter((u) => u.kind === 'sampler');
  const uniformNames = new Set(nonSamplers.map((u) => u.name));

  for (const s of samplers) {
    notes.push(`WGSL: stubbed sampler2D ${s.name}`);
  }

  // Build 16-byte-aligned struct Uniforms
  const fieldLines = [];
  let byteOffset = 0;
  for (const u of nonSamplers) {
    const meta = UNIFORM_TYPE_META[u.glslType] || { wgslType: 'f32', wgslAlign: 4, wgslSize: 4 };
    byteOffset = alignUp(byteOffset, meta.wgslAlign);
    fieldLines.push(`  ${u.name}: ${u.wgslType}, // offset ${byteOffset}`);
    byteOffset += meta.wgslSize;
  }
  if (fieldLines.length === 0) {
    fieldLines.push('  _pad0: vec4<f32>, // offset 0');
    byteOffset = 16;
  } else {
    let padIdx = 0;
    while (byteOffset % 16 !== 0) {
      fieldLines.push(`  _pad${padIdx++}: f32, // offset ${byteOffset}`);
      byteOffset += 4;
    }
  }
  notes.push(`WGSL: aligned struct Uniforms to ${byteOffset} bytes (16-byte uniform buffer boundary)`);

  const usesFragCoord = /\bgl_FragCoord\b/.test(stripCommentsPreserveLines(coreBody));
  const items = splitTopLevelItems(coreBody);

  const convertWgslBody = (rawBody, params, isMain) => {
    const paramNames = params.map((p) => p.name);
    const shadowed = collectShadowedLocals(rawBody, paramNames);

    // Handle mutated parameters (WGSL parameters are immutable)
    const cleanForAssign = stripCommentsPreserveLines(rawBody);
    const mutatedParams = [];
    for (const p of params) {
      if (new RegExp(`(?<!\\.)\\b${p.name}\\s*(?:[+\\-*/]?=)(?!=)`).test(cleanForAssign)) {
        mutatedParams.push(p);
      }
    }

    let body = replaceFunctionCalls(rawBody, 'texture', () => 'vec4<f32>(0.15, 0.25, 0.4, 1.0)');
    body = replaceFunctionCalls(body, 'mod', (args) => {
      if (args.length === 2) return `((${args[0]}) - (${args[1]}) * floor((${args[0]}) / (${args[1]})))`;
      return `mod(${args.join(', ')})`;
    });

    body = prefixIdentifiers(body, uniformNames, 'u.', shadowed);

    body = transformCodeOutsideComments(body, (seg) =>
      seg
        .replace(/\bgl_FragCoord\.xy\b/g, 'fragCoord.xy')
        .replace(/\bgl_FragCoord\b/g, 'fragCoord')
        .replace(/\bfor\s*\(\s*int\s+([A-Za-z_]\w*)\s*=/g, 'for (var $1: i32 =')
        .replace(/\bconst\s+float\s+([A-Za-z_]\w*)\s*=/g, 'let $1: f32 =')
        .replace(/\bconst\s+int\s+([A-Za-z_]\w*)\s*=/g, 'let $1: i32 =')
        .replace(/\bconst\s+vec([234])\s+([A-Za-z_]\w*)\s*=/g, 'let $2: vec$1<f32> =')
        .replace(/\bfloat\s+([A-Za-z_]\w*)\s*=/g, 'var $1: f32 =')
        .replace(/\bint\s+([A-Za-z_]\w*)\s*=/g, 'var $1: i32 =')
        .replace(/\buint\s+([A-Za-z_]\w*)\s*=/g, 'var $1: u32 =')
        .replace(/\bvec([234])\s+([A-Za-z_]\w*)\s*=/g, 'var $2: vec$1<f32> =')
        .replace(/\bmat2\s+([A-Za-z_]\w*)\s*=/g, 'var $1: mat2x2<f32> =')
        .replace(/\bmat3\s+([A-Za-z_]\w*)\s*=/g, 'var $1: mat3x3<f32> =')
        .replace(/\bmat4\s+([A-Za-z_]\w*)\s*=/g, 'var $1: mat4x4<f32> =')
        .replace(/\bvec([234])\b(?!\s*<)/g, 'vec$1<f32>')
        .replace(/\bivec([234])\b(?!\s*<)/g, 'vec$1<i32>')
        .replace(/\buvec([234])\b(?!\s*<)/g, 'vec$1<u32>')
        .replace(/\bmat2\b(?!x2)/g, 'mat2x2<f32>')
        .replace(/\bmat3\b(?!x3)/g, 'mat3x3<f32>')
        .replace(/\bmat4\b(?!x4)/g, 'mat4x4<f32>')
        .replace(/\bif\s*\(([^)]+)\)\s*return\s+([^;]+);/g, 'if ($1) { return $2; }'),
    );

    if (isMain) {
      body = transformCodeOutsideComments(body, (seg) =>
        seg
          .replace(/\bfragColor\s*=\s*([^;]+);\s*return\s*;/g, 'return $1;')
          .replace(/\bfragColor\s*=\s*([^;]+);/g, 'return $1;'),
      );
    }

    if (mutatedParams.length > 0) {
      const preamble = mutatedParams
        .map((p) => `\n  var ${p.name}: ${mapSingleType(p.type, 'wgsl')} = ${p.name}_in;`)
        .join('');
      body = preamble + body;
    }

    return { body, mutatedNames: new Set(mutatedParams.map((p) => p.name)) };
  };

  const renderedParts = [];
  for (const item of items) {
    if (item.kind === 'raw') {
      renderedParts.push(item.text);
      continue;
    }
    if (item.name === 'main') {
      const { body } = convertWgslBody(item.body, [], true);
      const sig = usesFragCoord
        ? '@fragment\nfn fs_main(@location(0) vUv: vec2<f32>, @builtin(position) fragCoord: vec4<f32>) -> @location(0) vec4<f32>'
        : '@fragment\nfn fs_main(@location(0) vUv: vec2<f32>) -> @location(0) vec4<f32>';
      renderedParts.push(`${sig} {${body}}`);
    } else {
      const { body, mutatedNames } = convertWgslBody(item.body, item.params, false);
      const wgslParams = item.params
        .map((p) => `${mutatedNames.has(p.name) ? `${p.name}_in` : p.name}: ${mapSingleType(p.type, 'wgsl')}`)
        .join(', ');
      const retType = mapSingleType(item.returnType, 'wgsl');
      const retClause = retType === 'void' ? '' : ` -> ${retType}`;
      renderedParts.push(`fn ${item.name}(${wgslParams})${retClause} {${body}}`);
    }
  }

  return `// Auto-transpiled WGSL shader by unmake-ui v3.0\nstruct Uniforms {\n${fieldLines.join('\n')}\n};\n@group(0) @binding(0) var<uniform> u: Uniforms;\n\n${renderedParts.join('').trim()}\n`;
}

/**
 * Transpiles a GLSL ES 3.00 fragment shader to the requested target and returns
 * `{ code, target, uniforms, notes }`.
 */
export function transpileShaderWithManifest(glsl300, target, opts = {}) {
  const src = String(glsl300 || '');
  const uniforms = extractUniformManifest(src);
  const notes = [];

  if (target === 'glsl300' || target === 'glsl') {
    return { code: src, target, uniforms, notes };
  }

  const coreBody = stripHeaderAndUniforms(src);

  if (target === 'sksl') {
    return { code: transpileToSksl(coreBody, uniforms, notes), target, uniforms, notes };
  }
  if (target === 'flutter') {
    return { code: transpileToFlutter(coreBody, uniforms, notes), target, uniforms, notes };
  }
  if (target === 'metal') {
    return { code: transpileToMetal(coreBody, uniforms, opts, notes), target, uniforms, notes };
  }
  if (target === 'wgsl') {
    return { code: transpileToWgsl(coreBody, uniforms, notes), target, uniforms, notes };
  }

  notes.push(`Unknown target "${target}"; returned source GLSL unchanged`);
  return { code: src, target, uniforms, notes };
}

/**
 * Deterministic single-source shader transpiler from GLSL ES 3.00 to:
 *   - 'glsl300' (passthrough)
 *   - 'sksl' (React Native Skia)
 *   - 'metal' (SwiftUI .metal MSL)
 *   - 'flutter' (GLSL 460 Impeller FragmentProgram)
 *   - 'wgsl' (WebGPU)
 * Returns the transpiled shader string directly (backwards-compatible).
 */
export function transpileShader(glsl300, target, opts = {}) {
  return transpileShaderWithManifest(glsl300, target, opts).code;
}
