# Liquid Glass Reference

Never fake Liquid Glass with plain `backdrop-filter: blur()`. Real Liquid Glass bends background light across a curved glass bevel using a surface normal derived from a signed distance field (SDF), separates RGB channels via chromatic dispersion, adds a viewing-angle Fresnel specular rim, and optionally merges adjacent droplets with smooth-minimum (`smin`) metaballs.

## v3.0 Pipeline Notes

- **Target-scoped extraction**: `capture-url.mjs` scopes SVG `<filter>` chains and WebGL contexts to the selected target element, so unrelated page filters or canvases no longer contaminate `.uui/component.ir.json`.
- **Clean strategy split**: IR v3 distinguishes `svg-glass` (`renderMode: 'svg-displacement'`, refracting live HTML DOM content) from `liquid-glass` (`renderMode: 'webgl2'`, SDF glass over a canvas/texture backdrop) and `captured-shader` (preserving a site's own captured GLSL and measured uniform constants verbatim—skip stock-archetype `autotune.mjs`).
- **Multi-instance SVG filter ID safety**: Never hardcode a global `#liquid-glass-filter` ID inside reusable components. In React, generate a unique filter ID with `React.useId()` (sanitized for CSS `url(#...)`); in HTML/Vue/Svelte, use a per-instance counter so mounting two glass components on one page never collides.

Choose the rendering path that matches the component:
1. **WebGL2 SDF Glass Shader (`liquid-glass`)** — full-control curved refraction over a canvas/texture background, metaball merging, exact RGB dispersion, and Fresnel specular.
2. **Real SVG `feDisplacementMap` Normal-Map DOM Refraction (`svg-glass`)** — refracts live HTML/DOM content behind the element using a procedurally generated 2D displacement normal map (`R = dx`, `G = dy`) and unique per-instance filter IDs.
3. **SwiftUI `.metal` `layerEffect` (Experimental)** — native Apple source-generated Liquid Glass sampling the live SwiftUI layer.

## 1. Core Optical Math (Shared Across WebGL2, SVG, and Metal)

- **Rounded-box / Squircle SDF** (half-size `b`, corner radius `r`):
  `sdRoundBox(p, b, r) = length(max(abs(p) - b + r, 0.0)) + min(max(q.x, q.y), 0.0) - r`
- **Smooth-minimum metaball blend** (for merging liquid pills/droplets):
  `smin(a, b, k) = min(a, b) - pow(max(k - abs(a - b), 0.0), 2.0) / (4.0 * k)`
- **Curved bevel profile**: Inside the glass (`d < 0`), define edge depth `edge = clamp(-d / bevelWidth, 0.0, 1.0)`. Map a convex dome height `h(edge) = sqrt(1.0 - (1.0 - edge)^2)` (quarter-circle bevel) or `pow(edge, 0.45)`.
- **Analytical bevel normal**: Compute 2D inward gradient `g = normalize(grad(sdRoundBox))`. Tilt the 3D surface normal steeply near the rim (`edge -> 0`) and flatten it in the interior (`edge -> 1`):
  `vec3 N = normalize(vec3(g * (1.0 - edge) * bevelSlope, sqrt(max(0.05, 1.0 - pow(1.0 - edge, 2.0)))))`.
- **Refraction + RGB Chromatic Dispersion**: Offset background sample UVs along `-N.xy * refractionStrength` with slightly different IOR multipliers per channel (`R: 1.0 - disp`, `G: 1.0`, `B: 1.0 + disp`).
- **Fresnel Specular Rim**: `fresnel = pow(1.0 - clamp(N.z, 0.0, 1.0), 3.0)` combined with a directional studio key highlight `pow(max(dot(reflect(-V, N), L), 0.0), 32.0)`.
- **Inner Depth / Edge Absorption**: Slightly darken or tint near the inner bevel (`mix(refracted, tintColor, tintOpacity + 0.12 * fresnel)`).

## 2. WebGL2 Fragment Shader Blueprint (GLSL ES 3.00)

```glsl
#version 300 es
precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uBackground;
uniform vec2 uResolution;
uniform vec2 uPointer;      // normalized [0..1]
uniform float uTime;
uniform float uRefraction;  // default ~0.045
uniform float uDispersion;  // default ~0.18
uniform float uBevel;       // bevel width in px (e.g. 26.0)
uniform float uRadius;      // corner radius in px (e.g. 32.0)
uniform vec3 uTint;         // e.g. vec3(0.92, 0.96, 1.0)

float sdRoundBox(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + r;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}

float smin(float a, float b, float k) {
  float h = max(k - abs(a - b), 0.0) / k;
  return min(a, b) - h * h * k * 0.25;
}

float mapGlass(vec2 px) {
  vec2 halfSize = uResolution * 0.36;
  float card = sdRoundBox(px, halfSize, uRadius);
  // Optional pointer-following liquid droplet merging via smin:
  vec2 dropPos = (uPointer - 0.5) * uResolution;
  float drop = length(px - dropPos) - 44.0;
  return smin(card, drop, 36.0);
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

  if (d > 1.5) {
    fragColor = texture(uBackground, vUv);
    return;
  }

  float mask = smoothstep(1.5, -1.0, d);
  float edge = clamp(-d / max(uBevel, 2.0), 0.0, 1.0);
  vec2 g = gradGlass(px);
  float rimSlope = pow(1.0 - edge, 1.6);
  vec3 N = normalize(vec3(g * rimSlope * 1.4, sqrt(max(0.08, 1.0 - rimSlope * rimSlope))));

  vec2 refractDir = -N.xy * uRefraction * (0.35 + 0.65 * rimSlope);
  vec2 uvR = clamp(vUv + refractDir * (1.0 - uDispersion), 0.001, 0.999);
  vec2 uvG = clamp(vUv + refractDir, 0.001, 0.999);
  vec2 uvB = clamp(vUv + refractDir * (1.0 + uDispersion), 0.001, 0.999);

  vec3 glassRgb = vec3(
    texture(uBackground, uvR).r,
    texture(uBackground, uvG).g,
    texture(uBackground, uvB).b
  );

  // Subtle internal frosting / tint + Schlick Fresnel specular rim
  vec3 V = vec3(0.0, 0.0, 1.0);
  float fresnel = pow(1.0 - max(dot(N, V), 0.0), 3.0);
  vec3 L1 = normalize(vec3(-0.45, 0.65, 0.6));
  vec3 L2 = normalize(vec3(0.5, -0.55, 0.65));
  float spec = pow(max(dot(reflect(-L1, N), V), 0.0), 28.0) * 0.75
             + pow(max(dot(reflect(-L2, N), V), 0.0), 18.0) * 0.35;
  float rimLine = smoothstep(3.0, 0.0, abs(d + 1.2)) * (0.35 + 0.65 * max(0.0, N.y + 0.3));

  vec3 col = mix(glassRgb, uTint, 0.07 + 0.14 * fresnel);
  col += vec3(spec + rimLine * 0.42);

  vec3 bg = texture(uBackground, vUv).rgb;
  fragColor = vec4(mix(bg, col, mask), 1.0);
}
```

## 3. Real SVG `feDisplacementMap` Normal-Map DOM Refraction

For DOM elements sitting above arbitrary HTML text/images, generate an offscreen `<canvas>` normal-displacement map (R = X displacement centered at 128, G = Y displacement centered at 128) from the rounded-rect SDF bevel, encode it as a data-URI PNG inside `<feImage>`, and reference a **unique per-instance filter ID** (`useId()` in React):

```js
export function buildLiquidGlassDisplacementUri(width, height, { radius = 28, bevel = 22 } = {}) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(width, height);
  const data = img.data;
  const hx = width / 2;
  const hy = height / 2;
  const r = Math.min(radius, hx, hy);

  const sd = (x, y) => {
    const qx = Math.abs(x - hx) - (hx - r);
    const qy = Math.abs(y - hy) - (hy - r);
    return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
  };

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const d = sd(x + 0.5, y + 0.5);
      let dx = 0;
      let dy = 0;
      if (d < 0) {
        const edge = Math.min(1, -d / bevel);
        const slope = Math.pow(1 - edge, 1.5);
        const gx = sd(x + 1.5, y + 0.5) - sd(x - 0.5, y + 0.5);
        const gy = sd(x + 0.5, y + 1.5) - sd(x + 0.5, y - 0.5);
        const len = Math.hypot(gx, gy) || 1;
        dx = -(gx / len) * slope;
        dy = -(gy / len) * slope;
      }
      const i = (y * width + x) * 4;
      data[i] = Math.round(128 + dx * 127);
      data[i + 1] = Math.round(128 + dy * 127);
      data[i + 2] = 128;
      data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas.toDataURL('image/png');
}
```

Apply via a scoped `<svg>` + `backdrop-filter: url(#<uniqueFilterId>)` (with layered CSS specular rim `inset 0 1px 1px rgba(255,255,255,0.65)` and fallback `backdrop-filter: blur(...) saturate(...)` for browsers where `backdrop-filter: url(#...)` is unsupported):

```tsx
const filterId = `lg-${React.useId().replace(/:/g, '')}`;
// Render <filter id={filterId} ...> and apply style={{ backdropFilter: `url(#${filterId})` }}
```

## 4. SwiftUI `.metal` `layerEffect` Equivalent (Experimental)

```metal
#include <metal_stdlib>
#include <SwiftUI/SwiftUI_Metal.h>
using namespace metal;

static float sdRoundBox(float2 p, float2 b, float r) {
  float2 q = abs(p) - b + r;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}

[[ stitchable ]] half4 liquidGlass(
  float2 position, SwiftUI::Layer layer,
  float2 size, float radius, float bevel,
  float refraction, float dispersion
) {
  float2 p = position - size * 0.5;
  float2 halfSize = size * 0.5;
  float d = sdRoundBox(p, halfSize, radius);
  if (d > 0.0) return layer.sample(position);

  float edge = clamp(-d / max(bevel, 1.0), 0.0, 1.0);
  float slope = pow(1.0 - edge, 1.6);
  float2 g = normalize(float2(
    sdRoundBox(p + float2(1.0, 0.0), halfSize, radius) - sdRoundBox(p - float2(1.0, 0.0), halfSize, radius),
    sdRoundBox(p + float2(0.0, 1.0), halfSize, radius) - sdRoundBox(p - float2(0.0, 1.0), halfSize, radius)
  ) + 1e-5);

  float2 offset = -g * slope * refraction;
  half rCh = layer.sample(position + offset * (1.0 - dispersion)).r;
  half gCh = layer.sample(position + offset).g;
  half bCh = layer.sample(position + offset * (1.0 + dispersion)).b;
  half3 col = half3(rCh, gCh, bCh);

  float fresnel = pow(slope, 2.2);
  col = mix(col, half3(0.95, 0.98, 1.0), half(0.08 + 0.25 * fresnel));
  return half4(col, 1.0);
}
```

## 5. Mapping Measured Metrics to Parameters

| Measured signal (`inspect.mjs warp` / `material`) | Parameter mapping |
|---|---|
| `warp.best.params.radial` | Set `uRefraction` proportional to `abs(radial) * 0.12` (or SVG `scale` ≈ `18..48`) |
| `glass.chromatic_dispersion_px` | Set `uDispersion` ≈ `clamp(dispersionPx / 8.0, 0.05, 0.35)` |
| `glass.rim_specular_ratio` | Scale Fresnel rim intensity (`0.25..0.85`) |
| `svg-filters` `feDisplacementMap.scale` | Reuse exact measured `scale` and channel selectors |
