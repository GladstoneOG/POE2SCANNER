from __future__ import annotations

import json
import os
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Literal, Optional

RatioOrientation = Literal["want_colon_have", "have_colon_want"]


@dataclass
class RoiBox:
    """Absolute virtual-screen pixel coordinates (physical pixels)."""

    left: int
    top: int
    width: int
    height: int

    def is_valid(self) -> bool:
        return self.width >= 10 and self.height >= 10

    def to_mss_dict(self) -> dict[str, int]:
        return {
            "left": int(self.left),
            "top": int(self.top),
            "width": int(self.width),
            "height": int(self.height),
        }

    @classmethod
    def from_dict(cls, data: Optional[dict]) -> Optional["RoiBox"]:
        if not isinstance(data, dict):
            return None
        try:
            box = cls(
                left=int(data["left"]),
                top=int(data["top"]),
                width=int(data["width"]),
                height=int(data["height"]),
            )
            return box if box.is_valid() else None
        except (KeyError, TypeError, ValueError):
            return None


@dataclass
class RoiCalibration:
    """User-calibrated screen regions for the PoE 2 Currency Exchange UI."""

    want_label: Optional[RoiBox] = None
    have_label: Optional[RoiBox] = None
    order_book: Optional[RoiBox] = None
    monitor_signature: str = ""

    def is_complete(self) -> bool:
        return bool(
            self.want_label
            and self.want_label.is_valid()
            and self.have_label
            and self.have_label.is_valid()
            and self.order_book
            and self.order_book.is_valid()
        )

    def to_dict(self) -> dict:
        return {
            "want_label": asdict(self.want_label) if self.want_label else None,
            "have_label": asdict(self.have_label) if self.have_label else None,
            "order_book": asdict(self.order_book) if self.order_book else None,
            "monitor_signature": self.monitor_signature,
        }

    @classmethod
    def from_dict(cls, data: Optional[dict]) -> "RoiCalibration":
        if not isinstance(data, dict):
            return cls()
        return cls(
            want_label=RoiBox.from_dict(data.get("want_label")),
            have_label=RoiBox.from_dict(data.get("have_label")),
            order_book=RoiBox.from_dict(data.get("order_book")),
            monitor_signature=str(data.get("monitor_signature") or ""),
        )


@dataclass
class CompanionConfig:
    """Persistent user settings for the local OCR companion."""

    server_url: str = "http://127.0.0.1:3000"
    bearer_token: str = ""
    league: str = ""  # Empty = use server's resolved active league
    hotkey: str = "F8"
    # In PoE 2's Currency Exchange tooltip, ratios are displayed as `<I Want> : <I Have>`
    # (e.g., Want=Chaos, Have=Divine -> `56 : 1`), whereas the scanner API expects
    # ratio_left=have_units, ratio_right=want_units.
    ratio_orientation: RatioOrientation = "want_colon_have"
    push_competing_reverse: bool = True
    hud_toast_enabled: bool = True
    sound_feedback_enabled: bool = True
    save_debug_captures: bool = False
    start_minimized: bool = False
    calibration_delay_seconds: int = 3
    rois: RoiCalibration = field(default_factory=RoiCalibration)
    rois_alt: RoiCalibration = field(default_factory=RoiCalibration)

    def active_roi_layouts(self) -> list[tuple[str, RoiCalibration]]:
        """Return all fully calibrated ROI layouts in slot order."""
        layouts: list[tuple[str, RoiCalibration]] = []
        if self.rois.is_complete():
            layouts.append(("Layout 1", self.rois))
        if self.rois_alt.is_complete():
            layouts.append(("Layout 2", self.rois_alt))
        return layouts

    def normalized_server_url(self) -> str:
        url = (self.server_url or "").strip().rstrip("/")
        if url and not url.startswith(("http://", "https://")):
            url = f"https://{url}"
        return url

    def to_dict(self) -> dict:
        return {
            "server_url": self.server_url,
            "bearer_token": self.bearer_token,
            "league": self.league,
            "hotkey": self.hotkey,
            "ratio_orientation": self.ratio_orientation,
            "push_competing_reverse": self.push_competing_reverse,
            "hud_toast_enabled": self.hud_toast_enabled,
            "sound_feedback_enabled": self.sound_feedback_enabled,
            "save_debug_captures": self.save_debug_captures,
            "start_minimized": self.start_minimized,
            "calibration_delay_seconds": self.calibration_delay_seconds,
            "rois": self.rois.to_dict(),
            "rois_alt": self.rois_alt.to_dict(),
        }

    @classmethod
    def from_dict(cls, data: dict) -> "CompanionConfig":
        orientation = data.get("ratio_orientation", "want_colon_have")
        if orientation not in ("want_colon_have", "have_colon_want"):
            orientation = "want_colon_have"
        try:
            delay = max(0, min(15, int(data.get("calibration_delay_seconds", 3))))
        except (TypeError, ValueError):
            delay = 3
        return cls(
            server_url=str(data.get("server_url") or "http://127.0.0.1:3000"),
            bearer_token=str(data.get("bearer_token") or ""),
            league=str(data.get("league") or ""),
            hotkey=str(data.get("hotkey") or "F8").strip().upper() or "F8",
            ratio_orientation=orientation,
            push_competing_reverse=bool(data.get("push_competing_reverse", True)),
            hud_toast_enabled=bool(data.get("hud_toast_enabled", True)),
            sound_feedback_enabled=bool(data.get("sound_feedback_enabled", True)),
            save_debug_captures=bool(data.get("save_debug_captures", False)),
            start_minimized=bool(data.get("start_minimized", False)),
            calibration_delay_seconds=delay,
            rois=RoiCalibration.from_dict(data.get("rois")),
            rois_alt=RoiCalibration.from_dict(data.get("rois_alt")),
        )


def get_app_data_dir() -> Path:
    """Resolve writable per-user config & debug directory."""
    env_override = os.environ.get("POE2_COMPANION_DIR")
    if env_override:
        base = Path(env_override)
    elif os.name == "nt":
        appdata = os.environ.get("APPDATA") or os.environ.get("LOCALAPPDATA")
        base = Path(appdata) / "PoE2ScannerCompanion" if appdata else Path.home() / ".poe2-scanner-companion"
    else:
        base = Path.home() / ".config" / "poe2-scanner-companion"
    base.mkdir(parents=True, exist_ok=True)
    return base


def get_config_path() -> Path:
    return get_app_data_dir() / "config.json"


def get_debug_captures_dir() -> Path:
    path = get_app_data_dir() / "debug_captures"
    path.mkdir(parents=True, exist_ok=True)
    return path


def load_config(path: Optional[Path] = None) -> CompanionConfig:
    cfg_path = path or get_config_path()
    if not cfg_path.exists():
        return CompanionConfig()
    try:
        raw = json.loads(cfg_path.read_text(encoding="utf-8"))
        if isinstance(raw, dict):
            return CompanionConfig.from_dict(raw)
    except Exception:
        pass
    return CompanionConfig()


def save_config(config: CompanionConfig, path: Optional[Path] = None) -> Path:
    cfg_path = path or get_config_path()
    cfg_path.parent.mkdir(parents=True, exist_ok=True)
    tmp = cfg_path.with_suffix(".tmp")
    tmp.write_text(json.dumps(config.to_dict(), indent=2), encoding="utf-8")
    tmp.replace(cfg_path)
    return cfg_path
