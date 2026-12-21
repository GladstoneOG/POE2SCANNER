import { getGoldFeePerUnit } from './gold.js';
import { getItemMetadata } from './metadata.js';
import { normalizeOrderBookTiers, tierRate, walkOrderBook } from './orderBook.js';
import type {
  LeftoverItem,
  OrderBookTier,
  PricingMode,
  WalkTheBookResult,
} from './types.js';

export interface IntegerLegSpec {
  haveId: string;
  wantId: string;
  /** Market want / have ratio for this leg */
  rate: number;
  /** Optional live order book tiers for dynamic depth walking */
  liveTiers?: OrderBookTier[];
}

export interface IntegerStepSimulation {
  step: number;
  haveId: string;
  wantId: string;
  haveName: string;
  wantName: string;
  /** Integer balance available entering this leg */
  incomingHaveInt: number;
  /** Exact integer "I Have" to enter in PoE 2's Currency Exchange */
  haveQtyInt: number;
  /** Exact integer "I Want" to enter in PoE 2's Currency Exchange */
  wantQtyInt: number;
  /** Exact integer change kept in stash (incomingHaveInt - haveQtyInt) */
  leftoverHaveInt: number;
  /** Underlying market rate (want / have) used on this leg */
  marketRate: number;
  /** Actual integer ratio executed (wantQtyInt / haveQtyInt) */
  realizedRate: number;
  /** Percentage of incomingHaveInt fillable immediately from live book (100 for hourly/limit) */
  fillablePct: number;
  /** Live walk details when liveTiers were provided */
  walk: WalkTheBookResult | null;
  /** Estimated Gold fee for this leg */
  goldCost: number;
  /** True if this leg cannot execute (>= 1 unit on both I Have and I Want) */
  failed: boolean;
  /** Theoretical fractional want quantity before integer flooring (useful for diagnostics) */
  rawWantQty: number;
}

export interface IntegerCycleSimulation {
  /** Requested starting amount (floored to integer) */
  requestedStartInt: number;
  /** Actual integer starting currency deployed into Leg 1 */
  actualStartInt: number;
  /** Unspent starting currency kept in stash from Leg 1 trimming */
  unspentStartInt: number;
  /** Exact integer starting currency returned at the end of the final leg */
  endInt: number;
  /** Strict whole-currency profit (endInt - actualStartInt); 0 if not executable */
  profitInt: number;
  /** Realized integer ROI % = (profitInt / actualStartInt) * 100 */
  roiPct: number;
  /** Realized integer multiplier = endInt / actualStartInt */
  grossMultiplier: number;
  /** True iff every leg executes with >= 1 integer I Have and >= 1 integer I Want */
  executable: boolean;
  /** First failing step index (1-based), or null if executable */
  failedStep: number | null;
  /** Total estimated Gold cost across all legs */
  totalGoldCost: number;
  /** Non-zero leftover intermediate items kept in stash (excluding Leg 1 anchor change) */
  leftoverItems: LeftoverItem[];
  steps: IntegerStepSimulation[];
}

const EPS = 1e-9;

function minHaveForLiveWant(sortedTiers: OrderBookTier[], wantQtyInt: number): number {
  let remainingWant = wantQtyInt;
  let exactHave = 0;
  for (const tier of sortedTiers) {
    if (remainingWant <= EPS) break;
    const r = tierRate(tier);
    if (r <= 0) continue;
    const takeWant = Math.min(remainingWant, tier.stock_available);
    exactHave += takeWant / r;
    remainingWant -= takeWant;
  }
  return exactHave;
}

/**
 * Simulate an entire arbitrage / spread cycle using strictly integer-only
 * "I Have" and "I Want" order amounts matching PoE 2's Currency Exchange rules.
 *
 * On each leg:
 * - `wantQtyInt = floor(incomingHaveInt * rate)` (or floored live book sweep)
 * - `haveQtyInt = ceil(wantQtyInt / rate)` (trimmed so you never overpay for fractional dust)
 * - `leftoverHaveInt = incomingHaveInt - haveQtyInt` stays in your stash as change.
 */
export function simulateIntegerCycle(
  legs: IntegerLegSpec[],
  requestedStart: number,
  pricingMode: PricingMode,
): IntegerCycleSimulation {
  const requestedStartInt = Number.isFinite(requestedStart) ? Math.max(0, Math.floor(requestedStart + EPS)) : 0;
  const steps: IntegerStepSimulation[] = [];

  if (legs.length === 0 || requestedStartInt < 1) {
    return {
      requestedStartInt,
      actualStartInt: 0,
      unspentStartInt: requestedStartInt,
      endInt: 0,
      profitInt: 0,
      roiPct: 0,
      grossMultiplier: 0,
      executable: false,
      failedStep: 1,
      totalGoldCost: 0,
      leftoverItems: [],
      steps,
    };
  }

  let runningHaveInt = requestedStartInt;
  let totalGoldCost = 0;
  let executable = true;
  let failedStep: number | null = null;

  for (let i = 0; i < legs.length; i++) {
    const leg = legs[i];
    const haveMeta = getItemMetadata(leg.haveId);
    const wantMeta = getItemMetadata(leg.wantId);
    const incomingHaveInt = runningHaveInt;

    let marketRate = leg.rate;
    let fillablePct = 100;
    let walk: WalkTheBookResult | null = null;
    let rawWantQty = 0;
    let wantQtyInt = 0;
    let haveQtyInt = 0;
    let leftoverHaveInt = 0;
    let stepFailed = false;

    if (!executable || incomingHaveInt < 1 || !Number.isFinite(leg.rate) || leg.rate <= 0) {
      stepFailed = true;
      executable = false;
      if (failedStep === null) failedStep = i + 1;
    } else if (leg.liveTiers && leg.liveTiers.length > 0) {
      walk = walkOrderBook(leg.liveTiers, incomingHaveInt);
      if (pricingMode === 'VWAP') {
        marketRate = walk.instant_sweep_ratio > 0 ? walk.instant_sweep_ratio : leg.rate;
        fillablePct = walk.sweep_fillable_pct;
        rawWantQty = walk.want_received;
        wantQtyInt = Math.floor(rawWantQty + EPS);
        if (wantQtyInt < 1) {
          stepFailed = true;
          executable = false;
          if (failedStep === null) failedStep = i + 1;
        } else {
          const sortedTiers = normalizeOrderBookTiers(leg.liveTiers);
          const exactHave = minHaveForLiveWant(sortedTiers, wantQtyInt);
          haveQtyInt = Math.min(incomingHaveInt, Math.max(1, Math.ceil(exactHave - EPS)));
          leftoverHaveInt = incomingHaveInt - haveQtyInt;
        }
      } else {
        marketRate = walk.recommended_undercut_ratio > 0 ? walk.recommended_undercut_ratio : leg.rate;
        rawWantQty = incomingHaveInt * marketRate;
        wantQtyInt = Math.floor(rawWantQty + EPS);
        if (wantQtyInt < 1) {
          stepFailed = true;
          executable = false;
          if (failedStep === null) failedStep = i + 1;
        } else {
          haveQtyInt = Math.min(incomingHaveInt, Math.max(1, Math.ceil(wantQtyInt / marketRate - EPS)));
          leftoverHaveInt = incomingHaveInt - haveQtyInt;
        }
      }
    } else {
      rawWantQty = incomingHaveInt * marketRate;
      wantQtyInt = Math.floor(rawWantQty + EPS);
      if (wantQtyInt < 1) {
        stepFailed = true;
        executable = false;
        if (failedStep === null) failedStep = i + 1;
      } else {
        haveQtyInt = Math.min(incomingHaveInt, Math.max(1, Math.ceil(wantQtyInt / marketRate - EPS)));
        leftoverHaveInt = incomingHaveInt - haveQtyInt;
      }
    }

    const goldCost = stepFailed ? 0 : Math.round(wantQtyInt * getGoldFeePerUnit(leg.wantId));
    totalGoldCost += goldCost;

    steps.push({
      step: i + 1,
      haveId: leg.haveId,
      wantId: leg.wantId,
      haveName: haveMeta.name,
      wantName: wantMeta.name,
      incomingHaveInt,
      haveQtyInt,
      wantQtyInt,
      leftoverHaveInt,
      marketRate,
      realizedRate: haveQtyInt > 0 ? wantQtyInt / haveQtyInt : 0,
      fillablePct,
      walk,
      goldCost,
      failed: stepFailed,
      rawWantQty,
    });

    runningHaveInt = stepFailed ? 0 : wantQtyInt;
  }

  const actualStartInt = steps[0]?.haveQtyInt ?? 0;
  const unspentStartInt = Math.max(0, requestedStartInt - actualStartInt);
  const endInt = executable ? (steps[steps.length - 1]?.wantQtyInt ?? 0) : 0;
  const profitInt = executable && actualStartInt > 0 ? endInt - actualStartInt : 0;
  const roiPct = executable && actualStartInt > 0 ? (profitInt / actualStartInt) * 100 : 0;
  const grossMultiplier = executable && actualStartInt > 0 ? endInt / actualStartInt : 0;

  // Collect leftover intermediate items (skip step 0 since unspentStartInt is starting currency)
  const leftoverMap = new Map<string, LeftoverItem>();
  if (executable) {
    for (let i = 1; i < steps.length; i++) {
      const s = steps[i];
      if (s.leftoverHaveInt > 0) {
        const existing = leftoverMap.get(s.haveId);
        if (existing) {
          existing.qty += s.leftoverHaveInt;
        } else {
          const meta = getItemMetadata(s.haveId);
          leftoverMap.set(s.haveId, {
            item_id: s.haveId,
            item_name: meta.name,
            short_name: meta.shortName,
            qty: s.leftoverHaveInt,
          });
        }
      }
    }
  }

  return {
    requestedStartInt,
    actualStartInt,
    unspentStartInt,
    endInt,
    profitInt,
    roiPct,
    grossMultiplier,
    executable,
    failedStep,
    totalGoldCost,
    leftoverItems: Array.from(leftoverMap.values()),
    steps,
  };
}

/**
 * Search for the optimal integer starting size `S` in `[1, maxCapInt]` that maximizes
 * strict whole-currency profit (`endInt - actualStartInt >= 1`) while satisfying
 * `minRoiPct` and `hurdlePct` AFTER integer rounding on every leg.
 *
 * Tie-breaker for equal whole-currency profit: smallest `actualStartInt` (highest real ROI%
 * and lowest capital at risk), then lowest Gold fee.
 */
export function findOptimalIntegerStart(
  legs: IntegerLegSpec[],
  maxCap: number,
  pricingMode: PricingMode,
  minRoiPct: number,
  hurdlePct: number,
): IntegerCycleSimulation | null {
  const maxCapInt = Math.floor(maxCap + EPS);
  if (legs.length === 0 || maxCapInt < 1) return null;

  const candidates = new Set<number>();

  if (maxCapInt <= 600) {
    for (let s = 1; s <= maxCapInt; s++) {
      candidates.add(s);
    }
  } else {
    // 1. Dense search near the cap (where max whole-unit profit almost always lives)
    for (let s = Math.max(1, maxCapInt - 249); s <= maxCapInt; s++) {
      candidates.add(s);
    }
    // 2. Small integer sizes
    for (let s = 1; s <= 60; s++) {
      candidates.add(s);
    }
    // 3. Exact integer multiples of high-value intermediate items & final output
    let cumRate = 1;
    for (let i = 0; i < legs.length; i++) {
      const r = legs[i].rate;
      if (!Number.isFinite(r) || r <= 0) return null;
      cumRate *= r;
      if (i < legs.length - 1 && cumRate < 1) {
        const unitCost = 1 / cumRate;
        const maxK = Math.floor(maxCapInt * cumRate + EPS);
        const startK = Math.max(1, maxK - 60);
        for (let k = startK; k <= maxK; k++) {
          const s1 = Math.ceil(k * unitCost - EPS);
          if (s1 >= 1 && s1 <= maxCapInt) candidates.add(s1);
          if (s1 - 1 >= 1 && s1 - 1 <= maxCapInt) candidates.add(s1 - 1);
          if (s1 + 1 >= 1 && s1 + 1 <= maxCapInt) candidates.add(s1 + 1);
        }
        const lowKMax = Math.min(20, maxK);
        for (let k = 1; k <= lowKMax; k++) {
          const s1 = Math.ceil(k * unitCost - EPS);
          if (s1 >= 1 && s1 <= maxCapInt) candidates.add(s1);
        }
      }
    }

    if (cumRate > 1) {
      const maxEnd = Math.floor(maxCapInt * cumRate + EPS);
      const startEnd = Math.max(2, maxEnd - 80);
      for (let e = startEnd; e <= maxEnd; e++) {
        const s = Math.ceil(e / cumRate - EPS);
        if (s >= 1 && s <= maxCapInt) candidates.add(s);
        if (s + 1 >= 1 && s + 1 <= maxCapInt) candidates.add(s + 1);
      }
    }

    // 4. Evenly spaced checkpoints across [1, maxCapInt] for live-book tier cliffs
    const step = Math.max(1, Math.floor(maxCapInt / 50));
    for (let s = step; s < maxCapInt; s += step) {
      candidates.add(s);
    }
  }

  // Precompute per-leg gold fees and normalized live tiers once outside the candidate loop
  const legCount = legs.length;
  const legGoldFees = legs.map((l) => getGoldFeePerUnit(l.wantId));
  const legSortedTiers = legs.map((l) =>
    l.liveTiers && l.liveTiers.length > 0 ? normalizeOrderBookTiers(l.liveTiers) : null,
  );
  const legEffectiveRates = legs.map((l, idx) => {
    const sorted = legSortedTiers[idx];
    if (sorted && pricingMode === 'LIMIT') {
      const w = walkOrderBook(sorted, maxCapInt);
      return w.recommended_undercut_ratio > 0 ? w.recommended_undercut_ratio : l.rate;
    }
    return l.rate;
  });

  let bestStartInt = -1;
  let bestProfitInt = 0;
  let bestGoldCost = Infinity;
  const seenActualStarts = new Set<number>();

  for (const s of candidates) {
    let runningHave = s;
    let actualStartInt = 0;
    let totalGold = 0;
    let ok = true;

    for (let i = 0; i < legCount; i++) {
      if (runningHave < 1) {
        ok = false;
        break;
      }
      const sorted = legSortedTiers[i];
      let wantInt: number;
      let haveUsed: number;

      if (sorted && pricingMode === 'VWAP') {
        let remHave = runningHave;
        let wantSum = 0;
        for (let t = 0; t < sorted.length; t++) {
          if (remHave <= 1e-12) break;
          const tier = sorted[t];
          const r = tier.ratio_right / tier.ratio_left;
          const maxH = tier.stock_available / r;
          const takeH = remHave < maxH ? remHave : maxH;
          wantSum += takeH * r;
          remHave -= takeH;
        }
        wantInt = Math.floor(wantSum + EPS);
        if (wantInt < 1) {
          ok = false;
          break;
        }
        const exactHave = minHaveForLiveWant(sorted, wantInt);
        haveUsed = Math.min(runningHave, Math.max(1, Math.ceil(exactHave - EPS)));
      } else {
        const rate = legEffectiveRates[i];
        if (!Number.isFinite(rate) || rate <= 0) {
          ok = false;
          break;
        }
        wantInt = Math.floor(runningHave * rate + EPS);
        if (wantInt < 1) {
          ok = false;
          break;
        }
        haveUsed = Math.min(runningHave, Math.max(1, Math.ceil(wantInt / rate - EPS)));
      }

      if (i === 0) actualStartInt = haveUsed;
      totalGold += Math.round(wantInt * legGoldFees[i]);
      runningHave = wantInt;
    }

    if (!ok || actualStartInt < 1 || actualStartInt > maxCapInt) continue;
    if (seenActualStarts.has(actualStartInt)) continue;
    seenActualStarts.add(actualStartInt);

    const profitInt = runningHave - actualStartInt;
    // Strict whole-currency profit requirement: must return at least +1 whole unit
    if (profitInt < 1) continue;
    const roiPct = (profitInt / actualStartInt) * 100;
    if (roiPct < minRoiPct) continue;
    if (roiPct - hurdlePct <= 0) continue;

    if (
      bestStartInt === -1 ||
      profitInt > bestProfitInt ||
      (profitInt === bestProfitInt && actualStartInt < bestStartInt) ||
      (profitInt === bestProfitInt && actualStartInt === bestStartInt && totalGold < bestGoldCost)
    ) {
      bestStartInt = actualStartInt;
      bestProfitInt = profitInt;
      bestGoldCost = totalGold;
    }
  }

  if (bestStartInt === -1) return null;

  const finalSim = simulateIntegerCycle(legs, bestStartInt, pricingMode);
  if (
    !finalSim.executable ||
    finalSim.profitInt < 1 ||
    finalSim.roiPct < minRoiPct ||
    finalSim.roiPct - hurdlePct <= 0
  ) {
    return null;
  }
  return finalSim;
}

/**
 * Find the smallest integer starting size >= 1 that executes cleanly and yields
 * at least +1 whole unit of starting currency profit (for UI playbook guidance).
 */
export function findMinProfitableIntegerStart(
  legs: IntegerLegSpec[],
  maxSearchInt: number,
  pricingMode: PricingMode,
): number | null {
  if (legs.length === 0 || maxSearchInt < 1) return null;

  let cumRate = 1;
  let minItemStart = 1;
  for (let i = 0; i < legs.length; i++) {
    const r = legs[i].rate;
    if (!Number.isFinite(r) || r <= 0) return null;
    cumRate *= r;
    if (cumRate > 0) {
      minItemStart = Math.max(minItemStart, Math.ceil(1 / cumRate - EPS));
    }
  }

  const estMinProfitStart =
    cumRate > 1 + 1e-6 ? Math.max(minItemStart, Math.ceil(1 / (cumRate - 1) - EPS)) : minItemStart;

  const limit = Math.max(1, Math.floor(maxSearchInt));
  const scanStart = Math.max(1, Math.min(limit, minItemStart));
  const denseEnd = Math.min(limit, Math.max(scanStart + 400, estMinProfitStart + 200));

  for (let s = scanStart; s <= denseEnd; s++) {
    const sim = simulateIntegerCycle(legs, s, pricingMode);
    if (sim.executable && sim.profitInt >= 1) {
      return sim.actualStartInt;
    }
  }

  // Coarse geometric scan if not found in initial dense window
  let s = denseEnd + 1;
  let step = Math.max(2, Math.floor(denseEnd / 50));
  while (s <= limit) {
    const sim = simulateIntegerCycle(legs, s, pricingMode);
    if (sim.executable && sim.profitInt >= 1) {
      // Refine backward to find exact minimum in (s - step, s]
      for (let r = Math.max(denseEnd + 1, s - step + 1); r <= s; r++) {
        const ref = simulateIntegerCycle(legs, r, pricingMode);
        if (ref.executable && ref.profitInt >= 1) {
          return ref.actualStartInt;
        }
      }
      return sim.actualStartInt;
    }
    s += step;
    step = Math.min(Math.max(step, Math.floor(s / 25)), 5000);
  }

  return null;
}
