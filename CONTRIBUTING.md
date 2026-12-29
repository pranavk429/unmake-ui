# Contributing

Thanks for helping improve `unmake-ui`.

## Prerequisites

- Node.js >= 20.9.0
- Python >= 3.9 + `ffmpeg` / `ffprobe` (for video/GIF analysis)
- Python packages in `skills/unmake-ui/scripts/requirements.txt` (`numpy`, `scipy`, `pillow`)

## Local Setup & Tests

```bash
npm run setup           # installs script dependencies via npm ci
npm run doctor          # verifies Chromium, Node, Python, and FFmpeg
npm run validate:skill  # checks SKILL.md frontmatter and <=200-line budget
npm test                # runs skill validation and all test suites
```

Individual test suites:

```bash
npm run test:daemon     # persistent Chromium daemon lifecycle
npm run test:core       # perceptual metrics, prop AST parser, helpers
npm run test:url        # live URL capture, state diffs, WebGL hooks, SSRF guard
npm run test:video      # video/GIF beat extraction, detail crops, spring fitting
npm run test:preview    # live preview studio, SSE hot reload, path safety
npm run test:pipeline   # verify, autotune, and clean export/ZIP pipeline
```

## Guidelines

- Keep `skills/unmake-ui/SKILL.md` under 200 lines and its YAML `description` under 1,024 characters. Put detailed domain craft notes in `skills/unmake-ui/references/`.
- Keep `inspect.mjs` output compact (<=80 lines per command) so agents never flood their context window.
- Keep everything runnable locally with zero external API keys.
- Add or update tests in `skills/unmake-ui/scripts/test/` for any script change.
- Never commit `.uui/`, `output/`, machine-local paths, or copyrighted third-party captures.
- Report security issues privately via [SECURITY.md](SECURITY.md).
