> **Archived v2.0 Document** — Preserved for historical reference. Superseded by unmake-ui v3.0.

# unmake-ui v2.0 Design Specification — Local Inverse-Graphics Compiler

**Date:** 2026-12-23  
**Author:** Pranav (@pranavk429) + Antigravity  
**Status:** Archived — Superseded by unmake-ui v3.0

---

## 1. Objective & Constraints

Upgrade `unmake-ui` from a forensics-plus-recipe skill (v1.0.0) into a **deterministic, local Inverse-Graphics Compiler** so that:

1. **Equal priority on Video/GIF and Live URL** — both pipelines produce a unified, high-fidelity component intermediate representation (`.uui/component.ir.json`).
2. **Non-frontier / flash models achieve frontier-grade replication quality** — move continuous float optimization, multi-pass WebGL boilerplate, shader transpilation, and visual diff attribution out of LLM tokens and into deterministic local engines.
3. **Strictly zero ML weights and zero new heavy dependencies** — reuse only the existing minimal stack:
   - Node.js >= 20 (`playwright-core`, `sharp`, `pixelmatch`, local Chromium WebGL2)
   - Python 3.9+ (`numpy`, `scipy`, `pillow`) + `ffmpeg` / `ffprobe`
4. **Fast and lightweight on a normal laptop** — local inverse solving completes in ~1–4 seconds via in-browser zero-IPC WebGL2 evaluation at downsampled resolution (`160×160`).
5. **Backward compatibility** — all existing v1.0.0 CLI flags, output files, `inspect.mjs` commands, and `npm test` assertions continue to pass while v2.0 capabilities extend them.

---

## 2. System Architecture

```text
  URL Input ──► capture-url.mjs (v2) ──────┐
                • WebGL1/2 Render-Pass DAG  │
                • WebGPU WGSL capture       │
                • Small Texture/LUT dump    ├──► .uui/component.ir.json (~40-60 lines)
                • Uniform Causality/Springs │             │
                • GLSL/WGSL De-bloater      │             ▼
                • WAAPI/@keyframes/@property│    autotune.mjs (NEW — 0 LLM tokens)
                                            │    • In-browser zero-IPC WebGL2 solver
  Video/GIF ──► analyze-video.py (v2) ─────┘    • Sobol/LHS seed + Coordinate/Nelder-Mead
                • 4-Layer Temporal Decomp        • Loss: LAB L1 + SSIM + Sobel Rim + Chroma
                • Squircle/SDF Contour Fit       • Works on IR archetypes OR any live renderAt(t)
                • Pyramid Lucas-Kanade Flow               │
                • Multi-Object + Phase Split              ▼
                • Bevel & Studio Band Invert     emit.mjs (NEW — Deterministic Compiler)
                                                 • Compiles IR → all 8 target formats
                                                 • Auto-wires preview.html + window.renderAt(t)
                                                 • Single-source shader transpiler
                                                          │
                                                          ▼
                                                 verify.mjs (v2) + inspect.mjs (v2)
                                                 • Zone-split MAE (bg/interior/bevel/rim/chroma)
                                                 • IoU, boxShift, cornerRadiusErr, phaseLag
                                                 • Ranked nextFixes[] for weak/text-only models
```

---

## 3. Unified Contract: `.uui/component.ir.json`

A compact, schema-validated JSON file (<=60 lines when inspected via `inspect.mjs ir`) shared by URL extraction, Video analysis, GPU inverse solving, and multi-target emission:

```json
{
  "version": "2.0",
  "name": "ComponentName",
  "source": { "kind": "url|video", "ref": "..." },
  "archetype": "liquid-glass|liquid-metal|fluid-sim|aurora-mesh|holo-card-3d|kinetic-dom|custom-shader",
  "geometry": {
    "width": 320,
    "height": 200,
    "radius": 28,
    "squircleN": 2.0,
    "bevelWidth": 22,
    "aspect": 1.6,
    "metaball": false
  },
  "optics": {
    "refraction": 0.045,
    "dispersion": 0.18,
    "fresnelPower": 3.0,
    "rimIntensity": 0.45,
    "tint": [0.92, 0.96, 1.0],
    "metalness": 1.0,
    "iridescence": 0.0,
    "rippleScale": 4.5,
    "speed": 1.0,
    "darkHorizon": 0.82,
    "keyAngle": 0.72,
    "keySharpness": 7.5,
    "contrast": 1.0,
    "bloom": 0.2,
    "palette": ["#0b1020", "#38bdf8", "#a855f7", "#f472b6"],
    "svgDisplacementScale": 28
  },
  "kinematics": {
    "motionType": "underdamped|critical|cubic_bezier|oscillation|static",
    "stiffness": 260,
    "damping": 22,
    "mass": 1,
    "bezier": [0.22, 1, 0.36, 1],
    "durationS": 0.45,
    "flowHz": 0.0,
    "pointerReactive": true,
    "draggable": false,
    "tiltDegrees": 8
  },
  "passes": [
    {
      "id": "main",
      "kind": "archetype|captured-glsl|svg-displacement|dom-css",
      "fragmentFile": null,
      "vertexFile": null,
      "inputs": [],
      "output": "screen"
    }
  ],
  "uniforms": {
    "uTime": { "binding": "clock", "rate": 1.0 },
    "uPointer": { "binding": "pointer_spring", "stiffness": 240, "damping": 22 }
  },
  "domSlots": {
    "title": "",
    "subtitle": "",
    "background": "#0f172a",
    "textColor": "#f8fafc",
    "fontFamily": "Inter, system-ui, sans-serif",
    "elements": []
  },
  "props": ["refraction", "dispersion", "bevel", "radius", "tint", "interactive"],
  "autotune": { "ran": false, "lossBefore": null, "lossAfter": null, "evals": 0 }
}
```

### Shared Helper Module: `scripts/lib/ir.mjs`
- `createDefaultIr(partial)` — merges partial measurements into a complete, strictly typed v2.0 IR with sane numeric clamping.
- `validateIr(ir)` — verifies schema integrity, archetype validity, finite numbers, and uniform bindings.
- `buildIrFromUrl({ blueprint, tokens, forensics, probe, material })` — converts URL capture into an initial IR (preserving captured de-bloated GLSL when custom or mapping to the matching archetype).
- `buildIrFromVideo({ scene, motion, curves, warp, material, layers })` — converts Video/GIF analysis into an initial IR.
- `formatIrSummary(ir)` — renders a <=60-line human/LLM-readable summary for `inspect.mjs ir`.

---

## 4. Module Specifications

### 4.1 `scripts/lib/glsl-debloat.mjs` (NEW)
Deterministic GLSL/WGSL preprocessor & semantic distiller (zero deps):
- Evaluates trivial `#define` constants and strips dead `#if 0` / unused Three.js boilerplate blocks (`#ifdef USE_SHADOWMAP`, `USE_FOG`, `USE_SKINNING`, `USE_MORPH*`, `USE_INSTANCING`, `TONE_MAPPING`, `DECODE_VIDEO_TEXTURE`, etc.) when their symbols are inactive.
- Extracts structured metadata: `uniforms[]`, `samplers[]`, `functions[]`, `hasSdf`, `hasNoise`, `hasRefraction`, `hasIridescence`, `hasFluid`, `lineCountRaw`, `lineCountClean`.
- Writes `.uui/url/shaders/shader-NN.clean.glsl` alongside raw `.glsl` so `inspect.mjs shaders` stays tiny and legible even for Three.js / R3F / PixiJS scenes.

### 4.2 `scripts/lib/shader-kernels.mjs` (NEW)
Single source of truth for the **6 built-in optical/shader archetypes** + **deterministic shader transpiler**:
1. `liquid-glass` — Squircle/superellipse SDF (`sdSquircle`), optional metaball `smin`, curved bevel dome normal, Snell refraction + Cauchy RGB chromatic dispersion, Schlick Fresnel rim + dual studio key specular, plus SVG `feDisplacementMap` DOM normal-map option.
2. `liquid-metal` — Squircle SDF heightfield, domain-warped 4-octave FBM fluid ripples, viscous pointer velocity rings, parametric high-contrast studio reflection bands (`darkHorizon`, `keyAngle`, `keySharpness`, `contrast`), thin-film spectral iridescence.
3. `fluid-sim` — Curl-noise / multi-wave viscous advection field with pointer impulse splats and chromatic dye transport (single-pass analytical approximation for lightweight preview + optional 2-pass ping-pong FBO for full fidelity).
4. `aurora-mesh` — Multi-node animated simplex/metaball volumetric gradient field over extracted 4-color `palette`, subtle film grain dithering, and additive bloom glow.
5. `holo-card-3d` — 3D perspective tilt plane, normal-mapped foil/glitter specular grid, pointer-driven rainbow diffraction band, Fresnel rim glow, depth layer parallax.
6. `kinetic-dom` — Pure DOM/CSS/Spring component with FLIP/gooey/tilt/magnetic physics and exact measured CSS tokens + `@keyframes` / WAAPI curves.

**Single-Source Shader Transpiler (`transpileShader(glsl300, target)`):**
- Targets: `glsl300` (WebGL2), `wgsl` (WebGPU), `metal` (SwiftUI `.metal` `colorEffect`/`layerEffect`), `sksl` (React Native Skia), `flutter` (Flutter `FragmentProgram`).
- Cleanly converts types (`vec2..4` ↔ `float2..4`, `mat2` ↔ `float2x2`), builtins (`fract`, `mix`, `mod` ↔ `fmod`, `atan(y,x)` ↔ `atan2(y,x)`), entry-point signatures, and uniform declarations.

### 4.3 `scripts/capture-url.mjs` (v2 Upgrade)
Extends v1.0.0 without breaking any existing output:
- **WebGL1/2 Render-Pass DAG Hook**: Tracks `createProgram`, `attachShader`, `linkProgram`, `useProgram`, `bindFramebuffer`, `framebufferTexture2D`, `activeTexture`, `bindTexture`, `texImage2D`, `blendFunc`, `drawArrays`, `drawElements` across a 2-frame snapshot window after load (`renderGraph.passes[]`, `programs[]`, `fbos[]`, `textures[]`).
- **Small Static Texture Dumper**: Captures `texImage2D` sources (HTMLImageElement / HTMLCanvasElement / ImageData / small TypedArray <= 512×512) as PNGs in `.uui/url/textures/` (capped at 6 textures).
- **WebGPU Hook**: Patches `GPUDevice.prototype.createShaderModule`, `createRenderPipeline`, `queue.writeBuffer` to record WGSL modules and uniform buffer metadata.
- **Uniform Causality Tracer**: Samples uniform values across 4 probe phases (`idle_t0`, `idle_t1`, `hover`, `press`, `pointerSweep[0..4]`, `drag`) and classifies each uniform as `clock`, `pointer_reactive`, `hover_reactive`, `press_reactive`, `resolution`, or `const`, estimating linear rate or pointer correlation automatically.
- **WAAPI Keyframes + CSS `@keyframes` / `@property`**: Extracts `a.effect.getKeyframes()` for active animations and parses accessible stylesheet `@keyframes` and `@property` rules.
- **GLSL De-bloating**: Runs `debloatGlsl()` on every captured shader and writes `.clean.glsl`.
- **IR Emission**: Writes `.uui/component.ir.json` automatically via `buildIrFromUrl()`.

### 4.4 `scripts/analyze-video.py` (v2 Upgrade)
Extends v1.0.0 using strictly `numpy`, `scipy`, `pillow`, and `ffmpeg`/`ffprobe`:
- **4-Layer Temporal Decomposition (`layers.json` + diagnostics)**:
  - `clean_bg.png`: temporal median background with foreground hole-fill when a moving region is detected.
  - `mask` + **Subpixel Squircle/Rounded-Box Contour Fit**: extracts silhouette boundary pixels and fits `(cx, cy, half_w, half_h, radius, squircle_n)` via `scipy.optimize.least_squares` (`squircle_n` in `[2.0, 8.0]`).
  - `overlay_edges`: detects crisp high-frequency unwarped text/icon pixels inside the optical region.
- **3-Level Pyramid Lucas-Kanade Dense Optical Flow** (pure NumPy/SciPy `ndimage.sobel` + `ndimage.uniform_filter`):
  - Decomposes flow field into `rigid_tx_ty`, `radial_warp`, `curl_mean` (swirl/fluid score), `divergence_peak_xy` (pointer/ripple epicenter!), and `perspective_tilt_score` (3D card tilt).
- **Multi-Object Connected-Component Tracking + Motion Phase Segmentation**:
  - Uses `scipy.ndimage.label` on foreground mask to track up to 6 independent moving blobs (`objects[]`).
  - Detects velocity-energy change points to split multi-stage clips into discrete phases (`phases[]`), running BIC curve fitting on the dominant active phase in addition to full-clip fitting.
- **Direct Optical Inversion**:
  - *Bevel Profile Curve*: bins patch-flow magnitude against SDF inward edge depth to estimate bevel width and dome slope exponent `bevel_exponent`.
  - *Studio Band & Palette Extraction*: extracts 4-color dominant palette (`palette_hex[]`) via deterministic k-means in NumPy, plus normal-mapped studio band profile (`dark_horizon`, `key_angle`, `key_sharpness`, `contrast`).
- **Auto-emits `.uui/component.ir.json`** directly from the video analysis!

### 4.5 `scripts/autotune.mjs` (NEW — Zero-Token In-Browser GPU Inverse Solver)
- **Zero-IPC Archetype Mode** (`node autotune.mjs [--ir .uui/component.ir.json] [--ref-video .uui/video | --ref-url .uui/url]`):
  - Downsamples target keyframe(s) and clean background (if available) to `160×160` using `sharp`.
  - Opens headless Chromium, compiles the IR archetype's WebGL2 fragment shader once, uploads background texture once, and runs **Latin-Hypercube (60 samples) + Coordinate/Nelder-Mead refinement (180 evals)** *entirely inside `page.evaluate()`* via `gl.readPixels()`.
  - Multi-term loss: `0.45 * L1_rgb_weighted + 0.25 * (1 - SSIM_approx) + 0.20 * SobelRimL1 + 0.10 * ChromaFringeL1`.
  - Writes optimized parameters back into `.uui/component.ir.json` and logs `lossBefore → lossAfter` + elapsed ms.
- **Live Preview Mode** (`node autotune.mjs --url http://localhost:3000 --params-json ...`):
  - Tunes any custom component exposing `window.renderAt(t, params)` by optimizing numeric params directly against reference frame(s), returning optimal JSON params.

### 4.6 `scripts/emit.mjs` (NEW — Deterministic Multi-Target Component Compiler)
`node emit.mjs [--ir .uui/component.ir.json] --target <react|html|framer|vue|svelte|swiftui|rn-skia|flutter> --out <dir>`
- Compiles `.uui/component.ir.json` into:
  1. Clean, typed, zero-global-leak, plug-and-play component file(s) in the requested target format (using `shader-kernels.mjs` + `transpileShader()` or captured clean GLSL when `kind === 'captured-glsl'`).
  2. Standalone `preview.html` (for all targets, including mobile math verification) with `[data-uui-target]` and deterministic `window.renderAt(t, params)` pre-wired, zero external hotlinks, DPR clamped <= 2, ResizeObserver, pointer/drag/spring physics, and `prefers-reduced-motion` support.
  3. Zero hallucinated WebGL boilerplate—guaranteed to compile and run on the first try.

### 4.7 `scripts/verify.mjs` (v2) + `scripts/lib/image.mjs` (v2) + `scripts/inspect.mjs` (v2)
- **Zone-Decomposed Diff Attribution (`lib/image.mjs`)**:
  - Computes silhouette masks (via luminance/alpha/edge threshold) to report `silhouetteIoU`, `boxShift (dx, dy)`, and `edgeOffsetPx`.
  - Splits pixel MAE into 4 spatial zones: `backgroundMae`, `interiorMae`, `bevelMae`, `rimMae`, plus directional signed rim bias (`topLeft`, `topRight`, `bottomLeft`, `bottomRight`) and `chromaticFringeDelta` (R-B divergence delta between ref and build).
  - Computes `contrastDelta` (p95-p5 build minus ref) and `lumaBias` (mean brightness delta).
- **Temporal Phase Alignment (`verify.mjs`)**:
  - When comparing >= 3 video frames, checks cross-frame MAE matrix to detect `phaseLag` / `speedMismatch`.
- **Ranked `nextFixes[]`**:
  - Deterministic rules translate diagnostic deltas into concrete top-3 actionable fix directives (e.g., `"Rim highlight is darker by -34 luma (top-left): increase rimIntensity by ~0.22"`).
- **`inspect.mjs` v2**:
  - Adds `inspect.mjs ir` (<=60 lines) and `inspect.mjs graph` (URL render-pass DAG + uniform causality table, <=60 lines).
  - Enriches `inspect.mjs diff` with zone breakdown + `nextFixes[]` while staying strictly <=80 lines.

### 4.8 Updated `SKILL.md` & References
- Updates [SKILL.md](../../../skills/unmake-ui/SKILL.md) to the crisp 5-step v2.0 compiler workflow (`extract → autotune → inspect ir → emit → verify/iterate`), keeping total length lean (~115 lines) so even small-context flash models follow it with 100% precision.
- Adds concise archetype guide `references/shader-archetypes.md` covering the 4 new archetypes (`fluid-sim`, `aurora-mesh`, `holo-card-3d`, `kinetic-dom`) and IR customization patterns.

---

## 5. Verification & Benchmark Plan

1. **Automated Unit + E2E Test Suite (`npm test`)**:
   - All 8 original v1.0.0 E2E tests stay green.
   - New v2.0 tests:
     - `glsl-debloat` strips dead Three.js `#ifdef` blocks and extracts uniform/feature metadata.
     - `capture-url.mjs` captures Render-Pass DAG, Uniform Causality table (`clock` + `pointer_reactive`), WAAPI keyframes, and emits valid `.uui/component.ir.json`.
     - `analyze-video.py` performs 4-layer decomposition, squircle SDF contour fit, pyramid Lucas-Kanade optical flow, multi-object/phase tracking, and emits valid `.uui/component.ir.json`.
     - `autotune.mjs` measurably reduces optical loss on synthetic video & URL fixtures in < 5 seconds using zero external APIs.
     - `emit.mjs` compiles IR to all 8 targets (`react`, `html`, `framer`, `vue`, `svelte`, `swiftui`, `rn-skia`, `flutter`) and the emitted `preview.html` passes `verify.mjs` with 0 errors and `READY` / `READY WITH SUBSTITUTIONS`.
     - `verify.mjs` v2 outputs zone-decomposed diagnostics (`zones`, `silhouetteIoU`, `nextFixes[]`) and `inspect.mjs ir` / `graph` / `diff` stay <=80 lines.
2. **Real-World Small-Context Model Benchmark**:
   - Make the v2.0 skill available to the local agent runtime used for evaluation.
   - Pick real showcase component(s) from `https://recent.design`.
   - Sub-agent 1 (URL test): Give a small-context agent a live URL + selector/component from `recent.design`.
   - Sub-agent 2 (Video test): Record a real `.mp4` clip of a component from `recent.design` (or its live demo) and give the agent ONLY the video file (no URL).
   - Audit both outputs, iterate on any friction discovered, and re-verify.
