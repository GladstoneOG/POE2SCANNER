# PoE 2 Exchange OCR Companion (`apps/companion`)

Local Windows Python companion app for pushing live in-game Currency Exchange order books to your self-hosted PoE 2 Arbitrage Scanner via **RapidOCR (ONNX)**.

- **100% ToS-safe & read-only:** Pure manual-hotkey screen capture (`mss` + `RapidOCR`). Zero memory reading, zero game hooks, zero automated clicks.
- **Works while holding `Alt`:** Uses Win32 `RegisterHotKey` for both `F8` and `Alt+F8` (no Administrator privileges required).
- **Resolution & ultrawide agnostic:** One-time 3-step freeze-frame ROI calibration wizard draws boxes directly on your screen.
- **Non-intrusive in-game UX:** System tray icon, click-through non-focus-stealing HUD toast, optional beep feedback, OCR debug inspector, and live **Most-Wanted Stale Legs** checklist.

---

## Quick Start (Windows)

1. Install **Python 3.10+** (make sure **"Add Python to PATH"** is checked).
2. Double-click [`start.bat`](./start.bat) (or run it from PowerShell).
   - On the first launch, it automatically creates `.venv` and installs all Python dependencies (`rapidocr-onnxruntime`, `mss`, `Pillow`, `pystray`, `rapidfuzz`, `requests`).
3. In the Companion window (**Connection & Live Log** tab):
   - Paste your Scanner **Server URL** (e.g. `http://127.0.0.1:3000` or your Tailscale HTTPS URL `https://your-pc.tailnet.ts.net`).
   - Paste your personal **Bearer Token** (generated from Dashboard → **Vault Settings & Tokens** or `npm.cmd run client:add -- <YourName>`).
   - Click **Save & Test Connection** — this verifies health and syncs active-league items.
4. Calibrate your 3 screen regions once:
   - Open PoE 2's Currency Exchange UI and select any two currencies.
   - Click **Calibrate ROIs** (default 3-second countdown lets you switch back to PoE 2 and **hold `Alt` over Market Ratio**).
   - When the screen freezes, drag 3 boxes:
     1. **"I Want" Item Name** (top slot)
     2. **"I Have" Item Name** (bottom slot)
     3. **Alt-Hovered Order Book Tooltip** (Available Trades ratio + stock rows)
5. Play! Whenever you check a pair in the Currency Exchange, **hold `Alt` over Market Ratio and press `F8`**.
   - A click-through HUD banner confirms the push (or alerts you if the server quarantined an outlier).
   - Check the **Most-Wanted Stale Legs** tab to see high-impact routes needing an `F8` check — click any row to copy the item name for fast searching.

## Running Tests

```powershell
cd apps\companion
.\.venv\Scripts\python.exe -m pytest -v
```
