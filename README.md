# unmake-ui

An agent skill for reverse-engineering UI from a live URL or short recording into working, interactive code.

[![skills.sh](https://skills.sh/b/pranavk429/unmake-ui)](https://skills.sh/pranavk429/unmake-ui)
[![CI](https://github.com/pranavk429/unmake-ui/actions/workflows/ci.yml/badge.svg)](https://github.com/pranavk429/unmake-ui/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-neutral.svg)](LICENSE)

<!-- Drag and drop your launch demo video here when editing on GitHub -->

Give your coding agent a public URL or a short `.mp4` / `.gif` clip. `unmake-ui` inspects the DOM, hover and press states, fonts, motion curves, and WebGL shaders locally, then opens a live preview studio where you can interact with the result, compare it against the original, tweak props, and export clean code when you're ready.

Everything runs on your machine using Chromium, `esbuild`, and FFmpeg. No API keys or external services.

## What you can throw at it

It works on everyday controls (buttons, toggles, tab bars, menus, cards), but the main reason it exists is for the harder stuff that screenshots alone usually flatten into static boxes:

- WebGL and GLSL shaders (liquid metal, chrome, holographic foil, fluid and aurora canvases, heavy shader footers)
- Optical effects like SVG `feDisplacementMap` glass and WebGL refraction
- Spring animations, morphing pills, sliding indicators, and pointer-driven physics
- Micro-interactions like magnetic buttons, 3D hover tilt cards, custom cursors, and floating docks
- Interactive UI components from either a live page or a short screen recording

## Install

Follows the [Agent Skills](https://agentskills.io/) format, so it works with Claude Code, Codex, Cursor, Antigravity, OpenCode, Windsurf, and Gemini CLI.

Using the [skills](https://github.com/vercel-labs/skills) CLI:

```bash
npx skills add pranavk429/unmake-ui
```

In Claude Code via the plugin marketplace:

```bash
/plugin marketplace add pranavk429/unmake-ui
/plugin install unmake-ui
```

Or with the GitHub CLI:

```bash
gh skill install pranavk429/unmake-ui
```

### Local dependencies

Node.js >= 20.9 is required. Run this once after installing the skill:

```bash
SCRIPTS="$HOME/.agents/skills/unmake-ui/scripts"
npm ci --prefix "$SCRIPTS"
npx --prefix "$SCRIPTS" playwright-core install chromium # skip if Chrome or Chromium is already installed
node "$SCRIPTS/doctor.mjs" --url-only
```

If you also want to reverse-engineer from video or GIF recordings, install FFmpeg and the Python dependencies:

```bash
python3 -m venv "$SCRIPTS/.venv"
source "$SCRIPTS/.venv/bin/activate"
pip install -r "$SCRIPTS/requirements.txt"
node "$SCRIPTS/doctor.mjs"
```

## How it works

Give your agent a link or a clip:

```text
$unmake-ui Recreate the liquid metal shader button on https://example.com
```

```text
$unmake-ui Recreate this spring tab bar from ./recording.mp4
```

From there, the workflow stays out of your way:

1. **Capture.** On a live URL, a local Chromium daemon grabs styles, `:hover` / `:active` / `:focus-visible` state diffs, local `.woff2` fonts, SVG filters, and captured WebGL shaders. On a video or GIF, FFmpeg and SciPy pull key motion beats, fit spring or bezier curves, and crop 1:1 reference tiles so small text and borders stay crisp.
2. **Live studio.** Instead of dumping hundreds of lines into chat right away, it starts a local preview at `http://127.0.0.1:4173`. You can test real hover, click, and drag interactions, switch between side-by-side, onion-skin, and split-wipe compare modes, and adjust component props from a live tweaks panel. Any edit you ask for reloads in ~40ms.
3. **Export.** When it looks right, ask to export. It runs `tsc --noEmit --strict`, strips the preview wrapper, and writes clean standalone React + TypeScript (or HTML/CSS/ESM, plus an optional ZIP). Translation guides for Vue, Svelte, Framer, SwiftUI, React Native Skia, and Flutter are included under `references/`.

## Caveats

- Video recordings can only show what's visible in the clip; unseen states or backend logic still need to be added by hand.
- Paid remote web fonts aren't hotlinked. If a font can't be captured locally, it falls back cleanly and tells you.
- Doesn't bypass logins, paywalls, CAPTCHAs, or DRM. Only use it on public pages or assets you have permission to inspect. See [SECURITY.md](SECURITY.md).

## Developing locally

```bash
git clone https://github.com/pranavk429/unmake-ui.git
cd unmake-ui
npm run setup
npm run doctor
npm test
```

See [CONTRIBUTING.md](CONTRIBUTING.md) and [CHANGELOG.md](CHANGELOG.md).

## License

MIT
