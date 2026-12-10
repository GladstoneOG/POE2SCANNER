from __future__ import annotations

import threading
import time
import tkinter as tk
import webbrowser
from pathlib import Path
from tkinter import filedialog, messagebox, ttk
from typing import Optional

from PIL import Image, ImageTk

from .api_client import HealthStatus, ScannerApiClient, StaleLeg
from .capture import enable_windows_dpi_awareness, get_virtual_desktop
from .catalog import ItemCatalog
from .config import CompanionConfig, RoiBox, RoiCalibration, get_config_path, load_config, save_config
from .hotkey import SUPPORTED_HOTKEYS, GlobalHotkeyListener
from .hud_toast import HudToast
from .ocr_engine import RapidOcrEngine
from .parser import ApiOrderBookTier
from .pipeline import ScanOutcome, ScanPipeline, format_ratio_compact, format_stock_compact
from .roi_wizard import RoiCalibrationWizard
from .single_instance import SingleInstanceGuard
from .tray import CompanionTray

# PoE 2 Wraeclast dark-gold palette (matches apps/web)
BG_MAIN = "#0b0b0e"
BG_CARD = "#141419"
BG_INPUT = "#0f0f14"
BORDER = "#27272f"
FG_TEXT = "#f4f4f5"
FG_MUTED = "#a1a1aa"
GOLD = "#d4af37"
AMBER = "#f59e0b"
EMERALD = "#10b981"
ROSE = "#f43f5e"
SKY = "#38bdf8"


class CompanionApp:
    """Main Tkinter + System Tray application controller for the PoE 2 OCR Companion."""

    def __init__(
        self,
        start_minimized_override: Optional[bool] = None,
        instance_guard: Optional[SingleInstanceGuard] = None,
    ) -> None:
        enable_windows_dpi_awareness()
        self._instance_guard = instance_guard

        self.config: CompanionConfig = load_config()
        if start_minimized_override is not None:
            self.config.start_minimized = start_minimized_override

        self.catalog = ItemCatalog.load_default()
        self.api = ScannerApiClient(self.config.normalized_server_url(), self.config.bearer_token)
        self.ocr = RapidOcrEngine()
        self.pipeline = ScanPipeline(
            config=self.config,
            catalog=self.catalog,
            api=self.api,
            ocr=self.ocr,
            on_outcome=self._on_pipeline_outcome_threadsafe,
        )

        self.root = tk.Tk()
        self.root.title("PoE 2 Exchange OCR Companion")
        self.root.geometry("980x700")
        self.root.minsize(860, 600)
        self.root.configure(bg=BG_MAIN)
        self.root.protocol("WM_DELETE_WINDOW", self._hide_to_tray)

        self._configure_ttk_styles()

        self.hud = HudToast(self.root)
        self._outcomes: list[ScanOutcome] = []
        self._selected_outcome: Optional[ScanOutcome] = None
        self._crop_photos: dict[str, ImageTk.PhotoImage] = {}
        self._stale_legs: list[StaleLeg] = []
        self._tray_notified = False
        self._quitting = False
        self._auto_refresh_job: Optional[str] = None

        # Tk form variables
        self.var_server_url = tk.StringVar(value=self.config.server_url)
        self.var_token = tk.StringVar(value=self.config.bearer_token)
        self.var_show_token = tk.BooleanVar(value=False)
        self.var_league = tk.StringVar(value=self.config.league)
        self.var_hotkey = tk.StringVar(value=self.config.hotkey)
        self.var_orientation = tk.StringVar(value=self.config.ratio_orientation)
        self.var_hud_enabled = tk.BooleanVar(value=self.config.hud_toast_enabled)
        self.var_sound_enabled = tk.BooleanVar(value=self.config.sound_feedback_enabled)
        self.var_push_reverse = tk.BooleanVar(value=self.config.push_competing_reverse)
        self.var_save_debug = tk.BooleanVar(value=self.config.save_debug_captures)
        self.var_start_min = tk.BooleanVar(value=self.config.start_minimized)
        self.var_cal_delay = tk.IntVar(value=self.config.calibration_delay_seconds)
        self.var_auto_refresh_legs = tk.BooleanVar(value=True)

        self.var_conn_status = tk.StringVar(value="Connecting...")
        self.var_hotkey_status = tk.StringVar(value=f"Hotkey: {self.config.hotkey}")
        self.var_catalog_status = tk.StringVar(value=f"Catalog: {len(self.catalog):,} items")

        self.var_manual_have = tk.StringVar(value="")
        self.var_manual_want = tk.StringVar(value="")
        self.var_roi_slot = tk.StringVar(value="primary")  # "primary" (Layout 1) | "alt" (Layout 2)
        self.var_slot1_badge = tk.StringVar(value="")
        self.var_slot2_badge = tk.StringVar(value="")

        self._build_layout()
        self._refresh_roi_labels()

        # Global Win32 hotkey listener
        self.hotkey_listener = GlobalHotkeyListener(
            hotkey=self.config.hotkey,
            on_trigger=self._on_hotkey_pressed,
            on_status=self._on_hotkey_status,
        )
        self.hotkey_listener.start()

        # System tray icon
        self.tray = CompanionTray(
            on_open_ui=lambda: self.root.after(0, self._show_window),
            on_calibrate=lambda: self.root.after(0, lambda: self._launch_wizard(None)),
            on_scan_now=self._on_hotkey_pressed,
            on_open_dashboard=self._open_dashboard,
            on_toggle_hotkey=lambda: self.root.after(0, self._toggle_hotkey_enabled),
            is_hotkey_enabled=lambda: self.hotkey_listener.enabled,
            on_quit=lambda: self.root.after(0, self._quit_app),
        )
        self.tray.start()

        if self._instance_guard is not None:
            self._instance_guard.start_wake_listener(
                lambda: self.root.after(0, self._show_window)
            )

        # Background warmup of RapidOCR + initial server health / catalog / stale-legs sync
        self.ocr.warmup_async()
        self._check_connection_async(sync_items=True, fetch_legs=True)
        self._schedule_legs_refresh()

        if self.config.start_minimized:
            self.root.withdraw()
            self.root.after(
                600,
                lambda: self._maybe_show_hud(
                    "info",
                    "PoE 2 OCR Companion Running",
                    f"Press {self.config.hotkey} over Alt-hovered Market Ratio tooltips.",
                    duration_ms=3000,
                ),
            )

    def run(self) -> None:
        self.root.mainloop()

    # ------------------------------------------------------------------
    # Styling & Layout
    # ------------------------------------------------------------------

    def _configure_ttk_styles(self) -> None:
        style = ttk.Style(self.root)
        try:
            style.theme_use("clam")
        except Exception:
            pass

        style.configure(".", background=BG_MAIN, foreground=FG_TEXT, font=("Segoe UI", 9))
        style.configure("Card.TFrame", background=BG_CARD)
        style.configure("TFrame", background=BG_MAIN)
        style.configure("TLabel", background=BG_CARD, foreground=FG_TEXT)
        style.configure("Muted.TLabel", background=BG_CARD, foreground=FG_MUTED, font=("Segoe UI", 8))
        style.configure("Header.TLabel", background=BG_MAIN, foreground=GOLD, font=("Segoe UI", 13, "bold"))
        style.configure("Section.TLabel", background=BG_CARD, foreground=GOLD, font=("Segoe UI", 10, "bold"))

        style.configure(
            "TNotebook",
            background=BG_MAIN,
            borderwidth=0,
        )
        style.configure(
            "TNotebook.Tab",
            background="#18181f",
            foreground=FG_MUTED,
            padding=(14, 8),
            font=("Segoe UI", 9, "bold"),
        )
        style.map(
            "TNotebook.Tab",
            background=[("selected", BG_CARD)],
            foreground=[("selected", GOLD)],
        )

        style.configure(
            "Gold.TButton",
            background=GOLD,
            foreground="#0b0b0e",
            font=("Segoe UI", 9, "bold"),
            padding=(12, 6),
            borderwidth=0,
        )
        style.map("Gold.TButton", background=[("active", "#e5c158")])

        style.configure(
            "Dark.TButton",
            background="#22222c",
            foreground=FG_TEXT,
            font=("Segoe UI", 9),
            padding=(10, 6),
            borderwidth=1,
        )
        style.map("Dark.TButton", background=[("active", "#2e2e3b")])

        style.configure(
            "TEntry",
            fieldbackground=BG_INPUT,
            foreground=FG_TEXT,
            insertcolor=FG_TEXT,
            bordercolor=BORDER,
        )
        style.configure(
            "TCombobox",
            fieldbackground=BG_INPUT,
            background="#22222c",
            foreground=FG_TEXT,
            arrowcolor=GOLD,
        )
        style.map("TCombobox", fieldbackground=[("readonly", BG_INPUT)])

        style.configure("TCheckbutton", background=BG_CARD, foreground=FG_TEXT)
        style.map("TCheckbutton", background=[("active", BG_CARD)])

        style.configure("TRadiobutton", background=BG_CARD, foreground=FG_TEXT, font=("Segoe UI", 9, "bold"))
        style.map("TRadiobutton", background=[("active", BG_CARD)], foreground=[("selected", GOLD)])

        style.configure(
            "Treeview",
            background=BG_INPUT,
            fieldbackground=BG_INPUT,
            foreground=FG_TEXT,
            rowheight=26,
            bordercolor=BORDER,
            font=("Consolas", 9),
        )
        style.configure(
            "Treeview.Heading",
            background="#1c1c24",
            foreground=GOLD,
            font=("Segoe UI", 9, "bold"),
        )
        style.map("Treeview", background=[("selected", "#2a2515")], foreground=[("selected", "#fbbf24")])

    def _build_layout(self) -> None:
        # Top Header Bar
        header = tk.Frame(self.root, bg=BG_MAIN, padx=16, pady=12)
        header.pack(fill="x")

        title_col = tk.Frame(header, bg=BG_MAIN)
        title_col.pack(side="left", fill="x", expand=True)

        tk.Label(
            title_col,
            text="POE 2 EXCHANGE OCR COMPANION",
            bg=BG_MAIN,
            fg=GOLD,
            font=("Segoe UI", 13, "bold"),
        ).pack(anchor="w")

        status_row = tk.Frame(title_col, bg=BG_MAIN)
        status_row.pack(anchor="w", pady=(3, 0))

        self.lbl_conn = tk.Label(
            status_row,
            textvariable=self.var_conn_status,
            bg="#1a1a22",
            fg=AMBER,
            font=("Consolas", 8, "bold"),
            padx=8,
            pady=2,
        )
        self.lbl_conn.pack(side="left", padx=(0, 8))

        self.lbl_hotkey = tk.Label(
            status_row,
            textvariable=self.var_hotkey_status,
            bg="#1a1a22",
            fg=EMERALD,
            font=("Consolas", 8, "bold"),
            padx=8,
            pady=2,
        )
        self.lbl_hotkey.pack(side="left", padx=(0, 8))

        tk.Label(
            status_row,
            textvariable=self.var_catalog_status,
            bg="#1a1a22",
            fg=FG_MUTED,
            font=("Consolas", 8),
            padx=8,
            pady=2,
        ).pack(side="left")

        btn_col = tk.Frame(header, bg=BG_MAIN)
        btn_col.pack(side="right")

        ttk.Button(btn_col, text="Calibrate ROIs", style="Gold.TButton", command=lambda: self._launch_wizard(None)).pack(
            side="left", padx=(0, 6)
        )
        ttk.Button(btn_col, text="Scan Now", style="Dark.TButton", command=self._trigger_manual_push_scan).pack(
            side="left", padx=(0, 6)
        )
        ttk.Button(btn_col, text="Web Dashboard", style="Dark.TButton", command=self._open_dashboard).pack(side="left")

        # Main Notebook
        self.notebook = ttk.Notebook(self.root)
        self.notebook.pack(fill="both", expand=True, padx=14, pady=(0, 12))

        self.tab_main = ttk.Frame(self.notebook)
        self.tab_roi = ttk.Frame(self.notebook)
        self.tab_wanted = ttk.Frame(self.notebook)

        self.notebook.add(self.tab_main, text="  Connection & Live Log  ")
        self.notebook.add(self.tab_roi, text="  ROI Calibration & OCR Debug  ")
        self.notebook.add(self.tab_wanted, text="  Most-Wanted Stale Legs  ")

        self._build_main_tab()
        self._build_roi_debug_tab()
        self._build_wanted_tab()

    # ------------------------------------------------------------------
    # Tab 1: Connection & Live Activity Log
    # ------------------------------------------------------------------

    def _build_main_tab(self) -> None:
        container = tk.Frame(self.tab_main, bg=BG_MAIN, padx=8, pady=8)
        container.pack(fill="both", expand=True)

        # Settings Card
        cfg_card = tk.Frame(container, bg=BG_CARD, highlightbackground=BORDER, highlightthickness=1, padx=14, pady=12)
        cfg_card.pack(fill="x", pady=(0, 10))

        tk.Label(cfg_card, text="Server & Hotkey Settings", bg=BG_CARD, fg=GOLD, font=("Segoe UI", 10, "bold")).grid(
            row=0, column=0, columnspan=4, sticky="w", pady=(0, 8)
        )

        # Row 1: Server URL & Bearer Token
        tk.Label(cfg_card, text="Scanner Server URL (Local or Tailscale HTTPS)", bg=BG_CARD, fg=FG_MUTED, font=("Segoe UI", 8)).grid(
            row=1, column=0, columnspan=2, sticky="w"
        )
        tk.Label(cfg_card, text="Personal Bearer Token (from Dashboard Settings)", bg=BG_CARD, fg=FG_MUTED, font=("Segoe UI", 8)).grid(
            row=1, column=2, columnspan=2, sticky="w", padx=(14, 0)
        )

        ttk.Entry(cfg_card, textvariable=self.var_server_url, width=42).grid(
            row=2, column=0, columnspan=2, sticky="ew", pady=(2, 8)
        )

        token_wrap = tk.Frame(cfg_card, bg=BG_CARD)
        token_wrap.grid(row=2, column=2, columnspan=2, sticky="ew", padx=(14, 0), pady=(2, 8))
        self.entry_token = ttk.Entry(token_wrap, textvariable=self.var_token, show="•", width=34)
        self.entry_token.pack(side="left", fill="x", expand=True)
        ttk.Checkbutton(
            token_wrap,
            text="Show",
            variable=self.var_show_token,
            command=self._toggle_token_visibility,
        ).pack(side="left", padx=(6, 0))

        # Row 3: Hotkey, Ratio Orientation, League Override
        tk.Label(cfg_card, text="Global Scan Hotkey", bg=BG_CARD, fg=FG_MUTED, font=("Segoe UI", 8)).grid(
            row=3, column=0, sticky="w"
        )
        tk.Label(cfg_card, text="In-Game Ratio Format", bg=BG_CARD, fg=FG_MUTED, font=("Segoe UI", 8)).grid(
            row=3, column=1, sticky="w", padx=(12, 0)
        )
        tk.Label(cfg_card, text="League Override (blank = server active)", bg=BG_CARD, fg=FG_MUTED, font=("Segoe UI", 8)).grid(
            row=3, column=2, columnspan=2, sticky="w", padx=(14, 0)
        )

        ttk.Combobox(cfg_card, textvariable=self.var_hotkey, values=SUPPORTED_HOTKEYS, state="readonly", width=14).grid(
            row=4, column=0, sticky="ew", pady=(2, 8)
        )
        ttk.Combobox(
            cfg_card,
            textvariable=self.var_orientation,
            values=["want_colon_have", "have_colon_want"],
            state="readonly",
            width=20,
        ).grid(row=4, column=1, sticky="ew", padx=(12, 0), pady=(2, 8))
        ttk.Entry(cfg_card, textvariable=self.var_league, width=26).grid(
            row=4, column=2, columnspan=2, sticky="ew", padx=(14, 0), pady=(2, 8)
        )

        # Row 5: Checkboxes
        opts_row = tk.Frame(cfg_card, bg=BG_CARD)
        opts_row.grid(row=5, column=0, columnspan=4, sticky="ew", pady=(2, 8))
        ttk.Checkbutton(opts_row, text="In-game HUD toast", variable=self.var_hud_enabled).pack(side="left", padx=(0, 14))
        ttk.Checkbutton(opts_row, text="Audio beep feedback", variable=self.var_sound_enabled).pack(side="left", padx=(0, 14))
        ttk.Checkbutton(opts_row, text="Also push Competing (reverse) book", variable=self.var_push_reverse).pack(
            side="left", padx=(0, 14)
        )
        ttk.Checkbutton(opts_row, text="Save debug PNGs", variable=self.var_save_debug).pack(side="left", padx=(0, 14))
        ttk.Checkbutton(opts_row, text="Start in tray", variable=self.var_start_min).pack(side="left")

        # Row 6: Action buttons + config path hint
        action_row = tk.Frame(cfg_card, bg=BG_CARD)
        action_row.grid(row=6, column=0, columnspan=4, sticky="ew")
        ttk.Button(
            action_row,
            text="Save & Test Connection",
            style="Gold.TButton",
            command=self._save_and_test_settings,
        ).pack(side="left")
        ttk.Button(
            action_row,
            text="Toggle Hotkey",
            style="Dark.TButton",
            command=self._toggle_hotkey_enabled,
        ).pack(side="left", padx=(8, 0))
        tk.Label(
            action_row,
            text=f"Config: {get_config_path()}",
            bg=BG_CARD,
            fg="#71717a",
            font=("Consolas", 8),
        ).pack(side="right")

        cfg_card.columnconfigure(0, weight=1)
        cfg_card.columnconfigure(1, weight=1)
        cfg_card.columnconfigure(2, weight=2)

        # Activity Log Card
        log_card = tk.Frame(container, bg=BG_CARD, highlightbackground=BORDER, highlightthickness=1, padx=14, pady=12)
        log_card.pack(fill="both", expand=True)

        log_hdr = tk.Frame(log_card, bg=BG_CARD)
        log_hdr.pack(fill="x", pady=(0, 6))
        tk.Label(
            log_hdr,
            text="Recent Scans & Order-Book Pushes (double-click a row to inspect crops & OCR)",
            bg=BG_CARD,
            fg=GOLD,
            font=("Segoe UI", 10, "bold"),
        ).pack(side="left")
        ttk.Button(log_hdr, text="Clear Log", style="Dark.TButton", command=self._clear_log).pack(side="right")

        cols = ("time", "status", "pair", "detail")
        self.tree_log = ttk.Treeview(log_card, columns=cols, show="headings", selectmode="browse")
        self.tree_log.heading("time", text="Time")
        self.tree_log.heading("status", text="Status")
        self.tree_log.heading("pair", text="Pair / Summary")
        self.tree_log.heading("detail", text="Details")
        self.tree_log.column("time", width=76, anchor="center", stretch=False)
        self.tree_log.column("status", width=110, anchor="center", stretch=False)
        self.tree_log.column("pair", width=280, anchor="w")
        self.tree_log.column("detail", width=420, anchor="w")

        self.tree_log.tag_configure("pushed", foreground=EMERALD)
        self.tree_log.tag_configure("quarantined", foreground=AMBER)
        self.tree_log.tag_configure("dry_run", foreground=SKY)
        self.tree_log.tag_configure("error", foreground=ROSE)

        scroll_log = ttk.Scrollbar(log_card, orient="vertical", command=self.tree_log.yview)
        self.tree_log.configure(yscrollcommand=scroll_log.set)
        self.tree_log.pack(side="left", fill="both", expand=True)
        scroll_log.pack(side="right", fill="y")
        self.tree_log.bind("<Double-1>", self._on_log_double_click)

    # ------------------------------------------------------------------
    # Tab 2: ROI Calibration & OCR Debug
    # ------------------------------------------------------------------

    def _build_roi_debug_tab(self) -> None:
        container = tk.Frame(self.tab_roi, bg=BG_MAIN, padx=8, pady=8)
        container.pack(fill="both", expand=True)

        # Calibration controls card
        roi_card = tk.Frame(container, bg=BG_CARD, highlightbackground=BORDER, highlightthickness=1, padx=14, pady=10)
        roi_card.pack(fill="x", pady=(0, 10))

        top_row = tk.Frame(roi_card, bg=BG_CARD)
        top_row.pack(fill="x", pady=(0, 8))

        tk.Label(
            top_row,
            text="Calibrated Screen Regions (Physical Pixels)",
            bg=BG_CARD,
            fg=GOLD,
            font=("Segoe UI", 10, "bold"),
        ).pack(side="left")

        delay_wrap = tk.Frame(top_row, bg=BG_CARD)
        delay_wrap.pack(side="right")
        tk.Label(delay_wrap, text="Wizard Delay (sec):", bg=BG_CARD, fg=FG_MUTED, font=("Segoe UI", 8)).pack(side="left")
        tk.Spinbox(
            delay_wrap,
            from_=0,
            to=10,
            width=4,
            textvariable=self.var_cal_delay,
            bg=BG_INPUT,
            fg=FG_TEXT,
            buttonbackground="#22222c",
            relief="flat",
        ).pack(side="left", padx=(4, 10))
        ttk.Button(
            delay_wrap,
            text="Run Full 3-Step Wizard",
            style="Gold.TButton",
            command=lambda: self._launch_wizard(None),
        ).pack(side="left")

        # Dual Layout Selector (e.g., Inventory vs Stash open shifts Currency Exchange position)
        slot_row = tk.Frame(roi_card, bg=BG_CARD)
        slot_row.pack(fill="x", pady=(0, 8))

        ttk.Radiobutton(
            slot_row,
            text="Layout 1 (Primary)",
            value="primary",
            variable=self.var_roi_slot,
            command=self._refresh_roi_labels,
        ).pack(side="left")
        self.lbl_slot1_badge = tk.Label(
            slot_row,
            textvariable=self.var_slot1_badge,
            bg="#1a1a22",
            fg=EMERALD,
            font=("Consolas", 8, "bold"),
            padx=6,
            pady=1,
        )
        self.lbl_slot1_badge.pack(side="left", padx=(4, 16))

        ttk.Radiobutton(
            slot_row,
            text="Layout 2 (Alternate — e.g. Stash/Inventory shift)",
            value="alt",
            variable=self.var_roi_slot,
            command=self._refresh_roi_labels,
        ).pack(side="left")
        self.lbl_slot2_badge = tk.Label(
            slot_row,
            textvariable=self.var_slot2_badge,
            bg="#1a1a22",
            fg=FG_MUTED,
            font=("Consolas", 8, "bold"),
            padx=6,
            pady=1,
        )
        self.lbl_slot2_badge.pack(side="left", padx=(4, 8))

        ttk.Button(
            slot_row,
            text="Clear Layout 2",
            style="Dark.TButton",
            command=self._clear_alt_layout,
        ).pack(side="right")

        # 3 ROI status rows
        self._roi_coord_vars: dict[str, tk.StringVar] = {}
        grid = tk.Frame(roi_card, bg=BG_CARD)
        grid.pack(fill="x")
        for idx, (key, title, color) in enumerate(
            [
                ("want_label", '"I WANT" Item Name Box', SKY),
                ("have_label", '"I HAVE" Item Name Box', AMBER),
                ("order_book", "Alt-Hovered Order Book Box", EMERALD),
            ]
        ):
            var = tk.StringVar(value="Not calibrated")
            self._roi_coord_vars[key] = var
            tk.Label(grid, text="●", bg=BG_CARD, fg=color, font=("Segoe UI", 10, "bold")).grid(row=idx, column=0, padx=(0, 6))
            tk.Label(grid, text=title, bg=BG_CARD, fg=FG_TEXT, font=("Segoe UI", 9, "bold"), width=28, anchor="w").grid(
                row=idx, column=1, sticky="w"
            )
            tk.Label(grid, textvariable=var, bg=BG_CARD, fg=FG_MUTED, font=("Consolas", 8), anchor="w").grid(
                row=idx, column=2, sticky="ew", padx=8
            )
            ttk.Button(
                grid,
                text="Re-draw",
                style="Dark.TButton",
                command=lambda k=key: self._launch_wizard(k),
            ).grid(row=idx, column=3, pady=2)
        grid.columnconfigure(2, weight=1)

        # Test / Debug toolbar
        test_bar = tk.Frame(roi_card, bg=BG_CARD)
        test_bar.pack(fill="x", pady=(8, 0))
        ttk.Button(test_bar, text="Capture Now (Dry Run)", style="Dark.TButton", command=self._trigger_dry_run_scan).pack(
            side="left", padx=(0, 8)
        )
        ttk.Button(test_bar, text="Capture & Push Live", style="Gold.TButton", command=self._trigger_manual_push_scan).pack(
            side="left", padx=(0, 8)
        )
        ttk.Button(test_bar, text="Test on Screenshot File...", style="Dark.TButton", command=self._test_on_file).pack(
            side="left"
        )
        self.lbl_monitor_warn = tk.Label(test_bar, text="", bg=BG_CARD, fg=AMBER, font=("Segoe UI", 8))
        self.lbl_monitor_warn.pack(side="right")

        # Debug Inspector split pane
        insp = tk.Frame(container, bg=BG_MAIN)
        insp.pack(fill="both", expand=True)

        # Left: Crop Previews
        left_card = tk.Frame(insp, bg=BG_CARD, highlightbackground=BORDER, highlightthickness=1, padx=12, pady=10)
        left_card.pack(side="left", fill="both", expand=True, padx=(0, 8))
        tk.Label(left_card, text="Captured Crop Previews", bg=BG_CARD, fg=GOLD, font=("Segoe UI", 9, "bold")).pack(
            anchor="w", pady=(0, 6)
        )

        self._crop_preview_labels: dict[str, tk.Label] = {}
        for key, caption in [
            ("want", '"I Want" Crop'),
            ("have", '"I Have" Crop'),
            ("book", "Order Book Crop"),
        ]:
            tk.Label(left_card, text=caption, bg=BG_CARD, fg=FG_MUTED, font=("Segoe UI", 8)).pack(anchor="w")
            lbl = tk.Label(
                left_card,
                text="(No capture yet)",
                bg=BG_INPUT,
                fg="#52525b",
                font=("Consolas", 8),
                relief="solid",
                bd=1,
            )
            lbl.pack(fill="x", pady=(2, 8))
            self._crop_preview_labels[key] = lbl

        # Right: Parsed OCR + Manual Push Override
        right_card = tk.Frame(insp, bg=BG_CARD, highlightbackground=BORDER, highlightthickness=1, padx=12, pady=10)
        right_card.pack(side="left", fill="both", expand=True)
        tk.Label(right_card, text="OCR Parse Inspector & Manual Override", bg=BG_CARD, fg=GOLD, font=("Segoe UI", 9, "bold")).pack(
            anchor="w", pady=(0, 6)
        )

        self.txt_debug = tk.Text(
            right_card,
            height=14,
            bg=BG_INPUT,
            fg=FG_TEXT,
            font=("Consolas", 9),
            relief="flat",
            wrap="word",
            padx=8,
            pady=6,
        )
        self.txt_debug.pack(fill="both", expand=True)
        self.txt_debug.insert("1.0", "Run a Dry Run or press your scan hotkey to inspect raw OCR lines and parsed tiers.")
        self.txt_debug.configure(state="disabled")

        # Manual override bar
        ov_frame = tk.Frame(right_card, bg=BG_CARD)
        ov_frame.pack(fill="x", pady=(8, 0))
        tk.Label(ov_frame, text="Have:", bg=BG_CARD, fg=FG_MUTED, font=("Segoe UI", 8)).grid(row=0, column=0, sticky="w")
        ttk.Entry(ov_frame, textvariable=self.var_manual_have, width=22).grid(row=0, column=1, sticky="ew", padx=(4, 8))
        tk.Label(ov_frame, text="Want:", bg=BG_CARD, fg=FG_MUTED, font=("Segoe UI", 8)).grid(row=0, column=2, sticky="w")
        ttk.Entry(ov_frame, textvariable=self.var_manual_want, width=22).grid(row=0, column=3, sticky="ew", padx=(4, 8))
        ttk.Button(ov_frame, text="Push Override", style="Gold.TButton", command=self._push_manual_override).grid(
            row=0, column=4
        )
        ov_frame.columnconfigure(1, weight=1)
        ov_frame.columnconfigure(3, weight=1)

    # ------------------------------------------------------------------
    # Tab 3: Most-Wanted Stale Legs
    # ------------------------------------------------------------------

    def _build_wanted_tab(self) -> None:
        container = tk.Frame(self.tab_wanted, bg=BG_MAIN, padx=8, pady=8)
        container.pack(fill="both", expand=True)

        card = tk.Frame(container, bg=BG_CARD, highlightbackground=BORDER, highlightthickness=1, padx=14, pady=12)
        card.pack(fill="both", expand=True)

        hdr = tk.Frame(card, bg=BG_CARD)
        hdr.pack(fill="x", pady=(0, 8))
        tk.Label(
            hdr,
            text="Most-Wanted Stale Legs — High-Impact Pairs Needing an F8 Live Check",
            bg=BG_CARD,
            fg=GOLD,
            font=("Segoe UI", 10, "bold"),
        ).pack(side="left")

        right_ctrl = tk.Frame(hdr, bg=BG_CARD)
        right_ctrl.pack(side="right")
        ttk.Checkbutton(right_ctrl, text="Auto-refresh (45s)", variable=self.var_auto_refresh_legs).pack(
            side="left", padx=(0, 8)
        )
        ttk.Button(right_ctrl, text="Refresh Now", style="Dark.TButton", command=self._refresh_stale_legs_async).pack(
            side="left"
        )

        tk.Label(
            card,
            text="Tip: Click any row to copy the 'I Want' item name to your clipboard for quick searching in PoE 2's Currency Exchange.",
            bg=BG_CARD,
            fg=FG_MUTED,
            font=("Segoe UI", 8),
        ).pack(anchor="w", pady=(0, 6))

        cols = ("have", "want", "roi", "routes", "vol", "last")
        self.tree_wanted = ttk.Treeview(card, columns=cols, show="headings", selectmode="browse")
        self.tree_wanted.heading("have", text="I Have")
        self.tree_wanted.heading("want", text="I Want")
        self.tree_wanted.heading("roi", text="Top ROI")
        self.tree_wanted.heading("routes", text="Routes")
        self.tree_wanted.heading("vol", text="Hourly Vol")
        self.tree_wanted.heading("last", text="Last Scanned")

        self.tree_wanted.column("have", width=210, anchor="w")
        self.tree_wanted.column("want", width=210, anchor="w")
        self.tree_wanted.column("roi", width=95, anchor="e", stretch=False)
        self.tree_wanted.column("routes", width=70, anchor="center", stretch=False)
        self.tree_wanted.column("vol", width=110, anchor="e", stretch=False)
        self.tree_wanted.column("last", width=160, anchor="w")

        scroll = ttk.Scrollbar(card, orient="vertical", command=self.tree_wanted.yview)
        self.tree_wanted.configure(yscrollcommand=scroll.set)
        self.tree_wanted.pack(side="left", fill="both", expand=True)
        scroll.pack(side="right", fill="y")
        self.tree_wanted.bind("<<TreeviewSelect>>", self._on_wanted_row_click)

    # ------------------------------------------------------------------
    # Actions & Event Handlers
    # ------------------------------------------------------------------

    def _toggle_token_visibility(self) -> None:
        self.entry_token.configure(show="" if self.var_show_token.get() else "•")

    def _apply_form_to_config(self) -> None:
        self.config.server_url = self.var_server_url.get().strip() or "http://127.0.0.1:3000"
        self.config.bearer_token = self.var_token.get().strip()
        self.config.league = self.var_league.get().strip()
        self.config.hotkey = self.var_hotkey.get().strip() or "F8"
        orient = self.var_orientation.get()
        self.config.ratio_orientation = "have_colon_want" if orient == "have_colon_want" else "want_colon_have"
        self.config.hud_toast_enabled = bool(self.var_hud_enabled.get())
        self.config.sound_feedback_enabled = bool(self.var_sound_enabled.get())
        self.config.push_competing_reverse = bool(self.var_push_reverse.get())
        self.config.save_debug_captures = bool(self.var_save_debug.get())
        self.config.start_minimized = bool(self.var_start_min.get())
        try:
            self.config.calibration_delay_seconds = max(0, min(10, int(self.var_cal_delay.get())))
        except Exception:
            self.config.calibration_delay_seconds = 3

        save_config(self.config)
        self.api.update_credentials(self.config.normalized_server_url(), self.config.bearer_token)
        if self.hotkey_listener.hotkey != self.config.hotkey:
            self.hotkey_listener.update_hotkey(self.config.hotkey)

    def _save_and_test_settings(self) -> None:
        self._apply_form_to_config()
        self.var_conn_status.set("Testing connection...")
        self.lbl_conn.configure(fg=AMBER)
        self._check_connection_async(sync_items=True, fetch_legs=True)

    def _check_connection_async(self, *, sync_items: bool = False, fetch_legs: bool = False) -> None:
        def _worker() -> None:
            health = self.api.check_health()
            synced = 0
            if health.ok and sync_items:
                try:
                    _, items = self.api.fetch_items()
                    synced = self.catalog.merge_server_items(items, persist_cache=True)
                except Exception:
                    pass
            legs: Optional[list[StaleLeg]] = None
            if health.ok and fetch_legs:
                try:
                    _, legs = self.api.fetch_stale_wanted_legs()
                except Exception:
                    pass
            self.root.after(0, lambda: self._apply_health_result(health, synced, legs))

        threading.Thread(target=_worker, daemon=True, name="ServerHealthCheck").start()

    def _apply_health_result(
        self,
        health: HealthStatus,
        synced_count: int,
        legs: Optional[list[StaleLeg]],
    ) -> None:
        if health.ok:
            league_str = health.league or "Active"
            self.var_conn_status.set(
                f"Connected · {league_str} · {health.opportunities} opps · {health.active_live_books} live"
            )
            self.lbl_conn.configure(fg=EMERALD)
            if synced_count > 0:
                self.var_catalog_status.set(f"Catalog: {len(self.catalog):,} items ({synced_count} synced)")
            else:
                self.var_catalog_status.set(f"Catalog: {len(self.catalog):,} items")
        else:
            err = (health.error or "Offline")[:70]
            self.var_conn_status.set(f"Offline · {err}")
            self.lbl_conn.configure(fg=ROSE)

        if legs is not None:
            self._render_stale_legs(legs)

    def _refresh_stale_legs_async(self) -> None:
        def _worker() -> None:
            try:
                _, legs = self.api.fetch_stale_wanted_legs()
                self.root.after(0, lambda: self._render_stale_legs(legs))
            except Exception:
                pass

        threading.Thread(target=_worker, daemon=True, name="FetchStaleLegs").start()

    def _schedule_legs_refresh(self) -> None:
        if self._quitting:
            return
        self._auto_refresh_job = self.root.after(45_000, self._periodic_legs_tick)

    def _periodic_legs_tick(self) -> None:
        if self._quitting:
            return
        if self.var_auto_refresh_legs.get():
            self._refresh_stale_legs_async()
        self._schedule_legs_refresh()

    def _render_stale_legs(self, legs: list[StaleLeg]) -> None:
        self._stale_legs = legs
        for item in self.tree_wanted.get_children():
            self.tree_wanted.delete(item)
        now = time.time()
        for idx, leg in enumerate(legs):
            if leg.last_scanned_at:
                age_m = max(0, int((now - leg.last_scanned_at) // 60))
                last_str = f"{age_m}m ago ({leg.last_scanned_by or '?'})"
            else:
                last_str = "Never"
            self.tree_wanted.insert(
                "",
                "end",
                iid=str(idx),
                values=(
                    leg.have_name,
                    leg.want_name,
                    f"+{leg.top_roi_pct:.1f}%",
                    str(leg.opportunity_count),
                    f"{leg.hourly_volume_div:.1f} Div/h",
                    last_str,
                ),
            )

    def _on_wanted_row_click(self, _event: tk.Event) -> None:
        sel = self.tree_wanted.selection()
        if not sel:
            return
        try:
            leg = self._stale_legs[int(sel[0])]
        except (ValueError, IndexError):
            return
        self.root.clipboard_clear()
        self.root.clipboard_append(leg.want_name)
        self._maybe_show_hud(
            "info",
            f"Copied: {leg.want_name}",
            f"Target pair: I Have {leg.have_name} → I Want {leg.want_name}",
            duration_ms=2200,
        )

    # ------------------------------------------------------------------
    # Hotkey, Scanning & Pipeline Callbacks
    # ------------------------------------------------------------------

    def _on_hotkey_status(self, ok: bool, msg: str) -> None:
        def _update() -> None:
            self.var_hotkey_status.set(msg)
            self.lbl_hotkey.configure(fg=EMERALD if ok else ROSE)
            self.tray.refresh_state(
                active=ok and self.hotkey_listener.enabled,
                tooltip=f"PoE 2 OCR Companion ({msg})",
            )

        self.root.after(0, _update)

    def _toggle_hotkey_enabled(self) -> None:
        new_state = not self.hotkey_listener.enabled
        self.hotkey_listener.set_enabled(new_state)
        if not new_state:
            self.var_hotkey_status.set("Hotkey: PAUSED")
            self.lbl_hotkey.configure(fg=AMBER)
        self.tray.refresh_state(active=new_state)

    def _on_hotkey_pressed(self) -> None:
        threading.Thread(
            target=lambda: self.pipeline.scan_live(push=True, source="hotkey"),
            daemon=True,
            name="HotkeyScan",
        ).start()

    def _trigger_manual_push_scan(self) -> None:
        self._apply_form_to_config()
        threading.Thread(
            target=lambda: self.pipeline.scan_live(push=True, source="manual"),
            daemon=True,
            name="ManualPushScan",
        ).start()

    def _trigger_dry_run_scan(self) -> None:
        self._apply_form_to_config()
        threading.Thread(
            target=lambda: self.pipeline.scan_live(push=False, source="manual"),
            daemon=True,
            name="DryRunScan",
        ).start()

    def _test_on_file(self) -> None:
        self._apply_form_to_config()
        file_path = filedialog.askopenfilename(
            title="Select Full-Screen PoE 2 Screenshot (PNG/JPG)",
            filetypes=[("Images", "*.png;*.jpg;*.jpeg;*.bmp"), ("All files", "*.*")],
        )
        if not file_path:
            return
        threading.Thread(
            target=lambda: self.pipeline.scan_image_file(Path(file_path), push=False),
            daemon=True,
            name="FileTestScan",
        ).start()

    def _push_manual_override(self) -> None:
        if not self._selected_outcome or not self._selected_outcome.parsed_book.available_tiers:
            messagebox.showwarning("Nothing to push", "Run a Dry Run or capture first so there are parsed tiers.")
            return
        self._apply_form_to_config()
        have_q = self.var_manual_have.get().strip()
        want_q = self.var_manual_want.get().strip()
        have_m = self.catalog.match_text(have_q, min_score=65.0)
        want_m = self.catalog.match_text(want_q, min_score=65.0)
        if not have_m or not want_m:
            messagebox.showerror(
                "Unknown Item Name",
                f"Could not resolve item names in catalog.\nHave='{have_q}' -> {have_m}\nWant='{want_q}' -> {want_m}",
            )
            return
        tiers = list(self._selected_outcome.parsed_book.available_tiers)
        base = self._selected_outcome
        threading.Thread(
            target=lambda: self.pipeline.push_manual(
                have_id=have_m.item.id,
                want_id=want_m.item.id,
                tiers=tiers,
                base_outcome=base,
            ),
            daemon=True,
            name="ManualOverridePush",
        ).start()

    def _on_pipeline_outcome_threadsafe(self, outcome: ScanOutcome) -> None:
        self.root.after(0, lambda: self._handle_outcome_on_ui(outcome))

    def _handle_outcome_on_ui(self, outcome: ScanOutcome) -> None:
        self._outcomes.insert(0, outcome)
        if len(self._outcomes) > 100:
            self._outcomes = self._outcomes[:100]

        ts_str = time.strftime("%H:%M:%S", time.localtime(outcome.timestamp))
        status_label = outcome.status.upper().replace("_", " ")
        self.tree_log.insert(
            "",
            0,
            values=(ts_str, status_label, outcome.summary, outcome.detail),
            tags=(outcome.status,),
        )

        self._inspect_outcome(outcome)
        self._maybe_show_hud(outcome.status, outcome.summary, outcome.detail)

        # Refresh Most-Wanted Stale Legs (and live counts) on every capture, in addition to the 45s timer
        self._check_connection_async(sync_items=False, fetch_legs=True)

    def _on_log_double_click(self, _event: tk.Event) -> None:
        sel = self.tree_log.selection()
        if not sel:
            return
        idx = self.tree_log.index(sel[0])
        if 0 <= idx < len(self._outcomes):
            self._inspect_outcome(self._outcomes[idx])
            self.notebook.select(self.tab_roi)

    def _inspect_outcome(self, outcome: ScanOutcome) -> None:
        self._selected_outcome = outcome

        # Update crop thumbnails
        if outcome.crops:
            self._set_preview("want", outcome.crops.want_img, max_w=360, max_h=64)
            self._set_preview("have", outcome.crops.have_img, max_w=360, max_h=64)
            self._set_preview("book", outcome.crops.book_img, max_w=360, max_h=240)

        if outcome.have_match:
            self.var_manual_have.set(outcome.have_match.item.name)
        if outcome.want_match:
            self.var_manual_want.set(outcome.want_match.item.name)

        lines: list[str] = [
            f"Status:   {outcome.status.upper()} ({outcome.duration_ms:.0f} ms) · {outcome.layout_name}",
            f"Summary:  {outcome.summary}",
            f"Detail:   {outcome.detail}",
            "",
            "--- Item Resolution ---",
            f"I Want:   {outcome.want_match.item.name + f' ({outcome.want_match.score:.0f}%)' if outcome.want_match else 'UNMATCHED'}",
            f"          ID: {outcome.want_match.item.id if outcome.want_match else '-'}",
            f"          Raw OCR: {outcome.want_raw_lines}",
            f"I Have:   {outcome.have_match.item.name + f' ({outcome.have_match.score:.0f}%)' if outcome.have_match else 'UNMATCHED'}",
            f"          ID: {outcome.have_match.item.id if outcome.have_match else '-'}",
            f"          Raw OCR: {outcome.have_raw_lines}",
            "",
            f"--- Parsed Order Book ({self.config.ratio_orientation}) ---",
        ]
        if outcome.parsed_book.available_tiers:
            for i, t in enumerate(outcome.parsed_book.available_tiers, 1):
                lines.append(
                    f"  #{i}: spend {t.ratio_left:g} have -> get {t.ratio_right:g} want "
                    f"(rate 1:{format_ratio_compact(t.rate)}) | stock {format_stock_compact(t.stock_available)}"
                )
        else:
            lines.append("  (No tiers parsed)")

        if outcome.parsed_book.competing_reverse_tiers:
            lines.append("")
            lines.append("--- Detected Competing Trades (Reverse Book) ---")
            for i, t in enumerate(outcome.parsed_book.competing_reverse_tiers, 1):
                lines.append(
                    f"  #{i}: spend {t.ratio_left:g} -> get {t.ratio_right:g} "
                    f"(rate 1:{format_ratio_compact(t.rate)}) | stock {format_stock_compact(t.stock_available)}"
                )

        lines.append("")
        lines.append("--- Raw Order Book OCR Rows ---")
        for ln in outcome.book_raw_lines:
            lines.append(f"  {ln}")

        self.txt_debug.configure(state="normal")
        self.txt_debug.delete("1.0", "end")
        self.txt_debug.insert("1.0", "\n".join(lines))
        self.txt_debug.configure(state="disabled")

    def _set_preview(self, key: str, img: Image.Image, *, max_w: int, max_h: int) -> None:
        copy = img.copy()
        copy.thumbnail((max_w, max_h), Image.Resampling.LANCZOS)
        photo = ImageTk.PhotoImage(copy)
        self._crop_photos[key] = photo
        lbl = self._crop_preview_labels[key]
        lbl.configure(image=photo, text="")

    def _clear_log(self) -> None:
        self._outcomes.clear()
        for item in self.tree_log.get_children():
            self.tree_log.delete(item)

    # ------------------------------------------------------------------
    # ROI Calibration Wizard
    # ------------------------------------------------------------------

    def _selected_roi_slot(self) -> tuple[str, RoiCalibration]:
        if self.var_roi_slot.get() == "alt":
            return "Layout 2", self.config.rois_alt
        return "Layout 1", self.config.rois

    def _clear_alt_layout(self) -> None:
        self.config.rois_alt = RoiCalibration()
        save_config(self.config)
        self._refresh_roi_labels()

    def _launch_wizard(self, single_key: Optional[str]) -> None:
        self._apply_form_to_config()
        delay = self.config.calibration_delay_seconds
        slot_key = self.var_roi_slot.get()
        layout_label, current_rois = self._selected_roi_slot()

        def _on_complete(new_rois: RoiCalibration) -> None:
            if slot_key == "alt":
                self.config.rois_alt = new_rois
            else:
                self.config.rois = new_rois
            save_config(self.config)
            self._refresh_roi_labels()
            self._show_window()
            self.notebook.select(self.tab_roi)
            self._maybe_show_hud(
                "pushed",
                f"{layout_label} Calibration Saved",
                f"Press {self.config.hotkey} while holding Alt over Market Ratio — active layout is auto-detected!",
            )

        wizard = RoiCalibrationWizard(
            root=self.root,
            existing=current_rois,
            on_complete=_on_complete,
            single_key=single_key,
            delay_seconds=delay,
            layout_label=layout_label,
        )
        wizard.start()

    def _refresh_roi_labels(self) -> None:
        def _fmt(box: Optional[RoiBox]) -> str:
            if not box:
                return "Not calibrated"
            return f"x={box.left}, y={box.top}, {box.width}×{box.height}px"

        _, active_rois = self._selected_roi_slot()
        self._roi_coord_vars["want_label"].set(_fmt(active_rois.want_label))
        self._roi_coord_vars["have_label"].set(_fmt(active_rois.have_label))
        self._roi_coord_vars["order_book"].set(_fmt(active_rois.order_book))

        s1_ok = self.config.rois.is_complete()
        s2_ok = self.config.rois_alt.is_complete()
        self.var_slot1_badge.set("READY" if s1_ok else "NOT SET")
        self.lbl_slot1_badge.configure(fg=EMERALD if s1_ok else ROSE)
        self.var_slot2_badge.set("READY" if s2_ok else "OPTIONAL")
        self.lbl_slot2_badge.configure(fg=EMERALD if s2_ok else FG_MUTED)

        try:
            current_sig = get_virtual_desktop().signature
            if active_rois.monitor_signature and active_rois.monitor_signature != current_sig:
                self.lbl_monitor_warn.configure(
                    text="Display layout changed since calibration — re-calibrate ROIs."
                )
            else:
                self.lbl_monitor_warn.configure(text="")
        except Exception:
            pass

    # ------------------------------------------------------------------
    # Window / Tray / HUD Lifecycle
    # ------------------------------------------------------------------

    def _maybe_show_hud(self, status: str, title: str, detail: str = "", duration_ms: int = 3800) -> None:
        if self.config.hud_toast_enabled:
            self.hud.show(status, title, detail, duration_ms=duration_ms)

    def _open_dashboard(self) -> None:
        url = self.config.normalized_server_url()
        if url:
            webbrowser.open(url)

    def _show_window(self) -> None:
        self.root.deiconify()
        self.root.lift()
        self.root.focus_force()

    def _hide_to_tray(self) -> None:
        self.root.withdraw()
        if not self._tray_notified:
            self._tray_notified = True
            self._maybe_show_hud(
                "info",
                "Minimized to System Tray",
                f"Still listening on {self.config.hotkey}. Double-click the gold orb tray icon to reopen.",
                duration_ms=3200,
            )

    def _quit_app(self) -> None:
        self._quitting = True
        if self._auto_refresh_job is not None:
            try:
                self.root.after_cancel(self._auto_refresh_job)
            except Exception:
                pass
        self.hud.hide()
        self.hotkey_listener.stop()
        self.tray.stop()
        if self._instance_guard is not None:
            self._instance_guard.release()
        try:
            self.root.destroy()
        except Exception:
            pass
