# Verification & Honest Readiness Verdicts

Never declare a rebuilt component ready from code review alone. Always run `verify.mjs` against a real local preview in Chromium and inspect both numeric diffs and visual strips.

## 1. Deterministic `window.renderAt(t, params)` Contract

Every web preview page must expose a deterministic seek function before `verify.mjs` runs:

```js
// Set exact animation/shader/physics state at timestamp t (in seconds)
// and optional override params (e.g. { pointer: [0.65, 0.35] }).
window.renderAt = (t, params = {}) => {
  // 1. Pause live RAF loop while seeking so frame capture is 100% deterministic.
  // 2. Evaluate closed-form spring/bezier/shader state at exact time t.
  // 3. Render one frame synchronously (WebGL drawArrays / DOM style update).
};
```

Why this matters: wall-clock `requestAnimationFrame` timestamps drift between Chromium runs. Deterministic `renderAt(t)` lets `verify.mjs` compare exact frame timestamps from `.uui/video/scene.json` or resting/interactive states from `.uui/url/` with reproducible MAE and pixelmatch heatmaps.

## 2. Running Verification

```bash
# Against a live URL capture (.uui/url/component.png):
node "$SCRIPTS/verify.mjs" http://localhost:3000 --selector "[data-uui-target]" --ref-url .uui/url

# Against a video/GIF analysis (.uui/video/scene.json):
node "$SCRIPTS/verify.mjs" http://localhost:3000 --selector "[data-uui-target]" --ref-video .uui/video

# Query compact report (<=80 lines):
node "$SCRIPTS/inspect.mjs" diff
```

Inspect `.uui/verify/contact-sheet.png` (Ref | Build | Diff triptychs) to localize discrepancies:
1. **Silhouette / sizing / corner radius** — fix first; a 4px radius error inflates diff across the entire perimeter.
2. **Optical refraction / reflection band alignment** — tune bevel width, refraction strength, and studio band elevation/contrast.
3. **Chromatic rim & specular highlights** — tune dispersion offset, Fresnel power, and rim stroke.
4. **Motion curve & phase** — match `stiffness`/`damping`, `cubic-bezier`, or carrier `hz` from `inspect.mjs curves` and `inspect.mjs material`.

## 3. Live Interaction & Health Checks

`verify.mjs` automatically audits:
- `consoleErrors == 0`, `pageErrors == 0`
- `failedRequests == 0`, `externalRequests == 0` (no CDN/hotlink leaks)
- Live pointer hover, press (`pointerdown`), 5-point pointer-sweep, and drag response
- Clean render under `prefers-reduced-motion: reduce` with zero errors

## 4. Honest Readiness Verdicts

Always report one exact verdict backed by fresh `verify.mjs` numbers:

- **`READY`**: `0` console/page/network/external errors, `meanMAE <= 8/255`, `meanMismatchPercent <= 5%`, live interactions and reduced-motion pass, and no material compromises.
- **`READY WITH SUBSTITUTIONS`**: `0` console/page/network/external errors, visual diff within `meanMAE <= 18/255` and `meanMismatchPercent <= 15%` (or mobile native export translated from a verified web preview, or open-font/background substitutions explicitly documented).
- **`NOT READY`**: Any runtime error, external hotlink, faked material (e.g. plain blur for liquid glass or flat gradient for liquid metal), broken interaction, or visual diff above threshold.
- **`UNVERIFIED`**: Preview could not be run in Chromium (explain the exact blocker).
