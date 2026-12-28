# Contributing

## Prerequisites

- Node.js >= 20.9.0
- Python >= 3.9
- FFmpeg (`ffmpeg` and `ffprobe`)
- Python packages from `skills/unmake-ui/scripts/requirements.txt` (`numpy`, `scipy`, `pillow`)

## Setup & Verification

```bash
npm run setup           # runs npm ci --prefix skills/unmake-ui/scripts
npm run doctor          # checks local runtime prerequisites (add -- --json for machine-readable output)
npm run validate:skill  # validates SKILL.md frontmatter/length (pure Node, zero deps)
npm test                # runs ALL 8 regression suites (see below)
npm run benchmark       # full 34-case benchmark suite (slower; writes tracked benchmarks/ results)
```

`npm test` runs every critical regression suite in order and fails if any suite fails:

```bash
npm run test:unit        # unit tests: common, glsl-debloat, IR v3, shader kernels, static server, 8-target emit
npm run test:integrity   # improve.mjs data integrity: user-edit survival, stale reports, rollback, SIGINT, path safety
npm run test:preview     # preview consistency: recursive rebuilds, stale bundle detection, live Code/Usage tabs
npm run test:video       # video/motion forensics: native/ROI frames, high-res, portrait, VFR, spinners, keyframes
npm run test:semantics   # semantic reconstruction: steppers, checkboxes, radios, forms, accordions, dropdowns, tilt/magnetic
npm run test:export      # customization effectiveness, ZIP contents/atomic replacement, multi-instance React/HTML
npm run test:verifier    # verifier false-positive prevention: broken behavior never reports READY
npm run test:e2e         # end-to-end capture -> emit -> verify, XSS, negative gates, improve, inspect
```

Both the URL and video/GIF pipelines must remain runnable locally with zero external API keys.

## Clean Installation Check

Before release, also exercise a clean temporary copy of the skill (no preinstalled `node_modules`):

```bash
TMP_DIR="$(mktemp -d)"
cp -R skills/unmake-ui "$TMP_DIR/unmake-ui"
npm ci --prefix "$TMP_DIR/unmake-ui/scripts"
node "$TMP_DIR/unmake-ui/scripts/doctor.mjs" --url-only
rm -rf "$TMP_DIR"
```

## Guidelines

- Keep `skills/unmake-ui/SKILL.md` at or under 200 lines and its YAML frontmatter `description` at or under 1,024 characters (currently under 950); put detailed optical, shader, motion, export, and verification specifications in `skills/unmake-ui/references/`.
- Keep `inspect.mjs` queries compact: at most 80 lines per command. Write full artifacts to `.uui/` and query summaries through `inspect.mjs`.
- Add or update coverage in `skills/unmake-ui/scripts/test/` for script changes, and register new regression suites in `package.json` so `npm test` runs them.
- Do not include machine-local absolute paths, local file URL links, personal config paths, or `.uui/` captures in PRs. `benchmarks/` results remain tracked when intentionally regenerated.
- Security issues must be reported privately per `SECURITY.md`; never attach private tokens, cookies, or unauthorized third-party assets to issues or PRs.

## Honest Verification

Before opening a PR, run the relevant checks (`npm run validate:skill`, `npm run doctor`, `npm test`, and `npm run benchmark` when behavior or performance claims change) and report the exact commands and outcomes in the PR description. Do not claim tests, benchmarks, or visual fidelity results you did not actually run. Include real `verify.mjs` / `inspect.mjs diff` output when making fidelity claims, and disclose known failures or limitations.
