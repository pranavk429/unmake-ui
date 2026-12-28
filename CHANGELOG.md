# Changelog

All notable changes to **unmake-ui** are documented in this file.

## [3.0.0] — 2026-12-28

### Release-Readiness Overhaul

- **Honest public documentation**: Rewrote `README.md` around the actual workflow (link/recording → editable React/HTML → live preview → side-by-side verification), with measured comparison strips, accurate fresh benchmark numbers, a real failed case, explicit experimental-target labeling, and honest limitations. Clarified that `npx skills add` installs from the published default branch and documented local-copy testing.
- **Skill validation**: Shortened `SKILL.md` frontmatter description to 912 characters (under the 1,024-character validator limit) while keeping the file under 200 lines, corrected the `improve.mjs` example to pass explicit `--out`, `--target`, and reference flags, and added a zero-dependency `npm run validate:skill` check used in CI.
- **`improve.mjs` crash safety & edit protection**: Validates IR/reference inputs upfront before touching files, verifies existing builds in isolation, stages every candidate in a fresh temp directory with a fresh verify report (never reusing stale reports), refuses non-build/unsafe `--out` paths, preserves customized source byte-for-byte on failed/regressed/interrupted runs, and promotes improvements atomically with snapshot rollback.
- **Preview and delivery consistency**: React ZIPs now include `preview-entry.tsx` so extracted builds rebuild automatically under the skill's local preview server; `static-server.mjs` recursively tracks helper/source/CSS dependencies and rejects stale/unbuildable bundles; `verify.mjs` adds a `previewConsistency` check. Workbench source defaults are inherited live (untouched controls no longer receive stale embedded values), Customize changes apply visibly to delivered code (`accentColor`, `surfaceColor`, `textColor`, `items`, etc.), and Code/Usage tabs reflect current settings with copy/download.
- **Fresh atomic ZIP packaging**: `--package` builds a temporary archive, verifies its exact file list, and renames it over `component.zip` so stale files from earlier exports cannot leak between components or targets; unrelated user files in `--out` survive.
- **Explicit verification check states**: `verify.mjs` reports `PASS`, `FAIL`, `SKIPPED`, `NOT_APPLICABLE`, or `UNVERIFIED` per audit. `--skip-typecheck` marks compilation `SKIPPED` and caps React `.tsx` at `UNVERIFIED` (never `READY`); plain HTML marks compilation `NOT_APPLICABLE`.
- **Reference-compared behavioral audits**: Verifier now compares observed outcomes against the reference for accordions (per-question answers and single/multi-open), pointer tilt/magnetic directionality, steppers, checkboxes + label association, radio groups, and dropdown menus—blocking readiness on demonstrated behavior mismatches.
- **Video & motion fixes**: Reference frames are saved at exact native resolution or the exact `--roi` crop with coordinate-consistent geometry across high-resolution, portrait, and VFR recordings; `--analysis-max-dim` scales only internal analysis buffers; general rotational/spinner detection emits `rotationDeg` keyframes + `spinner-arc` trajectories. Documented in `references/motion-and-physics.md`, `references/export-formats.md`, and `references/verification.md`.
- **CI & regression suites**: Added named `test:unit`, `test:integrity`, `test:preview`, `test:video`, `test:semantics`, `test:export`, `test:verifier`, and `test:e2e` scripts; `npm test` runs all 8 suites and fails CI on any failure. CI now also runs `npm run validate:skill`, `npm run doctor`, and a clean temporary installation smoke test (`npm ci` + `doctor.mjs --url-only` in a fresh copy).

### Major Upgrades

- **Universal Component IR v3.0 (`lib/ir.mjs`)**: Added explicit reconstruction `strategy`, field-level `provenance` (`measured`, `inferred`, `default`, `autotuned`), bounded semantic DOM `structure` (layout, controls, ARIA roles, `::before`/`::after` pseudo-elements, states, scoped SVG filters), video `trajectories`, CSS `@keyframes`/WAAPI animations, and component-tailored typed `props`. Removed fake neon padding on monochrome palettes.
- **Preview Equals Delivered Code (`emit.mjs`, `lib/preview-workbench.mjs`, `lib/static-server.mjs`)**:
  - React exports (`--target react`) bundle and mount the exact delivered `Component.tsx` and `Component.css` via local `esbuild` with zero external CDN requests, and automatically rebuild on edit under the skill's preview server.
  - Plain HTML exports (`--target html`) directly import the exact delivered `./Component.js` ESM module and `./Component.css`.
  - Added an interactive local preview workbench with Desktop/Mobile viewport switching, animation playback & timeline scrubbing, live prop customization, side-by-side & split-slider comparison, live Code/Usage tabs, honest limitations, and clean `?bare=1` isolation mode for verification.
  - Added `--package` output zipping (`component.zip`) and `detect-project.mjs` for existing-project framework detection.
- **4 First-Class Reconstruction Paths (`emit.mjs`)**:
  - **Interactive / Semantic DOM**: Accessible controls (steppers, checkboxes + labels, `radiogroup`/radio, tabs with Arrow/Home/End keyboard navigation, `switch`, accordions with distinct per-question answers and multi/single-open behavior, dropdowns, forms, buttons, sliders, cards, navbars, inline SVG gauges) with measured layout, gradients, `backdrop-filter`, and `::before`/`::after` rules — zero WebGL boilerplate and 0 strict TypeScript diagnostics.
  - **Programmatic Motion & Video Trajectories**: Consumes measured video trajectories and spring/bezier curves with smooth keyframe interpolation, accurate clip duration/looping, rotational spinner keyframes, and `prefers-reduced-motion` pause behavior.
  - **Scoped SVG Filter / Glass**: Uses `React.useId()` / unique instance IDs for multi-instance safety with procedural SDF normal-map `<feImage>` + `<feDisplacementMap>`.
  - **WebGL2 / Captured Shaders**: Driven by a single **Uniform Schema Manifest** (`lib/shader-kernels.mjs`), binding 100% of declared uniforms, preserving measured constant uniforms, binding fullscreen quad VBOs for captured vertex attributes, and avoiding program teardown on prop changes.
- **Hardened Live URL Extraction (`capture-url.mjs`, `lib/style-utils.mjs`)**:
  - Target-scoped GPU contexts/shaders and SVG `<filter>` extraction so unrelated background canvases or page filters never contaminate component classification.
  - Idle-baseline diffing to eliminate autonomous-animation false positives on pointer-sweep and drag probes.
  - Safe state diffing (`hover`, `focus`, `press`, `selected`), `::before`/`::after` extraction, recursive `@layer`/`@media`/`@supports` CSS rules, CSS Color 4 parsing, `CSS.escape()` unique selectors, `--passive`/`--no-interact` WAAPI capture, strict missing `--selector` failure, and SSRF protection (`--allow-local` opt-in).
- **Memory-Safe Video & Motion Engine (`analyze-video.py`)**:
  - Streaming/budgeted FFmpeg decode (`--max-analysis-frames 240`, `--analysis-max-dim 960`, `float32`, deadlock-free stderr drain), guaranteed first/last frames, adaptive Otsu/MAD foreground segmentation, multi-object Hungarian tracking (`linear_sum_assignment`), per-phase amplitude-weighted curve fitting, foreground-masked optical metrics, and strict CLI validation.
- **Trustworthy Verification & Improvement Loop (`verify.mjs`, `lib/image.mjs`, `autotune.mjs`, `improve.mjs`)**:
  - Strict `tsc --noEmit --strict` compilation check on emitted React components.
  - Hard-fail missing explicit references; `UNVERIFIED` verdict when no reference is given (never `READY WITH SUBSTITUTIONS`).
  - Dimension mismatch (`sizeMismatch`, `aspectDelta`) and foreground-cropped region comparison (no silent `fit: 'fill'` stretching).
  - Stationary-build gate against animated video references, real 350ms `prefers-reduced-motion` stability check, clock-frozen 5-point pointer sweeps, and ARIA keyboard control checks.
  - Fixed `autotune.mjs` to preserve captured shaders & measured constants, match aspect ratio & backdrop, use stratified LHS, and strictly reject regressions.
  - Hardened `improve.mjs` bounded emit → verify → fix loop with isolated staging, best-snapshot rollback, and atomic promotion.
- **Shader Kernels & Secondary Targets (`lib/shader-kernels.mjs`, `emit.mjs`)**:
  - Fixed `liquid-metal` finite-difference dome bevel normal cancellation and `sdSquircleBox` `pow(0.0, n)` safety.
  - Fixed SkSL, Metal (`struct UuiParams` + vector-scalar `max`), Flutter (`floatOffset` bindings + shader disposal), and WGSL transpilation defects; fixed Vue/Svelte uniform bindings and per-frame canvas reallocation; honestly labeled secondary targets as Experimental source-generated only (not runtime-verified).

### Security & Hygiene

- Upgraded `sharp` to `^0.35.6` (**0 `npm audit` vulnerabilities**) and aligned `engines.node` to `>=20.9.0`.
- Added strict HTML/CSS/script-JSON escaping across all emitters and preview shells, backed by an XSS regression fixture.
- Fixed sibling-directory path traversal and symlink escapes in `lib/static-server.mjs` and shader file loading in `emit.mjs`.
- Added `SECURITY.md`, GitHub Issue Forms, hardened CI workflow (`npm ci`, `npm audit --audit-level=high`, caching), and cleaned machine-local paths from tracked docs.

### Benchmarks & Tests

- Upgraded `npm test` to 8 regression suites covering unit, improve.mjs integrity, preview consistency, video/motion, semantic reconstruction, customization/export/ZIP, verifier false positives, and E2E/negative gates (all passing).
- Reproducible 34-case controlled benchmark (`npm run benchmark`, `benchmarks/BENCHMARK.md`) — **24 local web examples, 6 generated clips, and 4 negative/security gates**: **26 / 30 (86.7%)** first-pass unassisted passing (**14 `READY` (46.7%)**, **12 `READY WITH SUBSTITUTIONS` (40.0%)**, **4 `NOT READY` (13.3%)**), **30 / 30** strict TypeScript compile, **30 / 30** zero runtime errors, **8 / 8** keyboard controls, **30 / 30** reduced-motion pass, **6 / 6** HTML ESM subset, **4 / 4** negative/security gates passed. These are controlled fixtures, not a guarantee on arbitrary external sites; an independent 30-case unseen evaluation suite shows lower first-pass accuracy (~60%–70%) that benefits from agent refinement.

## [2.0.0] — 2026-12-23

- Initial Local Inverse-Graphics Compiler release with Component IR v2.0, in-browser WebGL2 autotuning, 8-target emission, GPU render-graph tracing, video optical-flow/warp analysis, and zone diagnostics.

## [1.0.0] — 2026-12-18

- Initial release of the `unmake-ui` agent skill.
