---
name: unmake-ui
description: >
  Reverse-engineer UI components, interactions, animations, and visual effects from a live public URL
  or a screen recording / video / GIF into clean, customizable component code (React + TypeScript +
  CSS and plain HTML/CSS/JS production-verified in Chromium, plus experimental source-generated
  scaffolds for Vue, Svelte, Framer, SwiftUI + Metal, React Native + Skia, and Flutter). Use whenever
  the user shares a URL or UI recording and asks to recreate, clone, extract, inspect, match, or
  integrate a component—buttons, toggles, tabs, menus, cards, springs, bezier transitions, SVG
  filters, CSS backdrops, WebGL shaders, Liquid Glass, Liquid Metal/chrome/foil, or follow-up
  customization. Runs locally with Playwright/CDP, Chromium WebGL2, and FFmpeg/NumPy/SciPy; no
  external API keys or ML weights. Do NOT use to bypass logins, paywalls, or CAPTCHAs, or for routine
  refactoring of local codebases you already own.
metadata:
  author: Pranav (@pranavk429)
  repository: https://github.com/pranavk429/unmake-ui
  version: "3.0.0"
  license: MIT
---

# unmake-ui v3.0 — UI Component Forensics & Reconstruction

Reverse-engineer UI components, motion, and optical effects from a **live URL** or a **video/GIF recording** into clean, customizable code backed by local measurements and Chromium verification (no external API keys or ML weights).

## Setup

`SCRIPTS` is the `scripts/` folder next to this `SKILL.md`. If dependencies are missing, install once and check the environment:

```bash
npm install --prefix "$SCRIPTS"
node "$SCRIPTS/doctor.mjs"
```

Run commands from the target workspace root so artifacts stay organized in `.uui/`.

## Step 0 — Understand Intent & Project Context

Before extracting, clarify what the user wants to recreate (which element or clip segment, desired framework, and any planned customizations). If you are working inside an existing project, detect its stack first so your output matches its framework, TypeScript config, Tailwind version, and component directory:

```bash
node "$SCRIPTS/detect-project.mjs"
```

## Step 1 — Run Safe Local Extraction

Capture concrete measurements before writing code—guessing layout spacing, spring stiffness, SVG displacement scales, or shader uniforms wastes turns and drifts from the reference.

| Input | Command | Notes |
|---|---|---|
| **Live URL** | `node "$SCRIPTS/capture-url.mjs" "<url>" --selector "<css>"` | Add `--passive` (alias `--no-interact`) on unfamiliar or sensitive sites so extraction does not click controls. Add `--allow-local` only when targeting a local dev server (`localhost` / private IP). |
| **Video / GIF** | `python3 "$SCRIPTS/analyze-video.py" "<path/to/clip.mp4\|gif>"` | Prefer short, trimmed clips (1–5s) focused on the component. Foreground tracking is automatic; pass `--roi x,y,w,h`, `--color r,g,b`, or `--warp-frames <clean>,<lens>` only if tracking needs a hint. |

Only capture pages and recordings you have permission to inspect, and keep raw `.uui/` captures out of public commits because they can contain captured page text, URLs, and textures.

## Step 2 — Inspect IR v3 & Route by Strategy

Inspect compact `<=80`-line slices instead of dumping raw HTML, JSON, or minified JS into context:

```bash
node "$SCRIPTS/inspect.mjs" ir
node "$SCRIPTS/inspect.mjs" summary
```

Pull additional slices only when relevant: `structure`, `style`, `layers`, `motion`, `shaders`, `graph`, `svg-filters`, `handlers`, `material`, `curves`, `warp`.

Match the reconstruction strategy to what the component actually is—forcing an ordinary DOM control into a WebGL canvas destroys accessibility and typography, while replacing real refraction or chrome with flat CSS loses the material:

| IR Strategy / Archetype | Reconstruction Path | Autotuner? |
|---|---|---|
| `interactive-dom`, `css-backdrop` (buttons, tabs, toggles, menus, cards) | Semantic HTML/React DOM + CSS states, ARIA roles, and keyboard navigation | Skip `autotune.mjs` |
| `kinetic-dom` (video/UI spring, bezier, or multi-object motion) | Programmatic DOM animation driven by measured springs, beziers, or trajectory keyframes | Skip `autotune.mjs` |
| `svg-glass` (DOM refraction over HTML content) | Scoped `<svg><filter><feImage><feDisplacementMap>` normal map with unique per-instance IDs | Skip `autotune.mjs` |
| `captured-shader` (site's own captured WebGL GLSL) | Preserve measured GLSL and constant uniforms verbatim | Skip stock `autotune.mjs`; tune only explicit unknowns via `--serve --tune` |
| Built-in shader archetype (`liquid-glass`, `liquid-metal`, `fluid-sim`, `aurora-mesh`, `holo-card-3d`) | WebGL2 shader compiled from IR v3 + Uniform Schema Manifest | Run `node "$SCRIPTS/autotune.mjs"` (~1–3s on local GPU; keeps result only if strictly improved) |
| Unfamiliar, hybrid, or custom component | Read [references/universal-reconstruction.md](references/universal-reconstruction.md), decompose by layer, and author clean custom code | Optional `--serve --tune` only for custom shader floats |

Load only the reference files that match the component:
- Unfamiliar / hybrid / project integration playbook: [references/universal-reconstruction.md](references/universal-reconstruction.md)
- Liquid Glass (SDF WebGL2, SVG `feDisplacementMap`, Metal): [references/liquid-glass.md](references/liquid-glass.md)
- Liquid Metal, Chrome & Foil: [references/liquid-metal.md](references/liquid-metal.md)
- Shader Archetypes, IR v3 & Uniform Manifest: [references/shader-archetypes.md](references/shader-archetypes.md)
- Motion, Springs, Trajectories & Reduced Motion: [references/motion-and-physics.md](references/motion-and-physics.md)
- Target Support Matrix & Export Contract: [references/export-formats.md](references/export-formats.md)
- Verification Checks, `improve.mjs` & Verdicts: [references/verification.md](references/verification.md)

## Step 3 — Emit & Finish the Real Component

Compile the IR into the requested target (`react` and `html` are production-verified; `framer`, `vue`, `svelte`, `swiftui`, `rn-skia`, and `flutter` are experimental source-generated targets—see [references/export-formats.md](references/export-formats.md)):

```bash
node "$SCRIPTS/emit.mjs" --ir .uui/component.ir.json --target react --out ./output
```

Add `--package` when the user wants a shareable `component.zip` bundle inside `./output`.

**Preview equals delivered code:** for `react`, `emit.mjs` bundles the exact delivered `Component.tsx` and `Component.css` locally via `esbuild` (zero external CDNs); for `html`, `preview.html` imports `./Component.js` and `./Component.css` directly. Whenever you edit `Component.tsx` or `Component.css`, `verify.mjs --serve` automatically rebuilds the preview bundle so verification always tests your real deliverable.

Do not stop at raw emission when the component needs hand-finishing. Refine `Component.tsx` / `Component.css` to match the measured blueprint: accurate layout, typography, icons, hover/focus/active/selected states, keyboard accessibility, `prefers-reduced-motion: reduce` pausing, and clean customization props. Keep components readable and concise (generally `<=450` lines).

## Step 4 — Verify & Iterate (Max 3 Iterations)

Run the built-in ephemeral server via `--serve` rather than writing throwaway snap scripts or spawning manual `http.server` processes—`--serve` auto-rebuilds edited React files, isolates the component with `?bare=1`, and shuts down cleanly:

```bash
# Live URL reference:
node "$SCRIPTS/verify.mjs" --serve ./output --ref-url .uui/url

# Video / GIF reference:
node "$SCRIPTS/verify.mjs" --serve ./output --ref-video .uui/video

# Compact diagnostics (<=80 lines):
node "$SCRIPTS/inspect.mjs" diff
```

- Always pass an explicit `--ref-url`, `--ref-video`, or `--ref-image` when reusing a workspace so you never compare against stale artifacts. Without a reference, `verify.mjs` reports `UNVERIFIED` (preview health only). `--skip-typecheck` marks compilation `SKIPPED` and caps React `.tsx` results at `UNVERIFIED` (plain HTML compilation is `NOT_APPLICABLE`); see [references/verification.md](references/verification.md).
- For bounded automated fixes (geometry/alignment/token/shader refinement), run `improve.mjs` with explicit arguments matching Step 3—it validates references upfront, verifies existing builds before touching them, stages candidates in isolated temp dirs, preserves user edits, rejects stale reports, and promotes/rolls back atomically:
  ```bash
  node "$SCRIPTS/improve.mjs" --out ./output --target react --ref-url .uui/url
  # or: --ref-video .uui/video
  ```
- For bespoke custom shaders, expose tunable floats through `window.renderAt(t, params)` and run `node "$SCRIPTS/autotune.mjs" --serve ./output --tune key:lo:hi,...` instead of hand-guessing numbers.
- Follow the ranked fixes in `inspect.mjs diff` (silhouette/sizing first, then layout/surface/bands, then rim/detail, then timing). Cap verification loops at **3 iterations** and report the real verdict honestly (`READY`, `READY WITH SUBSTITUTIONS`, `NOT READY`, or `UNVERIFIED`).

## Step 5 — Deliver in Plain English

Present results clearly for both technical and non-technical users using this concise structure:

- **What was recreated**: plain-English summary of the component, its mechanism (DOM, motion, SVG filter, or shader), and target format.
- **Files**: clickable links to the component source, `preview.html`, comparison strip (`.uui/verify/contact-sheet.png`), and `component.zip` if packaged.
- **Customization options**: key props or CSS tokens the user can tweak immediately.
- **Verification**: verdict (`READY` / `READY WITH SUBSTITUTIONS` / `NOT READY` / `UNVERIFIED`), key numbers (`meanMAE`, `meanMismatchPercent`, TypeScript compile check, interaction and reduced-motion results).
- **Honest differences & limits**: call out any font substitutions, states not visible in a video clip (e.g., unseen hover/press states), multi-pass shader simplifications, or experimental non-web targets not runtime-tested on native devices.
