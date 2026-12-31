#!/usr/bin/env python3
"""Torqrix Optional Local OpenVINO NPU / iGPU Vision Bridge.

Runs strictly on loopback (127.0.0.1:8765) using Python stdlib http.server.
Provides:
  - GET  /health   : Probes OpenVINO available devices (NPU / GPU / CPU).
  - POST /analyze  : Segments a car side-profile photo using an OpenVINO
                     AUTO:NPU,GPU,CPU compiled luminance + Sobel contour graph
                     (with clean NumPy fallback) and returns the exact
                     PhotoTwinAnalysisResult JSON contract.
"""

from __future__ import annotations

import argparse
import base64
import binascii
from collections import deque
from email.parser import BytesParser
from email.policy import default as email_policy_default
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import io
import json
import math
import re
import threading
import time
from typing import Any, Dict, List, Optional, Sequence, Tuple
from urllib.parse import urlsplit

LOOPBACK_HOST = "127.0.0.1"
DEFAULT_PORT = 8765
MAX_UPLOAD_BYTES = 15 * 1024 * 1024  # 15 MB strict safety cap
DEFAULT_PAINT_COLOR = "#1E293B"

# Fixed static tensor dimensions for reliable Intel NPU OpenVINO graph compilation.
OV_TENSOR_H = 128
OV_TENSOR_W = 192
CONTOUR_COLUMNS = 16

LOCAL_ORIGIN_RE = re.compile(r"^http://(?:localhost|127\.0\.0\.1):(\d{1,5})$")
GITHUB_PAGES_ORIGIN = "https://sazid-abdullah.github.io"
DATA_URL_PREFIX_RE = re.compile(r"^data:[^;]+;base64,", re.IGNORECASE)

VALID_ARCHETYPES = ("suv", "sedan", "hatchback", "pickup", "coupe")

BODY_PROFILE_BOUNDS: Dict[str, Tuple[float, float]] = {
    "hoodHeightRatio": (0.45, 0.85),
    "hoodLengthRatio": (0.18, 0.42),
    "roofHeightRatio": (0.85, 1.12),
    "cabinLengthRatio": (0.34, 0.68),
    "windshieldRake": (0.15, 0.55),
    "rearSlope": (0.08, 0.65),
    "fenderFlare": (0.0, 1.0),
    "noseTaper": (0.06, 0.32),
    "groundClearanceRatio": (0.7, 1.4),
}

ARCHETYPE_DEFAULTS: Dict[str, Dict[str, float]] = {
    "suv": {
        "hoodHeightRatio": 0.66,
        "hoodLengthRatio": 0.27,
        "roofHeightRatio": 1.04,
        "cabinLengthRatio": 0.58,
        "windshieldRake": 0.24,
        "rearSlope": 0.14,
        "fenderFlare": 0.62,
        "noseTaper": 0.13,
        "groundClearanceRatio": 1.18,
    },
    "sedan": {
        "hoodHeightRatio": 0.58,
        "hoodLengthRatio": 0.30,
        "roofHeightRatio": 0.96,
        "cabinLengthRatio": 0.48,
        "windshieldRake": 0.35,
        "rearSlope": 0.32,
        "fenderFlare": 0.38,
        "noseTaper": 0.18,
        "groundClearanceRatio": 0.96,
    },
    "hatchback": {
        "hoodHeightRatio": 0.60,
        "hoodLengthRatio": 0.25,
        "roofHeightRatio": 1.00,
        "cabinLengthRatio": 0.56,
        "windshieldRake": 0.32,
        "rearSlope": 0.20,
        "fenderFlare": 0.35,
        "noseTaper": 0.17,
        "groundClearanceRatio": 0.95,
    },
    "pickup": {
        "hoodHeightRatio": 0.72,
        "hoodLengthRatio": 0.28,
        "roofHeightRatio": 1.03,
        "cabinLengthRatio": 0.40,
        "windshieldRake": 0.22,
        "rearSlope": 0.10,
        "fenderFlare": 0.72,
        "noseTaper": 0.11,
        "groundClearanceRatio": 1.24,
    },
    "coupe": {
        "hoodHeightRatio": 0.52,
        "hoodLengthRatio": 0.36,
        "roofHeightRatio": 0.90,
        "cabinLengthRatio": 0.42,
        "windshieldRake": 0.46,
        "rearSlope": 0.50,
        "fenderFlare": 0.55,
        "noseTaper": 0.25,
        "groundClearanceRatio": 0.82,
    },
}


def clamp(value: float, lo: float, hi: float) -> float:
    if not math.isfinite(value):
        return lo
    return min(hi, max(lo, value))


def clamp_profile(
    raw: Optional[Dict[str, Any]],
    fallback_archetype: str = "sedan",
) -> Dict[str, float]:
    arch = fallback_archetype if fallback_archetype in ARCHETYPE_DEFAULTS else "sedan"
    defaults = ARCHETYPE_DEFAULTS[arch]
    src = raw if isinstance(raw, dict) else {}
    out: Dict[str, float] = {}
    for key, (lo, hi) in BODY_PROFILE_BOUNDS.items():
        val = src.get(key, defaults[key])
        num = float(val) if isinstance(val, (int, float)) and math.isfinite(val) else defaults[key]
        out[key] = round(clamp(num, lo, hi), 4)
    return out


def is_allowed_origin(origin: Optional[str]) -> bool:
    if not origin:
        return False
    cleaned = origin.strip()
    if cleaned == GITHUB_PAGES_ORIGIN:
        return True
    match = LOCAL_ORIGIN_RE.match(cleaned)
    if not match:
        return False
    port_str = match.group(1)
    port_num = int(port_str)
    return 1 <= port_num <= 65535 and str(port_num) == port_str


def probe_openvino_devices() -> Tuple[bool, List[str]]:
    try:
        import openvino as ov  # type: ignore[import-not-found]

        core = ov.Core()
        raw_devices = list(core.available_devices)
        devices: List[str] = []
        seen = set()
        for dev in raw_devices:
            norm = str(dev).strip().upper()
            if norm and norm not in seen:
                seen.add(norm)
                devices.append(norm)
        return True, devices
    except Exception:
        return False, []


def select_backend_from_devices(devices: Sequence[str]) -> Tuple[str, str]:
    has_npu = any(d == "NPU" or d.startswith("NPU.") for d in devices)
    has_gpu = any(d == "GPU" or d.startswith("GPU.") for d in devices)
    if has_npu:
        return "openvino-npu", "NPU"
    if has_gpu:
        return "openvino-igpu", "GPU"
    return "cpu-wasm", "CPU"


class OpenVinoVisionEngine:
    """Lazily builds and caches an OpenVINO AUTO:NPU,GPU,CPU luminance + Sobel graph."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._initialized = False
        self._compiled_model: Any = None
        self._backend: str = "cpu-wasm"

    def _ensure_compiled(self) -> None:
        if self._initialized:
            return
        with self._lock:
            if self._initialized:
                return
            self._initialized = True
            try:
                import numpy as np  # type: ignore[import-not-found]
                import openvino as ov  # type: ignore[import-not-found]

                try:
                    from openvino import opset13 as ops  # type: ignore[import-not-found]
                except Exception:
                    from openvino.runtime import opset11 as ops  # type: ignore[import-not-found]

                core = ov.Core()
                devices = [str(d).strip().upper() for d in core.available_devices]
                if not devices:
                    return

                rgb_param = ops.parameter([1, 3, OV_TENSOR_H, OV_TENSOR_W], np.float32, name="rgb")
                luma_kernel = ops.constant(
                    np.array([[[[0.2126]], [[0.7152]], [[0.0722]]]], dtype=np.float32)
                )
                luma = ops.convolution(
                    rgb_param,
                    luma_kernel,
                    strides=[1, 1],
                    pads_begin=[0, 0],
                    pads_end=[0, 0],
                    dilations=[1, 1],
                )
                sobel_x_kernel = ops.constant(
                    np.array(
                        [[[[-1.0, 0.0, 1.0], [-2.0, 0.0, 2.0], [-1.0, 0.0, 1.0]]]],
                        dtype=np.float32,
                    )
                )
                sobel_y_kernel = ops.constant(
                    np.array(
                        [[[[-1.0, -2.0, -1.0], [0.0, 0.0, 0.0], [1.0, 2.0, 1.0]]]],
                        dtype=np.float32,
                    )
                )
                gx = ops.convolution(
                    luma,
                    sobel_x_kernel,
                    strides=[1, 1],
                    pads_begin=[1, 1],
                    pads_end=[1, 1],
                    dilations=[1, 1],
                )
                gy = ops.convolution(
                    luma,
                    sobel_y_kernel,
                    strides=[1, 1],
                    pads_begin=[1, 1],
                    pads_end=[1, 1],
                    dilations=[1, 1],
                )
                edge_mag = ops.sqrt(ops.add(ops.multiply(gx, gx), ops.multiply(gy, gy)))

                model = ov.Model([luma, edge_mag], [rgb_param], "torqrix_contour_vision")
                compiled = core.compile_model(model, "AUTO:NPU,GPU,CPU")

                exec_devices: List[str] = []
                try:
                    prop = compiled.get_property("EXECUTION_DEVICES")
                    if isinstance(prop, (list, tuple)):
                        exec_devices = [str(d).strip().upper() for d in prop]
                    elif isinstance(prop, str):
                        exec_devices = [prop.strip().upper()]
                except Exception:
                    exec_devices = devices

                backend, _ = select_backend_from_devices(exec_devices or devices)
                self._compiled_model = compiled
                self._backend = backend
            except Exception:
                self._compiled_model = None
                self._backend = "cpu-wasm"

    def compute_luma_and_sobel(self, rgba_arr: Any) -> Tuple[Any, Any, str]:
        import numpy as np  # type: ignore[import-not-found]

        self._ensure_compiled()
        h, w = rgba_arr.shape[:2]

        if self._compiled_model is not None and h <= OV_TENSOR_H and w <= OV_TENSOR_W:
            try:
                tensor = np.zeros((1, 3, OV_TENSOR_H, OV_TENSOR_W), dtype=np.float32)
                rgb_norm = rgba_arr[:, :, :3].astype(np.float32) * (1.0 / 255.0)
                tensor[0, 0, :h, :w] = rgb_norm[:, :, 0]
                tensor[0, 1, :h, :w] = rgb_norm[:, :, 1]
                tensor[0, 2, :h, :w] = rgb_norm[:, :, 2]

                infer_req = self._compiled_model.create_infer_request()
                infer_req.infer({0: tensor})
                luma_full = infer_req.get_output_tensor(0).data[0, 0]
                edge_full = infer_req.get_output_tensor(1).data[0, 0]

                luma = np.array(luma_full[:h, :w], dtype=np.float32, copy=True)
                edge = np.array(edge_full[:h, :w], dtype=np.float32, copy=True)
                edge[0, :] = 0.0
                edge[-1, :] = 0.0
                edge[:, 0] = 0.0
                edge[:, -1] = 0.0
                return luma, edge, self._backend
            except Exception:
                pass

        # Clean NumPy fallback
        rgb = rgba_arr[:, :, :3].astype(np.float32) * (1.0 / 255.0)
        luma = 0.2126 * rgb[:, :, 0] + 0.7152 * rgb[:, :, 1] + 0.0722 * rgb[:, :, 2]
        edge = np.zeros((h, w), dtype=np.float32)
        if h >= 3 and w >= 3:
            tl = luma[:-2, :-2]
            tc = luma[:-2, 1:-1]
            tr = luma[:-2, 2:]
            ml = luma[1:-1, :-2]
            mr = luma[1:-1, 2:]
            bl = luma[2:, :-2]
            bc = luma[2:, 1:-1]
            br = luma[2:, 2:]
            gx = -tl + tr - 2.0 * ml + 2.0 * mr - bl + br
            gy = -tl - 2.0 * tc - tr + bl + 2.0 * bc + br
            edge[1:-1, 1:-1] = np.hypot(gx, gy)
        return luma, edge, "cpu-wasm"


VISION_ENGINE = OpenVinoVisionEngine()


def _dilate_3x3(mask: Any) -> Any:
    import numpy as np  # type: ignore[import-not-found]

    padded = np.pad(mask, 1, mode="constant", constant_values=False)
    out = np.zeros_like(mask, dtype=bool)
    for dy in range(3):
        for dx in range(3):
            out |= padded[dy : dy + mask.shape[0], dx : dx + mask.shape[1]]
    return out


def _erode_3x3(mask: Any) -> Any:
    import numpy as np  # type: ignore[import-not-found]

    padded = np.pad(mask, 1, mode="constant", constant_values=False)
    out = np.ones_like(mask, dtype=bool)
    for dy in range(3):
        for dx in range(3):
            out &= padded[dy : dy + mask.shape[0], dx : dx + mask.shape[1]]
    return out


def _fill_interior_holes(mask: Any) -> Any:
    import numpy as np  # type: ignore[import-not-found]

    h, w = mask.shape
    exterior = np.zeros((h, w), dtype=bool)
    queue: deque[Tuple[int, int]] = deque()

    def enqueue(y: int, x: int) -> None:
        if not mask[y, x] and not exterior[y, x]:
            exterior[y, x] = True
            queue.append((y, x))

    for x in range(w):
        enqueue(0, x)
        enqueue(h - 1, x)
    for y in range(1, h - 1):
        enqueue(y, 0)
        enqueue(y, w - 1)

    while queue:
        cy, cx = queue.popleft()
        if cx > 0:
            enqueue(cy, cx - 1)
        if cx + 1 < w:
            enqueue(cy, cx + 1)
        if cy > 0:
            enqueue(cy - 1, cx)
        if cy + 1 < h:
            enqueue(cy + 1, cx)

    return ~exterior


def _keep_primary_component(mask: Any) -> Any:
    import numpy as np  # type: ignore[import-not-found]

    h, w = mask.shape
    labels = np.zeros((h, w), dtype=np.int32)
    sizes: List[int] = [0]
    current = 0

    for y in range(h):
        for x in range(w):
            if not mask[y, x] or labels[y, x] != 0:
                continue
            current += 1
            count = 0
            queue: deque[Tuple[int, int]] = deque([(y, x)])
            labels[y, x] = current
            while queue:
                cy, cx = queue.popleft()
                count += 1
                if cx > 0 and mask[cy, cx - 1] and labels[cy, cx - 1] == 0:
                    labels[cy, cx - 1] = current
                    queue.append((cy, cx - 1))
                if cx + 1 < w and mask[cy, cx + 1] and labels[cy, cx + 1] == 0:
                    labels[cy, cx + 1] = current
                    queue.append((cy, cx + 1))
                if cy > 0 and mask[cy - 1, cx] and labels[cy - 1, cx] == 0:
                    labels[cy - 1, cx] = current
                    queue.append((cy - 1, cx))
                if cy + 1 < h and mask[cy + 1, cx] and labels[cy + 1, cx] == 0:
                    labels[cy + 1, cx] = current
                    queue.append((cy + 1, cx))
            sizes.append(count)

    if current == 0:
        return np.zeros((h, w), dtype=bool)

    best_label = max(range(1, current + 1), key=lambda idx: sizes[idx])
    return labels == best_label


def _extract_border_clusters(rgba: Any) -> Tuple[List[Tuple[float, float, float, float]], bool]:
    import numpy as np  # type: ignore[import-not-found]

    h, w = rgba.shape[:2]
    corner_pad = max(2, int(min(w, h) * 0.05))
    ys, xs = np.indices((h, w))
    is_border = (
        (ys < 2)
        | (ys >= h - 2)
        | (xs < 2)
        | (xs >= w - 2)
        | (((xs < corner_pad) | (xs >= w - corner_pad)) & ((ys < corner_pad) | (ys >= h - corner_pad)))
    )

    border_pixels = rgba[is_border]
    if border_pixels.shape[0] == 0:
        return [(240.0, 240.0, 240.0, 34.0)], False

    transparent_ratio = float(np.mean(border_pixels[:, 3] < 128))
    if transparent_ratio > 0.35:
        return [], True

    opaque_mask = border_pixels[:, 3] >= 128
    rgb_samples = border_pixels[opaque_mask, :3].astype(np.float64)
    if rgb_samples.shape[0] == 0:
        return [(240.0, 240.0, 240.0, 34.0)], False

    top_border = rgba[(is_border) & (ys < corner_pad) & (rgba[:, :, 3] >= 128), :3].astype(np.float64)
    bot_border = rgba[(is_border) & (ys >= h - corner_pad) & (rgba[:, :, 3] >= 128), :3].astype(np.float64)

    c0 = top_border.mean(axis=0) if top_border.shape[0] > 0 else rgb_samples[0]
    c1 = bot_border.mean(axis=0) if bot_border.shape[0] > 0 else rgb_samples[-1]

    d0 = np.linalg.norm(rgb_samples - c0, axis=1)
    d1 = np.linalg.norm(rgb_samples - c1, axis=1)
    min_d = np.minimum(d0, d1)
    far_idx = int(np.argmax(min_d))

    centroids = [c0.copy(), c1.copy()]
    if float(min_d[far_idx]) > 24.0:
        centroids.append(rgb_samples[far_idx].copy())

    centers = np.stack(centroids, axis=0)
    k = centers.shape[0]
    assign = np.zeros(rgb_samples.shape[0], dtype=np.int32)

    for _ in range(5):
        dists = np.linalg.norm(rgb_samples[:, None, :] - centers[None, :, :], axis=2)
        assign = np.argmin(dists, axis=1)
        for ci in range(k):
            pts = rgb_samples[assign == ci]
            if pts.shape[0] > 0:
                centers[ci] = pts.mean(axis=0)

    clusters: List[Tuple[float, float, float, float]] = []
    for ci in range(k):
        pts = rgb_samples[assign == ci]
        if pts.shape[0] == 0:
            continue
        sigma = float(np.sqrt(np.mean(np.sum((pts - centers[ci]) ** 2, axis=1))))
        thresh = clamp(max(28.0, sigma * 2.6 + 14.0), 28.0, 72.0)
        clusters.append((float(centers[ci][0]), float(centers[ci][1]), float(centers[ci][2]), thresh))

    return clusters, False


def _find_forward_crossing(contour: Sequence[float], start_idx: int, threshold: float) -> float:
    last = len(contour) - 1
    for i in range(max(0, start_idx), last):
        y0 = contour[i]
        y1 = contour[i + 1]
        if y0 >= threshold and y1 <= threshold:
            denom = y0 - y1
            frac = (y0 - threshold) / denom if denom > 1e-6 else 0.5
            return (i + clamp(frac, 0.0, 1.0)) / last
        if y0 <= threshold:
            return i / last
    return 1.0


def _find_backward_crossing(contour: Sequence[float], start_idx: int, threshold: float) -> float:
    last = len(contour) - 1
    for i in range(min(last, start_idx), 0, -1):
        y0 = contour[i]
        y1 = contour[i - 1]
        if y0 >= threshold and y1 <= threshold:
            denom = y0 - y1
            frac = (y0 - threshold) / denom if denom > 1e-6 else 0.5
            return (i - clamp(frac, 0.0, 1.0)) / last
        if y0 <= threshold:
            return i / last
    return 0.0


def _median(values: Sequence[float], fallback: float) -> float:
    if not values:
        return fallback
    s = sorted(values)
    mid = len(s) // 2
    if len(s) % 2 == 1:
        return float(s[mid])
    return float((s[mid - 1] + s[mid]) * 0.5)


def _sample_dominant_paint_hex(
    rgba: Any,
    mask: Any,
    min_x: int,
    max_x: int,
    min_y: int,
    max_y: int,
    clusters: Sequence[Tuple[float, float, float, float]],
    transparent_backdrop: bool,
) -> Tuple[str, float]:
    import numpy as np  # type: ignore[import-not-found]

    h, w = mask.shape
    bbox_w = max(1, max_x - min_x + 1)
    bbox_h = max(1, max_y - min_y + 1)

    def run_pass(
        y_start_frac: float,
        y_end_frac: float,
        min_l: float,
        max_l: float,
        require_interior: bool,
    ) -> Optional[Tuple[str, float]]:
        y0 = max(0, int(math.floor(min_y + bbox_h * y_start_frac)))
        y1 = min(h - 1, int(math.ceil(min_y + bbox_h * y_end_frac)))
        x0 = max(0, int(math.floor(min_x + bbox_w * 0.08)))
        x1 = min(w - 1, int(math.ceil(max_x - bbox_w * 0.08)))
        if y1 < y0 or x1 < x0:
            return None

        sub_mask = mask[y0 : y1 + 1, x0 : x1 + 1].copy()
        if require_interior:
            eroded = _erode_3x3(mask)
            sub_mask &= eroded[y0 : y1 + 1, x0 : x1 + 1]

        sub_rgba = rgba[y0 : y1 + 1, x0 : x1 + 1]
        valid = sub_mask & (sub_rgba[:, :, 3] >= 200)
        pixels = sub_rgba[valid, :3].astype(np.float64)
        if pixels.shape[0] < 6:
            return None

        max_c = pixels.max(axis=1) / 255.0
        min_c = pixels.min(axis=1) / 255.0
        lightness = (max_c + min_c) * 0.5
        keep = (lightness >= min_l) & (lightness <= max_l)

        if not transparent_backdrop and clusters:
            centers = np.array([[c[0], c[1], c[2]] for c in clusters], dtype=np.float64)
            thresholds = np.array([max(28.0, c[3] * 1.1) for c in clusters], dtype=np.float64)
            dists = np.linalg.norm(pixels[:, None, :] - centers[None, :, :], axis=2)
            nearest = np.argmin(dists, axis=1)
            nearest_dist = dists[np.arange(pixels.shape[0]), nearest]
            keep &= nearest_dist > thresholds[nearest]

        filtered = pixels[keep]
        if filtered.shape[0] < 6:
            return None

        f_max = filtered.max(axis=1) / 255.0
        f_min = filtered.min(axis=1) / 255.0
        f_l = (f_max + f_min) * 0.5
        delta = f_max - f_min
        denom = np.maximum(1e-5, 1.0 - np.abs(2.0 * f_l - 1.0))
        sat = np.where(delta < 1e-5, 0.0, delta / denom)
        weights = 1.0 + sat * 1.8

        bins = np.minimum(15, (filtered.astype(np.int32) >> 4))
        bin_idx = (bins[:, 0] << 8) | (bins[:, 1] << 4) | bins[:, 2]

        bin_weight = np.bincount(bin_idx, weights=weights, minlength=4096)
        best_bin = int(np.argmax(bin_weight))
        if bin_weight[best_bin] <= 0:
            return None

        cr = (best_bin >> 8) & 15
        cg = (best_bin >> 4) & 15
        cb = best_bin & 15

        in_cluster = (
            (np.abs(bins[:, 0] - cr) <= 1)
            & (np.abs(bins[:, 1] - cg) <= 1)
            & (np.abs(bins[:, 2] - cb) <= 1)
        )
        cluster_w = weights[in_cluster]
        cluster_rgb = filtered[in_cluster]
        w_sum = float(cluster_w.sum())
        if w_sum <= 0:
            return None

        mean_rgb = (cluster_rgb * cluster_w[:, None]).sum(axis=0) / w_sum
        r_i = int(round(clamp(float(mean_rgb[0]), 0.0, 255.0)))
        g_i = int(round(clamp(float(mean_rgb[1]), 0.0, 255.0)))
        b_i = int(round(clamp(float(mean_rgb[2]), 0.0, 255.0)))
        hex_code = f"#{r_i:02X}{g_i:02X}{b_i:02X}"
        purity = clamp(float(in_cluster.sum()) / float(filtered.shape[0]), 0.0, 1.0)
        return hex_code, purity

    primary = run_pass(0.42, 0.80, 0.12, 0.94, True)
    if primary is not None:
        return primary
    secondary = run_pass(0.36, 0.84, 0.12, 0.94, False)
    if secondary is not None:
        return secondary[0], secondary[1] * 0.85
    relaxed = run_pass(0.25, 0.88, 0.04, 0.98, False)
    if relaxed is not None:
        return relaxed[0], relaxed[1] * 0.65
    return DEFAULT_PAINT_COLOR, 0.15


def _infer_archetype(
    profile: Dict[str, float],
    aspect_ratio: float,
    upper: Sequence[float],
    hint_archetype: Optional[str],
) -> Tuple[str, float]:
    rear_quarter_h = sum(upper[1:4]) / 3.0
    rear_bed_mean = sum(upper[0:4]) / 4.0
    rear_bed_var = sum((v - rear_bed_mean) ** 2 for v in upper[0:4]) / 4.0
    rear_bed_std = math.sqrt(rear_bed_var)
    mid_cab_peak = max(upper[5:10])
    rear_bed_step = mid_cab_peak - rear_bed_mean
    max_cab_back_step = max(upper[i + 1] - upper[i] for i in range(3, 8))

    scores: Dict[str, float] = {a: 0.0 for a in VALID_ARCHETYPES}

    scores["suv"] += clamp((rear_quarter_h - 0.72) * 8.0, -2.5, 2.6)
    scores["suv"] += clamp((profile["groundClearanceRatio"] - 0.98) * 6.5, -2.0, 2.4)
    scores["suv"] += clamp((0.30 - profile["rearSlope"]) * 5.0, -1.8, 1.8)
    scores["suv"] += clamp((profile["roofHeightRatio"] - 0.97) * 14.0, -2.0, 2.0)
    scores["suv"] += clamp((profile["cabinLengthRatio"] - 0.48) * 6.0, -1.2, 1.4)
    scores["suv"] += clamp((profile["hoodHeightRatio"] - 0.56) * 4.5, -1.0, 1.2)
    scores["suv"] += clamp((3.05 - aspect_ratio) * 2.2, -2.0, 1.5)

    scores["hatchback"] += clamp((rear_quarter_h - 0.70) * 7.5, -2.4, 2.2)
    scores["hatchback"] += clamp((1.05 - profile["groundClearanceRatio"]) * 6.5, -2.0, 1.8)
    scores["hatchback"] += clamp((0.30 - profile["hoodLengthRatio"]) * 10.0, -1.4, 1.4)
    scores["hatchback"] += clamp((3.00 - aspect_ratio) * 2.4, -2.2, 1.5)
    scores["hatchback"] += clamp(1.2 - abs(profile["rearSlope"] - 0.22) * 5.0, -1.2, 1.2)
    scores["hatchback"] += clamp(1.0 - abs(profile["roofHeightRatio"] - 1.0) * 8.0, -1.0, 1.0)

    if rear_bed_step >= 0.22 and rear_bed_std <= 0.09 and max_cab_back_step >= 0.14:
        scores["pickup"] += 3.6
    else:
        scores["pickup"] -= 1.8
    scores["pickup"] += clamp((profile["groundClearanceRatio"] - 1.02) * 6.5, -2.2, 2.2)
    scores["pickup"] += clamp((profile["hoodHeightRatio"] - 0.60) * 6.0, -1.6, 1.6)
    scores["pickup"] += clamp((0.26 - profile["rearSlope"]) * 4.5, -2.0, 1.2)
    scores["pickup"] += clamp((0.76 - rear_quarter_h) * 5.5, -2.2, 1.4)

    scores["sedan"] += clamp(1.8 - abs(rear_quarter_h - 0.64) * 7.5, -2.2, 1.8)
    scores["sedan"] += clamp(1.6 - abs(aspect_ratio - 3.15) * 2.6, -1.8, 1.6)
    scores["sedan"] += clamp(1.4 - abs(profile["rearSlope"] - 0.31) * 6.0, -1.4, 1.4)
    scores["sedan"] += clamp(1.3 - abs(profile["groundClearanceRatio"] - 0.96) * 5.5, -1.4, 1.3)
    scores["sedan"] += clamp(1.1 - abs(profile["roofHeightRatio"] - 0.96) * 10.0, -1.2, 1.1)
    scores["sedan"] += clamp(1.0 - abs(profile["hoodLengthRatio"] - 0.30) * 10.0, -1.0, 1.0)

    scores["coupe"] += clamp((aspect_ratio - 3.05) * 3.8, -2.2, 2.6)
    scores["coupe"] += clamp((profile["rearSlope"] - 0.30) * 7.0, -2.0, 2.4)
    scores["coupe"] += clamp((profile["windshieldRake"] - 0.32) * 7.0, -1.6, 2.0)
    scores["coupe"] += clamp((profile["hoodLengthRatio"] - 0.29) * 12.0, -1.5, 2.0)
    scores["coupe"] += clamp((0.98 - profile["groundClearanceRatio"]) * 6.5, -2.0, 2.0)
    scores["coupe"] += clamp((0.97 - profile["roofHeightRatio"]) * 14.0, -2.0, 2.0)
    scores["coupe"] += clamp((0.60 - profile["hoodHeightRatio"]) * 5.0, -1.2, 1.2)

    if hint_archetype in VALID_ARCHETYPES:
        scores[hint_archetype] += 0.45

    ranked = sorted(VALID_ARCHETYPES, key=lambda a: scores[a], reverse=True)
    margin = clamp((scores[ranked[0]] - scores[ranked[1]]) / 6.0, 0.0, 1.0)
    return ranked[0], margin


def analyze_image_bytes(
    image_bytes: bytes,
    hint_archetype: Optional[str] = None,
) -> Dict[str, Any]:
    start = time.perf_counter()
    import numpy as np  # type: ignore[import-not-found]
    from PIL import Image  # type: ignore[import-not-found]

    fallback_arch = hint_archetype if hint_archetype in VALID_ARCHETYPES else "sedan"

    with Image.open(io.BytesIO(image_bytes)) as img:
        rgba_img = img.convert("RGBA")
        src_w, src_h = rgba_img.size
        if src_w < 8 or src_h < 8:
            return {
                "profile": clamp_profile(None, fallback_arch),
                "inferredArchetype": fallback_arch,
                "dominantPaintHex": DEFAULT_PAINT_COLOR,
                "confidence": 0.0,
                "backendUsed": "cpu-wasm",
                "elapsedMs": round((time.perf_counter() - start) * 1000.0, 2),
                "coverageRatio": 0.0,
            }

        scale = min(1.0, OV_TENSOR_W / float(src_w), OV_TENSOR_H / float(src_h))
        dst_w = max(8, int(round(src_w * scale)))
        dst_h = max(8, int(round(src_h * scale)))
        if dst_w != src_w or dst_h != src_h:
            resample = getattr(Image, "Resampling", Image).BILINEAR
            rgba_img = rgba_img.resize((dst_w, dst_h), resample=resample)

        rgba = np.asarray(rgba_img, dtype=np.uint8)

    h, w = rgba.shape[:2]
    pixel_count = h * w

    _, sobel, backend_used = VISION_ENGINE.compute_luma_and_sobel(rgba)
    clusters, transparent_backdrop = _extract_border_clusters(rgba)

    if transparent_backdrop:
        raw_mask = rgba[:, :, 3] >= 128
        bg_dist_map = np.full((h, w), 160.0, dtype=np.float32)
    else:
        rgb_f = rgba[:, :, :3].astype(np.float32)
        centers = np.array([[c[0], c[1], c[2]] for c in clusters], dtype=np.float32)
        thresholds = np.array([c[3] for c in clusters], dtype=np.float32)
        dists = np.linalg.norm(rgb_f[:, :, None, :] - centers[None, None, :, :], axis=3)
        nearest_idx = np.argmin(dists, axis=2)
        ys, xs = np.indices((h, w))
        bg_dist_map = dists[ys, xs, nearest_idx]
        bg_thresh_map = thresholds[nearest_idx]

        guard_x = max(2, int(w * 0.025))
        guard_y = max(2, int(h * 0.025))
        near_edge = (ys < guard_y) | (ys >= h - guard_y) | (xs < guard_x) | (xs >= w - guard_x)
        opaque = rgba[:, :, 3] >= 20
        raw_mask = opaque & (
            (bg_dist_map > bg_thresh_map)
            | ((~near_edge) & (sobel > 0.24) & (bg_dist_map > bg_thresh_map * 0.45))
        )

    clean_mask = _erode_3x3(_dilate_3x3(raw_mask))
    clean_mask = _fill_interior_holes(clean_mask)
    clean_mask = _dilate_3x3(_erode_3x3(clean_mask))
    clean_mask = _keep_primary_component(clean_mask)

    fg_ys, fg_xs = np.where(clean_mask)
    fg_count = int(fg_ys.size)
    coverage_ratio = round(clamp(fg_count / max(1, pixel_count), 0.0, 1.0), 4)

    if fg_count < 24:
        return {
            "profile": clamp_profile(None, fallback_arch),
            "inferredArchetype": fallback_arch,
            "dominantPaintHex": DEFAULT_PAINT_COLOR,
            "confidence": round(clamp(coverage_ratio * 0.5, 0.0, 0.15), 4),
            "backendUsed": backend_used,
            "elapsedMs": round((time.perf_counter() - start) * 1000.0, 2),
            "coverageRatio": coverage_ratio,
        }

    min_x, max_x = int(fg_xs.min()), int(fg_xs.max())
    min_y, max_y = int(fg_ys.min()), int(fg_ys.max())
    bbox_w = max_x - min_x + 1
    bbox_h = max_y - min_y + 1

    if bbox_w < 8 or bbox_h < 6:
        return {
            "profile": clamp_profile(None, fallback_arch),
            "inferredArchetype": fallback_arch,
            "dominantPaintHex": DEFAULT_PAINT_COLOR,
            "confidence": round(clamp(coverage_ratio * 0.5, 0.0, 0.15), 4),
            "backendUsed": backend_used,
            "elapsedMs": round((time.perf_counter() - start) * 1000.0, 2),
            "coverageRatio": coverage_ratio,
        }

    raw_upper = [0.0] * CONTOUR_COLUMNS
    raw_lower = [0.0] * CONTOUR_COLUMNS
    valid_cols = [False] * CONTOUR_COLUMNS
    height_span = max(1, bbox_h - 1)

    for c in range(CONTOUR_COLUMNS):
        cx0 = min_x + (c * bbox_w) // CONTOUR_COLUMNS
        cx1 = max(cx0, min_x + ((c + 1) * bbox_w) // CONTOUR_COLUMNS - 1)
        tops: List[float] = []
        bots: List[float] = []
        for x in range(cx0, min(max_x, cx1) + 1):
            col_ys = np.where(clean_mask[min_y : max_y + 1, x])[0]
            if col_ys.size > 0:
                tops.append(float(min_y + int(col_ys[0])))
                bots.append(float(min_y + int(col_ys[-1])))
        if tops:
            valid_cols[c] = True
            raw_upper[c] = clamp((max_y - _median(tops, float(min_y))) / height_span, 0.0, 1.0)
            raw_lower[c] = clamp((max_y - _median(bots, float(max_y))) / height_span, 0.0, 1.0)

    valid_col_count = sum(1 for v in valid_cols if v)
    for c in range(CONTOUR_COLUMNS):
        if valid_cols[c]:
            continue
        left = c - 1
        while left >= 0 and not valid_cols[left]:
            left -= 1
        right = c + 1
        while right < CONTOUR_COLUMNS and not valid_cols[right]:
            right += 1
        if left >= 0 and right < CONTOUR_COLUMNS:
            t = (c - left) / float(right - left)
            raw_upper[c] = raw_upper[left] * (1.0 - t) + raw_upper[right] * t
            raw_lower[c] = raw_lower[left] * (1.0 - t) + raw_lower[right] * t
        elif left >= 0:
            raw_upper[c] = raw_upper[left]
            raw_lower[c] = raw_lower[left]
        elif right < CONTOUR_COLUMNS:
            raw_upper[c] = raw_upper[right]
            raw_lower[c] = raw_lower[right]

    left_quarter = sum(raw_upper[0:5]) / 5.0
    right_quarter = sum(raw_upper[11:16]) / 5.0
    left_tip = sum(raw_upper[0:2]) / 2.0
    right_tip = sum(raw_upper[14:16]) / 2.0

    max_upper = max(max(raw_upper), 0.01)
    roof_w_idx = 0.0
    roof_w_sum = 0.0
    for c, val in enumerate(raw_upper):
        if val >= max_upper * 0.85:
            roof_w_idx += (c / float(CONTOUR_COLUMNS - 1)) * val
            roof_w_sum += val
    roof_centroid = roof_w_idx / roof_w_sum if roof_w_sum > 0 else 0.5

    left_front_score = (
        (right_quarter - left_quarter) * 1.4
        + (right_tip - left_tip) * 0.7
        + (roof_centroid - 0.5) * 0.8
    )
    facing_left = left_front_score > 0.0
    upper = list(reversed(raw_upper)) if facing_left else list(raw_upper)
    lower = list(reversed(raw_lower)) if facing_left else list(raw_lower)

    aspect_ratio = bbox_w / float(max(1, bbox_h))
    roof_peak = max(max(upper), 0.5)
    roof_thresh = roof_peak * 0.88

    roof_rear_idx = 0
    for c in range(CONTOUR_COLUMNS):
        if upper[c] >= roof_thresh:
            roof_rear_idx = c
            break

    roof_front_idx = CONTOUR_COLUMNS - 1
    for c in range(CONTOUR_COLUMNS - 1, -1, -1):
        if upper[c] >= roof_thresh:
            roof_front_idx = c
            break

    if roof_front_idx < roof_rear_idx:
        roof_rear_idx, roof_front_idx = 5, 9

    hood_start = min(CONTOUR_COLUMNS - 3, max(10, roof_front_idx + 1))
    raw_hood_height = _median(upper[hood_start : CONTOUR_COLUMNS - 1], upper[CONTOUR_COLUMNS - 2])

    greenhouse_drop = max(0.14, roof_peak - raw_hood_height)
    upper_glass_thresh = roof_peak - greenhouse_drop * 0.15
    lower_glass_thresh = raw_hood_height + greenhouse_drop * 0.18

    t_roof_front = _find_forward_crossing(upper, roof_front_idx, upper_glass_thresh)
    t_windshield_base = max(
        t_roof_front + 0.04,
        _find_forward_crossing(upper, roof_front_idx, lower_glass_thresh),
    )

    rear_end_samples = upper[1 : max(3, roof_rear_idx)]
    raw_rear_deck = _median(rear_end_samples, upper[1]) if rear_end_samples else upper[0]
    rear_drop = max(0.14, roof_peak - raw_rear_deck)
    rear_upper_thresh = roof_peak - rear_drop * 0.15
    rear_lower_thresh = max(0.55, raw_rear_deck + rear_drop * 0.2)

    t_roof_rear = _find_backward_crossing(upper, roof_rear_idx, rear_upper_thresh)
    t_rear_base = (
        0.04
        if upper[1] >= roof_peak * 0.8
        else min(t_roof_rear - 0.03, _find_backward_crossing(upper, roof_rear_idx, rear_lower_thresh))
    )

    windshield_run = max(0.03, t_windshield_base - t_roof_front)
    rear_slope_run = max(0.02, t_roof_rear - t_rear_base)

    mid_clearance = _median(lower[5:11], 0.1)
    min_wheel_bottom = min(_median(lower[2:5], 0.0), _median(lower[11:14], 0.0))

    arch_y0 = max(min_y, int(math.floor(max_y - bbox_h * 0.45)))
    arch_y1 = min(max_y, int(math.ceil(max_y - bbox_h * 0.05)))
    arch_edges: List[float] = []
    for y in range(arch_y0, arch_y1 + 1):
        for x in range(min_x, max_x + 1):
            rel_x = (x - min_x) / float(max(1, bbox_w - 1))
            if ((0.12 <= rel_x <= 0.34) or (0.66 <= rel_x <= 0.88)) and clean_mask[y, x]:
                arch_edges.append(float(sobel[y, x]))
    mean_arch_edge = sum(arch_edges) / len(arch_edges) if arch_edges else 0.18

    hood_nose_drop = max(0.0, raw_hood_height - upper[CONTOUR_COLUMNS - 1])
    wheel_arch_relief = max(0.0, mid_clearance - min_wheel_bottom)
    raw_clearance_ratio = (
        0.7 + (mid_clearance - 0.05) * 3.8
        if mid_clearance > 0.02
        else 1.0 + (2.95 - aspect_ratio) * 0.22
    )

    raw_profile = {
        "hoodHeightRatio": raw_hood_height,
        "hoodLengthRatio": 1.0 - t_windshield_base,
        "roofHeightRatio": 1.0 + (3.0 - aspect_ratio) * 0.14,
        "cabinLengthRatio": t_windshield_base - t_rear_base,
        "windshieldRake": 0.12 + windshield_run * 2.1,
        "rearSlope": (
            0.1 + rear_slope_run * 0.8
            if upper[1] >= roof_peak * 0.82
            else 0.12 + rear_slope_run * 1.45
        ),
        "fenderFlare": 0.18 + wheel_arch_relief * 2.2 + mean_arch_edge * 0.45,
        "noseTaper": 0.08 + hood_nose_drop * 0.75 + max(0.0, aspect_ratio - 2.8) * 0.08,
        "groundClearanceRatio": raw_clearance_ratio,
    }
    profile = clamp_profile(raw_profile, fallback_arch)

    inferred_archetype, arch_margin = _infer_archetype(profile, aspect_ratio, upper, hint_archetype)
    dominant_paint_hex, paint_purity = _sample_dominant_paint_hex(
        rgba,
        clean_mask,
        min_x,
        max_x,
        min_y,
        max_y,
        clusters,
        transparent_backdrop,
    )

    coverage_score = (
        coverage_ratio / 0.05
        if coverage_ratio < 0.05
        else (clamp((1.0 - coverage_ratio) / 0.12, 0.2, 1.0) if coverage_ratio > 0.88 else 1.0)
    )
    aspect_score = (
        1.0
        if 1.7 <= aspect_ratio <= 4.6
        else clamp(1.0 - min(abs(aspect_ratio - 1.7), abs(aspect_ratio - 4.6)) * 0.4, 0.2, 1.0)
    )
    contour_completeness = valid_col_count / float(CONTOUR_COLUMNS)
    mean_fg_contrast = float(bg_dist_map[clean_mask].mean()) if fg_count > 0 else 0.0
    contrast_score = clamp((mean_fg_contrast - 22.0) / 110.0, 0.25, 1.0)

    confidence = round(
        clamp(
            coverage_score * 0.28
            + aspect_score * 0.22
            + contour_completeness * 0.18
            + contrast_score * 0.16
            + (0.45 + 0.55 * paint_purity) * 0.10
            + (0.40 + 0.60 * arch_margin) * 0.06,
            0.0,
            0.98,
        ),
        4,
    )

    return {
        "profile": profile,
        "inferredArchetype": inferred_archetype,
        "dominantPaintHex": dominant_paint_hex,
        "confidence": confidence,
        "backendUsed": backend_used,
        "elapsedMs": round((time.perf_counter() - start) * 1000.0, 2),
        "coverageRatio": coverage_ratio,
    }


def _parse_multipart_upload(
    content_type: str,
    body: bytes,
) -> Tuple[Optional[bytes], Optional[str]]:
    header_block = f"Content-Type: {content_type}\r\nMIME-Version: 1.0\r\n\r\n".encode("utf-8")
    msg = BytesParser(policy=email_policy_default).parsebytes(header_block + body)
    if not msg.is_multipart():
        return None, None

    image_bytes: Optional[bytes] = None
    hint_archetype: Optional[str] = None

    for part in msg.iter_parts():
        name = part.get_param("name", header="content-disposition")
        filename = part.get_filename()
        payload = part.get_payload(decode=True)
        if payload is None:
            continue
        if name == "hintArchetype":
            hint_archetype = payload.decode("utf-8", errors="ignore").strip().lower()
        elif filename or name in ("file", "image", "photo"):
            if image_bytes is None:
                image_bytes = payload

    return image_bytes, hint_archetype


class LocalNpuBridgeHandler(BaseHTTPRequestHandler):
    server_version = "TorqrixLocalNPUBridge/1.0"

    def _check_origin(self) -> Tuple[bool, Optional[str]]:
        origin = self.headers.get("Origin")
        if origin is None:
            return True, None
        if is_allowed_origin(origin):
            return True, origin.strip()
        return False, None

    def _send_cors_headers(self, allowed_origin: Optional[str]) -> None:
        if allowed_origin:
            self.send_header("Access-Control-Allow-Origin", allowed_origin)
            self.send_header("Vary", "Origin")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type, Accept")
            self.send_header("Access-Control-Max-Age", "600")

    def _send_json(
        self,
        status: int,
        payload: Dict[str, Any],
        allowed_origin: Optional[str] = None,
    ) -> None:
        raw = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self._send_cors_headers(allowed_origin)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(raw)

    def do_OPTIONS(self) -> None:  # noqa: N802
        ok, allowed_origin = self._check_origin()
        if not ok:
            self._send_json(HTTPStatus.FORBIDDEN, {"error": "Origin not allowed."})
            return
        self.send_response(HTTPStatus.NO_CONTENT)
        self._send_cors_headers(allowed_origin)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self) -> None:  # noqa: N802
        ok, allowed_origin = self._check_origin()
        if not ok:
            self._send_json(HTTPStatus.FORBIDDEN, {"error": "Origin not allowed."})
            return

        path = urlsplit(self.path).path
        if path != "/health":
            self._send_json(HTTPStatus.NOT_FOUND, {"error": "Not found."}, allowed_origin)
            return

        ov_available, devices = probe_openvino_devices()
        preferred_backend, preferred_device = select_backend_from_devices(devices)
        port = self.server.server_address[1]

        self._send_json(
            HTTPStatus.OK,
            {
                "ok": True,
                "status": "online",
                "service": "torqrix-local-npu-bridge",
                "host": LOOPBACK_HOST,
                "port": port,
                "openvinoAvailable": ov_available,
                "devices": devices,
                "preferredDevice": preferred_device,
                "preferredBackend": preferred_backend,
                "hasNpu": any(d == "NPU" or d.startswith("NPU.") for d in devices),
                "hasGpu": any(d == "GPU" or d.startswith("GPU.") for d in devices),
                "hasCpu": any(d == "CPU" or d.startswith("CPU.") for d in devices),
            },
            allowed_origin,
        )

    def do_POST(self) -> None:  # noqa: N802
        ok, allowed_origin = self._check_origin()
        if not ok:
            self._send_json(HTTPStatus.FORBIDDEN, {"error": "Origin not allowed."})
            return

        path = urlsplit(self.path).path
        if path != "/analyze":
            self._send_json(HTTPStatus.NOT_FOUND, {"error": "Not found."}, allowed_origin)
            return

        content_length_raw = self.headers.get("Content-Length")
        if content_length_raw is None:
            self._send_json(
                HTTPStatus.LENGTH_REQUIRED,
                {"error": "Content-Length header is required."},
                allowed_origin,
            )
            return

        try:
            content_length = int(content_length_raw)
        except ValueError:
            self._send_json(
                HTTPStatus.BAD_REQUEST,
                {"error": "Invalid Content-Length header."},
                allowed_origin,
            )
            return

        if content_length <= 0:
            self._send_json(
                HTTPStatus.BAD_REQUEST,
                {"error": "Request body cannot be empty."},
                allowed_origin,
            )
            return

        # Base64 JSON expands raw binary size by ~33%; allow overhead while strictly capping decoded bytes at 15MB.
        max_wire_bytes = int(MAX_UPLOAD_BYTES * 1.4) + 65536
        if content_length > max_wire_bytes:
            self._send_json(
                HTTPStatus.REQUEST_ENTITY_TOO_LARGE,
                {"error": f"Payload exceeds {MAX_UPLOAD_BYTES // (1024 * 1024)}MB safety limit."},
                allowed_origin,
            )
            return

        body = self.rfile.read(content_length)
        content_type = self.headers.get("Content-Type", "application/octet-stream")
        mime_lower = content_type.split(";", 1)[0].strip().lower()

        image_bytes: Optional[bytes] = None
        hint_archetype: Optional[str] = None

        if mime_lower == "application/json":
            try:
                payload = json.loads(body.decode("utf-8"))
            except Exception:
                self._send_json(
                    HTTPStatus.BAD_REQUEST,
                    {"error": "Malformed JSON payload."},
                    allowed_origin,
                )
                return

            if not isinstance(payload, dict) or not isinstance(payload.get("imageBase64"), str):
                self._send_json(
                    HTTPStatus.BAD_REQUEST,
                    {"error": "JSON payload must include string field 'imageBase64'."},
                    allowed_origin,
                )
                return

            b64_text = DATA_URL_PREFIX_RE.sub("", payload["imageBase64"].strip())
            try:
                image_bytes = base64.b64decode(b64_text, validate=True)
            except (binascii.Error, ValueError):
                self._send_json(
                    HTTPStatus.BAD_REQUEST,
                    {"error": "Invalid base64 encoding in 'imageBase64'."},
                    allowed_origin,
                )
                return

            raw_hint = payload.get("hintArchetype")
            if isinstance(raw_hint, str):
                hint_archetype = raw_hint.strip().lower()
        elif mime_lower == "multipart/form-data":
            image_bytes, hint_archetype = _parse_multipart_upload(content_type, body)
        else:
            # Raw image bytes upload (image/jpeg, image/png, image/webp, application/octet-stream).
            image_bytes = body

        if not image_bytes:
            self._send_json(
                HTTPStatus.BAD_REQUEST,
                {"error": "No image data found in request."},
                allowed_origin,
            )
            return

        if len(image_bytes) > MAX_UPLOAD_BYTES:
            self._send_json(
                HTTPStatus.REQUEST_ENTITY_TOO_LARGE,
                {"error": f"Image exceeds {MAX_UPLOAD_BYTES // (1024 * 1024)}MB safety limit."},
                allowed_origin,
            )
            return

        try:
            result = analyze_image_bytes(image_bytes, hint_archetype=hint_archetype)
        except ImportError as exc:
            self._send_json(
                HTTPStatus.SERVICE_UNAVAILABLE,
                {
                    "error": (
                        f"Missing optional Python dependency ({exc}). "
                        "Install with: pip install -r scripts/requirements-npu.txt"
                    )
                },
                allowed_origin,
            )
            return
        except Exception as exc:
            self._send_json(
                HTTPStatus.BAD_REQUEST,
                {"error": f"Unable to decode or analyze image: {exc}"},
                allowed_origin,
            )
            return

        self._send_json(HTTPStatus.OK, result, allowed_origin)

    def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
        # Keep console output concise and clean.
        print(f"[torqrix-npu-bridge] {self.address_string()} - {format % args}")


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Torqrix local OpenVINO NPU/iGPU vision bridge (strictly loopback 127.0.0.1)."
    )
    parser.add_argument(
        "--port",
        type=int,
        default=DEFAULT_PORT,
        help=f"Loopback TCP port (1..65535, default: {DEFAULT_PORT})",
    )
    args = parser.parse_args()
    if not (1 <= args.port <= 65535):
        raise SystemExit("--port must be an integer between 1 and 65535.")

    ov_available, devices = probe_openvino_devices()
    backend, preferred_device = select_backend_from_devices(devices)
    server = ThreadingHTTPServer((LOOPBACK_HOST, args.port), LocalNpuBridgeHandler)

    print(
        f"[torqrix-npu-bridge] Listening strictly on http://{LOOPBACK_HOST}:{args.port} "
        f"(openvino={ov_available}, devices={devices}, preferred={preferred_device}/{backend})"
    )
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n[torqrix-npu-bridge] Shutting down.")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
