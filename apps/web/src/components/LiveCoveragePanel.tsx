import { useState } from 'react';
import {
  getItemMetadata,
  type LiveOrderBook,
  type ScannerConfig,
  type StaleWantedLeg,
} from '@poe2-scanner/shared';
import { AlertTriangle, Clock, Crosshair, Radio, Trash2 } from 'lucide-react';
import { CurrencyOrbBadge } from './CurrencyOrbBadge';
import { formatAge, formatCountdown, formatDiv, formatPct, formatRatio } from '../lib/format';

interface LiveCoveragePanelProps {
  liveBooks: LiveOrderBook[];
  staleWantedLegs: StaleWantedLeg[];
  config: ScannerConfig;
  nowSec: number;
  onRejectBook: (haveId: string, wantId: string, league: string) => Promise<void>;
}

function getBookTtlSeconds(book: LiveOrderBook, config: ScannerConfig): number {
  const bridges = new Set(config.bridge_currencies);
  if (bridges.has(book.have_id) && bridges.has(book.want_id)) {
    return (config.bridge_freshness_ttl_minutes || config.freshness_ttl_minutes) * 60;
  }
  return (config.target_freshness_ttl_minutes || config.freshness_ttl_minutes) * 60;
}

export function LiveCoveragePanel({
  liveBooks,
  staleWantedLegs,
  config,
  nowSec,
  onRejectBook,
}: LiveCoveragePanelProps) {
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const anchorUnit = getItemMetadata(config.anchor_currency_id).shortName;

  const handleReject = async (b: LiveOrderBook) => {
    const k = `${b.have_id}|${b.want_id}`;
    setBusyKey(k);
    try {
      await onRejectBook(b.have_id, b.want_id, b.league);
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
      {/* Left: Recently Scanned Crowdsourced Books */}
      <div className="rounded-lg border border-zinc-800 bg-zinc-900 p-4">
        <div className="mb-3 flex items-center justify-between">
          <div>
            <h3 className="flex items-center gap-2 text-sm font-semibold text-zinc-100">
              <Radio className="h-4 w-4 text-emerald-400" />
              Crowdsourced Live Order Books
            </h3>
            <p className="text-xs text-zinc-400">
              Pushed by friends pressing{' '}
              <kbd className="rounded bg-zinc-800 px-1 py-0.5 text-[10px] text-zinc-200">F8</kbd>{' '}
              over in-game Alt tooltips
            </p>
          </div>
          <span className="rounded-full bg-zinc-800 px-2.5 py-0.5 font-mono text-xs text-zinc-300">
            {liveBooks.length} cached
          </span>
        </div>

        {liveBooks.length === 0 ? (
          <div className="rounded border border-dashed border-zinc-800 p-8 text-center text-xs text-zinc-500">
            No live OCR scans pushed yet.
          </div>
        ) : (
          <div className="space-y-2">
            {liveBooks.map((b) => {
              const ttl = getBookTtlSeconds(b, config);
              const age = Math.max(0, nowSec - b.captured_at);
              const remaining = Math.max(0, ttl - age);
              const isFresh = !b.quarantined && remaining > 0;
              const haveName = getItemMetadata(b.have_id).name;
              const wantName = getItemMetadata(b.want_id).name;
              const k = `${b.have_id}|${b.want_id}`;

              return (
                <div
                  key={k}
                  className={`rounded border p-3 text-xs ${
                    b.quarantined
                      ? 'border-rose-500/40 bg-rose-950/20'
                      : isFresh
                        ? 'border-emerald-500/35 bg-emerald-950/15'
                        : 'border-zinc-800 bg-zinc-950 opacity-75'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-1.5 font-semibold text-zinc-100">
                        <CurrencyOrbBadge itemId={b.have_id} />
                        <span>{haveName}</span>
                        <span className="text-zinc-500">→</span>
                        <CurrencyOrbBadge itemId={b.want_id} />
                        <span>{wantName}</span>
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-zinc-400">
                        <span>
                          Best: <strong className="font-mono text-zinc-200">1 : {formatRatio(b.best_ratio)}</strong>
                        </span>
                        <span>
                          Stock: <strong className="font-mono text-zinc-200">{Math.round(b.total_visible_stock).toLocaleString()}</strong>
                        </span>
                        <span>
                          By: <strong className="text-amber-300">{b.submitted_by}</strong>
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      {b.quarantined ? (
                        <span className="inline-flex items-center gap-1 rounded bg-rose-500/20 px-2 py-0.5 text-[10px] font-semibold text-rose-300">
                          <AlertTriangle className="h-3 w-3" /> QUARANTINED
                        </span>
                      ) : isFresh ? (
                        <span className="inline-flex items-center gap-1 rounded bg-emerald-500/20 px-2 py-0.5 font-mono text-[10px] font-semibold text-emerald-300">
                          <Clock className="h-3 w-3" /> {formatCountdown(remaining)}
                        </span>
                      ) : (
                        <span className="rounded bg-zinc-800 px-2 py-0.5 font-mono text-[10px] text-zinc-400">
                          STALE ({formatAge(age)})
                        </span>
                      )}

                      <button
                        type="button"
                        disabled={busyKey === k}
                        onClick={() => void handleReject(b)}
                        className="rounded p-1 text-zinc-400 hover:bg-rose-500/20 hover:text-rose-300"
                        title="Clear / Reject Scan"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                  {b.quarantined && b.quarantine_reason && (
                    <div className="mt-2 rounded bg-rose-500/10 px-2 py-1 text-[11px] text-rose-300">
                      {b.quarantine_reason}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Right: Most-Wanted Stale Legs */}
      <div className="rounded-lg border border-zinc-800 bg-zinc-900 p-4">
        <div className="mb-3">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-zinc-100">
            <Crosshair className="h-4 w-4 text-amber-400" />
            Most-Wanted Stale Legs (Need F8 Check)
          </h3>
          <p className="text-xs text-zinc-400">
            High-impact hourly legs powering top flips that haven&apos;t been live-verified yet
          </p>
        </div>

        {staleWantedLegs.length === 0 ? (
          <div className="rounded border border-dashed border-zinc-800 p-8 text-center text-xs text-zinc-500">
            All top opportunity legs are currently live-verified (or no opportunities found).
          </div>
        ) : (
          <div className="divide-y divide-zinc-800 rounded border border-zinc-800 bg-zinc-950">
            {staleWantedLegs.map((leg) => (
              <div
                key={`${leg.have_id}|${leg.want_id}`}
                className="flex items-center justify-between gap-3 px-3 py-2 text-xs"
              >
                <div>
                  <div className="flex items-center gap-1.5 font-medium text-zinc-100">
                    <CurrencyOrbBadge itemId={leg.have_id} />
                    <span>{leg.have_name}</span>
                    <span className="text-zinc-500">→</span>
                    <CurrencyOrbBadge itemId={leg.want_id} />
                    <span>{leg.want_name}</span>
                  </div>
                  <div className="mt-0.5 text-[11px] text-zinc-400">
                    Used in <strong className="text-amber-300">{leg.opportunity_count}</strong> top routes · Vol{' '}
                    <span className="font-mono">
                      {formatDiv(leg.hourly_volume_div)} {anchorUnit}/h
                    </span>
                    {leg.last_scanned_at && (
                      <span className="ml-2 text-zinc-500">
                        Last scanned {formatAge(Math.max(0, nowSec - leg.last_scanned_at))} by{' '}
                        {leg.last_scanned_by}
                      </span>
                    )}
                  </div>
                </div>
                <span className="shrink-0 rounded bg-amber-500/15 px-2 py-0.5 font-mono text-[11px] font-semibold text-amber-300">
                  Up to {formatPct(leg.top_roi_pct, true)}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
