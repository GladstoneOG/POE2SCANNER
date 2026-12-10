from __future__ import annotations

import ctypes
import os
import tkinter as tk
from typing import Optional

# Win32 extended window style flags for a non-activating, click-through topmost HUD
_GWL_EXSTYLE = -20
_WS_EX_LAYERED = 0x00080000
_WS_EX_TRANSPARENT = 0x00000020
_WS_EX_TOPMOST = 0x00000008
_WS_EX_TOOLWINDOW = 0x00000080
_WS_EX_NOACTIVATE = 0x08000000


class HudToast:
    """Non-focus-stealing, click-through overlay banner for instant in-game scan feedback."""

    _ACCENTS = {
        "pushed": ("#10b981", "#052e1e", "LIVE BOOK PUSHED"),
        "quarantined": ("#f59e0b", "#2d1e07", "QUARANTINED OUTLIER"),
        "dry_run": ("#38bdf8", "#082538", "DRY RUN PREVIEW"),
        "error": ("#f43f5e", "#2d0b14", "SCAN ERROR"),
        "info": ("#d4af37", "#1e1a0d", "POE 2 COMPANION"),
    }

    def __init__(self, root: tk.Tk) -> None:
        self._root = root
        self._win: Optional[tk.Toplevel] = None
        self._hide_after_id: Optional[str] = None

    def show(self, status: str, title: str, detail: str = "", duration_ms: int = 3800) -> None:
        """Must be called from the Tk main thread (e.g. via root.after)."""
        self.hide()

        accent, badge_bg, badge_label = self._ACCENTS.get(status, self._ACCENTS["info"])

        win = tk.Toplevel(self._root)
        win.overrideredirect(True)
        win.attributes("-topmost", True)
        try:
            win.attributes("-alpha", 0.93)
        except Exception:
            pass
        win.configure(bg="#0d0d11")

        # Outer border card
        outer = tk.Frame(win, bg=accent, padx=1, pady=1)
        outer.pack(fill="both", expand=True)

        body = tk.Frame(outer, bg="#121218", padx=14, pady=10)
        body.pack(fill="both", expand=True)

        # Left status stripe
        stripe = tk.Frame(body, bg=accent, width=4)
        stripe.pack(side="left", fill="y", padx=(0, 10))

        text_col = tk.Frame(body, bg="#121218")
        text_col.pack(side="left", fill="both", expand=True)

        badge = tk.Label(
            text_col,
            text=f" {badge_label} ",
            bg=badge_bg,
            fg=accent,
            font=("Segoe UI", 8, "bold"),
            anchor="w",
        )
        badge.pack(anchor="w")

        title_lbl = tk.Label(
            text_col,
            text=title,
            bg="#121218",
            fg="#f4f4f5",
            font=("Segoe UI", 10, "bold"),
            anchor="w",
            justify="left",
            wraplength=390,
        )
        title_lbl.pack(anchor="w", pady=(3, 0))

        if detail:
            detail_lbl = tk.Label(
                text_col,
                text=detail,
                bg="#121218",
                fg="#a1a1aa",
                font=("Consolas", 9),
                anchor="w",
                justify="left",
                wraplength=390,
            )
            detail_lbl.pack(anchor="w", pady=(2, 0))

        win.update_idletasks()
        w = max(280, min(440, win.winfo_reqwidth()))
        h = win.winfo_reqheight()
        screen_w = win.winfo_screenwidth()
        x = max(16, screen_w - w - 24)
        y = 24
        win.geometry(f"{w}x{h}+{x}+{y}")

        self._make_clickthrough_noactivate(win)
        self._win = win
        self._hide_after_id = self._root.after(duration_ms, self.hide)

    def hide(self) -> None:
        if self._hide_after_id is not None:
            try:
                self._root.after_cancel(self._hide_after_id)
            except Exception:
                pass
            self._hide_after_id = None
        if self._win is not None:
            try:
                self._win.destroy()
            except Exception:
                pass
            self._win = None

    @staticmethod
    def _make_clickthrough_noactivate(win: tk.Toplevel) -> None:
        if os.name != "nt":
            return
        try:
            hwnd = ctypes.windll.user32.GetParent(win.winfo_id()) or win.winfo_id()
            ex_style = ctypes.windll.user32.GetWindowLongW(hwnd, _GWL_EXSTYLE)
            ex_style |= _WS_EX_LAYERED | _WS_EX_TRANSPARENT | _WS_EX_TOPMOST | _WS_EX_TOOLWINDOW | _WS_EX_NOACTIVATE
            ctypes.windll.user32.SetWindowLongW(hwnd, _GWL_EXSTYLE, ex_style)
        except Exception:
            pass
