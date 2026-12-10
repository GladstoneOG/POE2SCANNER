import type { GggMarketEntry, HourlySnapshotRow } from '@poe2-scanner/shared';

export interface DirectedHourlyEdgeMetrics {
  from: string;
  to: string;
  /** Raw volume-weighted average want/have ratio (`volume[to] / volume[from]`) */
  raw_vwap_ratio: number;
  /** Conservative executable want/have ratio (guards against ask-skewed wide spreads & empty buy-side books) */
  conservative_vwap_ratio: number;
  /** Realistic passive limit order want/have ratio */
  limit_ratio: number;
  /** Worst want/have ratio observed during the hour (taker / bid side bound) */
  min_ratio: number;
  /** Best want/have ratio observed during the hour (maker / ask side bound) */
  max_ratio: number;
  /** Intra-hour spread multiplier (max_ratio / min_ratio) */
  spread_factor: number;
  /** Units of `from` traded */
  volume_from: number;
  /** Units of `to` traded */
  volume_to: number;
  /** Lowest & highest resting stock of `to` (the asset you receive) during the hour */
  lowest_stock_to: number;
  highest_stock_to: number;
}

/**
 * Parse a raw GGG Currency Exchange market entry strictly by currency metadata ID.
 * NEVER relies on Object.keys() / Object.values() iteration order or assumes `market_id`
 * ordering matches dictionary key ordering.
 */
export function parseGggMarketEntry(
  entry: GggMarketEntry,
  hourTs: number,
): HourlySnapshotRow | null {
  let itemA: string | undefined;
  let itemB: string | undefined;

  if (Array.isArray(entry.market_pair) && entry.market_pair.length === 2) {
    [itemA, itemB] = entry.market_pair;
  } else if (typeof entry.market_id === 'string' && entry.market_id.includes('|')) {
    const parts = entry.market_id.split('|');
    if (parts.length === 2) {
      [itemA, itemB] = parts;
    }
  }

  if (!itemA || !itemB || itemA === itemB) return null;

  const readDict = (dict: Record<string, number> | undefined, id: string): number => {
    if (!dict || !Object.prototype.hasOwnProperty.call(dict, id)) return 0;
    const val = Number(dict[id]);
    return Number.isFinite(val) && val >= 0 ? val : 0;
  };

  return {
    hour_ts: hourTs,
    league: entry.league,
    item_a: itemA,
    item_b: itemB,
    volume_a: readDict(entry.volume_traded, itemA),
    volume_b: readDict(entry.volume_traded, itemB),
    lowest_stock_a: readDict(entry.lowest_stock, itemA),
    lowest_stock_b: readDict(entry.lowest_stock, itemB),
    highest_stock_a: readDict(entry.highest_stock, itemA),
    highest_stock_b: readDict(entry.highest_stock, itemB),
    lowest_ratio_a: readDict(entry.lowest_ratio, itemA),
    lowest_ratio_b: readDict(entry.lowest_ratio, itemB),
    highest_ratio_a: readDict(entry.highest_ratio, itemA),
    highest_ratio_b: readDict(entry.highest_ratio, itemB),
  };
}

/**
 * Compute directed edge metrics for `from -> to` (spending `from` to receive `to`).
 * Strictly computes every ratio as `received_want_units / spent_have_units` indexed by ID.
 *
 * GGG API semantics (verified against live snapshots):
 * - `volume_traded`: `{ [id]: total_units_traded }` -> raw VWAP(from -> to) = `vol[to] / vol[from]`
 * - `lowest_ratio` / `highest_ratio`: `{ [id]: integer_ratio_units }` ->
 *     two observed exchange ratios `r1 = low[to]/low[from]`, `r2 = high[to]/high[from]`.
 *     `min_ratio = min(r1, r2)` is the taker/bid bound (worst want/have),
 *     `max_ratio = max(r1, r2)` is the maker/ask bound (best want/have).
 */
export function buildDirectedEdgeMetrics(
  row: HourlySnapshotRow,
  direction: 'A_TO_B' | 'B_TO_A',
): DirectedHourlyEdgeMetrics | null {
  const from = direction === 'A_TO_B' ? row.item_a : row.item_b;
  const to = direction === 'A_TO_B' ? row.item_b : row.item_a;

  const volFrom = direction === 'A_TO_B' ? row.volume_a : row.volume_b;
  const volTo = direction === 'A_TO_B' ? row.volume_b : row.volume_a;
  if (volFrom <= 0 || volTo <= 0) return null;

  const lowFrom = direction === 'A_TO_B' ? row.lowest_ratio_a : row.lowest_ratio_b;
  const lowTo = direction === 'A_TO_B' ? row.lowest_ratio_b : row.lowest_ratio_a;
  const highFrom = direction === 'A_TO_B' ? row.highest_ratio_a : row.highest_ratio_b;
  const highTo = direction === 'A_TO_B' ? row.highest_ratio_b : row.highest_ratio_a;

  const lowestStockTo = direction === 'A_TO_B' ? row.lowest_stock_b : row.lowest_stock_a;
  const highestStockTo = direction === 'A_TO_B' ? row.highest_stock_b : row.highest_stock_a;

  const rawVwap = volTo / volFrom;
  const ratioBounds: number[] = [];
  if (lowFrom > 0 && lowTo > 0) ratioBounds.push(lowTo / lowFrom);
  if (highFrom > 0 && highTo > 0) ratioBounds.push(highTo / highFrom);

  const minRatio = ratioBounds.length > 0 ? Math.min(rawVwap, ...ratioBounds) : rawVwap;
  const maxRatio = ratioBounds.length > 0 ? Math.max(rawVwap, ...ratioBounds) : rawVwap;
  const spreadFactor = minRatio > 0 ? maxRatio / minRatio : 1;

  // Conservative VWAP pricing (anti-ask-skew protection):
  // On tight, two-sided books (spread <= 1.6x and resting stock on the `to` side), raw VWAP is
  // a faithful estimate of instant execution.
  // On wide-spread or one-sided books (e.g. Standard pairs where `lowest_stock[to] == 0` or
  // `max_ratio / min_ratio > 2x` because buyers hit overpriced asks), raw `vol_to / vol_from`
  // is heavily skewed toward the ASK. A taker selling `from -> to` actually fills near `min_ratio`
  // (the BID), not the ask-skewed VWAP.
  let conservativeVwap = rawVwap;
  if (spreadFactor > 1.6) {
    const geomMid = Math.sqrt(minRatio * maxRatio);
    if (lowestStockTo <= 0 || spreadFactor > 2.5) {
      // One-sided or broken spread: clamp conservative execution down near the bid bound
      conservativeVwap = Math.min(rawVwap, minRatio * 1.1);
    } else {
      // Moderately wide spread (1.6x..2.5x): cap conservative rate at geometric mid
      conservativeVwap = Math.min(rawVwap, geomMid);
    }
  } else if (lowestStockTo <= 0 && spreadFactor > 1.2) {
    conservativeVwap = Math.min(rawVwap, minRatio * 1.1);
  }

  // Passive LIMIT pricing (resting maker order):
  // On tight/normal spreads, a maker order can realistically capture ~35% of the gap above VWAP
  // toward the favorable bound (capped at +25% over conservative VWAP).
  // On wide-spread books (spread > 2.0x), cap passive limit near the geometric mid-price so
  // troll ask listings (e.g. 1 Gem = 19 Chaos vs 0.5 Chaos bid) never generate +2,000% phantom flips.
  let limitRatio: number;
  if (spreadFactor <= 2.0) {
    const cappedMax = Math.min(maxRatio, conservativeVwap * 1.25);
    limitRatio =
      cappedMax > conservativeVwap
        ? conservativeVwap + 0.35 * (cappedMax - conservativeVwap)
        : conservativeVwap;
  } else {
    const geomMid = Math.sqrt(minRatio * maxRatio);
    limitRatio = Math.min(rawVwap, geomMid, conservativeVwap * 1.35);
  }

  return {
    from,
    to,
    raw_vwap_ratio: rawVwap,
    conservative_vwap_ratio: conservativeVwap,
    limit_ratio: limitRatio,
    min_ratio: minRatio,
    max_ratio: maxRatio,
    spread_factor: spreadFactor,
    volume_from: volFrom,
    volume_to: volTo,
    lowest_stock_to: lowestStockTo,
    highest_stock_to: highestStockTo,
  };
}
