> **Archived v2.0 Document** — Preserved for historical reference. Superseded by unmake-ui v3.0.

# unmake-ui v2.0 Implementation Plan

> **Archive status (v3.0 release):** The v2.0 milestones were completed and reconciled against the shipped codebase before this plan was archived. Environment-specific evaluation setup steps were generalized for reproducibility. Do not apply this plan to the current v3.0 codebase.

> **For agentic workers:** Follow TDD (write failing test → verify fail → implement → verify pass → commit) task-by-task. Zero new npm/pip dependencies.

**Goal:** Upgrade `unmake-ui` into a deterministic Local Inverse-Graphics Compiler (Unified IR + In-Browser GPU Inverse Solver + Deterministic 8-Target Compiler + URL Render-Graph/Causality Tracer + Video 4-Layer/Optical-Flow Forensics + Semantic Zone-Diagnostic Verifier) so non-frontier Flash models achieve frontier-grade UI/shader replication from both URLs and Videos.

**Architecture:** Five modular layers sharing `.uui/component.ir.json`: (1) `lib/glsl-debloat.mjs` + `lib/ir.mjs` + `lib/shader-kernels.mjs`, (2) `emit.mjs`, (3) `capture-url.mjs` v2, (4) `analyze-video.py` v2 + `autotune.mjs`, (5) `lib/image.mjs` + `verify.mjs` v2 + `inspect.mjs` v2 + `SKILL.md` v2.

**Tech Stack:** Node.js >= 20 (`playwright-core`, `sharp`, `pixelmatch`), Python 3.9+ (`numpy`, `scipy`, `pillow`), `ffmpeg`/`ffprobe`, Chromium WebGL2.

---

## Milestones & Tasks

### Milestone 1: Core IR, GLSL De-bloater, 6 Shader Archetypes & Deterministic Compiler
- [x] **Task 1.1:** Create `scripts/test/v2-unit.test.mjs` covering `glsl-debloat.mjs`, `ir.mjs`, `shader-kernels.mjs` (all 6 archetypes + GLSL→WGSL/MSL/SkSL/Flutter transpiler), and `emit.mjs` (all 8 targets). Verify RED.
- [x] **Task 1.2:** Implement `scripts/lib/glsl-debloat.mjs` (dead Three.js `#ifdef` stripping, uniform/sampler/feature extraction).
- [x] **Task 1.3:** Implement `scripts/lib/ir.mjs` (schema creation, validation, URL/Video IR builders, compact <=60-line formatter).
- [x] **Task 1.4:** Implement `scripts/lib/shader-kernels.mjs` (6 composable WebGL2 shader archetypes + deterministic GLSL→WGSL/MSL/SkSL/Flutter transpiler).
- [x] **Task 1.5:** Implement `scripts/emit.mjs` (compiles `.uui/component.ir.json` into all 8 targets + standalone `preview.html` with `window.renderAt(t, params)` + `prefers-reduced-motion`).
- [x] **Task 1.6:** Run `node skills/unmake-ui/scripts/test/v2-unit.test.mjs` — verify GREEN.

### Milestone 2: URL GPU Render-Graph, WebGPU, Uniform Causality & WAAPI Keyframes
- [x] **Task 2.1:** Upgrade `scripts/capture-url.mjs` and `scripts/lib/style-utils.mjs`:
  - Hook WebGL1/2 program/FBO/texture/draw-call DAG across 2 `rAF` frames.
  - Capture small static textures (`<=512px`) to `.uui/url/textures/`.
  - Hook WebGPU `createShaderModule` / `createRenderPipeline` / `queue.writeBuffer`.
  - Record uniform causality time-series across idle/hover/press/sweep/drag and classify (`clock`, `pointer_reactive`, `hover_reactive`, `press_reactive`, `const`).
  - Extract WAAPI `getKeyframes()`, CSS `@keyframes`, and `@property`.
  - Run `debloatGlsl()` to write `.clean.glsl` and auto-emit `.uui/component.ir.json`.

### Milestone 3: Video 4-Layer Decomposition, Squircle SDF, Optical Flow & GPU Inverse Solver
- [x] **Task 3.1:** Upgrade `scripts/analyze-video.py`:
  - 4-layer temporal decomposition (`clean_bg.png`, silhouette mask + subpixel squircle contour fit, overlay edge detection, pure-NumPy 3-level pyramid Lucas-Kanade dense optical flow).
  - Multi-object connected-component tracking + motion phase segmentation.
  - Direct bevel refraction curve fit + 4-color k-means palette + studio reflection band inversion.
  - Auto-emit `.uui/component.ir.json`.
- [x] **Task 3.2:** Implement `scripts/autotune.mjs`:
  - In-browser zero-IPC WebGL2 inverse solver (`160×160`, Latin-Hypercube + Coordinate/Nelder-Mead, multi-term LAB/SSIM/Sobel-Rim/Chroma loss) updating `.uui/component.ir.json` in ~1–3s.
  - Live preview `--url` mode tuning any `window.renderAt(t, params)` page.

### Milestone 4: Semantic Zone-Diagnostic Verifier, Compact Inspect & Lean SKILL.md
- [x] **Task 4.1:** Upgrade `scripts/lib/image.mjs` and `scripts/verify.mjs`:
  - Zone-split MAE (`background`, `interior`, `bevel`, `rim` + directional signed rim bias), `silhouetteIoU`, `boxShift`, `chromaticFringeDelta`, `contrastDelta`, `phaseLag`, and ranked `nextFixes[]`.
- [x] **Task 4.2:** Upgrade `scripts/inspect.mjs` with `ir` and `graph` commands + diagnostic `diff` output (strictly <=80 lines per command).
- [x] **Task 4.3:** Update `SKILL.md`, `references/shader-archetypes.md`, and `README.md` with the lean v2.0 compiler workflow.

### Milestone 5: Full E2E Regression + Real-World Small-Context Model Benchmark
- [x] **Task 5.1:** Expand `scripts/test/run-tests.mjs` with full v2.0 E2E assertions and verify 100% pass.
- [x] **Task 5.2:** Make the v2.0 skill available to the local agent runtime used for benchmark evaluation.
- [x] **Task 5.3:** Inspect `https://recent.design`, pick a live component + record a real video clip of a component, and dispatch two small-context model sub-agents (1 URL, 1 Video).
- [x] **Task 5.4:** Audit both sub-agent runs, fix any bottlenecks discovered in v2.0, re-test, and commit cleanly.
