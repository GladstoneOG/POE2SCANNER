from __future__ import annotations

import argparse
import sys
import traceback

from .config import get_app_data_dir
from .single_instance import SingleInstanceGuard
from .ui_window import CompanionApp


def _log_fatal_error(exc: BaseException) -> None:
    """Persist startup/runtime crashes when launched windowless via pythonw.exe."""
    try:
        log_path = get_app_data_dir() / "companion.log"
        with log_path.open("a", encoding="utf-8") as fh:
            fh.write("\n=== Fatal Companion Error ===\n")
            traceback.print_exception(type(exc), exc, exc.__traceback__, file=fh)
    except Exception:
        pass


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="poe2-companion",
        description="PoE 2 Currency Exchange Local OCR Companion",
    )
    parser.add_argument(
        "--minimized",
        action="store_true",
        help="Start minimized to the Windows system tray",
    )
    args = parser.parse_args(argv)

    guard = SingleInstanceGuard()
    if not guard.acquire():
        # Another instance is already running and has been signaled to show its window.
        return 0

    try:
        app = CompanionApp(
            start_minimized_override=True if args.minimized else None,
            instance_guard=guard,
        )
        app.run()
        return 0
    except Exception as exc:
        _log_fatal_error(exc)
        raise
    finally:
        guard.release()


if __name__ == "__main__":
    sys.exit(main())
