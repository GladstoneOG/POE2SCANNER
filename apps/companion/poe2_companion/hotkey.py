from __future__ import annotations

import ctypes
import os
import threading
from ctypes import wintypes
from typing import Callable, Optional

# Win32 constants
_WM_HOTKEY = 0x0312
_WM_QUIT = 0x0012
_MOD_ALT = 0x0001
_MOD_CONTROL = 0x0002
_MOD_SHIFT = 0x0004
_MOD_WIN = 0x0008
_MOD_NOREPEAT = 0x4000

_VK_MAP: dict[str, int] = {
    **{f"F{i}": 0x6F + i for i in range(1, 13)},  # F1=0x70 .. F12=0x7B
    **{str(d): 0x30 + d for d in range(10)},
    **{chr(c): c for c in range(ord("A"), ord("Z") + 1)},
    "INSERT": 0x2D,
    "HOME": 0x24,
    "END": 0x23,
    "PAGEUP": 0x21,
    "PAGEDOWN": 0x22,
    "PAUSE": 0x13,
    "PRINTSCREEN": 0x2C,
}

SUPPORTED_HOTKEYS: list[str] = [
    "F8",
    "F7",
    "F9",
    "F10",
    "F6",
    "F11",
    "Ctrl+F8",
    "Shift+F8",
    "Alt+F8",
    "Insert",
    "Pause",
]


def parse_hotkey_spec(spec: str) -> tuple[int, int, bool]:
    """
    Parse a hotkey string like 'F8' or 'Ctrl+F8' into `(modifiers, vk_code, also_register_alt)`.

    When no explicit modifiers are specified (e.g. bare 'F8'), `also_register_alt=True`
    so pressing F8 while holding Alt over the PoE 2 Market Ratio tooltip still triggers!
    """
    parts = [p.strip().upper() for p in spec.replace("-", "+").split("+") if p.strip()]
    if not parts:
        return 0, _VK_MAP["F8"], True

    mods = 0
    key_token = parts[-1]
    for mod in parts[:-1]:
        if mod in ("CTRL", "CONTROL"):
            mods |= _MOD_CONTROL
        elif mod == "ALT":
            mods |= _MOD_ALT
        elif mod == "SHIFT":
            mods |= _MOD_SHIFT
        elif mod in ("WIN", "SUPER"):
            mods |= _MOD_WIN

    vk = _VK_MAP.get(key_token)
    if vk is None:
        raise ValueError(f"Unsupported hotkey key: '{key_token}'")

    also_alt = mods == 0
    return mods, vk, also_alt


class GlobalHotkeyListener:
    """
    ToS-safe Windows global hotkey listener backed by Win32 RegisterHotKey.
    Requires zero administrator privileges and works while PoE 2 is focused.
    """

    def __init__(
        self,
        hotkey: str,
        on_trigger: Callable[[], None],
        on_status: Optional[Callable[[bool, str], None]] = None,
    ) -> None:
        self._hotkey = hotkey
        self._on_trigger = on_trigger
        self._on_status = on_status
        self._thread: Optional[threading.Thread] = None
        self._win_thread_id: Optional[int] = None
        self._stop_event = threading.Event()
        self._enabled = True
        self._lock = threading.Lock()

    @property
    def hotkey(self) -> str:
        return self._hotkey

    @property
    def enabled(self) -> bool:
        return self._enabled

    def start(self) -> None:
        with self._lock:
            if self._thread and self._thread.is_alive():
                return
            self._stop_event.clear()
            self._thread = threading.Thread(
                target=self._run_loop,
                daemon=True,
                name=f"WinHotkey-{self._hotkey}",
            )
            self._thread.start()

    def set_enabled(self, enabled: bool) -> None:
        self._enabled = enabled
        if enabled:
            self.start()
        else:
            self.stop()

    def update_hotkey(self, new_hotkey: str) -> None:
        self.stop()
        self._hotkey = new_hotkey.strip() or "F8"
        if self._enabled:
            self.start()

    def stop(self) -> None:
        with self._lock:
            self._stop_event.set()
            tid = self._win_thread_id
            thread = self._thread
        if os.name == "nt" and tid:
            try:
                ctypes.windll.user32.PostThreadMessageW(tid, _WM_QUIT, 0, 0)
            except Exception:
                pass
        if thread and thread.is_alive() and thread is not threading.current_thread():
            thread.join(timeout=1.5)
        with self._lock:
            self._thread = None
            self._win_thread_id = None

    def _emit_status(self, ok: bool, msg: str) -> None:
        if self._on_status:
            try:
                self._on_status(ok, msg)
            except Exception:
                pass

    def _run_loop(self) -> None:
        if os.name != "nt":
            self._emit_status(False, "Global Win32 hotkeys require Windows")
            return

        user32 = ctypes.windll.user32
        kernel32 = ctypes.windll.kernel32
        self._win_thread_id = int(kernel32.GetCurrentThreadId())

        try:
            mods, vk, also_alt = parse_hotkey_spec(self._hotkey)
        except ValueError as exc:
            self._emit_status(False, str(exc))
            return

        registered_ids: list[int] = []
        primary_ok = bool(user32.RegisterHotKey(None, 1, mods | _MOD_NOREPEAT, vk))
        if primary_ok:
            registered_ids.append(1)

        alt_ok = False
        if also_alt:
            alt_ok = bool(user32.RegisterHotKey(None, 2, mods | _MOD_ALT | _MOD_NOREPEAT, vk))
            if alt_ok:
                registered_ids.append(2)

        if not registered_ids:
            self._emit_status(False, f"Could not register hotkey {self._hotkey} (already in use by another app)")
            return

        label = f"{self._hotkey} + Alt+{self._hotkey}" if (primary_ok and alt_ok) else self._hotkey
        self._emit_status(True, f"Listening on {label}")

        msg = wintypes.MSG()
        try:
            while not self._stop_event.is_set():
                ret = user32.GetMessageW(ctypes.byref(msg), None, 0, 0)
                if ret <= 0:
                    break
                if msg.message == _WM_HOTKEY and self._enabled:
                    try:
                        self._on_trigger()
                    except Exception:
                        pass
        finally:
            for hid in registered_ids:
                try:
                    user32.UnregisterHotKey(None, hid)
                except Exception:
                    pass
            with self._lock:
                self._win_thread_id = None
