#!/usr/bin/env python3
"""Local Video/GIF Component Forensics for unmake-ui (by Pranav / @pranavk429).

Zero external API keys. Uses FFmpeg/ffprobe + NumPy + SciPy + Pillow to extract:
  1. Native-PTS frames, key motion events, and a labeled overview contact sheet
  2. Motion trajectories (centroid, bbox, FFT shift, traveling-wave phase)
  3. BIC-ranked motion curve fits (underdamped/critical/overdamped spring vs cubic-bezier vs oscillation)
  4. Background refraction / lens-warp displacement field (radial, scale, twist)
  5. Optical material fingerprint: RGB chromatic rim dispersion + Fresnel rim (Liquid Glass),
     2D FFT ripple pitch + flow speed + reflection-band contrast + iridescence (Liquid Metal/Shaders)
"""
from __future__ import annotations

import argparse
import json
import math
import subprocess
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage, signal
from scipy.optimize import least_squares
from scipy.signal import lombscargle


def save_json(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, indent=2, allow_nan=False) + "\n", encoding="utf-8")


def _round(v: float, ndigits: int = 4) -> float:
    return round(float(v), ndigits)


def parse_frac_fps(rate_str: str) -> float:
    if not rate_str or rate_str == "0/0":
        return 30.0
    if "/" in rate_str:
        a, b = rate_str.split("/", 1)
        try:
            fa, fb = float(a), float(b)
            return fa / fb if fb > 0 else 30.0
        except ValueError:
            return 30.0
    try:
        return float(rate_str)
    except ValueError:
        return 30.0


def probe_media(source: Path) -> Dict[str, Any]:
    cmd = [
        "ffprobe",
        "-v",
        "error",
        "-select_streams",
        "v:0",
        "-show_entries",
        "stream=codec_name,width,height,pix_fmt,avg_frame_rate,r_frame_rate,duration:"
        "stream_side_data=rotation:"
        "frame=pts_time,best_effort_timestamp_time,width,height",
        "-of",
        "json",
        str(source),
    ]
    raw = json.loads(subprocess.check_output(cmd, text=True))
    if not raw.get("streams") or not raw.get("frames"):
        raise ValueError("No video frames found in source")
    meta = raw["streams"][0]
    w, h = int(meta["width"]), int(meta["height"])
    rotation = next((int(s["rotation"]) for s in meta.get("side_data_list", []) if "rotation" in s), 0)
    if rotation % 180:
        w, h = h, w

    fps_fallback = parse_frac_fps(meta.get("avg_frame_rate") or meta.get("r_frame_rate") or "30/1")
    if fps_fallback <= 0 or fps_fallback > 1000:
        fps_fallback = 30.0

    frames: List[Dict[str, Any]] = []
    origin: Optional[float] = None
    for i, f in enumerate(raw["frames"]):
        clock_key = "pts_time" if f.get("pts_time") not in (None, "N/A") else "best_effort_timestamp_time"
        raw_t = f.get(clock_key)
        if raw_t in (None, "N/A"):
            t_val = i / fps_fallback
            clock_key = "fallback_fps"
        else:
            t_val = float(raw_t)
        if origin is None:
            origin = t_val
        rel_t = max(0.0, t_val - origin)
        if frames and rel_t <= frames[-1]["t"]:
            rel_t = frames[-1]["t"] + (1.0 / fps_fallback)
        frames.append(
            {
                "id": i,
                "pts": _round(t_val, 6),
                "t": _round(rel_t, 6),
                "clock": clock_key,
                "file": None,
                "mean_diff": 0.0,
                "local_diff": 0.0,
            }
        )

    return {
        "source": str(source),
        "width": w,
        "height": h,
        "codec": meta.get("codec_name"),
        "fps_est": _round(fps_fallback, 3),
        "duration_s": _round(frames[-1]["t"], 4) if frames else 0.0,
        "frames": frames,
    }


def decode_all_frames(source: Path, w: int, h: int, expected_count: int) -> List[np.ndarray]:
    cmd = [
        "ffmpeg",
        "-v",
        "error",
        "-nostdin",
        "-i",
        str(source),
        "-map",
        "0:v:0",
        "-fps_mode",
        "passthrough",
        "-pix_fmt",
        "rgb24",
        "-f",
        "rawvideo",
        "-",
    ]
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    assert proc.stdout is not None
    frames: List[np.ndarray] = []
    frame_bytes = w * h * 3
    try:
        while len(frames) < expected_count:
            buf = proc.stdout.read(frame_bytes)
            if len(buf) < frame_bytes:
                break
            frames.append(np.frombuffer(buf, dtype=np.uint8).reshape((h, w, 3)).copy())
        proc.stdout.close()
        err = proc.stderr.read().decode("utf-8", errors="ignore") if proc.stderr else ""
        rc = proc.wait()
        if rc != 0 and not frames:
            raise RuntimeError(f"FFmpeg decode failed: {err}")
    finally:
        if proc.poll() is None:
            proc.kill()
    return frames


def sample_frame_ids(n: int, k: int) -> List[int]:
    if n <= k:
        return list(range(n))
    return sorted({int(round(i)) for i in np.linspace(0, n - 1, k)})


def save_contact_sheet(images: List[Image.Image], labels: List[str], out_path: Path, thumb_w: int = 260) -> None:
    if not images:
        return
    w0, h0 = images[0].size
    thumb_h = max(24, min(220, int(round(h0 * thumb_w / max(1, w0)))))
    cols = min(4, len(images))
    rows = (len(images) + cols - 1) // cols
    sheet = Image.new("RGB", (cols * thumb_w, rows * (thumb_h + 22)), "#14171e")
    draw = ImageDraw.Draw(sheet)
    for idx, (im, label) in enumerate(zip(images, labels)):
        t = im.copy()
        t.thumbnail((thumb_w, thumb_h), Image.Resampling.LANCZOS)
        x = (idx % cols) * thumb_w
        y = (idx // cols) * (thumb_h + 22)
        sheet.paste(t, (x, y))
        draw.text((x + 4, y + thumb_h + 3), label, fill="#f4f4f5")
    out_path.parent.mkdir(parents=True, exist_ok=True)
    sheet.save(out_path)


def save_heatmap(values: np.ndarray, out_path: Path) -> None:
    peak = float(np.percentile(values, 99.5)) if values.size else 1.0
    denom = max(1e-6, peak, float(values.max()) * 0.02 if values.size else 1.0)
    img = np.clip(values * 255.0 / denom, 0, 255).astype(np.uint8)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    Image.fromarray(img).save(out_path)


def fft_spectrum(gray: np.ndarray) -> List[Dict[str, float]]:
    h, w = gray.shape
    if min(h, w) < 8 or np.ptp(gray) < 1e-6:
        return []
    taper = np.outer(np.hanning(h), np.hanning(w))
    mag = np.abs(np.fft.fft2((gray - gray.mean()) * taper))
    fy, fx = np.meshgrid(np.fft.fftfreq(h), np.fft.fftfreq(w), indexing="ij")
    peaks = mag == ndimage.maximum_filter(mag, size=5, mode="wrap")
    peaks &= ((fx > 0) | ((fx == 0) & (fy > 0))) & (np.hypot(fx * w, fy * h) >= 2.0)
    peaks &= mag > mag.max() * 0.03
    coords = sorted(zip(*np.where(peaks)), key=lambda p: -mag[p])[:6]
    max_mag = float(mag.max()) or 1.0
    return [
        {
            "fx": _round(fx[y, x], 5),
            "fy": _round(fy[y, x], 5),
            "pitch_px": _round(1.0 / np.hypot(fx[y, x], fy[y, x]), 2),
            "strength": _round(mag[y, x] / max_mag, 4),
        }
        for y, x in coords
    ]


def phase_corr_shift(a: np.ndarray, b: np.ndarray) -> Tuple[int, int, float]:
    cross = np.fft.fft2(b - b.mean()) * np.conj(np.fft.fft2(a - a.mean()))
    corr = np.fft.ifft2(cross / np.maximum(1e-8, np.abs(cross))).real
    y, x = np.unravel_index(int(corr.argmax()), corr.shape)
    h, w = a.shape
    dx = int((x + w // 2) % w - w // 2)
    dy = int((y + h // 2) % h - h // 2)
    rms = float(np.sqrt(np.mean(corr**2)))
    return dx, dy, float(corr.max() / max(1e-9, rms))


def patch_flow(a: np.ndarray, b: np.ndarray, out_png: Optional[Path] = None) -> List[List[float]]:
    """Local normalized cross-correlation patch displacement from a -> b."""
    h, w = a.shape
    win = max(6, min(w, h) // 26)
    reach = max(win * 3, 24)
    vectors: List[List[float]] = []
    im = Image.fromarray(np.clip(a, 0, 255).astype(np.uint8)).convert("RGB") if out_png else None
    draw = ImageDraw.Draw(im) if im else None
    step = max(6, int(win * 1.5))
    for y in range(win, h - win, step):
        for x in range(win, w - win, step):
            patch = a[y - win : y + win, x - win : x + win]
            if float(patch.std()) < 3.0:
                continue
            l = max(0, x - win - reach)
            t = max(0, y - win - reach)
            r = min(w, x + win + reach)
            bt = min(h, y + win + reach)
            region = b[t:bt, l:r]
            if region.shape[0] < patch.shape[0] or region.shape[1] < patch.shape[1]:
                continue
            ones = np.ones_like(patch)
            k_sum = signal.fftconvolve(region, ones, mode="valid")
            ss = signal.fftconvolve(region**2, ones, mode="valid") - (k_sum**2) / patch.size
            norm = np.sqrt(np.maximum(ss, 1e-6) * patch.size) * float(patch.std())
            score = signal.fftconvolve(region, (patch - patch.mean())[::-1, ::-1], mode="valid") / norm
            j, i = np.unravel_index(int(score.argmax()), score.shape)
            quality = float(score[j, i])
            score[max(j - 2, 0) : j + 3, max(i - 2, 0) : i + 3] = -1.0
            if quality < 0.70 or float(score.max()) >= quality - 0.03:
                continue
            dx = float(l + i + win - x)
            dy = float(t + j + win - y)
            vectors.append([float(x), float(y), dx, dy, _round(quality, 3)])
            if draw:
                draw.line((x, y, x + dx, y + dy), fill="#14ffec", width=1)
                draw.point((x + dx, y + dy), fill="#ff391c")
    if im and out_png:
        out_png.parent.mkdir(parents=True, exist_ok=True)
        im.save(out_png)
    return vectors


def rank_motion_curves(times: List[float], values: List[float]) -> Dict[str, Any]:
    """Compare spring, cubic-bezier, polynomial, exponential, and oscillation models via BIC."""
    t_raw = np.asarray(times, dtype=float)
    z_raw = np.asarray(values, dtype=float)
    if len(t_raw) < 8 or np.ptp(z_raw) < 1e-6:
        raise ValueError("Need >= 8 non-constant observations")

    # Trim leading static dwell frames so motion onset starts at t = 0.
    start_idx = 0
    span_z = float(np.ptp(z_raw))
    onset_thresh = max(1e-4, span_z * 0.015)
    for i in range(1, len(z_raw) - 7):
        if abs(z_raw[i] - z_raw[0]) > onset_thresh:
            start_idx = max(0, i - 1)
            break

    t = t_raw[start_idx:] - t_raw[start_idx]
    z = z_raw[start_idx:]
    origin = float(t_raw[start_idx])
    n = len(t)
    span = float(t[-1])
    if span <= 0:
        raise ValueError("Time span must be positive")

    floor = max(1e-6, float(np.ptp(z)) * 1e-4)
    models: List[Dict[str, Any]] = []

    def add_model(name: str, params: Dict[str, float], pred: np.ndarray, spring_derived: Optional[Dict[str, float]] = None) -> None:
        mse = float(np.mean((pred - z) ** 2))
        bic = float(n * np.log(max(floor**2, mse)) + len(params) * np.log(n))
        entry: Dict[str, Any] = {
            "name": name,
            "params": {k: _round(v, 4) for k, v in params.items()},
            "rmse": _round(math.sqrt(mse), 4),
            "bic": _round(bic, 2),
        }
        if spring_derived:
            entry["spring_derived"] = spring_derived
        models.append(entry)

    for name, deg in (("constant", 0), ("linear", 1), ("quadratic", 2)):
        c = np.polynomial.polynomial.polyfit(t, z, deg)
        names = ["offset", "velocity", "half_acceleration"][: deg + 1]
        add_model(name, dict(zip(names, c)), np.polynomial.polynomial.polyval(t, c))

    def fit_step(name: str, fn, extra_names: List[str], seeds: List[List[float]], low: List[float], high: List[float]) -> None:
        def predict(p: np.ndarray) -> np.ndarray:
            return p[0] + (p[1] - p[0]) * fn(t, *p[2:])

        best_sol = None
        for seed in seeds:
            try:
                sol = least_squares(
                    lambda p: predict(p) - z,
                    [float(z[-1]), float(z[0]), *seed],
                    bounds=([-np.inf, -np.inf, *low], [np.inf, np.inf, *high]),
                    max_nfev=300,
                )
                if sol.success and (best_sol is None or sol.cost < best_sol.cost):
                    best_sol = sol
            except Exception:
                continue
        if best_sol is not None:
            p = best_sol.x
            params = dict(zip(["target", "start", *extra_names], p))
            derived = None
            if name == "underdamped":
                omega = float(params["omega"])
                zeta = float(params["zeta"])
                derived = {
                    "stiffness": _round(omega * omega, 2),
                    "damping": _round(2.0 * zeta * omega, 2),
                    "mass": 1.0,
                    "swiftui_response": _round((2.0 * math.pi) / max(omega, 1e-4), 4),
                    "swiftui_damping_fraction": _round(zeta, 4),
                }
            elif name == "critical":
                omega = float(params["omega"])
                derived = {
                    "stiffness": _round(omega * omega, 2),
                    "damping": _round(2.0 * omega, 2),
                    "mass": 1.0,
                    "swiftui_response": _round((2.0 * math.pi) / max(omega, 1e-4), 4),
                    "swiftui_damping_fraction": 1.0,
                }
            add_model(name, params, predict(p), derived)

    fit_step("exponential", lambda tt, k: np.exp(-k * tt), ["rate"], [[3.0 / span]], [0.01 / span], [100.0 / span])
    fit_step(
        "critical",
        lambda tt, k: (1.0 + k * tt) * np.exp(-k * tt),
        ["omega"],
        [[6.0 / span], [14.0 / span]],
        [0.01 / span],
        [120.0 / span],
    )

    def spring_under(tt: np.ndarray, omega: float, zeta: float) -> np.ndarray:
        wd = omega * np.sqrt(max(1e-6, 1.0 - zeta * zeta))
        return np.exp(-omega * zeta * tt) * (np.cos(wd * tt) + (omega * zeta / wd) * np.sin(wd * tt))

    fit_step(
        "underdamped",
        spring_under,
        ["omega", "zeta"],
        [[k / span, d] for k, d in [(8.0, 0.5), (16.0, 0.35), (28.0, 0.25)]],
        [0.05 / span, 0.02],
        [160.0 / span, 0.999],
    )

    def spring_over(tt: np.ndarray, slow: float, gap: float) -> np.ndarray:
        return ((slow + gap) * np.exp(-slow * tt) - slow * np.exp(-(slow + gap) * tt)) / gap

    fit_step(
        "overdamped",
        spring_over,
        ["slow", "gap"],
        [[3.0 / span, 10.0 / span]],
        [0.01 / span, 0.01 / span],
        [100.0 / span, 200.0 / span],
    )

    def cubic_bezier(tt: np.ndarray, x1: float, y1: float, x2: float, y2: float) -> np.ndarray:
        def eval_cubic(u: np.ndarray, a: float, b: float) -> np.ndarray:
            return 3.0 * u * (1.0 - u) ** 2 * a + 3.0 * u * u * (1.0 - u) * b + u**3

        s = np.clip(tt / span, 0.0, 1.0)
        u = s.copy()
        for _ in range(10):
            dx = 3.0 * ((1.0 - u) ** 2 * x1 + 2.0 * (1.0 - u) * u * (x2 - x1) + u * u * (1.0 - x2))
            u = np.clip(u - (eval_cubic(u, x1, x2) - s) / np.maximum(dx, 1e-8), 0.0, 1.0)
        return 1.0 - eval_cubic(u, y1, y2)

    fit_step(
        "cubic_bezier",
        cubic_bezier,
        ["x1", "y1", "x2", "y2"],
        [[0.25, 0.1, 0.25, 1.0], [0.42, 0.0, 0.58, 1.0], [0.22, 1.0, 0.36, 1.0]],
        [0.01, -1.5, 0.01, -1.5],
        [0.99, 2.5, 0.99, 2.5],
    )

    # Periodic oscillation fit via Lomb-Scargle peak + nonlinear refinement.
    max_cycles = max(1.5, min(40.0, (n - 1) * 0.45))
    grid = np.linspace(0.6, max_cycles, max(120, min(2048, n * 6))) * 2.0 * np.pi / span
    power = lombscargle(t, z - z.mean(), grid)
    w0 = float(grid[int(power.argmax())])

    def osc_basis(w: float) -> np.ndarray:
        return np.column_stack((np.ones(n), np.cos(w * t), np.sin(w * t)))

    c0 = np.linalg.lstsq(osc_basis(w0), z, rcond=None)[0]
    try:
        osc_sol = least_squares(
            lambda p: osc_basis(p[3]) @ p[:3] - z,
            [float(c0[0]), float(c0[1]), float(c0[2]), w0],
            bounds=([-np.inf, -np.inf, -np.inf, float(grid[0])], [np.inf, np.inf, np.inf, float(grid[-1])]),
            max_nfev=250,
        )
        p = osc_sol.x
        pred = osc_basis(p[3]) @ p[:3]
        add_model(
            "oscillation",
            {
                "offset": p[0],
                "amplitude": math.hypot(p[1], p[2]),
                "omega": p[3],
                "hz": p[3] / (2.0 * math.pi),
            },
            pred,
        )
    except Exception:
        pass

    models.sort(key=lambda m: m["bic"])
    return {
        "t0": _round(origin, 4),
        "duration_s": _round(span, 4),
        "observations": n,
        "models": models[:5],
    }


def measure_lens_warp(source_gray: np.ndarray, target_gray: np.ndarray, diag_dir: Path) -> Dict[str, Any]:
    """Backward patch-match distortion estimator (translation, scale, radial lens, twist)."""
    vectors = patch_flow(target_gray, source_gray, diag_dir / "sampling.png")
    h, w = source_gray.shape
    report: Dict[str, Any] = {"matches": len(vectors), "best": None, "models": []}
    if len(vectors) < 12:
        return report

    v = np.asarray(vectors, dtype=float)
    center = np.array([(w - 1) / 2.0, (h - 1) / 2.0])
    points = v[:, :2] - center
    offsets = v[:, 2:4]
    train = (np.arange(len(v)) % 4) != 0
    if int(train.sum()) < 8 or int((~train).sum()) < 2:
        train = np.ones(len(v), dtype=bool)
        val_mask = train
    else:
        val_mask = ~train

    names = ["tx", "ty", "scale_delta", "radial", "twist"]
    radius_norm = max(1.0, (min(h, w) / 2.0) ** 2)

    def field(p: List[float], xy: np.ndarray) -> np.ndarray:
        tx, ty, s, r, k = list(p) + [0.0] * (5 - len(p))
        d2 = (xy**2).sum(axis=-1, keepdims=True) / radius_norm
        return np.array([tx, ty]) + (s + r * d2) * xy + k * np.stack([-xy[..., 1], xy[..., 0]], axis=-1)

    for count in (2, 3, 4, 5):
        init = [*np.median(offsets[train], axis=0).tolist(), *([0.0] * (count - 2))]
        sol = least_squares(lambda p: (field(p, points[train]) - offsets[train]).ravel(), init, loss="soft_l1", f_scale=0.8)
        if not sol.success or np.linalg.matrix_rank(sol.jac) < count:
            continue
        errs = np.linalg.norm(field(sol.x.tolist(), points[val_mask]) - offsets[val_mask], axis=1)
        # Robust trimmed RMSE (drop worst 15% occluded rim outliers) for honest model selection
        # when specular glass rims partially occlude background texture.
        sorted_errs = np.sort(errs)
        keep_n = max(4, int(math.ceil(len(sorted_errs) * 0.85)))
        robust_rmse = float(np.sqrt(np.mean(sorted_errs[:keep_n] ** 2)))
        report["models"].append(
            {
                "params": {k: _round(val, 4) for k, val in zip(names, sol.x.tolist())},
                "rmse_px": _round(robust_rmse, 4),
                "median_err_px": _round(float(np.median(errs)), 4),
            }
        )

    if not report["models"]:
        return report

    min_err = min(m["rmse_px"] for m in report["models"])
    best = next(m for m in report["models"] if m["rmse_px"] <= min_err + 0.1)
    report["best"] = best

    yy, xx = np.indices((h, w))
    xy = np.stack([xx, yy], axis=-1).astype(float)
    uv = xy + field(list(best["params"].values()), xy - center)
    fitted = ndimage.map_coordinates(source_gray, [uv[..., 1], uv[..., 0]], order=1, mode="nearest")
    valid = np.all((uv >= 0) & (uv <= [w - 1, h - 1]), axis=-1)
    if valid.any():
        report["valid_fraction"] = _round(float(valid.mean()), 4)
        report["before_mae"] = _round(float(np.abs(target_gray - source_gray)[valid].mean()), 3)
        report["after_mae"] = _round(float(np.abs(target_gray - fitted)[valid].mean()), 3)
    save_heatmap(np.abs(target_gray - fitted) * valid, diag_dir / "residual.png")
    Image.fromarray(np.clip(fitted, 0, 255).astype(np.uint8)).save(diag_dir / "predicted.png")
    return report


def subpixel_channel_shift(ch_a: np.ndarray, ch_b: np.ndarray, max_lag: int = 8) -> float:
    """Estimate horizontal/radial 1D subpixel shift between two color channels using 2D phase correlation."""
    a = ch_a - ch_a.mean()
    b = ch_b - ch_b.mean()
    if a.std() < 2.0 or b.std() < 2.0:
        return 0.0
    cross = np.fft.fft2(b) * np.conj(np.fft.fft2(a))
    corr = np.fft.ifft2(cross / np.maximum(1e-8, np.abs(cross))).real
    h, w = corr.shape
    corr_shift = np.fft.fftshift(corr)
    cy, cx = h // 2, w // 2
    sub = corr_shift[max(0, cy - max_lag) : min(h, cy + max_lag + 1), max(0, cx - max_lag) : min(w, cx + max_lag + 1)]
    j, i = np.unravel_index(int(sub.argmax()), sub.shape)
    # Quadratic subpixel refinement around peak.
    dy = float(j - (cy - max(0, cy - max_lag)))
    dx = float(i - (cx - max(0, cx - max_lag)))
    if 0 < i < sub.shape[1] - 1:
        denom = sub[j, i - 1] - 2.0 * sub[j, i] + sub[j, i + 1]
        if abs(denom) > 1e-8:
            dx += 0.5 * (sub[j, i - 1] - sub[j, i + 1]) / denom
    if 0 < j < sub.shape[0] - 1:
        denom = sub[j - 1, i] - 2.0 * sub[j, i] + sub[j + 1, i]
        if abs(denom) > 1e-8:
            dy += 0.5 * (sub[j - 1, i] - sub[j + 1, i]) / denom
    return float(math.hypot(dx, dy))


def analyze_optical_material(
    frame_rgb: np.ndarray,
    fft_peaks: List[Dict[str, float]],
    phase_fit: Optional[Dict[str, float]],
    warp_report: Optional[Dict[str, Any]],
) -> Dict[str, Any]:
    """Compute Liquid Glass (dispersion, rim Fresnel) & Liquid Metal (FFT, contrast bands, iridescence) metrics."""
    rgb = frame_rgb.astype(float)
    r_ch, g_ch, b_ch = rgb[..., 0], rgb[..., 1], rgb[..., 2]
    luma = 0.2126 * r_ch + 0.7152 * g_ch + 0.0722 * b_ch

    gx = ndimage.sobel(luma, axis=1)
    gy = ndimage.sobel(luma, axis=0)
    grad = np.hypot(gx, gy)
    edge_thresh = float(np.percentile(grad, 88))
    rim_mask = grad >= max(10.0, edge_thresh)

    # Chromatic dispersion: R-G and B-G subpixel displacement weighted to rim neighborhood + RGB rim divergence.
    rim_r = r_ch * rim_mask
    rim_g = g_ch * rim_mask
    rim_b = b_ch * rim_mask
    rg_shift = subpixel_channel_shift(rim_g, rim_r)
    bg_shift = subpixel_channel_shift(rim_g, rim_b)
    # Also check full-crop channel shift (captures global lens dispersion cleanly).
    full_rg = subpixel_channel_shift(g_ch, r_ch)
    full_bg = subpixel_channel_shift(g_ch, b_ch)
    rg_px = max(rg_shift, full_rg)
    bg_px = max(bg_shift, full_bg)
    dispersion_px = max(rg_px, bg_px)

    rim_chroma = float(np.mean(np.abs(r_ch[rim_mask] - b_ch[rim_mask]))) if rim_mask.any() else 0.0
    interior_median = float(np.median(luma)) or 1.0
    rim_p99 = float(np.percentile(luma[rim_mask], 99)) if rim_mask.any() else float(np.percentile(luma, 99))
    rim_specular_ratio = rim_p99 / max(10.0, interior_median)

    # Metal / shader reflection bands & iridescence.
    p5, p95 = float(np.percentile(luma, 5)), float(np.percentile(luma, 95))
    contrast = p95 - p5
    dark_band_frac = float(np.mean(luma < 42.0))
    specular_peak_frac = float(np.mean(luma > 215.0))

    cmax = np.maximum(np.maximum(r_ch, g_ch), b_ch)
    cmin = np.minimum(np.minimum(r_ch, g_ch), b_ch)
    sat = np.where(cmax > 1.0, (cmax - cmin) / np.maximum(cmax, 1.0), 0.0)
    bright_mask = luma > 100.0
    sat_mean = float(np.mean(sat[bright_mask])) if bright_mask.any() else float(np.mean(sat))
    # Hue spread among saturated pixels distinguishes iridescence from a single tint.
    sat_mask = sat > 0.22
    hue_spread = 0.0
    if int(sat_mask.sum()) > 30:
        rr, gg, bb = r_ch[sat_mask], g_ch[sat_mask], b_ch[sat_mask]
        delta = np.maximum(1e-5, cmax[sat_mask] - cmin[sat_mask])
        hue = np.zeros_like(rr)
        m_r = cmax[sat_mask] == rr
        m_g = cmax[sat_mask] == gg
        m_b = cmax[sat_mask] == bb
        hue[m_r] = ((gg[m_r] - bb[m_r]) / delta[m_r]) % 6.0
        hue[m_g] = ((bb[m_g] - rr[m_g]) / delta[m_g]) + 2.0
        hue[m_b] = ((rr[m_b] - gg[m_b]) / delta[m_b]) + 4.0
        hue_rad = hue * (math.pi / 3.0)
        # Circular variance in [0, 1].
        r_vec = math.hypot(float(np.mean(np.cos(hue_rad))), float(np.mean(np.sin(hue_rad))))
        hue_spread = max(0.0, 1.0 - r_vec)
    iridescence_score = sat_mean * hue_spread

    has_lens_warp = bool(
        warp_report
        and warp_report.get("best")
        and abs(warp_report["best"]["params"].get("radial", 0.0)) > 0.015
        and warp_report.get("after_mae", 999) < warp_report.get("before_mae", 0) * 0.9
    )

    material_hint = "interactive-ui"
    if has_lens_warp or (dispersion_px >= 0.65 and rim_chroma > 18.0):
        material_hint = "liquid-glass"
    elif contrast >= 145.0 and dark_band_frac >= 0.12 and specular_peak_frac >= 0.03:
        material_hint = "liquid-metal-iridescent" if iridescence_score >= 0.18 else "liquid-metal"
    elif fft_peaks and phase_fit and phase_fit.get("rms_rad", 9.0) < 0.35:
        material_hint = "shader-surface"

    refs = ["references/motion-and-physics.md", "references/export-formats.md", "references/verification.md"]
    if material_hint == "liquid-glass":
        refs.insert(0, "references/liquid-glass.md")
    elif material_hint.startswith("liquid-metal"):
        refs.insert(0, "references/liquid-metal.md")

    return {
        "material_hint": material_hint,
        "glass": {
            "chromatic_dispersion_px": _round(dispersion_px, 3),
            "rg_shift_px": _round(rg_px, 3),
            "bg_shift_px": _round(bg_px, 3),
            "rim_rb_divergence": _round(rim_chroma, 2),
            "rim_specular_ratio": _round(rim_specular_ratio, 3),
            "edge_sharpness": _round(float(np.percentile(grad, 95)), 2),
            "lens_warp_detected": has_lens_warp,
        },
        "metal": {
            "contrast_p95_p5": _round(contrast, 2),
            "luma_std": _round(float(luma.std()), 2),
            "dark_band_fraction": _round(dark_band_frac, 4),
            "specular_peak_fraction": _round(specular_peak_frac, 4),
            "iridescence_score": _round(iridescence_score, 4),
            "dominant_fft_peaks": fft_peaks[:4],
            "flow_speed_hz": phase_fit["hz"] if phase_fit else None,
        },
        "recommended_references": refs,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Analyze a UI component video or GIF for unmake-ui.")
    parser.add_argument("source", help="Path to video (.mp4/.mov/.webm) or animated .gif")
    parser.add_argument("--out", default=".uui/video", help="Output directory (default: .uui/video)")
    parser.add_argument("--samples", type=int, default=16, help="Key frames to extract (default: 16)")
    parser.add_argument("--roi", help="Optional crop x,y,w,h in native display pixels")
    parser.add_argument("--color", help="Optional target RGB triplet r,g,b for color-mask tracking")
    parser.add_argument("--tolerance", type=float, default=35.0, help="RGB Euclidean tolerance for --color")
    parser.add_argument("--warp-frames", help="Explicit source,target frame indices for lens warp (e.g. 0,10)")
    args = parser.parse_args()

    source = Path(args.source).resolve(strict=True)
    out_dir = Path(args.out)
    frames_dir = out_dir / "frames"
    diag_dir = out_dir / "diagnostics"
    frames_dir.mkdir(parents=True, exist_ok=True)
    diag_dir.mkdir(parents=True, exist_ok=True)

    scene = probe_media(source)
    w, h = scene["width"], scene["height"]
    raw_frames = decode_all_frames(source, w, h, len(scene["frames"]))
    if len(raw_frames) < len(scene["frames"]):
        scene["frames"] = scene["frames"][: len(raw_frames)]
    n = len(raw_frames)
    if n == 0:
        raise RuntimeError("No frames decoded")

    # Compute global & 16x16 tile motion diffs to discover key moments.
    prev = None
    for i, arr in enumerate(raw_frames):
        cur = arr.astype(np.int16)
        if prev is not None:
            diff = np.abs(cur - prev).mean(axis=2)
            pad = np.pad(diff, ((0, (-h) % 16), (0, (-w) % 16)))
            tiles = pad.reshape(pad.shape[0] // 16, 16, -1, 16).mean(axis=(1, 3))
            scene["frames"][i]["mean_diff"] = _round(float(diff.mean()), 3)
            scene["frames"][i]["local_diff"] = _round(float(tiles.max()), 3)
        prev = cur

    local_vals = np.array([r["local_diff"] for r in scene["frames"]])
    mean_vals = np.array([r["mean_diff"] for r in scene["frames"]])
    events: List[int] = []
    for arr_v in (local_vals, mean_vals):
        peaks = np.flatnonzero((arr_v > 0.5) & (arr_v >= np.r_[0, arr_v[:-1]]) & (arr_v >= np.r_[arr_v[1:], 0]))
        for idx in sorted(peaks.tolist(), key=lambda j: -arr_v[j])[: args.samples]:
            if idx not in events:
                events.append(idx)
    scene["events"] = events[: args.samples]

    picked = set(sample_frame_ids(n, max(4, min(args.samples, n))))
    for ev in scene["events"]:
        if len(picked) < max(args.samples, 6):
            picked.add(ev)
    picked_sorted = sorted(picked)

    thumbs: List[Image.Image] = []
    labels: List[str] = []
    for idx in picked_sorted:
        rel = f"frames/{idx:06d}.png"
        im = Image.fromarray(raw_frames[idx])
        im.save(out_dir / rel)
        scene["frames"][idx]["file"] = rel
        thumbs.append(im)
        labels.append(f"f={idx} t={scene['frames'][idx]['t']:.3f}s")
    save_contact_sheet(thumbs, labels, out_dir / "overview.png")
    save_json(out_dir / "scene.json", scene)

    # Crop ROI for motion, curve, warp, and optical material analysis.
    if args.roi:
        rx, ry, rw, rh = [int(v.strip()) for v in args.roi.split(",")]
    else:
        rx, ry, rw, rh = 0, 0, w, h
    crops = [f[ry : ry + rh, rx : rx + rw] for f in raw_frames]
    grays = [np.asarray(Image.fromarray(c).convert("L"), dtype=float) for c in crops]

    # Reference background median for foreground motion tracking.
    sample_idx = sample_frame_ids(n, min(24, n))
    median_rgb = np.median(np.stack([crops[i] for i in sample_idx], axis=0), axis=0)
    var_map = np.std(np.stack([crops[i].astype(float) for i in sample_idx], axis=0), axis=0).mean(axis=2)
    save_heatmap(var_map, diag_dir / "variance.png")

    color_target = np.array([float(v.strip()) for v in args.color.split(",")]) if args.color else None

    # Spatial 2D FFT on mid frame (avoids blank frame 0) + carrier phase tracking.
    mid_idx = min(n - 1, max(0, n // 2))
    fft_peaks = fft_spectrum(grays[mid_idx])
    carrier = None
    if fft_peaks:
        p0 = fft_peaks[0]
        xx = np.arange(rw) + 0.5
        yy = np.arange(rh) + 0.5
        carrier = np.exp(-2j * np.pi * (p0["fx"] * xx + p0["fy"] * yy[:, None]))

    tracks: List[Dict[str, Any]] = []
    xt_rows = []
    prev_gray = None
    for i, (crop, gray) in enumerate(zip(crops, grays)):
        t_val = scene["frames"][i]["t"]
        row: Dict[str, Any] = {"id": i, "t": t_val, "luma": _round(float(gray.mean()), 3)}
        xt_rows.append(gray[rh // 2, :])
        if prev_gray is not None:
            dx, dy, prms = phase_corr_shift(prev_gray, gray)
            row["shift_dx"] = dx
            row["shift_dy"] = dy
            row["peak_rms"] = _round(prms, 2)
        if carrier is not None:
            coeff = complex(np.mean((gray - gray.mean()) * carrier))
            row["phase"] = _round(float(np.angle(coeff)), 5)
            row["amplitude"] = _round(float(2.0 * abs(coeff)), 4)
        if color_target is not None:
            mask = np.sum((crop.astype(float) - color_target) ** 2, axis=2) <= (args.tolerance**2)
        else:
            diff_bg = np.linalg.norm(crop.astype(float) - median_rgb, axis=2)
            thresh = max(14.0, float(np.percentile(diff_bg, 88)))
            mask = diff_bg > thresh
        yy, xx = np.where(mask)
        if len(xx) >= 4:
            row["cx"] = _round(rx + float(xx.mean()) + 0.5, 2)
            row["cy"] = _round(ry + float(yy.mean()) + 0.5, 2)
            row["bbox_w"] = int(np.ptp(xx)) + 1
            row["bbox_h"] = int(np.ptp(yy)) + 1
            row["pixels"] = int(len(xx))
        tracks.append(row)
        prev_gray = gray

    Image.fromarray(np.clip(np.asarray(xt_rows), 0, 255).astype(np.uint8)).save(diag_dir / "xt.png")

    phase_fit = None
    if carrier is not None and n >= 5:
        phases = np.unwrap([r["phase"] for r in tracks])
        amps = np.array([r["amplitude"] for r in tracks])
        times_arr = np.array([r["t"] for r in tracks])
        if float(amps.min()) > 1.5 and float(times_arr[-1] - times_arr[0]) > 0:
            slope, offset = np.polyfit(times_arr, phases, 1, w=amps)
            err = phases - (slope * times_arr + offset)
            phase_fit = {
                "hz": _round(float(-slope / (2.0 * np.pi)), 4),
                "cos_phase_rad": _round(float(offset), 4),
                "rms_rad": _round(float(np.sqrt(np.mean(err**2))), 4),
            }

    cxs = [r["cx"] for r in tracks if "cx" in r]
    cys = [r["cy"] for r in tracks if "cy" in r]
    motion_report = {
        "frames": n,
        "roi": [rx, ry, rw, rh],
        "active_range": {"start_t": scene["frames"][0]["t"], "end_t": scene["frames"][-1]["t"]},
        "centroid_span": {
            "dx_px": _round(max(cxs) - min(cxs), 2) if len(cxs) >= 2 else 0.0,
            "dy_px": _round(max(cys) - min(cys), 2) if len(cys) >= 2 else 0.0,
        },
        "fft_peaks": fft_peaks,
        "phase_fit": phase_fit,
        "tracks": tracks,
    }
    save_json(out_dir / "motion.json", motion_report)

    # Fit motion curves on tracked channels.
    fits: Dict[str, Any] = {}
    for field in ("cx", "cy", "luma"):
        valid = [(r["t"], r[field]) for r in tracks if field in r]
        if len(valid) >= 8:
            ts, vs = zip(*valid)
            if float(np.ptp(vs)) > 0.5:
                try:
                    fits[field] = rank_motion_curves(list(ts), list(vs))
                except Exception:
                    pass

    best_overall = None
    for field in ("cx", "cy", "luma"):
        if field in fits and fits[field]["models"]:
            top = fits[field]["models"][0]
            if best_overall is None or (field in ("cx", "cy") and best_overall["field"] == "luma"):
                best_overall = {"field": field, "model": top["name"], "rmse": top["rmse"], "params": top["params"]}
    save_json(out_dir / "curves.json", {"fits": fits, "best_overall": best_overall})

    # Background refraction / lens warp analysis.
    warp_report: Optional[Dict[str, Any]] = None
    if n >= 2:
        if args.warp_frames:
            sf, tf = [int(v.strip()) for v in args.warp_frames.split(",")]
        else:
            sf = 0
            # Choose frame with largest mean diff from frame 0.
            diffs_from_0 = [float(np.abs(g - grays[0]).mean()) for g in grays]
            tf = int(np.argmax(diffs_from_0))
        if 0 <= sf < n and 0 <= tf < n and sf != tf:
            warp_report = measure_lens_warp(grays[sf], grays[tf], diag_dir)
            warp_report["source_frame"] = sf
            warp_report["target_frame"] = tf
            warp_report["roi"] = [rx, ry, rw, rh]
            save_json(out_dir / "warp.json", warp_report)

    # Optical material analysis on peak-difference frame (or mid frame).
    opt_idx = int(np.argmax([float(np.abs(g - grays[0]).mean()) for g in grays])) if n > 1 else 0
    if opt_idx == 0 and n > 1:
        opt_idx = mid_idx
    material_report = analyze_optical_material(crops[opt_idx], fft_peaks, phase_fit, warp_report)
    save_json(out_dir / "material.json", material_report)

    print(f"Saved video/GIF artifacts to {out_dir}/")
    print(f"- Clip: {w}x{h}, {n} frames, {scene['duration_s']}s | key events: {scene['events'][:6]}")
    print(f"- Material hint: {material_report['material_hint']}")
    if best_overall:
        print(f"- Top motion curve: {best_overall['field']} -> {best_overall['model']} (RMSE={best_overall['rmse']})")
    if warp_report and warp_report.get("best"):
        print(f"- Lens warp: matches={warp_report['matches']}, radial={warp_report['best']['params'].get('radial', 0)}, MAE {warp_report.get('before_mae')} -> {warp_report.get('after_mae')}")
    print("Next: node inspect.mjs summary | motion | curves | material | warp")
    return 0


if __name__ == "__main__":
    sys.exit(main())
