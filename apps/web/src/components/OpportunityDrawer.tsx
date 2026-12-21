import { useEffect, useMemo, useState } from 'react';
import {
  findMinProfitableIntegerStart,
  getItemMetadata,
  simulateIntegerCycle,
  type FlipClaim,
  type IntegerLegSpec,
  type Opportunity,
} from '@poe2-scanner/shared';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Clock,
  Coins,
  Lock,
  Radio,
  ShieldAlert,
  Trash2,
  Unlock,
  X,
} from 'lucide-react';
import { CurrencyOrbBadge } from './CurrencyOrbBadge';
import { PriceHistoryChart } from './PriceHistoryChart';
import {
  formatCountdown,
  formatDiv,
  formatGold,
  formatInt,
  formatPct,
  formatRatio,
} from '../lib/format';

interface OpportunityDrawerProps {
  opportunity: Opportunity | null;
  claim: FlipClaim | null;
  currentUser: string;
  nowSec: number;
  onClose: () => void;
  onToggleClaim: (oppId: string) => void;
  onRejectBook: (haveId: string, wantId: string, league: string) => Promise<void>;
}

export function OpportunityDrawer({
  opportunity,
  claim,
  currentUser,
  nowSec,
  onClose,
  onToggleClaim,
  onRejectBook,
}: OpportunityDrawerProps) {
  const [rejectingKey, setRejectingKey] = useState<string | null>(null);
  const [tradeSizeInt, setTradeSizeInt] = useState<number>(
    Math.max(1, Math.round(opportunity?.deployable_div ?? 10)),
  );

  useEffect(() => {
    if (opportunity) {
      setTradeSizeInt(Math.max(1, Math.round(opportunity.deployable_div)));
    }
  }, [opportunity?.id, opportunity?.deployable_div]);

  const legSpecs: IntegerLegSpec[] = useMemo(() => {
    if (!opportunity) return [];
    return opportunity.legs.map((leg) => ({
      haveId: leg.have_id,
      wantId: leg.want_id,
      rate: leg.effective_ratio,
      liveTiers: leg.live_book?.tiers,
    }));
  }, [opportunity]);

  const minProfitableStart = useMemo(() => {
    if (!opportunity || legSpecs.length === 0) return null;
    const searchLimit = Math.max(10_000, Math.round(opportunity.deployable_div) * 4);
    return findMinProfitableIntegerStart(legSpecs, searchLimit, opportunity.pricing_mode);
  }, [opportunity, legSpecs]);

  if (!opportunity) return null;

  const anchorUnit =
    opportunity.anchor_short_name ||
    getItemMetadata(opportunity.anchor_currency_id || opportunity.path[0]).shortName;
  const optimalSizeInt = Math.max(1, Math.round(opportunity.deployable_div));

  const sim = simulateIntegerCycle(legSpecs, tradeSizeInt, opportunity.pricing_mode);
  const simSteps = sim.steps.map((step, idx) => {
    const leg = opportunity.legs[idx];
    let instruction =
      opportunity.pricing_mode === 'LIMIT'
        ? 'Place Resting Limit Order'
        : 'Market / Instant Fill (Hourly Est.)';

    if (leg.live_book && step.walk) {
      if (opportunity.pricing_mode === 'VWAP') {
        instruction =
          step.fillablePct >= 99.9
            ? `Instant Sweep (${step.walk.tiers_consumed} live tier${step.walk.tiers_consumed === 1 ? '' : 's'})`
            : `Partial Live Depth (${step.fillablePct.toFixed(0)}% instant, rest limit)`;
      } else {
        instruction = `Undercut Live Wall (+${step.walk.undercut_edge_pct.toFixed(2)}% vs sweep)`;
      }
    }

    return {
      ...step,
      source: leg.source,
      instruction,
      haveShortName: getItemMetadata(step.haveId).shortName,
    };
  });

  const failedStepObj = sim.failedStep != null ? simSteps[sim.failedStep - 1] ?? null : null;
  const isRoundingZeroProfit = sim.executable && sim.profitInt <= 0;
  const suggestedJumpSize =
    minProfitableStart != null && minProfitableStart <= optimalSizeInt
      ? minProfitableStart
      : optimalSizeInt;

  const activeClaim = claim && claim.expires_at > nowSec ? claim : null;
  const claimedByMe = activeClaim?.claimed_by === currentUser;

  const handleReject = async (haveId: string, wantId: string) => {
    const key = `${haveId}|${wantId}`;
    setRejectingKey(key);
    try {
      await onRejectBook(haveId, wantId, opportunity.league);
    } finally {
      setRejectingKey(null);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/60" onClick={onClose}>
      <div
        className="flex h-full w-full max-w-3xl flex-col border-l border-zinc-800 bg-zinc-950"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-zinc-800 px-5 py-3.5">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`rounded px-2 py-0.5 text-[11px] font-semibold ${
                  opportunity.pricing_mode === 'VWAP'
                    ? 'bg-sky-500/15 text-sky-300'
                    : 'bg-amber-500/15 text-amber-300'
                }`}
              >
                {opportunity.pricing_mode}
              </span>
              <span className="rounded bg-zinc-800 px-2 py-0.5 text-[11px] text-zinc-300">
                {opportunity.steps}-Step {opportunity.kind}
              </span>
              {opportunity.has_live_override && (
                <span className="inline-flex items-center gap-1 rounded bg-emerald-500/15 px-2 py-0.5 text-[11px] font-semibold text-emerald-300">
                  <Radio className="h-3 w-3" />
                  {opportunity.live_leg_count}/{opportunity.steps} Live OCR Verified
                </span>
              )}
            </div>
            <h2 className="mt-1.5 text-base font-bold text-zinc-100">
              {opportunity.path_names.join(' → ')}
            </h2>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => onToggleClaim(opportunity.id)}
              className={`inline-flex items-center gap-1.5 rounded px-3 py-1.5 text-xs font-medium ${
                activeClaim
                  ? claimedByMe
                    ? 'bg-amber-500/20 text-amber-200 ring-1 ring-amber-500/50'
                    : 'bg-zinc-800 text-zinc-200 ring-1 ring-zinc-700'
                  : 'border border-zinc-700 bg-zinc-900 text-zinc-300 hover:border-amber-500/60 hover:text-amber-300'
              }`}
            >
              {activeClaim ? <Lock className="h-3.5 w-3.5" /> : <Unlock className="h-3.5 w-3.5" />}
              {activeClaim
                ? `${activeClaim.claimed_by} · ${formatCountdown(activeClaim.expires_at - nowSec)}`
                : 'Claim Flip (15m)'}
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
              aria-label="Close detail drawer"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        {/* Summary KPI Strip */}
        <div className="grid grid-cols-2 gap-2 border-b border-zinc-800 bg-zinc-900/70 px-5 py-3 sm:grid-cols-5">
          <div className="rounded border border-zinc-800 bg-zinc-950 p-2">
            <div className="text-[10px] text-zinc-400 uppercase">Est. Profit</div>
            <div className="mt-0.5 font-mono text-sm font-bold text-amber-300">
              +{formatInt(opportunity.est_net_profit_div)} {anchorUnit}
            </div>
          </div>
          <div className="rounded border border-zinc-800 bg-zinc-950 p-2">
            <div className="text-[10px] text-zinc-400 uppercase">ROI / Hurdle</div>
            <div className="mt-0.5 font-mono text-sm font-bold text-emerald-400">
              {formatPct(opportunity.roi_pct, true)}
            </div>
            <div className="text-[10px] text-zinc-500">
              Hurdle {opportunity.hurdle_pct.toFixed(1)}%
            </div>
          </div>
          <div className="rounded border border-zinc-800 bg-zinc-950 p-2">
            <div className="text-[10px] text-zinc-400 uppercase">Optimal Size</div>
            <div className="mt-0.5 font-mono text-sm font-bold text-zinc-100">
              {formatInt(opportunity.deployable_div)} {anchorUnit}
            </div>
            <div className="text-[10px] text-zinc-500">
              Min leg {formatDiv(opportunity.bottleneck_volume_div)} {anchorUnit}/h
            </div>
          </div>
          <div className="rounded border border-zinc-800 bg-zinc-950 p-2">
            <div className="text-[10px] text-zinc-400 uppercase">Stability</div>
            <div className="mt-0.5 font-mono text-sm font-bold text-sky-300">
              {opportunity.persistence_hits}/{opportunity.persistence_window} hrs
            </div>
          </div>
          <div className="rounded border border-zinc-800 bg-zinc-950 p-2">
            <div className="flex items-center gap-1 text-[10px] text-zinc-400 uppercase">
              <Coins className="h-3 w-3 text-yellow-400" /> Gold Cost
            </div>
            <div className="mt-0.5 font-mono text-sm font-bold text-yellow-300">
              {formatGold(opportunity.total_gold_cost)}
            </div>
            <div className="text-[10px] text-zinc-500">
              {opportunity.net_div_per_10k_gold != null
                ? `${formatDiv(opportunity.net_div_per_10k_gold)} ${anchorUnit} / 10k`
                : '—'}
            </div>
          </div>
        </div>

        {/* Scrollable Legs Breakdown */}
        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {/* Step-by-Step Execution Playbook */}
          <div className="rounded-lg border border-amber-500/35 bg-zinc-900 p-3.5">
            <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="flex items-center gap-1.5 text-xs font-bold tracking-wide text-amber-300 uppercase">
                  <CheckCircle2 className="h-4 w-4" />
                  Step-by-Step Currency Exchange Playbook (Whole Integers)
                </h3>
                <p className="text-[11px] text-zinc-400">
                  Exact whole-integer <strong className="text-zinc-200">I Have → I Want</strong> amounts to enter in-game (zero decimals)
                </p>
              </div>
              <div className="flex items-center gap-2">
                {tradeSizeInt !== optimalSizeInt && (
                  <button
                    type="button"
                    onClick={() => setTradeSizeInt(optimalSizeInt)}
                    className="rounded border border-amber-500/40 bg-amber-500/10 px-2 py-1 font-mono text-[11px] font-semibold text-amber-300 hover:bg-amber-500/20"
                  >
                    Optimal ({formatInt(optimalSizeInt)})
                  </button>
                )}
                <label className="inline-flex items-center gap-2 text-xs text-zinc-300">
                  <span>Trade Size ({anchorUnit}):</span>
                  <input
                    type="number"
                    min={1}
                    step={1}
                    value={tradeSizeInt}
                    onChange={(e) => {
                      const raw = Number(e.target.value);
                      setTradeSizeInt(Number.isFinite(raw) ? Math.max(0, Math.floor(raw)) : 0);
                    }}
                    className="w-24 rounded border border-zinc-700 bg-zinc-950 px-2 py-1 text-right font-mono text-xs text-amber-300 focus:border-amber-500 focus:outline-none"
                  />
                </label>
              </div>
            </div>

            {!sim.executable && (
              <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2 rounded border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
                <div className="flex items-center gap-2">
                  <AlertTriangle className="h-4 w-4 shrink-0 text-rose-400" />
                  <span>
                    Cannot execute:{' '}
                    {failedStepObj
                      ? `Step ${failedStepObj.step} receives ${formatRatio(failedStepObj.rawWantQty)} ${failedStepObj.wantName} (< 1 whole item).`
                      : `Trade size must be at least 1 whole ${anchorUnit}.`}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setTradeSizeInt(suggestedJumpSize)}
                  className="rounded border border-rose-400/50 bg-rose-500/20 px-2 py-0.5 font-mono text-[11px] font-semibold text-rose-100 hover:bg-rose-500/30"
                >
                  Set to {formatInt(suggestedJumpSize)} {anchorUnit}
                </button>
              </div>
            )}

            {isRoundingZeroProfit && (
              <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2 rounded border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                <div className="flex items-center gap-2">
                  <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
                  <span>
                    Integer rounding absorbs the profit at {formatInt(sim.actualStartInt)} {anchorUnit} (returns{' '}
                    {formatInt(sim.endInt)} {anchorUnit} = {sim.profitInt >= 0 ? `+${sim.profitInt}` : sim.profitInt}{' '}
                    {anchorUnit}).
                    {minProfitableStart != null && (
                      <>
                        {' '}
                        Need at least{' '}
                        <strong className="font-mono text-amber-100">
                          {formatInt(minProfitableStart)} {anchorUnit}
                        </strong>{' '}
                        for +1 whole {anchorUnit} profit.
                      </>
                    )}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setTradeSizeInt(suggestedJumpSize)}
                  className="rounded border border-amber-400/50 bg-amber-500/20 px-2 py-0.5 font-mono text-[11px] font-semibold text-amber-100 hover:bg-amber-500/30"
                >
                  Set to {formatInt(suggestedJumpSize)} {anchorUnit}
                </button>
              </div>
            )}

            <div className="space-y-1.5">
              {simSteps.map((s) => (
                <div
                  key={s.step}
                  className={`flex flex-wrap items-center justify-between gap-2 rounded border bg-zinc-950 px-3 py-2 text-xs ${
                    s.failed ? 'border-rose-500/45' : 'border-zinc-800'
                  }`}
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-zinc-800 font-mono text-[11px] font-bold text-amber-300">
                      {s.step}
                    </span>
                    <span className="text-zinc-400">I Have</span>
                    <CurrencyOrbBadge itemId={s.haveId} />
                    <span
                      className={`font-mono font-semibold ${
                        s.failed ? 'text-rose-400' : 'text-zinc-100'
                      }`}
                    >
                      {s.failed ? formatInt(s.incomingHaveInt) : formatInt(s.haveQtyInt)} {s.haveName}
                    </span>
                    <ArrowRight className="h-3.5 w-3.5 text-zinc-600" />
                    <span className="text-zinc-400">I Want</span>
                    <CurrencyOrbBadge itemId={s.wantId} />
                    <span
                      className={`font-mono font-semibold ${
                        s.failed ? 'text-rose-400' : 'text-emerald-300'
                      }`}
                    >
                      {s.failed ? '0' : formatInt(s.wantQtyInt)} {s.wantName}
                    </span>
                    {!s.failed && s.leftoverHaveInt > 0 && (
                      <span className="rounded bg-zinc-800/90 px-1.5 py-0.5 font-mono text-[10px] text-zinc-300">
                        {s.step === 1
                          ? `${formatInt(s.leftoverHaveInt)} ${s.haveShortName} unspent`
                          : `+${formatInt(s.leftoverHaveInt)} ${s.haveShortName} change`}
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-[11px]">
                    <span className="font-mono text-zinc-300" title={`Market rate 1 : ${formatRatio(s.marketRate)}`}>
                      1 : {formatRatio(s.failed ? s.marketRate : s.realizedRate)}
                    </span>
                    <span
                      className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                        s.source === 'LIVE'
                          ? 'bg-emerald-500/15 text-emerald-300'
                          : 'bg-zinc-800 text-zinc-400'
                      }`}
                    >
                      {s.instruction}
                    </span>
                  </div>
                </div>
              ))}
            </div>

            <div className="mt-2.5 space-y-1 border-t border-zinc-800 pt-2 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-zinc-400">
                  Deployed{' '}
                  <strong className="font-mono text-zinc-200">
                    {formatInt(sim.actualStartInt)} {anchorUnit}
                  </strong>
                  {sim.unspentStartInt > 0 && (
                    <span className="text-zinc-500">
                      {' '}
                      ({formatInt(sim.unspentStartInt)} {anchorUnit} unspent)
                    </span>
                  )}{' '}
                  → End{' '}
                  <strong className="font-mono text-amber-300">
                    {formatInt(sim.endInt)} {anchorUnit}
                  </strong>
                </span>
                {!sim.executable ? (
                  <span className="font-mono font-semibold text-rose-400">
                    Not executable (&lt; 1 item) · Est. Profit: 0 {anchorUnit}
                  </span>
                ) : sim.profitInt <= 0 ? (
                  <span className="font-mono font-semibold text-amber-400">
                    Profit: {sim.profitInt >= 0 ? `+${formatInt(sim.profitInt)}` : formatInt(sim.profitInt)}{' '}
                    {anchorUnit} ({formatPct(sim.roiPct, true)}) ·{' '}
                    <span className="text-yellow-300">{formatGold(sim.totalGoldCost)} Gold</span>
                  </span>
                ) : (
                  <span className="font-mono font-semibold text-emerald-400">
                    Est. Profit: +{formatInt(sim.profitInt)} {anchorUnit} ({formatPct(sim.roiPct, true)}) ·{' '}
                    <span className="text-yellow-300">{formatGold(sim.totalGoldCost)} Gold</span>
                  </span>
                )}
              </div>

              {sim.leftoverItems.length > 0 && (
                <div className="text-[11px] text-zinc-400">
                  Bonus leftover change kept in stash (not counted in ROI):{' '}
                  <span className="font-mono text-zinc-200">
                    {sim.leftoverItems
                      .map((item) => `+${formatInt(item.qty)} ${item.short_name}`)
                      .join(', ')}
                  </span>
                </div>
              )}
            </div>
          </div>

          {opportunity.legs.map((leg, idx) => {
            const live = leg.live_book;
            const liveRemaining = live
              ? Math.max(0, live.captured_at + live.ttl_seconds - nowSec)
              : 0;
            const key = `${leg.have_id}|${leg.want_id}`;

            return (
              <div
                key={key + idx}
                className="space-y-3 rounded-lg border border-zinc-800 bg-zinc-900 p-3.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-zinc-800 font-mono text-xs font-bold text-amber-300">
                      {idx + 1}
                    </span>
                    <div>
                      <div className="flex items-center gap-1.5 text-sm font-semibold text-zinc-100">
                        <CurrencyOrbBadge itemId={leg.have_id} />
                        <span>{leg.have_name}</span>
                        <span className="text-zinc-500">→</span>
                        <CurrencyOrbBadge itemId={leg.want_id} />
                        <span>{leg.want_name}</span>
                      </div>
                      <div className="text-[11px] text-zinc-400">
                        Rate:{' '}
                        <span className="font-mono font-semibold text-zinc-200">
                          1 : {formatRatio(leg.effective_ratio)}
                        </span>{' '}
                        · Vol:{' '}
                        <span className="font-mono text-zinc-200">
                          {formatDiv(leg.hourly_volume_div)} {anchorUnit}/h
                        </span>{' '}
                        · Gold:{' '}
                        <span className="font-mono text-yellow-300">{formatGold(leg.estimated_gold)}</span>
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                    <span
                      className={`rounded px-2 py-0.5 font-semibold ${
                        leg.source === 'LIVE'
                          ? 'bg-emerald-500/15 text-emerald-300'
                          : 'bg-zinc-800 text-zinc-400'
                      }`}
                    >
                      {leg.source === 'LIVE' ? 'LIVE OCR' : 'HOURLY API'}
                    </span>
                    <span className="rounded bg-zinc-950 px-2 py-0.5 font-mono text-zinc-300">
                      6h {formatPct(leg.trend.change_6h_pct, true)} · 24h{' '}
                      {formatPct(leg.trend.change_24h_pct, true)} · 7d{' '}
                      {formatPct(leg.trend.change_7d_pct, true)}
                    </span>
                    {leg.trend.falling_knife && (
                      <span className="rounded bg-rose-500/20 px-2 py-0.5 font-semibold text-rose-300">
                        FALLING KNIFE
                      </span>
                    )}
                    {leg.trend.spike_risk && (
                      <span className="inline-flex items-center gap-1 rounded bg-amber-500/20 px-2 py-0.5 font-semibold text-amber-300">
                        <AlertTriangle className="h-3 w-3" />
                        Z={leg.trend.spike_zscore?.toFixed(1)}
                      </span>
                    )}
                  </div>
                </div>

                {/* Live OCR Order Book Panel */}
                {live && (
                  <div className="space-y-2.5 rounded border border-emerald-500/30 bg-emerald-950/20 p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-xs text-emerald-300">
                        <Radio className="h-4 w-4" />
                        <span>
                          Live Order Book by <strong>{live.submitted_by}</strong>
                        </span>
                        <span className="inline-flex items-center gap-1 rounded bg-emerald-500/15 px-2 py-0.5 font-mono text-[11px]">
                          <Clock className="h-3 w-3" />
                          Fresh for {formatCountdown(liveRemaining)}
                        </span>
                      </div>

                      <button
                        type="button"
                        disabled={rejectingKey === key}
                        onClick={() => void handleReject(leg.have_id, leg.want_id)}
                        className="inline-flex items-center gap-1 rounded border border-rose-500/40 bg-rose-500/10 px-2 py-1 text-[11px] font-medium text-rose-300 hover:bg-rose-500/20 disabled:opacity-50"
                      >
                        <Trash2 className="h-3 w-3" />
                        {rejectingKey === key ? 'Rejecting…' : 'Reject Bad Scan'}
                      </button>
                    </div>

                    {live.walk.wall_warning && (
                      <div className="flex items-center gap-2 rounded border border-yellow-500/40 bg-yellow-500/10 px-2.5 py-1.5 text-xs text-yellow-200">
                        <ShieldAlert className="h-4 w-4 shrink-0 text-yellow-400" />
                        {live.walk.wall_warning}
                      </div>
                    )}

                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                      <div className="rounded border border-zinc-800 bg-zinc-950 p-2">
                        <div className="text-[10px] text-zinc-400 uppercase">Instant Sweep Fill</div>
                        <div className="mt-0.5 font-mono text-sm font-bold text-zinc-100">
                          1 : {formatRatio(live.walk.instant_sweep_ratio)}
                        </div>
                        <div className="text-[11px] text-zinc-400">
                          {live.walk.sweep_fillable_pct.toFixed(0)}% fillable ({live.walk.tiers_consumed} tier
                          {live.walk.tiers_consumed === 1 ? '' : 's'})
                        </div>
                      </div>
                      <div className="rounded border border-zinc-800 bg-zinc-950 p-2">
                        <div className="text-[10px] text-zinc-400 uppercase">Recommended Undercut</div>
                        <div className="mt-0.5 font-mono text-sm font-bold text-emerald-300">
                          1 : {formatRatio(live.walk.recommended_undercut_ratio)}
                        </div>
                        <div className="text-[11px] text-emerald-400/80">
                          +{live.walk.undercut_edge_pct.toFixed(2)}% edge vs sweep
                        </div>
                      </div>
                      <div className="rounded border border-zinc-800 bg-zinc-950 p-2">
                        <div className="text-[10px] text-zinc-400 uppercase">Visible Book Depth</div>
                        <div className="mt-0.5 font-mono text-sm font-bold text-sky-300">
                          {Math.round(live.total_visible_stock).toLocaleString()} units
                        </div>
                        <div className="text-[11px] text-zinc-400">{live.tiers.length} OCR tiers</div>
                      </div>
                    </div>

                    <div className="overflow-hidden rounded border border-zinc-800 bg-zinc-950">
                      <table className="w-full text-left font-mono text-xs">
                        <thead className="border-b border-zinc-800 bg-zinc-900 text-[10px] text-zinc-400 uppercase">
                          <tr>
                            <th className="px-2.5 py-1.5">Tier</th>
                            <th className="px-2.5 py-1.5">Ratio (Have : Want)</th>
                            <th className="px-2.5 py-1.5 text-right">Rate (Want / Have)</th>
                            <th className="px-2.5 py-1.5 text-right">Stock</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-zinc-800/70">
                          {live.tiers.map((t, ti) => {
                            const isWall = live.walk.wall_tier_index === ti;
                            return (
                              <tr key={ti} className={isWall ? 'bg-yellow-500/10' : ''}>
                                <td className="px-2.5 py-1 text-zinc-400">
                                  #{ti + 1} {isWall && <span className="text-yellow-300">(WALL)</span>}
                                </td>
                                <td className="px-2.5 py-1 text-zinc-200">
                                  {t.ratio_left} : {t.ratio_right}
                                </td>
                                <td className="px-2.5 py-1 text-right text-emerald-300">
                                  {formatRatio(t.ratio_right / t.ratio_left)}
                                </td>
                                <td className="px-2.5 py-1 text-right text-zinc-200">
                                  {Math.round(t.stock_available).toLocaleString()}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                <PriceHistoryChart
                  haveId={leg.have_id}
                  wantId={leg.want_id}
                  haveName={leg.have_name}
                  wantName={leg.want_name}
                />
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
