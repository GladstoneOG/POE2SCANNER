from __future__ import annotations

import math
import re
from dataclasses import dataclass, field
from typing import Iterable, Optional

from .config import RatioOrientation
from .ocr_engine import OcrBox, group_boxes_into_rows

# Matches a ratio like `56 : 1`, `1 : 0.25`, `1,200 : 1`, `56;1`
# Note: intentionally excludes whitespace inside digits so `56 : 1   600` never swallows stock `600`.
_RATIO_RE = re.compile(
    r"(\d[\d,]*(?:\.\d+)?)\s*[:;]\s*(\d[\d,]*(?:\.\d+)?)"
)

# PoE 2's final overflow tail row starts with `<` or `>` (OCR sometimes reads `<` as `(` or `«`),
# e.g. `< 4 : 1  517,220` or `> 5.80 : 1  66,077` — NOT a real fillable tier at that price!
_OVERFLOW_BUCKET_RE = re.compile(r"^\s*[<>()«»≤≥]")

# Matches a stock number (with optional comma/space grouping or k/m suffix)
_NUMBER_RE = re.compile(r"(\d[\d,]*(?:\.\d+)?)\s*([kKmM])?\b")

_AVAILABLE_HEADER_RE = re.compile(r"\bavai[l1i]ab[l1i]e\b", re.IGNORECASE)
_COMPETING_HEADER_RE = re.compile(r"\bc[o0]mpeting\b", re.IGNORECASE)
_PLACE_ORDER_RE = re.compile(r"\bp[l1i]ace\s*[o0]rder\b", re.IGNORECASE)
_TOOLTIP_HEADER_RE = re.compile(
    r"\b(?:avai[l1i]ab[l1i]e|c[o0]mpeting)\s+(?:trad[e3]s|offers)\b|^\s*(?:avai[l1i]ab[l1i]e|c[o0]mpeting)\s*$",
    re.IGNORECASE,
)
_HEADER_WORD_RE = re.compile(
    r"\b(?:avai[l1i]ab[l1i]e|c[o0]mpeting|trad[e3]s|offers)\b",
    re.IGNORECASE,
)
_COLUMN_SUBHEADER_RE = re.compile(r"\b(?:ratio|stock)\b", re.IGNORECASE)


@dataclass(frozen=True)
class ParsedRawTier:
    left: float
    right: float
    stock: float
    raw_line: str


@dataclass(frozen=True)
class ApiOrderBookTier:
    """Matches packages/shared/src/types.ts -> OrderBookTier."""

    ratio_left: float   # Units of have_id spent
    ratio_right: float  # Units of want_id received
    stock_available: float

    def to_api_dict(self) -> dict[str, float]:
        return {
            "ratio_left": self.ratio_left,
            "ratio_right": self.ratio_right,
            "stock_available": self.stock_available,
        }

    @property
    def rate(self) -> float:
        return self.ratio_right / self.ratio_left if self.ratio_left > 0 else 0.0


@dataclass
class ParsedOrderBook:
    available_tiers: list[ApiOrderBookTier] = field(default_factory=list)
    competing_reverse_tiers: list[ApiOrderBookTier] = field(default_factory=list)
    raw_lines: list[str] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    rejection_reason: Optional[str] = None
    has_tooltip_header: bool = False


def _clean_ocr_numeric_line(line: str) -> str:
    """Normalize common OCR confusions in numeric order-book rows."""
    s = line.strip()
    # Replace unicode colons/dots/slashes/dashes
    s = s.replace("\uff1a", ":").replace("\u00b7", ":").replace("\u2022", " ")
    # Fix O/o inside digit contexts like '6O0' or '1,O00' -> '600', '1,000'
    s = re.sub(r"(?<=\d)[Oo]|[Oo](?=\d)", "0", s)
    # Fix l/I inside digit contexts like '1,l00' -> '1,100'
    s = re.sub(r"(?<=\d)[lI]|[lI](?=\d)", "1", s)
    return s


def _parse_number(raw_num: str, suffix: Optional[str] = None) -> Optional[float]:
    cleaned = raw_num.replace(",", "").replace(" ", "").strip()
    if not cleaned:
        return None
    try:
        val = float(cleaned)
    except ValueError:
        return None
    if not math.isfinite(val) or val <= 0:
        return None
    if suffix:
        s = suffix.lower()
        if s == "k":
            val *= 1_000.0
        elif s == "m":
            val *= 1_000_000.0
    return val


def _extract_standalone_stock(line: str) -> Optional[float]:
    """Parse a standalone stock line like '600', '1,250', 'Stock: 600', or '2.5k'."""
    cleaned = _clean_ocr_numeric_line(line)
    if _RATIO_RE.search(cleaned):
        return None
    # Strip optional 'stock' / 'qty' / 'available' label
    stripped = re.sub(r"\b(stock|qty|quantity|avail(?:able)?)\b[:\s]*", "", cleaned, flags=re.IGNORECASE).strip()
    if not stripped:
        return None
    matches = list(_NUMBER_RE.finditer(stripped))
    if len(matches) == 1:
        val = _parse_number(matches[0].group(1), matches[0].group(2))
        # Ensure the line wasn't mostly letters
        non_num = re.sub(r"[\d,.\skKmM:+xX\-]", "", stripped)
        if val and len(non_num) <= 2:
            return val
    return None


def _parse_ratio_and_stock_from_line(line: str) -> tuple[Optional[tuple[float, float]], Optional[float]]:
    cleaned = _clean_ocr_numeric_line(line)
    m = _RATIO_RE.search(cleaned)
    if not m:
        return None, None

    left_val = _parse_number(m.group(1))
    right_val = _parse_number(m.group(2))
    if left_val is None or right_val is None:
        return None, None

    # Look for stock number after the ratio (standard PoE 2 layout: `56 : 1   600`)
    after = cleaned[m.end():]
    after_matches = list(_NUMBER_RE.finditer(after))
    stock_val: Optional[float] = None
    if after_matches:
        # Take the last number on the row (in case there's noise or an icon artifact before stock)
        stock_val = _parse_number(after_matches[-1].group(1), after_matches[-1].group(2))
    else:
        # Fallback: check if stock appeared to the left of the ratio
        before = cleaned[:m.start()]
        before_matches = list(_NUMBER_RE.finditer(before))
        if before_matches:
            stock_val = _parse_number(before_matches[0].group(1), before_matches[0].group(2))

    return (left_val, right_val), stock_val


def _map_raw_to_api_tier(
    raw: ParsedRawTier,
    orientation: RatioOrientation,
    is_competing: bool,
) -> ApiOrderBookTier:
    """
    Map OCR `(left, right, stock)` into server `OrderBookTier(ratio_left=have, ratio_right=want)`.

    PoE 2 default (`want_colon_have`):
      - In-game tooltip shows `<I Want> : <I Have>` (e.g., Want=Chaos, Have=Divine -> `56 : 1`, Stock=600 Chaos).
      - Server expects `ratio_left = have` (1), `ratio_right = want` (56), `stock_available = 600`.
      - For Competing Trades (reverse book `want_id -> have_id`), competing buyers offer `have` for `want`:
        spending `left` of `want_id` receives `right` of `have_id` with `stock` units of `have_id`.
    """
    if orientation == "want_colon_have":
        if not is_competing:
            return ApiOrderBookTier(
                ratio_left=raw.right,
                ratio_right=raw.left,
                stock_available=raw.stock,
            )
        return ApiOrderBookTier(
            ratio_left=raw.left,
            ratio_right=raw.right,
            stock_available=raw.stock,
        )
    else:
        # `have_colon_want`
        if not is_competing:
            return ApiOrderBookTier(
                ratio_left=raw.left,
                ratio_right=raw.right,
                stock_available=raw.stock,
            )
        return ApiOrderBookTier(
            ratio_left=raw.right,
            ratio_right=raw.left,
            stock_available=raw.stock,
        )


def parse_order_book_lines(
    lines: Iterable[str],
    *,
    orientation: RatioOrientation = "want_colon_have",
    require_tooltip_header: bool = True,
) -> ParsedOrderBook:
    """Parse OCR rows from a PoE 2 Currency Exchange Alt-tooltip into normalized API tiers."""
    raw_lines = [str(ln).strip() for ln in lines if str(ln).strip()]
    result = ParsedOrderBook(raw_lines=raw_lines)

    # Guard 1: Reject immediately if the underlying "Place Order" button is visible (Alt not held)
    for line in raw_lines:
        if _PLACE_ORDER_RE.search(line):
            reason = 'Detected "Place Order" button — hold Alt over Market Ratio before pressing hotkey.'
            result.rejection_reason = reason
            result.warnings.append(reason)
            return result

    # Guard 2: Verify an Alt-tooltip section header ("Available Trades" / "Competing Trades") is present
    has_tooltip_header = any(
        _TOOLTIP_HEADER_RE.search(ln) and not _RATIO_RE.search(ln)
        for ln in raw_lines
    )
    result.has_tooltip_header = has_tooltip_header
    if require_tooltip_header and not has_tooltip_header:
        reason = 'Missing "Available Trades" / "Competing Trades" header — hold Alt over Market Ratio before pressing hotkey.'
        result.rejection_reason = reason
        result.warnings.append(reason)
        return result

    # When requiring tooltip headers, wait until the first Available/Competing header is seen
    # so stray "Market Ratio 1:5.40" text above the tooltip is never parsed as a tier.
    section: Optional[str] = None if require_tooltip_header else "available"
    pending_ratio: Optional[tuple[float, float, str, str]] = None  # (left, right, section, line)

    avail_raw: list[ParsedRawTier] = []
    comp_raw: list[ParsedRawTier] = []
    seen_avail_ratios: set[tuple[float, float]] = set()
    seen_comp_ratios: set[tuple[float, float]] = set()

    def _append_tier(sec: str, tier: ParsedRawTier) -> None:
        # PoE 2 aggregates each exact ratio into a single row; a repeated ratio in the same
        # section is always the `< ratio` / `> ratio` overflow tail bucket (even if OCR dropped `<`/`>`).
        ratio_key = (tier.left, tier.right)
        if sec == "competing":
            if ratio_key not in seen_comp_ratios:
                seen_comp_ratios.add(ratio_key)
                comp_raw.append(tier)
        else:
            if ratio_key not in seen_avail_ratios:
                seen_avail_ratios.add(ratio_key)
                avail_raw.append(tier)

    for line in raw_lines:
        if _COMPETING_HEADER_RE.search(line) and not _RATIO_RE.search(line):
            section = "competing"
            pending_ratio = None
            continue
        if _AVAILABLE_HEADER_RE.search(line) and not _RATIO_RE.search(line):
            section = "available"
            pending_ratio = None
            continue

        if section is None:
            continue

        # Skip PoE 2's `< ratio` / `> ratio` overflow summary tail bucket (e.g. `< 4 : 1   517,220`)
        if _OVERFLOW_BUCKET_RE.match(line):
            pending_ratio = None
            continue

        ratio, stock = _parse_ratio_and_stock_from_line(line)
        if ratio is not None:
            left_v, right_v = ratio
            if stock is not None:
                _append_tier(section, ParsedRawTier(left=left_v, right=right_v, stock=stock, raw_line=line))
                pending_ratio = None
            else:
                # Hold in case OCR split ratio and stock onto adjacent lines
                pending_ratio = (left_v, right_v, section, line)
            continue

        if pending_ratio is not None:
            standalone = _extract_standalone_stock(line)
            if standalone is not None:
                left_v, right_v, pend_sec, pend_line = pending_ratio
                _append_tier(
                    pend_sec,
                    ParsedRawTier(left=left_v, right=right_v, stock=standalone, raw_line=f"{pend_line} | {line}"),
                )
                pending_ratio = None
                continue
            else:
                pending_ratio = None

    # Deduplicate and map to server OrderBookTier format
    seen_avail: set[tuple[float, float, float]] = set()
    for raw in avail_raw:
        mapped = _map_raw_to_api_tier(raw, orientation, is_competing=False)
        key = (mapped.ratio_left, mapped.ratio_right, mapped.stock_available)
        if key not in seen_avail:
            seen_avail.add(key)
            result.available_tiers.append(mapped)

    seen_comp: set[tuple[float, float, float]] = set()
    for raw in comp_raw:
        mapped = _map_raw_to_api_tier(raw, orientation, is_competing=True)
        key = (mapped.ratio_left, mapped.ratio_right, mapped.stock_available)
        if key not in seen_comp:
            seen_comp.add(key)
            result.competing_reverse_tiers.append(mapped)

    # Sort best-first (highest want/have rate first), matching packages/shared/src/orderBook.ts
    result.available_tiers.sort(key=lambda t: t.rate, reverse=True)
    result.competing_reverse_tiers.sort(key=lambda t: t.rate, reverse=True)

    if not result.available_tiers:
        result.warnings.append(
            "No order-book tiers detected. Hold Alt over Market Ratio before pressing hotkey, or re-calibrate the Order Book ROI."
        )

    return result


def filter_order_book_boxes(boxes: list[OcrBox]) -> tuple[list[OcrBox], Optional[str]]:
    """
    Spatially anchor to the detected 'AVAILABLE TRADES' / 'COMPETING TRADES' header boxes
    and discard everything outside the tooltip frame (e.g. 'MARKET RATIO' above, the 'I Want'
    quantity number on the left, or item text on the right).

    This lets users draw one relaxed, generous Order Book box that covers both tooltip heights
    (on top of OR below Market Ratio) without leaking outside numbers into tier rows.
    """
    if not boxes:
        return [], None

    # Detect header rows first so split tokens ('AVAILABLE' + 'TRADES') still measure full width
    rough_rows = group_boxes_into_rows(boxes)
    header_boxes: list[OcrBox] = []
    for row in rough_rows:
        if _TOOLTIP_HEADER_RE.search(row.text) and not _RATIO_RE.search(row.text):
            for b in row.boxes:
                if _HEADER_WORD_RE.search(b.text):
                    header_boxes.append(b)

    if not header_boxes:
        # No Alt-tooltip header found anywhere; check for 'Place Order' across all raw boxes
        for row in rough_rows:
            if _PLACE_ORDER_RE.search(row.text):
                return [], 'Detected "Place Order" button — hold Alt over Market Ratio before pressing hotkey.'
        return [], 'Missing "Available Trades" / "Competing Trades" header — hold Alt over Market Ratio before pressing hotkey.'

    col_left = min(b.x1 for b in header_boxes)
    col_right = max(b.x2 for b in header_boxes)
    header_width = max(40.0, col_right - col_left)
    top_y = min(b.y1 for b in header_boxes)
    max_header_h = max(b.height for b in header_boxes)

    # Also include the 'Ratio' / 'Stock' subheader boxes immediately below any section header
    # so wide Stock columns are always covered while outside left/right UI text stays excluded.
    header_y2s = [b.y2 for b in header_boxes]
    for b in boxes:
        if _COLUMN_SUBHEADER_RE.search(b.text):
            if any(0 <= (b.y1 - hy2) <= max(45.0, max_header_h * 2.5) for hy2 in header_y2s):
                if b.x1 >= col_left - header_width * 0.25 and b.x2 <= col_right + header_width * 1.6:
                    col_left = min(col_left, b.x1)
                    col_right = max(col_right, b.x2)

    header_width = max(40.0, col_right - col_left)

    # Empirical PoE 2 geometry:
    # - Real Ratio & Stock boxes sit strictly inside [col_left, col_right], while stray left
    #   quantity inputs sit left of `col_left - 0.08*W` and right item text sits right of `col_right + 0.10*W`.
    # - Full Available (6 rows) + Competing (6 rows) tooltip height is ~2.15 * header_width.
    x_min = col_left - header_width * 0.06
    x_max = col_right + header_width * 0.10
    y_min = top_y - 4.0
    y_max = top_y + header_width * 2.65

    filtered = [
        b
        for b in boxes
        if x_min <= b.x_center <= x_max and y_min <= b.y_center <= y_max
    ]
    return filtered, None


def parse_order_book_boxes(
    boxes: list[OcrBox],
    *,
    orientation: RatioOrientation = "want_colon_have",
    require_tooltip_header: bool = True,
) -> ParsedOrderBook:
    """Spatially filter raw OCR boxes to the Alt-tooltip frame, group into rows, and parse tiers."""
    if not require_tooltip_header:
        rows = group_boxes_into_rows(boxes)
        return parse_order_book_lines(
            [r.text for r in rows],
            orientation=orientation,
            require_tooltip_header=False,
        )

    filtered, rejection = filter_order_book_boxes(boxes)
    if rejection is not None:
        raw_lines = [r.text for r in group_boxes_into_rows(boxes)]
        return ParsedOrderBook(
            raw_lines=raw_lines,
            warnings=[rejection],
            rejection_reason=rejection,
            has_tooltip_header=False,
        )

    rows = group_boxes_into_rows(filtered)
    return parse_order_book_lines(
        [r.text for r in rows],
        orientation=orientation,
        require_tooltip_header=True,
    )
