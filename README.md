# unmake-ui

**Give your coding agent a website link or short recording. Get editable React or HTML code, a live preview, and a side-by-side comparison so you can check the result before using it.**

`unmake-ui` is a local agent skill for reconstructing UI components, interactions, motion, and visual effects from a live public URL or a video/GIF recording into clean, editable code. It runs locally with Playwright/Chromium, `esbuild`, and (for video/GIF) Python + FFmpeg—with zero external API keys and zero ML weights.

---

## See It Before You Use It

Every comparison strip below was produced by `unmake-ui` v3.0 on an unassisted first pass—emitting strict TypeScript React components (`Component.tsx` + `Component.css`), bundling and mounting the **exact delivered component** in Chromium, and diffing it against the original reference. Full results for every case are in [benchmarks/BENCHMARK.md](benchmarks/BENCHMARK.md).

### Video recording → animated React component (`Spring Pill GIF`)

**Prompt:** `"$unmake-ui Recreate this spring animation from spring-motion.gif."`
**Measured:** **`READY`** · `0.37 / 255` mean MAE · `10.74 / 255` foreground MAE · `0.18%` mismatched pixels · strict TypeScript pass · `0` runtime errors · `prefers-reduced-motion` pass

![Spring Pill GIF — Reference vs Recreated vs Diff](docs/assets/demo-spring.png)

### Live URL control over a distracting WebGL background → accessible tabs (`3-Tab Bar`)

**Prompt:** `"$unmake-ui Recreate the 3-tab navigation control on this page."`
**Measured:** **`READY`** · `2.03 / 255` mean MAE · `1.68%` mismatched pixels · `ArrowRight`/`Home` keyboard audit passed · unrelated full-screen WebGL canvas isolated and ignored

![3-Tab Bar — Reference vs Recreated vs Diff](docs/assets/demo-tabs.png)

### Live URL shader effect → preserved WebGL2 component (`Liquid Metal Badge`)

**Prompt:** `"$unmake-ui Recreate the metallic interactive badge on this page."`
**Measured:** **`READY`** · `0.05 / 255` mean MAE · `0.00%` mismatched pixels · captured shader constants preserved · strict TypeScript pass

![WebGL2 Liquid Metal Badge — Reference vs Recreated vs Diff](docs/assets/demo-metal.png)

---

## Installation

### Install the agent skill (one command)

```bash
npx skills add pranavk429/unmake-ui
```

`npx skills add` installs the skill from the repository's published default branch once v3 is released there. To test this working tree locally before then, copy `skills/unmake-ui` into your coding agent's skills directory (for example, `~/.agents/skills/unmake-ui`):

```bash
cp -R skills/unmake-ui ~/.agents/skills/unmake-ui
```

### Install local tooling

**URL-only quick start (Node.js >= 20.9.0):**

```bash
SCRIPTS="$HOME/.agents/skills/unmake-ui/scripts"   # or ./skills/unmake-ui/scripts in a clone
npm ci --prefix "$SCRIPTS"
npx --prefix "$SCRIPTS" playwright-core install chromium   # skip if Chrome/Chromium is already installed
node "$SCRIPTS/doctor.mjs" --url-only
```

**Video / GIF add-on (optional, isolated Python environment):**

```bash
python3 -m venv "$SCRIPTS/.venv"
source "$SCRIPTS/.venv/bin/activate"
pip install -r "$SCRIPTS/requirements.txt"
# Ensure ffmpeg & ffprobe are on PATH (e.g. `brew install ffmpeg` or `apt install ffmpeg`)
node "$SCRIPTS/doctor.mjs"
```

**From a repository clone (for contributors):**

```bash
git clone https://github.com/pranavk429/unmake-ui.git
cd unmake-ui
npm run setup
npm run doctor
npm test
```

---

## Example Prompts

- **Website URL:** `"$unmake-ui Recreate the interactive segmented control on https://example.com"`
- **Video / GIF:** `"$unmake-ui Recreate this spring animation from ./demo-toggle.mp4"`
- **Existing project integration:** `"$unmake-ui Recreate this pricing card and add it to my Next.js landing page"`
- **Follow-up customization:** `"Make it purple, soften the springiness, change the labels, and make it responsive on mobile"`

---

## Original Versus Recreation: End-to-End Walkthrough

Here is one complete path for the `3-Tab Bar` example—from a URL to a checked component in an independent React app:

1. **Input:** The user shares a URL and the target selector (`--selector "#target"`), or a 1–5 second clip for `analyze-video.py`. If the site is sensitive or unfamiliar, the agent uses `--passive`.
2. **Measure and emit:** `capture-url.mjs` writes measurements to `.uui/`; `emit.mjs` compiles the IR into `./output/Period.tsx`, `Period.css`, `Example.tsx`, `preview-entry.tsx`, and `preview.html`.
3. **Live preview:** Open `preview.html` through the skill's local server (`verify.mjs --serve ./output ...`). The workbench shows Desktop/Mobile, a Customize sidebar, Compare, and live Code/Usage tabs—all built from the delivered source with no CDN calls.
4. **Interaction check:** `verify.mjs` compares the delivered component against the reference, checks measured geometry and pixels, clicks tabs and drives keyboard navigation (`ArrowLeft`/`ArrowRight`/`Home`/`End`), checks `prefers-reduced-motion`, and reports a verdict. A visual match, a tested interaction, and a clean app import are reported separately.
5. **Customization:** Change `items` or `accentColor` (for example to `#ff00aa`) in the workbench. The preview updates, the Usage snippet reflects the current settings, and **Copy Usage** / **Download Customized** exports them. Customization props are wired into the delivered component, not applied as preview-only overlays.
6. **Independent React app import:** Run `emit.mjs ... --package`, unzip `component.zip`, and copy `Period.tsx` + `Period.css` into a React project. In the benchmark checks, the exported tabs ran in a separate React app: two copies kept independent selection state and callbacks, and the exported dropdown opened, closed, and reopened with its three options.

For ordinary controls (`Primary Button`, `Tooltip Pill`, `Pricing Card`), expect a visual match within the substitution band; for complex shaders or unseen states, expect the honest limitations below and review the comparison strip before shipping.

---

## Preview and Customization

`preview.html` is a local workbench served from the output folder:

- **Desktop / Mobile viewports**, animation playback and a **timeline scrubber**.
- **Customize sidebar** with **Reset**; untouched controls inherit the component's source defaults.
- **Code tab** with source and **Usage** tabs; the copyable Usage snippet reflects the current Customize settings, plus **Copy Usage** and **Download Customized**.
- **Compare tab** with side-by-side and interactive split-slider views against the reference.
- **`?bare=1`** renders only the bare stage for exact verification screenshots.
- **Zero external CDN calls**: React previews are bundled locally with `esbuild`; HTML previews import the delivered ESM module directly.

**Honest rebuild behavior:** If you edit the extracted React ZIP (`Period.tsx`, `Period.css`, or imported helpers), the skill's preview/verification server (`static-server.mjs` via `verify.mjs --serve`) automatically rebuilds `preview.bundle.js` and the Code tab updates. A **plain static file server** does not rebuild—it serves the prebuilt `preview.bundle.js` until you run the skill's server or rebuild manually. `verify.mjs` flags a stale or unbuildable bundle as a failing preview-consistency check.

---

## Export and Integration

`emit.mjs --package` writes a fresh, atomically replaced `component.zip` (never merging old files from previous exports):

- **React (`--target react`):** `Component.tsx`, `Component.css`, `Example.tsx`, `preview-entry.tsx`, `preview.bundle.js`, `preview.bundle.css`, `preview.html`, `README.md`.
- **HTML (`--target html`):** `Component.js` (ESM), `Component.css`, `preview.html`, `README.md`.

To integrate, drop the component source and stylesheet into your project (for example, `src/components/Period.tsx` + `Period.css`) and import the default or named export. Multiple simultaneous instances keep **independent state** and **unique DOM/filter IDs** (`React.useId()` in React, scoped IDs in HTML), and `destroy()` cleans up listeners/RAF/WebGL contexts for HTML mounts. Runtime dependencies are minimal: emitted React components use React only; emitted HTML is self-contained vanilla ESM. The local `esbuild`/TypeScript tooling is used for previewing and verification, not shipped inside your app.

---

## Supported Capabilities

### Honest verification matrix

| Target | `--target` | Status | What Is Verified |
|---|---|---|---|
| **React + TypeScript** | `react` (default) | **Production-verified** | Strict `tsc --noEmit --strict`, local `esbuild` bundle of delivered `Component.tsx`, Chromium render, pixel/foreground MAE, preview consistency, ARIA/keyboard, reference-compared behaviors, `prefers-reduced-motion`, zero external requests |
| **Plain HTML / CSS / ESM** | `html` | **Production-verified** | Direct ESM mount of delivered `Component.js` in Chromium; runtime/console/XSS/visual/behavior checks (TypeScript compilation `NOT_APPLICABLE`) |
| **Vue 3 SFC** | `vue` | **Experimental — source-generated only** | Not runtime-verified in a Vue host |
| **Svelte 5** | `svelte` | **Experimental — source-generated only** | Not runtime-verified in a Svelte host |
| **Framer Code Component** | `framer` | **Experimental — source-generated only** | Not runtime-verified inside Framer Studio |
| **SwiftUI + `.metal`** | `swiftui` | **Experimental — source-generated only** | Not compiled or runtime-verified on Apple devices |
| **React Native + Skia** | `rn-skia` | **Experimental — source-generated only** | Not compiled or runtime-verified on mobile devices |
| **Flutter + Impeller** | `flutter` | **Experimental — source-generated only** | Not compiled or runtime-verified with Flutter SDK |

“Production-verified” means the pipeline compiles, mounts, and audits the delivered code for the tested cases; it is not a guarantee for every component.

### Supported UI, motion, and effect types

- **Interactive / Semantic DOM:** buttons, toggles/switches, tabs, segmented controls, accordions, checkboxes + labels, radio groups, dropdown menus, steppers/counters, forms, cards, tooltips, navbars, SVG gauges, and pointer tilt/magnetic effects.
- **Programmatic Motion:** springs (`stiffness`/`damping`), cubic-beziers, multi-object trajectories, scale/opacity keyframes, and rotational spinners with `prefers-reduced-motion` pause behavior.
- **Scoped SVG Glass:** `feDisplacementMap` filters with unique per-instance IDs.
- **WebGL2 / Captured Shaders:** `liquid-glass`, `liquid-metal`, `fluid-sim`, `aurora-mesh`, `holo-card-3d`, and preserved captured GLSL with a Uniform Schema Manifest.
- **CSS effects:** `backdrop-filter` cards, `::before`/`::after` pseudo-elements, `@layer`/`@keyframes`, gradients, and scoped styles.

---

## Honest Benchmarks

Full methodology, environment, and every passing/failing case are in [benchmarks/BENCHMARK.md](benchmarks/BENCHMARK.md) and [benchmarks/results.json](benchmarks/results.json), reproducible with `npm run benchmark`.

The fresh controlled benchmark has **34 cases: 24 local web examples, 6 generated clips, and 4 negative/security gates**. Every positive case ran the full unassisted first-pass pipeline and was verified in Chromium. These are controlled local fixtures—**not arbitrary external websites**, and the percentages below are not a promise of plug-and-play success on the open web.

| Metric | Measured Result |
|---|---|
| **Total cases** | 34 (30 positive + 4 negative/security) |
| **First-pass `READY`** | 14 / 30 (46.7%) |
| **First-pass `READY WITH SUBSTITUTIONS`** | 12 / 30 (40.0%) |
| **Combined passing (`READY` + `READY WITH SUBSTITUTIONS`)** | 26 / 30 (86.7%) |
| **First-pass `NOT READY`** | 4 / 30 (13.3%) |
| **Strict TypeScript compile (`tsc --noEmit --strict`)** | 30 / 30 |
| **Zero runtime / console / external errors** | 30 / 30 |
| **`prefers-reduced-motion` pass** | 30 / 30 |
| **Keyboard control audit** | 8 / 8 tested |
| **HTML ESM subset (zero runtime errors)** | 6 / 6 |
| **Negative & security gates** | 4 / 4 |

**Real failed first-pass cases (4 / 30):**

- **Range Slider** — MAE `22.53`, mismatch `10.94%`: native `<input type="range">` shadow-DOM chrome differs across Chromium defaults.
- **SVG Displacement Liquid Glass Card** — MAE `34.45`, mismatch `51.31%`: SVG displacement over a busy custom texture needs agent tuning.
- **Glass Lens Warp MP4** — MAE `30.58`, mismatch `52.61%`: optical refraction inferred from video needs agent shader/backdrop refinement.
- **Liquid Metal Ripples MP4** — MAE `98.83`, mismatch `89.93%`: video-inferred ripples exceed first-pass thresholds and need agent refinement.

**Category breakdown:** Everyday UI `6 READY / 5 substitutions / 1 not ready`; Motion & Interaction `5 / 3 / 0`; Advanced Visual Effects `2 / 1 / 3`; Held-Out / Complex `1 / 3 / 0`; Negative & Security `4 / 4 gates passed`. Mean / median global MAE `11.37 / 5.99`, foreground MAE `12.07 / 7.77`.

**Unseen evaluation:** On a separate independent 30-case unseen evaluation suite (20 unfamiliar web components and 10 realistic desktop/mobile/cropped/VFR/spinner recordings, completely separate from the repo fixtures), unassisted first-pass execution achieved **23 / 30 (76.7%)** combined passing (**5 `READY`**, **18 `READY WITH SUBSTITUTIONS`**, **7 `NOT READY`**), **30 / 30** strict TypeScript compilation, **0** runtime errors, and **0 / 10** video size mismatches—while an independent Chromium DOM probe still caught subtle behavioral edge cases on 4 of 17 passing web components (such as JS-only min/max stepper clamping and CSS-animated sub-badges) that benefit from coding-agent refinement. See [docs/RELEASE_READINESS.md](docs/RELEASE_READINESS.md) for the full breakdown.

---

## Known Limitations

- **Hidden states and business logic:** A video or passive capture cannot reveal unseen hover/error states, backend API calls, validation rules, or proprietary logic. IR provenance reports measured vs. inferred vs. default fields.
- **Range slider shadow DOM:** Native range track/thumb chrome varies by browser and needs custom styling.
- **Video-inferred complex optical shaders:** Dense refraction, dispersion, and flowing ripples inferred from pixels can exceed first-pass thresholds; use coding-agent refinement, `--roi`, and `--warp-frames` hints.
- **Multi-pass WebGL / WebGPU and external fonts:** Multi-pass FBO pipelines and WebGPU WGSL shaders are captured and surfaced, but single-pass WebGL2 emission approximates the final pass. Remote licensed web fonts are not hotlinked; local fallbacks are substituted and disclosed.
- **Plain static servers do not rebuild React previews:** Editing an extracted React ZIP updates automatically under the skill's preview/verify server, but plain static servers serve the prebuilt `preview.bundle.js` until rebuilt.
- **Experimental targets:** `vue`, `svelte`, `framer`, `swiftui`, `rn-skia`, and `flutter` outputs are source-generated and structurally tested, but not compiled or visually verified in their native/framework runtimes.
- **Browser scope:** Verified in local Chromium; other browsers and arbitrary external websites are not covered by the controlled benchmark.

---

## Troubleshooting, Security, and Contributions

### Troubleshooting

- **`doctor.mjs` reports missing Chromium:** Run `npx --prefix "$SCRIPTS" playwright-core install chromium` or install Google Chrome/Edge/Brave.
- **`Refusing private/local URL` error:** Add `--allow-local` only when inspecting `http://localhost:...` or `http://127.0.0.1:...`.
- **Long or high-resolution video clips:** Trim to the specific 1–5 second interaction. `analyze-video.py` keeps analysis bounded with `--max-analysis-frames` (default 240) and `--analysis-max-dim` (default 960), while saving reference frames at native resolution or the exact `--roi` crop. Pass `--color`, `--roi`, or `--warp-frames` only when tracking needs a hint.
- **Stale verification artifacts:** Always pass explicit `--ref-url`, `--ref-video`, or `--ref-image` when reusing a workspace. `--skip-typecheck` caps React `.tsx` at `UNVERIFIED`; pass `--strict` in CI to require `READY`.
- **Exact tested commands:** `npm run validate:skill`, `npm run doctor`, `npm test`, `npm run benchmark`.

### Security & responsible extraction

- External sites and recordings are treated as untrusted input.
- `capture-url.mjs` blocks private/loopback/link-local/metadata IPs by default (pass `--allow-local` only for your own local dev servers) and supports `--passive` / `--no-interact` for read-only extraction.
- Emitted HTML/CSS/script JSON are escaped/sanitized; shader file loading and the local static server enforce `realpath` containment.
- `.uui/` captures stay local and may contain captured page text, URLs, and textures—keep them out of public commits.
- Do not use `unmake-ui` to bypass logins, paywalls, or CAPTCHAs, or to redistribute copyrighted third-party assets without permission. See [SECURITY.md](SECURITY.md).

### Contributing & license

Contributions, bug reports with minimal authorized fixtures, and new benchmark cases are welcome—see [CONTRIBUTING.md](CONTRIBUTING.md). Licensed under the [MIT License](LICENSE) — Pranav ([@pranavk429](https://github.com/pranavk429)).
