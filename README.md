# PoE 2 Currency Exchange Arbitrage & Live Order-Book Scanner

Self-hosted Path of Exile 2 Currency Exchange flipping suite designed for a 24/7 Windows PC and shared privately with friends over **Tailscale**.

- **Web Dashboard (`apps/web`):** PoE 2 Wraeclast dark-gold UI with live WebSocket updates, home-page Bankroll / Max Hops / Gold Efficiency quick controls, 24h–30d SQLite charts, step-by-step execution playbook, and 15-minute synchronized flip claims.
- **Backend + Solver (`apps/server`):** Polls GGG's public hourly Currency Exchange CDN, stores 30 days of normalized history in local SQLite (`better-sqlite3`), runs a `<150ms` multi-hop simple-cycle DFS solver, caches crowdsourced OCR order books, and embeds the **Discord Bot**.
- **Local OCR Companion (`apps/companion`):** Lightweight Windows Python tray app using **RapidOCR (ONNX)**, a 3-step freeze-frame ROI calibration wizard, `F8` / `Alt+F8` global hotkey capture, click-through HUD toast feedback, OCR debug inspector, and a live Most-Wanted Stale Legs checklist.
- **Shared Domain Math (`packages/shared`):** 1,746 official PoE 2 Currency Exchange items, Gold-fee lookup table, walk-the-book math, and >3x OCR outlier quarantine.

---

## 1. Initial Build & Backfill

> **Windows Note:** Always run `npm.cmd` (or ensure Node's `npm.cmd` is first in PATH).

```powershell
# 1. Install dependencies & build shared + web + server
npm.cmd install
npm.cmd run build

# 2. Create your .env config
copy .env.example .env
notepad .env
```

Set at minimum in `.env`:
```env
HOST=127.0.0.1
PORT=3000
GGG_USER_AGENT=poe2-flipper/0.1 (contact: your-email@example.com)
PUBLIC_DASHBOARD_URL=https://YOUR-PC-NAME.YOUR-TAILNET.ts.net
```

Backfill 7 days (168 hours) politely from GGG's CDN (1.5s delay between requests):
```powershell
npm.cmd run backfill -- --backfill-hours 168
```

Test locally right away:
```powershell
npm.cmd run start
# Open http://127.0.0.1:3000
```

---

## 2. Discord Bot Setup

1. Open the [Discord Developer Portal](https://discord.com/developers/applications) and click **New Application** (e.g., `PoE2 Exchange Bot`).
2. Copy the **Application ID** (`General Information` → `Application ID`) → put it in `.env` as `DISCORD_CLIENT_ID`.
3. Go to the **Bot** tab → click **Reset Token** → copy the token → put it in `.env` as `DISCORD_BOT_TOKEN`.
   - *No privileged gateway intents are required* (the bot only uses `Guilds` + Slash Commands).
4. Go to **OAuth2 → URL Generator**:
   - **Scopes:** check `bot` and `applications.commands`
   - **Bot Permissions:** check `View Channels`, `Send Messages`, `Embed Links`
   - Open the generated URL to invite the bot to your Discord server.
5. In Discord (enable `User Settings → Advanced → Developer Mode`):
   - Right-click your Discord server icon → **Copy Server ID** → `.env` `DISCORD_GUILD_ID` *(setting this makes slash commands appear instantly instead of waiting up to 1 hour)*.
   - Right-click your alerts channel → **Copy Channel ID** → `.env` `DISCORD_ALERT_CHANNEL_ID`.

### Available Discord Slash Commands
- `/budget <divs>` — Updates shared bankroll budget in SQLite and live-refreshes all browsers.
- `/maxsteps <2-5>` — Changes max cycle hops (2–5) and re-solves live.
- `/gold <on|off>` — Toggles Gold Efficiency scoring (`Div / 10k Gold`).
- `/freshness <minutes>` — Updates live OCR TTL across the group.
- `/scan` — Recomputes immediately and posts the top 5 routes with deep links.
- `/pair <item_name>` — Shows 6h/24h/7d momentum, spreads, live OCR status, and top routes for an item (e.g., `/pair Chaos`).

---

## 3. Tailscale Private HTTPS + Friend Access

Expose the local server privately over HTTPS + WebSockets to your tailnet:
```powershell
tailscale serve --bg http://127.0.0.1:3000
```
Run `tailscale serve status` to see your private HTTPS URL (e.g. `https://workshop-pc.tailnet-abc.ts.net`), and paste that exact URL into `.env` as `PUBLIC_DASHBOARD_URL` so Discord alert links open directly on your friends' browsers.

### Unattended Mode (So Tailscale Works Before Windows Login!)
Run PowerShell as **Administrator**:
```powershell
tailscale up --unattended
```
This keeps the Tailscale tunnel and `tailscale serve` active even when the PC reboots to the Windows lock screen before anyone logs in.

### Generate Friend OCR Tokens
Create a personal Bearer token per friend (or from the **Vault Settings & Tokens** tab in the dashboard):
```powershell
npm.cmd run client:add -- Alex
```

---

## 4. Always-On Pre-Login Persistence (Auto-Start on Reboot, Before Login)

We provide a zero-dependency Windows persistence installer that registers `PoE2CurrencyScanner` to start automatically **at boot before any user logs in** (under `NT AUTHORITY\SYSTEM`, or via `nssm.exe` if installed), with automatic restart on crash and log output to `logs\server.log`.

Run PowerShell **as Administrator** in the repo root:
```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\install-windows-service.ps1
```

Useful management commands (as Administrator):
```powershell
# Check status
Get-ScheduledTask -TaskName PoE2CurrencyScanner | Select-Object TaskName, State

# Tail live server + Discord bot logs
Get-Content .\logs\server.log -Wait -Tail 50

# Restart after pulling updates or editing .env
Stop-ScheduledTask -TaskName PoE2CurrencyScanner
Start-ScheduledTask -TaskName PoE2CurrencyScanner

# Uninstall
powershell -ExecutionPolicy Bypass -File .\scripts\uninstall-windows-service.ps1
```

---

## 5. Local OCR Companion App (`apps/companion`)

Each friend running PoE 2 on Windows can push live in-game Currency Exchange order books to the server with a single `F8` keypress (even while holding `Alt` over the Market Ratio tooltip):

1. Ensure **Python 3.10+** is installed on Windows.
2. Double-click `apps\companion\start.bat` (auto-creates `.venv` and installs RapidOCR + UI dependencies on first launch).
3. Enter your Tailscale HTTPS server URL (or `http://127.0.0.1:3000` locally) and your personal **Bearer Token**, then click **Save & Test Connection**.
4. Click **Calibrate ROIs** and draw 3 boxes on your frozen PoE 2 Currency Exchange screen (`I Want` name, `I Have` name, and the `Alt`-hovered Order Book tooltip).
5. In-game, hold `Alt` over Market Ratio and press `F8` to push live depth and trigger an instant group-wide re-solve.

See [`apps/companion/README.md`](./apps/companion/README.md) for full details and troubleshooting.
