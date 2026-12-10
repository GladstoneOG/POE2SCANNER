from __future__ import annotations

import threading
from typing import Callable, Optional

import pystray
from PIL import Image, ImageDraw


def create_orb_icon(size: int = 64, active: bool = True) -> Image.Image:
    """Render a crisp dark-gold PoE-style orb icon for the Windows system tray."""
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)

    pad = 4
    ring_color = (212, 175, 55, 255) if active else (113, 113, 122, 255)
    core_color = (24, 24, 30, 255)
    glow_color = (16, 185, 129, 255) if active else (161, 161, 170, 255)

    # Outer gold ring
    draw.ellipse((pad, pad, size - pad, size - pad), fill=core_color, outline=ring_color, width=5)
    # Inner diamond/orb motif
    mid = size // 2
    r = size // 4
    draw.polygon(
        [(mid, mid - r), (mid + r, mid), (mid, mid + r), (mid - r, mid)],
        fill=ring_color,
    )
    # Live status dot at bottom-right
    dot_r = size // 7
    draw.ellipse(
        (size - dot_r * 2 - 2, size - dot_r * 2 - 2, size - 2, size - 2),
        fill=glow_color,
        outline=(12, 12, 16, 255),
        width=2,
    )
    return img


class CompanionTray:
    """Windows system tray controller running pystray on a daemon thread."""

    def __init__(
        self,
        *,
        on_open_ui: Callable[[], None],
        on_calibrate: Callable[[], None],
        on_scan_now: Callable[[], None],
        on_open_dashboard: Callable[[], None],
        on_toggle_hotkey: Callable[[], None],
        is_hotkey_enabled: Callable[[], bool],
        on_quit: Callable[[], None],
    ) -> None:
        self._on_open_ui = on_open_ui
        self._on_calibrate = on_calibrate
        self._on_scan_now = on_scan_now
        self._on_open_dashboard = on_open_dashboard
        self._on_toggle_hotkey = on_toggle_hotkey
        self._is_hotkey_enabled = is_hotkey_enabled
        self._on_quit = on_quit
        self._icon: Optional[pystray.Icon] = None
        self._thread: Optional[threading.Thread] = None

    def start(self) -> None:
        menu = pystray.Menu(
            pystray.MenuItem("Open Companion Window", lambda _i, _m: self._on_open_ui(), default=True),
            pystray.MenuItem("Calibrate ROIs (3-Step Wizard)", lambda _i, _m: self._on_calibrate()),
            pystray.MenuItem("Scan & Push Now", lambda _i, _m: self._on_scan_now()),
            pystray.Menu.SEPARATOR,
            pystray.MenuItem(
                "Global Hotkey Active",
                lambda _i, _m: self._on_toggle_hotkey(),
                checked=lambda _item: self._is_hotkey_enabled(),
            ),
            pystray.MenuItem("Open Web Dashboard", lambda _i, _m: self._on_open_dashboard()),
            pystray.Menu.SEPARATOR,
            pystray.MenuItem("Quit", lambda _i, _m: self._on_quit()),
        )
        self._icon = pystray.Icon(
            "poe2-scanner-companion",
            create_orb_icon(active=self._is_hotkey_enabled()),
            "PoE 2 Exchange OCR Companion",
            menu,
        )
        self._thread = threading.Thread(target=self._icon.run, daemon=True, name="SystemTray")
        self._thread.start()

    def refresh_state(self, active: bool, tooltip: Optional[str] = None) -> None:
        if not self._icon:
            return
        try:
            self._icon.icon = create_orb_icon(active=active)
            if tooltip:
                self._icon.title = tooltip
            self._icon.update_menu()
        except Exception:
            pass

    def stop(self) -> None:
        if self._icon:
            try:
                self._icon.stop()
            except Exception:
                pass
            self._icon = None
