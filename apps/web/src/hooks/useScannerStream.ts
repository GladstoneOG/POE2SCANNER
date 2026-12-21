import { useEffect, useRef, useState } from 'react';
import {
  DEFAULT_SCANNER_CONFIG,
  type FlipClaim,
  type LeagueInfo,
  type LiveOrderBook,
  type PollerStatus,
  type ScannerConfig,
  type SolverResult,
  type WsServerMessage,
} from '@poe2-scanner/shared';
import { fetchOpportunities } from '../lib/api';

export interface ScannerStreamState {
  connected: boolean;
  loading: boolean;
  result: SolverResult | null;
  config: ScannerConfig;
  liveBooks: LiveOrderBook[];
  claims: FlipClaim[];
  availableLeagues: string[];
  leagues: LeagueInfo[];
  poller: PollerStatus | null;
  lastEventBanner: string | null;
  nowSec: number;
}

export function useScannerStream(): ScannerStreamState {
  const [connected, setConnected] = useState(false);
  const [loading, setLoading] = useState(true);
  const [result, setResult] = useState<SolverResult | null>(null);
  const [config, setConfig] = useState<ScannerConfig>(DEFAULT_SCANNER_CONFIG);
  const [liveBooks, setLiveBooks] = useState<LiveOrderBook[]>([]);
  const [claims, setClaims] = useState<FlipClaim[]>([]);
  const [availableLeagues, setAvailableLeagues] = useState<string[]>([]);
  const [leagues, setLeagues] = useState<LeagueInfo[]>([]);
  const [poller, setPoller] = useState<PollerStatus | null>(null);
  const [lastEventBanner, setLastEventBanner] = useState<string | null>(null);
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));
  const bannerTimer = useRef<number | null>(null);

  const showBanner = (msg: string) => {
    setLastEventBanner(msg);
    if (bannerTimer.current) window.clearTimeout(bannerTimer.current);
    bannerTimer.current = window.setTimeout(() => setLastEventBanner(null), 5000);
  };

  // Adaptive lightweight ticker: 5s when live books or claims are active, 30s when idle
  const hasActiveTimers = liveBooks.length > 0 || claims.length > 0;
  useEffect(() => {
    const intervalMs = hasActiveTimers ? 5_000 : 30_000;
    const id = window.setInterval(() => {
      setNowSec(Math.floor(Date.now() / 1000));
    }, intervalMs);
    return () => window.clearInterval(id);
  }, [hasActiveTimers]);

  // Initial REST hydration + auto-reconnecting WebSocket subscription
  useEffect(() => {
    let alive = true;
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let pingTimer: number | null = null;

    fetchOpportunities()
      .then((data) => {
        if (!alive) return;
        setResult(data.result);
        setConfig(data.config);
        setLiveBooks(data.live_books);
        setClaims(data.claims);
        setAvailableLeagues(data.available_leagues);
        setLeagues(data.leagues ?? []);
        if (data.poller) setPoller(data.poller);
        setLoading(false);
      })
      .catch(() => {
        if (alive) setLoading(false);
      });

    const connect = () => {
      if (!alive) return;
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const url = `${proto}//${window.location.host}/ws`;
      ws = new WebSocket(url);

      ws.onopen = () => {
        if (!alive) return;
        setConnected(true);
        pingTimer = window.setInterval(() => {
          if (ws?.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'ping' }));
          }
        }, 25_000);
      };

      ws.onmessage = (evt) => {
        if (!alive) return;
        try {
          const msg = JSON.parse(String(evt.data)) as WsServerMessage;
          if (msg.type === 'snapshot') {
            setResult(msg.payload.result);
            setConfig(msg.payload.config);
            setLiveBooks(msg.payload.live_books);
            setClaims(msg.payload.claims);
            setAvailableLeagues(msg.payload.available_leagues);
            setLeagues(msg.payload.leagues ?? []);
            if (msg.payload.poller) setPoller(msg.payload.poller);
            setLoading(false);
          } else if (msg.type === 'poller_updated') {
            setPoller(msg.payload.poller);
          } else if (msg.type === 'opportunities_updated') {
            setResult(msg.payload.result);
            setLiveBooks(msg.payload.live_books);
            const who = msg.payload.triggered_by ? ` (${msg.payload.triggered_by})` : '';
            const label =
              msg.payload.reason === 'ocr_push'
                ? `Live OCR book pushed${who} · re-solved in ${msg.payload.result.stats.solve_ms}ms`
                : msg.payload.reason === 'config_updated'
                  ? `Settings updated${who} · re-solved in ${msg.payload.result.stats.solve_ms}ms`
                  : msg.payload.reason === 'ocr_rejected'
                    ? `OCR scan rejected${who} · re-solved`
                    : msg.payload.reason === 'hourly_poll'
                      ? `New GGG hourly market snapshot ingested`
                      : `Manual scan completed (${msg.payload.result.stats.solve_ms}ms)`;
            showBanner(label);
          } else if (msg.type === 'config_updated') {
            setConfig(msg.payload.config);
          } else if (msg.type === 'claims_updated') {
            setClaims(msg.payload.claims);
          } else if (msg.type === 'book_pushed') {
            setLiveBooks((prev) => {
              const next = prev.filter(
                (b) =>
                  !(
                    b.league === msg.payload.book.league &&
                    b.have_id === msg.payload.book.have_id &&
                    b.want_id === msg.payload.book.want_id
                  ),
              );
              return [msg.payload.book, ...next];
            });
          }
        } catch {
          // ignore invalid frame
        }
      };

      ws.onclose = () => {
        if (!alive) return;
        setConnected(false);
        if (pingTimer) window.clearInterval(pingTimer);
        reconnectTimer = window.setTimeout(connect, 2500);
      };

      ws.onerror = () => {
        ws?.close();
      };
    };

    connect();

    return () => {
      alive = false;
      if (pingTimer) window.clearInterval(pingTimer);
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      if (bannerTimer.current) window.clearTimeout(bannerTimer.current);
      ws?.close();
    };
  }, []);

  return {
    connected,
    loading,
    result,
    config,
    liveBooks,
    claims,
    availableLeagues,
    leagues,
    poller,
    lastEventBanner,
    nowSec,
  };
}
