from __future__ import annotations

import os
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, Optional

from PIL import Image

from .api_client import PushResult, ScannerApiClient
from .capture import CapturedCrops, capture_multiple_roi_layouts, crop_rois_from_image
from .catalog import ItemCatalog, ItemMatch
from .config import CompanionConfig, get_debug_captures_dir
from .ocr_engine import RapidOcrEngine
from .parser import ApiOrderBookTier, ParsedOrderBook, parse_order_book_boxes


@dataclass
class ScanOutcome:
    timestamp: float
    duration_ms: float
    source: str  # "hotkey" | "manual" | "file"
    status: str  # "pushed" | "quarantined" | "dry_run" | "error"
    summary: str
    detail: str = ""
    want_match: Optional[ItemMatch] = None
    have_match: Optional[ItemMatch] = None
    want_raw_lines: list[str] = field(default_factory=list)
    have_raw_lines: list[str] = field(default_factory=list)
    book_raw_lines: list[str] = field(default_factory=list)
    parsed_book: ParsedOrderBook = field(default_factory=ParsedOrderBook)
    push_result: Optional[PushResult] = None
    reverse_push_result: Optional[PushResult] = None
    crops: Optional[CapturedCrops] = None
    layout_name: str = "Layout 1"


_SOUND_LOCK = threading.Lock()


def play_feedback_sound(kind: str) -> None:
    """Play a subtle non-blocking Windows tone for scan feedback."""
    if os.name != "nt":
        return

    def _beep() -> None:
        with _SOUND_LOCK:
            try:
                import winsound

                if kind == "captured":
                    # Crisp shutter blip immediately after screenshot capture
                    winsound.Beep(1320, 45)
                elif kind == "pushed":
                    winsound.Beep(880, 75)
                    winsound.Beep(1175, 95)
                elif kind == "quarantined":
                    winsound.Beep(520, 110)
                    winsound.Beep(440, 130)
                elif kind == "error":
                    # Distinct low double-buzz so forgotten-Alt / OCR errors stand out immediately
                    winsound.Beep(260, 110)
                    winsound.Beep(200, 170)
                else:
                    winsound.Beep(740, 70)
            except Exception:
                pass

    threading.Thread(target=_beep, daemon=True, name="BeepFeedback").start()


def format_ratio_compact(val: float) -> str:
    if val >= 100:
        return f"{val:,.1f}".rstrip("0").rstrip(".")
    if val >= 10:
        return f"{val:.2f}".rstrip("0").rstrip(".")
    if val >= 1:
        return f"{val:.3f}".rstrip("0").rstrip(".")
    return f"{val:.4f}".rstrip("0").rstrip(".")


def format_stock_compact(val: float) -> str:
    if val >= 1_000_000:
        return f"{val / 1_000_000:.2f}M"
    if val >= 10_000:
        return f"{val / 1_000:.1f}k"
    return f"{int(round(val)):,}"


class ScanPipeline:
    """Coordinates capture -> RapidOCR -> item matching -> tier parsing -> server push."""

    def __init__(
        self,
        config: CompanionConfig,
        catalog: ItemCatalog,
        api: ScannerApiClient,
        ocr: Optional[RapidOcrEngine] = None,
        on_outcome: Optional[Callable[[ScanOutcome], None]] = None,
    ) -> None:
        self.config = config
        self.catalog = catalog
        self.api = api
        self.ocr = ocr or RapidOcrEngine()
        self.on_outcome = on_outcome
        self._scan_lock = threading.Lock()
        self._last_layout_name: Optional[str] = None

    def _ordered_layouts(self) -> list[tuple[str, object]]:
        layouts = self.config.active_roi_layouts()
        if self._last_layout_name and len(layouts) > 1:
            layouts.sort(key=lambda pair: 0 if pair[0] == self._last_layout_name else 1)
        return layouts

    def scan_live(self, *, push: bool = True, source: str = "hotkey") -> ScanOutcome:
        if not self._scan_lock.acquire(blocking=False):
            return ScanOutcome(
                timestamp=time.time(),
                duration_ms=0.0,
                source=source,
                status="error",
                summary="Scan already in progress",
                detail="Wait a moment before pressing the scan hotkey again.",
            )
        try:
            started = time.perf_counter()
            layouts = self._ordered_layouts()
            if not layouts:
                outcome = ScanOutcome(
                    timestamp=time.time(),
                    duration_ms=(time.perf_counter() - started) * 1000.0,
                    source=source,
                    status="error",
                    summary="ROIs not calibrated",
                    detail="Open the Companion window and run the 3-step ROI Calibration Wizard first.",
                )
                self._notify(outcome)
                return outcome

            captured_layouts = capture_multiple_roi_layouts(layouts)
            if self.config.sound_feedback_enabled and source == "hotkey":
                play_feedback_sound("captured")
            return self._process_layouts(captured_layouts, started=started, push=push, source=source)
        except Exception as exc:
            outcome = ScanOutcome(
                timestamp=time.time(),
                duration_ms=0.0,
                source=source,
                status="error",
                summary="Capture failed",
                detail=str(exc),
            )
            self._notify(outcome)
            return outcome
        finally:
            self._scan_lock.release()

    def scan_image(
        self,
        image: Image.Image,
        *,
        push: bool = False,
        source: str = "file",
        origin_left: int = 0,
        origin_top: int = 0,
    ) -> ScanOutcome:
        started = time.perf_counter()
        layouts = self._ordered_layouts()
        if not layouts:
            outcome = ScanOutcome(
                timestamp=time.time(),
                duration_ms=(time.perf_counter() - started) * 1000.0,
                source=source,
                status="error",
                summary="ROIs not calibrated",
                detail="Calibrate ROIs before testing against a screenshot.",
            )
            self._notify(outcome)
            return outcome

        captured_layouts = [
            (name, crop_rois_from_image(image, rois, origin_left=origin_left, origin_top=origin_top))
            for name, rois in layouts
        ]
        return self._process_layouts(captured_layouts, started=started, push=push, source=source)

    def scan_image_file(self, path: Path, *, push: bool = False) -> ScanOutcome:
        img = Image.open(path).convert("RGB")
        return self.scan_image(img, push=push, source="file")

    def push_manual(
        self,
        *,
        have_id: str,
        want_id: str,
        tiers: list[ApiOrderBookTier],
        base_outcome: Optional[ScanOutcome] = None,
    ) -> ScanOutcome:
        started = time.perf_counter()
        if not have_id or not want_id or have_id == want_id:
            outcome = ScanOutcome(
                timestamp=time.time(),
                duration_ms=(time.perf_counter() - started) * 1000.0,
                source="manual",
                status="error",
                summary="Invalid item pair",
                detail="Select two distinct items for Have and Want.",
            )
            self._notify(outcome)
            return outcome
        if not tiers:
            outcome = ScanOutcome(
                timestamp=time.time(),
                duration_ms=(time.perf_counter() - started) * 1000.0,
                source="manual",
                status="error",
                summary="No tiers to push",
                detail="Parse or capture at least one valid order-book tier first.",
            )
            self._notify(outcome)
            return outcome

        push_res = self.api.push_order_book(
            have_id=have_id,
            want_id=want_id,
            tiers=[t.to_api_dict() for t in tiers],
            league=self.config.league,
        )
        have_item = self.catalog.get(have_id)
        want_item = self.catalog.get(want_id)
        have_name = have_item.name if have_item else have_id
        want_name = want_item.name if want_item else want_id

        status, summary, detail = self._summarize_push(have_name, want_name, tiers, push_res)
        outcome = ScanOutcome(
            timestamp=time.time(),
            duration_ms=(time.perf_counter() - started) * 1000.0,
            source="manual",
            status=status,
            summary=summary,
            detail=detail,
            want_match=base_outcome.want_match if base_outcome else None,
            have_match=base_outcome.have_match if base_outcome else None,
            want_raw_lines=list(base_outcome.want_raw_lines) if base_outcome else [],
            have_raw_lines=list(base_outcome.have_raw_lines) if base_outcome else [],
            book_raw_lines=list(base_outcome.book_raw_lines) if base_outcome else [],
            parsed_book=base_outcome.parsed_book if base_outcome else ParsedOrderBook(available_tiers=tiers),
            push_result=push_res,
            crops=base_outcome.crops if base_outcome else None,
        )
        self._notify(outcome)
        return outcome

    def _process_layouts(
        self,
        captured_layouts: list[tuple[str, CapturedCrops]],
        *,
        started: float,
        push: bool,
        source: str,
    ) -> ScanOutcome:
        """Evaluate 1 or 2 calibrated ROI layouts and use whichever currently matches."""
        best_failure: Optional[tuple[int, ScanOutcome]] = None
        multi = len(captured_layouts) > 1

        for layout_name, crops in captured_layouts:
            # Fast-path: inspect Order Book crop with header-anchored spatial filtering so
            # wide boxes covering both tooltip heights discard stray numbers outside the frame.
            book_boxes = self.ocr.read_boxes(crops.book_img)
            parsed = parse_order_book_boxes(book_boxes, orientation=self.config.ratio_orientation)
            book_lines = parsed.raw_lines
            effective_crops = crops

            # Cursor-drift fallback: if the user's tight Order Book box still clipped the header,
            # automatically retry on the generously padded crop from the exact same frozen frame.
            tight_clipped = (
                (parsed.rejection_reason is not None and "Place Order" not in parsed.rejection_reason)
                or (parsed.rejection_reason is None and not parsed.available_tiers)
            )
            if tight_clipped and crops.book_img_padded is not None:
                padded_boxes = self.ocr.read_boxes(crops.book_img_padded)
                padded_parsed = parse_order_book_boxes(
                    padded_boxes,
                    orientation=self.config.ratio_orientation,
                )
                if padded_parsed.rejection_reason is None and padded_parsed.available_tiers:
                    parsed = padded_parsed
                    book_lines = padded_parsed.raw_lines
                    effective_crops = CapturedCrops(
                        want_img=crops.want_img,
                        have_img=crops.have_img,
                        book_img=crops.book_img_padded,
                        book_img_padded=crops.book_img_padded,
                        composite_img=crops.composite_img,
                    )

            crops = effective_crops

            if parsed.rejection_reason:
                elapsed_ms = (time.perf_counter() - started) * 1000.0
                detail = parsed.rejection_reason
                if multi:
                    detail = f"Checked {', '.join(n for n, _ in captured_layouts)} — {detail}"
                fail_outcome = ScanOutcome(
                    timestamp=time.time(),
                    duration_ms=elapsed_ms,
                    source=source,
                    status="error",
                    summary="Rejected — Alt tooltip not detected",
                    detail=detail,
                    book_raw_lines=book_lines,
                    parsed_book=parsed,
                    crops=crops,
                    layout_name=layout_name,
                )
                # Priority 1 (lowest): no Alt tooltip detected in this layout
                if best_failure is None or 1 > best_failure[0]:
                    best_failure = (1, fail_outcome)
                continue

            want_lines = self.ocr.read_lines(crops.want_img)
            have_lines = self.ocr.read_lines(crops.have_img)
            want_match = self.catalog.match_text(want_lines)
            have_match = self.catalog.match_text(have_lines)

            missing: list[str] = []
            if not want_match:
                missing.append(f"Want item (OCR: {' / '.join(want_lines) or 'empty'})")
            if not have_match:
                missing.append(f"Have item (OCR: {' / '.join(have_lines) or 'empty'})")
            if want_match and have_match and want_match.item.id == have_match.item.id:
                missing.append(f"Want and Have resolved to the same item ({want_match.item.name})")
            if not parsed.available_tiers:
                missing.append("Order-book tiers (hold Alt over Market Ratio)")

            if missing:
                elapsed_ms = (time.perf_counter() - started) * 1000.0
                fail_outcome = ScanOutcome(
                    timestamp=time.time(),
                    duration_ms=elapsed_ms,
                    source=source,
                    status="error",
                    summary=f"OCR incomplete ({layout_name}) — not pushed",
                    detail="; ".join(missing),
                    want_match=want_match,
                    have_match=have_match,
                    want_raw_lines=want_lines,
                    have_raw_lines=have_lines,
                    book_raw_lines=book_lines,
                    parsed_book=parsed,
                    crops=crops,
                    layout_name=layout_name,
                )
                # Priority 2 (higher): this layout DID have the Alt tooltip header
                if best_failure is None or 2 > best_failure[0]:
                    best_failure = (2, fail_outcome)
                continue

            # Matched a complete, valid Currency Exchange layout!
            assert want_match and have_match
            self._last_layout_name = layout_name
            if self.config.save_debug_captures:
                self._save_debug_images(crops)

            elapsed_ms = (time.perf_counter() - started) * 1000.0
            layout_tag = f"[{layout_name}] " if multi else ""

            if not push:
                best = parsed.available_tiers[0]
                total_stock = sum(t.stock_available for t in parsed.available_tiers)
                outcome = ScanOutcome(
                    timestamp=time.time(),
                    duration_ms=elapsed_ms,
                    source=source,
                    status="dry_run",
                    summary=f"[Dry Run] {layout_tag}{have_match.item.name} → {want_match.item.name}",
                    detail=(
                        f"{len(parsed.available_tiers)} tier(s) · "
                        f"Best 1 : {format_ratio_compact(best.rate)} · "
                        f"Stock {format_stock_compact(total_stock)} ({elapsed_ms:.0f}ms)"
                    ),
                    want_match=want_match,
                    have_match=have_match,
                    want_raw_lines=want_lines,
                    have_raw_lines=have_lines,
                    book_raw_lines=book_lines,
                    parsed_book=parsed,
                    crops=crops,
                    layout_name=layout_name,
                )
                self._notify(outcome)
                return outcome

            # Push primary Available Trades order book (have_id -> want_id)
            push_res = self.api.push_order_book(
                have_id=have_match.item.id,
                want_id=want_match.item.id,
                tiers=[t.to_api_dict() for t in parsed.available_tiers],
                league=self.config.league,
            )

            # Optionally push Competing Trades as reverse book (want_id -> have_id)
            reverse_res: Optional[PushResult] = None
            if self.config.push_competing_reverse and parsed.competing_reverse_tiers:
                reverse_res = self.api.push_order_book(
                    have_id=want_match.item.id,
                    want_id=have_match.item.id,
                    tiers=[t.to_api_dict() for t in parsed.competing_reverse_tiers],
                    league=self.config.league,
                )

            elapsed_ms = (time.perf_counter() - started) * 1000.0
            status, summary, detail = self._summarize_push(
                have_match.item.name,
                want_match.item.name,
                parsed.available_tiers,
                push_res,
                reverse_res=reverse_res,
                elapsed_ms=elapsed_ms,
            )
            if multi:
                detail = f"{layout_name} · {detail}"

            outcome = ScanOutcome(
                timestamp=time.time(),
                duration_ms=elapsed_ms,
                source=source,
                status=status,
                summary=summary,
                detail=detail,
                want_match=want_match,
                have_match=have_match,
                want_raw_lines=want_lines,
                have_raw_lines=have_lines,
                book_raw_lines=book_lines,
                parsed_book=parsed,
                push_result=push_res,
                reverse_push_result=reverse_res,
                crops=crops,
                layout_name=layout_name,
            )
            self._notify(outcome)
            return outcome

        # None of the calibrated layouts matched
        assert best_failure is not None
        final_fail = best_failure[1]
        if self.config.save_debug_captures and final_fail.crops:
            self._save_debug_images(final_fail.crops)
        self._notify(final_fail)
        return final_fail

    def _summarize_push(
        self,
        have_name: str,
        want_name: str,
        tiers: list[ApiOrderBookTier],
        push_res: PushResult,
        *,
        reverse_res: Optional[PushResult] = None,
        elapsed_ms: Optional[float] = None,
    ) -> tuple[str, str, str]:
        best = tiers[0]
        total_stock = sum(t.stock_available for t in tiers)
        rate_str = f"1 : {format_ratio_compact(best.rate)}"
        stock_str = format_stock_compact(total_stock)
        rev_note = ""
        if reverse_res is not None:
            if reverse_res.ok and reverse_res.accepted:
                rev_note = " + reverse"
            elif reverse_res.quarantined:
                rev_note = " (reverse quarantined)"

        if not push_res.ok:
            return (
                "error",
                f"Push failed: {have_name} → {want_name}",
                push_res.error or f"HTTP {push_res.status_code}",
            )
        if push_res.quarantined:
            return (
                "quarantined",
                f"Quarantined: {have_name} → {want_name}",
                (
                    f"Best {rate_str} · {push_res.reason or 'Outlier vs hourly VWAP'}. "
                    f"(Check Ratio Orientation setting if inverted!)"
                ),
            )

        timing = f" · {elapsed_ms:.0f}ms" if elapsed_ms is not None else ""
        solve = f" · solve {push_res.solve_ms:.0f}ms" if push_res.solve_ms is not None else ""
        return (
            "pushed",
            f"Pushed: {have_name} → {want_name}{rev_note}",
            f"{len(tiers)} tier(s) · Best {rate_str} · Stock {stock_str}{timing}{solve}",
        )

    def _save_debug_images(self, crops: CapturedCrops) -> None:
        try:
            out_dir = get_debug_captures_dir()
            ts = time.strftime("%Y%m%d_%H%M%S")
            crops.want_img.save(out_dir / f"{ts}_want.png")
            crops.have_img.save(out_dir / f"{ts}_have.png")
            crops.book_img.save(out_dir / f"{ts}_book.png")
        except Exception:
            pass

    def _notify(self, outcome: ScanOutcome) -> None:
        if self.config.sound_feedback_enabled and outcome.source == "hotkey":
            play_feedback_sound(outcome.status)
        if self.on_outcome:
            try:
                self.on_outcome(outcome)
            except Exception:
                pass
