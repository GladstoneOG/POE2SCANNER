import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ALL_ITEM_CATEGORIES,
  ITEM_CATEGORY_LABELS,
  getItemMetadata,
  type FlipClaim,
  type ItemCategory,
  type Opportunity,
  type OpportunityKind,
  type PricingMode,
  type ScannerConfig,
} from '@poe2-scanner/shared';
import {
  AlertTriangle,
  ArrowUpDown,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Filter,
  Flame,
  Lock,
  Radio,
  Search,
  ShieldAlert,
  TrendingDown,
  Unlock,
} from 'lucide-react';
import { CurrencyOrbBadge } from './CurrencyOrbBadge';
import { Sparkline } from './Sparkline';
import { formatAge, formatCountdown, formatDiv, formatInt, formatPct } from '../lib/format';

const PAGE_SIZE = 10;

type SortKey =
  | 'score'
  | 'est_net_profit_div'
  | 'roi_pct'
  | 'profit_per_hop_pct'
  | 'deployable_div'
  | 'persistence_hits'
  | 'net_div_per_10k_gold';

function SortHeader({
  label,
  k,
  sortKey,
  onSort,
  align = 'right',
}: {
  label: string;
  k: SortKey;
  sortKey: SortKey;
  onSort: (k: SortKey) => void;
  align?: 'left' | 'right';
}) {
  return (
    <th
      className={`px-3 py-2 text-[11px] font-semibold tracking-wider text-zinc-400 uppercase ${
        align === 'right' ? 'text-right' : 'text-left'
      }`}
    >
      <button
        type="button"
        onClick={() => onSort(k)}
        className={`inline-flex items-center gap-1 hover:text-zinc-100 ${
          sortKey === k ? 'text-amber-300' : ''
        }`}
      >
        {label}
        <ArrowUpDown className="h-3 w-3 opacity-60" />
      </button>
    </th>
  );
}

interface OpportunitiesTableProps {
  opportunities: Opportunity[];
  config: ScannerConfig;
  claims: FlipClaim[];
  currentUser: string;
  nowSec: number;
  selectedId: string | null;
  onSelect: (opp: Opportunity) => void;
  onToggleClaim: (oppId: string) => void;
}

export function OpportunitiesTable({
  opportunities,
  config,
  claims,
  currentUser,
  nowSec,
  selectedId,
  onSelect,
  onToggleClaim,
}: OpportunitiesTableProps) {
  const [search, setSearch] = useState('');
  const [modeFilter, setModeFilter] = useState<'ALL' | PricingMode>('ALL');
  const [kindFilter, setKindFilter] = useState<'ALL' | OpportunityKind>('ALL');
  const [liveOnly, setLiveOnly] = useState(false);
  const [hideRisky, setHideRisky] = useState(false);
  const [selectedCategories, setSelectedCategories] = useState<Set<ItemCategory>>(
    () => new Set(ALL_ITEM_CATEGORIES),
  );
  const [catMenuOpen, setCatMenuOpen] = useState(false);
  const catMenuRef = useRef<HTMLDivElement | null>(null);
  const [sortKey, setSortKey] = useState<SortKey>('score');
  const [sortDir, setSortDir] = useState<'desc' | 'asc'>('desc');
  const [page, setPage] = useState(1);
  const anchorUnit = getItemMetadata(config.anchor_currency_id).shortName;

  useEffect(() => {
    if (!catMenuOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (catMenuRef.current && !catMenuRef.current.contains(e.target as Node)) {
        setCatMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [catMenuOpen]);

  // Reset to page 1 whenever filters or sort order change
  useEffect(() => {
    setPage(1);
  }, [search, modeFilter, kindFilter, liveOnly, hideRisky, selectedCategories, sortKey, sortDir]);

  const toggleCategoryFilter = (cat: ItemCategory) => {
    setSelectedCategories((prev) => {
      const next = new Set(prev);
      if (next.has(cat)) next.delete(cat);
      else next.add(cat);
      return next;
    });
  };

  const allCategoriesSelected = selectedCategories.size === ALL_ITEM_CATEGORIES.length;

  const claimMap = useMemo(() => {
    const m = new Map<string, FlipClaim>();
    for (const c of claims) {
      if (c.expires_at > nowSec) m.set(c.opportunity_id, c);
    }
    return m;
  }, [claims, nowSec]);

  const handleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortDir((d) => (d === 'desc' ? 'asc' : 'desc'));
    } else {
      setSortKey(key);
      setSortDir('desc');
    }
  };

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return opportunities
      .filter((opp) => {
        if (modeFilter !== 'ALL' && opp.pricing_mode !== modeFilter) return false;
        if (kindFilter !== 'ALL' && opp.kind !== kindFilter) return false;
        if (liveOnly && !opp.has_live_override) return false;
        if (hideRisky && (opp.has_crashing_leg || opp.has_drying_volume)) return false;
        if (!allCategoriesSelected) {
          if (selectedCategories.size === 0) return false;
          if (!opp.categories.every((c) => selectedCategories.has(c))) return false;
        }
        if (q) {
          const hay = `${opp.path_names.join(' ')} ${opp.legs
            .map((l) => `${l.have_name} ${l.want_name}`)
            .join(' ')}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => {
        const va = (a[sortKey] ?? -Infinity) as number;
        const vb = (b[sortKey] ?? -Infinity) as number;
        return sortDir === 'desc' ? vb - va : va - vb;
      });
  }, [
    opportunities,
    search,
    modeFilter,
    kindFilter,
    liveOnly,
    hideRisky,
    selectedCategories,
    allCategoriesSelected,
    sortKey,
    sortDir,
  ]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const startIdx = (safePage - 1) * PAGE_SIZE;
  const pageItems = filtered.slice(startIdx, startIdx + PAGE_SIZE);

  // Build compact page number list (e.g. [1, 2, 3, '...', 15])
  const pageNumbers = useMemo(() => {
    if (totalPages <= 7) {
      return Array.from({ length: totalPages }, (_, i) => i + 1);
    }
    const items: Array<number | 'ellipsis'> = [1];
    if (safePage > 3) items.push('ellipsis');
    const start = Math.max(2, safePage - 1);
    const end = Math.min(totalPages - 1, safePage + 1);
    for (let p = start; p <= end; p++) items.push(p);
    if (safePage < totalPages - 2) items.push('ellipsis');
    items.push(totalPages);
    return items;
  }, [totalPages, safePage]);

  return (
    <div className="space-y-2.5">
      {/* Filter Bar */}
      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-zinc-800 bg-zinc-900 p-2.5">
        <div className="relative min-w-[200px] flex-1">
          <Search className="pointer-events-none absolute top-2 left-2.5 h-3.5 w-3.5 text-zinc-500" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter currency, omen, essence, gem..."
            className="w-full rounded border border-zinc-800 bg-zinc-950 py-1 pr-2.5 pl-8 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-amber-500 focus:outline-none"
          />
        </div>

        {/* Pricing Mode */}
        <div className="inline-flex rounded border border-zinc-800 bg-zinc-950 p-0.5 text-xs">
          {(['ALL', 'VWAP', 'LIMIT'] as const).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => setModeFilter(m)}
              className={`rounded px-2 py-0.5 font-medium ${
                modeFilter === m
                  ? 'bg-zinc-800 text-amber-300'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              {m === 'ALL' ? 'All Modes' : m}
            </button>
          ))}
        </div>

        {/* Opportunity Kind */}
        <div className="inline-flex rounded border border-zinc-800 bg-zinc-950 p-0.5 text-xs">
          {(
            [
              ['ALL', 'All Types'],
              ['CYCLE', 'Cycles'],
              ['SPREAD', 'Spreads'],
              ['CROSS_BASE', 'Cross-Base'],
            ] as const
          ).map(([k, lbl]) => (
            <button
              key={k}
              type="button"
              onClick={() => setKindFilter(k)}
              className={`rounded px-2 py-0.5 font-medium ${
                kindFilter === k
                  ? 'bg-zinc-800 text-sky-300'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              {lbl}
            </button>
          ))}
        </div>

        {/* Multi-Select Categories Dropdown */}
        <div className="relative" ref={catMenuRef}>
          <button
            type="button"
            onClick={() => setCatMenuOpen((v) => !v)}
            className={`inline-flex items-center gap-1.5 rounded border px-2.5 py-1 text-xs font-medium ${
              allCategoriesSelected
                ? 'border-zinc-800 bg-zinc-950 text-zinc-200 hover:border-zinc-700'
                : 'border-amber-500/60 bg-amber-500/10 text-amber-300'
            }`}
          >
            <Filter className="h-3.5 w-3.5" />
            {allCategoriesSelected
              ? 'All Categories'
              : `Categories (${selectedCategories.size}/${ALL_ITEM_CATEGORIES.length})`}
            <ChevronDown className="h-3.5 w-3.5 opacity-70" />
          </button>

          {catMenuOpen && (
            <div className="absolute right-0 z-40 mt-1 w-68 rounded-lg border border-zinc-700 bg-zinc-950 p-2.5 shadow-xl sm:left-0 sm:right-auto">
              <div className="mb-2 flex items-center justify-between border-b border-zinc-800 pb-1.5 text-[11px]">
                <span className="font-semibold text-zinc-200">Categories</span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setSelectedCategories(new Set(ALL_ITEM_CATEGORIES))}
                    className="text-sky-400 hover:underline"
                  >
                    All
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedCategories(new Set(['CoreCurrency']))}
                    className="text-amber-400 hover:underline"
                  >
                    Core Only
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedCategories(new Set())}
                    className="text-zinc-400 hover:text-zinc-200 hover:underline"
                  >
                    None
                  </button>
                </div>
              </div>
              <div className="max-h-68 space-y-0.5 overflow-y-auto pr-1">
                {ALL_ITEM_CATEGORIES.map((cat) => {
                  const checked = selectedCategories.has(cat);
                  return (
                    <label
                      key={cat}
                      className={`flex cursor-pointer items-center gap-2 rounded px-2 py-1 text-xs ${
                        checked ? 'text-zinc-100 hover:bg-zinc-900' : 'text-zinc-500 hover:bg-zinc-900'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleCategoryFilter(cat)}
                        className="accent-amber-500"
                      />
                      <span>{ITEM_CATEGORY_LABELS[cat]}</span>
                    </label>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Toggles */}
        <button
          type="button"
          onClick={() => setLiveOnly((v) => !v)}
          className={`inline-flex items-center gap-1.5 rounded border px-2.5 py-1 text-xs font-medium ${
            liveOnly
              ? 'border-emerald-500/60 bg-emerald-500/15 text-emerald-300'
              : 'border-zinc-800 bg-zinc-950 text-zinc-400 hover:text-zinc-200'
          }`}
        >
          <Radio className="h-3.5 w-3.5" />
          Live-Verified Only
        </button>

        <button
          type="button"
          onClick={() => setHideRisky((v) => !v)}
          className={`inline-flex items-center gap-1.5 rounded border px-2.5 py-1 text-xs font-medium ${
            hideRisky
              ? 'border-rose-500/60 bg-rose-500/15 text-rose-300'
              : 'border-zinc-800 bg-zinc-950 text-zinc-400 hover:text-zinc-200'
          }`}
        >
          <TrendingDown className="h-3.5 w-3.5" />
          Hide Risky
        </button>
      </div>

      {/* Table */}
      <div className="overflow-x-auto rounded-lg border border-zinc-800 bg-zinc-900">
        <table className="w-full min-w-[960px] border-collapse text-left">
          <thead className="border-b border-zinc-800 bg-zinc-950">
            <tr>
              <th className="px-3 py-2 text-[11px] font-semibold tracking-wider text-zinc-400 uppercase">
                Route &amp; Freshness
              </th>
              <th className="px-3 py-2 text-[11px] font-semibold tracking-wider text-zinc-400 uppercase">
                Mode &amp; Signals
              </th>
              <th className="px-3 py-2 text-center text-[11px] font-semibold tracking-wider text-zinc-400 uppercase">
                24h
              </th>
              <SortHeader label="Stability" k="persistence_hits" sortKey={sortKey} onSort={handleSort} />
              <SortHeader label="Trade Cap" k="deployable_div" sortKey={sortKey} onSort={handleSort} />
              <SortHeader label="Est. Profit" k="est_net_profit_div" sortKey={sortKey} onSort={handleSort} />
              <SortHeader label="ROI %" k="roi_pct" sortKey={sortKey} onSort={handleSort} />
              <SortHeader label="Per Hop" k="profit_per_hop_pct" sortKey={sortKey} onSort={handleSort} />
              {config.gold_efficiency_enabled && (
                <SortHeader
                  label={`${anchorUnit} / 10k Gold`}
                  k="net_div_per_10k_gold"
                  sortKey={sortKey}
                  onSort={handleSort}
                />
              )}
              <th className="px-3 py-2 text-right text-[11px] font-semibold tracking-wider text-zinc-400 uppercase">
                Claim
              </th>
            </tr>
          </thead>

          <tbody className="divide-y divide-zinc-800/80 text-xs">
            {pageItems.length === 0 ? (
              <tr>
                <td
                  colSpan={config.gold_efficiency_enabled ? 10 : 9}
                  className="px-4 py-10 text-center text-sm text-zinc-500"
                >
                  No opportunities match the active filters.
                </td>
              </tr>
            ) : (
              pageItems.map((opp) => {
                const claim = claimMap.get(opp.id);
                const claimedByMe = claim?.claimed_by === currentUser;
                const isSelected = selectedId === opp.id;
                const primaryLeg = opp.legs[0];
                const worstMomentum = opp.has_crashing_leg
                  ? 'CRASHING'
                  : opp.legs.some((l) => l.trend.momentum === 'DOWN')
                    ? 'DOWN'
                    : opp.legs.some((l) => l.trend.momentum === 'UP')
                      ? 'UP'
                      : 'FLAT';
                const surging = opp.legs.some((l) => l.trend.volume_momentum === 'SURGING');

                return (
                  <tr
                    key={opp.id}
                    onClick={() => onSelect(opp)}
                    className={`cursor-pointer ${
                      isSelected
                        ? 'bg-amber-500/10'
                        : opp.has_live_override
                          ? 'bg-emerald-950/20 hover:bg-emerald-950/35'
                          : 'hover:bg-zinc-800/60'
                    }`}
                  >
                    {/* Route & Freshness */}
                    <td className="px-3 py-2">
                      <div className="flex flex-wrap items-center gap-1.5 font-medium text-zinc-100">
                        {opp.path_names.map((name, idx) => (
                          <span key={`${opp.id}-${idx}`} className="inline-flex items-center gap-1">
                            <CurrencyOrbBadge itemId={opp.path[idx]} />
                            <span
                              className={
                                idx === 0 || idx === opp.path_names.length - 1
                                  ? 'font-semibold text-amber-300'
                                  : 'text-zinc-100'
                              }
                            >
                              {name}
                            </span>
                            {idx < opp.path_names.length - 1 && (
                              <span className="text-zinc-600">→</span>
                            )}
                          </span>
                        ))}
                      </div>

                      <div className="mt-1 flex flex-wrap items-center gap-1">
                        {opp.legs.map((leg, i) => {
                          if (leg.source === 'LIVE' && leg.live_book) {
                            const age = Math.max(0, nowSec - leg.live_book.captured_at);
                            return (
                              <span
                                key={i}
                                className="inline-flex items-center gap-1 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300"
                              >
                                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                                LIVE · {formatAge(age)} · {leg.live_book.submitted_by}
                              </span>
                            );
                          }
                          return (
                            <span
                              key={i}
                              className="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] text-zinc-400"
                            >
                              L{i + 1}: HOURLY
                            </span>
                          );
                        })}
                      </div>
                    </td>

                    {/* Mode / Kind / Risk Flags */}
                    <td className="px-3 py-2">
                      <div className="flex flex-wrap items-center gap-1">
                        <span
                          className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                            opp.pricing_mode === 'VWAP'
                              ? 'bg-sky-500/15 text-sky-300'
                              : 'bg-amber-500/15 text-amber-300'
                          }`}
                        >
                          {opp.pricing_mode}
                        </span>
                        <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] text-zinc-300">
                          {opp.kind === 'CROSS_BASE' ? 'CROSS-BASE' : opp.kind}
                        </span>
                        {opp.has_crashing_leg && (
                          <span className="inline-flex items-center gap-0.5 rounded bg-rose-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-rose-300">
                            <TrendingDown className="h-2.5 w-2.5" /> CRASHING
                          </span>
                        )}
                        {opp.has_spike_risk && (
                          <span className="inline-flex items-center gap-0.5 rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300">
                            <AlertTriangle className="h-2.5 w-2.5" /> SPIKE
                          </span>
                        )}
                        {opp.has_drying_volume && (
                          <span className="rounded bg-orange-500/15 px-1.5 py-0.5 text-[10px] text-orange-300">
                            DRYING
                          </span>
                        )}
                        {surging && (
                          <span className="inline-flex items-center gap-0.5 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] text-emerald-300">
                            <Flame className="h-2.5 w-2.5" /> SURGING
                          </span>
                        )}
                        {opp.has_wall_warning && (
                          <span className="inline-flex items-center gap-0.5 rounded bg-yellow-500/20 px-1.5 py-0.5 text-[10px] text-yellow-300">
                            <ShieldAlert className="h-2.5 w-2.5" /> WALL
                          </span>
                        )}
                      </div>
                    </td>

                    {/* 24h Sparkline */}
                    <td className="px-3 py-2 text-center">
                      <Sparkline
                        values={primaryLeg?.trend.sparkline_24h ?? []}
                        momentum={worstMomentum}
                      />
                    </td>

                    {/* Stability */}
                    <td className="px-3 py-2 text-right font-mono">
                      <span
                        className={
                          opp.persistence_window > 0 &&
                          opp.persistence_hits / opp.persistence_window >= 0.65
                            ? 'text-emerald-300'
                            : opp.persistence_hits <= 1
                              ? 'text-amber-400'
                              : 'text-zinc-300'
                        }
                      >
                        {opp.persistence_hits}/{opp.persistence_window}h
                      </span>
                    </td>

                    {/* Trade Cap */}
                    <td className="px-3 py-2 text-right font-mono text-zinc-200">
                      {formatInt(opp.deployable_div)}{' '}
                      <span className="text-[10px] text-zinc-500">
                        {opp.anchor_short_name || anchorUnit}
                      </span>
                    </td>

                    {/* Net Profit */}
                    <td className="px-3 py-2 text-right font-mono font-semibold text-amber-300">
                      +{formatInt(opp.est_net_profit_div)}{' '}
                      <span className="text-[10px] font-normal text-amber-400/70">
                        {opp.anchor_short_name || anchorUnit}
                      </span>
                    </td>

                    {/* ROI % */}
                    <td className="px-3 py-2 text-right font-mono font-semibold text-emerald-400">
                      {formatPct(opp.roi_pct, true)}
                    </td>

                    {/* Per Hop */}
                    <td className="px-3 py-2 text-right font-mono text-zinc-300">
                      {formatPct(opp.profit_per_hop_pct, true)}
                    </td>

                    {/* Gold Efficiency */}
                    {config.gold_efficiency_enabled && (
                      <td className="px-3 py-2 text-right font-mono text-yellow-300">
                        {opp.net_div_per_10k_gold != null ? formatDiv(opp.net_div_per_10k_gold) : '—'}
                      </td>
                    )}

                    {/* Claim */}
                    <td className="px-3 py-2 text-right" onClick={(e) => e.stopPropagation()}>
                      {claim ? (
                        <button
                          type="button"
                          onClick={() => onToggleClaim(opp.id)}
                          className={`inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium ${
                            claimedByMe
                              ? 'bg-amber-500/20 text-amber-200 ring-1 ring-amber-500/50'
                              : 'bg-zinc-800 text-zinc-200 ring-1 ring-zinc-700'
                          }`}
                        >
                          <Lock className="h-3 w-3" />
                          {claim.claimed_by} · {formatCountdown(claim.expires_at - nowSec)}
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => onToggleClaim(opp.id)}
                          className="inline-flex items-center gap-1 rounded border border-zinc-700 bg-zinc-950 px-2 py-1 text-[11px] text-zinc-300 hover:border-amber-500/60 hover:text-amber-300"
                        >
                          <Unlock className="h-3 w-3" />
                          Claim
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* Pagination Footer (10 per page) */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-400">
        <div>
          {filtered.length === 0 ? (
            <span>0 routes</span>
          ) : (
            <span>
              Showing <strong className="font-mono text-zinc-200">{startIdx + 1}–{startIdx + pageItems.length}</strong> of{' '}
              <strong className="font-mono text-zinc-200">{filtered.length}</strong> routes
              {filtered.length !== opportunities.length && (
                <span className="text-zinc-500"> (filtered from {opportunities.length})</span>
              )}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            disabled={safePage <= 1}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            className="inline-flex items-center gap-1 rounded border border-zinc-800 bg-zinc-900 px-2.5 py-1 text-xs font-medium text-zinc-300 hover:border-zinc-700 hover:text-zinc-100 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <ChevronLeft className="h-3.5 w-3.5" />
            Prev
          </button>

          {pageNumbers.map((item, idx) =>
            item === 'ellipsis' ? (
              <span key={`el-${idx}`} className="px-1.5 text-zinc-500">
                …
              </span>
            ) : (
              <button
                key={item}
                type="button"
                onClick={() => setPage(item)}
                className={`min-w-[28px] rounded border px-2 py-1 font-mono text-xs ${
                  safePage === item
                    ? 'border-amber-500/60 bg-amber-500/15 font-semibold text-amber-300'
                    : 'border-zinc-800 bg-zinc-900 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200'
                }`}
              >
                {item}
              </button>
            ),
          )}

          <button
            type="button"
            disabled={safePage >= totalPages}
            onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
            className="inline-flex items-center gap-1 rounded border border-zinc-800 bg-zinc-900 px-2.5 py-1 text-xs font-medium text-zinc-300 hover:border-zinc-700 hover:text-zinc-100 disabled:cursor-not-allowed disabled:opacity-40"
          >
            Next
            <ChevronRight className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
}
