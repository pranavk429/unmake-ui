# Liquid Metal, Chrome & Holographic Foil Reference

Never fake Liquid Metal with a flat CSS `linear-gradient(#eee, #777, #fff)`. Real liquid metal looks metallic because of **high-contrast dark-to-bright studio reflection bands** sampled via **analytical 3D surface normals** over a **curved SDF heightfield**, modulated by **domain-warped fluid ripples**, **thin-film iridescence** (when chromatic), and **viscous pointer-velocity ripples**.

## v3.0 Pipeline Notes

- **Target-scoped WebGL & `captured-shader` preservation**: When `capture-url.mjs` captures a site's own liquid-metal GLSL and constant uniforms, keep `passes[0].kind = "captured-glsl"` and skip stock-archetype `autotune.mjs` so measured shader constants are preserved verbatim. Use `--serve --tune` only for explicit unknown floats.
- **Fixed dome bevel normal computation**: In `heightField(pos, ...)`, always re-evaluate the shape SDF (`sdRoundBox` / `sdSquircleBox`) at each finite-difference offset `pos ± eps` rather than reusing the center `d`. Passing a constant `d` zeroes out the bevel gradient and flattens edge reflections.
- **Uniform Schema Manifest parity**: The built-in `liquid-metal` kernel in `lib/shader-kernels.mjs` exports a complete uniform manifest (`uResolution`, `uTime`, `uPointer`, `uPointerVel`, `uSpeed`, `uMetalness`, `uIridescence`, `uRippleScale`, `uDarkHorizon`, `uKeyAngle`, `uKeySharpness`, `uContrast`, `uRadius`, `uSquircleN`, `uBevel`, `uTint`) bound consistently across WebGL2 and experimental Metal/SkSL/Flutter transpilation.

## 1. Anatomy of Real Liquid Metal

1. **Shape / Icon / Text SDF Heightfield**:
   - Compute `d = sdShape(pos)` (rounded rect, squircle, pill, ring, star, icon SDF, or MSDF texture).
   - Map interior distance into a smooth curved dome height `H_base = sqrt(clamp(-d / bevelWidth, 0.0, 1.0))` (or `1.0 - pow(1.0 - clamp(-d / bevelWidth, 0.0, 1.0), 2.0)`).
2. **Domain-Warped Fluid Ripples**:
   - Warp coordinates with animated 2-octave FBM or trigonometric curl flow (`q = p + warpAmp * vec2(fbm(p + t), fbm(p - t + 4.1))`), then add ripple height `H_ripple = rippleAmp * fbm(q * freq)` + viscous pointer rings `H_pointer`.
3. **Analytical Surface Normals**:
   - Compute total height `H(pos) = H_base(pos) + H_ripple(pos) + H_pointer(pos)`, re-evaluating `sdShape(pos)` at each offset sample.
   - Estimate partial derivatives via central finite differences (`dHx = (H(p+ex) - H(p-ex)) / (2e)`, `dHy = ...`) and build `N = normalize(vec3(-dHx * bumpScale, -dHy * bumpScale, 1.0))`.
4. **High-Contrast Studio Environment Reflection Bands**:
   - Compute reflection vector `R = reflect(-V, N)` (`V = vec3(0, 0, 1)`).
   - Map `R` to a procedural studio softbox environment containing:
     - Deep charcoal/black horizon band (essential! Chrome reads as metal because of dark shadows next to razor-sharp white highlights).
     - Broad soft overhead key band (`smoothstep(0.15, 0.55, R.y)`).
     - Sharp angled rim strip (`exp(-pow((dot(R.xy, dir) - offset) * sharpness, 2.0))`).
     - Cool-to-warm studio bounce gradient below horizon.
5. **Thin-Film Iridescence (Holographic Foil / Pearlescent Chrome)**:
   - Phase difference `phi = 6.28318 * (filmThickness * (1.0 - abs(dot(N, V))) + ripplePhase)`.
   - Spectral interference `irid = 0.5 + 0.5 * cos(phi + vec3(0.0, 2.094, 4.188))`.
   - Blend via `mix(chromeColor, chromeColor * (0.55 + 0.95 * irid), iridescenceStrength)`.
6. **Viscous Pointer-Velocity Ripples**:
   - Track pointer position `(mx, my)` and smoothed velocity `(vx, vy)` on JS/CPU (exponential damping `v *= exp(-dt * viscosity)`), passing a decaying velocity vector into `uPointerVel` so fast sweeps leave trailing mercury waves.

## 2. WebGL2 Fragment Shader Blueprint (GLSL ES 3.00)

```glsl
#version 300 es
precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform vec2 uResolution;
uniform float uTime;
uniform vec2 uPointer;       // normalized [0..1]
uniform vec2 uPointerVel;    // damped pointer velocity
uniform float uSpeed;        // default 1.0
uniform float uMetalness;    // default 1.0
uniform float uIridescence;  // 0.0 = pure chrome, 0.6 = holographic liquid metal
uniform float uRippleScale;  // spatial frequency (default 4.5)
uniform vec3 uTint;          // metallic tint (default vec3(0.95, 0.97, 1.0))

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float noise(vec2 p) {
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
    v += a * noise(p);
    p = rot * p * 2.02 + vec2(1.7, 9.2);
    a *= 0.5;
  }
  return v;
}

float sdRoundBox(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + r;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}

// Re-evaluate sdRoundBox at `pos` so central differences capture the true dome bevel normal.
float heightField(vec2 pos, vec2 halfSize, float radius, float bevelNorm) {
  float d = sdRoundBox(pos, halfSize, radius);
  float t = uTime * uSpeed * 0.55;
  float dome = sqrt(clamp(-d / max(bevelNorm, 0.02), 0.0, 1.0));

  // Domain-warped fluid ripples
  vec2 q = pos * uRippleScale;
  vec2 warp = vec2(fbm(q + vec2(t, -t * 0.6)), fbm(q + vec2(-t * 0.7, t * 0.8) + 3.4));
  float fluid = fbm(q + 1.35 * warp + vec2(t * 0.35, 0.0));

  // Viscous pointer impulse ripple
  vec2 ptr = (uPointer - 0.5) * vec2(uResolution.x / uResolution.y, 1.0);
  float distPtr = length(pos - ptr);
  float velMag = clamp(length(uPointerVel) * 2.5, 0.0, 1.5);
  float ptrWave = sin(distPtr * 28.0 - uTime * 7.0) * exp(-distPtr * 6.5) * (0.04 + 0.08 * velMag);

  return dome * 0.55 + fluid * 0.24 + ptrWave;
}

vec3 studioEnv(vec3 R) {
  // High-contrast studio reflection bands: dark horizon + razor key + cool floor bounce
  float y = R.y;
  float band1 = smoothstep(0.08, 0.16, y) * (1.0 - smoothstep(0.42, 0.58, y));
  float darkHorizon = 1.0 - smoothstep(-0.18, 0.06, abs(y + 0.05));
  float keyStripe = exp(-pow((R.x * 0.65 + R.y * 0.75 - 0.48) * 7.5, 2.0));
  float rimStripe = exp(-pow((R.x * -0.8 + R.y * 0.6 + 0.55) * 9.0, 2.0));
  float floorBounce = smoothstep(-0.75, -0.15, y) * 0.28;

  vec3 col = vec3(0.04, 0.045, 0.055);
  col += vec3(0.72, 0.76, 0.82) * band1;
  col += vec3(1.15, 1.15, 1.2) * keyStripe;
  col += vec3(0.85, 0.92, 1.0) * rimStripe * 0.7;
  col += vec3(0.22, 0.26, 0.34) * floorBounce;
  col *= (1.0 - 0.82 * darkHorizon);
  return col;
}

void main() {
  vec2 aspect = vec2(uResolution.x / uResolution.y, 1.0);
  vec2 p = (vUv - 0.5) * aspect;
  vec2 halfSize = aspect * 0.44;
  float radius = 0.14;
  float bevelNorm = 0.22;
  float d = sdRoundBox(p, halfSize, radius);

  if (d > 0.008) {
    fragColor = vec4(0.0);
    return;
  }

  float alpha = smoothstep(0.008, -0.004, d);
  float eps = 0.003;
  float hx = heightField(p + vec2(eps, 0.0), halfSize, radius, bevelNorm)
           - heightField(p - vec2(eps, 0.0), halfSize, radius, bevelNorm);
  float hy = heightField(p + vec2(0.0, eps), halfSize, radius, bevelNorm)
           - heightField(p - vec2(0.0, eps), halfSize, radius, bevelNorm);
  vec3 N = normalize(vec3(-hx / (2.0 * eps) * 0.65, -hy / (2.0 * eps) * 0.65, 1.0));

  vec3 V = vec3(0.0, 0.0, 1.0);
  vec3 R = reflect(-V, N);
  vec3 env = studioEnv(R);

  // Thin-film iridescence
  float ndv = clamp(dot(N, V), 0.0, 1.0);
  float phase = 6.28318 * (1.8 * (1.0 - ndv) + 0.35 * (R.x + R.y));
  vec3 irid = 0.5 + 0.5 * cos(phase + vec3(0.0, 2.094, 4.188));
  vec3 metal = mix(env, env * (0.55 + 0.95 * irid), uIridescence) * uTint;

  // Metallic Fresnel edge lift + subtle ACES-like tone compression
  float fresnel = pow(1.0 - ndv, 3.5);
  metal += vec3(0.35) * fresnel * uMetalness;
  metal = metal / (1.0 + 0.35 * metal);

  fragColor = vec4(metal, alpha);
}
```

## 3. Native Equivalents (Experimental Source-Generated)

- **SwiftUI `.metal` (`layerEffect`)**: Transpiled deterministically from the Uniform Schema Manifest—replaces `vec*` with `float*`, passes all non-sampler uniforms via `.float`/`.float2`/`.float3`, and pauses `TimelineView(.animation(paused: reduceMotion))` under reduced motion.
- **React Native Skia (`Skia.RuntimeEffect.Make`)**: Uses SkSL (`uniform float2 uResolution; uniform float uTime; ... half4 main(float2 fragCoord)`), driven by a Reanimated shared-value clock paused via `useReducedMotion()`.
- **Flutter `FragmentProgram`**: Transpiled to GLSL 460 (`shaders/<name>.frag`) with every manifest uniform float bound via `shader.setFloat(idx, ...)` in `CustomPainter`.

## 4. Mapping Measured Metrics to Parameters

| Measured signal (`inspect.mjs material` / `shaders`) | Parameter mapping |
|---|---|
| `metal.dominant_fft_peaks[0].pitch_px` | `uRippleScale ≈ width / (pitch_px * 1.6)` |
| `metal.flow_speed_hz` | `uSpeed ≈ clamp(abs(flow_speed_hz) * 1.4, 0.25, 3.0)` |
| `metal.contrast_p95_p5` & `dark_band_fraction` | Tune `darkHorizon` strength (`0.6..0.9`) and `keyStripe` sharpness |
| `metal.iridescence_score` | `< 0.12` -> `uIridescence = 0.0` (chrome); `>= 0.18` -> `0.35..0.85` (holographic) |
| Captured GLSL uniforms (`inspect.mjs shaders`) | Preserve captured uniform constants via `captured-glsl` pass; skip stock `autotune.mjs` |
