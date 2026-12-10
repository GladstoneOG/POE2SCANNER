from __future__ import annotations

import tkinter as tk
from dataclasses import dataclass
from typing import Callable, Optional

from PIL import Image, ImageEnhance, ImageTk

from .capture import VirtualDesktop, capture_virtual_desktop
from .config import RoiBox, RoiCalibration


@dataclass(frozen=True)
class _StepSpec:
    key: str  # "want_label" | "have_label" | "order_book"
    title: str
    hint: str
    color: str


_ALL_STEPS: list[_StepSpec] = [
    _StepSpec(
        key="want_label",
        title='Step 1 of 3 — Draw box around "I WANT" Item Name',
        hint='Drag tightly around the selected "I Want" currency name (top slot in PoE 2 Currency Exchange).',
        color="#38bdf8",
    ),
    _StepSpec(
        key="have_label",
        title='Step 2 of 3 — Draw box around "I HAVE" Item Name',
        hint='Drag tightly around the selected "I Have" currency name (bottom slot in PoE 2 Currency Exchange).',
        color="#f59e0b",
    ),
    _StepSpec(
        key="order_book",
        title="Step 3 of 3 — Draw a Generous Box Around the Order Book Area",
        hint="Cover from above 'Market Ratio' down below 'Competing Trades' — the parser auto-locates 'Available Trades' and ignores outside text.",
        color="#10b981",
    ),
]


class RoiCalibrationWizard:
    """
    Freeze-frame virtual-desktop ROI wizard.

    Supports an optional countdown so the user can alt-tab into PoE 2 and hold Alt
    over the Market Ratio tooltip before the screen freezes for calm box drawing.
    """

    def __init__(
        self,
        root: tk.Tk,
        existing: RoiCalibration,
        on_complete: Callable[[RoiCalibration], None],
        on_cancel: Optional[Callable[[], None]] = None,
        single_key: Optional[str] = None,
        delay_seconds: int = 3,
        layout_label: str = "Layout 1",
    ) -> None:
        self._root = root
        self._existing = existing
        self._on_complete = on_complete
        self._on_cancel = on_cancel
        self._delay_seconds = max(0, delay_seconds)
        self._layout_label = layout_label

        if single_key:
            self._steps = [s for s in _ALL_STEPS if s.key == single_key]
        else:
            self._steps = list(_ALL_STEPS)

        self._step_idx = 0
        self._results: dict[str, Optional[RoiBox]] = {
            "want_label": existing.want_label,
            "have_label": existing.have_label,
            "order_book": existing.order_book,
        }

        self._countdown_win: Optional[tk.Toplevel] = None
        self._overlay: Optional[tk.Toplevel] = None
        self._canvas: Optional[tk.Canvas] = None
        self._bg_photo: Optional[ImageTk.PhotoImage] = None
        self._vd: Optional[VirtualDesktop] = None

        self._drag_start: Optional[tuple[int, int]] = None
        self._drag_rect_id: Optional[int] = None
        self._banner_title_var: Optional[tk.StringVar] = None
        self._banner_hint_var: Optional[tk.StringVar] = None
        self._banner_frame: Optional[tk.Frame] = None

    def start(self) -> None:
        if self._delay_seconds > 0:
            self._run_countdown(self._delay_seconds)
        else:
            self._freeze_and_open()

    def _run_countdown(self, remaining: int) -> None:
        if self._countdown_win is None:
            win = tk.Toplevel(self._root)
            win.overrideredirect(True)
            win.attributes("-topmost", True)
            win.configure(bg="#d4af37")
            inner = tk.Frame(win, bg="#111116", padx=20, pady=14)
            inner.pack(padx=2, pady=2)
            self._cd_label = tk.Label(
                inner,
                text="",
                bg="#111116",
                fg="#fbbf24",
                font=("Segoe UI", 13, "bold"),
            )
            self._cd_label.pack()
            tk.Label(
                inner,
                text="Switch to PoE 2, open Currency Exchange, and HOLD ALT over Market Ratio",
                bg="#111116",
                fg="#d4d4d8",
                font=("Segoe UI", 9),
            ).pack(pady=(4, 0))
            win.update_idletasks()
            sw = win.winfo_screenwidth()
            w = win.winfo_reqwidth()
            win.geometry(f"+{max(20, (sw - w) // 2)}+36")
            self._countdown_win = win

        if remaining <= 0:
            self._destroy_countdown()
            # Tiny delay so countdown pill fully disappears before mss grabs the desktop
            self._root.after(80, self._freeze_and_open)
            return

        self._cd_label.configure(
            text=f"Freezing screen for {self._layout_label} calibration in {remaining}..."
        )
        self._root.after(1000, lambda: self._run_countdown(remaining - 1))

    def _destroy_countdown(self) -> None:
        if self._countdown_win is not None:
            try:
                self._countdown_win.destroy()
            except Exception:
                pass
            self._countdown_win = None

    def _freeze_and_open(self) -> None:
        img, vd = capture_virtual_desktop()
        self._vd = vd

        # Slightly dim the frozen screenshot so drawn neon boxes pop clearly
        dimmed = ImageEnhance.Brightness(img).enhance(0.68)

        win = tk.Toplevel(self._root)
        win.overrideredirect(True)
        win.attributes("-topmost", True)
        win.geometry(f"{vd.width}x{vd.height}+{vd.left}+{vd.top}")
        win.configure(cursor="crosshair", bg="#000000")

        canvas = tk.Canvas(
            win,
            width=vd.width,
            height=vd.height,
            highlightthickness=0,
            bd=0,
            bg="#000000",
        )
        canvas.pack(fill="both", expand=True)

        self._bg_photo = ImageTk.PhotoImage(dimmed)
        canvas.create_image(0, 0, anchor="nw", image=self._bg_photo)

        # Floating top instruction banner positioned on primary monitor (offset relative to virtual desktop)
        self._banner_title_var = tk.StringVar()
        self._banner_hint_var = tk.StringVar()
        banner = tk.Frame(win, bg="#111116", highlightbackground="#d4af37", highlightthickness=2, padx=18, pady=10)
        tk.Label(
            banner,
            textvariable=self._banner_title_var,
            bg="#111116",
            fg="#fbbf24",
            font=("Segoe UI", 12, "bold"),
        ).pack(anchor="w")
        tk.Label(
            banner,
            textvariable=self._banner_hint_var,
            bg="#111116",
            fg="#e4e4e7",
            font=("Segoe UI", 9),
        ).pack(anchor="w", pady=(2, 0))
        tk.Label(
            banner,
            text="Left-drag to draw box  ·  Backspace: undo step  ·  Esc: cancel",
            bg="#111116",
            fg="#a1a1aa",
            font=("Segoe UI", 8),
        ).pack(anchor="w", pady=(4, 0))

        primary_x = max(24, -vd.left + 40)
        primary_y = max(20, -vd.top + 24)
        canvas.create_window(primary_x, primary_y, anchor="nw", window=banner)
        self._banner_frame = banner

        self._overlay = win
        self._canvas = canvas

        canvas.bind("<ButtonPress-1>", self._on_press)
        canvas.bind("<B1-Motion>", self._on_drag)
        canvas.bind("<ButtonRelease-1>", self._on_release)
        win.bind("<Escape>", lambda _e: self._cancel())
        win.bind("<BackSpace>", lambda _e: self._undo_step())

        self._refresh_step_ui()
        win.focus_force()

    def _current_step(self) -> _StepSpec:
        return self._steps[self._step_idx]

    def _refresh_step_ui(self) -> None:
        if not self._canvas or not self._vd:
            return
        step = self._current_step()
        if self._banner_title_var:
            self._banner_title_var.set(f"[{self._layout_label}]  {step.title}")
        if self._banner_hint_var:
            self._banner_hint_var.set(step.hint)
        if self._banner_frame:
            self._banner_frame.configure(highlightbackground=step.color)

        # Redraw existing / already-captured boxes
        self._canvas.delete("saved_box")
        for spec in _ALL_STEPS:
            box = self._results.get(spec.key)
            if not box:
                continue
            cx1 = box.left - self._vd.left
            cy1 = box.top - self._vd.top
            cx2 = cx1 + box.width
            cy2 = cy1 + box.height
            dash = (6, 4) if spec.key == step.key else ()
            self._canvas.create_rectangle(
                cx1, cy1, cx2, cy2,
                outline=spec.color,
                width=2,
                dash=dash,
                tags="saved_box",
            )
            label_text = {
                "want_label": "I WANT",
                "have_label": "I HAVE",
                "order_book": "ORDER BOOK",
            }[spec.key]
            self._canvas.create_text(
                cx1 + 4,
                max(10, cy1 - 12),
                text=label_text,
                fill=spec.color,
                anchor="w",
                font=("Segoe UI", 9, "bold"),
                tags="saved_box",
            )

    def _on_press(self, event: tk.Event) -> None:
        if not self._canvas:
            return
        self._drag_start = (int(event.x), int(event.y))
        if self._drag_rect_id is not None:
            self._canvas.delete(self._drag_rect_id)
        step = self._current_step()
        self._drag_rect_id = self._canvas.create_rectangle(
            event.x, event.y, event.x, event.y,
            outline=step.color,
            width=3,
        )

    def _on_drag(self, event: tk.Event) -> None:
        if not self._canvas or not self._drag_start or self._drag_rect_id is None:
            return
        x0, y0 = self._drag_start
        self._canvas.coords(self._drag_rect_id, x0, y0, int(event.x), int(event.y))

    def _on_release(self, event: tk.Event) -> None:
        if not self._canvas or not self._drag_start or not self._vd:
            return
        x0, y0 = self._drag_start
        x1, y1 = int(event.x), int(event.y)
        self._drag_start = None
        if self._drag_rect_id is not None:
            self._canvas.delete(self._drag_rect_id)
            self._drag_rect_id = None

        left = min(x0, x1)
        top = min(y0, y1)
        width = abs(x1 - x0)
        height = abs(y1 - y0)
        if width < 14 or height < 14:
            return

        step = self._current_step()
        self._results[step.key] = RoiBox(
            left=left + self._vd.left,
            top=top + self._vd.top,
            width=width,
            height=height,
        )

        self._step_idx += 1
        if self._step_idx >= len(self._steps):
            self._finish()
        else:
            self._refresh_step_ui()

    def _undo_step(self) -> None:
        if self._step_idx > 0:
            self._step_idx -= 1
            self._refresh_step_ui()

    def _finish(self) -> None:
        vd_sig = self._vd.signature if self._vd else ""
        self._close_overlay()
        calibration = RoiCalibration(
            want_label=self._results.get("want_label"),
            have_label=self._results.get("have_label"),
            order_book=self._results.get("order_book"),
            monitor_signature=vd_sig,
        )
        self._on_complete(calibration)

    def _cancel(self) -> None:
        self._destroy_countdown()
        self._close_overlay()
        if self._on_cancel:
            self._on_cancel()

    def _close_overlay(self) -> None:
        if self._overlay is not None:
            try:
                self._overlay.destroy()
            except Exception:
                pass
            self._overlay = None
        self._canvas = None
        self._bg_photo = None
