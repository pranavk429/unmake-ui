# Changelog

All notable changes to `unmake-ui` are documented here.

## [4.1.0] — 2026-12-29

### Retina-Sharp Output & Repo Polish

- **Sharp canvas & preview rendering:** Replaced fractional `transform: scale()` viewport zooming in `preview.mjs` with crisp CSS layout zoom, locked native integer DPR (`1` or `2`) on canvases, and added `fwidth()` SDF anti-aliasing guidance.
- **Higher-detail video forensics:** Increased `analyze-video.py` contact-sheet resolution to `640px` width and added 1:1 native lossless `detail-crops.png` output so small typography and hairlines stay sharp.
- **Laplacian sharpness gate:** Added `sharpnessRatio` measurement in `lib/perceptual.mjs` and `verify.mjs` to catch blurry component output automatically.
- **Edge-weighted autotuning:** Upgraded `autotune.mjs` scoring buffer to `144px` with OKLab + Sobel edge weighting.
- **macOS Keychain fix:** Added `--use-mock-keychain` and `--password-store=basic` to the persistent Chromium daemon so macOS never prompts for Chromium Safe Storage passwords.
- **Open-source skill packaging:** Added `.claude-plugin/marketplace.json`, cleaned up legacy v3 docs/artifacts, and updated README, security, contributing, and issue templates for v4.1.

## [4.0.0] — 2026-12-28

### Architecture Rewrite (36.6k → ~6.5k lines)

- **Warm persistent Chromium daemon (`lib/browser.mjs`):** Eliminates cold browser startup (~2s captures instead of 15–30s).
- **Single-pass URL forensics (`capture-url.mjs`):** Auto-Lock + Set-of-Mark scout, 0ms `CSS.forcePseudoState` hover/active/focus diffs, local `.woff2` font harvesting, and multi-pass WebGL/WebGPU DAG + uniform causality capture.
- **Semantic video forensics (`analyze-video.py`):** Extracts motion beats (`Rest → Onset → Peak → Apex → Settle`), fits spring/bezier curves, and writes an annotated contact sheet.
- **Full-bleed Live Studio (`preview.mjs`):** Instant local studio with `esbuild` (~40ms SSE hot reload), TypeScript AST prop auto-discovery (`lib/prop-parser.mjs`) for the Tweaks drawer, and Side-by-Side / Onion-Skin / Split-Wipe Compare modes.
- **Perceptual verification & clean export (`verify.mjs`, `autotune.mjs`, `export.mjs`):** OKLab + Sobel + Silhouette IoU scoring, 60fps & reduced-motion checks, ~1.5s GPU parameter lock, and on-demand strict `tsc` clean code export + atomic ZIP packaging.

## [3.0.0] — 2026-12-28

- Component IR v3.0, local `esbuild` preview workbench, multi-target emitters, SSRF guards, and initial 34-case fixture suite.

## [2.0.0] — 2026-12-23

- Local Inverse-Graphics Compiler with Component IR v2.0, WebGL2 autotuning, and video optical-flow analysis.

## [1.0.0] — 2026-12-18

- Initial release of `unmake-ui`.
