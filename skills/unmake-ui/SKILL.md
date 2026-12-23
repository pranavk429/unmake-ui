---
name: unmake-ui
description: >
  Reverse-engineer any UI component — from either a video/GIF recording OR a live public website URL —
  into clean, plug-and-play component code (React + TypeScript + Tailwind by default, plus plain
  HTML/CSS/JS, Framer Code Component with propertyControls, Vue, Svelte, SwiftUI + .metal shader,
  React Native + Skia/Reanimated, and Flutter FragmentProgram). Use whenever the user shares a UI
  recording (.mp4, .mov, .webm, .gif) or a website URL and asks to recreate, extract, or clone a
  component, shader, interaction, micro-animation, Liquid Glass lens/card/dock, Liquid Metal /
  chrome / holographic foil button or badge, fluid/aurora shader, 3D holo card, spring transition,
  3D tilt, gooey/FLIP morph, tab bar, drawer, or toggle. Runs locally with zero external API keys and
  zero ML weights via Playwright/CDP, Chromium WebGL2 inverse solving, and FFmpeg/NumPy/SciPy.
  Do NOT use to bypass logins, paywalls, or CAPTCHAs, or to refactor local codebases you already own.
metadata:
  author: Pranav (@pranavk429)
  repository: https://github.com/pranavk429/unmake-ui
  version: "2.0.0"
  license: MIT
---

# unmake-ui (v2.0 — Local Inverse-Graphics Compiler)

Reverse-engineer any UI component from a **live public URL** or a **video/GIF recording** into clean, customizable, plug-and-play code using a **deterministic local IR + GPU inverse solver + multi-target compiler** (zero external API keys, zero ML weights).

## Core Principles

- **Measure & inverse-solve before writing code.** Never eyeball spring stiffness, squircle curvature, refraction strength, RGB dispersion, studio bands, or ripple frequency. Run the extractor and local GPU `autotune.mjs` first so continuous floats are solved locally at zero LLM token cost.
- **Compile from `.uui/component.ir.json` — don't hand-write boilerplate.** Use `emit.mjs` to generate bug-free WebGL2/SVG/DOM/mobile scaffolding + `preview.html` (`window.renderAt(t, params)` pre-wired), then customize only the semantic DOM layout, props, or bespoke shader logic.
- **Fast convergence guardrails (critical for speed).**
  - **Max 3 verify-and-fix iterations.** Never spin in a 10+ turn micro-tweaking loop.
  - **Never write throwaway snap/test scripts** (`tools/snap.mjs`, `/tmp/*.mjs`, manual `http.server` daemons). Use `verify.mjs --serve ./output` and `autotune.mjs --serve ./output --tune ...` directly.
  - **Keep components concise (`<=450` lines).** Clean, readable, plug-and-play code beats bloated monoliths.
  - **For bespoke custom shaders / 3D raymarchers:** expose tunable floats in `window.renderAt(t, params)` and run `node "$SCRIPTS/autotune.mjs" --serve ./output --tune key:lo:hi,...` (~3s on GPU) instead of hand-guessing offsets/scales/lighting! For photorealistic 3D renders/smoke in video clips, cap at 3 focused passes (silhouette/centering → lighting/palette → motion) and report `READY WITH SUBSTITUTIONS` honestly.
- **Rebuild the real mechanism — never fake optical materials.**
  - **Liquid Glass**: real squircle/rounded-box SDF refraction, RGB dispersion, Fresnel rim, `smin` metaballs, or real SVG `feDisplacementMap` normal-map DOM refraction. Never plain `backdrop-filter: blur()`.
  - **Liquid Metal / Chrome / Foil**: SDF heightfield, analytical normals, high-contrast studio reflection bands, domain-warped FBM ripples, thin-film iridescence, and viscous pointer ripples. Never flat CSS gradients.
- **Keep context compact (strong- and weak-vision safe).** Query `<=80`-line slices through `inspect.mjs` (`ir`, `graph`, `style`, `shaders`, `diff`) instead of dumping raw HTML/JS/JSON.

## Setup

`SCRIPTS` is `scripts/` next to this `SKILL.md`. Run once if `node_modules` is missing:

```bash
npm install --prefix "$SCRIPTS"
node "$SCRIPTS/doctor.mjs"
```

Run all commands from the target workspace root so artifacts land in `.uui/`.

## Step 1 — Extract Forensics & Auto-Draft `.uui/component.ir.json`

| Input | Command | Artifacts |
|---|---|---|
| **Live URL** | `node "$SCRIPTS/capture-url.mjs" "<url>" --selector "<css>"` | `.uui/url/` + `.uui/component.ir.json` |
| **Video / GIF** | `python3 "$SCRIPTS/analyze-video.py" "<path/to/clip.mp4\|gif>"` | `.uui/video/` + `.uui/component.ir.json` |

For video/GIF clips with a clear clean-background frame and lens frame, pass `--warp-frames <src>,<dst>` (or `--roi x,y,w,h` / `--color r,g,b`). Default target framework is **React + TypeScript + Tailwind** unless specified.

## Step 2 — Run Zero-Token GPU Inverse Solver

Refine optical/shader floats directly against the reference pixels on the local Chromium WebGL2 GPU (~1–3s, 0 LLM tokens):

```bash
node "$SCRIPTS/autotune.mjs"
```

## Step 3 — Inspect Compact Slices (`<=80` lines each)

Always inspect the unified IR first:

```bash
node "$SCRIPTS/inspect.mjs" ir
node "$SCRIPTS/inspect.mjs" summary
```

Then pull only what matches the task:
- **URL mode:** `graph` (Render-Pass DAG + Uniform Causality Table), `style`, `shaders` (de-bloated `.clean.glsl`), `svg-filters`, `handlers`, `motion`
- **Video/GIF mode:** `material`, `motion` (phases + optical flow), `curves`, `warp`

Load only matching references:
- Liquid Glass: [references/liquid-glass.md](references/liquid-glass.md)
- Liquid Metal / Chrome / Foil: [references/liquid-metal.md](references/liquid-metal.md)
- Fluid, Aurora, 3D Holo & IR Archetypes: [references/shader-archetypes.md](references/shader-archetypes.md)
- Springs, Bezier, FLIP, Tilt & Reduced-Motion: [references/motion-and-physics.md](references/motion-and-physics.md)
- 8-Target Export Contract: [references/export-formats.md](references/export-formats.md)
- Verification & Verdicts: [references/verification.md](references/verification.md)

## Step 4 — Refine IR & Compile Plug-and-Play Component + Preview

1. Edit `.uui/component.ir.json` if needed (component `name`, `domSlots` text/colors, `archetype`, or custom captured shader pass).
2. Compile cleanly into the requested target (`react | html | framer | vue | svelte | swiftui | rn-skia | flutter`):

```bash
node "$SCRIPTS/emit.mjs" --ir .uui/component.ir.json --target react --out ./output
```

3. Customize the emitted component's DOM layout, typography, icons, or bespoke interactive controls to match `inspect.mjs style` / `handlers` / `overview.png` while preserving `[data-uui-target]`, `window.renderAt(t, params)`, zero external hotlinks, and `prefers-reduced-motion: reduce`.

## Step 5 — Verify in Chromium & Fix Ranked Diagnostics (Max 3 Iterations)

Run `verify.mjs` directly with its built-in zero-leak `--serve` flag (no manual `http.server` needed!):

```bash
node "$SCRIPTS/verify.mjs" --serve ./output --selector "[data-uui-target]"
node "$SCRIPTS/inspect.mjs" diff
```

- Pass `--ref-video .uui/video` for video/GIF frame-by-frame diffing or `--ref-url .uui/url` for live URL diffing.
- If you wrote a custom shader (e.g. raymarcher / bespoke effect) and need to dial in centering, scale, exposure, or optical floats, run `node "$SCRIPTS/autotune.mjs" --serve ./output --tune offsetX:-0.25:0.25,scale:0.7:1.3,exposure:0.6:1.6` (~3s, 0 LLM tokens) instead of manual trial-and-error!
- Follow the ranked `Actionable Next Fixes` and zone breakdown (`silhouetteIoU`, `bg/interior/bevel/rim MAE`, `rimBias`, `contrastDelta`, `chromaRimDelta`) in `inspect.mjs diff`. Fix geometry/silhouette first, then optical bands/lighting, then rim/dispersion, then timing. Stop after at most 3 verify iterations and deliver an honest verdict.
- For **mobile targets** (`swiftui`, `rn-skia`, `flutter`), verify the generated `preview.html` in Chromium first, then report clearly that on-device mobile pixel verification was not executed in Chromium.

## Step 6 — Deliver & Report Honest Verdict

Report:
- Generated component path(s), target format, and exposed customization props.
- Key measured & autotuned specs (archetype, geometry/squircle, refraction/dispersion or studio bands/iridescence, spring/bezier curves).
- Fresh `verify.mjs` numbers (`meanMAE`, `meanMismatchPercent`, zone breakdown, live audit) and one honest verdict: `READY`, `READY WITH SUBSTITUTIONS`, `NOT READY`, or `UNVERIFIED`.
