import type {
  LiveBookValidationResult,
  OrderBookTier,
  WalkTheBookResult,
} from './types.js';

/**
 * Normalize and sort order book tiers best-first (highest want/have ratio first).
 */
export function normalizeOrderBookTiers(tiers: OrderBookTier[]): OrderBookTier[] {
  return tiers
    .filter(
      (t) =>
        Number.isFinite(t.ratio_left) &&
        Number.isFinite(t.ratio_right) &&
        Number.isFinite(t.stock_available) &&
        t.ratio_left > 0 &&
        t.ratio_right > 0 &&
        t.stock_available > 0,
    )
    .map((t) => ({
      ratio_left: Number(t.ratio_left),
      ratio_right: Number(t.ratio_right),
      stock_available: Number(t.stock_available),
    }))
    .sort((a, b) => b.ratio_right / b.ratio_left - a.ratio_right / a.ratio_left);
}

/**
 * Effective want / have ratio for a tier.
 */
export function tierRate(tier: OrderBookTier): number {
  return tier.ratio_right / tier.ratio_left;
}

/**
 * Validate an incoming OCR order book's best ratio against the latest hourly VWAP.
 * Quarantines extreme outliers (default >3x or <1/3x off hourly VWAP) so a misread tooltip
 * cannot poison alerts for the entire friend group.
 */
export function validateOcrAgainstVwap(
  bestRatio: number,
  hourlyVwapRatio: number | null,
  maxDeviationMultiplier = 3.0,
): LiveBookValidationResult {
  if (!Number.isFinite(bestRatio) || bestRatio <= 0) {
    return {
      valid: false,
      deviation_ratio: null,
      reason: 'Parsed best ratio is non-positive or invalid',
    };
  }
  if (hourlyVwapRatio == null || !Number.isFinite(hourlyVwapRatio) || hourlyVwapRatio <= 0) {
    // No hourly baseline available yet; allow through without false quarantine.
    return { valid: true, deviation_ratio: null, reason: null };
  }

  const deviation = Math.max(bestRatio / hourlyVwapRatio, hourlyVwapRatio / bestRatio);
  if (deviation > maxDeviationMultiplier) {
    return {
      valid: false,
      deviation_ratio: deviation,
      reason: `OCR ratio (${bestRatio.toPrecision(4)}) deviates ${deviation.toFixed(2)}x from hourly VWAP (${hourlyVwapRatio.toPrecision(4)}), exceeding ${maxDeviationMultiplier}x safety limit`,
    };
  }

  return { valid: true, deviation_ratio: deviation, reason: null };
}

/**
 * Walk visible live order-book tiers for a target input amount of `have_id`.
 *
 * Returns:
 * - Instant sweep weighted ratio & fillable %
 * - Recommended 1-tick undercut/limit ratio beating the top competitive wall
 * - Wall warning when a disproportionately large stock wall sits ahead of/behind the fill tier
 */
export function walkOrderBook(
  rawTiers: OrderBookTier[],
  targetHaveAmount: number,
): WalkTheBookResult {
  const tiers = normalizeOrderBookTiers(rawTiers);
  if (tiers.length === 0 || targetHaveAmount <= 0) {
    return {
      instant_sweep_ratio: 0,
      want_received: 0,
      have_spent: 0,
      sweep_fillable_pct: 0,
      tiers_consumed: 0,
      recommended_undercut_ratio: 0,
      undercut_edge_pct: 0,
      wall_warning: null,
      wall_tier_index: null,
    };
  }

  let remainingHave = targetHaveAmount;
  let totalHaveSpent = 0;
  let totalWantReceived = 0;
  let tiersConsumed = 0;

  for (const tier of tiers) {
    if (remainingHave <= 1e-12) break;
    const rate = tierRate(tier); // want per 1 have
    const maxHaveForTier = tier.stock_available / rate;
    const takeHave = Math.min(remainingHave, maxHaveForTier);
    const takeWant = takeHave * rate;

    totalHaveSpent += takeHave;
    totalWantReceived += takeWant;
    remainingHave -= takeHave;
    tiersConsumed += 1;
  }

  const instantSweepRatio = totalHaveSpent > 0 ? totalWantReceived / totalHaveSpent : tierRate(tiers[0]);
  const sweepFillablePct = Math.min(100, (totalHaveSpent / targetHaveAmount) * 100);

  // Recommended undercut/limit price:
  // If we post a resting limit order instead of sweeping, we beat the top tier slightly
  // (offer ~1 tick more attractive rate than competing orders, or improve on sweep ratio).
  // Specifically, top tier rate is the best currently offered want/have for a taker.
  // A passive limit order sitting just ahead of the top wall targets ~0.5% better fill
  // (or 1 integer tick if ratio_right >= 10) than the top tier's opposite side.
  const topTier = tiers[0];
  const topRate = tierRate(topTier);
  const tickStep = topTier.ratio_right >= 20 ? 1 / topTier.ratio_left : topRate * 0.005;
  const recommendedUndercutRatio = topRate + tickStep;
  const undercutEdgePct =
    instantSweepRatio > 0 ? ((recommendedUndercutRatio - instantSweepRatio) / instantSweepRatio) * 100 : 0;

  // Wall detection: find if a single tier holds a massive share of visible stock
  // (>= 50% of total visible stock and >= 3x median tier stock, when >= 2 tiers exist).
  let wallWarning: string | null = null;
  let wallTierIndex: number | null = null;

  if (tiers.length >= 2) {
    const stocks = tiers.map((t) => t.stock_available);
    const totalStock = stocks.reduce((s, v) => s + v, 0);
    const sortedStocks = [...stocks].sort((a, b) => a - b);
    const medianStock = sortedStocks[Math.floor(sortedStocks.length / 2)];

    for (let i = 0; i < tiers.length; i++) {
      const share = totalStock > 0 ? tiers[i].stock_available / totalStock : 0;
      if (share >= 0.5 && tiers[i].stock_available >= Math.max(10, medianStock * 3)) {
        wallTierIndex = i;
        const pctStr = Math.round(share * 100);
        const pos = i === 0 ? 'at top tier' : i < tiersConsumed ? `at tier #${i + 1} (inside sweep)` : `at tier #${i + 1} (behind target)`;
        wallWarning = `Large stock wall ${pos}: ${Math.round(tiers[i].stock_available).toLocaleString()} units (${pctStr}% of visible book)`;
        break;
      }
    }
  }

  return {
    instant_sweep_ratio: instantSweepRatio,
    want_received: totalWantReceived,
    have_spent: totalHaveSpent,
    sweep_fillable_pct: sweepFillablePct,
    tiers_consumed: tiersConsumed,
    recommended_undercut_ratio: recommendedUndercutRatio,
    undercut_edge_pct: undercutEdgePct,
    wall_warning: wallWarning,
    wall_tier_index: wallTierIndex,
  };
}
