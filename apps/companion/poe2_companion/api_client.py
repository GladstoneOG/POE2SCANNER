from __future__ import annotations

import time
from dataclasses import dataclass, field
from typing import Any, Optional

import requests


@dataclass
class HealthStatus:
    ok: bool
    league: str = ""
    opportunities: int = 0
    active_live_books: int = 0
    solve_ms: Optional[float] = None
    error: Optional[str] = None


@dataclass
class PushResult:
    ok: bool
    status_code: int
    accepted: bool = False
    updated: bool = False
    quarantined: bool = False
    reason: Optional[str] = None
    solve_ms: Optional[float] = None
    error: Optional[str] = None
    raw_response: dict[str, Any] = field(default_factory=dict)


@dataclass
class StaleLeg:
    have_id: str
    want_id: str
    have_name: str
    want_name: str
    opportunity_count: int
    top_roi_pct: float
    hourly_volume_div: float
    last_scanned_at: Optional[int] = None
    last_scanned_by: Optional[str] = None


class ScannerApiClient:
    """HTTP client for the PoE 2 Currency Exchange Arbitrage Scanner server."""

    def __init__(self, base_url: str, bearer_token: str = "", timeout: float = 8.0) -> None:
        self.base_url = base_url.strip().rstrip("/")
        self.bearer_token = bearer_token.strip()
        self.timeout = timeout
        self._session = requests.Session()
        self._session.headers.update({"User-Agent": "poe2-scanner-companion/0.1"})

    def update_credentials(self, base_url: str, bearer_token: str) -> None:
        self.base_url = base_url.strip().rstrip("/")
        self.bearer_token = bearer_token.strip()

    def _url(self, path: str) -> str:
        if not self.base_url:
            raise ValueError("Server URL is not configured")
        return f"{self.base_url}{path}"

    def check_health(self) -> HealthStatus:
        try:
            resp = self._session.get(self._url("/api/health"), timeout=self.timeout)
            resp.raise_for_status()
            data = resp.json()
            return HealthStatus(
                ok=data.get("status") == "ok",
                league=str(data.get("league") or ""),
                opportunities=int(data.get("opportunities") or 0),
                active_live_books=int(data.get("active_live_books") or 0),
                solve_ms=float(data["solve_ms"]) if data.get("solve_ms") is not None else None,
            )
        except Exception as exc:
            return HealthStatus(ok=False, error=str(exc))

    def fetch_items(self) -> tuple[str, list[dict[str, Any]]]:
        resp = self._session.get(self._url("/api/items"), timeout=self.timeout)
        resp.raise_for_status()
        data = resp.json()
        return str(data.get("league") or ""), list(data.get("items") or [])

    def fetch_leagues(self) -> tuple[str, list[str]]:
        resp = self._session.get(self._url("/api/leagues"), timeout=self.timeout)
        resp.raise_for_status()
        data = resp.json()
        resolved = str(data.get("resolved_league") or "")
        leagues = [str(l.get("name")) for l in (data.get("leagues") or []) if isinstance(l, dict) and l.get("name")]
        return resolved, leagues

    def fetch_stale_wanted_legs(self) -> tuple[str, list[StaleLeg]]:
        resp = self._session.get(self._url("/api/opportunities"), timeout=self.timeout)
        resp.raise_for_status()
        data = resp.json()
        result = data.get("result") or {}
        league = str((result.get("stats") or {}).get("league") or "")
        legs: list[StaleLeg] = []
        for raw in result.get("stale_wanted_legs") or []:
            try:
                legs.append(
                    StaleLeg(
                        have_id=str(raw["have_id"]),
                        want_id=str(raw["want_id"]),
                        have_name=str(raw.get("have_name") or raw["have_id"]),
                        want_name=str(raw.get("want_name") or raw["want_id"]),
                        opportunity_count=int(raw.get("opportunity_count") or 0),
                        top_roi_pct=float(raw.get("top_roi_pct") or 0.0),
                        hourly_volume_div=float(raw.get("hourly_volume_div") or 0.0),
                        last_scanned_at=raw.get("last_scanned_at"),
                        last_scanned_by=raw.get("last_scanned_by"),
                    )
                )
            except (KeyError, TypeError, ValueError):
                continue
        return league, legs

    def push_order_book(
        self,
        *,
        have_id: str,
        want_id: str,
        tiers: list[dict[str, float]],
        league: str = "",
        captured_at: Optional[int] = None,
    ) -> PushResult:
        if not self.bearer_token:
            return PushResult(
                ok=False,
                status_code=0,
                error="Missing Bearer token — generate one in Dashboard → Settings → Vault Settings & Tokens.",
            )

        payload: dict[str, Any] = {
            "league": league.strip(),
            "have_id": have_id,
            "want_id": want_id,
            "tiers": tiers,
            "captured_at": int(captured_at or time.time()),
        }
        headers = {
            "Authorization": f"Bearer {self.bearer_token}",
            "Content-Type": "application/json",
        }
        try:
            resp = self._session.post(
                self._url("/api/ocr/push"),
                json=payload,
                headers=headers,
                timeout=self.timeout,
            )
            try:
                data = resp.json()
            except Exception:
                data = {"error": resp.text.strip() or f"HTTP {resp.status_code}"}

            if resp.status_code in (200, 202):
                return PushResult(
                    ok=True,
                    status_code=resp.status_code,
                    accepted=bool(data.get("accepted")),
                    updated=bool(data.get("updated")),
                    quarantined=bool(data.get("quarantined")),
                    reason=data.get("reason"),
                    solve_ms=float(data["solve_ms"]) if data.get("solve_ms") is not None else None,
                    raw_response=data,
                )
            return PushResult(
                ok=False,
                status_code=resp.status_code,
                error=str(data.get("error") or f"HTTP {resp.status_code}"),
                raw_response=data,
            )
        except Exception as exc:
            return PushResult(ok=False, status_code=0, error=str(exc))
