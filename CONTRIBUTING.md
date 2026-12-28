# Contributing

## Prerequisites

- Node.js >= 20.9.0
- Python >= 3.9
- FFmpeg (`ffmpeg` and `ffprobe`)
- Python packages from `skills/unmake-ui/scripts/requirements.txt` (`numpy`, `scipy`, `pillow`)

## Setup & Verification

```bash
npm run setup      # runs npm ci --prefix skills/unmake-ui/scripts
npm run doctor     # checks local runtime prerequisites (add -- --json for machine-readable output)
npm test           # unit + end-to-end tests
npm run benchmark  # full 34-case benchmark suite (slower; writes tracked benchmarks/ results)
```

Both the URL and video/GIF pipelines must remain runnable locally with zero external API keys.

## Guidelines

- Keep `skills/unmake-ui/SKILL.md` at or under 200 lines; put detailed optical, shader, motion, export, and verification specifications in `skills/unmake-ui/references/`.
- Keep `inspect.mjs` queries compact: at most 80 lines per query/command. Write full artifacts to `.uui/` and query summaries through `inspect.mjs`.
- Add or update coverage in `skills/unmake-ui/scripts/test/` for script changes.
- Do not include machine-local paths (for example absolute home-directory paths, `file://` links, or personal config paths) or `.uui/` captures in PRs. `benchmarks/` results remain tracked when intentionally regenerated.
- Security issues must be reported privately per `SECURITY.md`; never attach private tokens, cookies, or unauthorized third-party assets to issues or PRs.

## Honest Verification

Before opening a PR, run the relevant checks (`npm run doctor`, `npm test`, and `npm run benchmark` when behavior or performance claims change) and report the exact commands and outcomes in the PR description. Do not claim tests, benchmarks, or visual fidelity results you did not actually run. Include real `verify.mjs` / `inspect.mjs diff` output when making fidelity claims, and disclose known failures or limitations.
