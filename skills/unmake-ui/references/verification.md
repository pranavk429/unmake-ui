# Verification, Automated Improvement & Honest Verdicts (v3.0)

Never declare a component ready from code review alone. Always run `verify.mjs` in Chromium against an explicit reference and inspect both numeric metrics (`inspect.mjs diff`) and the visual comparison strip (`.uui/verify/contact-sheet.png`).

## 1. Deterministic `window.renderAt(t, params)` & `?bare=1` Isolation

- **`?bare=1` stage isolation**: `emit.mjs` builds an interactive preview workbench in `preview.html` (prop controls, code viewer, diff tab). When `verify.mjs --serve` opens the page, it loads `?bare=1` (or isolates `[data-uui-target]`) so workbench chrome never contaminates screenshots or bounding boxes.
- **Deterministic seek (`window.renderAt(t, params)`)**: Wall-clock `requestAnimationFrame` timestamps drift between runs. Exposing `window.renderAt(t, params)` pauses live RAF during verification, evaluates exact spring/trajectory/shader state at timestamp `t` (seconds), and renders synchronously. `verify.mjs` also audits determinism by re-seeking and holding a timestamp to verify frames do not drift.

## 2. Running Verification

Always use the built-in `--serve` flag so edited React components are auto-rebuilt via local `esbuild` and the temporary HTTP server shuts down cleanly:

```bash
# Against a live URL capture (.uui/url/component.png):
node "$SCRIPTS/verify.mjs" --serve ./output --ref-url .uui/url

# Against a video/GIF analysis (.uui/video/scene.json + extracted frames):
node "$SCRIPTS/verify.mjs" --serve ./output --ref-video .uui/video

# Against a single explicit PNG reference:
node "$SCRIPTS/verify.mjs" --serve ./output --ref-image ./ref.png

# Inspect compact <=80-line report & ranked fixes:
node "$SCRIPTS/inspect.mjs" diff
```

Always pass an explicit `--ref-url`, `--ref-video`, or `--ref-image` when reusing a workspace. Missing explicit reference paths hard-fail immediately instead of silently falling back to stale artifacts; omitting a reference altogether runs preview-health checks only and returns `UNVERIFIED` (never `READY` or `READY WITH SUBSTITUTIONS`).

## 3. What v3.0 `verify.mjs` Audits

1. **Strict TypeScript Compilation (`tsc --noEmit`)**: For React/TypeScript outputs, confirms the delivered `Component.tsx` compiles cleanly under strict mode before or alongside browser verification.
2. **Exact Dimension & Foreground-Region Comparison**: Compares aligned regions without silently stretching wrong dimensions. A `sizeMismatch` blocks `READY`. For video clips with moving subjects, evaluates both full-stage frames and foreground-cropped regions, always including the first and last frames (`[t_0, ..., t_end]`).
3. **Semantic Zone Diagnostics**: Computes `silhouetteIoU`, zone MAE (`background`, `interior`, `bevel`, `rim`), `rimBias`, `contrastDelta`, and `chromaRimDelta`, generating ranked `nextFixes[]`.
4. **Animated-Reference Motion Gate (`framesVary`)**: When the reference video actually changes over time, a static build (frames that do not change across timestamps) is flagged as a blocker (`NOT READY`).
5. **Real `prefers-reduced-motion: reduce` Stability Check**: Opens a reduced-motion browser context and captures multiple samples across ~350ms. Passes only if runtime errors are zero **and** the component actually stays visually and geometrically stable (no drifting animation or bounding-box shift).
6. **Clock-Frozen 5-Point Pointer Sweep & Interactions**: Freezes time while sweeping the pointer across 5 points so time-varying shaders cannot fake pointer reactivity. Also probes hover, press (`pointerdown`), drag, and ARIA controls (`role="tab"` click + Arrow/Home/End keyboard selection, `role="switch"` toggle state).
7. **Multi-Instance ID Safety & Clean Unmount**: Confirms mounting multiple instances does not suffer SVG filter/clip ID collisions (enforcing `useId()` / unique per-instance IDs) and tearing down the component releases RAF loops, observers, and WebGL contexts without errors.
8. **Runtime & Trust Hygiene**: Requires `0` console errors, `0` uncaught page errors, `0` failed requests, and `0` external network/CDN requests.

## 4. Local GPU Autotuner Loss & `improve.mjs` Loop

- **Autotuner loss function (`autotune.mjs`)**: Evaluates candidate shader uniforms on local Chromium WebGL2 using a 4-term image loss: `0.45 * RGB_L1 + 0.25 * (1 - luma_SSIM) + 0.20 * edge_gradient_L1 + 0.10 * (R - B)_chroma_L1`. It evaluates the actual renderer baseline first and keeps tuned parameters **only if** `lossAfter < lossBefore - 1e-4`, rolling back automatically otherwise. Stock-archetype tuning is skipped for `captured-glsl` shaders so measured constants are preserved.
- **Bounded automated improvement (`improve.mjs`)**: Runs a capped inspect -> patch -> verify loop (max 3 iterations) targeting ranked `nextFixes[]` (sizing/geometry, tokens, shader tuning) while preserving a snapshot of the best verified output and rolling back any regression.

## 5. Honest Readiness Verdicts & Exit Codes

- **`READY`**: Explicit reference compared, TypeScript compile check passed (if applicable), zero size mismatches, `meanMAE <= 8/255`, `meanMismatchPercent <= 5%`, `framesVary` satisfied for animated refs, live controls/ARIA/reduced-motion passed, zero runtime/external errors.
- **`READY WITH SUBSTITUTIONS`**: Explicit reference compared, compilation/runtime/interactions/reduced-motion pass, `meanMAE <= 18/255` and `meanMismatchPercent <= 15%` (or documented open-font, background, or experimental target substitutions).
- **`NOT READY`**: Any blocker—compile failure, runtime/console/external error, `sizeMismatch`, static build on an animated reference, broken tab/switch/reduced-motion check, or visual diff above threshold. Exits **non-zero** (pass `--strict` in CI to also require `READY` rather than `READY WITH SUBSTITUTIONS`).
- **`UNVERIFIED`**: No explicit reference supplied, `--no-live` skipped interaction/reduced-motion audits, or remote origin restricted live probing. Never promoted to `READY`.
