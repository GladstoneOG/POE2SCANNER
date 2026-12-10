import pytest

from poe2_companion.hotkey import parse_hotkey_spec
from poe2_companion.ocr_engine import OcrBox
from poe2_companion.parser import parse_order_book_boxes, parse_order_book_lines


def test_parse_poe2_want_colon_have_available_and_competing():
    lines = [
        "Available Trades",
        "Market Ratio   Stock",
        "55 : 1   1,200",
        "56 : 1   6O0",  # OCR 'O' instead of '0'
        "54 : 1   2.5k",
        "Competing Trades",
        "58 : 1   15",
        "59 : 1   40",
    ]
    parsed = parse_order_book_lines(lines, orientation="want_colon_have")
    assert len(parsed.available_tiers) == 3

    # Sorted best-first (highest want/have rate first: 56 -> 55 -> 54)
    t0, t1, t2 = parsed.available_tiers
    assert (t0.ratio_left, t0.ratio_right, t0.stock_available) == (1.0, 56.0, 600.0)
    assert (t1.ratio_left, t1.ratio_right, t1.stock_available) == (1.0, 55.0, 1200.0)
    assert (t2.ratio_left, t2.ratio_right, t2.stock_available) == (1.0, 54.0, 2500.0)

    # Competing trades map to reverse book (want -> have)
    assert len(parsed.competing_reverse_tiers) == 2
    r0 = parsed.competing_reverse_tiers[0]
    assert (r0.ratio_left, r0.ratio_right, r0.stock_available) == (58.0, 1.0, 15.0)


def test_parse_have_colon_want_and_split_lines():
    lines = [
        "MARKET RATIO",
        "1 : 56",  # Stray header above tooltip must be ignored
        "Available Trades",
        "1 : 56",
        "600",
        "1 : 55.5   1,450",
        "1 : 54   800",
        "< 1 : 54   99,999",  # Overflow tail bucket must be skipped
    ]
    parsed = parse_order_book_lines(lines, orientation="have_colon_want")
    assert parsed.rejection_reason is None
    assert len(parsed.available_tiers) == 3
    assert parsed.available_tiers[0].ratio_left == 1.0
    assert parsed.available_tiers[0].ratio_right == 56.0
    assert parsed.available_tiers[0].stock_available == 600.0
    assert parsed.available_tiers[1].ratio_right == pytest.approx(55.5)
    assert parsed.available_tiers[2].ratio_right == 54.0
    assert parsed.available_tiers[2].stock_available == 800.0


def test_skips_overflow_buckets_even_when_ocr_misreads_angle_bracket():
    lines = [
        "AVAILABLE TRADES",
        "Ratio  Stock",
        "5.10 : 1  1,020",
        "4 : 1  40,184",
        "(4:1  517,220",      # OCR misread `< 4 : 1` as `(4:1`
        "COMPETING TRADES",
        "5.40 : 1  855",
        "5.80 : 1  50",
        ">5.80 : 1  66,077",  # Overflow bucket on competing side
    ]
    parsed = parse_order_book_lines(lines, orientation="want_colon_have")
    assert parsed.rejection_reason is None
    assert [(t.ratio_left, t.ratio_right, t.stock_available) for t in parsed.available_tiers] == [
        (1.0, 5.1, 1020.0),
        (1.0, 4.0, 40184.0),
    ]
    assert [(t.ratio_left, t.ratio_right, t.stock_available) for t in parsed.competing_reverse_tiers] == [
        (5.4, 1.0, 855.0),
        (5.8, 1.0, 50.0),
    ]


def test_rejects_place_order_and_missing_alt_tooltip_headers():
    # Forgot to hold Alt: underlying "Place Order" button is visible
    no_alt_place_order = [
        "Market Ratio  56 : 1",
        "Available Trades",  # Even if stray text appears, Place Order must reject
        "56 : 1   600",
        "Place Order",
    ]
    p1 = parse_order_book_lines(no_alt_place_order)
    assert p1.rejection_reason is not None
    assert "Place Order" in p1.rejection_reason
    assert p1.available_tiers == []

    # Forgot to hold Alt: stray ratio + numbers without Available/Competing Trades header
    no_headers = [
        "Market Ratio",
        "56 : 1   600",
        "55 : 1   1,200",
    ]
    p2 = parse_order_book_lines(no_headers)
    assert p2.rejection_reason is not None
    assert "Available Trades" in p2.rejection_reason
    assert p2.available_tiers == []


def test_spatial_box_filter_discards_outside_numbers_and_above_headers():
    # Mirrors real PoE 2 wide crop: stray '38' on the left, 'MARKET RATIO' above, 'Uncut' on the right
    boxes = [
        OcrBox("MARKET RATIO", 0.99, 160, 50, 310, 70),
        OcrBox("38 : 1", 0.99, 210, 74, 260, 94),
        OcrBox("AVAILABLE TRADES", 0.99, 155, 134, 323, 154),
        OcrBox("Ratio", 0.99, 167, 160, 213, 178),
        OcrBox("Stock", 0.99, 252, 157, 303, 180),
        OcrBox("38 : 1", 0.99, 176, 180, 226, 202),
        OcrBox("38", 0.99, 264, 180, 289, 201),
        OcrBox("38", 0.99, 101, 195, 124, 217),  # Stray I-Want quantity box on the left!
        OcrBox("37 : 1", 0.99, 179, 204, 224, 224),
        OcrBox("296", 0.99, 260, 204, 295, 223),
        OcrBox("Uncut", 0.99, 407, 186, 451, 206),  # Stray I-Have item on the right!
        OcrBox("COMPETING TRADES", 0.99, 152, 331, 327, 348),
        OcrBox("56 : 1", 0.99, 176, 374, 225, 396),
        OcrBox("1", 0.99, 271, 378, 284, 396),
    ]
    parsed = parse_order_book_boxes(boxes, orientation="want_colon_have")
    assert parsed.rejection_reason is None
    assert [(t.ratio_left, t.ratio_right, t.stock_available) for t in parsed.available_tiers] == [
        (1.0, 38.0, 38.0),
        (1.0, 37.0, 296.0),
    ]
    assert [(t.ratio_left, t.ratio_right, t.stock_available) for t in parsed.competing_reverse_tiers] == [
        (56.0, 1.0, 1.0),
    ]


def test_hotkey_parser_registers_alt_for_bare_function_keys():
    mods, vk, also_alt = parse_hotkey_spec("F8")
    assert mods == 0
    assert vk == 0x77
    assert also_alt is True

    mods2, vk2, also_alt2 = parse_hotkey_spec("Ctrl+F8")
    assert mods2 != 0
    assert vk2 == 0x77
    assert also_alt2 is False
