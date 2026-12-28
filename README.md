# unmake-ui

**See it. Unmake it. Make it yours.**

Reverse-engineer UI components, interactions, motion, and visual effects from a **live public website URL** or a **video/GIF recording** into clean, editable, locally verified code — with zero external API keys and zero ML model weights.

---

## Original vs. Recreated (Real Measured Outputs)

Every comparison strip below was produced directly by `unmake-ui v3.0` on a clean first pass — emitting strict TypeScript React components (`Component.tsx` + `Component.css`), bundling and mounting the **exact delivered component** inside Chromium, and diffing against the original reference.

### 1. Video Recording → Animated React Component (`Spring Pill GIF`)

**Prompt:** `"$unmake-ui Recreate this spring animation from spring-motion.gif."`
**Result:** **`READY`** · `0.37 / 255` mean MAE · `0.18%` mismatched pixels · strict TypeScript pass · `0` runtime errors · `prefers-reduced-motion` verified

![Spring Pill GIF — Reference vs Recreated vs Diff](docs/assets/demo-spring.png)

### 2. Live URL Control Over Distracting WebGL Background → Accessible Tabs (`3-Tab Bar`)

**Prompt:** `"$unmake-ui Recreate the 3-tab navigation control on this page."`
**Result:** **`READY`** · `2.03 / 255` mean MAE · `1.67%` mismatched pixels · `ArrowRight`/`Home` keyboard audit passed · unrelated full-screen WebGL canvas isolated and ignored

![3-Tab Bar — Reference vs Recreated vs Diff](docs/assets/demo-tabs.png)

### 3. Live URL Shader Effect → Preserved WebGL2 Component (`Liquid Metal Badge`)

**Prompt:** `"$unmake-ui Recreate the metallic interactive badge on this page."`
**Result:** **`READY`** · `7.41 / 255` mean MAE · `1.47%` mismatched pixels · captured shader constants preserved (never overwritten by stock autotuning) · strict TypeScript pass

![WebGL2 Liquid Metal Badge — Reference vs Recreated vs Diff](docs/assets/demo-metal.png)

---

## Why unmake-ui v3?

When you hand a coding agent a URL or screen recording, guessing CSS values, spring physics, or shader uniforms wastes turns and drifts from the original. **unmake-ui** gives your coding agent deterministic local measurements, a universal component intermediate representation (IR v3.0), real component compilers, and a strict Chromium verifier:

- **Universal reconstruction, not just shader templates**: Routes components cleanly across **Interactive/Semantic DOM** (tabs, toggles, buttons, accordions, cards, menus, SVG gauges), **Programmatic Motion & Video Trajectories** (springs, cubic-beziers, multi-object keyframe interpolation), **Scoped SVG Displacement Filters**, **WebGL2 / Captured Shaders**, and custom hybrid components.
- **Preview equals delivered code**: For React, `preview.html` bundles and mounts the exact `Component.tsx` and `Component.css` delivered to you via local `esbuild` (zero external CDN requests) and auto-rebuilds whenever the component is edited. For HTML, `preview.html` imports `./Component.js` directly.
- **Interactive local workbench**: Inspect Desktop/Mobile viewports, replay and scrub animation timelines, tweak live props (colors, text, speed, springiness), compare side-by-side or with an interactive split slider, and copy source code.
- **Honest verification**: Strict `tsc --noEmit`, runtime/network hygiene, dimension-mismatch blocking, foreground-cropped region MAE, real `prefers-reduced-motion` pause checks, clock-frozen pointer sweeps, ARIA keyboard checks, and zero false positives on missing references.
- **Local-first & private**: Runs locally via Playwright/Chromium, `esbuild`, `sharp`, `pixelmatch`, and (for video/GIF) Python + FFmpeg. No paid API keys. No ML model downloads. Captured artifacts stay in `.uui/`.

---

## Installation

### 1. Install the Agent Skill (one command)

```bash
npx skills add pranavk429/unmake-ui
```

> Cloning the repository alone does not register the skill with your coding agent; use `npx skills add` or copy `skills/unmake-ui` into your agent's skills directory (for example, `~/.agents/skills/unmake-ui`).

### 2. Install Local Tooling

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
- **Existing Project:** `"$unmake-ui Recreate this pricing card and add it to my Next.js landing page"`
- **Follow-Up Customization:** `"Make it purple, soften the springiness, change the labels, and make it responsive on mobile"`

---

## Supported Targets & Honest Verification Matrix

| Target | `--target` | Status | What Is Verified |
|---|---|---|---|
| **React + TypeScript** | `react` (default) | **Production-Ready & Verified** | Strict `tsc --noEmit --strict`, local `esbuild` bundle of delivered `Component.tsx`, Chromium render, pixel/foreground MAE, ARIA keyboard, `prefers-reduced-motion`, zero external requests |
| **Plain HTML / CSS / ESM** | `html` | **Production-Ready & Verified** | Direct ESM `<script type="module">` mount of delivered `Component.js` in Chromium, runtime/console/XSS/visual checks |
| **Vue 3 SFC** | `vue` | **Experimental** | Source-generated across DOM, Motion, SVG Glass, and full-manifest WebGL2; not runtime-verified in a Vue host |
| **Svelte 5** | `svelte` | **Experimental** | Source-generated across DOM, Motion, SVG Glass, and full-manifest WebGL2; not runtime-verified in a Svelte host |
| **Framer Code Component** | `framer` | **Experimental** | Source-generated with strategy-tailored `addPropertyControls`; not runtime-verified inside Framer Studio |
| **SwiftUI + `.metal`** | `swiftui` | **Experimental** | Source-generated with `struct UuiParams` Metal transpiler & `Float(...)` casts; not compiled/verified on Apple devices |
| **React Native + Skia** | `rn-skia` | **Experimental** | Source-generated with SkSL transpiler & Reanimated clock; not compiled/verified on mobile devices |
| **Flutter + Impeller** | `flutter` | **Experimental** | Source-generated with GLSL 460 + full `floatOffset` bindings; not compiled/verified with Flutter SDK |

---

## How It Works

```text
Live URL or Video/GIF
   │
   ├─► capture-url.mjs    (target-scoped DOM, ::before/::after, @layer/@keyframes, SVG filters,
   │                       WebGL/WebGPU render-pass DAG, state diffs, SSRF guard, --passive mode)
   ├─► analyze-video.py   (memory-safe streaming decode, Otsu/MAD segmentation, multi-object
   │                       Hungarian tracking, per-phase spring/bezier fitting, optical inversion)
   │
   ▼
.uui/component.ir.json    (Universal Component IR v3.0 — strategy, provenance, structure, trajectories, optics)
   │
   ├─► inspect.mjs        (compact <=80-line queries: ir, summary, structure, style, shaders, motion, diff)
   ├─► autotune.mjs       (optional local WebGL2 inverse solver for built-in shader archetypes;
   │                       preserves captured shaders & strictly rejects regressions)
   ├─► emit.mjs           (4 first-class paths: DOM, Motion/Trajectories, SVG Glass, WebGL2/Captured;
   │                       bundles delivered Component.tsx into interactive preview.html workbench)
   └─► verify.mjs /       (strict tsc, Chromium ?bare=1 diff, foreground MAE, sizeMismatch gate,
       improve.mjs         ARIA keyboard, 350ms reduced-motion freeze, rollback-safe improvement loop)
```

---

## Benchmarks (34 Real Cases)

Full methodology, environment details, and every single passing and failing case are published in **[benchmarks/BENCHMARK.md](benchmarks/BENCHMARK.md)** and **[benchmarks/results.json](benchmarks/results.json)** (reproducible via `npm run benchmark`).

Measured on **strictly unassisted first-pass** execution (no manual coding-agent refinement yet) against real strict-TS-compiled React components in Chromium:

| Category | Cases | `READY` | `READY w/ Sub` | `NOT READY` | Strict TS | Zero Runtime Errors | Avg MAE |
|---|---:|---:|---:|---:|---:|---:|---:|
| **Everyday UI** | 12 | 5 | 6 | 1 | 12 / 12 | 12 / 12 | 8.23 |
| **Motion & Interaction** | 8 | 4 | 3 | 1 | 8 / 8 | 8 / 8 | 5.78 |
| **Advanced Visual Effects** | 6 | 2 | 1 | 3 | 6 / 6 | 6 / 6 | 30.05 |
| **Held-Out / Unfamiliar Complex** | 4 | 1 | 3 | 0 | 4 / 4 | 4 / 4 | 9.05 |
| **Negative & Security Gates** | 4 | 4 / 4 passed | — | 0 | — | — | — |
| **Total Positive (30)** | **30** | **12 (40.0%)** | **13 (43.3%)** | **5 (16.7%)** | **30 / 30 (100%)** | **30 / 30 (100%)** | **12.05** |

- **Combined first-pass pass rate (`READY` + `READY WITH SUBSTITUTIONS`)**: **25 / 30 (83.3%)**
- **Keyboard control audit**: **9 / 9** tested interactive controls passed
- **`prefers-reduced-motion` freeze audit**: **30 / 30** passed
- **HTML ESM cross-target subset**: **6 / 6** mounted with zero runtime errors
- **Negative & security gates**: **4 / 4** passed (missing ref fails, missing selector fails, XSS payloads execute 0 scripts across React + HTML, stationary fake build fails animated video gate)

---

## Honest Limitations

- **First-pass gaps that still benefit from coding-agent refinement (5 / 30 benchmark cases)**:
  - Native `<input type="range">` browser shadow-DOM chrome (`Range Slider`) differs across Chromium defaults and needs custom track/thumb styling.
  - Rotational arc/stroke animations in video (`Looping Spinner GIF`) cannot be expressed purely by translational bounding-box tracks and need SVG stroke-dasharray / CSS rotation synthesis by the coding agent.
  - Complex optical shaders inferred purely from video pixels (`Glass Lens Warp MP4`, `Liquid Metal Ripples MP4`) and SVG displacement cards over busy custom textures (`SVG Displacement Liquid Glass Card`) require agent shader/backdrop tuning beyond first-pass emission.
- **Hidden states & business logic**: A video or passive capture cannot reveal unseen hover/error states, backend API calls, or proprietary logic; `unmake-ui` explicitly reports measured vs. inferred vs. default fields in IR provenance.
- **Multi-pass WebGL / WebGPU & external fonts**: Complex multi-pass FBO pipelines and WebGPU WGSL shaders are captured and surfaced for the agent, but single-pass WebGL2 emission approximates the final pass only. Licensed remote web fonts are not hotlinked; local fallbacks are substituted and disclosed.
- **Experimental targets**: `vue`, `svelte`, `framer`, `swiftui`, `rn-skia`, and `flutter` outputs are source-generated and structurally tested, but not compiled or visually verified on native/framework runtimes.

---

## Security & Responsible Extraction

- External sites and recordings are treated as untrusted input.
- `capture-url.mjs` blocks private/loopback/link-local/metadata IPs by default (pass `--allow-local` only for your own local dev servers) and supports `--passive` / `--no-interact` for read-only extraction.
- All emitted HTML, CSS, and inline script JSON are strictly escaped/sanitized; shader file loading and the local static server enforce `realpath` containment.
- Do not use `unmake-ui` to bypass logins, paywalls, or CAPTCHAs, or to redistribute copyrighted third-party assets without permission. See [SECURITY.md](SECURITY.md).

---

## Troubleshooting

- **`doctor.mjs` reports missing Chromium**: Run `npx --prefix "$SCRIPTS" playwright-core install chromium` or install Google Chrome/Edge/Brave.
- **`Refusing private/local URL` error**: Add `--allow-local` when inspecting `http://localhost:...` or `http://127.0.0.1:...`.
- **Long or high-res video clips**: Trim clips to the specific 1–5 second interaction; `analyze-video.py` caps analysis to 240 frames / 960px max dimension by default (`--max-analysis-frames`, `--analysis-max-dim`) to keep RAM usage bounded.
- **Stale verification artifacts**: Always pass explicit `--ref-url` or `--ref-video` when reusing a workspace.

---

## Contributing & License

Contributions, bug reports with minimal authorized fixtures, and new benchmark cases are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md).

Licensed under the [MIT License](LICENSE) — Pranav ([@pranavk429](https://github.com/pranavk429)).
