# unmake-ui

An Agent Skill for reverse-engineering UI components from either a live website URL or a video/GIF recording into plug-and-play component code.

It inspects live components locally with Playwright and Chrome DevTools Protocol (computed layout/styles, WebGL/GLSL shaders, SVG filter chains, CDP event-listener slices, and pointer/drag/widget states), analyzes video/GIF recordings locally with FFmpeg, NumPy, SciPy, and Pillow (native-PTS frames, spring vs cubic-bezier curve fitting via BIC, lens-warp and RGB dispersion measurement, and 2D FFT ripple/band analysis), and verifies rebuilt web components frame-by-frame and live in Chromium.

Default output is React + TypeScript + Tailwind. Also supports plain HTML/CSS/JS, Framer Code Components (`addPropertyControls`), Vue, Svelte, SwiftUI + `.metal` shaders, React Native + Skia/Reanimated, and Flutter `FragmentProgram`.

## Install

```bash
npx skills add pranavk429/unmake-ui
```

Or install manually:

```bash
git clone https://github.com/pranavk429/unmake-ui.git
cd unmake-ui
npm run setup
npm run doctor
```

Then symlink or copy `skills/unmake-ui` into your agent's skills directory (`~/.agents/skills/`, `~/.claude/skills/`, `~/.config/opencode/skills/`, `~/.codex/skills/`, `~/.cursor/skills/`, or `~/.gemini/antigravity-cli/skills/`).

## Try it

From a live URL:

```text
Extract the liquid glass dock from https://example.com as a React + Tailwind component
```

From a local video or GIF:

```text
Recreate the liquid metal badge interaction in ./clip.mp4 as a Framer Code Component
```

Targeting mobile shaders:

```text
Reverse engineer the glass card in ./demo.gif into SwiftUI with a .metal shader
```

## Requirements

- Node.js 20 or newer.
- A local Chromium-based browser (Playwright Chromium, Google Chrome, Edge, Brave, or Arc). If none is installed: `npx playwright-core install chromium`.
- For video/GIF analysis: Python 3.9+, `ffmpeg` and `ffprobe` on `PATH`, and `pip install -r skills/unmake-ui/scripts/requirements.txt` (`numpy`, `scipy`, `pillow`).
- No external API keys are required.

## Scripts

All scripts live in [`skills/unmake-ui/scripts/`](skills/unmake-ui/scripts) and print `--help`.

- `doctor.mjs` checks Node.js, npm packages, Chromium discovery, Python 3, NumPy/SciPy/Pillow, and `ffmpeg`/`ffprobe`.
- `capture-url.mjs` isolates a live component (`--selector`), captures component and context crops, extracts computed styles and design tokens, hooks WebGL/GLSL shaders and uniforms, records SVG filter chains (`feDisplacementMap`, `feTurbulence`, `feColorMatrix`), slices attached event listeners via CDP `DOMDebugger.getEventListeners`, and probes hover, press, pointer-sweep, drag, and widget states.
- `analyze-video.py` decodes native-PTS frames from video or GIF inputs, detects key motion peaks, tracks centroids and spatial/temporal phase, fits spring vs cubic-bezier vs oscillation curves via BIC, measures lens refraction warp and RGB chromatic rim dispersion, and measures 2D FFT ripple frequency, reflection band contrast, and iridescence.
- `verify.mjs` verifies a built component preview in Chromium using deterministic `window.renderAt(t, params)` frame diffs against reference frames (MAE, pixel mismatch %, diff heatmaps, side-by-side contact sheet) plus live hover, press, pointer-sweep, drag, reduced-motion, console, and network checks.
- `inspect.mjs` queries `.uui/` in compact slices (`summary`, `style`, `shaders`, `svg-filters`, `handlers`, `motion`, `material`, `curves`, `warp`, `diff`) of at most 80 lines each.

## Working files

During a run, artifacts are written to `.uui/` in the project root:

```text
.uui/
├── url/      component.png, context.png, blueprint.json, tokens.json, forensics.json, probe.json, shaders/*.glsl, svg-filters/*.svg, handlers/*.js
├── video/    scene.json, overview.png, frames/*.png, motion.json, curves.json, warp.json, material.json, diagnostics/
└── verify/   report.json, contact-sheet.png, frames/*.png, diffs/*.png, live-probe.json
```

## Tests

The repository includes an end-to-end test suite covering `doctor`, a real Liquid Glass SVG displacement + refraction fixture, a real Liquid Metal WebGL2 shader fixture, synthetic animated GIF/MP4 clips (spring motion, lens refraction + RGB dispersion, periodic ripples), deterministic `renderAt(t)` frame verification, and `inspect.mjs` queries:

```bash
npm run setup
npm test
```

## Limits

- Live URL capture works on public pages only. Pages behind logins, paywalls, or anti-bot challenges are out of scope.
- Web targets (React/Tailwind, HTML/CSS/JS, Framer, Vue, Svelte) are verified live in Chromium. Mobile targets (SwiftUI + `.metal`, React Native + Skia/Reanimated, Flutter `FragmentProgram`) are translated from the verified shader, optical, and spring parameters and require a native simulator or device for on-target pixel verification.
- Heavy video compression, low frame rates, or obstructed backgrounds reduce the precision of lens-warp and subpixel RGB dispersion estimates.
- Proprietary fonts and copyrighted artwork are not redistributed; substitute open fonts and clean assets when shipping.

## License

[MIT](LICENSE) — Pranav ([@pranavk429](https://github.com/pranavk429))
