import { useEffect, useState } from 'react';
import {
  ANCHOR_CURRENCY_OPTIONS,
  getAnchorCurrencyOption,
  getItemMetadata,
  type Opportunity,
  type ScannerConfig,
} from '@poe2-scanner/shared';
import { Coins, Compass, Layers, Sparkles, TrendingUp } from 'lucide-react';
import { CurrencyOrbBadge } from './CurrencyOrbBadge';
import { formatInt, formatPct, formatPreset } from '../lib/format';

interface QuickControlsBarProps {
  config: ScannerConfig;
  topOpportunity: Opportunity | null;
  liveBookCount: number;
  totalOpportunities: number;
  onUpdateConfig: (patch: Partial<ScannerConfig>) => Promise<void>;
  onSelectTop?: (opp: Opportunity) => void;
}

const HOP_OPTIONS = [2, 3, 4, 5];

export function QuickControlsBar({
  config,
  topOpportunity,
  liveBookCount,
  totalOpportunities,
  onUpdateConfig,
  onSelectTop,
}: QuickControlsBarProps) {
  const anchorOpt = getAnchorCurrencyOption(config.anchor_currency_id);
  const anchorUnit = getItemMetadata(config.anchor_currency_id).shortName;
  const [budgetDraft, setBudgetDraft] = useState(String(Math.round(config.budget_div)));
  const [minRoiDraft, setMinRoiDraft] = useState(String(config.min_roi_pct));
  const [busyKey, setBusyKey] = useState<string | null>(null);

  useEffect(() => {
    setBudgetDraft(String(Math.round(config.budget_div)));
  }, [config.budget_div]);

  useEffect(() => {
    setMinRoiDraft(String(config.min_roi_pct));
  }, [config.min_roi_pct]);

  const applyPatch = async (key: string, patch: Partial<ScannerConfig>) => {
    setBusyKey(key);
    try {
      await onUpdateConfig(patch);
    } finally {
      setBusyKey(null);
    }
  };

  const handleSelectAnchor = (currencyId: string) => {
    if (currencyId === config.anchor_currency_id) return;
    const nextOpt = getAnchorCurrencyOption(currencyId);
    const nextBridges = config.bridge_currencies.includes(nextOpt.id)
      ? config.bridge_currencies
      : [...config.bridge_currencies, nextOpt.id];
    void applyPatch('anchor', {
      anchor_currency_id: nextOpt.id,
      budget_div: nextOpt.defaultBudget,
      bridge_currencies: nextBridges,
    });
  };

  const commitBudget = () => {
    const parsed = Math.floor(Number(budgetDraft));
    if (Number.isFinite(parsed) && parsed >= 1 && parsed !== config.budget_div) {
      void applyPatch('budget', { budget_div: parsed });
    } else {
      setBudgetDraft(String(Math.round(config.budget_div)));
    }
  };

  const commitMinRoi = () => {
    const parsed = Number(minRoiDraft);
    if (Number.isFinite(parsed) && parsed >= 0 && parsed !== config.min_roi_pct) {
      void applyPatch('minRoi', { min_roi_pct: parsed });
    } else {
      setMinRoiDraft(String(config.min_roi_pct));
    }
  };

  return (
    <div className="grid grid-cols-1 gap-2.5 lg:grid-cols-12">
      {/* Quick Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-zinc-800 bg-zinc-900 px-3.5 py-2.5 lg:col-span-8">
        {/* Starting Currency Selector (Div / Chaos / Ex) */}
        <div>
          <div className="text-[10px] font-medium text-zinc-400 uppercase">Start Currency</div>
          <div className="mt-0.5 inline-flex rounded border border-zinc-800 bg-zinc-950 p-0.5">
            {ANCHOR_CURRENCY_OPTIONS.map((opt) => {
              const active = config.anchor_currency_id === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  disabled={busyKey === 'anchor'}
                  onClick={() => handleSelectAnchor(opt.id)}
                  className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-semibold ${
                    active
                      ? 'bg-amber-500/20 text-amber-300'
                      : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  <CurrencyOrbBadge itemId={opt.id} />
                  {opt.shortName}
                </button>
              );
            })}
          </div>
        </div>

        <div className="hidden h-7 w-px bg-zinc-800 sm:block" />

        {/* Bankroll Budget (Active Anchor Currency, integer only) */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5">
            <Coins className="h-4 w-4 text-amber-400" />
            <div>
              <div className="text-[10px] font-medium text-zinc-400 uppercase">Bankroll</div>
              <div className="flex items-center gap-1">
                <input
                  type="number"
                  min={1}
                  step={anchorOpt.budgetStep}
                  aria-label={`Bankroll Budget in ${anchorOpt.label}`}
                  value={budgetDraft}
                  onChange={(e) => setBudgetDraft(e.target.value)}
                  onBlur={commitBudget}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') e.currentTarget.blur();
                  }}
                  className="w-20 rounded border border-zinc-700 bg-zinc-950 px-1.5 py-0.5 font-mono text-xs font-semibold text-amber-300 focus:border-amber-500 focus:outline-none"
                />
                <span className="text-[11px] text-zinc-400">{anchorUnit}</span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1">
            {anchorOpt.budgetPresets.map((val) => (
              <button
                key={val}
                type="button"
                disabled={busyKey === 'budget'}
                onClick={() => void applyPatch('budget', { budget_div: val })}
                className={`rounded border px-2 py-0.5 font-mono text-[11px] ${
                  Math.round(config.budget_div) === val
                    ? 'border-amber-500/60 bg-amber-500/15 font-semibold text-amber-300'
                    : 'border-zinc-800 bg-zinc-950 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200'
                }`}
              >
                {formatPreset(val)}
              </button>
            ))}
          </div>
        </div>

        <div className="hidden h-7 w-px bg-zinc-800 sm:block" />

        {/* Max Hops */}
        <div>
          <div className="flex items-center gap-1 text-[10px] font-medium text-zinc-400 uppercase">
            <Layers className="h-3 w-3 text-zinc-400" />
            Max Hops
          </div>
          <div className="mt-0.5 inline-flex rounded border border-zinc-800 bg-zinc-950 p-0.5">
            {HOP_OPTIONS.map((h) => (
              <button
                key={h}
                type="button"
                disabled={busyKey === 'hops'}
                onClick={() => void applyPatch('hops', { max_steps: h })}
                className={`rounded px-2 py-0.5 font-mono text-[11px] font-semibold ${
                  config.max_steps === h
                    ? 'bg-zinc-800 text-amber-300'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {h}
              </button>
            ))}
          </div>
        </div>

        <div className="hidden h-7 w-px bg-zinc-800 sm:block" />

        {/* Min ROI */}
        <div>
          <div className="flex items-center gap-1 text-[10px] font-medium text-zinc-400 uppercase">
            <Compass className="h-3 w-3 text-zinc-400" />
            Min ROI
          </div>
          <div className="mt-0.5 flex items-center gap-1">
            <input
              type="number"
              min={0}
              step={0.5}
              aria-label="Minimum ROI percentage"
              value={minRoiDraft}
              onChange={(e) => setMinRoiDraft(e.target.value)}
              onBlur={commitMinRoi}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur();
              }}
              className="w-14 rounded border border-zinc-700 bg-zinc-950 px-1.5 py-0.5 font-mono text-xs font-semibold text-zinc-100 focus:border-amber-500 focus:outline-none"
            />
            <span className="text-[11px] text-zinc-400">%</span>
          </div>
        </div>

        <div className="hidden h-7 w-px bg-zinc-800 sm:block" />

        {/* Gold Efficiency Toggle */}
        <button
          type="button"
          role="switch"
          aria-checked={config.gold_efficiency_enabled}
          disabled={busyKey === 'gold'}
          onClick={() =>
            void applyPatch('gold', {
              gold_efficiency_enabled: !config.gold_efficiency_enabled,
            })
          }
          className={`flex items-center gap-2 rounded-md border px-2.5 py-1.5 text-left ${
            config.gold_efficiency_enabled
              ? 'border-amber-500/60 bg-amber-500/10 text-amber-200'
              : 'border-zinc-800 bg-zinc-950 text-zinc-400 hover:border-zinc-700'
          }`}
        >
          <span
            className={`relative inline-flex h-4 w-8 shrink-0 items-center rounded-full border ${
              config.gold_efficiency_enabled
                ? 'border-amber-400 bg-amber-500'
                : 'border-zinc-700 bg-zinc-800'
            }`}
          >
            <span
              className={`inline-block h-3 w-3 transform rounded-full ${
                config.gold_efficiency_enabled
                  ? 'translate-x-4 bg-zinc-950'
                  : 'translate-x-0.5 bg-zinc-400'
              }`}
            />
          </span>
          <div>
            <div className="flex items-center gap-1 text-[11px] font-semibold">
              <Sparkles className="h-3 w-3 text-amber-400" />
              Gold Efficiency
            </div>
            <div className="text-[10px] opacity-75">
              {config.gold_efficiency_enabled ? `${anchorUnit} / 10k Gold ON` : 'OFF'}
            </div>
          </div>
        </button>
      </div>

      {/* Top Ranked Route Card */}
      <button
        type="button"
        disabled={!topOpportunity}
        onClick={() => topOpportunity && onSelectTop?.(topOpportunity)}
        className="flex items-center justify-between gap-3 rounded-lg border border-zinc-800 bg-zinc-900 px-3.5 py-2.5 text-left hover:border-zinc-700 disabled:cursor-default lg:col-span-4"
      >
        {topOpportunity ? (
          <>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 text-[10px] font-semibold text-amber-400 uppercase">
                <TrendingUp className="h-3 w-3" />
                Top Route · {totalOpportunities} Found
              </div>
              <div className="mt-0.5 truncate text-xs font-semibold text-zinc-100">
                {topOpportunity.path_names.join(' → ')}
              </div>
              <div className="mt-0.5 flex items-center gap-2 text-[11px] text-zinc-400">
                <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] text-zinc-200">
                  {topOpportunity.pricing_mode}
                </span>
                <span>
                  Cap {formatInt(topOpportunity.deployable_div)}{' '}
                  {topOpportunity.anchor_short_name || anchorUnit}
                </span>
                <span>·</span>
                <span>{liveBookCount} Live</span>
              </div>
            </div>
            <div className="shrink-0 text-right">
              <div className="font-mono text-sm font-bold text-amber-300">
                +{formatInt(topOpportunity.est_net_profit_div)}{' '}
                <span className="text-[11px] font-normal text-amber-400/80">
                  {topOpportunity.anchor_short_name || anchorUnit}
                </span>
              </div>
              <div className="font-mono text-xs font-semibold text-emerald-400">
                {formatPct(topOpportunity.roi_pct, true)}
              </div>
            </div>
          </>
        ) : (
          <div className="text-xs text-zinc-400">
            No routes above thresholds. Lower Min ROI or switch leagues.
          </div>
        )}
      </button>
    </div>
  );
}
