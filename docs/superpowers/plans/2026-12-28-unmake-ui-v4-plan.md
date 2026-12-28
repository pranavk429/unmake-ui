# `unmake-ui` v4.0 Implementation Plan

**Goal:** Rebuild `unmake-ui` from a bloated 36,658-line rigid template compiler into a blazing-fast (~3,500-line) Surgical Forensics + AI Craft + Full-Bleed Live Studio engine.

**Architecture:** Warm persistent Chromium daemon (`connectOverCDP` + isolated contexts), zero-sleep CDP URL extraction (`DOMSnapshot` + `CSS.getMatchedStylesForNode` + `CSS.forcePseudoState` + `.woff2` font harvest + multi-pass WebGL/WebGPU DAG + Set-of-Mark scout), semantic video beat segmentation + annotated filmstrip + 2× detail crops, full-bleed `100vw×100vh` live studio (`preview.mjs` with `esbuild` watch, SSE hot-reload, AST prop inspector, live Compare overlays), 1.5s zero-IPC GPU parameter locker (`autotune.mjs`), fast perceptual + 60fps verifier (`verify.mjs`), and on-demand clean exporter (`export.mjs`).

**Tech Stack:** Node.js >=20.9 ESM, Playwright Core (CDP), esbuild, sharp, pixelmatch, React 19, TypeScript 5.8, Python 3.9+ (NumPy, SciPy, Pillow), FFmpeg/ffprobe.

---

## Task Breakdown (TDD — Write Failing Test First for Every Module)

### Task 1: Warm Persistent Browser Daemon (`lib/browser.mjs`)
- **Files:** `scripts/lib/browser.mjs`, `scripts/test/browser-daemon.test.mjs`
- **Behavior:** `acquireBrowserContext({ viewport, colorScheme, ephemeral })` attaches to warm 127.0.0.1 Chromium daemon in <150ms (launching detached daemon + 10-min idle watchdog on first call), opens isolated `BrowserContext`, cleans up context on `release()`, supports `UNMAKE_NO_DAEMON=1`, plus `shutdownDaemon()`.

### Task 2: Perceptual Visual Diff Engine (`lib/perceptual.mjs`) & TypeScript Prop Parser (`lib/prop-parser.mjs`)
- **Files:** `scripts/lib/perceptual.mjs`, `scripts/lib/prop-parser.mjs`, `scripts/test/core-libs.test.mjs`
- **Behavior:**
  - `perceptual.mjs`: Computes OKLab color delta, Sobel edge alignment, Silhouette IoU, foreground/background/rim zone MAE, overall `matchScore` (0–100), ranked plain-English fix list (<=5 items), and renders `comparison.png` (Ref | Build | Heatmap).
  - `prop-parser.mjs`: Parses `export interface <Name>Props` + JSDoc + component destructured defaults from real `.tsx` files into structured studio controls (`string | number | boolean | color | enum`).

### Task 3: Smart Targeter & Zero-Sleep CDP URL Extractor (`capture-url.mjs`)
- **Files:** `scripts/capture-url.mjs`, `scripts/test/capture-url.test.mjs`
- **Behavior:**
  - Scout mode scores semantic landmarks/canvas/interactive regions, renders Set-of-Mark `scout.png` + `scout.json`, auto-locks on clear `--hint`, or returns `status: "NEEDS_TARGET"` on bare/ambiguous pages.
  - Extraction mode uses `DOMSnapshot.captureSnapshot`, `CSS.getMatchedStylesForNode`, 0ms `CSS.forcePseudoState` (`:hover`, `:active`, `:focus-visible`), `DOMDebugger.getEventListeners`, `.woff2` font + asset harvest (`fonts.css`), and target-scoped multi-pass WebGL1/2/WebGPU DAG + uniform causality tagging (`time | pointer | resolution | scroll | constant`) + `debloatGlsl()`.
  - Zero blind `sleep()` chains; SSRF protection preserved.

### Task 4: Semantic Video/GIF Inverse Forensics (`analyze-video.py`)
- **Files:** `scripts/analyze-video.py`, `scripts/test/analyze-video.test.mjs`
- **Behavior:**
  - Single streaming FFmpeg decode (<=480px analysis pass, <=180 frames) + VFR-safe `ffprobe` timestamps.
  - Temporal energy & optical-flow change-point detection selects 4–8 semantic beats (`Rest`, `Onset`, `PeakVelocity`, `Apex`, `Overshoot`, `Settle`).
  - Extracts native-resolution beat frames, generates annotated `contact-sheet.png` + 2× magnified `detail-crops.png`.
  - Computes OKLCH/Hex ramps, BIC-ranked spring/bezier/linear/periodic fit with `r2`, 2D FFT pitch, and advisory mechanism signals into `.uui/forensics.json`.

### Task 5: Full-Bleed Live Preview Studio (`preview.mjs`)
- **Files:** `scripts/preview.mjs`, `scripts/test/preview-studio.test.mjs`
- **Behavior:**
  - In-memory `esbuild` watcher + SSE live hot-reload (~40ms rebuild).
  - Full-bleed `100vw×100vh` unclipped stage (`overflow: auto; display: grid` + `margin: auto`, zero flex negative-scroll clipping), framing modes (`Fit`, `100%`, `Desktop`, `Mobile`), auto-dimming floating glass pill (Backdrop, Live Side-by-Side / Split-Wipe / 50% Onion-Skin Compare, collapsed real-prop Tweaks drawer, live FPS badge, hidden Export drawer), and `?bare=1` clean mount.

### Task 6: Fast Verifier (`verify.mjs`), Live GPU Autotuner (`autotune.mjs`), Inspector (`inspect.mjs`), & Exporter (`export.mjs`)
- **Files:** `scripts/verify.mjs`, `scripts/autotune.mjs`, `scripts/inspect.mjs`, `scripts/export.mjs`, `scripts/test/verify-autotune-export.test.mjs`
- **Behavior:**
  - `verify.mjs`: Warm daemon, 40ms esbuild check, 0 console/network errors, 24-frame live FPS audit, real hover/click/keyboard + reduced-motion audit, `perceptual.mjs` zone diff & `comparison.png`, `--strict` runs full `tsc`.
  - `autotune.mjs`: Live-only zero-IPC GPU parameter locker (150+ evals in ~1.5s, 4-term OKLab+SSIM+Sobel+IoU loss, strict monotonicity).
  - `inspect.mjs`: Compact `<=80`-line slices (`summary`, `styles`, `states`, `shaders`, `motion`, `diff`, `scout`).
  - `export.mjs`: Strict `tsc --noEmit --strict` gate, outputs clean standalone component (zero studio chrome), optional atomic `component.zip`.

### Task 7: Delete v3 Bloat, Update `SKILL.md`, References, `doctor.mjs`, & `package.json`
- **Files:** Delete `emit.mjs`, `improve.mjs`, `lib/ir.mjs`, `lib/shader-kernels.mjs`, `lib/preview-workbench.mjs`, `lib/style-utils.mjs`, `lib/static-server.mjs`, `lib/image.mjs`, legacy v3 tests; update `SKILL.md` (<130 lines), add `references/gpu-performance.md`, update `references/export-formats.md`, `doctor.mjs`, `package.json`, `scripts/package.json`.

### Task 8: Full Test Suite, Real-World Smoke Benchmarks, & Global Skill Sync
- Run `npm run validate:skill` and `npm test`.
- Run real-world smoke tests (live WebGL shader fixture + interactive DOM fixture + real `~/unmake-collectui-3d/summon-shockwave.mp4` video), recording exact timings and scores.
- Sync `skills/unmake-ui/` to `/Users/pranav1296/.gemini/config/skills/unmake-ui` and `/Users/pranav1296/.agents/skills/unmake-ui` (which backs `~/.claude/skills/unmake-ui`), and verify `doctor.mjs` passes.
