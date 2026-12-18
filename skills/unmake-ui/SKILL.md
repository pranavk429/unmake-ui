---
name: unmake-ui
description: >
  Reverse-engineer any UI component — from either a video/GIF recording OR a live public website URL —
  into clean, plug-and-play component code (React + TypeScript + Tailwind by default, plus plain
  HTML/CSS/JS, Framer Code Component with propertyControls, Vue, Svelte, SwiftUI + .metal shader,
  React Native + Skia/Reanimated, and Flutter FragmentProgram). Use whenever the user shares a UI
  recording (.mp4, .mov, .webm, .gif) or a website URL and asks to recreate, extract, or clone a
  component, shader, interaction, micro-animation, Liquid Glass lens/card/dock, Liquid Metal /
  chrome / holographic foil button or badge, spring transition, 3D tilt, gooey/FLIP morph, tab bar,
  drawer, or toggle. Runs locally with zero external API keys via Playwright/CDP and FFmpeg/NumPy/SciPy.
  Do NOT use to bypass logins, paywalls, or CAPTCHAs, or to refactor local codebases you already own.
metadata:
  author: Pranav (@pranavk429)
  repository: https://github.com/pranavk429/unmake-ui
  version: "1.0.0"
  license: MIT
---

# unmake-ui

Reverse-engineer any UI component from a **live public URL** or a **video/GIF recording** into clean, customizable, plug-and-play code verified against real optical, shader, and physics measurements.

## Core Principles

- **Measure before coding.** Never eyeball spring stiffness, refraction strength, RGB dispersion, ripple frequency, or styles from a glance. Run the local extractor first, inspect numeric specs, then implement.
- **Rebuild the real mechanism — never fake optical materials.**
  - **Liquid Glass** requires real curved-bevel SDF refraction / lensing, RGB chromatic dispersion, Fresnel specular rim highlights, inner depth, and/or SVG `feDisplacementMap` normal-map DOM refraction. Never fake it with plain `backdrop-filter: blur()`.
  - **Liquid Metal / Chrome / Holographic Foil** requires SDF heightfields, analytical surface normals, high-contrast studio reflection bands, domain-warped fluid ripples, thin-film iridescence, and viscous pointer-velocity ripples. Never fake it with a flat CSS silver gradient.
- **Keep context compact (strong- and weak-vision safe).** Scripts write full artifacts to `.uui/` on disk. Query compact `<=80`-line slices through `inspect.mjs` instead of dumping raw HTML, JS bundles, or full JSON logs into context.
- **Plug-and-play output.** Every component is self-contained, exposes clean customizable props (`refraction`, `dispersion`, `metalness`, `speed`, `tint`, content), avoids global CSS leaks and external hotlinks, and ships a standalone interactive preview exposing `window.renderAt(t, params)` for deterministic verification.

## Setup

`SCRIPTS` is `scripts/` next to this `SKILL.md`. Run once if `node_modules` is missing:

```bash
npm install --prefix "$SCRIPTS"
node "$SCRIPTS/doctor.mjs"
```

Run all commands from the target workspace root so artifacts land in `.uui/`.

## Step 1 — Choose Input Pipeline & Extract

| Input | Command | Artifacts |
|---|---|---|
| **Live URL** | `node "$SCRIPTS/capture-url.mjs" "<url>" --selector "<css>"` | `.uui/url/` |
| **Video / GIF** | `python3 "$SCRIPTS/analyze-video.py" "<path/to/clip.mp4\|gif>"` | `.uui/video/` |

For video/GIF clips with a clear clean-background frame and lens frame, pass `--warp-frames <src>,<dst>` (or `--roi x,y,w,h` / `--color r,g,b`) to tighten lens-warp and trajectory fits.

Ask one brief question only if the target framework is unspecified; default to **React + TypeScript + Tailwind**.

## Step 2 — Inspect Compact Slices

Pull only what you need (`<=80` lines per call):

```bash
node "$SCRIPTS/inspect.mjs" summary
node "$SCRIPTS/inspect.mjs" material
```

Then query the relevant slices:
- **URL mode:** `style`, `shaders`, `svg-filters`, `handlers`, `motion`
- **Video/GIF mode:** `motion`, `curves`, `warp`

When working with visual access, also view `.uui/url/component.png` + `.uui/url/context.png` (or `.uui/video/overview.png`). When vision is weak or unavailable, rely on the numeric outputs in `material`, `style`, `curves`, `warp`, and `shaders`.

## Step 3 — Load Only Matching Specialist References

Read only the references matching the measured component:
- Liquid Glass (SDF refraction, RGB dispersion, Fresnel rim, metaball `smin`, SVG `feDisplacementMap`, SwiftUI `.metal`): [references/liquid-glass.md](references/liquid-glass.md)
- Liquid Metal / Chrome / Holographic Foil (SDF heightfield, analytical normals, studio bands, domain-warped ripples, iridescence, pointer physics): [references/liquid-metal.md](references/liquid-metal.md)
- Springs, cubic-bezier, FLIP/gooey, 3D tilt, magnetism, scroll-scrub, reduced-motion: [references/motion-and-physics.md](references/motion-and-physics.md)
- Target framework props/knobs contract (React, HTML, Framer, Vue, Svelte, SwiftUI, React Native, Flutter): [references/export-formats.md](references/export-formats.md)
- Deterministic `renderAt(t)` verification & readiness verdicts: [references/verification.md](references/verification.md)

## Step 4 — Implement Plug-and-Play Component + Preview

1. Create the standalone component file in the user's requested target format with typed, documented customization props and zero global CSS leakage.
2. Keep pure physics, SDF math, normal-map generators, and GLSL/Metal/SkSL shader strings clean and readable.
3. Implement a minimal standalone HTML/dev preview page that mounts the component with `[data-uui-target]` and exposes `window.renderAt(t, params)` (deterministic state at time `t` seconds without wall-clock jitter).
4. Respect `prefers-reduced-motion: reduce` and keyboard/pointer accessibility.

## Step 5 — Verify in Chromium & Iterate

Start the local preview server and run `verify.mjs`:

```bash
node "$SCRIPTS/verify.mjs" http://localhost:3000 --selector "[data-uui-target]"
node "$SCRIPTS/inspect.mjs" diff
```

- Pass `--ref-video .uui/video` for video/GIF frame-by-frame diffing or `--ref-url .uui/url` for live URL diffing.
- Inspect `.uui/verify/contact-sheet.png` and `inspect.mjs diff`. Fix geometry/silhouette first, then optical refraction/reflection bands, then rim highlights/dispersion, then timing/springs.
- Re-run `verify.mjs` until `0` console errors, `0` page errors, `0` failed requests, `0` external hotlinks, and visual/live checks pass.
- For **mobile targets** (SwiftUI + `.metal`, React Native + Skia, Flutter `FragmentProgram`), verify the shared shader math and spring curves in a local WebGL/HTML preview first, then translate the verified shader and physics parameters cleanly and note clearly that on-device mobile pixel verification was not executed in Chromium.

## Step 6 — Deliver & Report Verdict

Report:
- Generated component path(s), target format, and exposed customization props.
- Key measured specs (material mechanism, refraction/dispersion or reflection/ripple params, spring stiffness/damping or cubic-bezier).
- Verification numbers (`meanMAE`, `meanMismatchPercent`, live interaction & reduced-motion checks) and one honest verdict: `READY`, `READY WITH SUBSTITUTIONS`, `NOT READY`, or `UNVERIFIED`.
