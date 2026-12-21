import {
  ITEM_IDS,
  computeDivPer10kGold,
  findOptimalIntegerStart,
  getItemMetadata,
  isCurrencyExchangeEligible,
  walkOrderBook,
  type HourlySnapshotRow,
  type IntegerLegSpec,
  type ItemCategory,
  type LiveOrderBook,
  type Opportunity,
  type OpportunityKind,
  type OpportunityLeg,
  type PricingMode,
  type ScannerConfig,
  type SolverResult,
  type StaleWantedLeg,
  type WalkTheBookResult,
} from '@poe2-scanner/shared';
import type { ScannerDb } from '../db/database.js';
import { buildDirectedEdgeMetrics } from '../poller/parser.js';
import { computeDivPricesForHour, TrendIndex } from './trends.js';

interface GraphEdge {
  from: string;
  to: string;
  vwap_ratio: number;
  limit_ratio: number;
  min_ratio: number;
  max_ratio: number;
  /** Hourly volume of this pair in active anchor currency units */
  hourly_volume_div: number;
  /** Hourly volume of this pair in true Divine Orb equivalents */
  hourly_volume_true_div: number;
  /** Whether this hourly edge had continuous resting stock on the receive (`to`) side */
  two_sided_hourly: boolean;
  /** Active fresh live order book for this directed edge, if any */
  live_book: LiveOrderBook | null;
  live_ttl_seconds: number;
  live_age_seconds: number;
  live_walk: WalkTheBookResult | null;
}

export interface SolveOptions {
  nowSec?: number;
  leagueOverride?: string;
}

/**
 * Determine freshness TTL (in seconds) for a live order book based on whether it is
 * a fast-moving Bridge-to-Bridge pair or a Target Category pair.
 */
export function getFreshnessTtlSeconds(
  haveId: string,
  wantId: string,
  config: ScannerConfig,
): number {
  const bridgeSet = new Set(config.bridge_currencies);
  if (bridgeSet.has(haveId) && bridgeSet.has(wantId)) {
    const mins = config.bridge_freshness_ttl_minutes || config.freshness_ttl_minutes;
    return Math.max(1, mins) * 60;
  }
  const mins = config.target_freshness_ttl_minutes || config.freshness_ttl_minutes;
  return Math.max(1, mins) * 60;
}

/**
 * Core market arbitrage, spread, and cross-base solver.
 * Runs a hop-bounded simple-cycle DFS rooted at `config.anchor_currency_id` with exact
 * reverse-DP log-weight pruning so solves complete in <250ms on desktop CPUs.
 */
export function solveMarket(db: ScannerDb, config: ScannerConfig, opts: SolveOptions = {}): SolverResult {
  const startMs = performance.now();
  const nowSec = opts.nowSec ?? Math.floor(Date.now() / 1000);
  const league = opts.leagueOverride ?? db.resolveLeague(config.league);
  const latestHourTs = db.getLatestHourTs(league);

  if (latestHourTs === null) {
    return {
      stats: {
        league,
        latest_hour_ts: null,
        node_count: 0,
        edge_count: 0,
        active_live_books: 0,
        cycle_count: 0,
        spread_count: 0,
        cross_base_count: 0,
        solve_ms: Number((performance.now() - startMs).toFixed(2)),
        computed_at: nowSec,
      },
      opportunities: [],
      stale_wanted_legs: [],
    };
  }

  // Load latest snapshot + 7d history for trends & 6h persistence
  const latestRows = db.getSnapshotsForHour(league, latestHourTs);
  const sevenDaysAgo = latestHourTs - 168 * 3600;
  const historyRows = db.getSnapshotsSince(league, sevenDaysAgo);
  const bridgeSet = new Set(config.bridge_currencies);
  bridgeSet.add(config.anchor_currency_id);
  const enabledCategories = new Set<ItemCategory>(config.enabled_categories);

  const divPrices = computeDivPricesForHour(latestRows, config.anchor_currency_id, bridgeSet);
  const trueDivBridgeSet = new Set(bridgeSet);
  trueDivBridgeSet.add(ITEM_IDS.DIVINE);
  const trueDivPrices =
    config.anchor_currency_id === ITEM_IDS.DIVINE
      ? divPrices
      : computeDivPricesForHour(latestRows, ITEM_IDS.DIVINE, trueDivBridgeSet);
  const anchorToTrueDiv =
    config.anchor_currency_id === ITEM_IDS.DIVINE
      ? 1
      : (trueDivPrices.get(config.anchor_currency_id) ?? 0);
  const trendIndex = new TrendIndex(historyRows, config.anchor_currency_id, config.bridge_currencies, latestHourTs);

  // Build persistence lookup: last 6 hours -> map of `${from}|${to}` -> { vwap, limit }
  const recentHours = db.getRecentHours(league, 6);
  const recentHourSet = new Set(recentHours);
  const hourRates = new Map<number, Map<string, { vwap: number; limit: number }>>();
  for (const h of recentHours) hourRates.set(h, new Map());

  for (const r of historyRows) {
    if (!recentHourSet.has(r.hour_ts)) continue;
    if (r.volume_a <= 0 || r.volume_b <= 0) continue;
    const m = hourRates.get(r.hour_ts)!;

    const ab = buildDirectedEdgeMetrics(r, 'A_TO_B');
    if (ab) {
      m.set(`${ab.from}|${ab.to}`, {
        vwap: ab.conservative_vwap_ratio,
        limit: ab.limit_ratio,
      });
    }

    const ba = buildDirectedEdgeMetrics(r, 'B_TO_A');
    if (ba) {
      m.set(`${ba.from}|${ba.to}`, {
        vwap: ba.conservative_vwap_ratio,
        limit: ba.limit_ratio,
      });
    }
  }

  // Filter fresh, non-quarantined live order books
  const allLiveBooks = db.getLiveOrderBooks(league, false);
  const freshLiveMap = new Map<string, { book: LiveOrderBook; ttlSec: number; ageSec: number }>();
  for (const book of allLiveBooks) {
    const ttlSec = getFreshnessTtlSeconds(book.have_id, book.want_id, config);
    const ageSec = Math.max(0, nowSec - book.captured_at);
    if (ageSec <= ttlSec && book.tiers.length > 0 && book.best_ratio > 0) {
      freshLiveMap.set(`${book.have_id}|${book.want_id}`, { book, ttlSec, ageSec });
    }
  }

  const isNodeAllowed = (itemId: string): boolean => {
    if (!isCurrencyExchangeEligible(itemId)) return false;
    if (itemId === config.anchor_currency_id) return true;
    if (bridgeSet.has(itemId)) return true;
    const meta = getItemMetadata(itemId);
    return enabledCategories.has(meta.category);
  };

  // Build directed graph edges
  const adj = new Map<string, GraphEdge[]>();
  const edgeByKey = new Map<string, GraphEdge>();

  const addDirectedEdge = (
    from: string,
    to: string,
    vwap: number,
    limitRatio: number,
    minRatio: number,
    maxRatio: number,
    volAnchor: number,
    volTrueDiv: number,
    lowestStockTo?: number,
    highestStockTo?: number,
    spreadFactor?: number,
  ) => {
    if (!isNodeAllowed(from) || !isNodeAllowed(to)) return;
    const key = `${from}|${to}`;
    const liveEntry = freshLiveMap.get(key);

    // Filter illiquid or one-sided/empty-book hourly legs unless verified by a fresh live OCR book.
    // Always evaluate min_leg_volume_div in true Divine equivalents so switching anchor to Exalt/Chaos
    // does not flood the solver with dead markets.
    if (!liveEntry) {
      if (volTrueDiv < config.min_leg_volume_div) return;
      if (highestStockTo !== undefined && highestStockTo <= 0) return;
      const toTrueDivPrice = trueDivPrices.get(to);
      if (
        highestStockTo !== undefined &&
        toTrueDivPrice !== undefined &&
        toTrueDivPrice > 0 &&
        highestStockTo * toTrueDivPrice < Math.max(1, config.min_leg_volume_div * 0.5)
      ) {
        return;
      }
      // Drop broken/ghost-town markets with >4x intra-hour ratio spreads (e.g. 1:19 ask vs 2:1 bid)
      if (spreadFactor !== undefined && spreadFactor > 4) return;
    }

    let liveWalk: WalkTheBookResult | null = null;
    if (liveEntry) {
      const fromAnchorPrice = divPrices.get(from) ?? (from === config.anchor_currency_id ? 1 : 0);
      const targetHaveAmount = fromAnchorPrice > 0 ? config.budget_div / fromAnchorPrice : config.budget_div;
      liveWalk = walkOrderBook(liveEntry.book.tiers, Math.max(1e-6, targetHaveAmount));
    }

    const twoSidedHourly = liveEntry ? true : (lowestStockTo === undefined || lowestStockTo > 0);

    const edge: GraphEdge = {
      from,
      to,
      vwap_ratio: vwap,
      limit_ratio: limitRatio,
      min_ratio: minRatio,
      max_ratio: maxRatio,
      hourly_volume_div: volAnchor,
      hourly_volume_true_div: volTrueDiv,
      two_sided_hourly: twoSidedHourly,
      live_book: liveEntry?.book ?? null,
      live_ttl_seconds: liveEntry?.ttlSec ?? 0,
      live_age_seconds: liveEntry?.ageSec ?? 0,
      live_walk: liveWalk,
    };

    edgeByKey.set(key, edge);
    let list = adj.get(from);
    if (!list) {
      list = [];
      adj.set(from, list);
    }
    list.push(edge);
  };

  for (const r of latestRows) {
    if (r.volume_a <= 0 || r.volume_b <= 0) continue;

    const anchorA = divPrices.get(r.item_a);
    const anchorB = divPrices.get(r.item_b);
    const trueDivA = trueDivPrices.get(r.item_a);
    const trueDivB = trueDivPrices.get(r.item_b);

    // Cross-pair wash-trade / one-sided hourly tape guard:
    // In GGG's hourly API, thin secondary markets (e.g. P.Jewel|Chaos or Simulacrum|Chaos) often
    // record only one side of a wide bid-ask spread (e.g., 10 buyers hitting a 19c ask when the
    // true bid is 4c, or a seller dumping into a 12c lowball bid when the ask is 35c).
    // Without a fresh LIVE OCR order book verifying both sides, skip unverified hourly edges whose
    // implied price disagrees by >2.2x with the items' Divine reference prices, or single-unit flukes
    // (<3 units on sub-100-Div items).
    const refA = trueDivA ?? (anchorA !== undefined && anchorToTrueDiv > 0 ? anchorA * anchorToTrueDiv : undefined);
    const refB = trueDivB ?? (anchorB !== undefined && anchorToTrueDiv > 0 ? anchorB * anchorToTrueDiv : undefined);
    if (refA !== undefined && refB !== undefined && refA > 0 && refB > 0) {
      const pairValueA = r.volume_a * refA;
      const pairValueB = r.volume_b * refB;
      const valueRatio = Math.max(pairValueA / pairValueB, pairValueB / pairValueA);
      const minUnits = Math.min(r.volume_a, r.volume_b);
      const maxUnitPriceTrueDiv = Math.max(refA, refB);
      const isLiveVerified =
        freshLiveMap.has(`${r.item_a}|${r.item_b}`) || freshLiveMap.has(`${r.item_b}|${r.item_a}`);

      if (!isLiveVerified) {
        if (valueRatio > 2.2) continue;
        if (minUnits < 3 && maxUnitPriceTrueDiv < 100) continue;
      }
    }

    let volAnchor = 0;
    if (anchorA !== undefined && anchorB !== undefined) {
      volAnchor = Math.min(r.volume_a * anchorA, r.volume_b * anchorB);
    } else if (anchorA !== undefined) {
      volAnchor = r.volume_a * anchorA;
    } else if (anchorB !== undefined) {
      volAnchor = r.volume_b * anchorB;
    }

    let volTrueDiv = 0;
    if (trueDivA !== undefined && trueDivB !== undefined) {
      volTrueDiv = Math.min(r.volume_a * trueDivA, r.volume_b * trueDivB);
    } else if (trueDivA !== undefined) {
      volTrueDiv = r.volume_a * trueDivA;
    } else if (trueDivB !== undefined) {
      volTrueDiv = r.volume_b * trueDivB;
    } else if (anchorToTrueDiv > 0) {
      volTrueDiv = volAnchor * anchorToTrueDiv;
    } else {
      volTrueDiv = volAnchor;
    }

    const ab = buildDirectedEdgeMetrics(r, 'A_TO_B');
    if (ab) {
      addDirectedEdge(
        ab.from,
        ab.to,
        ab.conservative_vwap_ratio,
        ab.limit_ratio,
        ab.min_ratio,
        ab.max_ratio,
        volAnchor,
        volTrueDiv,
        ab.lowest_stock_to,
        ab.highest_stock_to,
        ab.spread_factor,
      );
    }

    const ba = buildDirectedEdgeMetrics(r, 'B_TO_A');
    if (ba) {
      addDirectedEdge(
        ba.from,
        ba.to,
        ba.conservative_vwap_ratio,
        ba.limit_ratio,
        ba.min_ratio,
        ba.max_ratio,
        volAnchor,
        volTrueDiv,
        ba.lowest_stock_to,
        ba.highest_stock_to,
        ba.spread_factor,
      );
    }
  }

  // Also inject any fresh live books whose pair had 0 hourly volume in the latest hour
  for (const [key, liveEntry] of freshLiveMap) {
    if (edgeByKey.has(key)) continue;
    const { book } = liveEntry;
    const wantAnchorPrice = divPrices.get(book.want_id) ?? 0;
    const impliedVolAnchor = Math.max(
      1,
      wantAnchorPrice > 0 ? book.total_visible_stock * wantAnchorPrice : config.budget_div,
    );
    const wantTrueDivPrice = trueDivPrices.get(book.want_id) ?? 0;
    const impliedVolTrueDiv = Math.max(
      config.min_leg_volume_div,
      wantTrueDivPrice > 0
        ? book.total_visible_stock * wantTrueDivPrice
        : anchorToTrueDiv > 0
          ? impliedVolAnchor * anchorToTrueDiv
          : impliedVolAnchor,
    );
    addDirectedEdge(
      book.have_id,
      book.want_id,
      book.best_ratio,
      book.best_ratio,
      book.best_ratio,
      book.best_ratio,
      impliedVolAnchor,
      impliedVolTrueDiv,
    );
  }

  const effectiveRate = (edge: GraphEdge, mode: PricingMode): number => {
    if (edge.live_book && edge.live_walk) {
      if (mode === 'VWAP') {
        return edge.live_walk.instant_sweep_ratio > 0
          ? edge.live_walk.instant_sweep_ratio
          : edge.live_book.best_ratio;
      }
      return edge.live_walk.recommended_undercut_ratio > 0
        ? edge.live_walk.recommended_undercut_ratio
        : edge.live_book.best_ratio;
    }
    // In conservative VWAP mode, disallow one-sided hourly edges whose receive book went empty (lowest_stock == 0)
    if (mode === 'VWAP' && !edge.two_sided_hourly) return 0;
    return mode === 'VWAP' ? edge.vwap_ratio : edge.limit_ratio;
  };

  const maxSteps = Math.max(2, Math.min(6, Math.floor(config.max_steps)));
  const anchor = config.anchor_currency_id;
  const anchorMeta = getItemMetadata(anchor);
  const allOpportunities: Opportunity[] = [];
  const seenOppKeys = new Set<string>();

  // Upper-bound rate for DFS pruning: for live VWAP books, best_ratio is >= sweep ratio at any smaller size.
  const upperBoundRate = (edge: GraphEdge, mode: PricingMode): number => {
    const r = effectiveRate(edge, mode);
    if (mode === 'VWAP' && edge.live_book && edge.live_book.best_ratio > r) {
      return edge.live_book.best_ratio;
    }
    return r;
  };

  const buildOpportunity = (
    pathEdges: GraphEdge[],
    mode: PricingMode,
    forcedKind?: OpportunityKind,
  ): Opportunity | null => {
    const steps = pathEdges.length;
    let rawGrossMult = 1;
    let bottleneckVolDiv = Infinity;

    for (const e of pathEdges) {
      const rate = upperBoundRate(e, mode);
      if (!Number.isFinite(rate) || rate <= 0) return null;
      rawGrossMult *= rate;
      // For live books in instant VWAP mode, also bound by visible book depth in anchor units if smaller
      let legCapVol = e.hourly_volume_div;
      if (e.live_book && e.live_walk && mode === 'VWAP') {
        const fromAnchor = divPrices.get(e.from) ?? (e.from === anchor ? 1 : 0);
        if (fromAnchor > 0 && e.live_walk.have_spent > 0) {
          const visibleAnchorDepth = e.live_walk.have_spent * fromAnchor;
          // Allow deployable cap to reflect visible live depth (divided by alpha so clamp yields visibleAnchorDepth)
          legCapVol = Math.max(legCapVol, visibleAnchorDepth / Math.max(0.01, config.volume_alpha));
        }
      }
      if (legCapVol < bottleneckVolDiv) bottleneckVolDiv = legCapVol;
    }

    const rawRoiPct = (rawGrossMult - 1) * 100;
    const hurdlePct = Math.max(0, (steps - 2) * config.per_hop_hurdle_pct);
    if (rawRoiPct < config.min_roi_pct || rawRoiPct - hurdlePct <= 0) return null;

    if (!Number.isFinite(bottleneckVolDiv)) bottleneckVolDiv = 0;
    let maxDeployableCap = Math.min(config.budget_div, config.volume_alpha * bottleneckVolDiv);

    // If any leg is LIVE in instant VWAP mode and book is thinner than maxDeployableCap, cap realistically
    if (mode === 'VWAP') {
      for (const e of pathEdges) {
        if (e.live_book && e.live_walk && e.live_walk.sweep_fillable_pct < 100) {
          const fromAnchor = divPrices.get(e.from) ?? (e.from === anchor ? 1 : 0);
          if (fromAnchor > 0) {
            maxDeployableCap = Math.min(maxDeployableCap, e.live_walk.have_spent * fromAnchor);
          }
        }
      }
    }

    const maxCapInt = Math.floor(maxDeployableCap + 1e-9);
    if (maxCapInt < 1) return null;

    // Enforce strict PoE 2 Currency Exchange integer-only "I Have" and "I Want" execution:
    // Find the optimal whole-integer starting amount S <= maxCapInt that yields >= +1 whole unit
    // of starting currency profit (endInt - actualStartInt >= 1) and passes ROI/hurdle AFTER
    // integer rounding on every single leg.
    const legSpecs: IntegerLegSpec[] = pathEdges.map((e) => ({
      haveId: e.from,
      wantId: e.to,
      rate: effectiveRate(e, mode),
      liveTiers: e.live_book?.tiers,
    }));

    const opt = findOptimalIntegerStart(
      legSpecs,
      maxCapInt,
      mode,
      config.min_roi_pct,
      hurdlePct,
    );
    if (!opt) return null;

    const deployableDiv = opt.actualStartInt;
    const endAnchorInt = opt.endInt;
    const estNetProfitDiv = opt.profitInt;
    const estNetProfitTrueDiv =
      anchorToTrueDiv > 0 ? estNetProfitDiv * anchorToTrueDiv : estNetProfitDiv;
    const grossMult = opt.grossMultiplier;
    const roiPct = opt.roiPct;
    const netEdgePct = roiPct - hurdlePct;
    const profitPerHopPct = roiPct / steps;

    // Multi-hour persistence across last N hours (up to 6)
    let persistenceHits = 0;
    const persistenceWindow = recentHours.length;
    const minMultForPersistence = 1 + hurdlePct / 100;

    for (const h of recentHours) {
      const hm = hourRates.get(h);
      if (!hm) continue;
      let hMult = 1;
      let validHour = true;
      for (const e of pathEdges) {
        const hr = hm.get(`${e.from}|${e.to}`);
        if (!hr) {
          validHour = false;
          break;
        }
        hMult *= mode === 'VWAP' ? hr.vwap : hr.limit;
      }
      if (validHour && hMult > minMultForPersistence) {
        persistenceHits++;
      }
    }

    // Build detailed leg breakdown using exact simulated integer steps
    const totalGoldCost = opt.totalGoldCost;
    let liveLegCount = 0;
    let hasCrashing = false;
    let hasSpikeRisk = false;
    let hasDrying = false;
    let hasWall = false;
    const catSet = new Set<ItemCategory>();

    const legs: OpportunityLeg[] = pathEdges.map((e, idx) => {
      const step = opt.steps[idx];
      const rate = step.marketRate;

      const haveMeta = getItemMetadata(e.from);
      const wantMeta = getItemMetadata(e.to);
      if (e.from !== anchor) catSet.add(haveMeta.category);
      if (e.to !== anchor) catSet.add(wantMeta.category);

      const trend = trendIndex.computeLegTrend(e.from, e.to, rate, config);
      if (trend.falling_knife || trend.momentum === 'CRASHING') hasCrashing = true;
      if (trend.spike_risk) hasSpikeRisk = true;
      if (trend.volume_momentum === 'DRYING_UP') hasDrying = true;

      let liveInfo: OpportunityLeg['live_book'] = undefined;
      if (e.live_book && (step.walk || e.live_walk)) {
        const walkUsed = step.walk ?? e.live_walk!;
        liveLegCount++;
        if (walkUsed.wall_warning) hasWall = true;
        liveInfo = {
          submitted_by: e.live_book.submitted_by,
          captured_at: e.live_book.captured_at,
          age_seconds: e.live_age_seconds,
          ttl_seconds: e.live_ttl_seconds,
          remaining_seconds: Math.max(0, e.live_ttl_seconds - e.live_age_seconds),
          tiers: e.live_book.tiers,
          total_visible_stock: e.live_book.total_visible_stock,
          walk: walkUsed,
        };
      }

      return {
        have_id: e.from,
        want_id: e.to,
        have_name: haveMeta.name,
        want_name: wantMeta.name,
        have_category: haveMeta.category,
        want_category: wantMeta.category,
        effective_ratio: rate,
        have_qty_int: step.haveQtyInt,
        want_qty_int: step.wantQtyInt,
        leftover_have_int: step.leftoverHaveInt,
        hourly_vwap_ratio: e.vwap_ratio,
        hourly_min_ratio: e.min_ratio,
        hourly_max_ratio: e.max_ratio,
        hourly_volume_div: e.hourly_volume_div,
        source: liveInfo ? 'LIVE' : 'HOURLY',
        pricing_mode: mode,
        live_book: liveInfo,
        trend,
        estimated_gold: step.goldCost,
      };
    });

    const path = [pathEdges[0].from, ...pathEdges.map((e) => e.to)];
    const pathNames = path.map((id) => getItemMetadata(id).shortName);

    // Determine opportunity kind
    let kind: OpportunityKind = forcedKind ?? 'CYCLE';
    if (!forcedKind) {
      if (steps === 2) {
        kind = 'SPREAD';
      } else if (steps === 3) {
        const mid1 = path[1];
        const mid2 = path[2];
        const mid1Bridge = bridgeSet.has(mid1);
        const mid2Bridge = bridgeSet.has(mid2);
        if (mid1Bridge !== mid2Bridge) {
          kind = 'CROSS_BASE';
        }
      }
    }

    const id = `${mode}:${path.join('>')}`;
    if (seenOppKeys.has(id)) return null;
    seenOppKeys.add(id);

    const netDivPer10kGold = computeDivPer10kGold(estNetProfitDiv, totalGoldCost);

    // Composite ranking score:
    // Primarily Estimated Net Profit (anchor units) * persistence multiplier * live boost,
    // penalized for falling-knife or spike risk so traps sink below solid flips.
    const persistenceFactor =
      persistenceWindow > 0 ? 0.65 + 0.35 * (persistenceHits / persistenceWindow) : 1.0;
    const liveBoost = liveLegCount > 0 ? 1 + 0.15 * liveLegCount : 1.0;
    const riskPenalty = (hasCrashing ? 0.5 : 1.0) * (hasSpikeRisk ? 0.75 : 1.0) * (hasDrying ? 0.85 : 1.0);
    const score = estNetProfitDiv * persistenceFactor * liveBoost * riskPenalty;

    return {
      id,
      kind,
      league,
      pricing_mode: mode,
      anchor_currency_id: anchor,
      anchor_short_name: anchorMeta.shortName,
      path,
      path_names: pathNames,
      steps,
      legs,
      gross_multiplier: grossMult,
      roi_pct: roiPct,
      hurdle_pct: hurdlePct,
      net_edge_pct: netEdgePct,
      profit_per_hop_pct: profitPerHopPct,
      deployable_div: deployableDiv,
      end_anchor_int: endAnchorInt,
      bottleneck_volume_div: bottleneckVolDiv,
      est_net_profit_div: estNetProfitDiv,
      est_net_profit_true_div: estNetProfitTrueDiv,
      leftover_items: opt.leftoverItems,
      persistence_hits: persistenceHits,
      persistence_window: persistenceWindow,
      live_leg_count: liveLegCount,
      has_live_override: liveLegCount > 0,
      all_legs_live: liveLegCount === steps,
      has_crashing_leg: hasCrashing,
      has_spike_risk: hasSpikeRisk,
      has_drying_volume: hasDrying,
      has_wall_warning: hasWall,
      categories: Array.from(catSet),
      total_gold_cost: totalGoldCost,
      net_div_per_10k_gold: netDivPer10kGold,
      score,
      computed_at: nowSec,
    };
  };

  // Run hop-bounded simple-cycle DFS for both pricing modes: VWAP (conservative) and LIMIT (passive)
  const runDfsForMode = (mode: PricingMode, maxResultsPerMode = 150) => {
    if (!adj.has(anchor)) return;

    // 1. Precompute reverse DP upper bound: maxLogToAnchor[node][k] = max sum of ln(rate) to reach anchor in <= k steps
    const nodes = Array.from(adj.keys());
    const maxLogToAnchor = new Map<string, number[]>();
    for (const n of nodes) {
      maxLogToAnchor.set(n, new Array<number>(maxSteps + 1).fill(-Infinity));
    }
    const anchorArr = maxLogToAnchor.get(anchor)!;
    anchorArr[0] = 0;

    for (let k = 1; k <= maxSteps; k++) {
      for (const u of nodes) {
        const arrU = maxLogToAnchor.get(u)!;
        let best = arrU[k - 1];
        const edges = adj.get(u)!;
        for (const e of edges) {
          const r = upperBoundRate(e, mode);
          if (r <= 0) continue;
          const prev = maxLogToAnchor.get(e.to)?.[k - 1];
          if (prev !== undefined && prev > -Infinity) {
            const cand = Math.log(r) + prev;
            if (cand > best) best = cand;
          }
        }
        arrU[k] = best;
      }
    }

    // Minimum log threshold for step count s
    const minLogForSteps = (s: number): number => {
      const hurdle = Math.max(0, (s - 2) * config.per_hop_hurdle_pct);
      const reqPct = Math.max(config.min_roi_pct, hurdle + 0.001);
      return Math.log(1 + reqPct / 100);
    };

    // Sort adjacency lists by best immediate log-gain + volume to visit promising branches first
    const sortedAdj = new Map<string, Array<{ edge: GraphEdge; logRate: number }>>();
    for (const [u, edges] of adj) {
      const mapped = edges
        .map((edge) => {
          const r = upperBoundRate(edge, mode);
          return r > 0 ? { edge, logRate: Math.log(r) } : null;
        })
        .filter((x): x is { edge: GraphEdge; logRate: number } => x !== null && Number.isFinite(x.logRate));
      // Keep all edges for anchor & bridges; for high-degree nodes cap at top 40 by volume to guarantee <250ms
      mapped.sort((a, b) => b.edge.hourly_volume_div - a.edge.hourly_volume_div);
      const cap = u === anchor || bridgeSet.has(u) ? 120 : 35;
      sortedAdj.set(u, mapped.slice(0, cap));
    }

    const visited = new Set<string>([anchor]);
    const pathEdges: GraphEdge[] = [];
    const found: Array<{ edges: GraphEdge[]; logGain: number }> = [];
    const MIN_BASE_LOG = Math.log(1 + Math.max(0.1, config.min_roi_pct) / 100);
    const MAX_DFS_NODES = 120_000;
    let dfsVisits = 0;

    const dfs = (current: string, depth: number, cumLog: number) => {
      if (dfsVisits++ > MAX_DFS_NODES) return;
      const remaining = maxSteps - depth;
      if (remaining <= 0) return;

      const neighbors = sortedAdj.get(current);
      if (!neighbors) return;

      for (const { edge, logRate } of neighbors) {
        const next = edge.to;
        const nextLog = cumLog + logRate;
        const nextDepth = depth + 1;

        if (next === anchor) {
          // Completed cycle back to anchor!
          if (nextDepth >= 2 && nextLog >= minLogForSteps(nextDepth)) {
            found.push({ edges: [...pathEdges, edge], logGain: nextLog });
          }
          continue;
        }

        // Only expand further if we still have steps to return to anchor
        if (nextDepth >= maxSteps) continue;
        // Simple-cycle rule: never repeat intermediate nodes
        if (visited.has(next)) continue;

        // Branch pruning via reverse-DP upper bound (-ln(r) shortest-path bound)
        const maxRest = maxLogToAnchor.get(next)?.[maxSteps - nextDepth] ?? -Infinity;
        if (nextLog + maxRest < MIN_BASE_LOG) continue;

        // For 4+ hop cycles, prefer bridge currencies on intermediate hops after depth 2 so
        // cycles remain realistic to execute in PoE 2's currency exchange
        if (nextDepth >= 2 && maxSteps >= 4 && !bridgeSet.has(current) && !bridgeSet.has(next)) {
          continue;
        }

        visited.add(next);
        pathEdges.push(edge);
        dfs(next, nextDepth, nextLog);
        pathEdges.pop();
        visited.delete(next);
      }
    };

    dfs(anchor, 0, 0);

    // Also explicitly evaluate 2-step market-making SPREAD opportunities (anchor -> X -> anchor)
    // in LIMIT mode so high-volume wide-spread pairs are always surfaced alongside multi-hop cycles.
    if (mode === 'LIMIT') {
      const anchorNeighbors = sortedAdj.get(anchor) ?? [];
      const spreadCandidates: Array<{ edges: GraphEdge[]; logGain: number }> = [];
      for (const { edge: e1, logRate: lr1 } of anchorNeighbors) {
        const backEdge = edgeByKey.get(`${e1.to}|${anchor}`);
        if (!backEdge) continue;
        const lr2 = Math.log(Math.max(1e-12, effectiveRate(backEdge, 'LIMIT')));
        const totalLog = lr1 + lr2;
        if (totalLog >= minLogForSteps(2)) {
          spreadCandidates.push({ edges: [e1, backEdge], logGain: totalLog });
        }
      }
      spreadCandidates.sort((a, b) => b.logGain - a.logGain);
      let spreadAdded = 0;
      for (const sc of spreadCandidates) {
        if (spreadAdded >= 40) break;
        const opp = buildOpportunity(sc.edges, 'LIMIT', 'SPREAD');
        if (opp) {
          allOpportunities.push(opp);
          spreadAdded++;
        }
      }
    }

    // Sort candidate cycles by raw gain & build full Opportunity objects
    found.sort((a, b) => b.logGain - a.logGain);
    let added = 0;
    for (const cand of found) {
      if (added >= maxResultsPerMode) break;
      const opp = buildOpportunity(cand.edges, mode);
      if (opp) {
        allOpportunities.push(opp);
        added++;
      }
    }
  };

  runDfsForMode('VWAP', 120);
  runDfsForMode('LIMIT', 120);

  // Rank opportunities primarily by Estimated Net Profit (Div) / composite score
  allOpportunities.sort((a, b) => b.score - a.score || b.est_net_profit_div - a.est_net_profit_div);
  const topOpportunities = allOpportunities.slice(0, 150);

  // Build "Most-Wanted Stale Legs" for Live Coverage Panel
  const staleMap = new Map<
    string,
    {
      have_id: string;
      want_id: string;
      have_name: string;
      want_name: string;
      count: number;
      topRoi: number;
      volDiv: number;
    }
  >();

  // Lookup last known (even stale) scan per pair for visibility
  const lastScanMap = new Map<string, LiveOrderBook>();
  for (const b of allLiveBooks) {
    lastScanMap.set(`${b.have_id}|${b.want_id}`, b);
  }

  for (const opp of topOpportunities.slice(0, 40)) {
    for (const leg of opp.legs) {
      if (leg.source === 'LIVE') continue;
      const key = `${leg.have_id}|${leg.want_id}`;
      const existing = staleMap.get(key);
      if (existing) {
        existing.count++;
        if (opp.roi_pct > existing.topRoi) existing.topRoi = opp.roi_pct;
      } else {
        staleMap.set(key, {
          have_id: leg.have_id,
          want_id: leg.want_id,
          have_name: leg.have_name,
          want_name: leg.want_name,
          count: 1,
          topRoi: opp.roi_pct,
          volDiv: leg.hourly_volume_div,
        });
      }
    }
  }

  const staleWantedLegs: StaleWantedLeg[] = Array.from(staleMap.values())
    .sort((a, b) => b.count * b.topRoi - a.count * a.topRoi)
    .slice(0, 12)
    .map((s) => {
      const prev = lastScanMap.get(`${s.have_id}|${s.want_id}`);
      return {
        have_id: s.have_id,
        want_id: s.want_id,
        have_name: s.have_name,
        want_name: s.want_name,
        opportunity_count: s.count,
        top_roi_pct: s.topRoi,
        hourly_volume_div: s.volDiv,
        last_scanned_at: prev?.captured_at ?? null,
        last_scanned_by: prev?.submitted_by ?? null,
      };
    });

  let cycleCount = 0;
  let spreadCount = 0;
  let crossBaseCount = 0;
  for (const o of topOpportunities) {
    if (o.kind === 'SPREAD') spreadCount++;
    else if (o.kind === 'CROSS_BASE') crossBaseCount++;
    else cycleCount++;
  }

  const solveMs = Number((performance.now() - startMs).toFixed(2));

  return {
    stats: {
      league,
      latest_hour_ts: latestHourTs,
      node_count: adj.size,
      edge_count: edgeByKey.size,
      active_live_books: freshLiveMap.size,
      cycle_count: cycleCount,
      spread_count: spreadCount,
      cross_base_count: crossBaseCount,
      solve_ms: solveMs,
      computed_at: nowSec,
    },
    opportunities: topOpportunities,
    stale_wanted_legs: staleWantedLegs,
  };
}
