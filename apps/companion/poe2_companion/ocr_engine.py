from __future__ import annotations

import threading
from dataclasses import dataclass
from typing import Optional

import numpy as np
from PIL import Image, ImageFilter, ImageOps


@dataclass(frozen=True)
class OcrBox:
    text: str
    confidence: float
    x1: float
    y1: float
    x2: float
    y2: float

    @property
    def y_center(self) -> float:
        return (self.y1 + self.y2) * 0.5

    @property
    def x_center(self) -> float:
        return (self.x1 + self.x2) * 0.5

    @property
    def height(self) -> float:
        return max(1.0, self.y2 - self.y1)


@dataclass(frozen=True)
class OcrRow:
    text: str
    boxes: tuple[OcrBox, ...]
    y_center: float


def preprocess_poe_crop(image: Image.Image, upscale_small: bool = True) -> Image.Image:
    """Enhance dark-UI PoE 2 tooltip/label crops for high-accuracy RapidOCR reading."""
    rgb = image.convert("RGB")
    w, h = rgb.size

    # Upscale small UI crops so thin Fontin strokes and colons ':' resolve cleanly
    if upscale_small:
        scale = 1.0
        if h < 60 or w < 160:
            scale = 3.0
        elif h < 220:
            scale = 2.0
        elif h < 420:
            scale = 1.5
        if scale > 1.0:
            rgb = rgb.resize(
                (max(1, int(round(w * scale))), max(1, int(round(h * scale)))),
                Image.Resampling.LANCZOS,
            )

    # Gentle autocontrast + light sharpen preserves gold/cream letters on obsidian background
    enhanced = ImageOps.autocontrast(rgb, cutoff=1)
    enhanced = enhanced.filter(ImageFilter.UnsharpMask(radius=1.0, percent=115, threshold=2))

    # Pad with dark obsidian border so characters near ROI edges are never clipped by detector
    padded = ImageOps.expand(enhanced, border=16, fill=(10, 10, 12))
    return padded


def group_boxes_into_rows(boxes: list[OcrBox], min_confidence: float = 0.25) -> list[OcrRow]:
    """Group OCR detections that share the same visual line into left-to-right rows."""
    filtered = [b for b in boxes if b.text.strip() and b.confidence >= min_confidence]
    if not filtered:
        return []

    filtered.sort(key=lambda b: (b.y_center, b.x1))
    rows: list[list[OcrBox]] = []

    for box in filtered:
        placed = False
        for row in rows:
            avg_y = sum(b.y_center for b in row) / len(row)
            avg_h = sum(b.height for b in row) / len(row)
            if abs(box.y_center - avg_y) <= max(8.0, avg_h * 0.58):
                row.append(box)
                placed = True
                break
        if not placed:
            rows.append([box])

    out: list[OcrRow] = []
    for row in rows:
        row.sort(key=lambda b: b.x1)
        y_avg = sum(b.y_center for b in row) / len(row)
        joined = "  ".join(b.text.strip() for b in row)
        out.append(OcrRow(text=joined, boxes=tuple(row), y_center=y_avg))

    out.sort(key=lambda r: r.y_center)
    return out


class RapidOcrEngine:
    """Thread-safe, lazy-loaded wrapper around rapidocr-onnxruntime."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._engine = None

    def warmup_async(self) -> None:
        threading.Thread(target=self._ensure_loaded, daemon=True, name="RapidOCR-Warmup").start()

    def _ensure_loaded(self):
        if self._engine is not None:
            return self._engine
        with self._lock:
            if self._engine is None:
                from rapidocr_onnxruntime import RapidOCR

                self._engine = RapidOCR()
        return self._engine

    def read_boxes(
        self,
        image: Image.Image,
        *,
        preprocess: bool = True,
        min_confidence: float = 0.25,
    ) -> list[OcrBox]:
        engine = self._ensure_loaded()
        target = preprocess_poe_crop(image) if preprocess else image.convert("RGB")
        arr = np.asarray(target)

        with self._lock:
            result, _ = engine(arr)

        if not result:
            return []

        boxes: list[OcrBox] = []
        for entry in result:
            # rapidocr_onnxruntime returns [quad_points, text, confidence]
            if not entry or len(entry) < 3:
                continue
            pts, text, conf = entry[0], str(entry[1] or "").strip(), float(entry[2] or 0.0)
            if not text or conf < min_confidence:
                continue
            xs = [float(p[0]) for p in pts]
            ys = [float(p[1]) for p in pts]
            boxes.append(
                OcrBox(
                    text=text,
                    confidence=conf,
                    x1=min(xs),
                    y1=min(ys),
                    x2=max(xs),
                    y2=max(ys),
                )
            )
        return boxes

    def read_rows(
        self,
        image: Image.Image,
        *,
        preprocess: bool = True,
        min_confidence: float = 0.25,
    ) -> list[OcrRow]:
        boxes = self.read_boxes(image, preprocess=preprocess, min_confidence=min_confidence)
        return group_boxes_into_rows(boxes, min_confidence=min_confidence)

    def read_lines(
        self,
        image: Image.Image,
        *,
        preprocess: bool = True,
        min_confidence: float = 0.25,
    ) -> list[str]:
        return [row.text for row in self.read_rows(image, preprocess=preprocess, min_confidence=min_confidence)]
