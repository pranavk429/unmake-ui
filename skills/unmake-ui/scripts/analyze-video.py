#!/usr/bin/env python3
"""Local Video/GIF Component Forensics & 4-Layer Optical Inversion for unmake-ui v2.0 (by Pranav / @pranavk429).

Zero ML weights & zero extra packages (strictly FFmpeg/ffprobe + NumPy + SciPy + Pillow):
  1. Native-PTS frames, key motion events, and labeled overview contact sheet
  2. 4-Layer Temporal Decomposition:
       - Clean inpainted background (clean_bg.png)
       - Optical silhouette mask + Subpixel Squircle/Rounded-Box SDF contour fit (cx, cy, w, h, r, squircle_n)
       - Crisp unwarped foreground UI text/icon edge detection
       - Pure-NumPy 3-level Pyramid Lucas-Kanade dense optical flow (rigid, radial, curl/swirl, divergence epicenter, tilt)
  3. Multi-Object Connected-Component Tracking + Motion Phase Segmentation
  4. BIC-ranked motion curve fits (underdamped/critical/overdamped spring vs cubic-bezier vs oscillation)
  5. Direct Optical Inversion: lens refraction warp + bevel dome curve + RGB chromatic dispersion +
     2D FFT ripple pitch/speed + 4-color k-means palette + studio reflection-band profile
  6. Auto-emits unified .uui/component.ir.json ready for autotune.mjs & emit.mjs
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


def extract_palette_kmeans(frame_rgb: np.ndarray, k: int = 4) -> List[str]:
    """Deterministic NumPy k-means palette extraction (sorted dark -> bright)."""
    h, w, _ = frame_rgb.shape
    step = max(1, int(math.sqrt((h * w) / 2500.0)))
    pts = frame_rgb[::step, ::step].reshape(-1, 3).astype(float)
    if len(pts) < k:
        return ["#0b1020", "#38bdf8", "#a855f7", "#f472b6"][:k]
    luma = 0.2126 * pts[:, 0] + 0.7152 * pts[:, 1] + 0.0722 * pts[:, 2]
    quantiles = np.linspace(5, 95, k)
    centers = np.array([pts[np.argmin(np.abs(luma - np.percentile(luma, q)))] for q in quantiles], dtype=float)
    for _ in range(10):
        dists = np.sum((pts[:, None, :] - centers[None, :, :]) ** 2, axis=2)
        labels = np.argmin(dists, axis=1)
        new_centers = centers.copy()
        for ci in range(k):
            members = pts[labels == ci]
            if len(members) > 0:
                new_centers[ci] = members.mean(axis=0)
        if np.allclose(new_centers, centers, atol=0.5):
            break
        centers = new_centers
    order = np.argsort(0.2126 * centers[:, 0] + 0.7152 * centers[:, 1] + 0.0722 * centers[:, 2])
    out = []
    for c in centers[order]:
        r, g, b = [max(0, min(255, int(round(v)))) for v in c]
        out.append(f"#{r:02x}{g:02x}{b:02x}")
    return out


def fit_squircle_contour(mask: np.ndarray) -> Optional[Dict[str, float]]:
    """Subpixel superellipse/squircle rounded-box SDF contour fit via scipy least_squares."""
    if mask.sum() < 40:
        return None
    eroded = ndimage.binary_erosion(mask)
    boundary = mask ^ eroded
    ys, xs = np.where(boundary)
    if len(xs) < 16:
        return None
    if len(xs) > 400:
        idx = np.linspace(0, len(xs) - 1, 400).astype(int)
        xs, ys = xs[idx], ys[idx]
    pts_x = xs.astype(float)
    pts_y = ys.astype(float)

    cx0 = float(pts_x.mean())
    cy0 = float(pts_y.mean())
    hw0 = max(4.0, float(pts_x.max() - pts_x.min()) * 0.5)
    hh0 = max(4.0, float(pts_y.max() - pts_y.min()) * 0.5)
    r0 = min(hw0, hh0) * 0.35

    def sd_squircle(p: np.ndarray) -> np.ndarray:
        cx, cy, hw, hh, r, n = p
        rr = min(r, hw, hh)
        qx = np.abs(pts_x - cx) - (hw - rr)
        qy = np.abs(pts_y - cy) - (hh - rr)
        mx = np.maximum(qx, 0.0)
        my = np.maximum(qy, 0.0)
        corner = np.power(np.power(mx, n) + np.power(my, n) + 1e-6, 1.0 / n)
        return corner + np.minimum(np.maximum(qx, qy), 0.0) - rr

    try:
        sol = least_squares(
            sd_squircle,
            [cx0, cy0, hw0, hh0, r0, 2.5],
            bounds=(
                [cx0 - hw0 * 0.5, cy0 - hh0 * 0.5, 4.0, 4.0, 0.0, 2.0],
                [cx0 + hw0 * 0.5, cy0 + hh0 * 0.5, mask.shape[1] * 0.6, mask.shape[0] * 0.6, min(mask.shape) * 0.5, 8.0],
            ),
            loss="soft_l1",
            max_nfev=120,
        )
        cx, cy, hw, hh, r, n = sol.x.tolist()
        rmse = float(np.sqrt(np.mean(sol.fun**2)))
        return {
            "cx": _round(cx, 2),
            "cy": _round(cy, 2),
            "width": _round(hw * 2.0, 1),
            "height": _round(hh * 2.0, 1),
            "radius": _round(min(r, hw, hh), 1),
            "squircle_n": _round(n, 2),
            "contour_rmse_px": _round(rmse, 3),
        }
    except Exception:
        return None


def pyramid_lucas_kanade(gray_a: np.ndarray, gray_b: np.ndarray) -> Dict[str, Any]:
    """Pure-NumPy/SciPy 3-level coarse-to-fine dense Lucas-Kanade optical flow + field decomposition."""
    h, w = gray_a.shape
    scale = min(1.0, 160.0 / max(h, w, 1))
    if scale < 1.0:
        a = ndimage.zoom(gray_a, scale, order=1)
        b = ndimage.zoom(gray_b, scale, order=1)
    else:
        a, b = gray_a.astype(float), gray_b.astype(float)

    ah, aw = a.shape
    if min(ah, aw) < 12:
        return {"mean_speed_px": 0.0, "rigid_dx": 0.0, "rigid_dy": 0.0, "curl_mean": 0.0, "divergence_peak": None, "tilt_score": 0.0}

    vx = np.zeros((ah, aw), dtype=float)
    vy = np.zeros((ah, aw), dtype=float)

    for lvl in (2, 1, 0):
        fac = 0.5**lvl
        la = ndimage.zoom(a, fac, order=1) if lvl > 0 else a
        lb = ndimage.zoom(b, fac, order=1) if lvl > 0 else b
        lh, lw = la.shape
        if min(lh, lw) < 8:
            continue
        vx_l = ndimage.zoom(vx, (lh / vx.shape[0], lw / vx.shape[1]), order=1) * (lw / max(1.0, vx.shape[1]))
        vy_l = ndimage.zoom(vy, (lh / vy.shape[0], lw / vy.shape[1]), order=1) * (lh / max(1.0, vy.shape[0]))

        yy, xx = np.indices((lh, lw), dtype=float)
        warped_b = ndimage.map_coordinates(lb, [np.clip(yy + vy_l, 0, lh - 1), np.clip(xx + vx_l, 0, lw - 1)], order=1, mode="nearest")

        ix = ndimage.sobel(la, axis=1) / 8.0
        iy = ndimage.sobel(la, axis=0) / 8.0
        it = warped_b - la

        win = 7
        sxx = ndimage.uniform_filter(ix * ix, size=win)
        syy = ndimage.uniform_filter(iy * iy, size=win)
        sxy = ndimage.uniform_filter(ix * iy, size=win)
        sxt = ndimage.uniform_filter(ix * it, size=win)
        syt = ndimage.uniform_filter(iy * it, size=win)

        reg = 1e-2 + 1e-4 * (sxx + syy)
        det = (sxx + reg) * (syy + reg) - sxy * sxy
        du = -((syy + reg) * sxt - sxy * syt) / np.maximum(det, 1e-6)
        dv = -((sxx + reg) * syt - sxy * sxt) / np.maximum(det, 1e-6)
        du = np.clip(du, -4.0, 4.0)
        dv = np.clip(dv, -4.0, 4.0)

        vx = vx_l + du
        vy = vy_l + dv

    # Rescale flow back to native ROI pixels.
    inv_s = 1.0 / max(scale, 1e-4)
    vx_px = vx * inv_s
    vy_px = vy * inv_s
    speed = np.hypot(vx_px, vy_px)

    dvx_dx = ndimage.sobel(vx_px, axis=1) / 8.0
    dvx_dy = ndimage.sobel(vx_px, axis=0) / 8.0
    dvy_dx = ndimage.sobel(vy_px, axis=1) / 8.0
    dvy_dy = ndimage.sobel(vy_px, axis=0) / 8.0

    curl = dvy_dx - dvx_dy
    div = dvx_dx + dvy_dy
    abs_div = np.abs(div)
    py, px = np.unravel_index(int(abs_div.argmax()), abs_div.shape)
    div_peak = {
        "x_norm": _round(px / max(1, aw - 1), 3),
        "y_norm": _round(py / max(1, ah - 1), 3),
        "strength": _round(float(abs_div[py, px]), 4),
    }

    # Estimate perspective tilt from linear spatial shear of flow across X/Y.
    yy_n = (np.linspace(-1, 1, ah))[:, None]
    xx_n = (np.linspace(-1, 1, aw))[None, :]
    tilt_x = float(np.mean(vx_px * xx_n))
    tilt_y = float(np.mean(vy_px * yy_n))
    tilt_score = float(math.hypot(tilt_x, tilt_y))

    return {
        "mean_speed_px": _round(float(speed.mean()), 3),
        "p95_speed_px": _round(float(np.percentile(speed, 95)), 3),
        "rigid_dx": _round(float(np.median(vx_px)), 3),
        "rigid_dy": _round(float(np.median(vy_px)), 3),
        "curl_mean": _round(float(np.mean(np.abs(curl))), 4),
        "divergence_peak": div_peak,
        "tilt_score": _round(tilt_score, 4),
    }


def segment_motion_phases(times: List[float], energy: List[float]) -> List[Dict[str, Any]]:
    """Detect discrete motion phases (idle / active bursts) from frame-to-frame diff energy."""
    if len(times) < 4:
        return [{"phase": "full", "start_frame": 0, "end_frame": max(0, len(times) - 1), "start_t": times[0] if times else 0.0, "end_t": times[-1] if times else 0.0}]
    e = np.asarray(energy, dtype=float)
    thresh = max(0.35, float(np.percentile(e, 60)) * 0.5)
    active = e > thresh
    phases: List[Dict[str, Any]] = []
    start = 0
    for i in range(1, len(active)):
        if active[i] != active[start]:
            if i - start >= 2:
                phases.append({
                    "state": "active" if active[start] else "idle",
                    "start_frame": start,
                    "end_frame": i - 1,
                    "start_t": _round(times[start], 4),
                    "end_t": _round(times[i - 1], 4),
                })
            start = i
    if len(active) - start >= 1:
        phases.append({
            "state": "active" if active[start] else "idle",
            "start_frame": start,
            "end_frame": len(active) - 1,
            "start_t": _round(times[start], 4),
            "end_t": _round(times[-1], 4),
        })
    return phases[:8]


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
    t_raw = np.asarray(times, dtype=float)
    z_raw = np.asarray(values, dtype=float)
    if len(t_raw) < 8 or np.ptp(z_raw) < 1e-6:
        raise ValueError("Need >= 8 non-constant observations")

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
    fit_step("critical", lambda tt, k: (1.0 + k * tt) * np.exp(-k * tt), ["omega"], [[6.0 / span], [14.0 / span]], [0.01 / span], [120.0 / span])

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

    fit_step("overdamped", spring_over, ["slow", "gap"], [[3.0 / span, 10.0 / span]], [0.01 / span, 0.01 / span], [100.0 / span, 200.0 / span])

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
        add_model("oscillation", {"offset": p[0], "amplitude": math.hypot(p[1], p[2]), "omega": p[3], "hz": p[3] / (2.0 * math.pi)}, pred)
    except Exception:
        pass

    models.sort(key=lambda m: m["bic"])
    return {"t0": _round(origin, 4), "duration_s": _round(span, 4), "observations": n, "models": models[:5]}


def measure_lens_warp(source_gray: np.ndarray, target_gray: np.ndarray, diag_dir: Path) -> Dict[str, Any]:
    vectors = patch_flow(target_gray, source_gray, diag_dir / "sampling.png")
    h, w = source_gray.shape
    report: Dict[str, Any] = {"matches": len(vectors), "best": None, "models": [], "bevel_exponent": 1.6}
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

    # Estimate bevel dome profile exponent from radial magnitude vs radius.
    radii = np.linalg.norm(points, axis=1) / max(1.0, min(h, w) * 0.5)
    mags = np.linalg.norm(offsets, axis=1)
    outer = (radii > 0.35) & (radii < 1.05) & (mags > 0.5)
    if int(outer.sum()) >= 6:
        try:
            r_o = np.clip(radii[outer], 0.1, 1.0)
            m_o = mags[outer]
            slope_exp = float(np.polyfit(np.log(r_o), np.log(m_o), 1)[0])
            report["bevel_exponent"] = _round(max(0.7, min(3.2, slope_exp)), 3)
        except Exception:
            pass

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
    flow_report: Optional[Dict[str, Any]],
) -> Dict[str, Any]:
    rgb = frame_rgb.astype(float)
    r_ch, g_ch, b_ch = rgb[..., 0], rgb[..., 1], rgb[..., 2]
    luma = 0.2126 * r_ch + 0.7152 * g_ch + 0.0722 * b_ch

    gx = ndimage.sobel(luma, axis=1)
    gy = ndimage.sobel(luma, axis=0)
    grad = np.hypot(gx, gy)
    edge_thresh = float(np.percentile(grad, 88))
    rim_mask = grad >= max(10.0, edge_thresh)

    rim_r = r_ch * rim_mask
    rim_g = g_ch * rim_mask
    rim_b = b_ch * rim_mask
    rg_px = max(subpixel_channel_shift(rim_g, rim_r), subpixel_channel_shift(g_ch, r_ch))
    bg_px = max(subpixel_channel_shift(rim_g, rim_b), subpixel_channel_shift(g_ch, b_ch))
    dispersion_px = max(rg_px, bg_px)

    rim_chroma = float(np.mean(np.abs(r_ch[rim_mask] - b_ch[rim_mask]))) if rim_mask.any() else 0.0
    interior_median = float(np.median(luma)) or 1.0
    rim_p99 = float(np.percentile(luma[rim_mask], 99)) if rim_mask.any() else float(np.percentile(luma, 99))
    rim_specular_ratio = rim_p99 / max(10.0, interior_median)

    # Metal / shader reflection bands & studio key-angle inversion.
    p5, p95 = float(np.percentile(luma, 5)), float(np.percentile(luma, 95))
    contrast = p95 - p5
    dark_band_frac = float(np.mean(luma < 42.0))
    specular_peak_frac = float(np.mean(luma > 215.0))
    # Dominant highlight stripe orientation via structure tensor on bright bands.
    bright_gx = gx[luma > 160.0]
    bright_gy = gy[luma > 160.0]
    key_angle = 0.72
    if len(bright_gx) > 20:
        key_angle = float(0.5 * math.atan2(2.0 * float(np.mean(bright_gx * bright_gy)), float(np.mean(bright_gx**2 - bright_gy**2)) + 1e-6))

    cmax = np.maximum(np.maximum(r_ch, g_ch), b_ch)
    cmin = np.minimum(np.minimum(r_ch, g_ch), b_ch)
    sat = np.where(cmax > 1.0, (cmax - cmin) / np.maximum(cmax, 1.0), 0.0)
    bright_mask = luma > 100.0
    sat_mean = float(np.mean(sat[bright_mask])) if bright_mask.any() else float(np.mean(sat))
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
        r_vec = math.hypot(float(np.mean(np.cos(hue_rad))), float(np.mean(np.sin(hue_rad))))
        hue_spread = max(0.0, 1.0 - r_vec)
    iridescence_score = sat_mean * hue_spread
    palette = extract_palette_kmeans(frame_rgb, 4)

    has_lens_warp = bool(
        warp_report
        and warp_report.get("best")
        and abs(warp_report["best"]["params"].get("radial", 0.0)) > 0.015
        and warp_report.get("after_mae", 999) < warp_report.get("before_mae", 0) * 0.9
    )

    curl_mean = float((flow_report or {}).get("curl_mean", 0.0))
    tilt_score = float((flow_report or {}).get("tilt_score", 0.0))

    material_hint = "interactive-ui"
    if has_lens_warp or (dispersion_px >= 0.65 and rim_chroma > 18.0):
        material_hint = "liquid-glass"
    elif contrast >= 145.0 and dark_band_frac >= 0.12 and specular_peak_frac >= 0.03:
        material_hint = "liquid-metal-iridescent" if iridescence_score >= 0.18 else "liquid-metal"
    elif curl_mean > 0.35 and sat_mean > 0.25:
        material_hint = "fluid-sim"
    elif iridescence_score >= 0.22 and tilt_score > 0.45:
        material_hint = "holo-card-3d"
    elif fft_peaks and phase_fit and phase_fit.get("rms_rad", 9.0) < 0.35:
        material_hint = "shader-surface"
    elif sat_mean > 0.35 and hue_spread > 0.25 and contrast < 145.0:
        material_hint = "aurora-mesh"

    refs = ["references/motion-and-physics.md", "references/export-formats.md", "references/verification.md"]
    if material_hint == "liquid-glass":
        refs.insert(0, "references/liquid-glass.md")
    elif material_hint.startswith("liquid-metal"):
        refs.insert(0, "references/liquid-metal.md")
    elif material_hint in ("fluid-sim", "aurora-mesh", "holo-card-3d"):
        refs.insert(0, "references/shader-archetypes.md")

    return {
        "material_hint": material_hint,
        "palette": palette,
        "glass": {
            "chromatic_dispersion_px": _round(dispersion_px, 3),
            "rg_shift_px": _round(rg_px, 3),
            "bg_shift_px": _round(bg_px, 3),
            "rim_rb_divergence": _round(rim_chroma, 2),
            "rim_specular_ratio": _round(rim_specular_ratio, 3),
            "edge_sharpness": _round(float(np.percentile(grad, 95)), 2),
            "lens_warp_detected": has_lens_warp,
            "bevel_exponent": (warp_report or {}).get("bevel_exponent", 1.6),
        },
        "metal": {
            "contrast_p95_p5": _round(contrast, 2),
            "luma_std": _round(float(luma.std()), 2),
            "dark_band_fraction": _round(dark_band_frac, 4),
            "specular_peak_fraction": _round(specular_peak_frac, 4),
            "iridescence_score": _round(iridescence_score, 4),
            "key_angle_rad": _round(key_angle, 3),
            "dominant_fft_peaks": fft_peaks[:4],
            "flow_speed_hz": phase_fit["hz"] if phase_fit else None,
        },
        "recommended_references": refs,
    }


def build_video_ir(
    source: Path,
    rw: int,
    rh: int,
    material: Dict[str, Any],
    curves: Dict[str, Any],
    warp: Optional[Dict[str, Any]],
    layers: Dict[str, Any],
    phases: List[Dict[str, Any]],
) -> Dict[str, Any]:
    hint = material["material_hint"]
    arch_map = {
        "liquid-glass": "liquid-glass",
        "liquid-metal": "liquid-metal",
        "liquid-metal-iridescent": "liquid-metal",
        "fluid-sim": "fluid-sim",
        "aurora-mesh": "aurora-mesh",
        "holo-card-3d": "holo-card-3d",
        "shader-surface": "aurora-mesh",
        "interactive-ui": "kinetic-dom",
    }
    archetype = arch_map.get(hint, "kinetic-dom")
    contour = layers.get("squircle_fit") or {}
    geom_w = int(round(contour.get("width", rw)))
    geom_h = int(round(contour.get("height", rh)))
    geom_r = float(contour.get("radius", min(28.0, min(geom_w, geom_h) * 0.16)))
    squircle_n = float(contour.get("squircle_n", 2.0))

    radial = abs(float((warp or {}).get("best", {}).get("params", {}).get("radial", 0.0))) if warp and warp.get("best") else 0.0
    disp_px = float(material["glass"]["chromatic_dispersion_px"])
    fft0 = material["metal"]["dominant_fft_peaks"][0] if material["metal"]["dominant_fft_peaks"] else None
    ripple_scale = _round(max(1.0, min(18.0, rw / max(8.0, float(fft0["pitch_px"]) * 1.6))), 3) if fft0 else 4.5
    flow_hz = float(material["metal"]["flow_speed_hz"] or 0.0)
    speed = _round(max(0.2, min(4.0, abs(flow_hz) * 1.15 if abs(flow_hz) > 0.05 else 1.0)), 3)
    irid_score = float(material["metal"]["iridescence_score"])

    # Extract best spring/bezier kinematics.
    best = curves.get("best_overall") or {}
    top_model = best.get("model", "underdamped")
    stiffness, damping, bezier, duration_s = 260.0, 22.0, [0.22, 1.0, 0.36, 1.0], 0.45
    field = best.get("field")
    if field and field in curves.get("fits", {}):
        fit_obj = curves["fits"][field]
        duration_s = float(fit_obj.get("duration_s", 0.45))
        m0 = fit_obj["models"][0]
        if m0.get("spring_derived"):
            stiffness = float(m0["spring_derived"]["stiffness"])
            damping = float(m0["spring_derived"]["damping"])
        elif m0["name"] == "cubic_bezier":
            mp = m0["params"]
            bezier = [mp.get("x1", 0.25), mp.get("y1", 0.1), mp.get("x2", 0.25), mp.get("y2", 1.0)]

    clean_stem = "".join(w.capitalize() for w in source.stem.replace("-", "_").split("_") if w) or "VideoComponent"
    if clean_stem[0].isdigit():
        clean_stem = "U" + clean_stem

    return {
        "version": "2.0",
        "name": clean_stem,
        "source": {"kind": "video", "ref": str(source), "selector": None},
        "archetype": archetype,
        "geometry": {
            "width": max(32, geom_w),
            "height": max(32, geom_h),
            "radius": _round(geom_r, 1),
            "squircleN": _round(squircle_n, 2),
            "bevelWidth": _round(min(26.0, min(geom_w, geom_h) * 0.14), 1),
            "aspect": _round(geom_w / max(1, geom_h), 3),
            "metaball": False,
        },
        "optics": {
            "renderMode": "dom" if archetype == "kinetic-dom" else "webgl2",
            "refraction": _round(max(0.015, min(0.18, radial * 0.25 if radial > 0.01 else 0.045)), 4),
            "dispersion": _round(max(0.04, min(0.45, disp_px / 8.0 if disp_px > 0.2 else 0.16)), 4),
            "bevelExponent": float(material["glass"].get("bevel_exponent", 1.6)),
            "fresnelPower": 3.0,
            "rimIntensity": _round(max(0.2, min(1.2, float(material["glass"]["rim_specular_ratio"]) * 0.25)), 3),
            "tint": [0.94, 0.96, 1.0],
            "metalness": 1.0,
            "iridescence": _round(min(0.9, irid_score * 2.4) if irid_score >= 0.15 else 0.0, 3),
            "rippleScale": ripple_scale,
            "speed": speed,
            "darkHorizon": _round(min(0.95, max(0.4, float(material["metal"]["dark_band_fraction"]) * 2.8 + 0.35)), 3),
            "keyAngle": float(material["metal"].get("key_angle_rad", 0.72)),
            "keySharpness": 7.5,
            "contrast": _round(max(0.7, min(1.8, float(material["metal"]["contrast_p95_p5"]) / 180.0)), 3),
            "bloom": 0.22,
            "grain": 0.03,
            "glitter": 0.35,
            "curl": _round(max(0.5, min(3.0, float((layers.get("optical_flow") or {}).get("curl_mean", 0.4)) * 2.5 + 0.8)), 3),
            "viscosity": 3.5,
            "palette": material["palette"],
            "svgDisplacementScale": _round(max(12.0, min(60.0, radial * 180.0 if radial > 0.01 else 28.0)), 1),
        },
        "kinematics": {
            "motionType": top_model,
            "stiffness": _round(stiffness, 2),
            "damping": _round(damping, 2),
            "mass": 1.0,
            "bezier": bezier,
            "durationS": _round(duration_s, 3),
            "flowHz": _round(flow_hz, 3),
            "pointerReactive": True,
            "draggable": False,
            "tiltDegrees": _round(min(18.0, float((layers.get("optical_flow") or {}).get("tilt_score", 0.0)) * 12.0 + 6.0), 1),
            "magnetStrength": 0.25,
            "phases": phases,
        },
        "passes": [
            {
                "id": "main",
                "kind": "dom-css" if archetype == "kinetic-dom" else "archetype",
                "fragmentFile": None,
                "vertexFile": None,
                "inputs": [],
                "output": "screen",
            }
        ],
        "uniforms": {
            "uTime": {"binding": "clock", "rate": 1.0},
            "uPointer": {"binding": "pointer_spring", "stiffness": _round(stiffness, 1), "damping": _round(damping, 1)},
        },
        "domSlots": {
            "title": "",
            "subtitle": "",
            "background": material["palette"][0] if material["palette"] else "#0b1020",
            "surfaceBg": "rgba(255,255,255,0.08)",
            "textColor": "#f8fafc",
            "fontFamily": "Inter, system-ui, sans-serif",
            "border": "1px solid rgba(255,255,255,0.16)",
            "boxShadow": "0 18px 50px rgba(0,0,0,0.35)",
            "elements": [],
        },
        "props": ["refraction", "dispersion", "bevel", "radius", "tint", "interactive", "children"]
        if archetype == "liquid-glass"
        else ["metalness", "iridescence", "speed", "rippleScale", "tint", "interactive", "children"],
        "autotune": {"ran": False, "lossBefore": None, "lossAfter": None, "evals": 0, "elapsedMs": 0},
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Analyze a UI component video or GIF for unmake-ui v2.0.")
    parser.add_argument("source", help="Path to video (.mp4/.mov/.webm) or animated .gif")
    parser.add_argument("--out", default=".uui/video", help="Output directory (default: .uui/video)")
    parser.add_argument("--ir", help="Optional output path for component.ir.json (default: <out>/../component.ir.json)")
    parser.add_argument("--samples", type=int, default=16, help="Key frames to extract (default: 16)")
    parser.add_argument("--roi", help="Optional crop x,y,w,h in native display pixels")
    parser.add_argument("--color", help="Optional target RGB triplet r,g,b for color-mask tracking")
    parser.add_argument("--tolerance", type=float, default=35.0, help="RGB Euclidean tolerance for --color")
    parser.add_argument("--warp-frames", help="Explicit source,target frame indices for lens warp (e.g. 0,10)")
    args = parser.parse_args()

    source = Path(args.source).resolve(strict=True)
    out_dir = Path(args.out)
    ir_path = Path(args.ir) if args.ir else (out_dir.parent / "component.ir.json")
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

    if args.roi:
        rx, ry, rw, rh = [int(v.strip()) for v in args.roi.split(",")]
    else:
        rx, ry, rw, rh = 0, 0, w, h
    crops = [f[ry : ry + rh, rx : rx + rw] for f in raw_frames]
    grays = [np.asarray(Image.fromarray(c).convert("L"), dtype=float) for c in crops]

    # 4-Layer Decomposition: clean temporal median background + variance map.
    sample_idx = sample_frame_ids(n, min(24, n))
    median_rgb = np.median(np.stack([crops[i] for i in sample_idx], axis=0), axis=0)
    Image.fromarray(np.clip(median_rgb, 0, 255).astype(np.uint8)).save(diag_dir / "clean_bg.png")
    var_map = np.std(np.stack([crops[i].astype(float) for i in sample_idx], axis=0), axis=0).mean(axis=2)
    save_heatmap(var_map, diag_dir / "variance.png")

    color_target = np.array([float(v.strip()) for v in args.color.split(",")]) if args.color else None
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
    multi_objects_peak: List[Dict[str, Any]] = []
    best_mask_for_contour = None
    best_mask_area = 0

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
            if len(xx) > best_mask_area:
                best_mask_area = len(xx)
                best_mask_for_contour = mask.copy()
                # Connected-component multi-object count on peak mask.
                lbl, num_comp = ndimage.label(mask)
                objs = []
                for cid in range(1, min(num_comp + 1, 16)):
                    oy, ox = np.where(lbl == cid)
                    if len(ox) >= 16:
                        objs.append({
                            "id": len(objs) + 1,
                            "cx": _round(rx + float(ox.mean()), 1),
                            "cy": _round(ry + float(oy.mean()), 1),
                            "w": int(np.ptp(ox)) + 1,
                            "h": int(np.ptp(oy)) + 1,
                            "area": int(len(ox)),
                        })
                objs.sort(key=lambda o: -o["area"])
                multi_objects_peak = objs[:6]
        tracks.append(row)
        prev_gray = gray

    Image.fromarray(np.clip(np.asarray(xt_rows), 0, 255).astype(np.uint8)).save(diag_dir / "xt.png")

    phase_fit = None
    if carrier is not None and n >= 5:
        phases_arr = np.unwrap([r["phase"] for r in tracks])
        amps = np.array([r["amplitude"] for r in tracks])
        times_arr = np.array([r["t"] for r in tracks])
        if float(amps.min()) > 1.5 and float(times_arr[-1] - times_arr[0]) > 0:
            slope, offset = np.polyfit(times_arr, phases_arr, 1, w=amps)
            err = phases_arr - (slope * times_arr + offset)
            phase_fit = {
                "hz": _round(float(-slope / (2.0 * math.pi)), 4),
                "cos_phase_rad": _round(float(offset), 4),
                "rms_rad": _round(float(np.sqrt(np.mean(err**2))), 4),
            }

    motion_phases = segment_motion_phases([r["t"] for r in scene["frames"]], [r["mean_diff"] for r in scene["frames"]])

    # Dense Pyramid Lucas-Kanade Optical Flow on peak active transition pair.
    flow_report = None
    if n >= 2:
        peak_step = int(np.argmax(mean_vals[1:])) + 1 if n > 2 else 1
        flow_report = pyramid_lucas_kanade(grays[max(0, peak_step - 1)], grays[peak_step])

    # Squircle / Rounded-Box SDF contour fit on foreground silhouette (or high-contrast object mask).
    squircle_fit = None
    if best_mask_for_contour is not None:
        squircle_fit = fit_squircle_contour(best_mask_for_contour)

    # Crisp overlay edge density (detects sharp text/icons inside component).
    opt_idx = int(np.argmax([float(np.abs(g - grays[0]).mean()) for g in grays])) if n > 1 else 0
    if opt_idx == 0 and n > 1:
        opt_idx = mid_idx
    g_opt = grays[opt_idx]
    sharp_edges = np.hypot(ndimage.sobel(g_opt, axis=1), ndimage.sobel(g_opt, axis=0))
    overlay_edge_frac = float(np.mean(sharp_edges > 90.0))

    layers_report = {
        "clean_bg_file": "diagnostics/clean_bg.png",
        "squircle_fit": squircle_fit,
        "objects": multi_objects_peak,
        "overlay_edge_fraction": _round(overlay_edge_frac, 4),
        "optical_flow": flow_report,
    }
    save_json(out_dir / "layers.json", layers_report)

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
        "phases": motion_phases,
        "objects": multi_objects_peak,
        "optical_flow": flow_report,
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
    curves_report = {"fits": fits, "best_overall": best_overall}
    save_json(out_dir / "curves.json", curves_report)

    # Background refraction / lens warp analysis.
    warp_report: Optional[Dict[str, Any]] = None
    if n >= 2:
        if args.warp_frames:
            sf, tf = [int(v.strip()) for v in args.warp_frames.split(",")]
        else:
            sf = 0
            diffs_from_0 = [float(np.abs(g - grays[0]).mean()) for g in grays]
            tf = int(np.argmax(diffs_from_0))
        if 0 <= sf < n and 0 <= tf < n and sf != tf:
            warp_report = measure_lens_warp(grays[sf], grays[tf], diag_dir)
            warp_report["source_frame"] = sf
            warp_report["target_frame"] = tf
            warp_report["roi"] = [rx, ry, rw, rh]
            save_json(out_dir / "warp.json", warp_report)

    material_report = analyze_optical_material(crops[opt_idx], fft_peaks, phase_fit, warp_report, flow_report)
    save_json(out_dir / "material.json", material_report)

    ir_doc = build_video_ir(source, rw, rh, material_report, curves_report, warp_report, layers_report, motion_phases)
    save_json(ir_path, ir_doc)

    print(f"Saved video/GIF artifacts to {out_dir}/ and IR to {ir_path}")
    print(f"- Clip: {w}x{h}, {n} frames, {scene['duration_s']}s | key events: {scene['events'][:6]} | phases: {len(motion_phases)}")
    print(f"- Material hint: {material_report['material_hint']} | Archetype: {ir_doc['archetype']} | Palette: {','.join(material_report['palette'])}")
    if squircle_fit:
        print(f"- Contour fit: {squircle_fit['width']}x{squircle_fit['height']} r={squircle_fit['radius']} squircleN={squircle_fit['squircle_n']} (rmse={squircle_fit['contour_rmse_px']}px)")
    if flow_report:
        print(f"- Optical flow: meanSpeed={flow_report['mean_speed_px']}px, curl={flow_report['curl_mean']}, tilt={flow_report['tilt_score']}")
    if best_overall:
        print(f"- Top motion curve: {best_overall['field']} -> {best_overall['model']} (RMSE={best_overall['rmse']})")
    if warp_report and warp_report.get("best"):
        print(f"- Lens warp: matches={warp_report['matches']}, radial={warp_report['best']['params'].get('radial', 0)}, bevelExp={warp_report.get('bevel_exponent')}, MAE {warp_report.get('before_mae')} -> {warp_report.get('after_mae')}")
    print("Next: node autotune.mjs && node inspect.mjs ir | motion | curves | material | warp")
    return 0


if __name__ == "__main__":
    sys.exit(main())
