from __future__ import annotations

import ctypes
import os
import threading
from typing import Callable, Optional

_ERROR_ALREADY_EXISTS = 183
_EVENT_MODIFY_STATE = 0x0002
_WAIT_OBJECT_0 = 0x00000000


class SingleInstanceGuard:
    """
    Windows named-mutex single-instance guard + named-event wake signal.

    Prevents duplicate companion processes when the launcher is clicked multiple times,
    and automatically wakes/restores the existing Companion window from the system tray.
    """

    def __init__(
        self,
        mutex_name: str = "Local\\PoE2ScannerCompanionSingleInstance",
        event_name: str = "Local\\PoE2ScannerCompanionShowEvent",
    ) -> None:
        self._mutex_name = mutex_name
        self._event_name = event_name
        self._mutex_handle: Optional[int] = None
        self._event_handle: Optional[int] = None
        self._stop_flag = threading.Event()
        self._waiter_thread: Optional[threading.Thread] = None
        self._kernel32 = ctypes.WinDLL("kernel32", use_last_error=True) if os.name == "nt" else None

    def acquire(self) -> bool:
        """
        Attempt to become the primary instance.
        Returns True if acquired, or False if another instance is already running
        (in which case the running instance is signaled to show its window).
        """
        if self._kernel32 is None:
            return True

        handle = self._kernel32.CreateMutexW(None, False, self._mutex_name)
        err = ctypes.get_last_error()
        if not handle:
            return True

        if err == _ERROR_ALREADY_EXISTS:
            self._kernel32.CloseHandle(handle)
            self._signal_existing_instance()
            return False

        self._mutex_handle = int(handle)
        ev = self._kernel32.CreateEventW(None, False, False, self._event_name)
        if ev:
            self._event_handle = int(ev)
        return True

    def _signal_existing_instance(self) -> None:
        if self._kernel32 is None:
            return
        ev = self._kernel32.OpenEventW(_EVENT_MODIFY_STATE, False, self._event_name)
        if ev:
            try:
                self._kernel32.SetEvent(ev)
            finally:
                self._kernel32.CloseHandle(ev)

    def start_wake_listener(self, on_wake: Callable[[], None]) -> None:
        """Listen on a background thread for secondary launch attempts and invoke `on_wake`."""
        if self._kernel32 is None or not self._event_handle:
            return
        if self._waiter_thread and self._waiter_thread.is_alive():
            return
        self._stop_flag.clear()

        def _loop() -> None:
            assert self._kernel32 is not None
            ev = self._event_handle
            while not self._stop_flag.is_set() and ev:
                res = self._kernel32.WaitForSingleObject(ev, 500)
                if self._stop_flag.is_set():
                    break
                if res == _WAIT_OBJECT_0:
                    try:
                        on_wake()
                    except Exception:
                        pass

        self._waiter_thread = threading.Thread(target=_loop, daemon=True, name="SingleInstanceWake")
        self._waiter_thread.start()

    def release(self) -> None:
        self._stop_flag.set()
        if self._kernel32 is not None and self._event_handle:
            try:
                self._kernel32.SetEvent(self._event_handle)
            except Exception:
                pass
        if self._waiter_thread and self._waiter_thread.is_alive():
            self._waiter_thread.join(timeout=1.0)
        self._waiter_thread = None

        if self._kernel32 is not None:
            if self._event_handle:
                try:
                    self._kernel32.CloseHandle(self._event_handle)
                except Exception:
                    pass
                self._event_handle = None
            if self._mutex_handle:
                try:
                    self._kernel32.CloseHandle(self._mutex_handle)
                except Exception:
                    pass
                self._mutex_handle = None
