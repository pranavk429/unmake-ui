# `unmake-ui` v4.0 Design Specification — Surgical Forensics + AI Craft + Live Studio

**Date:** 2026-12-28
**Author:** Pranav (@pranavk429) & Antigravity
**Repository:** `/Users/pranav1296/unmake-ui`
**Status:** Draft for User Review

---

## 1. Problem Statement & Root Causes (Why v3 Regressed)

Between v1.0 (~2,800 lines) and v3.0 (36,658 lines), `unmake-ui` degraded across quality, speed, interactivity, and preview usability due to six architectural failures:

1. **Rigid template compilation replaced AI craftsmanship:** A 10,732-line `emit.mjs` + 1,888-line `ir.mjs` + 1,418-line `shader-kernels.mjs` forced every component into narrow JSON archetypes (`tabs`, `toggle`, `kinetic-dom`, `liquid-metal`), misclassifying rich 3D/shader components and forcing agents to fight boilerplate.
2. **Severe wall-clock latency (2.5–5+ min/component):** Cold-booting Chromium 3–4× per run, 37 hardcoded `sleep()` calls in `capture-url.mjs`, 77 hardcoded `sleep()` calls + repeated `tsc` cold starts in `verify.mjs`, and multi-iteration temp-dir loops in `improve.mjs`.
3. **Broken preview navigation:** `preview-workbench.mjs` used unsafe flexbox centering (`align-items: center; justify-content: center; overflow: auto`) inside a grid crushed by a permanent 340px right sidebar and double scroll containers, clipping larger components into unreachable negative scroll space.
4. **Dead / non-interactive components:** Heavy grading on paused synthetic `window.renderAt(t)` frames pushed components to behave like video scrubbers instead of living interactive UI controls.
5. **GPU lag & frame drops:** Unthrottled full-Retina DPR shader loops with no adaptive resolution scaling, no offscreen pausing, and React state re-renders tangled with `requestAnimationFrame`.
6. **Backward user experience:** Dumping walls of code and `meanMAE` diagnostics before letting the user play with a smooth, full-bleed live preview.

---

## 2. Goals & Non-Goals

### Goals
- **Literal pixel-level visual fidelity** on live URLs (via lossless CDP authored styles, zero-sleep pseudo-states, exact `.woff2` fonts, and multi-pass WebGL/WebGPU graphs) and **industry-best fidelity** on videos/GIFs (via semantic state segmentation, 2× detail crops, hard optical/motion math, and 1.5s zero-IPC GPU parameter locking).
- **10×–15× speedup:** End-to-end extraction → first interactive preview in **~15–35 seconds** (extraction ~1.5–2.5s, verify ~1.5–2.5s, preview reload ~40ms).
- **Interaction-first, 60fps-guaranteed components:** Real pointer/click/drag/keyboard state machines, adaptive DPR resolution scaling, offscreen pausing, zero per-frame React re-renders.
- **Preview-first UX:** Frameless full-bleed `100vw × 100vh` live studio with floating glass controls, zero clipping bugs, real-prop auto-discovery, live Side-by-Side / Split-Wipe / Onion-Skin compare, and clean plug-and-play export *on demand*.
- **90% codebase reduction:** ~3,500 lines of focused, well-tested modules instead of 36,658 lines of sprawling templates.

### Non-Goals
- Bypassing logins, paywalls, or CAPTCHAs (strictly forbidden; SSRF private-IP protections remain enforced by default).
- Maintaining mechanical 8-framework compiler templates (Vue/Svelte/Framer/SwiftUI/RN-Skia/Flutter are produced on-demand via clean AI translation from the verified component + craft reference, not 3,500 lines of brittle string templates).
- Replicating entire multi-page websites (use `unmake-web` for full-site reconstruction).

---

## 3. System Architecture & File Boundaries

```text
skills/unmake-ui/
├── SKILL.md                        # (~110 lines) Preview-first 3-phase workflow & craft rules
├── agents/openai.yaml              # Metadata
├── references/
│   ├── liquid-glass.md             # Kept — SDF refraction, dispersion, SVG feDisplacementMap
│   ├── liquid-metal.md             # Kept — heightfields, studio bands, iridescence, ripples
│   ├── motion-and-physics.md       # Kept — springs, beziers, pointer physics, reduced motion
│   ├── gpu-performance.md          # NEW — adaptive DPR, IntersectionObserver pause, zero-recompile
│   └── export-targets.md           # Slimmed — clean on-demand target conventions
└── scripts/
    ├── package.json                # Node >=20.9, playwright-core, esbuild, sharp, pixelmatch, react, typescript
    ├── doctor.mjs                  # Kept (slimmed) — environment check
    ├── detect-project.mjs          # Kept — detects host repo stack on export
    ├── capture-url.mjs             # REWRITTEN (~700 lines) — Scout Set-of-Mark + Zero-Sleep CDP + Multi-Pass GPU
    ├── analyze-video.py            # REWRITTEN (~650 lines) — Semantic State Beats + Strip + 2x Crops + Motion Math
    ├── preview.mjs                 # NEW (~450 lines) — Full-Bleed Live Studio + esbuild Watch + AST Prop Inspector
    ├── verify.mjs                  # REWRITTEN (~400 lines) — Warm-Daemon Perceptual Diff + 60fps & Interaction Audit
    ├── autotune.mjs                # SLIMMED (~350 lines) — Live Zero-IPC GPU Parameter Locker (OKLab+SSIM+Sobel+IoU)
    ├── inspect.mjs                 # SLIMMED (~250 lines) — Compact <=80-line forensic slices
    ├── export.mjs                  # NEW (~180 lines) — Clean standalone bundler + strict tsc gate + optional ZIP
    ├── lib/
    │   ├── browser.mjs             # UPGRADED — Warm Persistent Browser Daemon (connectOverCDP + idle auto-exit)
    │   ├── common.mjs              # Kept — SSRF guards, containment checks, JSON/arg helpers
    │   ├── glsl-debloat.mjs        # Kept — Three.js / uber-shader dead-branch stripper
    │   ├── perceptual.mjs          # NEW (~280 lines) — OKLab, Sobel edge, Silhouette IoU, zone heatmap, contact sheet
    │   └── prop-parser.mjs         # NEW (~160 lines) — Lightweight TypeScript Props + JSDoc extractor for Studio Tweaks
    └── test/
        ├── browser-daemon.test.mjs
        ├── capture-url.test.mjs
        ├── analyze-video.test.mjs
        ├── preview-studio.test.mjs
        ├── verify-and-autotune.test.mjs
        └── export-and-security.test.mjs
```

### Files Explicitly Deleted from v3
- `scripts/emit.mjs` (10,732 lines)
- `scripts/improve.mjs` (1,403 lines)
- `scripts/lib/ir.mjs` (1,888 lines)
- `scripts/lib/shader-kernels.mjs` (1,418 lines)
- `scripts/lib/preview-workbench.mjs` (1,930 lines)
- `scripts/lib/style-utils.mjs` (2,097 lines — replaced by focused CDP extraction inside `capture-url.mjs`)
- `scripts/lib/static-server.mjs` (476 lines — consolidated into `preview.mjs`)
- `scripts/lib/image.mjs` (710 lines — replaced by cleaner `lib/perceptual.mjs`)
- `references/shader-archetypes.md`, `references/universal-reconstruction.md`, `references/verification.md` (consolidated into lean `SKILL.md` + `gpu-performance.md`)

---

## 4. Detailed Subsystem Designs

### 4.1 Warm Persistent Browser Daemon (`scripts/lib/browser.mjs`)
- **Interface:**
  - `acquireBrowserContext({ viewport, colorScheme, ephemeral = false }) -> Promise<{ context, page, release }>`
  - `shutdownDaemon() -> Promise<void>`
- **Mechanism:**
  - Stores daemon state in `<tmpdir>/unmake-ui-daemon-<uid>.json` (`{ port, wsEndpoint, pid, lastUsedAt }`).
  - On `acquireBrowserContext`: probes `http://127.0.0.1:<port>/json/version` (250ms timeout). If alive, connects via `chromium.connectOverCDP(wsEndpoint)` (~30ms).
  - If absent or dead, launches a detached Chromium daemon bound strictly to `127.0.0.1` on an ephemeral free port (`--remote-debugging-port=<port> --headless=new --user-data-dir=<isolated-tmp>`) alongside a lightweight watchdog that terminates the daemon after **10 minutes** of zero active contexts.
  - Every caller gets a **brand-new isolated `BrowserContext`**; `release()` closes the context and disconnects Playwright without killing the daemon.
  - Setting `UNMAKE_NO_DAEMON=1` or `ephemeral: true` falls back to isolated `chromium.launch()` (used in CI and single-shot tests).

### 4.2 Smart Targeter & Lossless URL Forensics (`scripts/capture-url.mjs`)
- **CLI:**
  ```bash
  node capture-url.mjs "<url>" [--selector "<css>"] [--hint "<plain English description>"] [--scout] [--viewport 1440x900] [--theme dark|light] [--allow-local] [--out .uui/url]
  ```
- **Stage A — Auto-Lock + Set-of-Mark Scout:**
  - Navigation waits for `domcontentloaded` + `document.fonts.ready` + 2 `requestAnimationFrame` ticks + short settle cap (`<= 600ms`, zero blind `sleep(1200)`).
  - If `--selector` is provided: locks directly onto that element (fails fast with clear message if 0 matches).
  - If `--selector` is omitted: runs the **Scout Pass** in a single `page.evaluate()` scoring candidate elements (`footer`, `nav`, `header`, `canvas`, `[role]`, interactive cards/buttons, SVG-filter hosts, active WAAPI targets; excluding `<24×24px` noise and `>85%` full-page non-canvas wrappers).
  - If `--hint` is provided and the top candidate beats #2 by `>= 1.8×` score (e.g., `--hint "glowing footer"` matches `<footer>` with WebGL canvas), **Auto-Locks** immediately in the same browser session.
  - Otherwise (bare URL or ambiguous multi-component page): renders numbered Set-of-Mark boxes (`#1..#12`) onto `.uui/url/scout.png`, writes `.uui/url/scout.json`, prints compact candidate table, and exits with code `0` and `status: "NEEDS_TARGET"`.
- **Stage B — Lossless Zero-Sleep Extraction (Single CDP Session):**
  1. `DOMSnapshot.captureSnapshot` (computed styles, layout rects, paint order).
  2. `CSS.getMatchedStylesForNode` on root + up to 24 semantic descendants (authored rules, custom properties `--*`, `@keyframes`, `::before`/`::after`, gradients, shadows, backdrop filters).
  3. `CSS.forcePseudoState` for `['hover']`, `['active']`, `['focus-visible']` — synchronous C++ style engine lock with **0ms sleep**, recording only changed CSS properties per state and snapping `states/hover.png` & `states/active.png` after 1 rAF.
  4. `DOMDebugger.getEventListeners` on interactive nodes (event type + compact snippet).
  5. **Font & Asset Harvest (`Network.getResponseBody` / `Page.getResourceContent`):** Downloads exact `.woff2` files used by the target subtree into `.uui/url/assets/fonts/` with a local `fonts.css` (`@font-face` rules rewritten to relative local paths), plus local copies of referenced images/SVGs.
  6. **Multi-Pass WebGL1/2 & WebGPU Capture:** Pre-load hook scoped strictly to `<canvas>` elements overlapping the target rect:
     - Captures full single-frame **Draw-Call DAG** (`passes[]`: vertex/fragment shader sources, FBO bindings, blend states, vertex/primitive topology, bound textures saved to `.uui/url/assets/textures/`).
     - Runs `debloatGlsl()` to write readable `shaders/*.clean.glsl`.
     - **Uniform Causality Profiling:** Snapshots uniform values on frame `N`, frame `N+1`, and after 1 synthetic pointer move across the canvas (rAF-driven, zero sleeps) to tag each uniform as `time | pointer | resolution | scroll | constant`.
  7. Outputs clean `.uui/forensics.json` (`<25 KB`), `.uui/url/component.png`, and `.uui/url/context.png`.

### 4.3 Semantic Video/GIF Inverse Forensics (`scripts/analyze-video.py`)
- **CLI:**
  ```bash
  python3 analyze-video.py "<clip.mp4|mov|webm|gif>" [--roi x,y,w,h] [--max-beats 8] [--out .uui/video]
  ```
- **Zero-Blunder Pipeline (~1.5–2.5s):**
  1. `ffprobe` extracts exact VFR timestamps, dimensions, rotation, and duration.
  2. Streaming `ffmpeg` raw-RGB pipe decodes up to 180 analysis frames scaled to `<=480px` max side.
  3. **Temporal State Change-Point Detection:** Computes frame-to-frame motion energy and block optical-flow magnitude to automatically select 4–8 semantic beats (`Rest`, `Onset`, `PeakVelocity`, `Apex`, `Overshoot`, `Settle`).
  4. Extracts **native-resolution** PNGs for only those semantic beats into `.uui/video/frames/`.
  5. Renders two vision-optimized images:
     - `.uui/video/contact-sheet.png` — clean grid of the semantic beats annotated with exact timestamp (`t=0.42s`), phase label, and dimensions.
     - `.uui/video/detail-crops.png` — 2× magnified crops of the highest-gradient edge/specular/text/bevel regions from the apex frame.
  6. Computes hard math into `.uui/forensics.json`:
     - OKLCH + Hex color ramps (background, foreground dominant palette, edge/rim highlights).
     - Foreground bounding box trajectory + BIC-ranked curve fit (`spring(stiffness, damping)`, `cubic-bezier(x1,y1,x2,y2)`, `linear`, or `periodic`) with honest `r2` confidence.
     - 2D FFT spatial pitch & loop period detection.
     - Advisory signal flags (`hasOpticalWarp`, `hasSpecularBands`, `hasRadialWave`, `isLooping`) — **never** forcing a rigid code template.

### 4.4 Full-Bleed Live Preview Studio (`scripts/preview.mjs`)
- **CLI:**
  ```bash
  node preview.mjs <dir> [--entry <Component.tsx|index.html>] [--ref .uui/url|.uui/video] [--port 0]
  ```
- **Key Features:**
  - **In-memory `esbuild` watcher + SSE Hot-Reload (~40ms):** Bundles the user's real component + CSS directly with React 19 (zero external CDNs, ~25 KB studio shell instead of 1.2 MB workbench). Watches `.tsx`/`.ts`/`.css` files and hot-reloads connected browser tabs automatically.
  - **Live AST Prop Auto-Discovery (`lib/prop-parser.mjs`):** Parses `export interface <Name>Props` (types, JSDoc comments, union literals) and component destructured defaults directly from the real `.tsx` source on every rebuild — sliders, color pickers, booleans, selects, and text inputs in the Tweaks drawer **always** match the real component.
  - **Zero-Clipping Full-Bleed Canvas (`100vw × 100vh`):**
    - Outer stage uses `overflow: auto; display: grid;` with `margin: auto` on the inner mount wrapper (eliminates the CSS flexbox negative-scroll clipping bug completely).
    - Framing modes: `Fit` (CSS transform scale-to-fit with crisp hit-testing when component exceeds viewport), `100%` (native 1:1 pixels), `Desktop (1440)`, `Mobile (390)`.
  - **Floating Glass Pill (Bottom-Center, auto-dims to 35% opacity during active interaction):**
    - **Backdrop:** Captured Original / Dark (`#09090b`) / Light (`#f8fafc`) / Checkerboard
    - **Compare:** Off / **Side-by-Side** / **Split Wipe Slider** / **50% Onion-Skin** against `.uui/url/component.png` or `.uui/video/frames/` (selectable beat!)
    - **Tweaks Drawer** (floating glass panel, **collapsed by default**)
    - **Live FPS Counter** (`60 fps`)
    - **Export Drawer** (hidden until clicked — Copy TSX / Copy CSS / Copy Usage / Download clean `component.zip`)
  - **Clean Bare Stage (`?bare=1`):** Renders ONLY `[data-uui-target]` on the captured backdrop with zero studio chrome for `verify.mjs` and `autotune.mjs`.

### 4.5 Zero-IPC In-Browser GPU Parameter Locker (`scripts/autotune.mjs`)
- **CLI:**
  ```bash
  node autotune.mjs --dir ./output --ref .uui/video --tune "bevelWidth:0.05:0.25:0.12,exposure:0.8:1.5:1.1,rippleFreq:2:12:6"
  ```
- Uses the Warm Browser Daemon + `?bare=1` stage.
- Runs 120–180 evaluations inside a single `page.evaluate()` (~1.5s, 0 IPC per step) using **Stratified Latin Hypercube Sampling + Coordinate/Nelder-Mead polish** against a 4-term perceptual loss (`0.35 OKLab L1 + 0.25 (1 - SSIM) + 0.25 Sobel Edge L1 + 0.15 Silhouette IoU`).
- Evaluates the exact unclamped initial values first and **only** recommends changes that strictly beat baseline; prints compact JSON diff of old vs locked values.

### 4.6 Fast Perceptual & Reality Verifier (`scripts/verify.mjs`)
- **CLI:**
  ```bash
  node verify.mjs --dir ./output --ref .uui/url [--strict] [--out .uui/verify]
  ```
- **Single-Pass ~2s Verification (Warm Browser Daemon):**
  1. Bundles via `esbuild` (~40ms) — catches syntax/import errors immediately. (Full `tsc --noEmit --strict` runs only when `--strict` is passed or during `export.mjs`.)
  2. Loads `?bare=1` on a fresh isolated context: asserts `0` console errors, `0` uncaught exceptions, `0` external network requests.
  3. **Live 60fps Audit:** Measures 24 frames of active rendering (`requestAnimationFrame` delta times) → reports `medianFps` and `p95FrameMs`; flags frame drops (`medianFps < 45` or `p95FrameMs > 28ms`).
  4. **Real Interactivity Audit:** Runs real mouse hover, pointer sweep, click, and keyboard focus/Enter/Space → asserts measurable state or visual response (DOM/ARIA delta or canvas diff > 0). Also verifies `prefers-reduced-motion: reduce` freezes continuous loops cleanly.
  5. **Decomposed Perceptual Comparison (`lib/perceptual.mjs`):** Computes `matchScore` (0–100%), `oklabDelta`, `edgeAlignment`, `silhouetteIoU`, and zone-level MAE (`background`, `surface`, `rim/border`) across reference image or semantic video beats. Generates `.uui/verify/comparison.png` (Reference | Build | Perceptual Diff Heatmap) and at most 5 ranked plain-English fix suggestions.

### 4.7 On-Demand Clean Exporter (`scripts/export.mjs`)
- **CLI:**
  ```bash
  node export.mjs --dir ./output [--zip] [--out ./export]
  ```
- Runs strict `tsc --noEmit --strict` on the component `.tsx`.
- Copies ONLY the clean standalone component files (`<Name>.tsx`, `<Name>.css`, local assets if any, minimal `README.md`), stripping all preview/studio artifacts.
- Optionally creates an atomic `component.zip` when `--zip` is passed.

### 4.8 Conversational Workflow (`SKILL.md` — Preview First, Zero Code Dump)
1. **Extract (~2s):** Run `capture-url.mjs` (with `--hint` from user's words) or `analyze-video.py`. If `NEEDS_TARGET`, inspect `scout.png` or ask user to pick `#N`.
2. **Inspect (~0.2s):** Read `inspect.mjs summary` + view `component.png` (or `contact-sheet.png` + `detail-crops.png`). Load *only* the matching craft reference (`liquid-glass.md`, `liquid-metal.md`, `motion-and-physics.md`, or `gpu-performance.md`).
3. **Craft Directly:** Write a clean, interaction-first, 60fps-budgeted `<Name>.tsx` + `<Name>.css` (~150–400 lines) with real JSDoc-documented props.
4. **Polish & Reality-Check (~3–4s):** For optical/shader components, run 1.5s `autotune.mjs` to lock continuous parameters. Run `verify.mjs` (max 2 fix iterations).
5. **Launch Live Studio & Deliver Preview First:** Start `preview.mjs` and give the user a **4-line plain-English reply** with the clickable preview URL, how to interact with it, match/FPS badge, and an invitation to tweak or ask for clean export. **Never dump walls of code unless requested.**

---

## 5. Error Handling & Security Invariants
- **SSRF Protection:** `capture-url.mjs` blocks `localhost`, RFC1918 private ranges, link-local metadata IPs, and non-HTTP(S) schemes unless `--allow-local` is explicitly passed.
- **Path Containment:** Every asset/font/shader write and static server read validates resolved `realpath` containment inside its workspace directory.
- **No Auth/CAPTCHA Bypass:** Scripts detect login walls / Cloudflare / CAPTCHA challenges and stop cleanly with an honest message.
- **Zero External Hotlinks in Output:** All preview assets and fonts are served locally; `verify.mjs` fails any build making external network requests.
- **Daemon Hygiene:** Warm browser daemon binds only to `127.0.0.1`, isolates every run in a fresh `BrowserContext`, and auto-exits after 10 minutes idle.

---

## 6. Testing & Real-World Verification Strategy
1. **Unit & Integration Test Suite (`npm test`):**
   - `browser-daemon.test.mjs`: daemon startup, sub-100ms reconnect, context isolation, idle shutdown, `UNMAKE_NO_DAEMON=1` fallback.
   - `capture-url.test.mjs`: Scout Set-of-Mark + `--hint` Auto-Lock, 0ms `CSS.forcePseudoState` `:hover`/`:active` diff, `.woff2` font extraction, multi-pass WebGL FBO + uniform causality capture, SSRF blocking.
   - `analyze-video.test.mjs`: semantic state beat detection, native-res crops, annotated contact sheet, 2× detail crops, spring/bezier curve fit accuracy.
   - `preview-studio.test.mjs`: AST prop extraction from `.tsx`, zero-clipping layout verification across small (40px), medium (720px), and oversized (1440×2000px) components, live hot-reload on file edit, `?bare=1` clean mount.
   - `verify-and-autotune.test.mjs`: perceptual metric accuracy, 60fps audit, real interaction detection, reduced-motion freeze, live GPU autotuner monotonic improvement.
   - `export-and-security.test.mjs`: strict `tsc` gate, zero studio-code leakage in exported bundle, XSS sanitization, skill frontmatter validator (`npm run validate:skill`).
2. **End-to-End Real-World Smoke Benchmarks (Post-Build):**
   - Test on a real heavy multi-pass WebGL shader page + a real interactive DOM component + a real 3D motion video clip (such as `summon-shockwave.mp4`), measuring total wall-clock time, FPS, visual match, and live preview usability.
3. **Global Skill Sync:**
   - Sync updated `skills/unmake-ui/` cleanly to `/Users/pranav1296/.gemini/config/skills/unmake-ui` and `/Users/pranav1296/.claude/skills/unmake-ui` after tests pass.
