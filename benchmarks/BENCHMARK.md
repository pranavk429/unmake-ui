# unmake-ui v3.0 — Reproducible 34-Case Benchmark Report

> Generated automatically by `npm run benchmark` (`skills/unmake-ui/scripts/test/run-benchmarks.mjs`). Every metric below is measured live against REAL emitted components (strict `tsc --noEmit`, Chromium rendering, pixel/foreground MAE, interaction/keyboard checks, and reduced-motion audits) — zero self-comparisons and zero synthetic numbers.

## Methodology

1. **Real First-Pass Pipeline**: Each positive case runs the full unassisted automated pipeline (`capture-url.mjs` or `analyze-video.py` -> `autotune.mjs` -> `emit.mjs --target react` -> `verify.mjs --serve <out> --ref-url|--ref-video --no-fail-exit`), with zero manual prompt tuning or post-editing.
2. **HTML ESM Cross-Target Check**: A 6-case representative subset across all categories is additionally compiled via `--target html` and verified in Chromium to confirm zero-error vanilla ESM mounting.
3. **Honest Negative & Security Gates**: 4 dedicated cases test missing references, missing selectors, XSS literal-markup injection across React + HTML, and stationary fake builds vs animated video references.
4. **Strict Verdicts**:
   - `READY`: strict TypeScript compiles cleanly, zero console/page/network/external errors, `sizeMismatch=false`, `meanMAE <= 8`, `fgMAE <= 12`, `mismatch <= 5%`, `reducedMotionSupported=true`, and all detected controls/motion pass.
   - `READY WITH SUBSTITUTIONS`: strict TypeScript + runtime health + interactions/motion pass, visual error within `meanMAE <= 18`, `fgMAE <= 26`, `mismatch <= 15%`.
   - `NOT READY`: compilation failure, runtime error, size mismatch, missing motion, broken control/reduced-motion, or visual diff above threshold.

## Environment

- **Run Date**: 2026-12-28T01:52:07.798Z
- **Total Elapsed Time**: 540.9s
- **OS / Arch**: darwin arm64 (27.2.0) (8 CPUs)
- **Node.js**: v24.14.1
- **Python**: Python 3.9.6
- **FFmpeg**: ffmpeg version 8.1 Copyright (c) 2000-2026 the FFmpeg developers

## Overall Summary

| Metric | Measured Result |
|---|---|
| **Total Benchmark Cases** | 34 (30 positive + 4 negative/security) |
| **First-Pass `READY`** | 12 / 30 (40.0%) |
| **First-Pass `READY WITH SUBSTITUTIONS`** | 13 / 30 (43.3%) |
| **Combined Passing (`READY` + `READY WITH SUBSTITUTIONS`)** | 25 / 30 (83.3%) |
| **First-Pass `NOT READY` / Needs Agent Refinement** | 5 / 30 (16.7%) |
| **Strict TypeScript Compile Pass (`tsc --noEmit --strict`)** | 30 / 30 (100.0%) |
| **Zero Runtime / Console / External Errors** | 30 / 30 (100.0%) |
| **`prefers-reduced-motion` Freeze Pass** | 30 / 30 |
| **Keyboard Control Audit Pass** | 9 / 9 tested |
| **HTML ESM Subset (Zero Runtime Errors)** | 6 / 6 |
| **Negative & Security Gates Passed** | 4 / 4 |
| **Mean / Median Global MAE (0–255)** | 12.05 / 8.25 |
| **Mean / Median Foreground MAE (0–255)** | 13.01 / 8.41 |

## Summary by Category

| Category | Cases | READY | READY w/ Sub | NOT READY | Strict TS Pass | Zero Runtime Err | Avg MAE | Avg fgMAE |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| **Everyday UI** | 12 | 5 | 6 | 1 | 12/12 | 12/12 | 8.23 | 8.49 |
| **Motion & Interaction** | 8 | 4 | 3 | 1 | 8/8 | 8/8 | 5.78 | 8.87 |
| **Advanced Visual Effects** | 6 | 2 | 1 | 3 | 6/6 | 6/6 | 30.05 | 30.2 |
| **Held-Out / Complex** | 4 | 1 | 3 | 0 | 4/4 | 4/4 | 9.05 | 9.05 |
| **Negative & Security** | 4 | 4 gate pass | — | 0 gate fail | — | — | — | — |

## Full 34-Case Results

| # | Category | Case | Input | Archetype | TS | Err | MAE | fgMAE | Mismatch | Size | Motion | Kbd | RM | Verdict | Time |
|---:|---|---|---|---|---|---|---:|---:|---:|---|---|---|---|---|---:|
| 1 | Everyday UI | Primary Button | url | interactive-dom | pass | 0 | 2.51 | 2.51 | 5.66% | ok | static | — | pass | **READY WITH SUBSTITUTIONS** | 23.2s |
| 2 | Everyday UI | Animated Toggle Switch | url | interactive-dom | pass | 0 | 8.28 | 8.28 | 3.77% | ok | static | pass | pass | **READY WITH SUBSTITUTIONS** | 16.1s |
| 3 | Everyday UI | Checkbox Group | url | interactive-dom | pass | 0 | 12.9 | 12.9 | 5.87% | ok | static | — | pass | **READY WITH SUBSTITUTIONS** | 15.5s |
| 4 | Everyday UI | Radio Group | url | interactive-dom | pass | 0 | 8.77 | 8.77 | 3.96% | ok | static | pass | pass | **READY WITH SUBSTITUTIONS** | 16.9s |
| 5 | Everyday UI | Segmented Control | url | interactive-dom | pass | 0 | 2.16 | 2.16 | 1.85% | ok | static | pass | pass | **READY** | 16.8s |
| 6 | Everyday UI | 3-Tab Bar (Background WebGL Distraction) | url | interactive-dom | pass | 0 | 2.03 | 2.03 | 1.67% | ok | static | pass | pass | **READY** | 25.8s |
| 7 | Everyday UI | Dropdown Trigger Menu | url | interactive-dom | pass | 0 | 3.25 | 3.25 | 1.18% | ok | static | pass | pass | **READY** | 20.5s |
| 8 | Everyday UI | Navigation Bar | url | interactive-dom | pass | 0 | 6.72 | 6.72 | 3.87% | ok | static | — | pass | **READY** | 15.2s |
| 9 | Everyday UI | Accordion FAQ | url | interactive-dom | pass | 0 | 4.89 | 4.89 | 3.49% | ok | static | pass | pass | **READY** | 16.9s |
| 10 | Everyday UI | Tooltip Pill | url | interactive-dom | pass | 0 | 15.26 | 18.46 | 6.34% | ok | static | — | pass | **READY WITH SUBSTITUTIONS** | 15.3s |
| 11 | Everyday UI | Pricing Card | url | interactive-dom | pass | 0 | 9.44 | 9.44 | 4.91% | ok | static | — | pass | **READY WITH SUBSTITUTIONS** | 15.6s |
| 12 | Everyday UI | Range Slider | url | interactive-dom | pass | 0 | 22.53 | 22.53 | 10.94% | ok | static | — | pass | **NOT READY** | 14.9s |
| 13 | Motion & Interaction | Spring Pill GIF | video | kinetic-dom | pass | 0 | 0.37 | 10.74 | 0.18% | ok | varies | — | pass | **READY** | 22.0s |
| 14 | Motion & Interaction | Cubic-Bezier Card Slide MP4 | video | kinetic-dom | pass | 0 | 0.26 | 1.61 | 0.06% | ok | varies | — | pass | **READY** | 11.4s |
| 15 | Motion & Interaction | Multi-Object Staggered Pills MP4 | video | kinetic-dom | pass | 0 | 0.5 | 2.43 | 0.33% | ok | varies | — | pass | **READY** | 11.3s |
| 16 | Motion & Interaction | Looping Spinner GIF | video | kinetic-dom | pass | 0 | 10.28 | 21.38 | 30.61% | ok | varies | — | pass | **NOT READY** | 11.6s |
| 17 | Motion & Interaction | 3D Hover-Tilt Card | url | holo-card-3d | pass | 0 | 5.26 | 5.26 | 4.37% | ok | static | — | pass | **READY** | 14.8s |
| 18 | Motion & Interaction | Magnetic CTA Button | url | interactive-dom | pass | 0 | 3.42 | 3.42 | 5.77% | ok | static | — | pass | **READY WITH SUBSTITUTIONS** | 14.9s |
| 19 | Motion & Interaction | Animated Underline Tabs | url | interactive-dom | pass | 0 | 13.15 | 13.15 | 7.57% | ok | static | pass | pass | **READY WITH SUBSTITUTIONS** | 16.7s |
| 20 | Motion & Interaction | Expanding Drawer/Panel | url | interactive-dom | pass | 0 | 12.97 | 12.97 | 7.59% | ok | static | pass | pass | **READY WITH SUBSTITUTIONS** | 16.0s |
| 21 | Advanced Visual Effects | SVG Displacement Liquid Glass Card | url | svg-glass | pass | 0 | 34.45 | 34.45 | 51.31% | ok | static | — | pass | **NOT READY** | 24.1s |
| 22 | Advanced Visual Effects | Frosted CSS Backdrop Card | url | css-backdrop | pass | 0 | 8.5 | 8.5 | 6.37% | ok | static | — | pass | **READY WITH SUBSTITUTIONS** | 14.8s |
| 23 | Advanced Visual Effects | WebGL2 Liquid Metal Badge | url | liquid-metal | pass | 0 | 7.41 | 8.31 | 1.47% | ok | static | — | pass | **READY** | 23.0s |
| 24 | Advanced Visual Effects | Glass Lens Warp MP4 | video | liquid-glass | pass | 0 | 30.38 | 30.38 | 52.08% | ok | varies | — | pass | **NOT READY** | 15.6s |
| 25 | Advanced Visual Effects | Liquid Metal Ripples MP4 | video | liquid-metal | pass | 0 | 99.35 | 99.35 | 89.73% | ok | varies | — | pass | **NOT READY** | 15.4s |
| 26 | Advanced Visual Effects | Aurora Mesh WebGL Card | url | aurora-mesh | pass | 0 | 0.23 | 0.23 | 0% | ok | static | — | pass | **READY** | 15.2s |
| 27 | Held-Out / Complex | Custom SVG Radial Progress Gauge | url | interactive-dom | pass | 0 | 3.9 | 3.9 | 1.52% | ok | static | — | pass | **READY** | 23.8s |
| 28 | Held-Out / Complex | Notification Toast with Live Progress Bar | url | kinetic-dom | pass | 0 | 12.93 | 12.93 | 7.54% | ok | static | — | pass | **READY WITH SUBSTITUTIONS** | 15.7s |
| 29 | Held-Out / Complex | Hybrid CSS-Glass + Interactive Switch | url | css-backdrop | pass | 0 | 8.23 | 8.23 | 7.1% | ok | static | pass | pass | **READY WITH SUBSTITUTIONS** | 16.2s |
| 30 | Held-Out / Complex | Multi-Layer ::before/::after Specular Card (@layer) | url | interactive-dom | pass | 0 | 11.16 | 11.16 | 11.44% | ok | static | — | pass | **READY WITH SUBSTITUTIONS** | 14.7s |
| 31 | Negative & Security | Missing Explicit Reference Gate | negative | — | — | 0 | — | — | — | ok | — | — | pass | **GATE_PASSED** | 8.2s |
| 32 | Negative & Security | Missing Explicit Selector Gate | negative | — | — | 0 | — | — | — | — | — | — | — | **GATE_PASSED** | 1.3s |
| 33 | Negative & Security | XSS Literal-Markup Injection Guard | negative | — | pass | 0 | — | — | — | — | — | — | pass | **GATE_PASSED** | 10.3s |
| 34 | Negative & Security | Stationary Fake Build vs Animated Video Reference | negative | — | — | 0 | 11.26 | 41.36 | 7.79% | ok | static | — | pass | **GATE_PASSED** | 10.9s |

## Breakdown: Successes vs Substitutions vs Failures

### First-Pass `READY` (12)
- **Segmented Control** (`interactive-dom`): MAE=2.16, fgMAE=2.16, mismatch=1.85%
- **3-Tab Bar (Background WebGL Distraction)** (`interactive-dom`): MAE=2.03, fgMAE=2.03, mismatch=1.67% | HTML ESM: READY (MAE=1.99)
- **Dropdown Trigger Menu** (`interactive-dom`): MAE=3.25, fgMAE=3.25, mismatch=1.18%
- **Navigation Bar** (`interactive-dom`): MAE=6.72, fgMAE=6.72, mismatch=3.87%
- **Accordion FAQ** (`interactive-dom`): MAE=4.89, fgMAE=4.89, mismatch=3.49%
- **Spring Pill GIF** (`kinetic-dom`): MAE=0.37, fgMAE=10.74, mismatch=0.18% | HTML ESM: READY (MAE=0.37)
- **Cubic-Bezier Card Slide MP4** (`kinetic-dom`): MAE=0.26, fgMAE=1.61, mismatch=0.06%
- **Multi-Object Staggered Pills MP4** (`kinetic-dom`): MAE=0.5, fgMAE=2.43, mismatch=0.33%
- **3D Hover-Tilt Card** (`holo-card-3d`): MAE=5.26, fgMAE=5.26, mismatch=4.37%
- **WebGL2 Liquid Metal Badge** (`liquid-metal`): MAE=7.41, fgMAE=8.31, mismatch=1.47% | HTML ESM: READY (MAE=7.41)
- **Aurora Mesh WebGL Card** (`aurora-mesh`): MAE=0.23, fgMAE=0.23, mismatch=0%
- **Custom SVG Radial Progress Gauge** (`interactive-dom`): MAE=3.9, fgMAE=3.9, mismatch=1.52% | HTML ESM: READY (MAE=4.13)

### First-Pass `READY WITH SUBSTITUTIONS` (13)
- **Primary Button** (`interactive-dom`): MAE=2.51, fgMAE=2.51, mismatch=5.66% — Visual diff within substitutions band (meanMAE=2.51/255 [target <=8], fgMAE=2.51/255 [target <=12], meanMismatch=5.66% [target <=5%])
- **Animated Toggle Switch** (`interactive-dom`): MAE=8.28, fgMAE=8.28, mismatch=3.77% — Visual diff within substitutions band (meanMAE=8.28/255 [target <=8], fgMAE=8.28/255 [target <=12], meanMismatch=3.77% [target <=5%]); Rim MAE (14.5) dominates interior (0.26); topRight is darker by -9.4 luma — adjust rimIntensity/fresnelPower/keyAngle.; Contrast delta (p95-p5) is -26.86: increase contrast / deepen darkHorizon.
- **Checkbox Group** (`interactive-dom`): MAE=12.9, fgMAE=12.9, mismatch=5.87% — Visual diff within substitutions band (meanMAE=12.9/255 [target <=8], fgMAE=12.9/255 [target <=12], meanMismatch=5.87% [target <=5%]); Rim MAE (28.41) dominates interior (10.57); topLeft is darker by -20.5 luma — adjust rimIntensity/fresnelPower/keyAngle.; Contrast delta (p95-p5) is -33.11: increase contrast / deepen darkHorizon.
- **Radio Group** (`interactive-dom`): MAE=8.77, fgMAE=8.77, mismatch=3.96% — Visual diff within substitutions band (meanMAE=8.77/255 [target <=8], fgMAE=8.77/255 [target <=12], meanMismatch=3.96% [target <=5%]); Contrast delta (p95-p5) is -35.79: increase contrast / deepen darkHorizon.
- **Tooltip Pill** (`interactive-dom`): MAE=15.26, fgMAE=18.46, mismatch=6.34% — Visual diff within substitutions band (meanMAE=15.26/255 [target <=8], fgMAE=18.46/255 [target <=12], meanMismatch=6.34% [target <=5%]); Rim MAE (15.06) dominates interior (0); bottomLeft is brighter by 26.6 luma — adjust rimIntensity/fresnelPower/keyAngle.; Contrast delta (p95-p5) is -56.81: increase contrast / deepen darkHorizon.
- **Pricing Card** (`interactive-dom`): MAE=9.44, fgMAE=9.44, mismatch=4.91% — Visual diff within substitutions band (meanMAE=9.44/255 [target <=8], fgMAE=9.44/255 [target <=12], meanMismatch=4.91% [target <=5%]); Silhouette IoU is 0.742 (shift dx=1.6px, dy=2.9px): align bounding dimensions, corner radius, and squircleN first.; Rim MAE (27.2) dominates interior (0); topLeft is darker by -9.1 luma — adjust rimIntensity/fresnelPower/keyAngle.
- **Magnetic CTA Button** (`interactive-dom`): MAE=3.42, fgMAE=3.42, mismatch=5.77% — Visual diff within substitutions band (meanMAE=3.42/255 [target <=8], fgMAE=3.42/255 [target <=12], meanMismatch=5.77% [target <=5%])
- **Animated Underline Tabs** (`interactive-dom`): MAE=13.15, fgMAE=13.15, mismatch=7.57% — Visual diff within substitutions band (meanMAE=13.15/255 [target <=8], fgMAE=13.15/255 [target <=12], meanMismatch=7.57% [target <=5%]); Silhouette IoU is 0.473 (shift dx=-9px, dy=-0.1px): align bounding dimensions, corner radius, and squircleN first.; Rim MAE (28.4) dominates interior (0); topLeft is darker by -10.5 luma — adjust rimIntensity/fresnelPower/keyAngle.
- **Expanding Drawer/Panel** (`interactive-dom`): MAE=12.97, fgMAE=12.97, mismatch=7.59% — Visual diff within substitutions band (meanMAE=12.97/255 [target <=8], fgMAE=12.97/255 [target <=12], meanMismatch=7.59% [target <=5%]); Rim MAE (35.22) dominates interior (1.28); bottomLeft is darker by -13 luma — adjust rimIntensity/fresnelPower/keyAngle.; Contrast delta (p95-p5) is -80.43: increase contrast / deepen darkHorizon.
- **Frosted CSS Backdrop Card** (`css-backdrop`): MAE=8.5, fgMAE=8.5, mismatch=6.37% — Visual diff within substitutions band (meanMAE=8.5/255 [target <=8], fgMAE=8.5/255 [target <=12], meanMismatch=6.37% [target <=5%]); Contrast delta (p95-p5) is -30.08: increase contrast / deepen darkHorizon.
- **Notification Toast with Live Progress Bar** (`kinetic-dom`): MAE=12.93, fgMAE=12.93, mismatch=7.54% — Visual diff within substitutions band (meanMAE=12.93/255 [target <=8], fgMAE=12.93/255 [target <=12], meanMismatch=7.54% [target <=5%]); Rim MAE (27.11) dominates interior (0.05); bottomLeft is darker by -17.4 luma — adjust rimIntensity/fresnelPower/keyAngle.
- **Hybrid CSS-Glass + Interactive Switch** (`css-backdrop`): MAE=8.23, fgMAE=8.23, mismatch=7.1% — Visual diff within substitutions band (meanMAE=8.23/255 [target <=8], fgMAE=8.23/255 [target <=12], meanMismatch=7.1% [target <=5%]); Rim MAE (17.27) dominates interior (4.75); bottomLeft is darker by -10.1 luma — adjust rimIntensity/fresnelPower/keyAngle.; Contrast delta (p95-p5) is -36.76: increase contrast / deepen darkHorizon.
- **Multi-Layer ::before/::after Specular Card (@layer)** (`interactive-dom`): MAE=11.16, fgMAE=11.16, mismatch=11.44% — Visual diff within substitutions band (meanMAE=11.16/255 [target <=8], fgMAE=11.16/255 [target <=12], meanMismatch=11.44% [target <=5%]); Silhouette IoU is 0.759 (shift dx=27.4px, dy=4.5px): align bounding dimensions, corner radius, and squircleN first.

### First-Pass `NOT READY` / Remaining Gaps (5)
- **Range Slider** (`interactive-dom`): MAE=22.53, fgMAE=22.53, mismatch=10.94% — visual diff exceeds threshold (meanMAE=22.53/255 [max 18], fgMAE=22.53/255 [max 26], meanMismatch=10.94% [max 15%]) | Contrast delta (p95-p5) is 121.48: soften contrast / lift shadows.
- **Looping Spinner GIF** (`kinetic-dom`): MAE=10.28, fgMAE=21.38, mismatch=30.61% — visual diff exceeds threshold (meanMAE=10.28/255 [max 18], fgMAE=21.38/255 [max 26], meanMismatch=30.61% [max 15%]) | Silhouette IoU is 0.12 (shift dx=0.07px, dy=0.43px): align bounding dimensions, corner radius, and squircleN first. | Rim MAE (22.78) dominates interior (0); topRight is darker by -3.02 luma — adjust rimIntensity/fresnelPower/keyAngle.
- **SVG Displacement Liquid Glass Card** (`svg-glass`): MAE=34.45, fgMAE=34.45, mismatch=51.31% — visual diff exceeds threshold (meanMAE=34.45/255 [max 18], fgMAE=34.45/255 [max 26], meanMismatch=51.31% [max 15%]) | Chromatic R-B rim delta is -17.74: increase uDispersion / iridescence. | Contrast delta (p95-p5) is -28.07: increase contrast / deepen darkHorizon.
- **Glass Lens Warp MP4** (`liquid-glass`): MAE=30.38, fgMAE=30.38, mismatch=52.08% — visual diff exceeds threshold (meanMAE=30.38/255 [max 18], fgMAE=30.38/255 [max 26], meanMismatch=52.08% [max 15%]) | animated video reference produced stationary build frames (framesVary=true, maxBuildMAE=0.13, maxBuildMismatch=0%) | Silhouette IoU is 0.399 (shift dx=-9.65px, dy=19.08px): align bounding dimensions, corner radius, and squircleN first.
- **Liquid Metal Ripples MP4** (`liquid-metal`): MAE=99.35, fgMAE=99.35, mismatch=89.73% — visual diff exceeds threshold (meanMAE=99.35/255 [max 18], fgMAE=99.35/255 [max 26], meanMismatch=89.73% [max 15%]) | Silhouette IoU is 0.79 (shift dx=-0.7px, dy=-0.82px): align bounding dimensions, corner radius, and squircleN first. | Rim MAE (97.75) dominates interior (0); topRight is brighter by 14.28 luma — adjust rimIntensity/fresnelPower/keyAngle.

### Negative & Security Gates (4/4 passed)
- **Missing Explicit Reference Gate**: **GATE_PASSED** (missingRefExit=1, noRefVerdict=UNVERIFIED)
- **Missing Explicit Selector Gate**: **GATE_PASSED** (captureExit=1)
- **XSS Literal-Markup Injection Guard**: **GATE_PASSED** (window.__xss=undefined across React+HTML)
- **Stationary Fake Build vs Animated Video Reference**: **GATE_PASSED** (exit=1, framesVary=false, verifierVerdict=NOT READY)

