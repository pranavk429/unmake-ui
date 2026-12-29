# unmake-ui

Reverse-engineer **WebGL shaders, liquid metal, liquid glass, spring animations, micro-interactions, and interactive UI sections** from any live URL or short video into 60fps interactive code, with a local live preview studio.

[![CI](https://github.com/pranavk429/unmake-ui/actions/workflows/ci.yml/badge.svg)](https://github.com/pranavk429/unmake-ui/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-black.svg)](LICENSE)
[![Node >= 20.9](https://img.shields.io/badge/node-%3E%3D20.9-black.svg)](package.json)

<!-- Drop your launch demo video or GIF here by editing README.md on GitHub and dragging the .mp4 into this line -->

Runs 100% locally with Chromium CDP, `esbuild`, and FFmpeg. No API keys, no cloud uploads, no hosted backend.

---

## Install

Works with **Claude Code**, **Codex**, **Cursor**, **Antigravity**, **OpenCode**, **Windsurf**, and **Gemini CLI** via the open [Agent Skills](https://agentskills.io) format.

### Skills CLI (recommended)

```bash
npx skills add pranavk429/unmake-ui
```

### Claude Code Plugin Marketplace

```text
/plugin marketplace add pranavk429/unmake-ui
/plugin install unmake-ui
```

### Manual install

```bash
git clone https://github.com/pranavk429/unmake-ui.git
cp -R unmake-ui/skills/unmake-ui ~/.agents/skills/unmake-ui
```

### One-time local tooling setup

Install the Node runtime dependencies for the skill scripts (Node.js >= 20.9):

```bash
SCRIPTS="$HOME/.agents/skills/unmake-ui/scripts"
npm ci --prefix "$SCRIPTS"
npx --prefix "$SCRIPTS" playwright-core install chromium   # skip if Chrome/Chromium is installed
node "$SCRIPTS/doctor.mjs" --url-only
```

For **video and GIF** inputs, install FFmpeg and the Python analysis packages:

```bash
python3 -m venv "$SCRIPTS/.venv"
source "$SCRIPTS/.venv/bin/activate"
pip install -r "$SCRIPTS/requirements.txt"
node "$SCRIPTS/doctor.mjs"
```

---

## Usage

Just point your coding agent at a URL or local recording:

```text
$unmake-ui Recreate the liquid metal button on https://example.com
```

```text
$unmake-ui Recreate the spring tab bar from ./recording.mp4
```

```text
$unmake-ui Recreate this glass card and drop it into my Next.js project
```

Once the preview is open, iterate in plain English:

```text
Make the spring snappier, swap the accent to amber, and export clean React code.
```

---

## How it works

1. **Extract (~2s)**
   - **Live URL:** A warm local Chromium daemon locks onto the target element and captures computed styles, 0ms `:hover` / `:active` / `:focus-visible` diffs, local `.woff2` fonts, SVG filters, and multi-pass WebGL/WebGPU shaders with uniform causality.
   - **Video / GIF:** FFmpeg + NumPy/SciPy extract semantic motion beats (`Rest → Onset → Peak → Settle`), fit spring/cubic-bezier physics, and save 1:1 native detail crops so fine borders and typography stay sharp.

2. **Preview and tweak live**
   - Instead of dumping walls of code into chat, the skill launches a full-bleed local studio (`http://127.0.0.1:4173`) built from the actual component file.
   - Toggle **Side-by-Side**, **Onion-Skin**, or **Split-Wipe** comparison against the reference, adjust props live in the auto-generated **Tweaks** drawer (parsed from TypeScript AST), and watch edits hot-reload in ~40ms.

3. **Export on demand**
   - Ask to export when the component feels right. `export.mjs` runs `tsc --noEmit --strict`, strips all studio chrome, and outputs standalone `Component.tsx` + `Component.css` (plus an optional `component.zip`).

---

## What it can reverse-engineer

Not just basic buttons and toggles — `unmake-ui` is built for the high-craft interactions and visual effects that normal prompts flatten into static CSS:

- **Shaders & optical effects:** Multi-pass WebGL/GLSL shaders, liquid metal, chrome, liquid glass (SVG `feDisplacementMap` & WebGL refraction), holographic foil, fluid/aurora canvases, and heavy shader footers.
- **Motion & spring physics:** Spring animations, morphing pills, sliding tab indicators, staggered reveals, elastic loaders, and pointer-driven choreography.
- **Micro-interactions:** Hover/press physics, magnetic buttons, 3D hover tilt cards, custom cursors, floating docks, and interactive bento cards.
- **Interactive UI components:** Segmented controls, dropdown menus, command palettes, navbars, tooltips, toggles, cards, and pricing controls.
- **Export targets:** React + TypeScript (default) and plain HTML/CSS/ESM, with translation references for Vue, Svelte, Framer, SwiftUI + Metal, React Native Skia, and Flutter.

### Design principles

- **Real interaction, not a dead scrubber.** Even when reconstructing from a video, components wire real hover, press, drag, toggle, and keyboard handlers.
- **60fps and retina-sharp.** GPU components default to integer DPR scaling, offscreen `IntersectionObserver` auto-pause, compile-once shaders, and crisp DOM/SVG text over optical canvases.
- **Zero external hotlinks.** Captured fonts and textures are vendored locally so previews and exports never break or phone home.

---

## Repository structure

```text
.claude-plugin/
└── marketplace.json          # Claude Code plugin manifest
skills/
└── unmake-ui/
    ├── SKILL.md              # Skill entry point (<120 lines)
    ├── agents/
    │   └── openai.yaml       # Agent UI metadata
    ├── references/           # On-demand craft guides (glass, metal, physics, GPU, export)
    └── scripts/              # Warm Chromium daemon, capture, video forensics, studio, verify, export
```

---

## Honest limitations

- **Unseen states:** A video or static capture cannot invent hidden error states, backend API calls, or proprietary business logic.
- **Licensed web fonts:** External paid fonts are never hotlinked; if a font cannot be captured locally, a clean fallback is disclosed.
- **No bypasses:** Does not bypass logins, paywalls, CAPTCHAs, or DRM. Only inspect public pages or assets you own or have permission to analyze. See [SECURITY.md](SECURITY.md).

---

## Development

```bash
git clone https://github.com/pranavk429/unmake-ui.git
cd unmake-ui
npm run setup
npm run doctor
npm test
```

Contributions are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) and [CHANGELOG.md](CHANGELOG.md).

## License

[MIT](LICENSE) — built by [Pranav](https://github.com/pranavk429).
