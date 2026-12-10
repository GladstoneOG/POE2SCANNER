import type {
  HourlySnapshotRow,
  LegTrend,
  MomentumLabel,
  ScannerConfig,
  VolumeMomentumLabel,
} from '@poe2-scanner/shared';

interface PairHourStat {
  hour_ts: number;
  /** want / have VWAP ratio */
  vwap: number;
  /** volume of have traded */
  vol_have: number;
  /** volume of want traded */
  vol_want: number;
}

export class TrendIndex {
  /** key = `${have}|${want}` -> chronological PairHourStat[] */
  private readonly pairSeries = new Map<string, PairHourStat[]>();
  /** itemId -> chronological { hour_ts, divPerUnit }[] */
  private readonly itemDivSeries = new Map<string, Array<{ hour_ts: number; price: number }>>();
  private readonly latestHourTs: number;

  constructor(
    snapshots: HourlySnapshotRow[],
    private readonly anchorId: string,
    bridgeCurrencies: string[],
    latestHourTs: number,
  ) {
    this.latestHourTs = latestHourTs;
    const bridgeSet = new Set(bridgeCurrencies);

    // Group rows by hour to compute Divine-equivalent item prices per hour
    const byHour = new Map<number, HourlySnapshotRow[]>();
    for (const row of snapshots) {
      if (row.volume_a <= 0 || row.volume_b <= 0) continue;

      const kAB = `${row.item_a}|${row.item_b}`;
      let listAB = this.pairSeries.get(kAB);
      if (!listAB) {
        listAB = [];
        this.pairSeries.set(kAB, listAB);
      }
      listAB.push({
        hour_ts: row.hour_ts,
        vwap: row.volume_b / row.volume_a,
        vol_have: row.volume_a,
        vol_want: row.volume_b,
      });

      const kBA = `${row.item_b}|${row.item_a}`;
      let listBA = this.pairSeries.get(kBA);
      if (!listBA) {
        listBA = [];
        this.pairSeries.set(kBA, listBA);
      }
      listBA.push({
        hour_ts: row.hour_ts,
        vwap: row.volume_a / row.volume_b,
        vol_have: row.volume_b,
        vol_want: row.volume_a,
      });

      let hourList = byHour.get(row.hour_ts);
      if (!hourList) {
        hourList = [];
        byHour.set(row.hour_ts, hourList);
      }
      hourList.push(row);
    }

    const sortedHours = Array.from(byHour.keys()).sort((a, b) => a - b);
    for (const h of sortedHours) {
      const hourRows = byHour.get(h)!;
      const divPrices = computeDivPricesForHour(hourRows, anchorId, bridgeSet);
      for (const [itemId, price] of divPrices) {
        let s = this.itemDivSeries.get(itemId);
        if (!s) {
          s = [];
          this.itemDivSeries.set(itemId, s);
        }
        s.push({ hour_ts: h, price });
      }
    }
  }

  public computeLegTrend(
    haveId: string,
    wantId: string,
    currentRatio: number,
    config: ScannerConfig,
  ): LegTrend {
    const pairKey = `${haveId}|${wantId}`;
    const series = this.pairSeries.get(pairKey) ?? [];

    // Choose which asset's Divine price to monitor for momentum / falling knife:
    // If buying a non-anchor item (`wantId !== anchor`), watch `wantId`'s price in anchor.
    // If exiting back into anchor (`wantId === anchor`), watch `haveId`'s price in anchor.
    const trackedItemId = wantId !== this.anchorId ? wantId : haveId;
    const itemSeries = this.itemDivSeries.get(trackedItemId) ?? [];

    const latestPrice = itemSeries.length > 0 ? itemSeries[itemSeries.length - 1].price : null;
    const priceAt = (hoursAgo: number): number | null => {
      if (itemSeries.length === 0) return null;
      const targetTs = this.latestHourTs - hoursAgo * 3600;
      // Find closest point <= targetTs (within +/- 3h tolerance)
      let best: { hour_ts: number; price: number } | null = null;
      let bestDist = Infinity;
      for (const p of itemSeries) {
        const dist = Math.abs(p.hour_ts - targetTs);
        if (dist <= 3 * 3600 && dist < bestDist) {
          best = p;
          bestDist = dist;
        }
      }
      return best ? best.price : null;
    };

    const pctChange = (oldVal: number | null, newVal: number | null): number | null => {
      if (oldVal == null || newVal == null || oldVal <= 0) return null;
      return ((newVal - oldVal) / oldVal) * 100;
    };

    const change6h = pctChange(priceAt(6), latestPrice);
    const change12h = pctChange(priceAt(12), latestPrice);
    const change24h = pctChange(priceAt(24), latestPrice);
    const change7d = pctChange(priceAt(168), latestPrice);

    const fkThreshold = config.falling_knife_threshold_pct; // e.g. -8
    const fallingKnife =
      (change12h !== null && change12h <= fkThreshold) ||
      (change24h !== null && change24h <= fkThreshold);

    let momentum: MomentumLabel = 'FLAT';
    if (fallingKnife) {
      momentum = 'CRASHING';
    } else if (change24h !== null && change24h <= -3) {
      momentum = 'DOWN';
    } else if (change24h !== null && change24h >= 3) {
      momentum = 'UP';
    } else if (change6h !== null && change6h <= -4) {
      momentum = 'DOWN';
    } else if (change6h !== null && change6h >= 4) {
      momentum = 'UP';
    }

    // 72h rolling mean/stddev for Anomaly / Spike Z-Score on this directed pair
    const cutoff72h = this.latestHourTs - 72 * 3600;
    const recent72 = series.filter((p) => p.hour_ts >= cutoff72h && p.hour_ts < this.latestHourTs);
    let spikeZ: number | null = null;
    let spikeRisk = false;

    if (recent72.length >= 6) {
      const mean = recent72.reduce((s, p) => s + p.vwap, 0) / recent72.length;
      const variance =
        recent72.reduce((s, p) => s + (p.vwap - mean) * (p.vwap - mean), 0) / recent72.length;
      const stddev = Math.sqrt(variance);
      if (stddev > 1e-12) {
        spikeZ = (currentRatio - mean) / stddev;
        spikeRisk = Math.abs(spikeZ) >= config.spike_zscore_threshold;
      } else if (mean > 0 && Math.abs(currentRatio - mean) / mean > 0.25) {
        spikeZ = currentRatio > mean ? 5 : -5;
        spikeRisk = true;
      }
    }

    // Volume momentum: recent 3h avg vs 24h avg
    const cutoff3h = this.latestHourTs - 2 * 3600; // inclusive of latest + 2 prior = 3 hours
    const cutoff24h = this.latestHourTs - 23 * 3600;
    const last3 = series.filter((p) => p.hour_ts >= cutoff3h);
    const last24 = series.filter((p) => p.hour_ts >= cutoff24h);

    const vol3hAvg =
      last3.length > 0 ? last3.reduce((s, p) => s + p.vol_have, 0) / 3 : 0;
    const vol24hAvg =
      last24.length > 0 ? last24.reduce((s, p) => s + p.vol_have, 0) / Math.max(1, last24.length) : 0;

    let volumeMomentum: VolumeMomentumLabel = 'STEADY';
    if (vol24hAvg > 0 && vol3hAvg >= 1.5 * vol24hAvg) {
      volumeMomentum = 'SURGING';
    } else if (vol24hAvg > 0 && vol3hAvg <= 0.5 * vol24hAvg) {
      volumeMomentum = 'DRYING_UP';
    }

    // 24h sparkline of pair VWAP ratios
    const sparkline24h = last24.map((p) => p.vwap);

    return {
      change_6h_pct: change6h,
      change_24h_pct: change24h,
      change_7d_pct: change7d,
      momentum,
      falling_knife: fallingKnife,
      spike_zscore: spikeZ,
      spike_risk: spikeRisk,
      volume_3h_avg: vol3hAvg,
      volume_24h_avg: vol24hAvg,
      volume_momentum: volumeMomentum,
      sparkline_24h: sparkline24h,
    };
  }
}

/**
 * Compute Divine (anchor) equivalent price per 1 unit of each item for a single hour.
 * Pass 1: direct pairs with anchor.
 * Pass 2: 2-hop via bridge currencies (weighted by volume).
 */
export function computeDivPricesForHour(
  rows: HourlySnapshotRow[],
  anchorId: string,
  bridgeSet: Set<string>,
): Map<string, number> {
  const prices = new Map<string, number>();
  prices.set(anchorId, 1.0);

  // Pass 1: Direct pairs with anchor (track both Divine volume and item unit count)
  const directVol = new Map<string, number>();
  const directUnits = new Map<string, number>();
  for (const r of rows) {
    if (r.volume_a <= 0 || r.volume_b <= 0) continue;
    if (r.item_a === anchorId) {
      const divPerB = r.volume_a / r.volume_b;
      const prevVol = directVol.get(r.item_b) ?? 0;
      if (r.volume_a >= prevVol) {
        prices.set(r.item_b, divPerB);
        directVol.set(r.item_b, r.volume_a);
        directUnits.set(r.item_b, r.volume_b);
      }
    } else if (r.item_b === anchorId) {
      const divPerA = r.volume_b / r.volume_a;
      const prevVol = directVol.get(r.item_a) ?? 0;
      if (r.volume_b >= prevVol) {
        prices.set(r.item_a, divPerA);
        directVol.set(r.item_a, r.volume_b);
        directUnits.set(r.item_a, r.volume_a);
      }
    }
  }

  // Pass 2: 2-hop via priced bridge currencies.
  // Also overrides ultra-low-unit (<20 units) direct anchor anomalies (e.g. RMT transfers via cheap runes)
  // when a high-unit (>=50 units) liquid bridge market disagrees by >15x.
  const indirectBestVol = new Map<string, number>();
  for (const r of rows) {
    if (r.volume_a <= 0 || r.volume_b <= 0) continue;
    const priceA = prices.get(r.item_a);
    const priceB = prices.get(r.item_b);

    if (priceA !== undefined && bridgeSet.has(r.item_a) && r.item_b !== anchorId) {
      const impliedB = (r.volume_a * priceA) / r.volume_b;
      const volDiv = r.volume_a * priceA;
      const directBUnits = directUnits.get(r.item_b) ?? 0;
      const isDirectAnomaly =
        priceB !== undefined &&
        directBUnits < 20 &&
        r.volume_b >= 50 &&
        Math.max(priceB / impliedB, impliedB / priceB) > 15;

      if ((priceB === undefined || isDirectAnomaly) && volDiv > (indirectBestVol.get(r.item_b) ?? 0)) {
        prices.set(r.item_b, impliedB);
        indirectBestVol.set(r.item_b, volDiv);
      }
    } else if (priceB !== undefined && bridgeSet.has(r.item_b) && r.item_a !== anchorId) {
      const impliedA = (r.volume_b * priceB) / r.volume_a;
      const volDiv = r.volume_b * priceB;
      const directAUnits = directUnits.get(r.item_a) ?? 0;
      const isDirectAnomaly =
        priceA !== undefined &&
        directAUnits < 20 &&
        r.volume_a >= 50 &&
        Math.max(priceA / impliedA, impliedA / priceA) > 15;

      if ((priceA === undefined || isDirectAnomaly) && volDiv > (indirectBestVol.get(r.item_a) ?? 0)) {
        prices.set(r.item_a, impliedA);
        indirectBestVol.set(r.item_a, volDiv);
      }
    }
  }

  return prices;
}
