# Verification, Automated Improvement & Honest Verdicts (v3.0)

Never declare a component ready from code review alone. Always run `verify.mjs` in Chromium against an explicit reference and inspect both numeric metrics (`inspect.mjs diff`) and the visual comparison strip (`.uui/verify/contact-sheet.png`).

## 1. Deterministic `window.renderAt(t, params)` & `?bare=1` Isolation

- **`?bare=1` stage isolation**: `emit.mjs` builds an interactive preview workbench in `preview.html` (prop controls, code viewer, compare tab). When `verify.mjs --serve` opens the page, it loads `?bare=1` (or isolates `[data-uui-target]`) so workbench chrome never contaminates screenshots or bounding boxes.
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

## 3. Explicit Check States

Every audit in `report.json` (`checks.*` and `compileCheck.status`) reports one of five explicit states—never a skipped check disguised as passed:

| State | Meaning |
|---|---|
| `PASS` | The check ran and met its requirements. |
| `FAIL` | The check ran and violated a requirement (blocks readiness → `NOT READY`). |
| `SKIPPED` | A check the run could not perform (for example `--skip-typecheck`, `--no-live`) and therefore cannot support a `READY` verdict → `UNVERIFIED`. |
| `NOT_APPLICABLE` | The check does not apply to this target or reference (for example TypeScript compilation on plain HTML, motion gate on a static URL reference) → neutral, does not downgrade readiness. |
| `UNVERIFIED` | The check could not be observed/evaluated (for example no explicit reference, remote-origin probe restrictions, unavailable `tsc`) → `UNVERIFIED`. |

Check family: `visual`, `geometry`, `compilation`, `runtimeHealth`, `previewConsistency`, `motion`, `reducedMotion`, `functionalBehavior`, `accessibility`, and `integrationReadiness`. Visual `PASS` with documented substitutions is surfaced as `PASS_WITH_SUBSTITUTIONS` in summaries.

- **`--skip-typecheck` never yields `READY` on React `.tsx`**: compilation is recorded as `SKIPPED`, its reason is attached, and the verdict is capped at `UNVERIFIED` (exit 0 only if preview/runtime health is otherwise clean). On plain HTML/JS targets, compilation is `NOT_APPLICABLE` (no TypeScript files), not skipped, so HTML can still reach `READY`.
- **`--no-live`** marks reduced-motion, functional behavior, and accessibility `SKIPPED`, capping the verdict at `UNVERIFIED`.

## 4. What v3.0 `verify.mjs` Audits

1. **Strict TypeScript Compilation (`tsc --noEmit --strict`)**: For React/TypeScript outputs, confirms the delivered `Component.tsx` (plus `Example.tsx`/`preview-entry.tsx` and any local `.ts`/`.tsx` helpers) compiles cleanly under strict mode. Skips symlinked `.tsx` files that escape the serve directory. Plain HTML reports `NOT_APPLICABLE`.
2. **Exact Dimension & Foreground-Region Comparison**: Compares aligned regions without silently stretching wrong dimensions. A `sizeMismatch` blocks `READY`. For video clips with moving subjects, evaluates both full-stage frames and foreground-cropped regions, always including the first and last frames (`[t_0, ..., t_end]`).
3. **Semantic Zone Diagnostics**: Computes `silhouetteIoU`, zone MAE (`background`, `interior`, `bevel`, `rim`), `rimBias`, `contrastDelta`, and `chromaRimDelta`, generating ranked `nextFixes[]`.
4. **Animated-Reference Motion Gate (`framesVary`)**: When the reference video actually changes over time, a static build (frames that do not change across timestamps) is flagged as a blocker (`NOT READY`).
5. **Preview Consistency (`previewConsistency`)**: For React candidate directories (`preview-entry.tsx`, `.tsx` sources, or `preview.bundle.js`), checks that the served bundle is current and rebuildable. `lib/static-server.mjs` recursively tracks source dependencies (`.tsx`, `.ts`, `.jsx`, `.css`, imported helpers) and rebuilds `preview.bundle.js` from `preview-entry.tsx` via local `esbuild`; a stale, unbuildable, or esbuild-error bundle makes `previewConsistency` `FAIL` (blocks `READY`). A prebuilt bundle with no `preview-entry.tsx` cannot be rebuilt and fails if stale; plain static/HTML targets report `NOT_APPLICABLE`.
6. **Real `prefers-reduced-motion: reduce` Stability Check**: Opens a reduced-motion browser context and captures multiple samples across ~350ms. Passes only if runtime errors are zero **and** the component actually stays visually and geometrically stable (no drifting animation or bounding-box shift).
7. **Clock-Frozen 5-Point Pointer Sweep & Interactions**: Freezes time while sweeping the pointer across 5 points so time-varying shaders cannot fake pointer reactivity. Also probes hover, press (`pointerdown`), drag, and ARIA controls (`role="tab"` click + Arrow/Home/End keyboard selection, `role="switch"` toggle state).
8. **Reference-Compared Behavioral Audits**: When the IR/reference exposes observed behavior, the same actions are performed on the reference and the build and mismatches block readiness:
   - **Accordions**: clicks each trigger and compares the revealed answer text per question (a different question must never reuse another question's answer) plus whether the reference kept multiple panels open simultaneously or enforced single-open.
   - **Pointer tilt / magnetic buttons**: checks opposite horizontal/vertical transform signs at 20% vs 80% of the element width; identical transforms (frozen effect) or reversed direction fail.
   - **Steppers**: verifies decrement/increment buttons update the numeric display, preserves the initial value, and rejects tab/radio misclassification.
   - **Checkboxes + labels**: preserves count, initial checked states, and label-click toggling (disconnected labels fail).
   - **Radio groups**: verifies `radiogroup`/`radio` semantics (never tabs), exclusive selection, initial checked option, and arrow-key navigation.
   - **Dropdowns**: verifies trigger toggle + `aria-expanded`, menu item count, and visible item labels against the reference (including conditionally mounted items captured on open).
   - **Forms**: accessible label linkage, single `aria-label`/attribute emission (no duplicate JSX props), and validation attrs.
   When an outcome cannot be observed in the reference, it is reported as `inferred`/unobserved rather than claimed as verified.
9. **Multi-Instance ID Safety & Clean Unmount**: Confirms mounting multiple instances does not suffer SVG filter/clip ID collisions (enforcing `useId()` / unique per-instance IDs) and tearing down the component releases RAF loops, observers, and WebGL contexts without errors.
10. **Runtime & Trust Hygiene**: Requires `0` console errors, `0` uncaught page errors, `0` failed requests, and `0` external network/CDN requests.

## 5. Local GPU Autotuner Loss & `improve.mjs` Loop

- **Autotuner loss function (`autotune.mjs`)**: Evaluates candidate shader uniforms on local Chromium WebGL2 using a 4-term image loss: `0.45 * RGB_L1 + 0.25 * (1 - luma_SSIM) + 0.20 * edge_gradient_L1 + 0.10 * (R - B)_chroma_L1`. It evaluates the actual renderer baseline first and keeps tuned parameters **only if** `lossAfter < lossBefore - 1e-4`, rolling back automatically otherwise. Stock-archetype tuning is skipped for `captured-glsl` shaders so measured constants are preserved.
- **Bounded automated improvement (`improve.mjs`)**: Runs a capped inspect → patch → verify loop (default 3 iterations) targeting ranked `nextFixes[]` (sizing/geometry, background/tokens, shader tuning). Always pass explicit arguments matching the emitted build: `node "$SCRIPTS/improve.mjs" --out ./output --target react --ref-url .uui/url` (or `--ref-video .uui/video` / `--ref-image`).
  - **Upfront validation & stale-report rejection**: IR and reference inputs are validated before any file is touched; missing or escaping reference paths fail immediately. Every candidate run uses a fresh isolated `mkdtemp()` workspace and fresh verify directory with a newly generated `report.json`, and requires matching reference provenance, so an old passing report can never be reused as evidence.
  - **User-edit protection**: An existing non-empty `--out` must be a recognizable unmake-ui build (non-build directories, unsafe paths, and symlink escapes are refused). The existing build is verified in isolation as the baseline and is **never** overwritten before a strictly better candidate is confirmed—custom edits survive failed, no-improvement, regressed, and interrupted runs byte-for-byte.
  - **Isolated candidate staging, atomic promotion & rollback**: Each fix iteration is emitted and verified in its own staged directory; only a non-regressing candidate that strictly improves the composite score (and keeps compile/functional/preview checks healthy) is promoted. Promotion swaps `--out`, verify output, and IR together via sibling renames with snapshot rollback on error or `SIGINT`/`SIGTERM`; otherwise the best snapshot is restored intact. History is written to `.uui/improve/history.json`.

## 6. Honest Readiness Verdicts & Exit Codes

- **`READY`**: Explicit reference compared, compilation `PASS` (or `NOT_APPLICABLE` for HTML), zero `sizeMismatch`, `meanMAE <= 8/255`, `fgMAE <= 12/255`, `meanMismatchPercent <= 5%`, `framesVary` satisfied for animated refs, preview consistency `PASS`, live controls/ARIA/reference-compared behaviors/reduced-motion passed, zero runtime/external errors, and no `FAIL`/`SKIPPED`/`UNVERIFIED` check.
- **`READY WITH SUBSTITUTIONS`**: Explicit reference compared, compilation/runtime/preview/interactions/reduced-motion/reference-compared behavior all pass, `meanMAE <= 18/255`, `fgMAE <= 26/255` and `meanMismatchPercent <= 15%` (with cosmetic differences documented in `verdictReasons`/`nextFixes`). Never used when compilation is skipped.
- **`NOT READY`**: Any blocker or failed check—compile failure, runtime/console/external error, `sizeMismatch`, stale/unbuildable preview bundle, static build on an animated reference, broken controls/ARIA/directionality/reference behavior/reduced-motion, or visual diff above threshold. Exits **non-zero** (pass `--strict` in CI to also require `READY` rather than `READY WITH SUBSTITUTIONS`).
- **`UNVERIFIED`**: No explicit reference supplied, `--skip-typecheck` (compilation `SKIPPED`), `--no-live` (`SKIPPED` live checks), unavailable `tsc`, or remote origin restricted live probing. Never promoted to `READY`.
