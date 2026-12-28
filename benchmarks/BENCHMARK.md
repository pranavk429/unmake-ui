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

- **Run Date**: 2026-12-28T07:28:27.908Z
- **Total Elapsed Time**: 502.2s
- **OS / Arch**: darwin arm64 (27.2.0) (8 CPUs)
- **Node.js**: v24.14.1
- **Python**: Python 3.9.6
- **FFmpeg**: ffmpeg version 8.1 Copyright (c) 2000-2026 the FFmpeg developers

## Overall Summary

| Metric | Measured Result |
|---|---|
| **Total Benchmark Cases** | 34 (30 positive + 4 negative/security) |
| **First-Pass `READY`** | 14 / 30 (46.7%) |
| **First-Pass `READY WITH SUBSTITUTIONS`** | 12 / 30 (40.0%) |
| **Combined Passing (`READY` + `READY WITH SUBSTITUTIONS`)** | 26 / 30 (86.7%) |
| **First-Pass `NOT READY` / Needs Agent Refinement** | 4 / 30 (13.3%) |
| **Strict TypeScript Compile Pass (`tsc --noEmit --strict`)** | 30 / 30 (100.0%) |
| **Zero Runtime / Console / External Errors** | 30 / 30 (100.0%) |
| **`prefers-reduced-motion` Freeze Pass** | 30 / 30 |
| **Keyboard Control Audit Pass** | 8 / 8 tested |
| **HTML ESM Subset (Zero Runtime Errors)** | 6 / 6 |
| **Negative & Security Gates Passed** | 4 / 4 |
| **Mean / Median Global MAE (0–255)** | 11.37 / 5.99 |
| **Mean / Median Foreground MAE (0–255)** | 12.07 / 7.77 |

## Summary by Category

| Category | Cases | READY | READY w/ Sub | NOT READY | Strict TS Pass | Zero Runtime Err | Avg MAE | Avg fgMAE |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| **Everyday UI** | 12 | 6 | 5 | 1 | 12/12 | 12/12 | 7.43 | 7.7 |
| **Motion & Interaction** | 8 | 5 | 3 | 0 | 8/8 | 8/8 | 4.9 | 7.1 |
| **Advanced Visual Effects** | 6 | 2 | 1 | 3 | 6/6 | 6/6 | 28.77 | 28.77 |
| **Held-Out / Complex** | 4 | 1 | 3 | 0 | 4/4 | 4/4 | 10.04 | 10.04 |
| **Negative & Security** | 4 | 4 gate pass | — | 0 gate fail | — | — | — | — |

## Full 34-Case Results

| # | Category | Case | Input | Archetype | TS | Err | MAE | fgMAE | Mismatch | Size | Motion | Kbd | RM | Verdict | Time |
|---:|---|---|---|---|---|---|---:|---:|---:|---|---|---|---|---|---:|
| 1 | Everyday UI | Primary Button | url | interactive-dom | pass | 0 | 2.51 | 2.51 | 5.66% | ok | static | — | pass | **READY WITH SUBSTITUTIONS** | 20.6s |
| 2 | Everyday UI | Animated Toggle Switch | url | interactive-dom | pass | 0 | 8.29 | 8.29 | 3.77% | ok | static | pass | pass | **READY WITH SUBSTITUTIONS** | 15.2s |
| 3 | Everyday UI | Checkbox Group | url | interactive-dom | pass | 0 | 13.61 | 13.61 | 6.18% | ok | static | — | pass | **READY WITH SUBSTITUTIONS** | 15.4s |
| 4 | Everyday UI | Radio Group | url | interactive-dom | pass | 0 | 1.9 | 1.9 | 1.41% | ok | static | pass | pass | **READY** | 15.4s |
| 5 | Everyday UI | Segmented Control | url | interactive-dom | pass | 0 | 2.16 | 2.16 | 1.85% | ok | static | — | pass | **READY** | 15.5s |
| 6 | Everyday UI | 3-Tab Bar (Background WebGL Distraction) | url | interactive-dom | pass | 0 | 2.03 | 2.03 | 1.68% | ok | static | pass | pass | **READY** | 23.7s |
| 7 | Everyday UI | Dropdown Trigger Menu | url | interactive-dom | pass | 0 | 1.93 | 1.93 | 1.18% | ok | static | pass | pass | **READY** | 15.3s |
| 8 | Everyday UI | Navigation Bar | url | interactive-dom | pass | 0 | 6.72 | 6.72 | 3.87% | ok | static | — | pass | **READY** | 14.5s |
| 9 | Everyday UI | Accordion FAQ | url | interactive-dom | pass | 0 | 2.79 | 2.79 | 2.04% | ok | static | pass | pass | **READY** | 17.1s |
| 10 | Everyday UI | Tooltip Pill | url | interactive-dom | pass | 0 | 15.26 | 18.46 | 6.34% | ok | static | — | pass | **READY WITH SUBSTITUTIONS** | 14.8s |
| 11 | Everyday UI | Pricing Card | url | interactive-dom | pass | 0 | 9.44 | 9.44 | 4.91% | ok | static | — | pass | **READY WITH SUBSTITUTIONS** | 14.7s |
| 12 | Everyday UI | Range Slider | url | interactive-dom | pass | 0 | 22.53 | 22.53 | 10.94% | ok | static | — | pass | **NOT READY** | 13.9s |
| 13 | Motion & Interaction | Spring Pill GIF | video | kinetic-dom | pass | 0 | 0.37 | 10.74 | 0.18% | ok | varies | — | pass | **READY** | 18.2s |
| 14 | Motion & Interaction | Cubic-Bezier Card Slide MP4 | video | kinetic-dom | pass | 0 | 0.26 | 1.6 | 0.05% | ok | varies | — | pass | **READY** | 9.6s |
| 15 | Motion & Interaction | Multi-Object Staggered Pills MP4 | video | kinetic-dom | pass | 0 | 0.5 | 2.44 | 0.33% | ok | varies | — | pass | **READY** | 9.8s |
| 16 | Motion & Interaction | Looping Spinner GIF | video | kinetic-dom | pass | 0 | 3.28 | 7.26 | 2.64% | ok | varies | — | pass | **READY** | 9.9s |
| 17 | Motion & Interaction | 3D Hover-Tilt Card | url | holo-card-3d | pass | 0 | 5.26 | 5.26 | 4.37% | ok | static | — | pass | **READY** | 15.3s |
| 18 | Motion & Interaction | Magnetic CTA Button | url | interactive-dom | pass | 0 | 3.42 | 3.42 | 5.77% | ok | static | — | pass | **READY WITH SUBSTITUTIONS** | 15.2s |
| 19 | Motion & Interaction | Animated Underline Tabs | url | interactive-dom | pass | 0 | 13.15 | 13.15 | 7.57% | ok | static | pass | pass | **READY WITH SUBSTITUTIONS** | 16.2s |
| 20 | Motion & Interaction | Expanding Drawer/Panel | url | interactive-dom | pass | 0 | 12.94 | 12.94 | 7.57% | ok | static | pass | pass | **READY WITH SUBSTITUTIONS** | 14.7s |
| 21 | Advanced Visual Effects | SVG Displacement Liquid Glass Card | url | svg-glass | pass | 0 | 34.45 | 34.45 | 51.31% | ok | static | — | pass | **NOT READY** | 24.6s |
| 22 | Advanced Visual Effects | Frosted CSS Backdrop Card | url | css-backdrop | pass | 0 | 8.5 | 8.5 | 6.37% | ok | static | — | pass | **READY WITH SUBSTITUTIONS** | 14.2s |
| 23 | Advanced Visual Effects | WebGL2 Liquid Metal Badge | url | liquid-metal | pass | 0 | 0.05 | 0.05 | 0% | ok | static | — | pass | **READY** | 21.4s |
| 24 | Advanced Visual Effects | Glass Lens Warp MP4 | video | liquid-glass | pass | 0 | 30.58 | 30.58 | 52.61% | ok | varies | — | pass | **NOT READY** | 13.9s |
| 25 | Advanced Visual Effects | Liquid Metal Ripples MP4 | video | liquid-metal | pass | 0 | 98.83 | 98.83 | 89.93% | ok | varies | — | pass | **NOT READY** | 13.5s |
| 26 | Advanced Visual Effects | Aurora Mesh WebGL Card | url | aurora-mesh | pass | 0 | 0.23 | 0.23 | 0% | ok | static | — | pass | **READY** | 14.4s |
| 27 | Held-Out / Complex | Custom SVG Radial Progress Gauge | url | interactive-dom | pass | 0 | 3.95 | 3.95 | 1.59% | ok | static | — | pass | **READY** | 22.2s |
| 28 | Held-Out / Complex | Notification Toast with Live Progress Bar | url | kinetic-dom | pass | 0 | 12.89 | 12.89 | 7.54% | ok | static | — | pass | **READY WITH SUBSTITUTIONS** | 15.1s |
| 29 | Held-Out / Complex | Hybrid CSS-Glass + Interactive Switch | url | css-backdrop | pass | 0 | 12.15 | 12.15 | 9.81% | ok | static | pass | pass | **READY WITH SUBSTITUTIONS** | 15.4s |
| 30 | Held-Out / Complex | Multi-Layer ::before/::after Specular Card (@layer) | url | interactive-dom | pass | 0 | 11.16 | 11.16 | 11.44% | ok | static | — | pass | **READY WITH SUBSTITUTIONS** | 14.2s |
| 31 | Negative & Security | Missing Explicit Reference Gate | negative | — | — | 0 | — | — | — | ok | — | — | pass | **GATE_PASSED** | 7.0s |
| 32 | Negative & Security | Missing Explicit Selector Gate | negative | — | — | 0 | — | — | — | — | — | — | — | **GATE_PASSED** | 1.3s |
| 33 | Negative & Security | XSS Literal-Markup Injection Guard | negative | — | pass | 0 | — | — | — | — | — | — | pass | **GATE_PASSED** | 10.8s |
| 34 | Negative & Security | Stationary Fake Build vs Animated Video Reference | negative | — | — | 0 | 11.26 | 41.36 | 7.79% | ok | static | — | pass | **GATE_PASSED** | 8.9s |

## Breakdown: Successes vs Substitutions vs Failures

### First-Pass `READY` (14)
- **Radio Group** (`interactive-dom`): MAE=1.9, fgMAE=1.9, mismatch=1.41%
- **Segmented Control** (`interactive-dom`): MAE=2.16, fgMAE=2.16, mismatch=1.85%
- **3-Tab Bar (Background WebGL Distraction)** (`interactive-dom`): MAE=2.03, fgMAE=2.03, mismatch=1.68% | HTML ESM: READY (MAE=2.03)
- **Dropdown Trigger Menu** (`interactive-dom`): MAE=1.93, fgMAE=1.93, mismatch=1.18%
- **Navigation Bar** (`interactive-dom`): MAE=6.72, fgMAE=6.72, mismatch=3.87%
- **Accordion FAQ** (`interactive-dom`): MAE=2.79, fgMAE=2.79, mismatch=2.04%
- **Spring Pill GIF** (`kinetic-dom`): MAE=0.37, fgMAE=10.74, mismatch=0.18% | HTML ESM: READY (MAE=0.37)
- **Cubic-Bezier Card Slide MP4** (`kinetic-dom`): MAE=0.26, fgMAE=1.6, mismatch=0.05%
- **Multi-Object Staggered Pills MP4** (`kinetic-dom`): MAE=0.5, fgMAE=2.44, mismatch=0.33%
- **Looping Spinner GIF** (`kinetic-dom`): MAE=3.28, fgMAE=7.26, mismatch=2.64%
- **3D Hover-Tilt Card** (`holo-card-3d`): MAE=5.26, fgMAE=5.26, mismatch=4.37%
- **WebGL2 Liquid Metal Badge** (`liquid-metal`): MAE=0.05, fgMAE=0.05, mismatch=0% | HTML ESM: READY (MAE=0.05)
- **Aurora Mesh WebGL Card** (`aurora-mesh`): MAE=0.23, fgMAE=0.23, mismatch=0%
- **Custom SVG Radial Progress Gauge** (`interactive-dom`): MAE=3.95, fgMAE=3.95, mismatch=1.59% | HTML ESM: READY (MAE=4.56)

### First-Pass `READY WITH SUBSTITUTIONS` (12)
- **Primary Button** (`interactive-dom`): MAE=2.51, fgMAE=2.51, mismatch=5.66% — Visual diff within substitutions band (meanMAE=2.51/255 [target <=8], fgMAE=2.51/255 [target <=12], meanMismatch=5.66% [target <=5%]); All observed non-visual checks passed: geometry, compilation, runtimeHealth, previewConsistency, reducedMotion, integrationReadiness; Cosmetic visual differences explicitly documented in diagnostics/nextFixes
- **Animated Toggle Switch** (`interactive-dom`): MAE=8.29, fgMAE=8.29, mismatch=3.77% — Visual diff within substitutions band (meanMAE=8.29/255 [target <=8], fgMAE=8.29/255 [target <=12], meanMismatch=3.77% [target <=5%]); All observed non-visual checks passed: geometry, compilation, runtimeHealth, previewConsistency, reducedMotion, functionalBehavior, accessibility, integrationReadiness; Cosmetic visual differences explicitly documented in diagnostics/nextFixes
- **Checkbox Group** (`interactive-dom`): MAE=13.61, fgMAE=13.61, mismatch=6.18% — Visual diff within substitutions band (meanMAE=13.61/255 [target <=8], fgMAE=13.61/255 [target <=12], meanMismatch=6.18% [target <=5%]); All observed non-visual checks passed: geometry, compilation, runtimeHealth, previewConsistency, reducedMotion, functionalBehavior, accessibility, integrationReadiness; Cosmetic visual differences explicitly documented in diagnostics/nextFixes
- **Tooltip Pill** (`interactive-dom`): MAE=15.26, fgMAE=18.46, mismatch=6.34% — Visual diff within substitutions band (meanMAE=15.26/255 [target <=8], fgMAE=18.46/255 [target <=12], meanMismatch=6.34% [target <=5%]); All observed non-visual checks passed: geometry, compilation, runtimeHealth, previewConsistency, reducedMotion, integrationReadiness; Cosmetic visual differences explicitly documented in diagnostics/nextFixes
- **Pricing Card** (`interactive-dom`): MAE=9.44, fgMAE=9.44, mismatch=4.91% — Visual diff within substitutions band (meanMAE=9.44/255 [target <=8], fgMAE=9.44/255 [target <=12], meanMismatch=4.91% [target <=5%]); All observed non-visual checks passed: geometry, compilation, runtimeHealth, previewConsistency, reducedMotion, integrationReadiness; Cosmetic visual differences explicitly documented in diagnostics/nextFixes
- **Magnetic CTA Button** (`interactive-dom`): MAE=3.42, fgMAE=3.42, mismatch=5.77% — Visual diff within substitutions band (meanMAE=3.42/255 [target <=8], fgMAE=3.42/255 [target <=12], meanMismatch=5.77% [target <=5%]); All observed non-visual checks passed: geometry, compilation, runtimeHealth, previewConsistency, reducedMotion, functionalBehavior, integrationReadiness; Cosmetic visual differences explicitly documented in diagnostics/nextFixes
- **Animated Underline Tabs** (`interactive-dom`): MAE=13.15, fgMAE=13.15, mismatch=7.57% — Visual diff within substitutions band (meanMAE=13.15/255 [target <=8], fgMAE=13.15/255 [target <=12], meanMismatch=7.57% [target <=5%]); All observed non-visual checks passed: geometry, compilation, runtimeHealth, previewConsistency, reducedMotion, functionalBehavior, accessibility, integrationReadiness; Cosmetic visual differences explicitly documented in diagnostics/nextFixes
- **Expanding Drawer/Panel** (`interactive-dom`): MAE=12.94, fgMAE=12.94, mismatch=7.57% — Visual diff within substitutions band (meanMAE=12.94/255 [target <=8], fgMAE=12.94/255 [target <=12], meanMismatch=7.57% [target <=5%]); All observed non-visual checks passed: geometry, compilation, runtimeHealth, previewConsistency, reducedMotion, functionalBehavior, accessibility, integrationReadiness; Cosmetic visual differences explicitly documented in diagnostics/nextFixes
- **Frosted CSS Backdrop Card** (`css-backdrop`): MAE=8.5, fgMAE=8.5, mismatch=6.37% — Visual diff within substitutions band (meanMAE=8.5/255 [target <=8], fgMAE=8.5/255 [target <=12], meanMismatch=6.37% [target <=5%]); All observed non-visual checks passed: geometry, compilation, runtimeHealth, previewConsistency, reducedMotion, integrationReadiness; Cosmetic visual differences explicitly documented in diagnostics/nextFixes
- **Notification Toast with Live Progress Bar** (`kinetic-dom`): MAE=12.89, fgMAE=12.89, mismatch=7.54% — Visual diff within substitutions band (meanMAE=12.89/255 [target <=8], fgMAE=12.89/255 [target <=12], meanMismatch=7.54% [target <=5%]); All observed non-visual checks passed: geometry, compilation, runtimeHealth, previewConsistency, reducedMotion, integrationReadiness; Cosmetic visual differences explicitly documented in diagnostics/nextFixes
- **Hybrid CSS-Glass + Interactive Switch** (`css-backdrop`): MAE=12.15, fgMAE=12.15, mismatch=9.81% — Visual diff within substitutions band (meanMAE=12.15/255 [target <=8], fgMAE=12.15/255 [target <=12], meanMismatch=9.81% [target <=5%]); All observed non-visual checks passed: geometry, compilation, runtimeHealth, previewConsistency, reducedMotion, functionalBehavior, accessibility, integrationReadiness; Cosmetic visual differences explicitly documented in diagnostics/nextFixes
- **Multi-Layer ::before/::after Specular Card (@layer)** (`interactive-dom`): MAE=11.16, fgMAE=11.16, mismatch=11.44% — Visual diff within substitutions band (meanMAE=11.16/255 [target <=8], fgMAE=11.16/255 [target <=12], meanMismatch=11.44% [target <=5%]); All observed non-visual checks passed: geometry, compilation, runtimeHealth, previewConsistency, reducedMotion, integrationReadiness; Cosmetic visual differences explicitly documented in diagnostics/nextFixes

### First-Pass `NOT READY` / Remaining Gaps (4)
- **Range Slider** (`interactive-dom`): MAE=22.53, fgMAE=22.53, mismatch=10.94% — visual diff exceeds threshold (meanMAE=22.53/255 [max 18], fgMAE=22.53/255 [max 26], meanMismatch=10.94% [max 15%]) | Contrast delta (p95-p5) is 121.48: soften contrast / lift shadows.
- **SVG Displacement Liquid Glass Card** (`svg-glass`): MAE=34.45, fgMAE=34.45, mismatch=51.31% — visual diff exceeds threshold (meanMAE=34.45/255 [max 18], fgMAE=34.45/255 [max 26], meanMismatch=51.31% [max 15%]) | Chromatic R-B rim delta is -17.74: increase uDispersion / iridescence. | Contrast delta (p95-p5) is -28.07: increase contrast / deepen darkHorizon.
- **Glass Lens Warp MP4** (`liquid-glass`): MAE=30.58, fgMAE=30.58, mismatch=52.61% — visual diff exceeds threshold (meanMAE=30.58/255 [max 18], fgMAE=30.58/255 [max 26], meanMismatch=52.61% [max 15%]) | animated video reference produced stationary build frames (framesVary=true, maxBuildMAE=0.13, maxBuildMismatch=0%) | Silhouette IoU is 0.391 (shift dx=-9.25px, dy=18.23px): align bounding dimensions, corner radius, and squircleN first.
- **Liquid Metal Ripples MP4** (`liquid-metal`): MAE=98.83, fgMAE=98.83, mismatch=89.93% — visual diff exceeds threshold (meanMAE=98.83/255 [max 18], fgMAE=98.83/255 [max 26], meanMismatch=89.93% [max 15%]) | Silhouette IoU is 0.771 (shift dx=-0.63px, dy=-1.07px): align bounding dimensions, corner radius, and squircleN first. | Rim MAE (97.01) dominates interior (0); topRight is brighter by 14.08 luma — adjust rimIntensity/fresnelPower/keyAngle.

### Negative & Security Gates (4/4 passed)
- **Missing Explicit Reference Gate**: **GATE_PASSED** (missingRefExit=1, noRefVerdict=UNVERIFIED)
- **Missing Explicit Selector Gate**: **GATE_PASSED** (captureExit=1)
- **XSS Literal-Markup Injection Guard**: **GATE_PASSED** (window.__xss=undefined across React+HTML)
- **Stationary Fake Build vs Animated Video Reference**: **GATE_PASSED** (exit=1, framesVary=false, verifierVerdict=NOT READY)

