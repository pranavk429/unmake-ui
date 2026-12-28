# Changelog

All notable changes to **unmake-ui** are documented in this file.

## [3.0.0] — 2026-12-28

### Major Upgrades

- **Universal Component IR v3.0 (`lib/ir.mjs`)**: Added explicit reconstruction `strategy`, field-level `provenance` (`measured`, `inferred`, `default`, `autotuned`), bounded semantic DOM `structure` (layout, controls, ARIA roles, `::before`/`::after` pseudo-elements, states, scoped SVG filters), video `trajectories`, CSS `@keyframes`/WAAPI animations, and component-tailored typed `props`. Removed fake neon padding on monochrome palettes.
- **Preview Equals Delivered Code (`emit.mjs`, `lib/preview-workbench.mjs`, `lib/static-server.mjs`)**:
  - React exports (`--target react`) bundle and mount the exact delivered `Component.tsx` and `Component.css` via local `esbuild` with zero external CDN requests, and automatically rebuild on edit.
  - Plain HTML exports (`--target html`) directly import the exact delivered `./Component.js` ESM module and `./Component.css`.
  - Added an interactive local preview workbench with Desktop/Mobile viewport switching, animation playback & timeline scrubbing, live prop customization, side-by-side & split-slider comparison, code viewer, honest limitations, and clean `?bare=1` isolation mode for verification.
  - Added `--package` output zipping (`component.zip`) and `detect-project.mjs` for existing-project framework detection.
- **4 First-Class Reconstruction Paths (`emit.mjs`)**:
  - **Interactive / Semantic DOM**: Accessible controls (`tablist`/`tab` with Arrow/Home/End keyboard navigation, `switch`, `accordion`, `slider`, buttons, checkboxes, radios, dropdowns, cards, navbars, inline SVG gauges) with measured layout, gradients, `backdrop-filter`, and `::before`/`::after` rules — zero WebGL boilerplate and 0 strict TypeScript diagnostics.
  - **Programmatic Motion & Video Trajectories**: Consumes measured video trajectories and spring/bezier curves with smooth keyframe interpolation, accurate clip duration/looping, and `prefers-reduced-motion` pause behavior.
  - **Scoped SVG Filter / Glass**: Uses `React.useId()` / unique instance IDs for multi-instance safety with procedural SDF normal-map `<feImage>` + `<feDisplacementMap>`.
  - **WebGL2 / Captured Shaders**: Driven by a single **Uniform Schema Manifest** (`lib/shader-kernels.mjs`), binding 100% of declared uniforms, preserving measured constant uniforms, binding fullscreen quad VBOs for captured vertex attributes, and avoiding program teardown on prop changes.
- **Hardened Live URL Extraction (`capture-url.mjs`, `lib/style-utils.mjs`)**:
  - Target-scoped GPU contexts/shaders and SVG `<filter>` extraction so unrelated background canvases or page filters never contaminate component classification.
  - Idle-baseline diffing to eliminate autonomous-animation false positives on pointer-sweep and drag probes.
  - Safe state diffing (`hover`, `focus`, `press`, `selected`), `::before`/`::after` extraction, recursive `@layer`/`@media`/`@supports` CSS rules, CSS Color 4 parsing, `CSS.escape()` unique selectors, `--passive`/`--no-interact` WAAPI capture, strict missing `--selector` failure, and SSRF protection (`--allow-local` opt-in).
- **Memory-Safe Video & Motion Engine (`analyze-video.py`)**:
  - Streaming/budgeted FFmpeg decode (`--max-analysis-frames 240`, `--analysis-max-dim 960`, `float32`, deadlock-free stderr drain), guaranteed first/last frames, adaptive Otsu/MAD foreground segmentation (fixing the 12% area cap), multi-object Hungarian tracking (`linear_sum_assignment`), per-phase amplitude-weighted curve fitting, foreground-masked optical metrics, and strict CLI validation.
- **Trustworthy Verification & Improvement Loop (`verify.mjs`, `lib/image.mjs`, `autotune.mjs`, `improve.mjs`)**:
  - Strict `tsc --noEmit --strict` compilation check on emitted React components.
  - Hard-fail missing explicit references; `UNVERIFIED` verdict when no reference is given (never `READY WITH SUBSTITUTIONS`).
  - Dimension mismatch (`sizeMismatch`, `aspectDelta`) and foreground-cropped region comparison (no silent `fit: 'fill'` stretching).
  - Stationary-build gate against animated video references, real 350ms `prefers-reduced-motion` stability check, clock-frozen 5-point pointer sweeps, and ARIA keyboard control checks.
  - Fixed `autotune.mjs` to preserve captured shaders & measured constants, match aspect ratio & backdrop, use stratified LHS, and strictly reject regressions.
  - Added `improve.mjs` bounded emit -> verify -> fix loop with best-snapshot rollback.
- **Shader Kernels & Secondary Targets (`lib/shader-kernels.mjs`, `emit.mjs`)**:
  - Fixed `liquid-metal` finite-difference dome bevel normal cancellation and `sdSquircleBox` `pow(0.0, n)` safety.
  - Fixed SkSL, Metal (`struct UuiParams` + vector-scalar `max`), Flutter (`floatOffset` bindings + shader disposal), and WGSL transpilation defects; fixed Vue/Svelte uniform bindings and per-frame canvas reallocation; honestly labeled secondary targets as Experimental.

### Security & Hygiene

- Upgraded `sharp` to `^0.35.6` (**0 `npm audit` vulnerabilities**) and aligned `engines.node` to `>=20.9.0`.
- Added strict HTML/CSS/script-JSON escaping across all emitters and preview shells, backed by an XSS regression fixture.
- Fixed sibling-directory path traversal and symlink escapes in `lib/static-server.mjs` and shader file loading in `emit.mjs`.
- Added `SECURITY.md`, GitHub Issue Forms, hardened CI workflow (`npm ci`, `npm audit --audit-level=high`, caching), and cleaned machine-local paths from archived v2 docs.

### Benchmarks & Tests

- Upgraded `npm test` to 7 core unit suites + 19 E2E and negative regression CI tests (all passing).
- Added reproducible 34-case benchmark suite (`npm run benchmark`, `benchmarks/BENCHMARK.md`): **25 / 30 (83.3%)** first-pass unassisted passing (`12 READY`, `13 READY WITH SUBSTITUTIONS`, `5 NOT READY`), **30 / 30** strict TypeScript compile, **30 / 30** zero runtime errors, **4 / 4** negative/security gates passed.

## [2.0.0] — 2026-12-23

- Initial Local Inverse-Graphics Compiler release with Component IR v2.0, in-browser WebGL2 autotuning, 8-target emission, GPU render-graph tracing, video optical-flow/warp analysis, and zone diagnostics.

## [1.0.0] — 2026-12-18

- Initial release of the `unmake-ui` agent skill.
