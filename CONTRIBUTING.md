# Contributing

## Setup

```bash
npm run setup
npm run doctor
npm test
```

For the video/GIF analysis pipeline, ensure Python 3.9+, FFmpeg (`ffmpeg` and `ffprobe`), and the packages in `skills/unmake-ui/scripts/requirements.txt` (`numpy`, `scipy`, `pillow`) are installed.

## Guidelines

- Keep both URL and video/GIF pipelines runnable locally with zero external API keys.
- Keep `skills/unmake-ui/SKILL.md` under 180 lines; put detailed optical, shader, motion, and export specifications in `skills/unmake-ui/references/`.
- Write full artifacts to `.uui/` and keep stdout and `inspect.mjs` queries compact (at most 80 lines per query).
- Add or update coverage in `skills/unmake-ui/scripts/test/` for script changes, and verify `npm test` passes before opening a PR.
