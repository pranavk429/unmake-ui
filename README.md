# unmake-ui (v2.0 — Local Inverse-Graphics Compiler)

An Agent Skill for reverse-engineering UI components from either a **live public website URL** or a **video/GIF recording** into clean, plug-and-play component code — engineered so **both frontier and non-frontier / Flash models** achieve frontier-grade replication quality with **zero external API keys and zero ML weights**.

## What's New in v2.0

- **Unified Component IR (`.uui/component.ir.json`)**: Compact ~50-line typed spec shared across URL extraction, video forensics, GPU inverse solving, and code compilation.
- **Zero-Token In-Browser GPU Inverse Solver (`autotune.mjs`)**: Uses Chromium WebGL2 inside a single zero-IPC `page.evaluate()` loop (~1–3s, 0 LLM tokens) to optimize continuous optical & shader floats directly against reference pixels using multi-term LAB/SSIM/Sobel-Rim/Chroma loss.
- **Deterministic 8-Target Compiler & Single-Source Shader Transpiler (`emit.mjs`)**: Compiles `.uui/component.ir.json` into zero-boilerplate **React/Tailwind, HTML/ESM, Framer (`addPropertyControls`), Vue 3, Svelte 5, SwiftUI + `.metal`, React Native + Skia/Reanimated, and Flutter `FragmentProgram`** across 6 built-in archetypes (`liquid-glass`, `liquid-metal`, `fluid-sim`, `aurora-mesh`, `holo-card-3d`, `kinetic-dom`) plus custom captured shaders, with `preview.html` and `window.renderAt(t, params)` pre-wired.
- **URL GPU Render-Pass DAG, WebGPU, Uniform Causality & GLSL De-bloater (`capture-url.mjs` v2)**: Traces multi-pass FBO draw chains, dumps small static textures, captures WebGPU WGSL, infers uniform bindings (`clock`, `pointer_reactive`, `hover_reactive`, `press_reactive`) at the GPU boundary, extracts WAAPI/`@keyframes`/`@property`, and strips dead Three.js `#ifdef` chunks into `.clean.glsl`.
- **Video 4-Layer Temporal Decomposition & Optical Flow (`analyze-video.py` v2)**: Pure NumPy/SciPy 3-level pyramid Lucas-Kanade dense optical flow, subpixel squircle/superellipse SDF contour fitting, multi-object + motion-phase segmentation, bevel dome curve fitting, and 4-color k-means palette extraction.
- **Semantic Zone-Diagnostic Verifier (`verify.mjs` v2 + `inspect.mjs` v2)**: Reports `silhouetteIoU`, `boxShift`, zone-split MAE (`background`, `interior`, `bevel`, `rim` + directional rim bias), contrast/chroma deltas, and top-3 ranked `Actionable Next Fixes` so even weak-vision or text-only models converge cleanly.

## Install

```bash
npx skills add pranavk429/unmake-ui
```

Or install manually:

```bash
git clone https://github.com/pranavk429/unmake-ui.git
cd unmake-ui
npm run setup
npm run doctor
npm test
```

## Requirements

- Node.js 20 or newer (`playwright-core`, `sharp`, `pixelmatch`).
- A local Chromium-based browser (Playwright Chromium, Google Chrome, Edge, Brave, or Arc).
- For video/GIF analysis: Python 3.9+, `ffmpeg` & `ffprobe` on `PATH`, and `numpy`, `scipy`, `pillow`.
- Zero external API keys. Zero ML model weights.

## Pipeline Scripts

All scripts live in [`skills/unmake-ui/scripts/`](skills/unmake-ui/scripts) and print `--help`:

- `doctor.mjs` — verifies Node, Playwright/Chromium, Python/NumPy/SciPy/Pillow, and FFmpeg/ffprobe.
- `capture-url.mjs` — isolates live component, traces WebGL1/2 Render-Pass DAG + WebGPU + Uniform Causality + de-bloated `.clean.glsl` + SVG filters + CDP handlers, and emits `.uui/component.ir.json`.
- `analyze-video.py` — performs 4-layer temporal decomposition, squircle SDF fit, pyramid Lucas-Kanade optical flow, BIC curve fitting, lens warp + RGB dispersion + FFT analysis, and emits `.uui/component.ir.json`.
- `autotune.mjs` — zero-token in-browser WebGL2 inverse optimizer updating `.uui/component.ir.json`.
- `emit.mjs` — deterministic 8-target component compiler + single-source shader transpiler + `preview.html`.
- `verify.mjs` — deterministic `window.renderAt(t, params)` frame diffing + zone-decomposed diagnostics + ranked `nextFixes[]` + live interaction & reduced-motion audit.
- `inspect.mjs` — compact `<=80`-line queries (`summary`, `ir`, `graph`, `style`, `shaders`, `svg-filters`, `handlers`, `motion`, `material`, `curves`, `warp`, `diff`).

## License

[MIT](LICENSE) — Pranav ([@pranavk429](https://github.com/pranavk429))
