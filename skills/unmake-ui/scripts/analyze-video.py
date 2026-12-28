#!/usr/bin/env python3
"""Local Video/GIF Component Forensics & 4-Layer Optical Inversion for unmake-ui v3.0.

Zero ML weights & zero extra packages (strictly FFmpeg/ffprobe + NumPy + SciPy + Pillow):
  1. Memory-safe streaming FFmpeg decode with frame/resolution budgets (--max-analysis-frames,
     --analysis-max-dim), float32 buffers, safe stderr draining, and guaranteed first/last frames
  2. Ghost-resistant Clean Background & Adaptive Otsu/MAD Foreground Segmentation (no 12% cap)
  3. Multi-Object Connected-Component Detection (area-sorted) & Hungarian (linear_sum_assignment)
     Cross-Frame Tracking with per-object keyframes, colors, shapes, and dimensions
  4. Motion Phase Segmentation (idle/active/settling), Loop Detection, & Amplitude-Weighted
     BIC-Ranked Motion Curve Fitting across cx, cy, bbox_w, bbox_h, and luma
  5. Foreground-Masked Optical & Material Inversion (lens warp, bevel dome, RGB chromatic
     dispersion, 2D FFT ripple pitch/speed, measured-only palette, reflection bands)
  6. Canonical Universal Component IR v3.0 (.uui/component.ir.json) with strategy, provenance,
     trajectories, structure, and archetype-appropriate props
"""
from __future__ import annotations

import argparse
import json
import math
import subprocess
import sys
import threading
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage, signal
from scipy.optimize import least_squares, linear_sum_assignment
from scipy.signal import lombscargle


class ValidationError(ValueError):
    """Raised when CLI inputs fail validation."""


def save_json(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, indent=2, allow_nan=False) + "\n", encoding="utf-8")


def _round(v: float, ndigits: int = 4) -> float:
    fv = float(v)
    if not math.isfinite(fv):
        return 0.0
    return round(fv, ndigits)


def rgb_to_hex(rgb: Sequence[float]) -> str:
    r, g, b = [max(0, min(255, int(round(float(v))))) for v in rgb[:3]]
    return f"#{r:02x}{g:02x}{b:02x}"


def hex_luma(hex_color: str) -> float:
    h = hex_color.lstrip("#")
    if len(h) != 6:
        return 0.0
    r, g, b = int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16)
    return 0.2126 * r + 0.7152 * g + 0.0722 * b


def hex_to_rgb(hex_color: str) -> Optional[np.ndarray]:
    h = str(hex_color or "").lstrip("#")
    if len(h) != 6:
        return None
    try:
        return np.array([int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16)], dtype=np.float32)
    except ValueError:
        return None


def rgb_to_gray_f32(rgb: np.ndarray) -> np.ndarray:
    """Vectorized Pillow-compatible Rec.601 luma in float32."""
    return (
        rgb[..., 0].astype(np.float32) * np.float32(0.299)
        + rgb[..., 1].astype(np.float32) * np.float32(0.587)
        + rgb[..., 2].astype(np.float32) * np.float32(0.114)
    )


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


def parse_roi_arg(raw: str) -> Tuple[int, int, int, int]:
    parts = [p.strip() for p in raw.split(",")]
    if len(parts) != 4:
        raise ValidationError(f"Invalid --roi '{raw}': expected 4 comma-separated integers 'x,y,w,h'.")
    try:
        rx, ry, rw, rh = [int(p) for p in parts]
    except ValueError as exc:
        raise ValidationError(f"Invalid --roi '{raw}': all values must be integers.") from exc
    if rx < 0 or ry < 0 or rw <= 0 or rh <= 0:
        raise ValidationError(
            f"Invalid --roi '{raw}': require x >= 0, y >= 0, w > 0, h > 0."
        )
    if rw < 8 or rh < 8:
        raise ValidationError(f"Invalid --roi '{raw}': width and height must be at least 8px.")
    return rx, ry, rw, rh


def parse_color_arg(raw: str) -> np.ndarray:
    parts = [p.strip() for p in raw.split(",")]
    if len(parts) != 3:
        raise ValidationError(f"Invalid --color '{raw}': expected 3 comma-separated values 'r,g,b'.")
    try:
        vals = [float(p) for p in parts]
    except ValueError as exc:
        raise ValidationError(f"Invalid --color '{raw}': channels must be numeric.") from exc
    if any(not math.isfinite(v) or v < 0.0 or v > 255.0 for v in vals):
        raise ValidationError(f"Invalid --color '{raw}': channels must be in [0, 255].")
    return np.array(vals, dtype=np.float32)


def parse_warp_frames_arg(raw: str) -> Tuple[int, int]:
    parts = [p.strip() for p in raw.split(",")]
    if len(parts) != 2:
        raise ValidationError(
            f"Invalid --warp-frames '{raw}': expected 2 comma-separated integers 'src,dst'."
        )
    try:
        sf, tf = int(parts[0]), int(parts[1])
    except ValueError as exc:
        raise ValidationError(f"Invalid --warp-frames '{raw}': frame indices must be integers.") from exc
    if sf < 0 or tf < 0:
        raise ValidationError(f"Invalid --warp-frames '{raw}': frame indices must be >= 0.")
    if sf == tf:
        raise ValidationError(f"Invalid --warp-frames '{raw}': source and target frames must differ.")
    return sf, tf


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
        "frame=pts_time,best_effort_timestamp_time,pkt_duration_time,duration_time,width,height",
        "-of",
        "json",
        str(source),
    ]
    res = subprocess.run(cmd, capture_output=True, text=True)
    if res.returncode != 0:
        err = res.stderr.strip() or f"ffprobe exited {res.returncode}"
        raise RuntimeError(f"Failed to probe media '{source}': {err}")
    raw = json.loads(res.stdout)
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
        raw_dur = None
        for dur_key in ("duration_time", "pkt_duration_time"):
            raw_dur = f.get(dur_key)
            if raw_dur not in (None, "N/A"):
                try:
                    dv = float(raw_dur)
                    if math.isfinite(dv) and dv > 0:
                        raw_dur = dv
                        break
                except (TypeError, ValueError):
                    pass
            raw_dur = None
        frames.append(
            {
                "id": i,
                "source_id": i,
                "pts": _round(t_val, 6),
                "t": _round(rel_t, 6),
                "clock": clock_key,
                "duration_ms": _round(raw_dur * 1000.0, 3) if raw_dur is not None else None,
                "file": None,
                "mean_diff": 0.0,
                "local_diff": 0.0,
            }
        )

    # Preserve frame delays: prefer measured pts deltas between frames, falling back to
    # container frame duration (critical for the final GIF frame delay) or fps.
    for i, fr in enumerate(frames):
        next_delta = 0.0
        if i + 1 < len(frames):
            next_delta = max(0.0, float(frames[i + 1]["pts"]) - float(fr["pts"]))
        if next_delta > 0.0:
            fr["duration_ms"] = _round(next_delta * 1000.0, 3)
            continue
        existing_ms = fr.get("duration_ms")
        if existing_ms is not None and float(existing_ms) > 0.0:
            continue
        if i > 0:
            dur = max(0.0, float(fr["pts"]) - float(frames[i - 1]["pts"]))
        elif frames and len(frames) > 1:
            dur = max(0.0, float(frames[1]["pts"]) - float(fr["pts"]))
        else:
            dur = 0.0
        if dur <= 0.0:
            dur = 1.0 / fps_fallback
        fr["duration_ms"] = _round(dur * 1000.0, 3)

    duration_s = _round(frames[-1]["t"], 4) if frames else 0.0
    if duration_s <= 0.0 and meta.get("duration") not in (None, "N/A"):
        try:
            duration_s = _round(float(meta["duration"]), 4)
        except ValueError:
            pass

    return {
        "source": str(source),
        "width": w,
        "height": h,
        "codec": meta.get("codec_name"),
        "fps_est": _round(fps_fallback, 3),
        "duration_s": duration_s,
        "source_frame_count": len(frames),
        "frames": frames,
    }


def sample_frame_ids(n: int, k: int) -> List[int]:
    if n <= 0:
        return []
    if n <= k or k <= 0:
        return list(range(n))
    if k == 1:
        return [0]
    ids = {int(round(i)) for i in np.linspace(0, n - 1, k)}
    ids.add(0)
    ids.add(n - 1)
    return sorted(ids)


def _read_exact(stream, nbytes: int) -> bytes:
    """Read exactly nbytes from a pipe unless EOF is reached."""
    chunks: List[bytes] = []
    remaining = nbytes
    while remaining > 0:
        chunk = stream.read(remaining)
        if not chunk:
            break
        chunks.append(chunk)
        remaining -= len(chunk)
    return b"".join(chunks)


def decode_frames_streaming(
    source: Path,
    native_w: int,
    native_h: int,
    probed_frames: List[Dict[str, Any]],
    duration_s: float,
    max_analysis_frames: int = 240,
    analysis_max_dim: int = 960,
    target_fps: Optional[float] = None,
) -> Tuple[List[np.ndarray], List[Dict[str, Any]], int, int]:
    """Memory-safe streaming decode with resolution budget, frame subsampling, and safe stderr drain."""
    orig_n = len(probed_frames)
    scale = min(1.0, float(analysis_max_dim) / float(max(native_w, native_h, 1))) if analysis_max_dim > 0 else 1.0
    if scale < 1.0:
        dec_w = max(16, int(round(native_w * scale)))
        dec_h = max(16, int(round(native_h * scale)))
    else:
        dec_w, dec_h = native_w, native_h

    vf_parts: List[str] = []
    use_ffmpeg_fps = False
    eff_fps: Optional[float] = None

    if target_fps is not None and target_fps > 0:
        use_ffmpeg_fps = True
        eff_fps = target_fps
        if duration_s > 0 and duration_s * eff_fps > max_analysis_frames:
            eff_fps = max(0.5, float(max_analysis_frames - 1) / max(duration_s, 0.1))
        vf_parts.append(f"fps={eff_fps:.6f}")
    elif orig_n > max_analysis_frames * 6 and duration_s > 0.5:
        use_ffmpeg_fps = True
        eff_fps = max(0.5, float(max_analysis_frames - 1) / max(duration_s, 0.1))
        vf_parts.append(f"fps={eff_fps:.6f}")

    if dec_w != native_w or dec_h != native_h:
        vf_parts.append(f"scale={dec_w}:{dec_h}:flags=area")

    cmd = [
        "ffmpeg",
        "-v",
        "error",
        "-nostdin",
        "-i",
        str(source),
        "-map",
        "0:v:0",
    ]
    if vf_parts:
        cmd.extend(["-vf", ",".join(vf_parts)])
    if not use_ffmpeg_fps:
        cmd.extend(["-fps_mode", "passthrough"])
    cmd.extend(["-pix_fmt", "rgb24", "-f", "rawvideo", "-"])

    keep_set: Optional[set] = None
    if not use_ffmpeg_fps and orig_n > max_analysis_frames:
        keep_set = set(sample_frame_ids(orig_n, max_analysis_frames))

    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    assert proc.stdout is not None
    assert proc.stderr is not None

    stderr_chunks: List[bytes] = []

    def _drain_stderr() -> None:
        assert proc.stderr is not None
        while True:
            data = proc.stderr.read(4096)
            if not data:
                break
            if sum(len(c) for c in stderr_chunks) < 65536:
                stderr_chunks.append(data)

    err_thread = threading.Thread(target=_drain_stderr, daemon=True)
    err_thread.start()

    frames: List[np.ndarray] = []
    kept_meta: List[Dict[str, Any]] = []
    frame_bytes = dec_w * dec_h * 3
    stream_idx = 0
    max_read = max_analysis_frames if use_ffmpeg_fps else orig_n

    try:
        while stream_idx < max_read:
            buf = _read_exact(proc.stdout, frame_bytes)
            if len(buf) < frame_bytes:
                break
            if use_ffmpeg_fps:
                arr = np.frombuffer(buf, dtype=np.uint8).reshape((dec_h, dec_w, 3)).copy()
                frames.append(arr)
                t_val = stream_idx / max(eff_fps or 30.0, 1e-3)
                kept_meta.append(
                    {
                        "id": len(frames) - 1,
                        "source_id": stream_idx,
                        "pts": _round(t_val, 6),
                        "t": _round(t_val, 6),
                        "clock": "ffmpeg_fps",
                        "file": None,
                        "mean_diff": 0.0,
                        "local_diff": 0.0,
                    }
                )
            else:
                if keep_set is None or stream_idx in keep_set:
                    arr = np.frombuffer(buf, dtype=np.uint8).reshape((dec_h, dec_w, 3)).copy()
                    frames.append(arr)
                    meta_copy = dict(probed_frames[stream_idx])
                    meta_copy["source_id"] = stream_idx
                    meta_copy["id"] = len(frames) - 1
                    kept_meta.append(meta_copy)
            stream_idx += 1
        proc.stdout.close()
        rc = proc.wait()
        err_thread.join(timeout=2.0)
        err_text = b"".join(stderr_chunks).decode("utf-8", errors="ignore").strip()
        if rc != 0 and not frames:
            raise RuntimeError(f"FFmpeg decode failed: {err_text or f'exit {rc}'}")
    finally:
        if proc.poll() is None:
            proc.kill()
            proc.wait()
        err_thread.join(timeout=1.0)

    if use_ffmpeg_fps and len(frames) >= 2 and duration_s > 0:
        # Align timestamps cleanly across [0, duration_s].
        if kept_meta[-1]["t"] > duration_s * 1.15 or kept_meta[-1]["t"] < duration_s * 0.85:
            ts = np.linspace(0.0, duration_s, len(frames))
            for idx, m in enumerate(kept_meta):
                m["t"] = _round(float(ts[idx]), 6)
                m["pts"] = m["t"]

    return frames, kept_meta, dec_w, dec_h, use_ffmpeg_fps, eff_fps


def _ffmpeg_native_crop_single(
    source: Path,
    rx: int,
    ry: int,
    rw: int,
    rh: int,
    t_sec: float,
) -> Optional[Image.Image]:
    """Fallback single-frame native crop extraction at a timestamp (small memory footprint)."""
    cmd = [
        "ffmpeg",
        "-v",
        "error",
        "-nostdin",
        "-ss",
        f"{max(0.0, float(t_sec)):.6f}",
        "-i",
        str(source),
        "-map",
        "0:v:0",
        "-frames:v",
        "1",
        "-vf",
        f"crop={rw}:{rh}:{rx}:{ry}",
        "-pix_fmt",
        "rgb24",
        "-f",
        "rawvideo",
        "-",
    ]
    res = subprocess.run(cmd, capture_output=True)
    frame_bytes = rw * rh * 3
    if res.returncode != 0 or len(res.stdout) < frame_bytes:
        return None
    arr = np.frombuffer(res.stdout[:frame_bytes], dtype=np.uint8).reshape((rh, rw, 3))
    return Image.fromarray(arr.copy())


def extract_native_reference_frames(
    source: Path,
    raw_frames: List[np.ndarray],
    scene_frames: List[Dict[str, Any]],
    picked_sorted: List[int],
    *,
    native_w: int,
    native_h: int,
    dec_w: int,
    dec_h: int,
    rx: int,
    ry: int,
    rw: int,
    rh: int,
    use_ffmpeg_fps: bool,
    eff_fps: Optional[float],
    out_dir: Path,
) -> Tuple[List[Image.Image], List[str]]:
    """Save native-resolution ROI-cropped reference keyframes as exact (rw, rh) PNGs.

    Case A (analysis frames are already native full frames, no FPS resample): slice directly.
    Case B (downscaled or FPS-resampled analysis): run one targeted streaming FFmpeg crop pass at
    native display resolution and retain ONLY the selected keyframes (saved to disk immediately),
    so peak RAM stays bounded even for 4K recordings.
    """
    frames_dir = out_dir / "frames"
    frames_dir.mkdir(parents=True, exist_ok=True)
    thumbs: Dict[int, Image.Image] = {}

    def _store(idx: int, im: Image.Image) -> None:
        rel = f"frames/{idx:06d}.png"
        im.save(out_dir / rel)
        scene_frames[idx]["file"] = rel
        th = im.copy()
        th.thumbnail((520, 520), Image.Resampling.LANCZOS)
        thumbs[idx] = th

    if (not use_ffmpeg_fps) and dec_w == native_w and dec_h == native_h:
        for idx in picked_sorted:
            arr = raw_frames[idx][ry : ry + rh, rx : rx + rw]
            if arr.shape[0] != rh or arr.shape[1] != rw:
                raise RuntimeError(
                    f"Native ROI slice {rx},{ry},{rw},{rh} produced {arr.shape[1]}x{arr.shape[0]} (expected {rw}x{rh})"
                )
            _store(idx, Image.fromarray(np.ascontiguousarray(arr)))
        labels = [f"f={i} t={scene_frames[i]['t']:.3f}s" for i in picked_sorted]
        return [thumbs[i] for i in picked_sorted], labels

    source_map = {idx: int(scene_frames[idx].get("source_id", idx)) for idx in picked_sorted}
    id_to_indices: Dict[int, List[int]] = {}
    for idx in picked_sorted:
        id_to_indices.setdefault(source_map[idx], []).append(idx)
    target_ids = set(id_to_indices.keys())
    max_target = max(target_ids) if target_ids else -1

    vf_parts: List[str] = []
    if use_ffmpeg_fps:
        fval = float(eff_fps) if (eff_fps is not None and eff_fps > 0) else None
        if fval is None:
            if len(scene_frames) >= 2:
                dt = float(scene_frames[-1]["t"]) - float(scene_frames[0]["t"])
                fval = max(0.5, (len(scene_frames) - 1) / max(dt, 1e-3))
            else:
                fval = 30.0
        vf_parts.append(f"fps={fval:.6f}")
    vf_parts.append(f"crop={rw}:{rh}:{rx}:{ry}")

    cmd = [
        "ffmpeg",
        "-v",
        "error",
        "-nostdin",
        "-i",
        str(source),
        "-map",
        "0:v:0",
        "-vf",
        ",".join(vf_parts),
    ]
    if not use_ffmpeg_fps:
        cmd.extend(["-fps_mode", "passthrough"])
    cmd.extend(["-pix_fmt", "rgb24", "-f", "rawvideo", "-"])

    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    assert proc.stdout is not None
    assert proc.stderr is not None

    stderr_chunks: List[bytes] = []

    def _drain_stderr() -> None:
        assert proc.stderr is not None
        while True:
            data = proc.stderr.read(4096)
            if not data:
                break
            if sum(len(c) for c in stderr_chunks) < 65536:
                stderr_chunks.append(data)

    err_thread = threading.Thread(target=_drain_stderr, daemon=True)
    err_thread.start()

    frame_bytes = rw * rh * 3
    stream_idx = 0
    found_ids: set = set()
    try:
        while target_ids - found_ids:
            buf = _read_exact(proc.stdout, frame_bytes)
            if len(buf) < frame_bytes:
                break
            if stream_idx in target_ids:
                arr = np.frombuffer(buf, dtype=np.uint8).reshape((rh, rw, 3))
                im = Image.fromarray(arr)
                for picked_idx in id_to_indices.get(stream_idx, []):
                    _store(picked_idx, im)
                found_ids.add(stream_idx)
            stream_idx += 1
            if stream_idx > max_target + 2:
                break
        proc.stdout.close()
        rc = proc.wait()
        err_thread.join(timeout=2.0)
        err_text = b"".join(stderr_chunks).decode("utf-8", errors="ignore").strip()
        if rc != 0 and not found_ids:
            # Fall through to per-frame fallback instead of failing hard.
            if err_text:
                pass
    finally:
        if proc.poll() is None:
            proc.kill()
            proc.wait()
        err_thread.join(timeout=1.0)

    # Fallback for any keyframes not matched by stream index (e.g. unusual timestamp mapping).
    for idx in picked_sorted:
        if idx in thumbs:
            continue
        t_sec = float(scene_frames[idx].get("t", 0.0)) or 0.0
        im = _ffmpeg_native_crop_single(source, rx, ry, rw, rh, t_sec)
        if im is None:
            raise RuntimeError(
                f"Failed to extract native cropped reference frame idx={idx} at t={t_sec}s "
                f"(roi {rx},{ry},{rw},{rh})"
            )
        _store(idx, im)

    labels = [f"f={i} t={scene_frames[i]['t']:.3f}s" for i in picked_sorted]
    return [thumbs[i] for i in picked_sorted], labels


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


def extract_palette_kmeans(
    frame_rgb: np.ndarray,
    k: int = 4,
    mask: Optional[np.ndarray] = None,
    dedupe_dist: float = 0.0,
) -> List[str]:
    """Deterministic NumPy k-means palette extraction (sorted dark -> bright). Never fabricates colors."""
    if mask is not None and int(mask.sum()) >= max(k * 4, 16):
        pts = frame_rgb[mask].astype(np.float32)
        if len(pts) > 3000:
            step = max(1, len(pts) // 3000)
            pts = pts[::step]
    else:
        h, w, _ = frame_rgb.shape
        step = max(1, int(math.sqrt((h * w) / 2500.0)))
        pts = frame_rgb[::step, ::step].reshape(-1, 3).astype(np.float32)

    if len(pts) == 0:
        return []
    if len(pts) < k:
        uniq = np.unique(np.round(pts).astype(np.uint8), axis=0)
        luma = 0.2126 * uniq[:, 0] + 0.7152 * uniq[:, 1] + 0.0722 * uniq[:, 2]
        return [rgb_to_hex(c) for c in uniq[np.argsort(luma)]]

    luma = 0.2126 * pts[:, 0] + 0.7152 * pts[:, 1] + 0.0722 * pts[:, 2]
    quantiles = np.linspace(5, 95, k)
    centers = np.array([pts[int(np.argmin(np.abs(luma - np.percentile(luma, q))))] for q in quantiles], dtype=np.float32)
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
    ordered = centers[order]
    kept: List[np.ndarray] = []
    for c in ordered:
        if dedupe_dist > 0.0 and any(float(np.linalg.norm(c - prev)) < dedupe_dist for prev in kept):
            continue
        kept.append(c)
    return [rgb_to_hex(c) for c in kept]


def build_clean_background(
    crops: List[np.ndarray],
    sample_idx: List[int],
) -> Tuple[np.ndarray, np.ndarray, bool, np.ndarray]:
    """Compute ghost-resistant clean background + variance map.

    Handles objects that linger >50% of the clip by checking border consistency
    (solid or gentle horizontal/vertical gradient backgrounds) and replacing
    temporally-occluded pixels where >=10% of frames match the border background.
    Returns (clean_bg_f32, var_map_f32, has_uniform_border, border_rgb_f32).
    """
    stack = np.stack([crops[i].astype(np.float32) for i in sample_idx], axis=0)
    med_rgb = np.median(stack, axis=0).astype(np.float32)
    var_map = np.std(stack, axis=0).mean(axis=2).astype(np.float32)

    h, w, _ = med_rgb.shape
    bw = max(1, min(4, min(h, w) // 12))
    border_pixels = np.concatenate(
        [
            med_rgb[:bw, :, :].reshape(-1, 3),
            med_rgb[-bw:, :, :].reshape(-1, 3),
            med_rgb[:, :bw, :].reshape(-1, 3),
            med_rgb[:, -bw:, :].reshape(-1, 3),
        ],
        axis=0,
    )
    border_med = np.median(border_pixels, axis=0).astype(np.float32)
    border_mad = float(np.median(np.linalg.norm(border_pixels - border_med, axis=1)))
    border_p90 = float(np.percentile(np.linalg.norm(border_pixels - border_med, axis=1), 90))
    has_uniform_border = border_mad < 10.0 and border_p90 < 24.0

    def _clear_moving_ghosts(bg_ref: np.ndarray, dist_med_ref: np.ndarray, frame_dist_ref: np.ndarray) -> None:
        suspect = dist_med_ref > 16.0
        if not np.any(suspect):
            return
        match_count = (frame_dist_ref < 18.0).sum(axis=0)
        min_hits = max(1, int(math.ceil(len(sample_idx) * 0.08)))
        direct_ghost = suspect & (match_count >= min_hits)
        moving_seed = direct_ghost | (suspect & (var_map > 6.0))
        if not np.any(moving_seed):
            return
        # Propagate across any suspect connected component touching a moving/ghost seed
        # so self-overlapping moving cards/modals (displacement < size) are never clipped.
        lbl, num_comp = ndimage.label(suspect)
        if num_comp > 0:
            active_cids = np.unique(lbl[moving_seed])
            active_cids = active_cids[active_cids > 0]
            if len(active_cids) > 0:
                ghost_mask = np.isin(lbl, active_cids)
                clean_bg[ghost_mask] = np.broadcast_to(bg_ref, med_rgb.shape)[ghost_mask]

    clean_bg = med_rgb.copy()
    if has_uniform_border:
        diff_med_border = np.linalg.norm(med_rgb - border_med, axis=2)
        frame_border_dist = np.linalg.norm(stack - border_med[None, None, None, :], axis=3)
        _clear_moving_ghosts(border_med[None, None, :], diff_med_border, frame_border_dist)
    else:
        # Also handle smooth vertical gradients (left and right borders match per row).
        left_col = np.median(med_rgb[:, :bw, :], axis=1)
        right_col = np.median(med_rgb[:, -bw:, :], axis=1)
        row_lr_diff = float(np.median(np.linalg.norm(left_col - right_col, axis=1)))
        if row_lr_diff < 12.0 and float(np.percentile(np.linalg.norm(left_col - right_col, axis=1), 85)) < 22.0:
            has_uniform_border = True
            row_bg = (0.5 * (left_col + right_col))[:, None, :]
            diff_med_row = np.linalg.norm(med_rgb - row_bg, axis=2)
            frame_row_dist = np.linalg.norm(stack - row_bg[None, :, :, :], axis=3)
            _clear_moving_ghosts(row_bg, diff_med_row, frame_row_dist)

    return clean_bg, var_map, has_uniform_border, border_med


def otsu_threshold(values: np.ndarray, min_val: float = 12.0) -> Tuple[float, float]:
    """Pure-NumPy Otsu threshold and bimodal separability score eta in [0, 1]."""
    vmax = float(values.max()) if values.size else 0.0
    if vmax < min_val:
        return min_val, 0.0
    hist, bin_edges = np.histogram(values, bins=64, range=(0.0, vmax))
    hist = hist.astype(np.float64)
    total = float(hist.sum())
    if total <= 0.0:
        return min_val, 0.0
    centers = 0.5 * (bin_edges[:-1] + bin_edges[1:])
    w0 = np.cumsum(hist)
    w1 = total - w0
    valid = (w0 > 0) & (w1 > 0)
    if not np.any(valid):
        return min_val, 0.0
    mu_cum = np.cumsum(hist * centers)
    mu_total = mu_cum[-1]
    mu0 = np.divide(mu_cum, w0, out=np.zeros_like(mu_cum), where=w0 > 0)
    mu1 = np.divide(mu_total - mu_cum, w1, out=np.zeros_like(mu_cum), where=w1 > 0)
    between = w0 * w1 * (mu0 - mu1) ** 2
    between[~valid] = -1.0
    best_idx = int(np.argmax(between))
    total_var = float(np.sum(hist * (centers - mu_total / total) ** 2))
    sep = float(between[best_idx] / max(1e-6, total * total_var))
    thresh = max(min_val, float(centers[best_idx]))
    return thresh, sep


def segment_foreground(
    crop_f32: np.ndarray,
    clean_bg_f32: np.ndarray,
    color_target: Optional[np.ndarray] = None,
    tolerance: float = 35.0,
) -> Tuple[np.ndarray, np.ndarray, float]:
    """Adaptive Otsu/MAD foreground segmentation without the v2 12% area cap."""
    diff_bg = np.linalg.norm(crop_f32 - clean_bg_f32, axis=2)
    if color_target is not None:
        dist = np.linalg.norm(crop_f32 - color_target[None, None, :], axis=2)
        mask = dist <= float(tolerance)
        return mask, diff_bg, 0.95

    vmax = float(diff_bg.max()) if diff_bg.size else 0.0
    if vmax < 12.0:
        return np.zeros(diff_bg.shape, dtype=bool), diff_bg, 0.0

    otsu_t, sep = otsu_threshold(diff_bg, min_val=12.0)
    med = float(np.median(diff_bg))
    mad = float(np.median(np.abs(diff_bg - med)))
    noise_floor = max(12.0, med + 4.5 * 1.4826 * mad)

    if sep >= 0.45:
        # Strong bimodal separation: capture full object including anti-aliased edges,
        # regardless of whether it occupies 1% or 75% of the frame.
        thresh = max(12.0, min(otsu_t, max(noise_floor if med < 12.0 else 12.0, otsu_t * 0.72)))
    elif med < 10.0:
        thresh = max(14.0, min(noise_floor, otsu_t))
    else:
        thresh = max(14.0, otsu_t)

    mask = diff_bg > thresh
    # Light speck removal for single-pixel compression artifacts when area is non-trivial.
    if int(mask.sum()) >= 25:
        opened = ndimage.binary_opening(mask, structure=np.ones((3, 3), dtype=bool))
        if int(opened.sum()) >= max(12, int(mask.sum()) * 0.4):
            mask = opened
    return mask, diff_bg, sep


def detect_frame_objects(
    mask: np.ndarray,
    crop_f32: np.ndarray,
    diff_bg: np.ndarray,
    roi_sx: float,
    roi_sy: float,
    max_k: int = 8,
) -> List[Dict[str, Any]]:
    """Label connected components, sort by area DESCENDING before slicing top-K."""
    if not np.any(mask):
        return []
    lbl, num_comp = ndimage.label(mask)
    if num_comp == 0:
        return []

    areas = np.bincount(lbl.ravel())
    min_area = max(12, int(mask.size * 0.00025))
    # Sort all component IDs by pixel area DESCENDING BEFORE slicing top-K.
    candidate_ids = [cid for cid in range(1, num_comp + 1) if int(areas[cid]) >= min_area]
    candidate_ids.sort(key=lambda cid: -int(areas[cid]))
    candidate_ids = candidate_ids[:max_k]
    if not candidate_ids:
        return []

    slices = ndimage.find_objects(lbl)
    scale_avg = 0.5 * (roi_sx + roi_sy)
    objs: List[Dict[str, Any]] = []

    for cid in candidate_ids:
        sl = slices[cid - 1]
        if sl is None:
            continue
        sl_y, sl_x = sl
        sub = lbl[sl_y, sl_x] == cid
        area = int(areas[cid])
        oy, ox = np.where(sub)
        if len(ox) < 4:
            continue

        x0_a = float(sl_x.start)
        y0_a = float(sl_y.start)
        w_a = float(sl_x.stop - sl_x.start)
        h_a = float(sl_y.stop - sl_y.start)
        cx_a = x0_a + float(ox.mean()) + 0.5
        cy_a = y0_a + float(oy.mean()) + 0.5

        w_nat = w_a * roi_sx
        h_nat = h_a * roi_sy
        cx_nat = cx_a * roi_sx
        cy_nat = cy_a * roi_sy
        x_nat = x0_a * roi_sx
        y_nat = y0_a * roi_sy

        pix_rgb = crop_f32[sl_y, sl_x][sub]
        med_rgb = np.median(pix_rgb, axis=0)
        contrast = float(np.mean(diff_bg[sl_y, sl_x][sub]))

        # Infer border-radius & shape from corner area deficit: (4 - pi) * r^2.
        rect_area = max(1.0, w_a * h_a)
        fill = area / rect_area
        missing = max(0.0, rect_area - float(area))
        r_a = min(0.5 * min(w_a, h_a), math.sqrt(missing / 0.85840735))
        r_nat = r_a * scale_avg
        aspect = max(w_nat, h_nat) / max(1.0, min(w_nat, h_nat))

        if aspect <= 1.15 and 0.70 <= fill <= 0.85:
            shape = "circle"
            r_nat = 0.5 * min(w_nat, h_nat)
        elif r_nat >= min(w_nat, h_nat) * 0.28 and fill >= 0.72:
            shape = "pill"
        elif fill >= 0.80:
            shape = "rect"
        else:
            shape = "unknown"

        objs.append(
            {
                "cx": cx_nat,
                "cy": cy_nat,
                "x": x_nat,
                "y": y_nat,
                "w": w_nat,
                "h": h_nat,
                "area": area,
                "area_native": int(round(area * roi_sx * roi_sy)),
                "rgb": med_rgb.astype(np.float32),
                "color": rgb_to_hex(med_rgb),
                "borderRadius": r_nat,
                "shape": shape,
                "contrast": contrast,
                "fill": fill,
            }
        )

    return objs


def _bbox_iou(a: Dict[str, Any], b: Dict[str, Any]) -> float:
    ax1, ay1, ax2, ay2 = a["x"], a["y"], a["x"] + a["w"], a["y"] + a["h"]
    bx1, by1, bx2, by2 = b["x"], b["y"], b["x"] + b["w"], b["y"] + b["h"]
    ix1, iy1 = max(ax1, bx1), max(ay1, by1)
    ix2, iy2 = min(ax2, bx2), min(ay2, by2)
    inter = max(0.0, ix2 - ix1) * max(0.0, iy2 - iy1)
    if inter <= 0.0:
        return 0.0
    union = max(1e-6, a["w"] * a["h"] + b["w"] * b["h"] - inter)
    return inter / union


def track_objects_across_frames(
    frame_detections: List[Tuple[int, float, List[Dict[str, Any]]]],
    stage_w: float,
    stage_h: float,
) -> List[Dict[str, Any]]:
    """Associate detections across consecutive frames via Hungarian assignment (linear_sum_assignment)."""
    diag = max(1.0, math.hypot(stage_w, stage_h))
    active: List[Dict[str, Any]] = []
    finished: List[Dict[str, Any]] = []
    next_id = 1

    for frame_idx, t_val, dets in frame_detections:
        matched_tracks = set()
        matched_dets = set()

        if active and dets:
            cost = np.zeros((len(active), len(dets)), dtype=np.float64)
            dists = np.zeros((len(active), len(dets)), dtype=np.float64)
            for ti, tr in enumerate(active):
                last = tr["obs"][-1]
                for di, det in enumerate(dets):
                    dist = math.hypot(det["cx"] - last["cx"], det["cy"] - last["cy"])
                    dists[ti, di] = dist
                    iou = _bbox_iou(last, det)
                    col_d = float(np.linalg.norm(det["rgb"] - last["rgb"])) / 442.0
                    cost[ti, di] = 0.60 * (dist / diag) + 0.25 * (1.0 - iou) + 0.15 * col_d

            row_ind, col_ind = linear_sum_assignment(cost)
            for ti, di in zip(row_ind.tolist(), col_ind.tolist()):
                last = active[ti]["obs"][-1]
                max_jump = max(diag * 0.45, max(last["w"], last["h"], dets[di]["w"], dets[di]["h"]) * 3.5)
                if dists[ti, di] <= max_jump:
                    obs = dict(dets[di])
                    obs["frame"] = frame_idx
                    obs["t"] = t_val
                    active[ti]["obs"].append(obs)
                    active[ti]["last_frame"] = frame_idx
                    matched_tracks.add(ti)
                    matched_dets.add(di)

        # Spawn new tracks for unmatched detections.
        for di, det in enumerate(dets):
            if di not in matched_dets and len(active) + len(finished) < 32:
                obs = dict(det)
                obs["frame"] = frame_idx
                obs["t"] = t_val
                active.append({"tid": next_id, "last_frame": frame_idx, "obs": [obs]})
                next_id += 1

        # Retire stale tracks missing for > 6 frames.
        still_active: List[Dict[str, Any]] = []
        for ti, tr in enumerate(active):
            if frame_idx - tr["last_frame"] > 6:
                finished.append(tr)
            else:
                still_active.append(tr)
        active = still_active

    all_tracks = finished + active
    min_obs = min(3, max(1, len(frame_detections)))
    valid_tracks = [tr for tr in all_tracks if len(tr["obs"]) >= min_obs]
    if not valid_tracks and all_tracks:
        valid_tracks = all_tracks

    def _track_score(tr: Dict[str, Any]) -> float:
        med_area = float(np.median([o["area_native"] for o in tr["obs"]]))
        return len(tr["obs"]) * med_area

    valid_tracks.sort(key=_track_score, reverse=True)
    return valid_tracks[:6]


def finalize_trajectories(tracks: List[Dict[str, Any]], max_keyframes: int = 32) -> List[Dict[str, Any]]:
    """Convert raw tracks into canonical IR v3.0 kinematics.trajectories with curve fits."""
    trajectories: List[Dict[str, Any]] = []
    for idx, tr in enumerate(tracks, start=1):
        obs = tr["obs"]
        if not obs:
            continue
        med_w = float(np.median([o["w"] for o in obs]))
        med_h = float(np.median([o["h"] for o in obs]))
        med_r = float(np.median([o["borderRadius"] for o in obs]))
        med_rgb = np.median(np.stack([o["rgb"] for o in obs], axis=0), axis=0)
        color_hex = rgb_to_hex(med_rgb)

        # Majority shape vote.
        shape_counts: Dict[str, int] = {}
        for o in obs:
            shape_counts[o["shape"]] = shape_counts.get(o["shape"], 0) + 1
        shape = max(shape_counts.items(), key=lambda kv: kv[1])[0]
        if shape not in ("pill", "rect", "circle", "unknown"):
            shape = "unknown"

        peak_contrast = max(15.0, max(o["contrast"] for o in obs))
        kf_indices = sample_frame_ids(len(obs), max_keyframes)
        keyframes: List[Dict[str, Any]] = []
        for ki in kf_indices:
            o = obs[ki]
            scale = math.sqrt(max(1e-4, (o["w"] * o["h"]) / max(1.0, med_w * med_h)))
            opacity = min(1.0, o["contrast"] / peak_contrast)
            keyframes.append(
                {
                    "t": _round(o["t"], 4),
                    "x": _round(o["x"], 2),
                    "y": _round(o["y"], 2),
                    "w": _round(o["w"], 1),
                    "h": _round(o["h"], 1),
                    "opacity": _round(opacity, 3),
                    "scale": _round(scale, 3),
                }
            )

        # Fit dominant axis trajectory when enough observations exist.
        fit_summary: Optional[Dict[str, Any]] = None
        if len(obs) >= 8:
            ts = [o["t"] for o in obs]
            cxs = [o["cx"] for o in obs]
            cys = [o["cy"] for o in obs]
            span_x = float(np.ptp(cxs))
            span_y = float(np.ptp(cys))
            axis_vals = cxs if span_x >= span_y else cys
            if max(span_x, span_y) > 1.0:
                try:
                    fit = rank_motion_curves(ts, axis_vals)
                    if fit.get("models"):
                        m0 = fit["models"][0]
                        fit_summary = {
                            "model": m0["name"],
                            "r2": m0.get("r2", 0.0),
                            "rmsePx": m0["rmse"],
                            "params": m0["params"],
                        }
                except Exception:
                    pass

        entry: Dict[str, Any] = {
            "id": f"obj-{idx}",
            "label": f"{shape}-{idx}" if shape != "unknown" else f"object-{idx}",
            "color": color_hex,
            "shape": shape,
            "width": _round(med_w, 1),
            "height": _round(med_h, 1),
            "borderRadius": _round(min(med_r, 0.5 * min(med_w, med_h)), 1),
            "startX": keyframes[0]["x"],
            "startY": keyframes[0]["y"],
            "endX": keyframes[-1]["x"],
            "endY": keyframes[-1]["y"],
            "keyframes": keyframes,
        }
        if fit_summary:
            entry["fit"] = fit_summary
        trajectories.append(entry)

    return trajectories


def _fit_circle_center(xs: np.ndarray, ys: np.ndarray) -> Optional[Tuple[float, float, float, float]]:
    """Algebraic least-squares circle fit on tracked centroids -> (cx, cy, radius, rel_rmse)."""
    n = len(xs)
    if n < 3:
        return None
    A = np.column_stack([2.0 * xs, 2.0 * ys, np.ones(n)])
    b = xs * xs + ys * ys
    try:
        sol, *_ = np.linalg.lstsq(A, b, rcond=None)
    except Exception:
        return None
    cx, cy, c = [float(v) for v in sol]
    r2 = c + cx * cx + cy * cy
    if not math.isfinite(r2) or r2 <= 1e-6:
        return None
    r = math.sqrt(r2)
    err = float(np.sqrt(np.mean((np.hypot(xs - cx, ys - cy) - r) ** 2)))
    return cx, cy, r, err / max(r, 1e-6)


def _profile_shift_deg(a: np.ndarray, b: np.ndarray) -> Tuple[float, float]:
    """Circular cross-correlation shift of b relative to a in degrees (positive = increasing theta)."""
    N = int(a.size)
    if N < 8:
        return 0.0, 0.0
    az = a.astype(np.float64) - float(a.mean())
    bz = b.astype(np.float64) - float(b.mean())
    na = float(np.linalg.norm(az))
    nb = float(np.linalg.norm(bz))
    if na < 1e-6 or nb < 1e-6:
        return 0.0, 0.0
    az = az / na
    bz = bz / nb
    corr = np.fft.ifft(np.fft.fft(bz) * np.conj(np.fft.fft(az))).real
    k = int(np.argmax(corr))
    km = (k - 1) % N
    kp = (k + 1) % N
    denom = float(corr[km] - 2.0 * corr[k] + corr[kp])
    frac = 0.0
    if abs(denom) > 1e-9:
        frac = 0.5 * float(corr[km] - corr[kp]) / denom
        if abs(frac) > 0.75:
            frac = 0.0
    k_signed = k if k <= N // 2 else k - N
    deg = (k_signed + frac) * (360.0 / N)
    return deg, float(corr[k])


def detect_rotational_motion(
    crops: List[np.ndarray],
    scene_frames: List[Dict[str, Any]],
    raw_tracks: List[Dict[str, Any]],
    trajectories: List[Dict[str, Any]],
    clean_bg: np.ndarray,
    roi_sx: float,
    roi_sy: float,
) -> List[Optional[Dict[str, Any]]]:
    """General rotational / spinner detector using polar angular profiles + circular cross-correlation.

    Works for rotating arcs, orbiting heads inside a static track ring, rotating spokes, etc.
    Never uses fixture names or hardcoded colors.
    """
    n_tracks = min(len(raw_tracks), len(trajectories))
    results: List[Optional[Dict[str, Any]]] = [None] * len(trajectories)
    if len(crops) < 3 or n_tracks <= 0:
        return results
    arh, arw = crops[0].shape[:2]
    times_all = [float(f.get("t", 0.0)) for f in scene_frames]
    local_diff_all = [float(f.get("local_diff", 0.0)) for f in scene_frames]
    theta = np.linspace(0.0, 2.0 * math.pi, 180, endpoint=False)
    radii = np.linspace(0.0, 1.0, 14)

    for ti in range(n_tracks):
        try:
            tr = raw_tracks[ti]
            obs = tr.get("obs") or []
            if len(obs) < 3:
                continue
            frames_sorted = sorted({int(o["frame"]) for o in obs if 0 <= int(o["frame"]) < len(crops)})
            if len(frames_sorted) < 3:
                continue
            obs_by_frame = {int(o["frame"]): o for o in obs if 0 <= int(o["frame"]) < len(crops)}
            obs = [obs_by_frame[f] for f in frames_sorted if f in obs_by_frame]
            if len(obs) < 3:
                continue

            med_w = float(np.median([o["w"] for o in obs]))
            med_h = float(np.median([o["h"] for o in obs]))
            bbox_size = max(med_w, med_h, 1.0)
            if bbox_size < 12.0:
                continue

            cxs = np.array([o["cx"] for o in obs], dtype=np.float64)
            cys = np.array([o["cy"] for o in obs], dtype=np.float64)
            bcx = np.array([o["x"] + o["w"] * 0.5 for o in obs], dtype=np.float64)
            bcy = np.array([o["y"] + o["h"] * 0.5 for o in obs], dtype=np.float64)
            x0_out = min(o["x"] for o in obs)
            y0_out = min(o["y"] for o in obs)
            x1_out = max(o["x"] + o["w"] for o in obs)
            y1_out = max(o["y"] + o["h"] for o in obs)
            ucx = 0.5 * (x0_out + x1_out)
            ucy = 0.5 * (y0_out + y1_out)
            union_dim = max(x1_out - x0_out, y1_out - y0_out, 1.0)

            # Rotation center: circle-fit centroid path if it is a clean orbit around the component center;
            # otherwise fall back to median bbox center when the component bbox itself is stationary.
            center_out: Optional[Tuple[float, float]] = None
            circle_fit = _fit_circle_center(cxs, cys)
            if circle_fit is not None:
                fx, fy, fr, rel_err = circle_fit
                if (
                    rel_err < 0.22
                    and fr <= 0.45 * union_dim
                    and math.hypot(fx - ucx, fy - ucy) <= 0.22 * union_dim
                ):
                    center_out = (fx, fy)
            if center_out is None:
                bbox_drift = math.hypot(float(np.ptp(bcx)), float(np.ptp(bcy)))
                if bbox_drift > 0.35 * bbox_size:
                    continue
                center_out = (float(np.median(bcx)), float(np.median(bcy)))
            cx_out, cy_out = center_out
            if math.hypot(cx_out - ucx, cy_out - ucy) > 0.35 * union_dim:
                continue

            # Significant frame-to-frame pixel change inside the component bbox (and/or scene local_diff).
            bx0a = max(0, int(math.floor(x0_out / max(roi_sx, 1e-6))))
            by0a = max(0, int(math.floor(y0_out / max(roi_sy, 1e-6))))
            bx1a = min(arw, int(math.ceil(x1_out / max(roi_sx, 1e-6))))
            by1a = min(arh, int(math.ceil(y1_out / max(roi_sy, 1e-6))))
            if bx1a - bx0a < 4 or by1a - by0a < 4:
                continue
            box_change = 0.0
            for j in range(1, len(frames_sorted)):
                a = crops[frames_sorted[j - 1]][by0a:by1a, bx0a:bx1a].astype(np.float32)
                b = crops[frames_sorted[j]][by0a:by1a, bx0a:bx1a].astype(np.float32)
                box_change = max(box_change, float(np.mean(np.abs(b - a))))
            max_scene_local = max((local_diff_all[f] for f in frames_sorted), default=0.0)
            if box_change < 2.0 and max_scene_local < 2.0:
                continue

            # Analysis-region crop around rotation center.
            half_out = max(union_dim * 0.62 + 6.0, bbox_size * 0.9)
            rx0 = max(0, int(math.floor((cx_out - half_out) / max(roi_sx, 1e-6))))
            ry0 = max(0, int(math.floor((cy_out - half_out) / max(roi_sy, 1e-6))))
            rx1 = min(arw, int(math.ceil((cx_out + half_out) / max(roi_sx, 1e-6))))
            ry1 = min(arh, int(math.ceil((cy_out + half_out) / max(roi_sy, 1e-6))))
            reg_h = ry1 - ry0
            reg_w = rx1 - rx0
            if reg_h < 12 or reg_w < 12:
                continue
            lcx = cx_out / max(roi_sx, 1e-6) - rx0
            lcy = cy_out / max(roi_sy, 1e-6) - ry0
            r_max = min(lcx, reg_w - 1.0 - lcx, lcy, reg_h - 1.0 - lcy)
            if r_max < 5.0:
                continue
            if len(frames_sorted) > 12:
                idxs = np.linspace(0, len(frames_sorted) - 1, 12).round().astype(int)
                sample_frames = sorted({frames_sorted[int(k)] for k in idxs})
            else:
                sample_frames = frames_sorted
            stack = np.stack(
                [crops[f][ry0:ry1, rx0:rx1].astype(np.float32) for f in sample_frames],
                axis=0,
            )
            med_reg = np.median(stack, axis=0).astype(np.float32)
            if len(sample_frames) <= 12:
                std_reg = np.std(stack, axis=0).mean(axis=2)
            else:
                std_reg = np.zeros((reg_h, reg_w), dtype=np.float32)

            r_min = max(1.2, 0.12 * r_max)
            r_hi = max(r_min + 1.0, 0.97 * r_max)
            rad_grid = r_min + (r_hi - r_min) * radii
            yy_grid = (lcy + rad_grid[:, None] * np.sin(theta)[None, :]).astype(np.float32)
            xx_grid = (lcx + rad_grid[:, None] * np.cos(theta)[None, :]).astype(np.float32)

            profiles = np.zeros((len(frames_sorted), theta.size), dtype=np.float64)
            frame_diff_max = None
            for fi, f in enumerate(frames_sorted):
                reg = crops[f][ry0:ry1, rx0:rx1].astype(np.float32)
                diff_reg = np.abs(reg - med_reg).mean(axis=2)
                sampled = ndimage.map_coordinates(diff_reg, [yy_grid, xx_grid], order=1, mode="nearest")
                profiles[fi] = sampled.mean(axis=0)
                if frame_diff_max is None:
                    frame_diff_max = diff_reg
                else:
                    frame_diff_max = np.maximum(frame_diff_max, diff_reg)
            if float(profiles.max()) < 2.0:
                continue
            centered = profiles - np.median(profiles, axis=0, keepdims=True)
            activity = np.abs(centered)
            activity = (
                np.roll(activity, 1, axis=1) + 2.0 * activity + np.roll(activity, -1, axis=1)
            ) / 4.0
            if float(activity.max()) < 1.2:
                continue

            deltas: List[float] = []
            corr_peaks: List[float] = []
            for j in range(1, len(frames_sorted)):
                deg, pk = _profile_shift_deg(activity[j - 1], activity[j])
                if corr_peaks and pk < 0.18 and abs(deg) > 1e-6:
                    # Very weak correlation frame-pair: ignore isolated noise spike if near-zero.
                    if abs(deg) < 1.0:
                        deltas.append(0.0)
                    else:
                        deltas.append(deg)
                else:
                    deltas.append(deg)
                corr_peaks.append(pk)
            deltas_arr = np.asarray(deltas, dtype=np.float64)
            if deltas_arr.size == 0:
                continue
            med_delta = float(np.median(deltas_arr))
            if abs(med_delta) < 0.15:
                continue
            consistent_frac = float(np.mean(np.sign(deltas_arr) == math.copysign(1.0, med_delta)))
            total_rot = float(np.sum(deltas_arr))
            abs_sum = float(np.sum(np.abs(deltas_arr)))
            if consistent_frac < 0.62 or abs(total_rot) < max(12.0, 0.35 * abs_sum):
                continue

            anchor_times = np.array([times_all[f] for f in frames_sorted], dtype=np.float64)
            span_t = float(anchor_times[-1] - anchor_times[0])
            if span_t <= 0:
                continue
            rel_angles = np.concatenate([[0.0], np.cumsum(deltas_arr)])
            slope, intercept = np.polyfit(anchor_times - anchor_times[0], rel_angles, 1)
            if abs(float(slope)) < 20.0:
                continue
            pred = slope * (anchor_times - anchor_times[0]) + intercept
            ss_tot = float(np.sum((rel_angles - float(rel_angles.mean())) ** 2))
            ss_res = float(np.sum((rel_angles - pred) ** 2))
            ang_r2 = 1.0 - ss_res / max(ss_tot, 1e-9)
            if ang_r2 < 0.45 or consistent_frac < 0.62:
                continue

            # Angles / arc sweep from angular activity profile.
            start_angle = 0.0
            sweep_samples: List[float] = []
            for fi in range(len(frames_sorted)):
                w = activity[fi]
                wmax = float(w.max())
                if wmax < 1e-6:
                    continue
                wsum = float(w.sum())
                mean_ang = math.atan2(float(np.sum(w * np.sin(theta))), float(np.sum(w * np.cos(theta))))
                conc = math.hypot(
                    float(np.sum(w * np.cos(theta))), float(np.sum(w * np.sin(theta)))
                ) / max(wsum, 1e-9)
                if fi == 0:
                    if conc > 0.25:
                        start_angle = math.degrees(mean_ang)
                    else:
                        start_angle = math.degrees(float(theta[int(np.argmax(w))]))
                peak = int(np.argmax(w))
                # Contiguous support around peak above 0.35*peak (circular).
                lo = peak
                for step in range(1, theta.size):
                    if w[(peak - step) % theta.size] >= 0.35 * wmax:
                        lo = (peak - step) % theta.size
                    else:
                        break
                hi = peak
                for step in range(1, theta.size):
                    if w[(peak + step) % theta.size] >= 0.35 * wmax:
                        hi = (peak + step) % theta.size
                    else:
                        break
                span_bins = (hi - lo) % theta.size + 1
                sweep_samples.append(span_bins * 360.0 / theta.size)
            start_angle = (start_angle % 360.0 + 360.0) % 360.0
            arc_sweep = float(np.median(sweep_samples)) if sweep_samples else 0.0
            arc_sweep = max(2.0, min(360.0, arc_sweep))

            # Measure radial geometry + moving color from temporal-median difference.
            active_peak = float(frame_diff_max.max()) if frame_diff_max is not None else 0.0
            if active_peak <= 1e-6:
                continue
            active_mask = frame_diff_max > max(8.0, 0.25 * active_peak)
            ys_act, xs_act = np.where(active_mask)
            if len(xs_act) >= 12:
                rr = np.hypot(
                    (xs_act.astype(np.float64) + 0.5 - lcx) * roi_sx,
                    (ys_act.astype(np.float64) + 0.5 - lcy) * roi_sy,
                )
                outer_radius = float(np.percentile(rr, 99.0))
                inner_radius = float(np.percentile(rr, 1.0))
                if inner_radius > outer_radius * 0.90:
                    inner_radius = 0.0
            else:
                outer_radius = max(med_w, med_h) * 0.5
                inner_radius = 0.0
            outer_radius = max(4.0, outer_radius)
            inner_radius = max(0.0, min(inner_radius, outer_radius - 1.0))
            stroke_width = max(1.0, outer_radius - inner_radius)

            # Moving color from strongest activity frame.
            best_fi = int(np.argmax(activity.sum(axis=1)))
            best_frame = frames_sorted[best_fi]
            reg_best = crops[best_frame][ry0:ry1, rx0:rx1].astype(np.float32)
            diff_best = np.abs(reg_best - med_reg).mean(axis=2)
            dmax = float(diff_best.max())
            if dmax > 1e-6:
                core_mask = diff_best > 0.55 * dmax
                if int(core_mask.sum()) < 4:
                    core_mask = diff_best > 0.35 * dmax
                ring_rgb = np.median(reg_best[core_mask], axis=0).astype(np.float32)
            else:
                ring_rgb = np.median(reg_best.reshape(-1, 3), axis=0).astype(np.float32)

            # Static track ring detection (consistent across clip, distinct from background and moving color).
            bg_reg = clean_bg[ry0:ry1, rx0:rx1].astype(np.float32)
            dist_bg = np.abs(med_reg - bg_reg).mean(axis=2)
            dist_ring = np.abs(med_reg - ring_rgb[None, None, :]).mean(axis=2)
            static_mask = (dist_bg > 14.0) & (std_reg < 60.0) & (dist_ring > 24.0)
            track_rgb: Optional[np.ndarray] = None
            if int(static_mask.sum()) >= max(10, int(0.003 * reg_w * reg_h)):
                ys_s, xs_s = np.where(static_mask)
                rr_s = np.hypot(
                    (xs_s.astype(np.float64) + 0.5 - lcx) * roi_sx,
                    (ys_s.astype(np.float64) + 0.5 - lcy) * roi_sy,
                )
                near_frac = float(np.mean((rr_s >= 0.15 * outer_radius) & (rr_s <= 1.35 * outer_radius)))
                if near_frac >= 0.6:
                    cand = np.median(med_reg[static_mask], axis=0).astype(np.float32)
                    if float(np.linalg.norm(cand - ring_rgb)) > 22.0:
                        track_rgb = cand

            direction = 1 if float(slope) > 0 else -1
            angular_vel = abs(float(slope))
            cycle_duration = 360.0 / max(angular_vel, 1e-6)
            loop_flag = abs(total_rot) >= 0.70 * 360.0

            results[ti] = {
                "track_index": ti,
                "frames": frames_sorted,
                "anchor_times": anchor_times.tolist(),
                "rel_angles": rel_angles.tolist(),
                "start_angle_deg": _round(start_angle, 2),
                "arc_sweep_deg": _round(arc_sweep, 2),
                "outer_radius": _round(outer_radius, 2),
                "inner_radius": _round(inner_radius, 2),
                "stroke_width": _round(stroke_width, 2),
                "ring_color": rgb_to_hex(ring_rgb),
                "track_color": rgb_to_hex(track_rgb) if track_rgb is not None else None,
                "center_x": _round(cx_out, 2),
                "center_y": _round(cy_out, 2),
                "direction": direction,
                "angular_vel_deg_s": _round(angular_vel, 2),
                "cycle_duration_s": _round(cycle_duration, 4),
                "total_rotation_deg": _round(total_rot, 2),
                "loop": bool(loop_flag),
                "temporal_r2": _round(ang_r2, 4),
                "box_diff": _round(box_change, 3),
            }
        except Exception:
            continue
    return results


def apply_rotational_motions(
    trajectories: List[Dict[str, Any]],
    rot_results: List[Optional[Dict[str, Any]]],
) -> None:
    """Rewrite trajectories of detected spinners with rotationDeg keyframes + spinner-arc metadata."""
    for ti, info in enumerate(rot_results):
        if not info or ti >= len(trajectories):
            continue
        tr = trajectories[ti]
        cx = float(info["center_x"])
        cy = float(info["center_y"])
        outer = float(info["outer_radius"])
        diam = max(8.0, 2.0 * outer)
        x = cx - outer
        y = cy - outer
        anchor_times = np.asarray(info["anchor_times"], dtype=np.float64)
        rel_angles = np.asarray(info["rel_angles"], dtype=np.float64)
        tr["shape"] = "spinner-arc"
        tr["label"] = f"spinner-arc-{ti + 1}"
        tr["color"] = info["ring_color"]
        tr["width"] = _round(diam, 1)
        tr["height"] = _round(diam, 1)
        tr["borderRadius"] = _round(outer, 1)
        tr["startX"] = _round(x, 2)
        tr["startY"] = _round(y, 2)
        tr["endX"] = _round(x, 2)
        tr["endY"] = _round(y, 2)
        for kf in tr.get("keyframes", []):
            t_val = float(kf.get("t", 0.0))
            if anchor_times.size >= 2:
                rot_deg = float(np.interp(t_val, anchor_times, rel_angles))
            else:
                rot_deg = 0.0
            kf["x"] = _round(x, 2)
            kf["y"] = _round(y, 2)
            kf["w"] = _round(diam, 1)
            kf["h"] = _round(diam, 1)
            kf["opacity"] = 1.0
            kf["scale"] = 1.0
            kf["rotationDeg"] = _round(rot_deg, 2)
        tr["rotationalMotion"] = {
            "is_rotational": True,
            "shape": "spinner-arc",
            "angular_vel_deg_s": info["angular_vel_deg_s"],
            "direction": info["direction"],
            "start_angle_deg": info["start_angle_deg"],
            "arc_sweep_deg": info["arc_sweep_deg"],
            "outer_radius": info["outer_radius"],
            "inner_radius": info["inner_radius"],
            "stroke_width": info["stroke_width"],
            "ring_color": info["ring_color"],
            "track_color": info["track_color"],
            "center_x": info["center_x"],
            "center_y": info["center_y"],
            "cycle_duration_s": info["cycle_duration_s"],
            "loop": info["loop"],
            "total_rotation_deg": info["total_rotation_deg"],
            "temporal_r2": info["temporal_r2"],
        }


def fit_squircle_contour(
    mask: np.ndarray,
    roi_sx: float = 1.0,
    roi_sy: float = 1.0,
) -> Optional[Dict[str, float]]:
    """Subpixel superellipse/squircle rounded-box SDF contour fit via scipy least_squares."""
    if int(mask.sum()) < 40:
        return None
    eroded = ndimage.binary_erosion(mask)
    boundary = mask ^ eroded
    ys, xs = np.where(boundary)
    if len(xs) < 16:
        return None
    if len(xs) > 400:
        idx = np.linspace(0, len(xs) - 1, 400).astype(int)
        xs, ys = xs[idx], ys[idx]
    pts_x = xs.astype(np.float64)
    pts_y = ys.astype(np.float64)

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
                [
                    cx0 + hw0 * 0.5,
                    cy0 + hh0 * 0.5,
                    mask.shape[1] * 0.6,
                    mask.shape[0] * 0.6,
                    min(mask.shape) * 0.5,
                    8.0,
                ],
            ),
            loss="soft_l1",
            max_nfev=120,
        )
        cx, cy, hw, hh, r, n = sol.x.tolist()
        rmse = float(np.sqrt(np.mean(sol.fun**2)))
        scale_avg = 0.5 * (roi_sx + roi_sy)
        return {
            "cx": _round(cx * roi_sx, 2),
            "cy": _round(cy * roi_sy, 2),
            "width": _round(hw * 2.0 * roi_sx, 1),
            "height": _round(hh * 2.0 * roi_sy, 1),
            "radius": _round(min(r, hw, hh) * scale_avg, 1),
            "squircle_n": _round(n, 2),
            "contour_rmse_px": _round(rmse * scale_avg, 3),
        }
    except Exception:
        return None


def pyramid_lucas_kanade(
    gray_a: np.ndarray,
    gray_b: np.ndarray,
    roi_sx: float = 1.0,
    roi_sy: float = 1.0,
) -> Dict[str, Any]:
    """Pure-NumPy/SciPy 3-level coarse-to-fine dense Lucas-Kanade optical flow + field decomposition."""
    h, w = gray_a.shape
    scale = min(1.0, 160.0 / max(h, w, 1))
    if scale < 1.0:
        a = ndimage.zoom(gray_a.astype(np.float32), scale, order=1)
        b = ndimage.zoom(gray_b.astype(np.float32), scale, order=1)
    else:
        a, b = gray_a.astype(np.float32), gray_b.astype(np.float32)

    ah, aw = a.shape
    if min(ah, aw) < 12:
        return {
            "mean_speed_px": 0.0,
            "p95_speed_px": 0.0,
            "rigid_dx": 0.0,
            "rigid_dy": 0.0,
            "curl_mean": 0.0,
            "divergence_peak": None,
            "tilt_score": 0.0,
        }

    vx = np.zeros((ah, aw), dtype=np.float32)
    vy = np.zeros((ah, aw), dtype=np.float32)

    for lvl in (2, 1, 0):
        fac = 0.5**lvl
        la = ndimage.zoom(a, fac, order=1) if lvl > 0 else a
        lb = ndimage.zoom(b, fac, order=1) if lvl > 0 else b
        lh, lw = la.shape
        if min(lh, lw) < 8:
            continue
        vx_l = ndimage.zoom(vx, (lh / vx.shape[0], lw / vx.shape[1]), order=1) * np.float32(lw / max(1.0, vx.shape[1]))
        vy_l = ndimage.zoom(vy, (lh / vy.shape[0], lw / vy.shape[1]), order=1) * np.float32(lh / max(1.0, vy.shape[0]))

        yy, xx = np.indices((lh, lw), dtype=np.float32)
        warped_b = ndimage.map_coordinates(
            lb,
            [np.clip(yy + vy_l, 0, lh - 1), np.clip(xx + vx_l, 0, lw - 1)],
            order=1,
            mode="nearest",
        )

        ix = ndimage.sobel(la, axis=1) / np.float32(8.0)
        iy = ndimage.sobel(la, axis=0) / np.float32(8.0)
        it = warped_b - la

        win = 7
        sxx = ndimage.uniform_filter(ix * ix, size=win)
        syy = ndimage.uniform_filter(iy * iy, size=win)
        sxy = ndimage.uniform_filter(ix * iy, size=win)
        sxt = ndimage.uniform_filter(ix * it, size=win)
        syt = ndimage.uniform_filter(iy * it, size=win)

        reg = np.float32(1e-2) + np.float32(1e-4) * (sxx + syy)
        det = (sxx + reg) * (syy + reg) - sxy * sxy
        du = -((syy + reg) * sxt - sxy * syt) / np.maximum(det, np.float32(1e-6))
        dv = -((sxx + reg) * syt - sxy * sxt) / np.maximum(det, np.float32(1e-6))
        du = np.clip(du, -4.0, 4.0)
        dv = np.clip(dv, -4.0, 4.0)

        vx = vx_l + du
        vy = vy_l + dv

    inv_s = 1.0 / max(scale, 1e-4)
    vx_px = vx * np.float32(inv_s * roi_sx)
    vy_px = vy * np.float32(inv_s * roi_sy)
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
    """Detect discrete motion phases (idle / active / settling) from frame-to-frame diff energy."""
    if len(times) < 4:
        return [
            {
                "state": "active" if (energy and max(energy) > 0.35) else "idle",
                "start_frame": 0,
                "end_frame": max(0, len(times) - 1),
                "start_t": _round(times[0], 4) if times else 0.0,
                "end_t": _round(times[-1], 4) if times else 0.0,
            }
        ]
    e = np.asarray(energy, dtype=np.float64)
    # Frame 0 always has mean_diff = 0; align it with frame 1 so we don't invent a 1-frame idle prefix.
    if len(e) > 1:
        e = e.copy()
        e[0] = e[1]
    # Light 3-frame smoothing avoids splitting a single damped spring into spurious phases at turnaround points.
    if len(e) >= 5:
        e = ndimage.uniform_filter1d(e, size=3, mode="nearest")
    peak_e = float(e.max())
    if peak_e < 0.25:
        return [
            {
                "state": "idle",
                "start_frame": 0,
                "end_frame": len(times) - 1,
                "start_t": _round(times[0], 4),
                "end_t": _round(times[-1], 4),
            }
        ]

    idle_thresh = max(0.25, min(float(np.percentile(e, 35)) * 0.5, peak_e * 0.06))
    settle_thresh = max(idle_thresh * 2.0, peak_e * 0.22)
    peak_idx = int(np.argmax(e))

    states: List[str] = []
    for i, val in enumerate(e):
        if val <= idle_thresh:
            states.append("idle")
        elif i > peak_idx and val <= settle_thresh:
            states.append("settling")
        else:
            states.append("active")

    phases: List[Dict[str, Any]] = []
    start = 0
    for i in range(1, len(states)):
        if states[i] != states[start]:
            if i - start >= 2 or not phases:
                phases.append(
                    {
                        "state": states[start],
                        "start_frame": start,
                        "end_frame": i - 1,
                        "start_t": _round(times[start], 4),
                        "end_t": _round(times[i - 1], 4),
                    }
                )
            start = i
    if len(states) - start >= 1:
        phases.append(
            {
                "state": states[start],
                "start_frame": start,
                "end_frame": len(states) - 1,
                "start_t": _round(times[start], 4),
                "end_t": _round(times[-1], 4),
            }
        )
    return phases[:8]


def detect_loop(
    crops: List[np.ndarray],
    trajectories: List[Dict[str, Any]],
    phase_fit: Optional[Dict[str, float]],
    best_overall: Optional[Dict[str, Any]],
) -> bool:
    """Detect whether the clip loops cleanly."""
    n = len(crops)
    if n < 4:
        return False
    if phase_fit and phase_fit.get("rms_rad", 9.0) < 0.35 and abs(phase_fit.get("hz", 0.0)) > 0.15:
        return True
    if best_overall and best_overall.get("model") == "oscillation" and best_overall.get("r2", 0.0) >= 0.85:
        return True

    # If a primary tracked object moved significantly and did NOT return near start, it is NOT a loop.
    if trajectories:
        tr = trajectories[0]
        kfs = tr.get("keyframes", [])
        if len(kfs) >= 4:
            sx, sy = kfs[0]["x"], kfs[0]["y"]
            ex, ey = kfs[-1]["x"], kfs[-1]["y"]
            max_disp = max(math.hypot(kf["x"] - sx, kf["y"] - sy) for kf in kfs)
            end_disp = math.hypot(ex - sx, ey - sy)
            if max_disp >= 6.0:
                return end_disp <= max(3.0, max_disp * 0.15)

    # Pixel-based loop check: frame 0 ~ frame N-1 while middle frames differ significantly.
    first = crops[0].astype(np.float32)
    last = crops[-1].astype(np.float32)
    end_mae = float(np.mean(np.abs(last - first)))
    mid_indices = sample_frame_ids(n, min(10, n))[1:-1]
    if not mid_indices:
        return False
    mid_maes = [float(np.mean(np.abs(crops[i].astype(np.float32) - first))) for i in mid_indices]
    max_mid = max(mid_maes) if mid_maes else 0.0
    if max_mid < 2.0:
        return False
    return end_mae < max(1.5, max_mid * 0.25)


def fft_spectrum(
    gray: np.ndarray,
    roi_sx: float = 1.0,
    roi_sy: float = 1.0,
) -> List[Dict[str, float]]:
    h, w = gray.shape
    if min(h, w) < 8 or float(np.ptp(gray)) < 1e-6:
        return []
    taper = np.outer(np.hanning(h), np.hanning(w))
    mag = np.abs(np.fft.fft2((gray.astype(np.float64) - float(gray.mean())) * taper))
    fy, fx = np.meshgrid(np.fft.fftfreq(h), np.fft.fftfreq(w), indexing="ij")
    peaks = mag == ndimage.maximum_filter(mag, size=5, mode="wrap")
    peaks &= ((fx > 0) | ((fx == 0) & (fy > 0))) & (np.hypot(fx * w, fy * h) >= 2.0)
    peaks &= mag > mag.max() * 0.03
    coords = sorted(zip(*np.where(peaks)), key=lambda p: -mag[p])[:6]
    max_mag = float(mag.max()) or 1.0
    out: List[Dict[str, float]] = []
    for y, x in coords:
        fx_a = float(fx[y, x])
        fy_a = float(fy[y, x])
        fx_nat = fx_a / max(1e-6, roi_sx)
        fy_nat = fy_a / max(1e-6, roi_sy)
        out.append(
            {
                "fx": _round(fx_nat, 5),
                "fy": _round(fy_nat, 5),
                "fx_grid": _round(fx_a, 5),
                "fy_grid": _round(fy_a, 5),
                "pitch_px": _round(1.0 / max(1e-8, math.hypot(fx_nat, fy_nat)), 2),
                "strength": _round(float(mag[y, x]) / max_mag, 4),
            }
        )
    return out


def phase_corr_shift(a: np.ndarray, b: np.ndarray) -> Tuple[int, int, float]:
    af = a.astype(np.float32) - float(a.mean())
    bf = b.astype(np.float32) - float(b.mean())
    cross = np.fft.fft2(bf) * np.conj(np.fft.fft2(af))
    corr = np.fft.ifft2(cross / np.maximum(1e-8, np.abs(cross))).real
    y, x = np.unravel_index(int(corr.argmax()), corr.shape)
    h, w = a.shape
    dx = int((x + w // 2) % w - w // 2)
    dy = int((y + h // 2) % h - h // 2)
    rms = float(np.sqrt(np.mean(corr**2)))
    return dx, dy, float(corr.max() / max(1e-9, rms))


def patch_flow(a: np.ndarray, b: np.ndarray, out_png: Optional[Path] = None) -> List[List[float]]:
    af = a.astype(np.float64)
    bf = b.astype(np.float64)
    h, w = af.shape
    win = max(6, min(w, h) // 26)
    reach = max(win * 4, int(round(min(w, h) * 0.22)), 24)
    vectors: List[List[float]] = []
    im = Image.fromarray(np.clip(af, 0, 255).astype(np.uint8)).convert("RGB") if out_png else None
    draw = ImageDraw.Draw(im) if im else None
    step = max(6, int(win * 1.5))
    for y in range(win, h - win, step):
        for x in range(win, w - win, step):
            patch = af[y - win : y + win, x - win : x + win]
            if float(patch.std()) < 3.0:
                continue
            l = max(0, x - win - reach)
            t = max(0, y - win - reach)
            r = min(w, x + win + reach)
            bt = min(h, y + win + reach)
            region = bf[t:bt, l:r]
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
    """BIC-ranked motion curve fit on the active segment (trims both leading & trailing idle holds)."""
    t_raw = np.asarray(times, dtype=np.float64)
    z_raw = np.asarray(values, dtype=np.float64)
    if len(t_raw) < 8 or float(np.ptp(z_raw)) < 1e-6:
        raise ValueError("Need >= 8 non-constant observations")

    span_z = float(np.ptp(z_raw))
    onset_thresh = max(1e-4, span_z * 0.015)

    # Trim leading idle hold frames.
    start_idx = 0
    for i in range(1, len(z_raw) - 7):
        if abs(z_raw[i] - z_raw[0]) > onset_thresh:
            start_idx = max(0, i - 1)
            break

    # Trim trailing flat idle hold frames (without clipping active spring settling).
    end_idx = len(z_raw) - 1
    settle_thresh = max(1e-4, span_z * 0.008)
    last_moving = end_idx
    for i in range(len(z_raw) - 2, start_idx + 6, -1):
        if abs(z_raw[i] - z_raw[-1]) > settle_thresh:
            last_moving = i
            break
    trailing_flat = (len(z_raw) - 1) - last_moving
    if trailing_flat >= 4 and (last_moving + 2 - start_idx + 1) >= 8:
        end_idx = min(len(z_raw) - 1, last_moving + 2)

    t = t_raw[start_idx : end_idx + 1] - t_raw[start_idx]
    z = z_raw[start_idx : end_idx + 1]
    origin = float(t_raw[start_idx])
    n = len(t)
    span = float(t[-1])
    if span <= 0 or float(np.ptp(z)) < 1e-6:
        raise ValueError("Active motion segment must have positive duration and variation")

    sst = float(np.sum((z - float(z.mean())) ** 2))
    floor = max(1e-6, float(np.ptp(z)) * 1e-4)
    models: List[Dict[str, Any]] = []

    def add_model(
        name: str,
        params: Dict[str, float],
        pred: np.ndarray,
        spring_derived: Optional[Dict[str, float]] = None,
    ) -> None:
        mse = float(np.mean((pred - z) ** 2))
        r2 = 1.0 - (mse * n) / max(1e-9, sst)
        bic = float(n * np.log(max(floor**2, mse)) + len(params) * np.log(n))
        entry: Dict[str, Any] = {
            "name": name,
            "params": {k: _round(v, 4) for k, v in params.items()},
            "rmse": _round(math.sqrt(mse), 4),
            "r2": _round(r2, 4),
            "bic": _round(bic, 2),
        }
        if spring_derived:
            entry["spring_derived"] = spring_derived
        models.append(entry)

    for name, deg in (("constant", 0), ("linear", 1), ("quadratic", 2)):
        c = np.polynomial.polynomial.polyfit(t, z, deg)
        names = ["offset", "velocity", "half_acceleration"][: deg + 1]
        add_model(name, dict(zip(names, c)), np.polynomial.polynomial.polyval(t, c))

    def fit_step(
        name: str,
        fn,
        extra_names: List[str],
        seeds: List[List[float]],
        low: List[float],
        high: List[float],
    ) -> None:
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
                    "omega": _round(omega, 4),
                    "zeta": _round(zeta, 4),
                    "swiftui_response": _round((2.0 * math.pi) / max(omega, 1e-4), 4),
                    "swiftui_damping_fraction": _round(zeta, 4),
                }
            elif name == "critical":
                omega = float(params["omega"])
                derived = {
                    "stiffness": _round(omega * omega, 2),
                    "damping": _round(2.0 * omega, 2),
                    "mass": 1.0,
                    "omega": _round(omega, 4),
                    "zeta": 1.0,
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
            {"offset": p[0], "amplitude": math.hypot(p[1], p[2]), "omega": p[3], "hz": p[3] / (2.0 * math.pi)},
            pred,
        )
    except Exception:
        pass

    models.sort(key=lambda m: m["bic"])
    return {
        "t0": _round(origin, 4),
        "duration_s": _round(span, 4),
        "amplitude": _round(float(np.ptp(z)), 4),
        "observations": n,
        "timestamps": [_round(float(v), 6) for v in t_raw],
        "active_timestamps": [_round(float(v), 6) for v in t],
        "models": models[:5],
    }


def select_best_curve(fits: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    """Amplitude-weighted quality selection across fitted channels (avoids 1px jitter beating 200px move)."""
    best_overall: Optional[Dict[str, Any]] = None
    best_score = -1.0
    spatial_fields = {"cx", "cy", "bbox_w", "bbox_h"}

    for field, fit in fits.items():
        models = fit.get("models") or []
        if not models:
            continue
        top = models[0]
        amp = float(fit.get("amplitude", 0.0))
        if amp < 0.5:
            continue
        r2 = max(0.0, float(top.get("r2", 0.0)))
        rmse = float(top.get("rmse", 0.0))
        nrmse = rmse / max(1.0, amp)

        if field in spatial_fields:
            chan_weight = 1.0 if amp >= 2.0 else 0.15
        else:
            chan_weight = 0.22

        model_mult = 0.1 if top["name"] == "constant" else 1.0
        score = chan_weight * model_mult * math.log1p(amp) * max(0.05, r2) / (0.05 + nrmse)
        if score > best_score:
            best_score = score
            best_overall = {
                "field": field,
                "model": top["name"],
                "rmse": top["rmse"],
                "r2": top.get("r2", 0.0),
                "amplitude": _round(amp, 3),
                "params": top["params"],
            }
            if top.get("spring_derived"):
                best_overall["spring_derived"] = top["spring_derived"]
    return best_overall


def measure_lens_warp(
    source_gray: np.ndarray,
    target_gray: np.ndarray,
    diag_dir: Path,
    roi_sx: float = 1.0,
    roi_sy: float = 1.0,
) -> Dict[str, Any]:
    src_f = source_gray.astype(np.float64)
    tgt_f = target_gray.astype(np.float64)
    vectors = patch_flow(tgt_f, src_f, diag_dir / "sampling.png")
    h, w = src_f.shape
    report: Dict[str, Any] = {"matches": len(vectors), "best": None, "models": [], "bevel_exponent": 1.6}
    if len(vectors) < 12:
        return report

    v = np.asarray(vectors, dtype=np.float64)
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
    scale_avg = 0.5 * (roi_sx + roi_sy)

    def field(p: List[float], xy: np.ndarray) -> np.ndarray:
        tx, ty, s, r, k = list(p) + [0.0] * (5 - len(p))
        d2 = (xy**2).sum(axis=-1, keepdims=True) / radius_norm
        return np.array([tx, ty]) + (s + r * d2) * xy + k * np.stack([-xy[..., 1], xy[..., 0]], axis=-1)

    raw_models: List[Tuple[List[float], Dict[str, Any]]] = []
    for count in (2, 3, 4, 5):
        init = [*np.median(offsets[train], axis=0).tolist(), *([0.0] * (count - 2))]
        sol = least_squares(
            lambda p: (field(p, points[train]) - offsets[train]).ravel(),
            init,
            loss="cauchy",
            f_scale=0.6,
        )
        if not sol.success or np.linalg.matrix_rank(sol.jac) < count:
            continue
        errs = np.linalg.norm(field(sol.x.tolist(), points[val_mask]) - offsets[val_mask], axis=1)
        sorted_errs = np.sort(errs)
        keep_n = max(4, int(math.ceil(len(sorted_errs) * 0.85)))
        robust_rmse = float(np.sqrt(np.mean(sorted_errs[:keep_n] ** 2)))
        params_scaled: Dict[str, float] = {}
        for k, val in zip(names, sol.x.tolist()):
            if k == "tx":
                params_scaled[k] = _round(val * roi_sx, 4)
            elif k == "ty":
                params_scaled[k] = _round(val * roi_sy, 4)
            else:
                params_scaled[k] = _round(val, 4)
        entry = {
            "params": params_scaled,
            "rmse_px": _round(robust_rmse * scale_avg, 4),
            "median_err_px": _round(float(np.median(errs)) * scale_avg, 4),
        }
        report["models"].append(entry)
        raw_models.append((sol.x.tolist(), entry))

    if not report["models"]:
        return report

    min_err = min(m["rmse_px"] for m in report["models"])
    best_raw, best = next((raw_p, m) for raw_p, m in raw_models if m["rmse_px"] <= min_err + 0.1 * scale_avg)
    report["best"] = best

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
    xy = np.stack([xx, yy], axis=-1).astype(np.float64)
    uv = xy + field(best_raw, xy - center)
    fitted = ndimage.map_coordinates(src_f, [uv[..., 1], uv[..., 0]], order=1, mode="nearest")
    valid = np.all((uv >= 0) & (uv <= [w - 1, h - 1]), axis=-1)
    if valid.any():
        report["valid_fraction"] = _round(float(valid.mean()), 4)
        report["before_mae"] = _round(float(np.abs(tgt_f - src_f)[valid].mean()), 3)
        report["after_mae"] = _round(float(np.abs(tgt_f - fitted)[valid].mean()), 3)
    save_heatmap(np.abs(tgt_f - fitted) * valid, diag_dir / "residual.png")
    Image.fromarray(np.clip(fitted, 0, 255).astype(np.uint8)).save(diag_dir / "predicted.png")
    return report


def subpixel_channel_shift(ch_a: np.ndarray, ch_b: np.ndarray, max_lag: int = 8) -> float:
    a = ch_a.astype(np.float64) - float(ch_a.mean())
    b = ch_b.astype(np.float64) - float(ch_b.mean())
    if float(a.std()) < 2.0 or float(b.std()) < 2.0:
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


def measure_glass_rim_metrics(frame_rgb: np.ndarray) -> Dict[str, Any]:
    """Measure radial rim-highlight radius/width from radial luma profile (general, non-fixture-specific)."""
    h, w, _ = frame_rgb.shape
    max_r = min(h, w) / 2.0
    if max_r < 8.0:
        return {"confident": False, "rim_radius_px": None, "rim_width_px": None, "prominence": 0.0}
    luma = rgb_to_gray_f32(frame_rgb)
    yy, xx = np.indices((h, w), dtype=np.float32)
    cx = (w - 1) / 2.0
    cy = (h - 1) / 2.0
    rr = np.hypot(xx - cx, yy - cy) / max_r
    nb = 48
    bins = np.clip((rr * nb).astype(np.int32), 0, nb - 1)
    sums = np.bincount(bins.ravel(), weights=luma.ravel(), minlength=nb)
    counts = np.bincount(bins.ravel(), minlength=nb)
    prof = sums / np.maximum(counts, 1)
    lo = int(0.35 * nb)
    hi = max(lo + 4, int(0.985 * nb))
    ref_lo, ref_hi = int(0.15 * nb), int(0.62 * nb)
    baseline = float(np.median(prof[ref_lo:ref_hi])) if ref_hi > ref_lo else float(np.median(prof))
    seg = prof[lo:hi]
    peak_idx = int(np.argmax(seg)) + lo
    peak_val = float(prof[peak_idx])
    prominence = peak_val - baseline
    out: Dict[str, Any] = {
        "confident": False,
        "rim_radius_px": _round((peak_idx + 0.5) * (max_r / nb), 2),
        "rim_width_px": None,
        "prominence": _round(prominence, 2),
    }
    if prominence < max(12.0, 0.10 * baseline) or peak_idx >= nb - 2:
        return out
    half = baseline + 0.5 * prominence
    l = peak_idx
    while l > 0 and float(prof[l - 1]) >= half:
        l -= 1
    r_idx = peak_idx
    while r_idx < nb - 1 and float(prof[r_idx + 1]) >= half:
        r_idx += 1
    width_bins = max(1, r_idx - l + 1)
    out["confident"] = True
    out["rim_width_px"] = _round(width_bins * (max_r / nb), 2)
    return out


def estimate_temporal_frequency_hz(times: Sequence[float], values: Sequence[float]) -> Optional[float]:
    """Lomb-Scargle temporal oscillation frequency (Hz) for non-periodic carrier / VFR clips."""
    t = np.asarray(times, dtype=np.float64)
    z = np.asarray(values, dtype=np.float64)
    if t.size != z.size or t.size < 8:
        return None
    mask = np.isfinite(t) & np.isfinite(z)
    t, z = t[mask], z[mask]
    if t.size < 8 or float(t[-1] - t[0]) < 0.08:
        return None
    order = np.argsort(t)
    t, z = t[order], z[order]
    try:
        trend = np.polyfit(t, z, 1)
        resid = z - np.polyval(trend, t)
    except Exception:
        resid = z - float(z.mean())
    if float(np.ptp(resid)) < 0.3:
        return None
    span = float(t[-1] - t[0])
    hz_max = min(12.0, max(0.5, 0.5 * max(1, t.size - 1) / max(span, 1e-3)))
    hz_grid = np.linspace(0.2, hz_max, 600)
    try:
        power = lombscargle(t, resid - float(resid.mean()), 2.0 * math.pi * hz_grid)
    except Exception:
        return None
    if not np.all(np.isfinite(power)) or float(np.max(power)) <= 0:
        return None
    hz = float(hz_grid[int(np.argmax(power))])
    # Validate with sinusoid fit R2 so weak/noisy luma trends are not reported as real flow.
    try:
        w = 2.0 * math.pi * hz
        basis = np.column_stack([np.ones_like(t), np.cos(w * t), np.sin(w * t)])
        coef, *_ = np.linalg.lstsq(basis, z, rcond=None)
        pred = basis @ coef
        ss_tot = float(np.sum((z - float(z.mean())) ** 2))
        ss_res = float(np.sum((z - pred) ** 2))
        r2 = 1.0 - ss_res / max(ss_tot, 1e-9)
    except Exception:
        r2 = 0.0
    if r2 < 0.55:
        return None
    return _round(hz, 4)


def analyze_optical_material(
    frame_rgb: np.ndarray,
    fft_peaks: List[Dict[str, float]],
    phase_fit: Optional[Dict[str, float]],
    warp_report: Optional[Dict[str, Any]],
    flow_report: Optional[Dict[str, Any]],
    fg_mask: Optional[np.ndarray] = None,
    has_distinct_foreground: bool = False,
    roi_sx: float = 1.0,
    roi_sy: float = 1.0,
    temporal_flow_hz: Optional[float] = None,
) -> Dict[str, Any]:
    """Optical & material inversion, foreground-masked when a distinct moving foreground exists."""
    scale_avg = 0.5 * (roi_sx + roi_sy)
    h, w, _ = frame_rgb.shape
    use_fg = bool(has_distinct_foreground and fg_mask is not None and int(fg_mask.sum()) >= 36)

    if use_fg:
        assert fg_mask is not None
        ys, xs = np.where(fg_mask)
        pad = 6
        y0, y1 = max(0, int(ys.min()) - pad), min(h, int(ys.max()) + pad + 1)
        x0, x1 = max(0, int(xs.min()) - pad), min(w, int(xs.max()) + pad + 1)
        sub_rgb = frame_rgb[y0:y1, x0:x1]
        sub_mask = fg_mask[y0:y1, x0:x1]
        # Recompute foreground FFT when analyzing a localized moving object.
        fg_fft = fft_spectrum(rgb_to_gray_f32(sub_rgb), roi_sx=roi_sx, roi_sy=roi_sy)
        effective_fft = fg_fft if fg_fft else fft_peaks
    else:
        sub_rgb = frame_rgb
        sub_mask = None
        effective_fft = fft_peaks

    rgb = sub_rgb.astype(np.float32)
    r_ch, g_ch, b_ch = rgb[..., 0], rgb[..., 1], rgb[..., 2]
    luma = 0.2126 * r_ch + 0.7152 * g_ch + 0.0722 * b_ch
    rim_metrics = measure_glass_rim_metrics(frame_rgb) if not use_fg else measure_glass_rim_metrics(sub_rgb)

    gx = ndimage.sobel(luma, axis=1)
    gy = ndimage.sobel(luma, axis=0)
    grad = np.hypot(gx, gy)
    edge_thresh = float(np.percentile(grad, 88))
    rim_mask = grad >= max(10.0, edge_thresh)

    rim_r = r_ch * rim_mask
    rim_g = g_ch * rim_mask
    rim_b = b_ch * rim_mask
    rg_px = max(subpixel_channel_shift(rim_g, rim_r), subpixel_channel_shift(g_ch, r_ch)) * scale_avg
    bg_px = max(subpixel_channel_shift(rim_g, rim_b), subpixel_channel_shift(g_ch, b_ch)) * scale_avg
    dispersion_px = max(rg_px, bg_px)

    rim_chroma = float(np.mean(np.abs(r_ch[rim_mask] - b_ch[rim_mask]))) if rim_mask.any() else 0.0

    # Compute surface contrast/dark/specular stats inside foreground pixels when foreground-masked,
    # so a bright UI pill over a dark stage is NOT falsely flagged as liquid-metal!
    stat_luma = luma[sub_mask] if (sub_mask is not None and int(sub_mask.sum()) >= 16) else luma
    stat_r = r_ch[sub_mask] if (sub_mask is not None and int(sub_mask.sum()) >= 16) else r_ch
    stat_g = g_ch[sub_mask] if (sub_mask is not None and int(sub_mask.sum()) >= 16) else g_ch
    stat_b = b_ch[sub_mask] if (sub_mask is not None and int(sub_mask.sum()) >= 16) else b_ch

    interior_median = float(np.median(stat_luma)) or 1.0
    rim_p99 = float(np.percentile(luma[rim_mask], 99)) if rim_mask.any() else float(np.percentile(stat_luma, 99))
    rim_specular_ratio = rim_p99 / max(10.0, interior_median)

    p5, p95 = float(np.percentile(stat_luma, 5)), float(np.percentile(stat_luma, 95))
    contrast = p95 - p5
    dark_band_frac = float(np.mean(stat_luma < 42.0))
    specular_peak_frac = float(np.mean(stat_luma > 215.0))

    bright_gx = gx[luma > 160.0]
    bright_gy = gy[luma > 160.0]
    key_angle = 0.72
    if len(bright_gx) > 20:
        key_angle = float(
            0.5
            * math.atan2(
                2.0 * float(np.mean(bright_gx * bright_gy)),
                float(np.mean(bright_gx**2 - bright_gy**2)) + 1e-6,
            )
        )

    cmax = np.maximum(np.maximum(stat_r, stat_g), stat_b)
    cmin = np.minimum(np.minimum(stat_r, stat_g), stat_b)
    sat = np.where(cmax > 1.0, (cmax - cmin) / np.maximum(cmax, 1.0), 0.0)
    bright_mask = stat_luma > 100.0
    sat_mean = float(np.mean(sat[bright_mask])) if bright_mask.any() else float(np.mean(sat))
    sat_mask = sat > 0.22
    hue_spread = 0.0
    if int(sat_mask.sum()) > 30:
        rr, gg, bb = stat_r[sat_mask], stat_g[sat_mask], stat_b[sat_mask]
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

    # For full-frame surfaces keep 4 k-means colors; for distinct foreground extract measured unique colors.
    palette = extract_palette_kmeans(
        frame_rgb,
        k=4,
        mask=None,
        dedupe_dist=14.0 if use_fg else 0.0,
    )
    fg_palette = extract_palette_kmeans(sub_rgb, k=4, mask=sub_mask, dedupe_dist=14.0) if use_fg else palette

    has_lens_warp = bool(
        warp_report
        and warp_report.get("best")
        and abs(warp_report["best"]["params"].get("radial", 0.0)) > 0.015
        and warp_report.get("after_mae", 999) < warp_report.get("before_mae", 0) * 0.9
    )

    curl_mean = float((flow_report or {}).get("curl_mean", 0.0))
    tilt_score = float((flow_report or {}).get("tilt_score", 0.0))

    material_hint = "interactive-ui"
    if has_lens_warp or (dispersion_px >= 0.65 and rim_chroma > 18.0 and not (use_fg and contrast < 20.0)):
        material_hint = "liquid-glass"
    elif (not use_fg or (phase_fit and phase_fit.get("rms_rad", 9.0) < 0.35)) and contrast >= 145.0 and dark_band_frac >= 0.12 and specular_peak_frac >= 0.03:
        material_hint = "liquid-metal-iridescent" if iridescence_score >= 0.18 else "liquid-metal"
    elif not use_fg and curl_mean > 0.35 and sat_mean > 0.25:
        material_hint = "fluid-sim"
    elif not use_fg and iridescence_score >= 0.22 and tilt_score > 0.45:
        material_hint = "holo-card-3d"
    elif not use_fg and effective_fft and phase_fit and phase_fit.get("rms_rad", 9.0) < 0.35:
        material_hint = "shader-surface"
    elif not use_fg and sat_mean > 0.35 and hue_spread > 0.25 and contrast < 145.0:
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
        "foreground_masked": use_fg,
        "palette": palette,
        "foreground_palette": fg_palette,
        "glass": {
            "chromatic_dispersion_px": _round(dispersion_px, 3),
            "rg_shift_px": _round(rg_px, 3),
            "bg_shift_px": _round(bg_px, 3),
            "rim_rb_divergence": _round(rim_chroma, 2),
            "rim_specular_ratio": _round(rim_specular_ratio, 3),
            "edge_sharpness": _round(float(np.percentile(grad, 95)), 2),
            "lens_warp_detected": has_lens_warp,
            "bevel_exponent": (warp_report or {}).get("bevel_exponent", 1.6),
            "radial_coefficient": _round(abs(float((warp_report or {}).get("best", {}).get("params", {}).get("radial", 0.0))) if warp_report and warp_report.get("best") else 0.0, 4),
            "rim_radius_px": rim_metrics.get("rim_radius_px"),
            "rim_width_px": rim_metrics.get("rim_width_px") if rim_metrics.get("confident") else None,
            "rim_prominence": rim_metrics.get("prominence"),
        },
        "metal": {
            "contrast_p95_p5": _round(contrast, 2),
            "luma_std": _round(float(stat_luma.std()), 2),
            "dark_band_fraction": _round(dark_band_frac, 4),
            "specular_peak_fraction": _round(specular_peak_frac, 4),
            "iridescence_score": _round(iridescence_score, 4),
            "key_angle_rad": _round(key_angle, 3),
            "dominant_fft_peaks": effective_fft[:4],
            "flow_speed_hz": phase_fit["hz"] if phase_fit else temporal_flow_hz,
            "flow_speed_source": "phase_carrier" if phase_fit else ("temporal_luma" if temporal_flow_hz is not None else None),
            "temporal_flow_hz": temporal_flow_hz,
        },
        "recommended_references": refs,
    }


def build_props_for_archetype(
    archetype: str,
    stiffness: float,
    damping: float,
    duration_s: float,
    loop: bool,
    optics: Dict[str, Any],
    geom_r: float,
    tilt_deg: float,
) -> List[Dict[str, Any]]:
    """Archetype-appropriate typed prop descriptors (fixes v2 bug giving kinetic-dom liquid-metal props)."""
    if archetype == "kinetic-dom":
        return [
            {"name": "stiffness", "type": "number", "defaultValue": _round(stiffness, 1), "min": 20, "max": 1200, "step": 5, "description": "Spring stiffness constant"},
            {"name": "damping", "type": "number", "defaultValue": _round(damping, 1), "min": 1, "max": 120, "step": 0.5, "description": "Spring damping coefficient"},
            {"name": "duration", "type": "number", "defaultValue": _round(duration_s, 3), "min": 0.05, "max": 5.0, "step": 0.05, "description": "Motion duration in seconds"},
            {"name": "loop", "type": "boolean", "defaultValue": bool(loop), "description": "Loop the motion playback"},
            {"name": "playing", "type": "boolean", "defaultValue": True, "description": "Play or pause animation"},
            {"name": "reducedMotion", "type": "boolean", "defaultValue": False, "description": "Respect prefers-reduced-motion"},
        ]
    if archetype == "liquid-glass":
        return [
            {"name": "refraction", "type": "number", "defaultValue": optics["refraction"], "min": 0.0, "max": 0.25, "step": 0.005, "description": "Lens refraction strength"},
            {"name": "dispersion", "type": "number", "defaultValue": optics["dispersion"], "min": 0.0, "max": 0.6, "step": 0.01, "description": "Chromatic RGB dispersion"},
            {"name": "bevelExponent", "type": "number", "defaultValue": optics["bevelExponent"], "min": 0.5, "max": 4.0, "step": 0.1, "description": "Bevel dome profile exponent"},
            {"name": "radius", "type": "number", "defaultValue": _round(geom_r, 1), "min": 0, "max": 120, "step": 1, "description": "Corner radius in px"},
            {"name": "interactive", "type": "boolean", "defaultValue": True, "description": "Enable pointer reactivity"},
        ]
    if archetype == "liquid-metal":
        return [
            {"name": "metalness", "type": "number", "defaultValue": optics["metalness"], "min": 0.0, "max": 1.5, "step": 0.05, "description": "Metallic reflection intensity"},
            {"name": "iridescence", "type": "number", "defaultValue": optics["iridescence"], "min": 0.0, "max": 1.0, "step": 0.05, "description": "Thin-film iridescence amount"},
            {"name": "speed", "type": "number", "defaultValue": optics["speed"], "min": 0.0, "max": 4.0, "step": 0.1, "description": "Wave flow speed"},
            {"name": "rippleScale", "type": "number", "defaultValue": optics["rippleScale"], "min": 0.5, "max": 20.0, "step": 0.25, "description": "Spatial ripple frequency scale"},
            {"name": "contrast", "type": "number", "defaultValue": optics["contrast"], "min": 0.5, "max": 2.0, "step": 0.05, "description": "Chrome reflection contrast"},
            {"name": "interactive", "type": "boolean", "defaultValue": True, "description": "Enable pointer reactivity"},
        ]
    if archetype == "fluid-sim":
        return [
            {"name": "speed", "type": "number", "defaultValue": optics["speed"], "min": 0.0, "max": 4.0, "step": 0.1, "description": "Fluid advection speed"},
            {"name": "curl", "type": "number", "defaultValue": optics["curl"], "min": 0.1, "max": 4.0, "step": 0.1, "description": "Vorticity / curl strength"},
            {"name": "viscosity", "type": "number", "defaultValue": optics["viscosity"], "min": 0.1, "max": 10.0, "step": 0.2, "description": "Fluid viscosity"},
            {"name": "interactive", "type": "boolean", "defaultValue": True, "description": "Enable pointer splats"},
        ]
    if archetype == "aurora-mesh":
        return [
            {"name": "speed", "type": "number", "defaultValue": optics["speed"], "min": 0.0, "max": 4.0, "step": 0.1, "description": "Mesh drift speed"},
            {"name": "bloom", "type": "number", "defaultValue": optics["bloom"], "min": 0.0, "max": 1.5, "step": 0.05, "description": "Glow / bloom intensity"},
            {"name": "grain", "type": "number", "defaultValue": optics["grain"], "min": 0.0, "max": 0.2, "step": 0.01, "description": "Film grain amount"},
            {"name": "interactive", "type": "boolean", "defaultValue": True, "description": "Enable pointer reactivity"},
        ]
    if archetype == "holo-card-3d":
        return [
            {"name": "tiltDegrees", "type": "number", "defaultValue": _round(tilt_deg, 1), "min": 0, "max": 35, "step": 1, "description": "Maximum 3D tilt angle"},
            {"name": "iridescence", "type": "number", "defaultValue": optics["iridescence"], "min": 0.0, "max": 1.0, "step": 0.05, "description": "Holographic foil intensity"},
            {"name": "glitter", "type": "number", "defaultValue": optics["glitter"], "min": 0.0, "max": 1.5, "step": 0.05, "description": "Sparkle / glitter amount"},
            {"name": "radius", "type": "number", "defaultValue": _round(geom_r, 1), "min": 0, "max": 60, "step": 1, "description": "Card corner radius"},
            {"name": "interactive", "type": "boolean", "defaultValue": True, "description": "Enable pointer tilt"},
        ]
    return [
        {"name": "speed", "type": "number", "defaultValue": optics["speed"], "min": 0.0, "max": 4.0, "step": 0.1, "description": "Animation speed"},
        {"name": "interactive", "type": "boolean", "defaultValue": True, "description": "Enable pointer reactivity"},
    ]


def build_video_ir(
    source: Path,
    scene: Dict[str, Any],
    rw: int,
    rh: int,
    bg_hex: str,
    material: Dict[str, Any],
    curves: Dict[str, Any],
    warp: Optional[Dict[str, Any]],
    layers: Dict[str, Any],
    phases: List[Dict[str, Any]],
    trajectories: List[Dict[str, Any]],
    has_distinct_foreground: bool,
    is_loop: bool,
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
    is_dom_motion = archetype == "kinetic-dom"

    contour = layers.get("squircle_fit") or {}
    primary_traj = trajectories[0] if trajectories else None

    if has_distinct_foreground and primary_traj is not None:
        geom_w = max(8, int(round(primary_traj["width"])))
        geom_h = max(8, int(round(primary_traj["height"])))
        geom_r = float(primary_traj["borderRadius"])
        squircle_n = float(contour.get("squircle_n", 2.0))
        geom_prov = "measured"
    elif has_distinct_foreground and contour:
        geom_w = max(8, int(round(contour.get("width", rw))))
        geom_h = max(8, int(round(contour.get("height", rh))))
        geom_r = float(contour.get("radius", min(28.0, min(geom_w, geom_h) * 0.16)))
        squircle_n = float(contour.get("squircle_n", 2.0))
        geom_prov = "measured"
    else:
        geom_w = int(rw)
        geom_h = int(rh)
        geom_r = float(contour.get("radius", min(28.0, min(geom_w, geom_h) * 0.16))) if (contour and archetype == "liquid-glass") else 0.0
        squircle_n = float(contour.get("squircle_n", 2.0)) if (contour and archetype == "liquid-glass") else 2.0
        geom_prov = "measured"

    radial = abs(float((warp or {}).get("best", {}).get("params", {}).get("radial", 0.0))) if warp and warp.get("best") else 0.0
    disp_px = float(material["glass"]["chromatic_dispersion_px"])
    fft0 = material["metal"]["dominant_fft_peaks"][0] if material["metal"]["dominant_fft_peaks"] else None
    ripple_scale = (
        _round(max(0.5, min(20.0, min(rw, rh) / max(4.0, float(fft0["pitch_px"])))), 3)
        if fft0
        else 4.5
    )
    flow_hz = float(material["metal"]["flow_speed_hz"] or 0.0)
    if abs(flow_hz) > 0.05:
        if archetype == "liquid-metal":
            # Kernel advances wave phase at 0.55 * uSpeed (measured temporal frequency Hz).
            speed = _round(max(0.2, min(4.0, abs(flow_hz) / 0.55)), 3)
        else:
            speed = _round(max(0.2, min(4.0, abs(flow_hz) * 1.15)), 3)
    else:
        speed = 1.0
    irid_score = float(material["metal"]["iridescence_score"])
    glass_rim_width = material["glass"].get("rim_width_px")
    if archetype == "liquid-glass" and glass_rim_width is not None and float(glass_rim_width) >= 2.0:
        bevel_width = _round(max(4.0, min(float(glass_rim_width), min(geom_w, geom_h) * 0.30)), 1)
        bevel_measured = True
    else:
        bevel_width = _round(min(26.0, min(geom_w, geom_h) * 0.14), 1)
        bevel_measured = False
    measured_palette = list(material.get("palette") or [])
    tint_measured = np.array([1.0, 1.0, 1.0], dtype=np.float32)
    for pal_hex in reversed(measured_palette):
        pal_rgb = hex_to_rgb(pal_hex)
        if pal_rgb is not None and float(pal_rgb.max()) > 8.0:
            tint_measured = np.clip(pal_rgb / float(pal_rgb.max()), 0.72, 1.0)
            break
    tint_tuple = [round(float(v), 3) for v in tint_measured]

    # Extract best spring/bezier kinematics.
    best = curves.get("best_overall") or {}
    top_model = best.get("model", "static")
    stiffness, damping, bezier = 260.0, 22.0, [0.22, 1.0, 0.36, 1.0]
    duration_s = float(scene.get("duration_s", 0.45)) or 0.45
    zeta_val: Optional[float] = None
    omega_val: Optional[float] = None
    r2_val: Optional[float] = None
    rmse_px_val: Optional[float] = None
    has_spring_fit = False
    has_bezier_fit = False

    field = best.get("field")
    if field and field in curves.get("fits", {}):
        fit_obj = curves["fits"][field]
        duration_s = float(fit_obj.get("duration_s", duration_s))
        m0 = fit_obj["models"][0]
        r2_val = m0.get("r2")
        rmse_px_val = m0.get("rmse")
        if m0.get("spring_derived"):
            sd = m0["spring_derived"]
            stiffness = float(sd["stiffness"])
            damping = float(sd["damping"])
            zeta_val = float(sd.get("zeta", sd.get("swiftui_damping_fraction", 0.0)))
            omega_val = float(sd.get("omega", math.sqrt(max(0.0, stiffness))))
            has_spring_fit = True
        elif m0["name"] == "cubic_bezier":
            mp = m0["params"]
            bezier = [
                _round(mp.get("x1", 0.25), 3),
                _round(mp.get("y1", 0.1), 3),
                _round(mp.get("x2", 0.25), 3),
                _round(mp.get("y2", 1.0), 3),
            ]
            has_bezier_fit = True

    render_mode = "dom" if is_dom_motion else "webgl2"
    strategy_primary = "dom-motion" if is_dom_motion else "webgl-shader"

    # Estimate reconstruction confidence & limitations honestly.
    limitations: List[str] = []
    if is_dom_motion:
        if r2_val is not None and r2_val >= 0.92 and trajectories:
            confidence = 0.9
            rationale = f"Detected {len(trajectories)} tracked foreground object(s) on clean stage with {top_model} fit (R2={r2_val}, RMSE={rmse_px_val}px)."
        elif trajectories:
            confidence = 0.72
            rationale = f"Detected {len(trajectories)} tracked foreground object(s) with sampled keyframe trajectories."
            limitations.append("Motion may combine multiple impulses or easing curves; keyframe fallback emitted.")
        else:
            confidence = 0.5
            rationale = "Video shows non-shader UI motion without a strong single-object track."
            limitations.append("Weak foreground separation; agent refinement recommended for complex DOM layout/text.")
    elif archetype == "liquid-glass":
        has_warp = bool(material["glass"]["lens_warp_detected"])
        confidence = 0.88 if has_warp else 0.72
        rationale = (
            f"Measured radial lens warp (radial={_round(radial, 3)}, bevelExp={material['glass']['bevel_exponent']}) "
            f"and chromatic dispersion ({disp_px}px)."
        )
        if not has_warp:
            limitations.append("No reference unwarped frame available for direct lens warp inversion.")
    elif archetype == "liquid-metal":
        has_fft = bool(fft0 and abs(flow_hz) > 0.05)
        confidence = 0.9 if has_fft else 0.76
        rationale = (
            f"Measured high-contrast chrome bands (contrast={material['metal']['contrast_p95_p5']}, "
            f"pitch={fft0['pitch_px'] if fft0 else 'n/a'}px, flow={flow_hz}Hz)."
        )
    else:
        confidence = 0.7
        rationale = f"Optical flow and color statistics indicate {archetype} shader surface."
        limitations.append("Video-only shader surface; run autotune.mjs to refine optical parameters.")

    clean_stem = "".join(w.capitalize() for w in source.stem.replace("-", "_").split("_") if w) or "VideoComponent"
    if clean_stem[0].isdigit():
        clean_stem = "U" + clean_stem

    # Measured palette only — NEVER pad with fake neon colors.
    accent_color = primary_traj["color"] if primary_traj else (measured_palette[-1] if measured_palette else "#38bdf8")
    bg_is_dark = hex_luma(bg_hex) < 128.0
    text_color = "#f8fafc" if bg_is_dark else "#0f172a"
    muted_text_color = "#94a3b8" if bg_is_dark else "#475569"

    if is_dom_motion:
        refraction_val = 0.0
    elif radial > 0.01:
        refraction_val = _round(max(0.015, min(0.18, radial * 0.65)), 4)
    else:
        refraction_val = 0.045
    if is_dom_motion:
        dispersion_val = 0.0
    elif disp_px > 0.2 and refraction_val > 0.02:
        dispersion_val = _round(
            max(0.04, min(0.45, (disp_px / max(1.0, float(rw))) / (2.0 * refraction_val))),
            4,
        )
    else:
        dispersion_val = 0.16 if not is_dom_motion else 0.0
    optics_doc: Dict[str, Any] = {
        "renderMode": render_mode,
        "refraction": refraction_val,
        "dispersion": dispersion_val,
        "bevelExponent": 1.0 if is_dom_motion else float(material["glass"].get("bevel_exponent", 1.6)),
        "fresnelPower": 1.0 if is_dom_motion else 3.0,
        "rimIntensity": 0.0 if is_dom_motion else _round(max(0.2, min(1.2, float(material["glass"]["rim_specular_ratio"]) * 0.25)), 3),
        "tint": [1.0, 1.0, 1.0] if is_dom_motion else tint_tuple,
        "metalness": 0.0 if is_dom_motion else (1.0 if archetype == "liquid-metal" else 0.2),
        "iridescence": 0.0 if is_dom_motion else _round(min(0.9, irid_score * 2.4) if irid_score >= 0.15 else 0.0, 3),
        "rippleScale": 0.0 if is_dom_motion else ripple_scale,
        "speed": 0.0 if is_dom_motion else speed,
        "darkHorizon": 0.0 if is_dom_motion else _round(min(0.95, max(0.4, float(material["metal"]["dark_band_fraction"]) * 1.5 + 0.30)), 3),
        "keyAngle": float(material["metal"].get("key_angle_rad", 0.72)),
        "keySharpness": 7.5,
        "contrast": _round(max(0.7, min(1.8, float(material["metal"]["contrast_p95_p5"]) / 180.0)), 3) if not is_dom_motion else 1.0,
        "bloom": 0.0 if is_dom_motion else 0.22,
        "grain": 0.0 if is_dom_motion else 0.03,
        "glitter": 0.0 if is_dom_motion else 0.35,
        "curl": _round(max(0.5, min(3.0, float((layers.get("optical_flow") or {}).get("curl_mean", 0.4)) * 2.5 + 0.8)), 3) if not is_dom_motion else 0.0,
        "viscosity": 3.5 if archetype == "fluid-sim" else 0.0,
        "palette": measured_palette,
        "svgDisplacementScale": 0.0 if is_dom_motion else _round(max(12.0, min(60.0, radial * 180.0 if radial > 0.01 else 28.0)), 1),
        "rimRadiusPx": material["glass"].get("rim_radius_px"),
        "rimWidthPx": material["glass"].get("rim_width_px"),
        "radialCoefficient": _round(radial, 4),
    }

    tilt_deg = _round(min(18.0, float((layers.get("optical_flow") or {}).get("tilt_score", 0.0)) * 12.0 + 6.0), 1) if not is_dom_motion else 0.0

    # Build structure.nodes from detected foreground trajectories.
    structure_nodes: List[Dict[str, Any]] = []
    for tr in trajectories:
        structure_nodes.append(
            {
                "id": tr["id"],
                "tag": "div",
                "role": None,
                "text": "",
                "rect": {
                    "x": tr["startX"],
                    "y": tr["startY"],
                    "w": tr["width"],
                    "h": tr["height"],
                },
                "styles": {
                    "position": "absolute",
                    "backgroundColor": tr["color"],
                    "borderRadius": f"{tr['borderRadius']}px",
                    "width": f"{tr['width']}px",
                    "height": f"{tr['height']}px",
                },
            }
        )

    provenance: Dict[str, str] = {
        "source.fps": "measured",
        "source.frameCount": "measured",
        "source.durationSec": "measured",
        "geometry.stageWidth": "measured",
        "geometry.stageHeight": "measured",
        "geometry.width": geom_prov,
        "geometry.height": geom_prov,
        "geometry.radius": "measured" if (has_distinct_foreground and (primary_traj or contour)) else "default",
        "geometry.squircleN": "measured" if contour else "default",
        "optics.palette": "measured" if measured_palette else "default",
        "optics.refraction": "measured" if material["glass"]["lens_warp_detected"] else "default",
        "optics.dispersion": "measured" if disp_px > 0.2 else "default",
        "optics.bevelExponent": "measured" if (warp and warp.get("best")) else "default",
        "optics.bevelWidth": "measured" if bevel_measured else "default",
        "optics.rippleScale": "measured" if fft0 else "default",
        "optics.speed": "measured" if abs(flow_hz) > 0.05 else "default",
        "optics.contrast": "measured",
        "kinematics.motionType": "measured" if best else "default",
        "kinematics.stiffness": "measured" if has_spring_fit else "default",
        "kinematics.damping": "measured" if has_spring_fit else "default",
        "kinematics.bezier": "measured" if has_bezier_fit else "default",
        "kinematics.durationS": "measured",
        "kinematics.loop": "inferred",
        "kinematics.trajectories": "measured" if trajectories else "default",
        "domSlots.background": "measured",
        "domSlots.accentColor": "measured" if primary_traj else "inferred",
    }

    return {
        "version": "3.0",
        "name": clean_stem,
        "source": {
            "kind": "video",
            "ref": str(source),
            "selector": None,
            "fps": scene.get("fps_est"),
            "frameCount": scene.get("source_frame_count", len(scene.get("frames", []))),
            "durationSec": scene.get("duration_s", 0.0),
        },
        "strategy": {
            "primary": strategy_primary,
            "renderMode": render_mode,
            "confidence": _round(confidence, 2),
            "rationale": rationale,
            "requiresAgentRefinement": bool(confidence < 0.7 or len(limitations) > 0),
            "limitations": limitations,
        },
        "archetype": archetype,
        "provenance": provenance,
        "geometry": {
            "width": int(rw),
            "height": int(rh),
            "radius": _round(geom_r, 1),
            "borderRadiusCss": f"{_round(geom_r, 1)}px",
            "squircleN": _round(squircle_n, 2),
            "bevelWidth": bevel_width,
            "aspect": _round(rw / max(1, rh), 3),
            "metaball": False,
            "objectWidth": max(8, geom_w),
            "objectHeight": max(8, geom_h),
            "stageWidth": int(rw),
            "stageHeight": int(rh),
        },
        "structure": {
            "rootTag": "div",
            "role": None,
            "ariaLabel": None,
            "background": bg_hex,
            "layout": {
                "display": "block",
                "flexDirection": "row",
                "alignItems": "center",
                "justifyContent": "center",
                "gap": "0px",
                "padding": "0px",
                "gridTemplateColumns": "none",
                "position": "relative",
            },
            "controls": [],
            "nodes": structure_nodes,
            "states": {},
            "svgFilters": [],
        },
        "optics": optics_doc,
        "kinematics": {
            "motionType": top_model,
            "stiffness": _round(stiffness, 2),
            "damping": _round(damping, 2),
            "mass": 1.0,
            "zeta": _round(zeta_val, 4) if zeta_val is not None else None,
            "omega": _round(omega_val, 4) if omega_val is not None else None,
            "bezier": bezier,
            "durationS": _round(duration_s, 3),
            "r2": _round(r2_val, 4) if r2_val is not None else None,
            "rmsePx": _round(rmse_px_val, 4) if rmse_px_val is not None else None,
            "flowHz": _round(flow_hz, 3),
            "pointerReactive": not is_dom_motion,
            "draggable": False,
            "tiltDegrees": tilt_deg,
            "magnetStrength": 0.0 if is_dom_motion else 0.25,
            "loop": bool(is_loop),
            "phases": phases,
            "trajectories": trajectories,
            "cssAnimations": [],
        },
        "passes": [
            {
                "id": "main",
                "kind": "dom-motion" if is_dom_motion else "archetype",
                "fragmentFile": None,
                "vertexFile": None,
                "inputs": [],
                "output": "screen",
            }
        ],
        "uniforms": {}
        if is_dom_motion
        else {
            "uTime": {"binding": "clock", "rate": 1.0},
            "uPointer": {
                "binding": "pointer_spring",
                "stiffness": _round(stiffness, 1),
                "damping": _round(damping, 1),
            },
        },
        "domSlots": {
            "title": "",
            "subtitle": "",
            "background": bg_hex,
            "surfaceBg": accent_color if is_dom_motion else "rgba(255,255,255,0.08)",
            "textColor": text_color,
            "mutedTextColor": muted_text_color,
            "accentColor": accent_color,
            "fontFamily": "Inter, system-ui, -apple-system, sans-serif",
            "fontSize": "14px",
            "fontWeight": "500",
            "border": "none" if is_dom_motion else "1px solid rgba(255,255,255,0.16)",
            "boxShadow": "none" if is_dom_motion else "0 18px 50px rgba(0,0,0,0.35)",
            "elements": [
                {
                    "id": tr["id"],
                    "label": tr["label"],
                    "shape": tr["shape"],
                    "color": tr["color"],
                    "rect": {"x": tr["startX"], "y": tr["startY"], "w": tr["width"], "h": tr["height"]},
                }
                for tr in trajectories
            ],
        },
        "props": build_props_for_archetype(
            archetype,
            stiffness=stiffness,
            damping=damping,
            duration_s=duration_s,
            loop=is_loop,
            optics=optics_doc,
            geom_r=geom_r,
            tilt_deg=tilt_deg,
        ),
        "autotune": {
            "ran": False,
            "keptResult": False,
            "lossBefore": None,
            "lossAfter": None,
            "evals": 0,
            "elapsedMs": 0,
        },
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Analyze a UI component video or GIF for unmake-ui v3.0.")
    parser.add_argument("source", help="Path to video (.mp4/.mov/.webm) or animated .gif")
    parser.add_argument("--out", default=".uui/video", help="Output directory (default: .uui/video)")
    parser.add_argument("--ir", help="Optional output path for component.ir.json (default: <out>/../component.ir.json)")
    parser.add_argument("--samples", type=int, default=16, help="Key frames to extract (default: 16)")
    parser.add_argument("--fps", type=float, default=None, help="Optional target analysis FPS override")
    parser.add_argument(
        "--max-analysis-frames",
        type=int,
        default=240,
        help="Maximum frames decoded into memory for analysis (default: 240)",
    )
    parser.add_argument(
        "--max-frames",
        type=int,
        default=None,
        help="Alias/cap for --max-analysis-frames",
    )
    parser.add_argument(
        "--analysis-max-dim",
        type=int,
        default=960,
        help="Maximum width/height for decoded analysis frames while keeping native output coords (default: 960)",
    )
    parser.add_argument("--roi", help="Optional crop x,y,w,h in native display pixels")
    parser.add_argument("--color", help="Optional target RGB triplet r,g,b for color-mask tracking")
    parser.add_argument("--tolerance", type=float, default=35.0, help="RGB Euclidean tolerance for --color")
    parser.add_argument("--warp-frames", help="Explicit source,target frame indices for lens warp (e.g. 0,11)")
    args = parser.parse_args()

    try:
        if args.samples < 2:
            raise ValidationError(f"Invalid --samples {args.samples}: must be >= 2.")
        max_analysis_frames = args.max_analysis_frames
        if args.max_frames is not None:
            if args.max_frames < 1:
                raise ValidationError(f"Invalid --max-frames {args.max_frames}: must be >= 1.")
            max_analysis_frames = min(max_analysis_frames, args.max_frames)
        if max_analysis_frames < 1:
            raise ValidationError(f"Invalid --max-analysis-frames {max_analysis_frames}: must be >= 1.")
        if args.analysis_max_dim < 32:
            raise ValidationError(f"Invalid --analysis-max-dim {args.analysis_max_dim}: must be >= 32.")
        if args.fps is not None and (not math.isfinite(args.fps) or args.fps <= 0 or args.fps > 240):
            raise ValidationError(f"Invalid --fps {args.fps}: must be in (0, 240].")
        if not math.isfinite(args.tolerance) or args.tolerance <= 0:
            raise ValidationError(f"Invalid --tolerance {args.tolerance}: must be > 0.")

        parsed_roi = parse_roi_arg(args.roi) if args.roi is not None else None
        color_target = parse_color_arg(args.color) if args.color is not None else None
        parsed_warp_frames = parse_warp_frames_arg(args.warp_frames) if args.warp_frames is not None else None

        source_path = Path(args.source)
        if not source_path.exists() or not source_path.is_file():
            raise ValidationError(f"Source file not found: '{args.source}'.")
        source = source_path.resolve(strict=True)

        scene = probe_media(source)
        native_w, native_h = scene["width"], scene["height"]
        orig_n = len(scene["frames"])

        if parsed_roi is not None:
            rx, ry, rw, rh = parsed_roi
            if rx + rw > native_w or ry + rh > native_h:
                raise ValidationError(
                    f"--roi {rx},{ry},{rw},{rh} exceeds native media bounds {native_w}x{native_h}."
                )
        else:
            rx, ry, rw, rh = 0, 0, native_w, native_h

        if parsed_warp_frames is not None:
            wsf, wtf = parsed_warp_frames
            if wsf >= orig_n or wtf >= orig_n:
                raise ValidationError(
                    f"--warp-frames {wsf},{wtf} out of bounds for clip with {orig_n} frame(s) (valid: 0..{orig_n - 1})."
                )
    except ValidationError as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 2
    except Exception as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 1

    out_dir = Path(args.out)
    ir_path = Path(args.ir) if args.ir else (out_dir.parent / "component.ir.json")
    frames_dir = out_dir / "frames"
    diag_dir = out_dir / "diagnostics"
    frames_dir.mkdir(parents=True, exist_ok=True)
    diag_dir.mkdir(parents=True, exist_ok=True)

    scene["native_width"] = native_w
    scene["native_height"] = native_h
    scene["output_width"] = rw
    scene["output_height"] = rh
    scene["width"] = rw
    scene["height"] = rh
    scene["roi"] = [rx, ry, rw, rh]

    raw_frames, kept_meta, dec_w, dec_h, use_ffmpeg_fps, eff_fps = decode_frames_streaming(
        source=source,
        native_w=native_w,
        native_h=native_h,
        probed_frames=scene["frames"],
        duration_s=float(scene["duration_s"]),
        max_analysis_frames=max_analysis_frames,
        analysis_max_dim=args.analysis_max_dim,
        target_fps=args.fps,
    )
    n = len(raw_frames)
    if n == 0:
        print("Error: No frames decoded from media.", file=sys.stderr)
        return 1

    scene["frames"] = kept_meta
    scene["analyzed_frame_count"] = n
    scene["analysis_width"] = dec_w
    scene["analysis_height"] = dec_h
    scene["analysis_scale"] = _round(dec_w / max(1, native_w), 4)
    if kept_meta:
        scene["duration_s"] = _round(max(float(scene["duration_s"]), float(kept_meta[-1]["t"])), 4)

    # Compute frame-to-frame diffs in float32.
    prev: Optional[np.ndarray] = None
    for i, arr in enumerate(raw_frames):
        cur = arr.astype(np.float32)
        if prev is not None:
            diff = np.abs(cur - prev).mean(axis=2)
            pad = np.pad(diff, ((0, (-dec_h) % 16), (0, (-dec_w) % 16)))
            tiles = pad.reshape(pad.shape[0] // 16, 16, -1, 16).mean(axis=(1, 3))
            scene["frames"][i]["mean_diff"] = _round(float(diff.mean()), 3)
            scene["frames"][i]["local_diff"] = _round(float(tiles.max()), 3)
        prev = cur

    local_vals = np.array([r["local_diff"] for r in scene["frames"]], dtype=np.float32)
    mean_vals = np.array([r["mean_diff"] for r in scene["frames"]], dtype=np.float32)
    events: List[int] = []
    for arr_v in (local_vals, mean_vals):
        peaks = np.flatnonzero((arr_v > 0.5) & (arr_v >= np.r_[0, arr_v[:-1]]) & (arr_v >= np.r_[arr_v[1:], 0]))
        for idx in sorted(peaks.tolist(), key=lambda j: -float(arr_v[j]))[: args.samples]:
            if idx not in events:
                events.append(idx)
    scene["events"] = events[: args.samples]

    # Always include first (0) and last (n-1) frame in saved frames/ samples!
    picked = set(sample_frame_ids(n, max(2, min(args.samples, n))))
    picked.add(0)
    picked.add(n - 1)
    for ev in scene["events"]:
        if len(picked) < max(args.samples, 6):
            picked.add(ev)
    picked_sorted = sorted(picked)

    # Native-resolution, ROI-cropped reference keyframes (exact rw x rh).
    thumbs, labels = extract_native_reference_frames(
        source,
        raw_frames,
        scene["frames"],
        picked_sorted,
        native_w=native_w,
        native_h=native_h,
        dec_w=dec_w,
        dec_h=dec_h,
        rx=rx,
        ry=ry,
        rw=rw,
        rh=rh,
        use_ffmpeg_fps=use_ffmpeg_fps,
        eff_fps=eff_fps,
        out_dir=out_dir,
    )
    save_contact_sheet(thumbs, labels, out_dir / "overview.png")
    save_json(out_dir / "scene.json", scene)

    # Map native ROI to decoded analysis grid.
    dec_sx = native_w / max(1, dec_w)
    dec_sy = native_h / max(1, dec_h)
    arx = max(0, min(dec_w - 1, int(round(rx / dec_sx))))
    ary = max(0, min(dec_h - 1, int(round(ry / dec_sy))))
    arw = max(1, min(dec_w - arx, int(round(rw / dec_sx))))
    arh = max(1, min(dec_h - ary, int(round(rh / dec_sy))))
    roi_sx = rw / max(1, arw)
    roi_sy = rh / max(1, arh)

    crops = [f[ary : ary + arh, arx : arx + arw] for f in raw_frames]
    grays = [rgb_to_gray_f32(c) for c in crops]

    # Ghost-resistant clean background + variance map.
    sample_idx = sample_frame_ids(n, min(24, n))
    clean_bg, var_map, has_uniform_border, border_rgb = build_clean_background(crops, sample_idx)
    Image.fromarray(np.clip(clean_bg, 0, 255).astype(np.uint8)).save(diag_dir / "clean_bg.png")
    save_heatmap(var_map, diag_dir / "variance.png")
    bg_hex = rgb_to_hex(border_rgb if has_uniform_border else np.median(clean_bg.reshape(-1, 3), axis=0))

    mid_idx = min(n - 1, max(0, n // 2))
    fft_peaks = fft_spectrum(grays[mid_idx], roi_sx=roi_sx, roi_sy=roi_sy)
    carrier = None
    if fft_peaks:
        p0 = fft_peaks[0]
        xx = np.arange(arw, dtype=np.float64) + 0.5
        yy = np.arange(arh, dtype=np.float64) + 0.5
        carrier = np.exp(-2j * np.pi * (p0["fx_grid"] * xx + p0["fy_grid"] * yy[:, None]))

    tracks_rows: List[Dict[str, Any]] = []
    xt_rows = []
    prev_gray: Optional[np.ndarray] = None
    frame_detections: List[Tuple[int, float, List[Dict[str, Any]]]] = []
    fg_fractions: List[float] = []
    fg_seps: List[float] = []
    best_mask_for_contour: Optional[np.ndarray] = None
    best_mask_area = 0
    best_mask_idx = mid_idx
    opt_fg_mask: Optional[np.ndarray] = None

    for i, (crop, gray) in enumerate(zip(crops, grays)):
        t_val = scene["frames"][i]["t"]
        crop_f32 = crop.astype(np.float32)
        row: Dict[str, Any] = {
            "id": i,
            "t": t_val,
            "pts": scene["frames"][i].get("pts"),
            "luma": _round(float(gray.mean()), 3),
        }
        xt_rows.append(gray[arh // 2, :])

        if prev_gray is not None:
            dx, dy, prms = phase_corr_shift(prev_gray, gray)
            row["shift_dx"] = int(round(dx * roi_sx))
            row["shift_dy"] = int(round(dy * roi_sy))
            row["peak_rms"] = _round(prms, 2)

        if carrier is not None:
            coeff = complex(np.mean((gray.astype(np.float64) - float(gray.mean())) * carrier))
            row["phase"] = _round(float(np.angle(coeff)), 5)
            row["amplitude"] = _round(float(2.0 * abs(coeff)), 4)

        mask, diff_bg, sep = segment_foreground(
            crop_f32,
            clean_bg,
            color_target=color_target,
            tolerance=args.tolerance,
        )
        fg_area = int(mask.sum())
        fg_frac = fg_area / float(max(1, mask.size))
        fg_fractions.append(fg_frac)
        fg_seps.append(sep)

        dets = detect_frame_objects(mask, crop_f32, diff_bg, roi_sx=roi_sx, roi_sy=roi_sy, max_k=8)
        frame_detections.append((i, t_val, dets))

        if fg_area >= 4:
            yy, xx = np.where(mask)
            cx_local = (float(xx.mean()) + 0.5) * roi_sx
            cy_local = (float(yy.mean()) + 0.5) * roi_sy
            bx_local = float(xx.min()) * roi_sx
            by_local = float(yy.min()) * roi_sy
            row["cx"] = _round(cx_local, 2)
            row["cy"] = _round(cy_local, 2)
            row["native_cx"] = _round(rx + cx_local, 2)
            row["native_cy"] = _round(ry + cy_local, 2)
            row["bbox_x"] = _round(bx_local, 2)
            row["bbox_y"] = _round(by_local, 2)
            row["native_bbox_x"] = _round(rx + bx_local, 2)
            row["native_bbox_y"] = _round(ry + by_local, 2)
            row["bbox_w"] = max(1, int(round((float(np.ptp(xx)) + 1.0) * roi_sx)))
            row["bbox_h"] = max(1, int(round((float(np.ptp(yy)) + 1.0) * roi_sy)))
            row["pixels"] = int(round(fg_area * roi_sx * roi_sy))
            if fg_area > best_mask_area:
                best_mask_area = fg_area
                best_mask_for_contour = mask.copy()
                best_mask_idx = i

        tracks_rows.append(row)
        prev_gray = gray

    Image.fromarray(np.clip(np.asarray(xt_rows), 0, 255).astype(np.uint8)).save(diag_dir / "xt.png")

    # Multi-object tracking via linear_sum_assignment.
    raw_tracks = track_objects_across_frames(frame_detections, stage_w=float(rw), stage_h=float(rh))
    trajectories = finalize_trajectories(raw_tracks, max_keyframes=32)
    rot_results = detect_rotational_motion(
        crops,
        scene["frames"],
        raw_tracks,
        trajectories,
        clean_bg,
        roi_sx=roi_sx,
        roi_sy=roi_sy,
    )
    apply_rotational_motions(trajectories, rot_results)
    has_rotational = any(r is not None for r in rot_results)

    # Determine whether clip has a distinct foreground component vs a full-frame surface.
    med_fg_frac = float(np.median(fg_fractions)) if fg_fractions else 0.0
    med_sep = float(np.median(fg_seps)) if fg_seps else 0.0
    primary_coverage = 0.0
    total_tracked_coverage = 0.0
    if raw_tracks and fg_fractions:
        med_total_fg_area = max(1.0, med_fg_frac * float(arw * arh))
        primary_med_area = float(np.median([o["area"] for o in raw_tracks[0]["obs"]]))
        primary_coverage = primary_med_area / med_total_fg_area
        total_tracked_area = sum(
            float(np.median([o["area"] for o in tr_raw["obs"]]))
            for tr_raw in raw_tracks
            if tr_raw.get("obs")
        )
        total_tracked_coverage = min(1.0, total_tracked_area / med_total_fg_area)
    # Static gradient / desktop wallpaper backgrounds have very low temporal variance along frame borders
    # even when border pixels vary spatially in color.
    b_top = var_map[0, :]
    b_bot = var_map[-1, :]
    b_left = var_map[:, 0]
    b_right = var_map[:, -1]
    border_temporal_std = float(np.median(np.concatenate([b_top, b_bot, b_left, b_right]))) if var_map.size else 99.0
    has_static_bg = bool(has_uniform_border or border_temporal_std < 2.5)
    has_distinct_foreground = bool(
        (color_target is not None and med_fg_frac > 0.001)
        or (has_uniform_border and 0.0015 <= med_fg_frac <= 0.80 and len(trajectories) >= 1)
        or (
            has_static_bg
            and 0.0015 <= med_fg_frac <= 0.72
            and len(trajectories) >= 1
            and total_tracked_coverage >= 0.45
            and med_sep >= 0.45
        )
        or (
            med_sep >= 0.65
            and 0.01 <= med_fg_frac <= 0.60
            and len(trajectories) >= 1
            and primary_coverage >= 0.60
        )
    )
    if not has_distinct_foreground and has_rotational:
        has_distinct_foreground = True
    if not has_distinct_foreground:
        trajectories = []

    # Compact objects list for layers.json / motion.json (ROI-local coords + native mirror).
    multi_objects_peak: List[Dict[str, Any]] = [
        {
            "id": idx + 1,
            "track_id": tr["id"],
            "label": tr["label"],
            "shape": tr["shape"],
            "color": tr["color"],
            "x": tr["startX"],
            "y": tr["startY"],
            "cx": _round(tr["startX"] + tr["width"] * 0.5, 1),
            "cy": _round(tr["startY"] + tr["height"] * 0.5, 1),
            "nativeCx": _round(rx + tr["startX"] + tr["width"] * 0.5, 1),
            "nativeCy": _round(ry + tr["startY"] + tr["height"] * 0.5, 1),
            "w": int(round(tr["width"])),
            "h": int(round(tr["height"])),
            "borderRadius": tr["borderRadius"],
            "area": int(round(tr["width"] * tr["height"])),
        }
        for idx, tr in enumerate(trajectories)
    ]

    # When a distinct tracked object exists, populate primary track channels cleanly for curve fitting.
    if has_distinct_foreground and raw_tracks:
        primary_obs_by_frame = {o["frame"]: o for o in raw_tracks[0]["obs"]}
        for row in tracks_rows:
            o = primary_obs_by_frame.get(row["id"])
            if o is not None:
                row["cx"] = _round(o["cx"], 2)
                row["cy"] = _round(o["cy"], 2)
                row["native_cx"] = _round(rx + o["cx"], 2)
                row["native_cy"] = _round(ry + o["cy"], 2)
                row["bbox_x"] = _round(o["x"], 2)
                row["bbox_y"] = _round(o["y"], 2)
                row["native_bbox_x"] = _round(rx + o["x"], 2)
                row["native_bbox_y"] = _round(ry + o["y"], 2)
                row["bbox_w"] = max(1, int(round(o["w"])))
                row["bbox_h"] = max(1, int(round(o["h"])))

    phase_fit = None
    if carrier is not None and n >= 5:
        phases_arr = np.unwrap([r["phase"] for r in tracks_rows])
        amps = np.array([r["amplitude"] for r in tracks_rows], dtype=np.float64)
        times_arr = np.array([r["t"] for r in tracks_rows], dtype=np.float64)
        if float(amps.min()) > 1.5 and float(times_arr[-1] - times_arr[0]) > 0:
            slope, offset = np.polyfit(times_arr, phases_arr, 1, w=amps)
            err = phases_arr - (slope * times_arr + offset)
            phase_fit = {
                "hz": _round(float(-slope / (2.0 * math.pi)), 4),
                "cos_phase_rad": _round(float(offset), 4),
                "rms_rad": _round(float(np.sqrt(np.mean(err**2))), 4),
            }

    temporal_flow_hz = None
    if phase_fit is None and len(tracks_rows) >= 8:
        temporal_flow_hz = estimate_temporal_frequency_hz(
            [r["t"] for r in tracks_rows],
            [r["luma"] for r in tracks_rows],
        )

    motion_phases = segment_motion_phases(
        [r["t"] for r in scene["frames"]],
        [r["mean_diff"] for r in scene["frames"]],
    )

    flow_report = None
    if n >= 2:
        peak_step = int(np.argmax(mean_vals[1:])) + 1 if n > 2 else 1
        flow_report = pyramid_lucas_kanade(
            grays[max(0, peak_step - 1)],
            grays[peak_step],
            roi_sx=roi_sx,
            roi_sy=roi_sy,
        )

    squircle_fit = None
    if best_mask_for_contour is not None and (has_distinct_foreground or med_fg_frac < 0.75):
        squircle_fit = fit_squircle_contour(best_mask_for_contour, roi_sx=roi_sx, roi_sy=roi_sy)

    # Choose optical inspection frame (never pick unwarped frame 0 on multi-frame clips when later frames differ).
    if has_distinct_foreground and best_mask_for_contour is not None:
        opt_idx = best_mask_idx
        opt_fg_mask = best_mask_for_contour
    else:
        opt_idx = int(np.argmax([float(np.abs(g - grays[0]).mean()) for g in grays])) if n > 1 else 0
        if opt_idx == 0 and n > 1:
            opt_idx = mid_idx

    # Background refraction / lens warp analysis (run before material so warp feeds lens detection & opt_idx).
    skip_warp_for_object = False
    if has_distinct_foreground and trajectories:
        tr0 = trajectories[0]
        if tr0.get("shape") == "spinner-arc":
            skip_warp_for_object = True
        else:
            kfs0 = tr0.get("keyframes") or []
            if len(kfs0) >= 2:
                ws0 = [float(k.get("w", tr0.get("width", 1.0))) for k in kfs0]
                hs0 = [float(k.get("h", tr0.get("height", 1.0))) for k in kfs0]
                scale_ratio = max(
                    max(ws0) / max(1e-6, min(ws0)),
                    max(hs0) / max(1e-6, min(hs0)),
                )
                xs0 = [float(k.get("x", 0.0)) for k in kfs0]
                ys0 = [float(k.get("y", 0.0)) for k in kfs0]
                moved = math.hypot(max(xs0) - min(xs0), max(ys0) - min(ys0))
                obj_dim = max(float(tr0.get("width", 1.0)), float(tr0.get("height", 1.0)), 1.0)
                if scale_ratio > 1.12 or moved > 0.30 * obj_dim:
                    skip_warp_for_object = True
    warp_report: Optional[Dict[str, Any]] = None
    if n >= 2 and not skip_warp_for_object:
        if parsed_warp_frames is not None:
            orig_sf, orig_tf = parsed_warp_frames
            source_ids = [int(m.get("source_id", idx)) for idx, m in enumerate(scene["frames"])]
            sf = int(np.argmin([abs(sid - orig_sf) for sid in source_ids]))
            tf = int(np.argmin([abs(sid - orig_tf) for sid in source_ids]))
            if sf != tf:
                warp_report = measure_lens_warp(grays[sf], grays[tf], diag_dir, roi_sx=roi_sx, roi_sy=roi_sy)
                warp_report["source_frame"] = sf
                warp_report["target_frame"] = tf
                warp_report["roi"] = [rx, ry, rw, rh]
        else:
            # Prefer clean_bg or lowest-foreground frame as src if frame 0 already contains foreground.
            min_fg_idx = int(np.argmin(fg_fractions)) if fg_fractions else 0
            clean_bg_gray = rgb_to_gray_f32(clean_bg)
            use_clean_bg_src = bool(
                has_distinct_foreground
                and fg_fractions
                and fg_fractions[0] >= 0.02
                and fg_fractions[min_fg_idx] >= 0.02
            )
            if use_clean_bg_src:
                diffs = [float(np.abs(g - clean_bg_gray).mean()) for g in grays]
                tf = int(np.argmax(diffs))
                if diffs[tf] > 2.0:
                    warp_report = measure_lens_warp(clean_bg_gray, grays[tf], diag_dir, roi_sx=roi_sx, roi_sy=roi_sy)
                    warp_report["source_frame"] = "clean_bg"
                    warp_report["target_frame"] = tf
                    warp_report["roi"] = [rx, ry, rw, rh]
            else:
                sf = (
                    min_fg_idx
                    if (
                        has_distinct_foreground
                        and fg_fractions
                        and fg_fractions[0] >= 0.02
                        and fg_fractions[min_fg_idx] < fg_fractions[0] * 0.5
                    )
                    else 0
                )
                diffs_from_sf = [float(np.abs(g - grays[sf]).mean()) for g in grays]
                tf = int(np.argmax(diffs_from_sf))
                if sf != tf:
                    warp_report = measure_lens_warp(grays[sf], grays[tf], diag_dir, roi_sx=roi_sx, roi_sy=roi_sy)
                    warp_report["source_frame"] = sf
                    warp_report["target_frame"] = tf
                    warp_report["roi"] = [rx, ry, rw, rh]

    if warp_report is not None:
        warp_report["coordinate_space"] = "roi-local"
        warp_report["frame_size"] = [rw, rh]
        warp_report["native_roi"] = [rx, ry, rw, rh]
        warp_report["native_size"] = [native_w, native_h]
        save_json(out_dir / "warp.json", warp_report)

    if (
        warp_report
        and warp_report.get("best")
        and isinstance(warp_report.get("target_frame"), int)
        and abs(warp_report["best"]["params"].get("radial", 0.0)) > 0.015
        and warp_report.get("after_mae", 999) < warp_report.get("before_mae", 0) * 0.9
    ):
        opt_idx = int(warp_report["target_frame"])

    g_opt = grays[opt_idx]
    sharp_edges = np.hypot(ndimage.sobel(g_opt, axis=1), ndimage.sobel(g_opt, axis=0))
    overlay_edge_frac = float(np.mean(sharp_edges > 90.0))

    layers_report = {
        "clean_bg_file": "diagnostics/clean_bg.png",
        "background_hex": bg_hex,
        "width": rw,
        "height": rh,
        "roi": [rx, ry, rw, rh],
        "native_width": native_w,
        "native_height": native_h,
        "coordinate_space": "roi-local",
        "has_distinct_foreground": has_distinct_foreground,
        "squircle_fit": squircle_fit,
        "objects": multi_objects_peak,
        "overlay_edge_fraction": _round(overlay_edge_frac, 4),
        "optical_flow": flow_report,
    }
    save_json(out_dir / "layers.json", layers_report)

    # Fit motion curves across cx, cy, bbox_w, bbox_h, and luma.
    fits: Dict[str, Any] = {}
    for field in ("cx", "cy", "bbox_w", "bbox_h", "luma"):
        valid = [(r["t"], r[field]) for r in tracks_rows if field in r]
        if len(valid) >= 8:
            ts, vs = zip(*valid)
            if float(np.ptp(vs)) > 0.5:
                try:
                    fits[field] = rank_motion_curves(list(ts), list(vs))
                except Exception:
                    pass

    best_overall = select_best_curve(fits)
    curves_report = {
        "fits": fits,
        "best_overall": best_overall,
        "frame_times": [_round(float(r["t"]), 6) for r in scene["frames"]],
        "pts_times": [r.get("pts") for r in scene["frames"]],
        "frame_durations_ms": [r.get("duration_ms") for r in scene["frames"]],
    }
    save_json(out_dir / "curves.json", curves_report)

    is_loop = detect_loop(crops, trajectories, phase_fit, best_overall)
    if any(r is not None and bool(r.get("loop")) for r in rot_results):
        is_loop = True

    cxs = [r["cx"] for r in tracks_rows if "cx" in r]
    cys = [r["cy"] for r in tracks_rows if "cy" in r]
    motion_report = {
        "frames": n,
        "width": rw,
        "height": rh,
        "roi": [rx, ry, rw, rh],
        "native_width": native_w,
        "native_height": native_h,
        "coordinate_space": "roi-local",
        "active_range": {"start_t": scene["frames"][0]["t"], "end_t": scene["frames"][-1]["t"]},
        "centroid_span": {
            "dx_px": _round(max(cxs) - min(cxs), 2) if len(cxs) >= 2 else 0.0,
            "dy_px": _round(max(cys) - min(cys), 2) if len(cys) >= 2 else 0.0,
        },
        "loop": is_loop,
        "phases": motion_phases,
        "objects": multi_objects_peak,
        "trajectories": trajectories,
        "optical_flow": flow_report,
        "fft_peaks": [{k: v for k, v in p.items() if not k.endswith("_grid")} for p in fft_peaks],
        "phase_fit": phase_fit,
        "tracks": tracks_rows,
    }
    save_json(out_dir / "motion.json", motion_report)
    tracks_report = {
        "width": rw,
        "height": rh,
        "roi": [rx, ry, rw, rh],
        "native_width": native_w,
        "native_height": native_h,
        "coordinate_space": "roi-local",
        "native_coordinate_space": "native-pixel",
        "tracks": tracks_rows,
    }
    save_json(out_dir / "tracks.json", tracks_report)

    material_report = analyze_optical_material(
        crops[opt_idx],
        fft_peaks=fft_peaks,
        phase_fit=phase_fit,
        warp_report=warp_report,
        flow_report=flow_report,
        fg_mask=opt_fg_mask,
        has_distinct_foreground=has_distinct_foreground,
        roi_sx=roi_sx,
        roi_sy=roi_sy,
        temporal_flow_hz=temporal_flow_hz,
    )
    # Strip internal _grid keys from saved material.json FFT peaks.
    material_report["metal"]["dominant_fft_peaks"] = [
        {k: v for k, v in p.items() if not k.endswith("_grid")}
        for p in material_report["metal"]["dominant_fft_peaks"]
    ]
    save_json(out_dir / "material.json", material_report)

    ir_doc = build_video_ir(
        source=source,
        scene=scene,
        rw=rw,
        rh=rh,
        bg_hex=bg_hex,
        material=material_report,
        curves=curves_report,
        warp=warp_report,
        layers=layers_report,
        phases=motion_phases,
        trajectories=trajectories,
        has_distinct_foreground=has_distinct_foreground,
        is_loop=is_loop,
    )
    save_json(ir_path, ir_doc)

    print(f"Saved video/GIF artifacts to {out_dir}/ and IR v3.0 to {ir_path}")
    print(
        f"- Clip: {native_w}x{native_h} (analyzed {dec_w}x{dec_h}), {n}/{orig_n} frames, "
        f"{scene['duration_s']}s | key events: {scene['events'][:6]} | phases: {len(motion_phases)} | loop={is_loop}"
    )
    print(
        f"- Material hint: {material_report['material_hint']} | Strategy: {ir_doc['strategy']['primary']} "
        f"({ir_doc['strategy']['renderMode']}) | Archetype: {ir_doc['archetype']} | Palette: {','.join(material_report['palette'])}"
    )
    if trajectories:
        print(f"- Tracked objects: {len(trajectories)} (primary: {trajectories[0]['label']} {trajectories[0]['width']}x{trajectories[0]['height']} {trajectories[0]['color']}, {len(trajectories[0]['keyframes'])} keyframes)")
    if squircle_fit:
        print(
            f"- Contour fit: {squircle_fit['width']}x{squircle_fit['height']} r={squircle_fit['radius']} "
            f"squircleN={squircle_fit['squircle_n']} (rmse={squircle_fit['contour_rmse_px']}px)"
        )
    if flow_report:
        print(
            f"- Optical flow: meanSpeed={flow_report['mean_speed_px']}px, "
            f"curl={flow_report['curl_mean']}, tilt={flow_report['tilt_score']}"
        )
    if best_overall:
        print(
            f"- Top motion curve: {best_overall['field']} -> {best_overall['model']} "
            f"(R2={best_overall.get('r2')}, RMSE={best_overall['rmse']})"
        )
    if warp_report and warp_report.get("best"):
        print(
            f"- Lens warp: matches={warp_report['matches']}, radial={warp_report['best']['params'].get('radial', 0)}, "
            f"bevelExp={warp_report.get('bevel_exponent')}, MAE {warp_report.get('before_mae')} -> {warp_report.get('after_mae')}"
        )
    print("Next: node autotune.mjs && node inspect.mjs ir | motion | curves | material | warp")
    return 0


if __name__ == "__main__":
    sys.exit(main())
