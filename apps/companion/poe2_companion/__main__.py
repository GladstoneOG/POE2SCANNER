from __future__ import annotations

import argparse
import sys

from .ui_window import CompanionApp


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

    app = CompanionApp(start_minimized_override=True if args.minimized else None)
    app.run()
    return 0


if __name__ == "__main__":
    sys.exit(main())
