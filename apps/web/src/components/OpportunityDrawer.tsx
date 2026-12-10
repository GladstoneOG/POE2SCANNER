import { useEffect, useState } from 'react';
import { getGoldFeePerUnit, walkOrderBook, type FlipClaim, type Opportunity } from '@poe2-scanner/shared';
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
  const [tradeSizeDiv, setTradeSizeDiv] = useState<number>(opportunity?.deployable_div ?? 10);

  useEffect(() => {
    if (opportunity) {
      setTradeSizeDiv(Math.ceil(opportunity.deployable_div * 100 - 1e-9) / 100);
    }
  }, [opportunity?.id]);

  if (!opportunity) return null;

  const simSteps = (() => {
    const startDiv = Math.max(0, Number.isFinite(tradeSizeDiv) ? tradeSizeDiv : 0);
    let runningHave = startDiv;
    let totalGold = 0;
    let cumRate = 1;
    let minStartDiv = 1;

    const steps = opportunity.legs.map((leg, idx) => {
      const live = leg.live_book;
      let rate = leg.effective_ratio;
      let fillablePct = 100;
      let instruction =
        opportunity.pricing_mode === 'LIMIT'
          ? 'Place Resting Limit Order'
          : 'Market / Instant Fill (Hourly Est.)';

      if (live) {
        const dynamicWalk = walkOrderBook(live.tiers, Math.max(1e-6, runningHave));
        if (opportunity.pricing_mode === 'VWAP' && dynamicWalk.instant_sweep_ratio > 0) {
          rate = dynamicWalk.instant_sweep_ratio;
          fillablePct = dynamicWalk.sweep_fillable_pct;
          instruction =
            fillablePct >= 99.9
              ? `Instant Sweep (${dynamicWalk.tiers_consumed} live tier${dynamicWalk.tiers_consumed === 1 ? '' : 's'})`
              : `Partial Live Depth (${fillablePct.toFixed(0)}% instant, rest limit)`;
        } else if (opportunity.pricing_mode === 'LIMIT' && dynamicWalk.recommended_undercut_ratio > 0) {
          rate = dynamicWalk.recommended_undercut_ratio;
          instruction = `Undercut Live Wall (+${dynamicWalk.undercut_edge_pct.toFixed(2)}% vs sweep)`;
        }
      }

      const haveQty = runningHave;
      const wantQty = haveQty * rate;
      const isSubUnitHave = haveQty < 1 - 1e-9;
      const isSubUnitWant = wantQty < 1 - 1e-9;

      cumRate *= rate;
      if (Number.isFinite(cumRate) && cumRate > 0) {
        minStartDiv = Math.max(minStartDiv, 1 / cumRate);
      }

      const gold = Math.round(wantQty * getGoldFeePerUnit(leg.want_id));
      totalGold += gold;
      runningHave = wantQty;

      return {
        step: idx + 1,
        haveId: leg.have_id,
        wantId: leg.want_id,
        haveName: leg.have_name,
        wantName: leg.want_name,
        haveQty,
        wantQty,
        isSubUnitHave,
        isSubUnitWant,
        rate,
        gold,
        source: leg.source,
        fillablePct,
        instruction,
      };
    });

    const firstSubUnitStep = steps.find((s) => s.isSubUnitHave || s.isSubUnitWant);
    const firstSubUnit = firstSubUnitStep
      ? firstSubUnitStep.isSubUnitHave
        ? { step: firstSubUnitStep.step, itemName: firstSubUnitStep.haveName, qty: firstSubUnitStep.haveQty }
        : { step: firstSubUnitStep.step, itemName: firstSubUnitStep.wantName, qty: firstSubUnitStep.wantQty }
      : null;

    const hasSubUnit =
      startDiv < 1 - 1e-9 || steps.some((s) => s.isSubUnitHave || s.isSubUnitWant);
    const minExecutableDiv = Math.ceil(minStartDiv - 1e-9);
    const endDiv = runningHave;
    const profitDiv = hasSubUnit ? 0 : endDiv - startDiv;
    const roiPct = hasSubUnit || startDiv <= 0 ? 0 : (profitDiv / startDiv) * 100;
    return {
      steps,
      startDiv,
      endDiv,
      profitDiv,
      roiPct,
      totalGold,
      hasSubUnit,
      minStartDiv,
      minExecutableDiv,
      firstSubUnit,
    };
  })();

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
              +{formatDiv(opportunity.est_net_profit_div)} Div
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
            <div className="text-[10px] text-zinc-400 uppercase">Trade Cap</div>
            <div className="mt-0.5 font-mono text-sm font-bold text-zinc-100">
              {formatDiv(opportunity.deployable_div)} Div
            </div>
            <div className="text-[10px] text-zinc-500">
              Min leg {formatDiv(opportunity.bottleneck_volume_div)} Div/h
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
                ? `${formatDiv(opportunity.net_div_per_10k_gold)} Div / 10k`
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
                  Step-by-Step Currency Exchange Playbook
                </h3>
                <p className="text-[11px] text-zinc-400">
                  Exact <strong className="text-zinc-200">I Have → I Want</strong> amounts to enter in-game
                </p>
              </div>
              <label className="inline-flex items-center gap-2 text-xs text-zinc-300">
                <span>Trade Size (Div):</span>
                <input
                  type="number"
                  min={1}
                  step={1}
                  value={tradeSizeDiv}
                  onChange={(e) => setTradeSizeDiv(Math.max(0, Number(e.target.value) || 0))}
                  className="w-20 rounded border border-zinc-700 bg-zinc-950 px-2 py-1 text-right font-mono text-xs text-amber-300 focus:border-amber-500 focus:outline-none"
                />
              </label>
            </div>

            {simSteps.hasSubUnit && (
              <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2 rounded border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
                <div className="flex items-center gap-2">
                  <AlertTriangle className="h-4 w-4 shrink-0 text-rose-400" />
                  <span>
                    Cannot execute: {simSteps.firstSubUnit
                      ? `Step ${simSteps.firstSubUnit.step} trades ${formatRatio(simSteps.firstSubUnit.qty)} ${simSteps.firstSubUnit.itemName} (< 1 item).`
                      : 'Trade size must be at least 1 full unit on every step.'}{' '}
                    Need at least{' '}
                    <strong className="font-mono text-rose-100">
                      {formatDiv(simSteps.minExecutableDiv)} Div
                    </strong>
                    .
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setTradeSizeDiv(simSteps.minExecutableDiv)}
                  className="rounded border border-rose-400/50 bg-rose-500/20 px-2 py-0.5 font-mono text-[11px] font-semibold text-rose-100 hover:bg-rose-500/30"
                >
                  Set to {simSteps.minExecutableDiv} Div
                </button>
              </div>
            )}

            <div className="space-y-1.5">
              {simSteps.steps.map((s) => (
                <div
                  key={s.step}
                  className={`flex flex-wrap items-center justify-between gap-2 rounded border bg-zinc-950 px-3 py-2 text-xs ${
                    s.isSubUnitHave || s.isSubUnitWant ? 'border-rose-500/45' : 'border-zinc-800'
                  }`}
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-zinc-800 font-mono text-[11px] font-bold text-amber-300">
                      {s.step}
                    </span>
                    <span className="text-zinc-400">Put</span>
                    <CurrencyOrbBadge itemId={s.haveId} />
                    <span
                      className={`font-mono font-semibold ${
                        s.isSubUnitHave ? 'text-rose-400' : 'text-zinc-100'
                      }`}
                    >
                      {formatRatio(s.haveQty)} {s.haveName}
                    </span>
                    <ArrowRight className="h-3.5 w-3.5 text-zinc-600" />
                    <span className="text-zinc-400">Receive</span>
                    <CurrencyOrbBadge itemId={s.wantId} />
                    <span
                      className={`font-mono font-semibold ${
                        s.isSubUnitWant ? 'text-rose-400' : 'text-emerald-300'
                      }`}
                    >
                      {formatRatio(s.wantQty)} {s.wantName}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-[11px]">
                    <span className="font-mono text-zinc-300">1 : {formatRatio(s.rate)}</span>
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

            <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-zinc-800 pt-2 text-xs">
              <span className="text-zinc-400">
                Start <strong className="font-mono text-zinc-200">{formatDiv(simSteps.startDiv)} Div</strong> → End{' '}
                <strong className="font-mono text-amber-300">{formatDiv(simSteps.endDiv)} Div</strong>
              </span>
              {simSteps.hasSubUnit ? (
                <span className="font-mono font-semibold text-rose-400">
                  Not executable (&lt; 1 item) · Est. Profit: 0.00 Div
                </span>
              ) : (
                <span className="font-mono font-semibold text-emerald-400">
                  Est. Profit: +{formatDiv(simSteps.profitDiv)} Div ({formatPct(simSteps.roiPct, true)}) ·{' '}
                  <span className="text-yellow-300">{formatGold(simSteps.totalGold)} Gold</span>
                </span>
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
                          {formatDiv(leg.hourly_volume_div)} Div/h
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
