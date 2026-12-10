from __future__ import annotations

import ctypes
import os
from dataclasses import dataclass
from typing import Optional

import mss
from PIL import Image

from .config import RoiBox, RoiCalibration

_DPI_INITIALIZED = False


def enable_windows_dpi_awareness() -> None:
    """Ensure physical-pixel parity between Windows mss capture and Tkinter UI."""
    global _DPI_INITIALIZED
    if _DPI_INITIALIZED or os.name != "nt":
        return
    _DPI_INITIALIZED = True
    try:
        # PROCESS_PER_MONITOR_DPI_AWARE = 2
        ctypes.windll.shcore.SetProcessDpiAwareness(2)
    except Exception:
        try:
            ctypes.windll.user32.SetProcessDPIAware()
        except Exception:
            pass


@dataclass(frozen=True)
class VirtualDesktop:
    left: int
    top: int
    width: int
    height: int
    signature: str


@dataclass
class CapturedCrops:
    want_img: Image.Image
    have_img: Image.Image
    book_img: Image.Image
    book_img_padded: Optional[Image.Image] = None
    composite_img: Optional[Image.Image] = None


# Extra capture margin around the Order Book ROI to tolerate PoE 2's mouse-anchored tooltip drift
_BOOK_PAD_LEFT = 70
_BOOK_PAD_RIGHT = 70
_BOOK_PAD_TOP = 110
_BOOK_PAD_BOTTOM = 55


def get_virtual_desktop() -> VirtualDesktop:
    enable_windows_dpi_awareness()
    with mss.mss() as sct:
        virt = sct.monitors[0]
        parts = [f"{m['width']}x{m['height']}@{m['left']},{m['top']}" for m in sct.monitors[1:]]
        sig = ";".join(parts) if parts else f"{virt['width']}x{virt['height']}@{virt['left']},{virt['top']}"
        return VirtualDesktop(
            left=int(virt["left"]),
            top=int(virt["top"]),
            width=int(virt["width"]),
            height=int(virt["height"]),
            signature=sig,
        )


def capture_virtual_desktop() -> tuple[Image.Image, VirtualDesktop]:
    """Capture the entire virtual desktop as a single RGB PIL Image."""
    enable_windows_dpi_awareness()
    with mss.mss() as sct:
        virt = sct.monitors[0]
        parts = [f"{m['width']}x{m['height']}@{m['left']},{m['top']}" for m in sct.monitors[1:]]
        sig = ";".join(parts) if parts else f"{virt['width']}x{virt['height']}@{virt['left']},{virt['top']}"
        raw = sct.grab(virt)
        img = Image.frombytes("RGB", raw.size, raw.rgb)
        vd = VirtualDesktop(
            left=int(virt["left"]),
            top=int(virt["top"]),
            width=int(virt["width"]),
            height=int(virt["height"]),
            signature=sig,
        )
        return img, vd


def capture_roi_box(box: RoiBox) -> Image.Image:
    enable_windows_dpi_awareness()
    with mss.mss() as sct:
        raw = sct.grab(box.to_mss_dict())
        return Image.frombytes("RGB", raw.size, raw.rgb)


def capture_calibrated_rois(rois: RoiCalibration) -> CapturedCrops:
    """Atomically capture all 3 calibrated ROIs from a single bounding-box grab."""
    result = capture_multiple_roi_layouts([("Layout 1", rois)])
    return result[0][1]


def capture_multiple_roi_layouts(
    layouts: list[tuple[str, RoiCalibration]],
) -> list[tuple[str, CapturedCrops]]:
    """
    Atomically capture all calibrated ROI layouts in ONE bounding-box grab.
    This guarantees both Layout 1 and Layout 2 come from the exact same instant
    before the user releases Alt.
    """
    valid_layouts = [(name, r) for name, r in layouts if r.is_complete()]
    if not valid_layouts:
        raise ValueError("ROI calibration is incomplete — run the ROI Calibration Wizard first.")

    enable_windows_dpi_awareness()
    with mss.mss() as sct:
        virt = sct.monitors[0]
        v_left = int(virt["left"])
        v_top = int(virt["top"])
        v_right = v_left + int(virt["width"])
        v_bottom = v_top + int(virt["height"])

        min_left = v_right
        min_top = v_bottom
        max_right = v_left
        max_bottom = v_top

        for _, rois in valid_layouts:
            assert rois.want_label and rois.have_label and rois.order_book
            for b in (rois.want_label, rois.have_label):
                min_left = min(min_left, b.left)
                min_top = min(min_top, b.top)
                max_right = max(max_right, b.left + b.width)
                max_bottom = max(max_bottom, b.top + b.height)
            # Include cursor-drift padding around the Order Book ROI in the same atomic grab
            ob = rois.order_book
            min_left = min(min_left, ob.left - _BOOK_PAD_LEFT)
            min_top = min(min_top, ob.top - _BOOK_PAD_TOP)
            max_right = max(max_right, ob.left + ob.width + _BOOK_PAD_RIGHT)
            max_bottom = max(max_bottom, ob.top + ob.height + _BOOK_PAD_BOTTOM)

        # Clamp to virtual desktop bounds so mss.grab never fails near monitor edges
        min_left = max(v_left, min_left)
        min_top = max(v_top, min_top)
        max_right = min(v_right, max_right)
        max_bottom = min(v_bottom, max_bottom)

        union_box = {
            "left": min_left,
            "top": min_top,
            "width": max(1, max_right - min_left),
            "height": max(1, max_bottom - min_top),
        }

        raw = sct.grab(union_box)
        composite = Image.frombytes("RGB", raw.size, raw.rgb)

    out: list[tuple[str, CapturedCrops]] = []
    for name, rois in valid_layouts:
        crops = crop_rois_from_image(
            composite,
            rois,
            origin_left=min_left,
            origin_top=min_top,
        )
        out.append((name, crops))
    return out


def crop_rois_from_image(
    image: Image.Image,
    rois: RoiCalibration,
    origin_left: int = 0,
    origin_top: int = 0,
) -> CapturedCrops:
    """Crop the 3 calibrated ROIs out of a full-screen or union-bounded PIL image."""
    if not rois.is_complete():
        raise ValueError("ROI calibration is incomplete.")
    assert rois.want_label and rois.have_label and rois.order_book

    def _crop(box: RoiBox, pad_l: int = 0, pad_t: int = 0, pad_r: int = 0, pad_b: int = 0) -> Image.Image:
        x1 = max(0, min(image.width - 1, box.left - origin_left - pad_l))
        y1 = max(0, min(image.height - 1, box.top - origin_top - pad_t))
        x2 = max(x1 + 1, min(image.width, box.left - origin_left + box.width + pad_r))
        y2 = max(y1 + 1, min(image.height, box.top - origin_top + box.height + pad_b))
        return image.crop((x1, y1, x2, y2))

    return CapturedCrops(
        want_img=_crop(rois.want_label),
        have_img=_crop(rois.have_label),
        book_img=_crop(rois.order_book),
        book_img_padded=_crop(
            rois.order_book,
            pad_l=_BOOK_PAD_LEFT,
            pad_t=_BOOK_PAD_TOP,
            pad_r=_BOOK_PAD_RIGHT,
            pad_b=_BOOK_PAD_BOTTOM,
        ),
        composite_img=image,
    )
