from __future__ import annotations

import json
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

from poe2_companion.api_client import ScannerApiClient
from poe2_companion.catalog import ItemCatalog
from poe2_companion.config import CompanionConfig, RoiBox, RoiCalibration
from poe2_companion.ocr_engine import RapidOcrEngine
from poe2_companion.pipeline import ScanPipeline


def _load_font(size: int) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    for candidate in [
        r"C:\Windows\Fonts\segoeui.ttf",
        r"C:\Windows\Fonts\arial.ttf",
        r"C:\Windows\Fonts\consola.ttf",
    ]:
        if Path(candidate).is_file():
            return ImageFont.truetype(candidate, size=size)
    return ImageFont.load_default()


def _render_synthetic_poe2_exchange() -> tuple[Image.Image, RoiCalibration]:
    """Render a realistic PoE 2 dark-gold Currency Exchange panel with Alt order-book tooltip."""
    img = Image.new("RGB", (900, 560), (14, 14, 18))
    draw = ImageDraw.Draw(img)

    font_title = _load_font(22)
    font_row = _load_font(20)
    font_hdr = _load_font(18)

    # Top "I Want" slot
    draw.rectangle((40, 40, 420, 115), fill=(18, 17, 22), outline=(140, 118, 62), width=2)
    draw.text((60, 62), "Chaos Orb", fill=(235, 218, 170), font=font_title)

    # Bottom "I Have" slot
    draw.rectangle((40, 150, 420, 225), fill=(18, 17, 22), outline=(140, 118, 62), width=2)
    draw.text((60, 172), "Divine Orb", fill=(235, 218, 170), font=font_title)

    # Alt-hovered Order Book Tooltip
    draw.rectangle((460, 40, 860, 320), fill=(10, 10, 13), outline=(180, 150, 75), width=2)
    draw.text((485, 58), "Available Trades", fill=(218, 185, 95), font=font_hdr)
    draw.text((485, 92), "Market Ratio", fill=(165, 165, 175), font=font_hdr)
    draw.text((715, 92), "Stock", fill=(165, 165, 175), font=font_hdr)

    rows = [
        ("56 : 1", "600"),
        ("55 : 1", "1,200"),
        ("54 : 1", "850"),
    ]
    y = 132
    for ratio_txt, stock_txt in rows:
        draw.text((485, y), ratio_txt, fill=(240, 240, 245), font=font_row)
        draw.text((715, y), stock_txt, fill=(240, 240, 245), font=font_row)
        y += 42

    rois = RoiCalibration(
        want_label=RoiBox(left=44, top=44, width=372, height=68),
        have_label=RoiBox(left=44, top=154, width=372, height=68),
        order_book=RoiBox(left=464, top=44, width=392, height=272),
    )
    return img, rois


def test_end_to_end_ocr_and_push_to_mock_server():
    received: list[dict] = []

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            length = int(self.headers.get("Content-Length", "0"))
            raw = self.rfile.read(length)
            received.append(
                {
                    "path": self.path,
                    "auth": self.headers.get("Authorization"),
                    "body": json.loads(raw.decode("utf-8")),
                }
            )
            resp = json.dumps(
                {
                    "accepted": True,
                    "updated": True,
                    "quarantined": False,
                    "reason": None,
                    "solve_ms": 18.4,
                }
            ).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(resp)))
            self.end_headers()
            self.wfile.write(resp)

        def log_message(self, format, *args):
            return

    server = HTTPServer(("127.0.0.1", 0), Handler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()

    try:
        img, rois = _render_synthetic_poe2_exchange()
        cfg = CompanionConfig(
            server_url=f"http://127.0.0.1:{port}",
            bearer_token="test-secret-token",
            league="Standard",
            ratio_orientation="want_colon_have",
            sound_feedback_enabled=False,
            hud_toast_enabled=False,
            rois=rois,
        )
        catalog = ItemCatalog.load_default()
        api = ScannerApiClient(cfg.server_url, cfg.bearer_token)
        ocr = RapidOcrEngine()
        pipeline = ScanPipeline(cfg, catalog, api, ocr)

        outcome = pipeline.scan_image(img, push=True, source="file")

        assert outcome.status == "pushed", f"Expected pushed, got {outcome.status}: {outcome.detail}"
        assert outcome.have_match is not None
        assert outcome.want_match is not None
        assert outcome.have_match.item.id == "Metadata/Items/Currency/CurrencyModValues"
        assert outcome.want_match.item.id == "Metadata/Items/Currency/CurrencyRerollRare"
        assert len(outcome.parsed_book.available_tiers) == 3

        assert len(received) == 1
        req = received[0]
        assert req["path"] == "/api/ocr/push"
        assert req["auth"] == "Bearer test-secret-token"
        body = req["body"]
        assert body["league"] == "Standard"
        assert body["have_id"] == "Metadata/Items/Currency/CurrencyModValues"
        assert body["want_id"] == "Metadata/Items/Currency/CurrencyRerollRare"
        assert body["tiers"] == [
            {"ratio_left": 1.0, "ratio_right": 56.0, "stock_available": 600.0},
            {"ratio_left": 1.0, "ratio_right": 55.0, "stock_available": 1200.0},
            {"ratio_left": 1.0, "ratio_right": 54.0, "stock_available": 850.0},
        ]
    finally:
        server.shutdown()
        server.server_close()


def test_dual_roi_layouts_automatically_picks_active_window_position():
    """
    When Layout 1 points at an empty/wrong spot (e.g. Stash open shifted Currency Exchange)
    and Layout 2 points at the actual Currency Exchange + Alt tooltip, the pipeline should
    skip Layout 1 and cleanly parse Layout 2.
    """
    # Place the Currency Exchange panel shifted right on a wider 1600x600 canvas
    base_img, base_rois = _render_synthetic_poe2_exchange()
    canvas = Image.new("RGB", (1600, 600), (12, 12, 16))
    draw = ImageDraw.Draw(canvas)
    # Put a decoy "Place Order" in Layout 1's spot (left side)
    draw.text((80, 120), "Place Order", fill=(210, 190, 140), font=_load_font(22))

    # Paste actual Currency Exchange panel shifted right by +680px (Layout 2 position)
    shift_x = 680
    canvas.paste(base_img, (shift_x, 0))

    assert base_rois.want_label and base_rois.have_label and base_rois.order_book
    layout1 = RoiCalibration(
        want_label=RoiBox(left=20, top=20, width=240, height=60),
        have_label=RoiBox(left=20, top=90, width=240, height=60),
        order_book=RoiBox(left=40, top=90, width=320, height=180),
    )
    layout2 = RoiCalibration(
        want_label=RoiBox(
            left=base_rois.want_label.left + shift_x,
            top=base_rois.want_label.top,
            width=base_rois.want_label.width,
            height=base_rois.want_label.height,
        ),
        have_label=RoiBox(
            left=base_rois.have_label.left + shift_x,
            top=base_rois.have_label.top,
            width=base_rois.have_label.width,
            height=base_rois.have_label.height,
        ),
        order_book=RoiBox(
            left=base_rois.order_book.left + shift_x,
            top=base_rois.order_book.top,
            width=base_rois.order_book.width,
            height=base_rois.order_book.height,
        ),
    )

    cfg = CompanionConfig(
        server_url="http://127.0.0.1:3000",
        bearer_token="unused-dry-run",
        ratio_orientation="want_colon_have",
        sound_feedback_enabled=False,
        hud_toast_enabled=False,
        rois=layout1,
        rois_alt=layout2,
    )
    pipeline = ScanPipeline(cfg, ItemCatalog.load_default(), ScannerApiClient(cfg.server_url), RapidOcrEngine())

    outcome = pipeline.scan_image(canvas, push=False, source="file")
    assert outcome.status == "dry_run", f"Expected dry_run via Layout 2, got {outcome.status}: {outcome.detail}"
    assert outcome.layout_name == "Layout 2"
    assert outcome.have_match is not None and outcome.have_match.item.name == "Divine Orb"
    assert outcome.want_match is not None and outcome.want_match.item.name == "Chaos Orb"
    assert len(outcome.parsed_book.available_tiers) == 3


def test_order_book_cursor_drift_auto_recovers_via_padded_crop():
    """
    Replicates PoE 2's mouse-anchored tooltip shifting ~55px upward and ~20px right
    from the calibrated Order Book box (clipping 'Available Trades' off the tight crop).
    The pipeline should automatically recover using the padded crop from the same frame.
    """
    img, rois = _render_synthetic_poe2_exchange()
    assert rois.want_label and rois.have_label and rois.order_book

    # Simulate tight Order Book box calibrated 60px lower & 20px left than where the tooltip popped up
    drifted_rois = RoiCalibration(
        want_label=rois.want_label,
        have_label=rois.have_label,
        order_book=RoiBox(
            left=rois.order_book.left - 20,
            top=rois.order_book.top + 60,
            width=rois.order_book.width,
            height=rois.order_book.height,
        ),
    )
    cfg = CompanionConfig(
        server_url="http://127.0.0.1:3000",
        bearer_token="unused",
        ratio_orientation="want_colon_have",
        sound_feedback_enabled=False,
        hud_toast_enabled=False,
        rois=drifted_rois,
    )
    pipeline = ScanPipeline(cfg, ItemCatalog.load_default(), ScannerApiClient(cfg.server_url), RapidOcrEngine())
    outcome = pipeline.scan_image(img, push=False, source="file")

    assert outcome.status == "dry_run", f"Expected padded fallback recovery, got {outcome.status}: {outcome.detail}"
    assert len(outcome.parsed_book.available_tiers) == 3
    assert outcome.parsed_book.available_tiers[0].ratio_right == 56.0
