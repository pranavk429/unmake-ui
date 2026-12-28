# unmake-ui v3.0 — Release Readiness Report

**Date:** 2026-12-28
**Base reviewed commit:** `523424de5119942143bb647d15d51a3fa56fb65a`
**Recommended release status:** **`READY FOR PUBLIC BETA WITH DOCUMENTED LIMITATIONS`**

---

## 1. Executive Summary

Every release-blocking finding from the independent pre-launch review (Findings #1–#9) has been resolved, independently reviewed by fresh adversarial reviewers, and verified with automated regression tests, the 34-case official benchmark suite, an independent 30-case unseen evaluation suite, and 4 real-user end-to-end product workflows (clean install → preview → customize → ZIP export → independent React 19 host app integration).

- **Zero known critical data-loss or stale-verification defects remain.**
- **125 / 125** automated regression tests pass across 8 suites (`npm test`).
- **34-case controlled local benchmarks:** `14 READY` (46.7%), `12 READY WITH SUBSTITUTIONS` (40.0%), `26 / 30` combined passing (86.7%), `4 NOT READY`, `30 / 30` strict TypeScript compile, `30 / 30` zero runtime errors, `4 / 4` negative & security gates passed — all under the stricter behavioral verifier.
- **30-case independent unseen evaluation (zero repo hints):** `5 READY` (16.7%), `18 READY WITH SUBSTITUTIONS` (60.0%), `23 / 30` combined passing (76.7%), `7 NOT READY`, `30 / 30` strict TypeScript compile, `30 / 30` zero runtime errors, `0 / 10` video size mismatches, `30 / 30` `prefers-reduced-motion` pass.
- **Real-user E2E product journeys (4 categories):** `4 / 4` clean install + `doctor.mjs`, `4 / 4` live customization (`#ff00aa`) + copied Usage snippets, `4 / 4` extracted ZIP edits updating under the skill auto-bundle server, `4 / 4` HTML export E2Es, and `4 / 4` independent React 19 host app builds with two simultaneous independent instances and zero unmount/remount errors.
- **Skill metadata validation & clean install:** `SKILL.md` description reduced from `1,061` to `912` characters (`<= 1,024` limit); passes both `quick_validate.py` and `npm run validate:skill`, and installs cleanly into an isolated temporary directory.

Because unassisted first-pass reconstruction on arbitrary unseen components still exhibits real-world edge cases (e.g., JS-only clamping bounds, video-inferred complex optical shaders, and plain static servers not rebuilding edited React ZIP bundles automatically), the honest recommendation is **Public Beta with Documented Limitations** rather than an unrestricted general-availability claim.

---

## 2. Original Review Findings & Verified Resolutions

| # | Severity | Original Finding (`523424d`) | Root Cause Fixed | Verification Proof |
|---|---|---|---|---|
| **1** | Critical | `improve.mjs` overwrote user edits before snapshotting and reported `READY` from stale reports on missing references | Added upfront reference/path validation (refusing `--out .`, overlapping paths, symlink escapes), baseline verification of existing builds in isolated temp dirs before any emit, fresh per-candidate staging dirs, exit-code & reference-matching checks, full-tree atomic promotion/rollback (IR + `outDir` + `.uui/verify`), and default `--out ./output` matching `SKILL.md`. | `integrity.test.mjs` (**10 / 10 PASS**): custom marker survival, missing-ref failure with stale `READY` report, regression rollback, `SIGINT` interruption safety, workspace reuse, unsafe `--out` rejection. |
| **2** | High | Preview and standalone app showed different components after editing defaults or unpacking ZIP | Added `preview-entry.tsx` to React `packageFiles`; updated `static-server.mjs` for recursive source tracking and honest `stale`/`esbuild-error` HTTP 500 detection; changed `preview-workbench.mjs` so `liveProps` holds only explicit user overrides (`?bare=1` uses live source defaults) and the Code tab fetches live files (`cache: 'no-store'`). | `preview-workbench.test.mjs` (**7 / 7 PASS**) + `customization-export.test.mjs` (**11 / 11 PASS**) + Workflow B (**4 / 4 PASS**). |
| **3** | High | New `component.zip` retained stale files from a previous component in the same output dir | Replaced in-place `zip` update with fresh temp archive creation (`zip` binary with Python `zipfile` fallback), exact manifest entry verification, and atomic rename to `component.zip`; unrelated user files in `outDir` are untouched. Also added preview files to non-React/HTML `--package` outputs. | `customization-export.test.mjs` atomic ZIP test (**PASS**): emitting HTML `Different` into React `Period` dir yields a ZIP with ONLY `Different` files while preserving unrelated user files. |
| **4** | High | Components earned `READY` while behaving incorrectly (FAQ wrong Q2 answer & closed Q1, frozen tilt card & magnetic button, stepper turned into tabs) | Fixed control classification precedence in `style-utils.mjs`, hidden panel & behavioral probing in `capture-url.mjs`, semantic React/HTML emission in `emit.mjs` (multi-open & per-question accordions, directional tilt/magnetic pointer handlers, working `<output>` steppers, keyboard dropdowns), and reference-compared behavioral audits in `verify.mjs`. | `semantics.test.mjs` (**23 / 23 PASS**) + `verifier-false-positives.test.mjs` (**36 / 36 PASS**) + official benchmarks: FAQ `READY` (MAE 2.79), Tilt Card `READY` (directional verified), Magnetic CTA directional verified. |
| **5** | High | Checkboxes lost checked state & labels, radio groups became tabs, search field failed `tsc` with duplicate `aria-label` (`TS17001`) | Preserved `checked`/`ariaChecked`, `htmlFor`/`forNodeId`, `<select>` `<option>` lists, and input constraints in `style-utils.mjs` → `ir.mjs` → `emit.mjs`; added scoped `useId()` label/input linkage & per-group radio `name`; deduplicated all JSX attributes in `emit.mjs`. | `semantics.test.mjs` (**23 / 23 PASS**): checkboxes (multiple initial checked + label click + disabled lock), radio groups (`role="radiogroup"`/`radio`, multi-group isolation), search form (`tsc --strict` pass), `<select>` options. |
| **6** | High | Large (`1200×600`) and cropped (`222×80`) videos failed 6/6 frames with `sizeMismatch` | Separated analysis resolution (`--analysis-max-dim`) from native cropped output dimensions `(rw, rh)` in `analyze-video.py`; extracted reference keyframes at exact native cropped `(rw, rh)` via memory-safe streaming FFmpeg; auto-expanded default `verify.mjs` viewport for tall/wide references (e.g. `720×1280` portrait mobile); added general polar rotational spinner detection. | `video-motion.test.mjs` (**12 / 12 PASS**): 240×120 GIF, 1200×600 MP4, 1080p MP4, 720×1280 portrait, 222×80 & 420×240 ROI crops, VFR, multi-object, CW/CCW spinners, scale/fade, plus wrong-size negative gate. Unseen eval: **0 / 10** video size mismatches. |
| **7** | Medium | Customization disappeared when copying code and `accentColor` was overridden by captured inline styles | Wired `DEFAULT_ACCENT_COLOR`/`DEFAULT_SURFACE_COLOR`/`DEFAULT_TEXT_COLOR` overrides into React & HTML emitters so customized colors visibly win while default values keep 100% first-pass fidelity; added **Reset**, live **Usage** sub-tab reflecting active overrides, **Copy Usage**, and **Download Customized** in `preview-workbench.mjs`. | `customization-export.test.mjs` (**11 / 11 PASS**) + Workflow B (**4 / 4** `#ff00aa` verified live in workbench and independent React 19 host app). |
| **8** | Medium | `--skip-typecheck` reported `READY` and claimed TypeScript checks passed | Added explicit `checks` map (`PASS`, `FAIL`, `SKIPPED`, `NOT_APPLICABLE`, `UNVERIFIED`) in `verify.mjs`; skipped compilation on `.tsx` files caps verdict at `UNVERIFIED` and never claims TypeScript passed; plain HTML marks compilation `NOT_APPLICABLE`. | `verifier-false-positives.test.mjs` tests 9a, 9b, 10a, 10b (**PASS**). |
| **9** | Housekeeping | `SKILL.md` description was `1,061` chars (`> 1,024` limit); CI lacked metadata/install/regression gates | Shortened `SKILL.md` description to `912` chars (132 lines); added zero-dep `npm run validate:skill`; wired all 8 test suites into `npm test` and `.github/workflows/ci.yml` alongside a clean temporary install smoke test. | `quick_validate.py`: **`Skill is valid!`**; `npm run validate:skill`: **`PASS (912/1024 chars, 132/200 lines)`**; clean `/tmp` install + `doctor.mjs`: **`All checks passed.`** |

---

## 3. Before-and-After Measurements

### A. Official 34-Case Controlled Local Benchmark (`benchmarks/BENCHMARK.md`)

*(24 local web examples, 6 generated video/GIF clips, and 4 negative/security gates — reproducible via `npm run benchmark`)*

| Metric | Before (`523424d`) | After (v3.0 Overhaul) | Notes |
|---|---|---|---|
| First-pass `READY` | 12 / 30 (40.0%) *(included broken FAQ & frozen tilt)* | **14 / 30 (46.7%)** | Every passing case now passes strict behavioral audits |
| First-pass `READY WITH SUBSTITUTIONS` | 13 / 30 (43.3%) *(included broken radio, checkbox, magnetic)* | **12 / 30 (40.0%)** | Radio Group upgraded to `READY` |
| Combined Passing | 25 / 30 (83.3%) | **26 / 30 (86.7%)** | Net +1 case even under much stricter functional verification |
| First-pass `NOT READY` | 5 / 30 (16.7%) | **4 / 30 (13.3%)** | `Looping Spinner GIF` upgraded from `NOT READY` → `READY` |
| Strict TypeScript (`tsc --strict`) | 30 / 30 | **30 / 30** | 100% |
| Zero Runtime / External Errors | 30 / 30 | **30 / 30** | 100% |
| `prefers-reduced-motion` Freeze | 30 / 30 | **30 / 30** | 100% |
| Mean / Median Global MAE (0–255) | 12.05 / 8.25 | **11.37 / 5.99** | Improved despite stricter audits |
| Mean / Median Foreground MAE | 13.01 / 8.41 | **12.07 / 7.77** | Improved |
| Negative & Security Gates | 4 / 4 | **4 / 4** | All gates verified |

**Key per-case improvements:**
- **Looping Spinner GIF:** `NOT READY` (MAE 10.28 / fgMAE 21.38) → **`READY`** (MAE **3.28** / fgMAE **7.26**)
- **Radio Group:** `READY WITH SUBSTITUTIONS` (broken as tabs, MAE 8.77) → **`READY`** (real `radiogroup`/`radio`, MAE **1.90**)
- **Accordion FAQ:** false `READY` (wrong Q2 answer, closed Q1, MAE 4.89) → **`READY`** (all 3 answers + multi-open, MAE **2.79**)
- **Dropdown Trigger Menu:** `READY` (MAE 3.25) → **`READY`** (verified items + keyboard, MAE **1.93**)
- **WebGL2 Liquid Metal Badge:** `READY` (MAE 7.41) → **`READY`** (MAE **0.05**)
- **3D Hover-Tilt Card & Magnetic CTA:** now genuinely tilt/translate in opposite directions at 20% vs 80% pointer X and reset on leave

**Remaining 4 first-pass `NOT READY` benchmark cases:**
1. `Range Slider` (MAE 22.53) — native Chromium `<input type="range">` shadow DOM chrome differs from custom track/thumb.
2. `SVG Displacement Liquid Glass Card` (MAE 34.45) — dense backdrop refraction over custom artwork needs coding-agent tuning.
3. `Glass Lens Warp MP4` (MAE 30.58) — optical lens refraction inferred purely from video pixels needs agent refinement.
4. `Liquid Metal Ripples MP4` (MAE 98.83) — video-inferred procedural metal ripples exceed first-pass visual threshold.

### B. Independent 30-Case Unseen Evaluation (Agent 7 — Zero Repo Hints)

Executed outside the tracked repository on 30 completely separate fixtures and realistic recordings (20 unfamiliar web components + 10 realistic desktop/1080p/portrait-mobile/cropped/VFR/spinner/scale-fade recordings):

| Metric | Initial QA Run | After 5 General Fixes |
|---|---|---|
| First-pass `READY` | 4 / 30 (13.3%) | **5 / 30 (16.7%)** |
| First-pass `READY WITH SUBSTITUTIONS` | 14 / 30 (46.7%) | **18 / 30 (60.0%)** |
| **Combined Passing** | **18 / 30 (60.0%)** | **23 / 30 (76.7%)** |
| `NOT READY` | 12 / 30 (40.0%) | **7 / 30 (23.3%)** |
| Pipeline Crashes | 0 | **0** |
| Strict TypeScript Compile Pass | 28 / 30 | **30 / 30 (100%)** |
| Zero Runtime / Network Errors | 29 / 30 | **30 / 30 (100%)** |
| `prefers-reduced-motion` Pass | 29 / 30 | **30 / 30 (100%)** |
| Video Size Mismatches (10 clips) | 1 (`mobile-sheet`) | **0 / 10 (0%)** |
| Mean / Median Global MAE | 20.48 / 11.10 | **16.29 / 10.77** |
| Independent Live-DOM False-Positive Rate (passing web cases) | 4 / 14 (28.6%) | **4 / 17 (23.5%)** |

**Unseen category breakdown (final):**
- **Unfamiliar Web Controls & Forms (12):** `3 READY`, `8 READY WITH SUBSTITUTIONS`, `1 NOT READY` (`actions-dropdown`), `12 / 12` strict TS, `0` runtime errors.
- **Interactive Motion, SVG, CSS & WebGL Effects (8):** `1 READY`, `5 READY WITH SUBSTITUTIONS`, `2 NOT READY` (`neon-border-card`, `webgl-plasma-card` phase timing), `8 / 8` strict TS, `0` runtime errors.
- **Realistic Recordings (10):** `1 READY`, `5 READY WITH SUBSTITUTIONS`, `4 NOT READY` (`desktop-banner`, `spinner-cw`/`spinner-ccw` fgMAE ~26–30 vs 26 limit, `button-pulse` mismatch 21.9% vs 15% limit), `10 / 10` strict TS, `10 / 10` motion PASS, `0 / 10` size mismatches.

### C. Real-User End-to-End Product Workflows (4 Categories)

Tested end-to-end across **Pricing Tabs**, **Multi-Open FAQ Accordion**, **Quantity Stepper**, and **Animated Video Spring Pill**:

| Real-User Step | Result |
|---|---|
| Clean temporary skill copy + `doctor.mjs` | **4 / 4 PASS** |
| Pipeline capture/analyze → emit `--package` → verify | **4 / 4 PASS** |
| Preview workbench interactions & zero errors | **4 / 4 PASS** |
| Live customization (`#ff00aa` accent / label edits) | **4 / 4 PASS** |
| Code → Usage snippet & Copy Usage clipboard match | **4 / 4 PASS** |
| Extracted `component.zip` edits update under skill auto-bundle server | **4 / 4 PASS** |
| Extracted `component.zip` edits update under plain static file server | **0 / 4** *(documented limitation: prebuilt `preview.bundle.js` requires rebuild)* |
| HTML export E2E (edit, workbench, Code tab, standalone mount) | **4 / 4 PASS** |
| Independent React 19 host (`tsc --strict` + `esbuild`) | **4 / 4 PASS** |
| Two simultaneous instances independent + appearance matches preview | **4 / 4 PASS** |
| Unmount & remount with zero console/page/network errors | **4 / 4 PASS** |

---

## 4. Automated Test Suites Executed (`npm test`)

| Suite | Tests | Scope | Status |
|---|---:|---|---|
| `test:unit` (`v2-unit.test.mjs`) | 7 | Core utils, GLSL debloat, IR v3, shader kernels, static-server security, 8-target emit | PASS |
| `test:preview` (`preview-workbench.test.mjs`) | 7 | Recursive source rebuilds, stale/syntax-error HTTP 500, React & HTML live defaults/Code/Usage/Reset, CSS `image-set()` guard | PASS |
| `test:integrity` (`integrity.test.mjs`) | 10 | Custom edit survival, missing-ref stale-report rejection, rollback sync, `SIGINT` safety, workspace reuse, unsafe `--out` & symlink containment | PASS |
| `test:video` (`video-motion.test.mjs`) | 12 | Small GIF, 1200×600, 1080p, 720×1280 portrait, ROI crops, VFR, multi-object, CW/CCW spinners, scale/fade, wrong-size gate, optical estimates | PASS |
| `test:semantics` (`semantics.test.mjs`) | 23 | Steppers, checkboxes, multi-group radios, search forms, `<select>` options, single/multi accordions, conditional dropdowns, button groups, segmented controls, nested cards, tilt/magnetic, radial gauge, spinners (React + HTML) | PASS |
| `test:export` (`customization-export.test.mjs`) | 11 | Live source edits, ZIP `preview-entry.tsx` rebuild, `#ff00aa` preview & React 19 host parity, 2-instance isolation, unmount/destroy cleanup, atomic fresh ZIP, Vue `--package` preview files, CSS/SVG external `url()` blocking | PASS |
| `test:verifier` (`verifier-false-positives.test.mjs`) | 36 | Negative tests for broken accordions, frozen/reversed tilt & magnetic, broken steppers, wrong checkbox states/labels, radio-as-tabs, broken keyboard, dropdowns, `--skip-typecheck`, invalid TS/TS17001, static-vs-video, sizeMismatch, stale bundle, path traversal | PASS |
| `test:e2e` (`run-tests.mjs`) | 19 | Full E2E pipeline across WebGL, DOM, video, HTML ESM, XSS literal injection, negative gates, `improve.mjs`, all 14 `inspect.mjs` commands | PASS |
| **Total** | **125** | All suites enforced by `npm test` and GitHub Actions CI | **125 / 125 PASS** |

---

## 5. Independent Review Findings & Resolutions (Phase 3)

Two fresh adversarial review agents (who did not author the implementation) audited every changed file:

- **Independent Reviewer A** (`improve.mjs`, `verify.mjs`, `inspect.mjs`, `static-server.mjs`, `preview-workbench.mjs`):
  - Caught & fixed: unsafe `--out .`/overlapping workspace promotion in `improve.mjs`; symlink containment in `stageIrWithShaders`, `scene.json` frames, `serveDir/verification/`, and `.tsx` discovery; composite score & regression guards covering all 9 behavioral audits; stale verification image cleanup on reruns; CSS `image-set()` external beacon rejection; `inspect.mjs` physical 80-line cap on embedded newlines; tightened dropdown item/label, stepper initial value, single-open accordion, chevron sibling, vertical slider, and disabled checkbox audits.
- **Independent Reviewer B** (`style-utils.mjs`, `capture-url.mjs`, `ir.mjs`, `emit.mjs`, `analyze-video.py`):
  - Confirmed **zero hardcoded fixture names or benchmark shortcuts** and sound core XSS escaping.
  - Caught & fixed: `<select>`-only `inputMap` `TS2304` + missing `<option>` children; literal `(` / `)` text nodes in React measured toggle/kinetic-dom; CSS-animated interactive controls misrouted to `kinetic-dom`; measured switch checked track color & `label` prop wiring; conditionally-mounted dropdown menu item extraction; mixed disclosure hidden `controlledById` panels & target IDs; single `role="checkbox"` preserved instead of forced to `role="switch"`; multi-radiogroup isolation; HTML slider `min`/`max`/`step` parity; non-React `--package` preview files; ZIP binary + Python fallback + missing-file validation; per-occurrence CSS/SVG `url()` external blocking; `@keyframes` dedupe + `direction`/`delay`.

---

## 6. Visual Evidence

Tracked visual comparison strips generated by the pipeline (reference vs. recreated vs. diff):
- [Spring Pill GIF comparison](assets/demo-spring.png) (`READY`, MAE `0.37 / 255`, `0.18%` mismatch)
- [3-Tab Bar over WebGL comparison](assets/demo-tabs.png) (`READY`, MAE `2.03 / 255`, `1.68%` mismatch)
- [WebGL2 Liquid Metal Badge comparison](assets/demo-metal.png) (`READY`, MAE `0.05 / 255`, `0.00%` mismatch)

---

## 7. Remaining Known Limitations

1. **JS-only business logic & hidden states:** Static/DOM capture cannot automatically infer JavaScript-enforced clamping bounds (e.g., a stepper clamped to `min=1..max=10` purely inside an inline click handler without `min`/`max` HTML attributes), cross-element derived text (e.g., a range input updating a sibling percentage label via custom JS inside a mixed card), or unseen hover/error/API states.
2. **Unassisted CSS sub-animations inside complex controls:** While primary controls stay interactive when a CSS animation is present, decorative pulsing badges or animated SVG bar charts inside composite cards may require a brief coding-agent refinement pass to restore exact CSS keyframe choreography.
3. **Conditionally styled / zero-height closed dropdowns:** Certain dropdown layouts whose closed container collapses tightly around an icon button can still exhibit first-pass sizing mismatches (`actions-dropdown` in unseen eval) and benefit from coding-agent refinement.
4. **Complex video-inferred optics & busy backgrounds:** Dense lens refraction (`Glass Lens Warp MP4`), flowing metallic ripples (`Liquid Metal Ripples MP4`), and fast-moving UI banners over rich desktop gradients (`desktop-banner`) still benefit from coding-agent refinement, `--roi`, or `--warp-frames`.
5. **Extracted React ZIP under plain static servers:** Editing an extracted React ZIP automatically rebuilds when served via the skill's `static-server.mjs` / `verify.mjs --serve`, but plain static servers (`python3 -m http.server`, `npx serve`) serve the prebuilt `preview.bundle.js` until rebuilt.
6. **Experimental targets:** `vue`, `svelte`, `framer`, `swiftui`, `rn-skia`, and `flutter` remain source-generated and structurally tested only — not compiled or visually verified in native/framework runtimes.
7. **Environment scope:** Verified on macOS arm64 with local Chromium 160, Node 24, Python 3.9, and FFmpeg 8.1; other OSes/browsers (Safari/Firefox) and arbitrary authenticated or bot-protected external sites are outside scope.

---

## 8. Supported vs. Experimental Capabilities

- **Production-Verified (Beta):** `react` (TypeScript + CSS, strict `tsc`, local `esbuild` preview, Chromium visual + behavioral + reduced-motion + preview-sync checks) and `html` (vanilla ESM + CSS, Chromium runtime/XSS/visual/behavioral checks).
- **Experimental (Source-Generated Only):** `vue`, `svelte`, `framer`, `swiftui`, `rn-skia`, `flutter`.

---

## 9. Recommended Public Marketing Claims

**Recommended positioning (accurate and supported by evidence):**
> “Give your coding agent a website link or short recording. Get editable React or HTML code, a live preview, and a side-by-side comparison so you can check the result before using it.”

**Claims supported by measured evidence:**
- Runs 100% locally with zero external API keys and zero ML model weights.
- Verifies real delivered React (strict TypeScript + local `esbuild`) and plain HTML ESM builds in Chromium — not just screenshots, including click/keyboard behavior, pointer directionality, `prefers-reduced-motion`, and preview-to-source sync.
- Protects user edits during automated refinement (`improve.mjs`) with isolated candidate staging and rollback.
- Ships clean, atomic `component.zip` bundles with working color/label customization and multi-instance isolation.
- Transparent benchmarks: `26 / 30` first-pass passing on 30 controlled local examples (`+ 4 / 4` negative/security gates) and `23 / 30` first-pass passing on 30 independent unseen examples, with honest reporting of the remaining cases that need coding-agent refinement.

**Claims to avoid:**
- Do **not** claim “recreates any UI component automatically” or “86.7% plug-and-play success on the open web.”
- Do **not** claim production verification for Vue, Svelte, Framer, SwiftUI, React Native Skia, or Flutter.
- Do **not** omit the plain-static-server rebuild caveat for edited React ZIPs or the known first-pass shader/range limitations.

---

## 10. Release Recommendation

**Status: `READY FOR PUBLIC BETA WITH DOCUMENTED LIMITATIONS`**

All 16 release acceptance criteria are satisfied: all 9 original review findings are fixed and regression-tested, zero critical data-loss or stale-verification bugs remain, preview and delivered code stay synchronized, ZIP archives are atomic and clean, 125 automated tests pass without weakened assertions, metadata validation and clean installation succeed, independent adversarial reviews are completed and resolved, and documentation accurately states both capabilities and remaining limitations.
