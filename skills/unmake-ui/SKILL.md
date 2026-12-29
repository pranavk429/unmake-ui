---
name: unmake-ui
description: >
  Reverse-engineer any UI component, interaction, micro-animation, or optical/WebGL shader effect
  from a live public URL or a video/GIF recording into a fast, 60fps, truly interactive component
  with an instant full-bleed live preview studio and clean plug-and-play code export on demand. Use
  whenever the user shares a website URL or UI recording (.mp4, .mov, .webm, .gif) and asks to
  recreate, clone, extract, inspect, match, or customize a button, toggle, tab bar, menu, card,
  footer, spring animation, SVG glass filter, Liquid Glass, Liquid Metal, chrome, foil, or shader.
  Runs locally via warm Chromium CDP, esbuild, and FFmpeg/NumPy/SciPy with zero external API keys.
  Do NOT use to bypass logins, paywalls, or CAPTCHAs, or for routine refactoring of local codebases.
metadata:
  author: Pranav (@pranavk429)
  repository: https://github.com/pranavk429/unmake-ui
  version: "4.1.0"
  license: MIT
---

# unmake-ui v4.1 — Surgical Forensics + AI Craft + Live Studio

Reverse-engineer any UI component from a **live URL** or **video/GIF** into a smooth, 60fps, genuinely interactive component — delivering an **instant full-bleed live preview first**, live tweaking second, and clean plug-and-play code on demand.

## Core Laws

1. **Measure first, craft directly — never use rigid templates.** Extract exact browser/video truth in ~2s, then author clean, bespoke, readable component code (`<=400` lines).
2. **Interaction-first, never a dead video scrubber.** Every component must respond naturally to real pointer hover, press, drag, toggle, and keyboard events. Even for video inputs, infer the real user trigger and wire physical state/spring response. Keep `time?: number` strictly as a passive override for verification.
3. **60fps guaranteed on every shader/canvas.** Bake warmup-gated integer DPR scaling, `IntersectionObserver` + `visibilitychange` auto-pause, zero per-frame React re-renders, and compile-once shaders into every GPU component.
4. **Retina-sharp output — zero fractional blur.** Lock canvases to integer native DPR (`2` or `1`), keep crisp text/icons/1px borders in DOM/SVG over optical `<canvas>`, use `fwidth(d)` SDF AA, and never wrap UI in fractional `transform: scale()` (read `references/gpu-performance.md`).
5. **Preview-First UX — zero code dumps upfront.** Show the live interactive studio link first in 4 crisp plain-English lines. Hand over clean standalone code only when the user asks to export or integrate.

## Setup

`SCRIPTS` is `scripts/` next to this `SKILL.md`. Install once if `node_modules` is missing:

```bash
npm ci --prefix "$SCRIPTS"
node "$SCRIPTS/doctor.mjs"
```

Run commands from the target workspace root so artifacts stay organized in `.uui/`.

## Phase 1 — Extract (~2s), Craft, Polish & Show Live Preview

### Step 1: Fast Surgical Extraction

| Input | Command | Notes |
|---|---|---|
| **Live URL** | `node "$SCRIPTS/capture-url.mjs" "<url>" --hint "<plain description>"` | Pass `--selector "<css>"` if known, or `--allow-local` only for local dev servers. If `NEEDS_TARGET` is printed, view `.uui/url/scout.png` and either lock onto `#N` immediately or ask the user which `#N` they want. |
| **Video / GIF** | `python3 "$SCRIPTS/analyze-video.py" "<path/to/clip.mp4\|gif>"` | Extracts semantic state beats (`Rest -> Onset -> Peak -> Apex -> Settle`), annotated `contact-sheet.png`, 1:1 lossless `detail-crops.png`, and motion/color math. |

Never capture pages behind logins, paywalls, or CAPTCHAs.

### Step 2: Inspect Compact Slices & Visual Reference

Pull compact `<=80`-line slices instead of raw JSON/HTML:

```bash
node "$SCRIPTS/inspect.mjs" summary
```

Pull only what matches the component: `styles`, `states` (0ms `:hover`/`:active`/`:focus-visible` diffs), `shaders` (multi-pass DAG + uniform causality), or `motion` (video beats + fitted spring/bezier curve). View `.uui/url/component.png` (or `.uui/video/contact-sheet.png` + `detail-crops.png`).

Load a specialist craft guide ONLY when relevant:
- Liquid Glass (SDF refraction, RGB dispersion, SVG `feDisplacementMap`): [references/liquid-glass.md](references/liquid-glass.md)
- Liquid Metal, Chrome & Holographic Foil: [references/liquid-metal.md](references/liquid-metal.md)
- Springs, Bezier Curves, Pointer Physics & Reduced Motion: [references/motion-and-physics.md](references/motion-and-physics.md)
- 60fps Adaptive DPR & GPU Budgets: [references/gpu-performance.md](references/gpu-performance.md)
- Other export targets (HTML, Framer, Vue, Svelte, SwiftUI, RN-Skia, Flutter): [references/export-formats.md](references/export-formats.md)

### Step 3: Craft the Real Component

Write `./output/<Name>.tsx` + `./output/<Name>.css` (or plain HTML/CSS/JS if requested):
- Put `data-uui-target` on the component root.
- Export a clean `export interface <Name>Props` with JSDoc comments and destructured defaults — `preview.mjs` parses these live from TypeScript AST to power the Studio's Tweaks drawer automatically.
- Use captured `.clean.glsl` shaders and uniform causality verbatim when URL GPU passes exist; never fake real refraction or liquid metal with flat CSS gradients.
- Respect `prefers-reduced-motion: reduce` and avoid external hotlinks (serve captured fonts/textures locally).

### Step 4: Optional 1.5s GPU Parameter Lock & Fast Reality-Check

- **For custom WebGL/Canvas optical effects**, lock exact numeric constants in ~1.5s (0 LLM tokens) instead of eyeballing:
  ```bash
  node "$SCRIPTS/autotune.mjs" --dir ./output --ref .uui/video --tune "bevelWidth:0.05:0.25:0.12,exposure:0.7:1.5:1.0"
  ```
- **Run fast ~2s verification** (checks 0 errors, live 60fps, real interaction, reduced motion, and perceptual zone match):
  ```bash
  node "$SCRIPTS/verify.mjs" --dir ./output --ref .uui/url    # or --ref .uui/video
  node "$SCRIPTS/inspect.mjs" diff
  ```
  Cap visual polish loops at **2 iterations**.

### Step 5: Launch Full-Bleed Live Studio & Reply Concisely

Start the live hot-reloading Studio server in the background:

```bash
node "$SCRIPTS/preview.mjs" ./output --ref .uui/url --port 4173
```

Reply in **4 short plain-English lines** (do NOT dump component source code unless the user asks):
1. **Live Preview:** clickable `http://127.0.0.1:4173/` link (mention the floating bottom pill for Fit/100%/Compare/Tweaks).
2. **How to Play With It:** 1 sentence describing the real interactions (hover, click, drag, keyboard).
3. **Quality Check:** perceptual match %, live FPS, and any honest difference (e.g. font fallback or unseen states in a video).
4. **Next Step:** *"Play with it and tell me anything to tweak — or say 'export' whenever you want clean plug-and-play code."*

## Phase 2 — Live Co-Creation

When the user asks for changes (*"make the hover snappier"*, *"change accent to gold"*), edit `./output/<Name>.tsx` / `<Name>.css` directly — `preview.mjs` rebuilds in ~40ms and hot-reloads their open tab live.

## Phase 3 — Clean Plug-and-Play Export (On Demand)

When the user asks for the code or wants to integrate it into their project:
1. If inside an existing repo, run `node "$SCRIPTS/detect-project.mjs"` so exported code matches their stack.
2. Run the clean exporter (enforces strict `tsc --noEmit --strict`, strips all preview/studio chrome, optional `--zip`):
   ```bash
   node "$SCRIPTS/export.mjs" --dir ./output --out ./export --zip
   ```
3. Deliver clickable links to the clean files (and `component.zip` if requested). For non-React targets, cleanly translate the verified component using [references/export-formats.md](references/export-formats.md).
