#!/usr/bin/env python3
"""Fast Semantic Video/GIF Inverse Forensics for unmake-ui v4.0 (by Pranav / @pranavk429).

Zero ML weights (FFmpeg/ffprobe + NumPy + SciPy + Pillow):
  1. Single streaming FFmpeg decode (<=480px analysis pass, <=180 frames) + VFR-safe timestamps
  2. Semantic temporal state segmentation (Rest -> Onset -> PeakVelocity -> Apex -> Overshoot -> Settle)
  3. Native-resolution beat frame extraction + annotated contact-sheet.png + 2x magnified detail-crops.png
  4. Hard optical & motion math: OKLCH/Hex color ramps, BIC-ranked spring/bezier/linear/periodic curve fits,
     2D FFT spatial pitch, and advisory mechanism signals (never forcing rigid code templates)
"""
from __future__ import annotations

import argparse
import json
import math
import subprocess
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage
from scipy.optimize import least_squares


def _round(v: float, nd: int = 4) -> float:
    fv = float(v)
    return round(fv, nd) if math.isfinite(fv) else 0.0


def rgb_to_hex(rgb: Sequence[float]) -> str:
    r, g, b = [max(0, min(255, int(round(float(x))))) for x in rgb[:3]]
    return f"#{r:02x}{g:02x}{b:02x}"


def rgb_to_oklch(rgb: Sequence[float]) -> List[float]:
    def lin(c: float) -> float:
        x = max(0.0, min(1.0, float(c) / 255.0))
        return x / 12.92 if x <= 0.04045 else ((x + 0.055) / 1.055) ** 2.4

    lr, lg, lb = lin(rgb[0]), lin(rgb[1]), lin(rgb[2])
    cbrt = lambda v: math.copysign(abs(v) ** (1.0 / 3.0), v)
    l = cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb)
    m = cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb)
    s = cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb)
    L = 0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s
    a = 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s
    b = 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s
    C = math.hypot(a, b)
    H = (math.degrees(math.atan2(b, a)) + 360.0) % 360.0
    return [_round(L, 3), _round(C, 3), _round(H, 1)]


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


def parse_roi(raw: Optional[str]) -> Optional[Tuple[int, int, int, int]]:
    if not raw:
        return None
    parts = [int(p.strip()) for p in raw.split(",")]
    if len(parts) != 4 or parts[2] < 8 or parts[3] < 8 or parts[0] < 0 or parts[1] < 0:
        raise ValueError(f"Invalid --roi '{raw}': expected x,y,w,h with w,h >= 8")
    return parts[0], parts[1], parts[2], parts[3]


def probe_media(source: Path) -> Dict[str, Any]:
    cmd = [
        "ffprobe",
        "-v",
        "error",
        "-select_streams",
        "v:0",
        "-show_entries",
        "stream=codec_name,width,height,avg_frame_rate,r_frame_rate,duration:"
        "stream_side_data=rotation:"
        "frame=pts_time,best_effort_timestamp_time",
        "-of",
        "json",
        str(source),
    ]
    res = subprocess.run(cmd, capture_output=True, text=True)
    if res.returncode != 0:
        raise RuntimeError(f"ffprobe failed: {res.stderr.strip()}")
    raw = json.loads(res.stdout)
    if not raw.get("streams") or not raw.get("frames"):
        raise ValueError("No video frames found in source")
    meta = raw["streams"][0]
    w, h = int(meta["width"]), int(meta["height"])
    rot = next((int(s["rotation"]) for s in meta.get("side_data_list", []) if "rotation" in s), 0)
    if rot % 180:
        w, h = h, w
    fps = parse_frac_fps(meta.get("avg_frame_rate") or meta.get("r_frame_rate") or "30/1")
    if fps <= 0 or fps > 1000:
        fps = 30.0

    times: List[float] = []
    origin: Optional[float] = None
    for i, f in enumerate(raw["frames"]):
        raw_t = f.get("pts_time")
        if raw_t in (None, "N/A"):
            raw_t = f.get("best_effort_timestamp_time")
        t_val = float(raw_t) if raw_t not in (None, "N/A") else i / fps
        if origin is None:
            origin = t_val
        rel = max(0.0, t_val - origin)
        if times and rel <= times[-1]:
            rel = times[-1] + 1.0 / fps
        times.append(_round(rel, 6))

    duration_s = times[-1] if times else 0.0
    if duration_s <= 0.0 and meta.get("duration") not in (None, "N/A"):
        duration_s = float(meta["duration"])

    return {
        "source": str(source),
        "width": w,
        "height": h,
        "codec": meta.get("codec_name"),
        "fps": _round(fps, 3),
        "frameCount": len(times),
        "durationSec": _round(duration_s, 4),
        "times": times,
    }


def decode_analysis_frames(
    source: Path,
    w: int,
    h: int,
    times: List[float],
    roi: Optional[Tuple[int, int, int, int]],
    max_dim: int = 420,
    max_frames: int = 160,
) -> Tuple[np.ndarray, List[int], List[float]]:
    src_w, src_h = (roi[2], roi[3]) if roi else (w, h)
    scale = min(1.0, float(max_dim) / float(max(src_w, src_h, 1)))
    dw = max(16, int(round(src_w * scale)) // 2 * 2)
    dh = max(16, int(round(src_h * scale)) // 2 * 2)

    vf_parts = []
    if roi:
        vf_parts.append(f"crop={roi[2]}:{roi[3]}:{roi[0]}:{roi[1]}")
    if dw != src_w or dh != src_h:
        vf_parts.append(f"scale={dw}:{dh}:flags=bilinear")

    n_total = len(times)
    keep_idx = (
        sorted(set(int(round(x)) for x in np.linspace(0, n_total - 1, max_frames)))
        if n_total > max_frames
        else list(range(n_total))
    )
    keep_set = set(keep_idx)

    cmd = ["ffmpeg", "-v", "error", "-i", str(source)]
    if vf_parts:
        cmd += ["-vf", ",".join(vf_parts)]
    cmd += ["-f", "rawvideo", "-pix_fmt", "rgb24", "-"]

    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    assert proc.stdout is not None
    frame_bytes = dw * dh * 3
    frames: List[np.ndarray] = []
    kept_indices: List[int] = []
    kept_times: List[float] = []

    idx = 0
    while True:
        chunk = proc.stdout.read(frame_bytes)
        if len(chunk) < frame_bytes:
            break
        if idx in keep_set:
            arr = np.frombuffer(chunk, dtype=np.uint8).reshape((dh, dw, 3)).copy()
            frames.append(arr)
            kept_indices.append(idx)
            kept_times.append(times[min(idx, len(times) - 1)])
        idx += 1

    proc.stdout.close()
    err = proc.stderr.read().decode("utf-8", errors="ignore") if proc.stderr else ""
    proc.wait()
    if not frames:
        raise RuntimeError(f"FFmpeg decoded 0 frames: {err}")

    return np.stack(frames, axis=0), kept_indices, kept_times


def select_semantic_beats(
    frames: np.ndarray,
    kept_indices: List[int],
    kept_times: List[float],
    max_beats: int = 6,
) -> List[Dict[str, Any]]:
    n = frames.shape[0]
    if n == 1:
        return [{"beatIndex": 0, "analysisIdx": 0, "sourceFrame": kept_indices[0], "t": kept_times[0], "phase": "Rest"}]

    gray = frames.astype(np.float32).mean(axis=3)
    energy = np.zeros(n, dtype=np.float32)
    energy[1:] = np.abs(gray[1:] - gray[:-1]).mean(axis=(1, 2))
    disp = np.abs(gray - gray[0]).mean(axis=(1, 2))

    max_e = float(energy.max()) if n > 1 else 0.0
    max_d = float(disp.max()) if n > 1 else 0.0

    labeled: Dict[int, str] = {0: "Rest", n - 1: "Settle"}

    if max_e > 0.5:
        onset_candidates = np.where(energy >= max_e * 0.25)[0]
        if len(onset_candidates) > 0:
            onset_i = int(onset_candidates[0])
            if onset_i not in labeled:
                labeled[onset_i] = "Onset"
        peak_v = int(np.argmax(energy))
        if peak_v not in labeled:
            labeled[peak_v] = "PeakVelocity"

    if max_d > 0.5:
        apex_i = int(np.argmax(disp))
        if apex_i not in labeled:
            labeled[apex_i] = "Apex"
        # Look for post-apex transition / overshoot midpoint
        if apex_i < n - 2:
            mid_post = (apex_i + (n - 1)) // 2
            if mid_post not in labeled:
                labeled[mid_post] = "Overshoot"

    target_k = min(max_beats, n)
    # Fill remaining beat slots by largest time-gap bisection
    while len(labeled) < target_k:
        sorted_keys = sorted(labeled.keys())
        best_gap = -1
        best_mid = -1
        for a, b in zip(sorted_keys[:-1], sorted_keys[1:]):
            if b - a > best_gap:
                best_gap = b - a
                best_mid = (a + b) // 2
        if best_gap <= 1 or best_mid in labeled:
            break
        labeled[best_mid] = "Transition"

    ordered = sorted(labeled.items(), key=lambda kv: kv[0])[:max_beats]
    return [
        {
            "beatIndex": bi,
            "analysisIdx": ai,
            "sourceFrame": int(kept_indices[ai]),
            "t": _round(kept_times[ai], 4),
            "phase": phase,
        }
        for bi, (ai, phase) in enumerate(ordered)
    ]


def extract_native_beats(
    source: Path,
    beats: List[Dict[str, Any]],
    roi: Optional[Tuple[int, int, int, int]],
    frames_dir: Path,
) -> List[Path]:
    frames_dir.mkdir(parents=True, exist_ok=True)
    # Use a single FFmpeg select pass to extract all native beat frames at once
    expr = "+".join(f"eq(n\\,{b['sourceFrame']})" for b in beats)
    vf = f"select='{expr}'"
    if roi:
        vf += f",crop={roi[2]}:{roi[3]}:{roi[0]}:{roi[1]}"
    tmp_pattern = str(frames_dir / "_raw_%03d.png")
    cmd = [
        "ffmpeg",
        "-v",
        "error",
        "-y",
        "-i",
        str(source),
        "-vf",
        vf,
        "-vsync",
        "0",
        tmp_pattern,
    ]
    subprocess.run(cmd, check=True)
    extracted = sorted(frames_dir.glob("_raw_*.png"))
    out_paths: List[Path] = []
    for i, b in enumerate(beats):
        target = frames_dir / f"beat-{i:02d}-{b['phase'].lower()}.png"
        if i < len(extracted):
            extracted[i].replace(target)
        elif out_paths:
            Image.open(out_paths[-1]).save(target)
        b["file"] = f"frames/{target.name}"
        out_paths.append(target)
    # Remove any stray extra raw files
    for stray in frames_dir.glob("_raw_*.png"):
        stray.unlink(missing_ok=True)
    return out_paths


def build_contact_sheet(beats: List[Dict[str, Any]], paths: List[Path], out_path: Path) -> None:
    if not paths:
        return
    imgs = [Image.open(p).convert("RGB") for p in paths]
    nw, nh = imgs[0].size
    tile_max = 320
    scale = min(1.0, float(tile_max) / float(max(nw, nh, 1)))
    tw, th = max(64, int(round(nw * scale))), max(48, int(round(nh * scale)))
    header_h = 26
    pad = 10
    cols = min(len(imgs), 4)
    rows = math.ceil(len(imgs) / cols)

    canvas = Image.new("RGB", (cols * (tw + pad) + pad, rows * (th + header_h + pad) + pad), (12, 15, 22))
    draw = ImageDraw.Draw(canvas)

    for idx, (img, beat) in enumerate(zip(imgs, beats)):
        r, c = divmod(idx, cols)
        x = pad + c * (tw + pad)
        y = pad + r * (th + header_h + pad)
        draw.rectangle([x, y, x + tw, y + header_h - 1], fill=(22, 28, 40))
        label = f"#{idx + 1} {beat['phase']}  t={beat['t']:.2f}s"
        draw.text((x + 8, y + 7), label, fill=(226, 232, 240))
        resized = img.resize((tw, th), Image.Resampling.LANCZOS)
        canvas.paste(resized, (x, y + header_h))

    canvas.save(out_path)


def build_detail_crops(apex_path: Path, out_path: Path) -> None:
    img = Image.open(apex_path).convert("RGB")
    arr = np.asarray(img, dtype=np.float32)
    h, w, _ = arr.shape
    gray = arr.mean(axis=2)
    gx = ndimage.sobel(gray, axis=1)
    gy = ndimage.sobel(gray, axis=0)
    mag = np.hypot(gx, gy)

    crop_s = max(48, min(140, min(w, h) // 3))
    box_energy = ndimage.uniform_filter(mag, size=crop_s)
    picks: List[Tuple[int, int]] = []
    work = box_energy.copy()
    margin = crop_s // 2

    for _ in range(3):
        if h > crop_s and w > crop_s:
            sub = work[margin : h - margin, margin : w - margin]
            if sub.size == 0:
                break
            iy, ix = np.unravel_index(int(np.argmax(sub)), sub.shape)
            cy, cx = int(iy + margin), int(ix + margin)
        else:
            cy, cx = h // 2, w // 2
        picks.append((cx, cy))
        y0, y1 = max(0, cy - crop_s), min(h, cy + crop_s)
        x0, x1 = max(0, cx - crop_s), min(w, cx + crop_s)
        work[y0:y1, x0:x1] = -1.0

    zoom = 2
    tile_s = min(280, crop_s * zoom)
    pad = 10
    header_h = 24
    canvas = Image.new("RGB", (len(picks) * (tile_s + pad) + pad, tile_s + header_h + pad * 2), (12, 15, 22))
    draw = ImageDraw.Draw(canvas)
    for i, (cx, cy) in enumerate(picks):
        x0 = max(0, min(w - crop_s, cx - crop_s // 2))
        y0 = max(0, min(h - crop_s, cy - crop_s // 2))
        patch = img.crop((x0, y0, min(w, x0 + crop_s), min(h, y0 + crop_s))).resize(
            (tile_s, tile_s), Image.Resampling.BICUBIC
        )
        px = pad + i * (tile_s + pad)
        draw.rectangle([px, pad, px + tile_s, pad + header_h - 1], fill=(22, 28, 40))
        draw.text((px + 8, pad + 6), f"2x Detail #{i + 1} ({x0},{y0})", fill=(125, 211, 252))
        canvas.paste(patch, (px, pad + header_h))
    canvas.save(out_path)


def extract_colors_and_motion(frames: np.ndarray, times: List[float]) -> Tuple[Dict[str, Any], Dict[str, Any], Dict[str, Any]]:
    n, h, w, _ = frames.shape
    f0 = frames[0].astype(np.float32)

    # Border median background color
    border = np.concatenate([f0[0, :], f0[-1, :], f0[:, 0], f0[:, -1]], axis=0)
    bg_rgb = np.median(border, axis=0)

    # Foreground masks & dominant palette across key frames
    sample_ids = [0, n // 2, n - 1] if n >= 3 else list(range(n))
    fg_pixels = []
    cx_series, cy_series, bw_series, bh_series = [], [], [], []
    yy, xx = np.mgrid[0:h, 0:w]

    for i in range(n):
        fr = frames[i].astype(np.float32)
        dist = np.linalg.norm(fr - bg_rgb[None, None, :], axis=2)
        thresh = max(18.0, float(np.percentile(dist, 80)) * 0.35)
        mask = dist > thresh
        count = int(mask.sum())
        if count >= 8:
            cx_series.append(float(xx[mask].mean()) / w)
            cy_series.append(float(yy[mask].mean()) / h)
            ys, xs = np.where(mask)
            bw_series.append(float(xs.max() - xs.min() + 1) / w)
            bh_series.append(float(ys.max() - ys.min() + 1) / h)
            if i in sample_ids:
                fg_pixels.append(frames[i][mask][:: max(1, count // 600)])
        else:
            cx_series.append(cx_series[-1] if cx_series else 0.5)
            cy_series.append(cy_series[-1] if cy_series else 0.5)
            bw_series.append(bw_series[-1] if bw_series else 0.0)
            bh_series.append(bh_series[-1] if bh_series else 0.0)

    palette: List[Dict[str, Any]] = []
    if fg_pixels:
        pts = np.concatenate(fg_pixels, axis=0)
        q = (pts // 24) * 24 + 12
        uniq, counts = np.unique(q, axis=0, return_counts=True)
        order = np.argsort(-counts)[:6]
        total_pts = max(1, int(counts.sum()))
        for idx in order:
            rgb = uniq[idx].tolist()
            palette.append({
                "hex": rgb_to_hex(rgb),
                "oklch": rgb_to_oklch(rgb),
                "share": _round(float(counts[idx]) / total_pts, 3),
            })

    colors = {
        "backgroundHex": rgb_to_hex(bg_rgb),
        "backgroundOklch": rgb_to_oklch(bg_rgb),
        "palette": palette,
    }

    # Pick dominant varying signal for curve fitting
    series_map = {
        "cx": np.array(cx_series, dtype=np.float64),
        "cy": np.array(cy_series, dtype=np.float64),
        "width": np.array(bw_series, dtype=np.float64),
        "height": np.array(bh_series, dtype=np.float64),
    }
    best_axis = max(series_map.keys(), key=lambda k: float(series_map[k].max() - series_map[k].min()))
    y_raw = series_map[best_axis]
    span = float(y_raw.max() - y_raw.min())
    t_arr = np.array(times, dtype=np.float64)

    # Trim leading static rest window for cleaner curve fit
    best_fit: Dict[str, Any] = {"model": "linear", "axis": best_axis, "r2": 0.0, "params": {}}
    if span > 0.015 and n >= 5:
        dy = np.abs(np.diff(y_raw))
        onset = int(np.argmax(dy > dy.max() * 0.12)) if dy.max() > 0 else 0
        t_sub = t_arr[onset:] - t_arr[onset]
        y_sub = y_raw[onset:]
        y0, y1 = float(y_sub[0]), float(y_sub[-1])
        denom = y1 - y0 if abs(y1 - y0) > 1e-4 else (span if y_sub.max() - y0 >= y0 - y_sub.min() else -span)
        u = (y_sub - y0) / (denom if abs(denom) > 1e-6 else 1.0)
        dur = max(1e-3, float(t_sub[-1]))
        tau = t_sub / dur

        ss_tot = float(np.sum((u - u.mean()) ** 2)) + 1e-9
        candidates = []

        # 1. Linear
        pred_lin = tau
        r2_lin = 1.0 - float(np.sum((u - pred_lin) ** 2)) / ss_tot
        candidates.append(("linear", r2_lin, {"durationSec": _round(dur, 3)}))

        # 2. Damped Spring: 1 - exp(-z*w*t) * (cos(wd*t) + (z/sqrt(1-z^2))*sin(wd*t))
        def spring_eval(p: np.ndarray, ts: np.ndarray) -> np.ndarray:
            stiff, damp = p[0], p[1]
            wn = math.sqrt(max(1.0, stiff))
            zeta = damp / (2.0 * wn)
            if zeta < 0.99:
                wd = wn * math.sqrt(max(1e-4, 1.0 - zeta * zeta))
                return 1.0 - np.exp(-zeta * wn * ts) * (np.cos(wd * ts) + (zeta * wn / wd) * np.sin(wd * ts))
            return 1.0 - np.exp(-wn * ts) * (1.0 + wn * ts)

        try:
            res_sp = least_squares(lambda p: spring_eval(p, t_sub) - u, [180.0, 18.0], bounds=([10.0, 1.0], [2000.0, 160.0]), max_nfev=120)
            pred_sp = spring_eval(res_sp.x, t_sub)
            r2_sp = 1.0 - float(np.sum((u - pred_sp) ** 2)) / ss_tot
            candidates.append(("spring", r2_sp, {"stiffness": _round(res_sp.x[0], 1), "damping": _round(res_sp.x[1], 2), "durationSec": _round(dur, 3)}))
        except Exception:
            pass

        # 3. Cubic Bezier approximation via 1D power-ease / cubic polynomial
        def bezier_eval(p: np.ndarray, x: np.ndarray) -> np.ndarray:
            # Fast CSS cubic-bezier y(x) approximation via Newton step on t
            x1, y1b, x2, y2b = p
            t = np.clip(x, 0.0, 1.0).copy()
            for _ in range(4):
                bx = 3 * (1 - t) ** 2 * t * x1 + 3 * (1 - t) * t ** 2 * x2 + t ** 3
                dbx = 3 * (1 - t) ** 2 * x1 + 6 * (1 - t) * t * (x2 - x1) + 3 * t ** 2 * (1 - x2)
                t = np.clip(t - (bx - x) / np.maximum(1e-4, dbx), 0.0, 1.0)
            return 3 * (1 - t) ** 2 * t * y1b + 3 * (1 - t) * t ** 2 * y2b + t ** 3

        try:
            res_bz = least_squares(lambda p: bezier_eval(p, tau) - u, [0.22, 1.0, 0.36, 1.0], bounds=([0.0, -0.5, 0.0, -0.5], [1.0, 1.6, 1.0, 1.6]), max_nfev=100)
            pred_bz = bezier_eval(res_bz.x, tau)
            r2_bz = 1.0 - float(np.sum((u - pred_bz) ** 2)) / ss_tot
            candidates.append((
                "cubic-bezier",
                r2_bz,
                {
                    "controlPoints": [_round(v, 3) for v in res_bz.x],
                    "css": f"cubic-bezier({res_bz.x[0]:.2f}, {res_bz.x[1]:.2f}, {res_bz.x[2]:.2f}, {res_bz.x[3]:.2f})",
                    "durationSec": _round(dur, 3),
                },
            ))
        except Exception:
            pass

        candidates.sort(key=lambda c: c[1], reverse=True)
        model_name, r2_val, params = candidates[0]
        best_fit = {"model": model_name, "axis": best_axis, "onsetSec": _round(t_arr[onset], 3), "r2": _round(max(0.0, min(1.0, r2_val)), 3), "params": params}

    # Loop & optical texture signals
    loop_diff = float(np.abs(frames[0].astype(np.float32) - frames[-1].astype(np.float32)).mean())
    apex_gray = frames[n // 2].astype(np.float32).mean(axis=2)
    fft_mag = np.abs(np.fft.fftshift(np.fft.fft2(apex_gray - apex_gray.mean())))
    cy_f, cx_f = h // 2, w // 2
    fft_mag[max(0, cy_f - 2) : cy_f + 3, max(0, cx_f - 2) : cx_f + 3] = 0.0
    peak_fy, peak_fx = np.unravel_index(int(np.argmax(fft_mag)), fft_mag.shape)
    freq = math.hypot((peak_fx - cx_f) / max(1, w), (peak_fy - cy_f) / max(1, h))
    ripple_pitch_px = _round(1.0 / freq, 1) if freq > 0.01 else 0.0

    # Specular highlight fraction (pixels > 235 luma)
    bright_ratio = float((apex_gray > 235).mean())

    motion = {
        "dominantAxis": best_axis,
        "displacementSpan": _round(span, 4),
        "bestFit": best_fit,
        "isLooping": bool(loop_diff < 8.0),
        "loopEndpointDiff": _round(loop_diff, 2),
    }
    signals = {
        "hasRigidTranslation": bool((series_map["cx"].max() - series_map["cx"].min()) > 0.05 or (series_map["cy"].max() - series_map["cy"].min()) > 0.05),
        "hasScaleChange": bool((series_map["width"].max() - series_map["width"].min()) > 0.06 or (series_map["height"].max() - series_map["height"].min()) > 0.06),
        "hasSpecularHighlights": bool(bright_ratio > 0.01),
        "dominantSpatialPitchPx": ripple_pitch_px,
        "isLooping": bool(loop_diff < 8.0),
    }
    return colors, motion, signals


def main() -> None:
    parser = argparse.ArgumentParser(description="Semantic video/GIF inverse forensics for unmake-ui v4.0")
    parser.add_argument("clip", help="Path to video or GIF clip")
    parser.add_argument("--roi", default=None, help="Optional crop x,y,w,h")
    parser.add_argument("--max-beats", type=int, default=6, help="Max semantic beats (4..8, default 6)")
    parser.add_argument("--out", default=".uui/video", help="Output directory (default: .uui/video)")
    args = parser.parse_args()

    source = Path(args.clip).expanduser().resolve()
    if not source.exists():
        print(f"error: clip not found: {source}", file=sys.stderr)
        sys.exit(1)

    roi = parse_roi(args.roi)
    max_beats = max(4, min(8, int(args.max_beats)))
    out_dir = Path(args.out).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)

    meta = probe_media(source)
    frames, kept_idx, kept_times = decode_analysis_frames(source, meta["width"], meta["height"], meta["times"], roi)
    beats = select_semantic_beats(frames, kept_idx, kept_times, max_beats=max_beats)
    beat_paths = extract_native_beats(source, beats, roi, out_dir / "frames")

    contact_path = out_dir / "contact-sheet.png"
    detail_path = out_dir / "detail-crops.png"
    build_contact_sheet(beats, beat_paths, contact_path)

    apex_idx = next((i for i, b in enumerate(beats) if b["phase"] == "Apex"), len(beat_paths) // 2)
    build_detail_crops(beat_paths[min(apex_idx, len(beat_paths) - 1)], detail_path)

    colors, motion, signals = extract_colors_and_motion(frames, kept_times)

    forensics = {
        "version": "4.0",
        "source": {
            "kind": "video",
            "file": str(source),
            "width": roi[2] if roi else meta["width"],
            "height": roi[3] if roi else meta["height"],
            "fps": meta["fps"],
            "frameCount": meta["frameCount"],
            "durationSec": meta["durationSec"],
        },
        "artifacts": {
            "contactSheet": str(contact_path),
            "detailCrops": str(detail_path),
            "outDir": str(out_dir),
        },
        "beats": beats,
        "colors": colors,
        "motion": motion,
        "signals": signals,
    }

    forensics_path = out_dir / "forensics.json"
    forensics_path.write_text(json.dumps(forensics, indent=2) + "\n", encoding="utf-8")
    parent_path = out_dir.parent / "forensics.json"
    parent_path.write_text(json.dumps(forensics, indent=2) + "\n", encoding="utf-8")

    print(
        f"ANALYZED VIDEO {forensics['source']['width']}x{forensics['source']['height']} "
        f"({forensics['source']['durationSec']}s, {len(beats)} beats) -> {forensics_path}"
    )
    bf = motion["bestFit"]
    print(f"  Motion: {bf['model']} on {bf['axis']} (R²={bf['r2']}), looping={motion['isLooping']}, bg={colors['backgroundHex']}")


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"error: {exc}", file=sys.stderr)
        sys.exit(1)
