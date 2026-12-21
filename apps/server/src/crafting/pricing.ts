import {
  DEFAULT_BRIDGE_CURRENCIES,
  ITEM_IDS,
  type CraftingConsumable,
  type CraftingMarketRates,
  type CraftingPriceEntry,
} from '@poe2-scanner/shared';
import type { ScannerService } from '../state/scannerService.js';
import { computeDivPricesForHour } from '../engine/trends.js';
import { getFreshnessTtlSeconds } from '../engine/solver.js';
import { loadCraftingDb } from './db.js';

/**
 * Fallback Div-equivalent estimates ONLY used when a consumable has zero trades in SQLite
 * (e.g., fresh DB without backfill or unit tests). Real SQLite prices always override these.
 */
function estimateFallbackDivPrice(consumable: CraftingConsumable): number {
  switch (consumable.kind) {
    case 'orb':
      switch (consumable.orbAction) {
        case 'divine':
          return 1.0;
        case 'fracture':
          return 1.5;
        case 'lock':
          return 80.0;
        case 'annul':
          return 0.08;
        case 'chaos':
          return consumable.tier === 'perfect' ? 0.6 : consumable.tier === 'greater' ? 0.12 : 0.02;
        case 'exalt':
          return consumable.tier === 'perfect' ? 0.45 : consumable.tier === 'greater' ? 0.08 : 0.005;
        case 'regal':
          return consumable.tier === 'perfect' ? 0.08 : consumable.tier === 'greater' ? 0.015 : 0.002;
        case 'transmute':
        case 'augment':
          return consumable.tier === 'perfect' ? 0.03 : consumable.tier === 'greater' ? 0.006 : 0.0005;
        case 'alchemy':
          return 0.004;
        case 'vaal':
          return 0.006;
        case 'artificer':
          return 0.003;
        default:
          return 0.002;
      }
    case 'omen':
      if (consumable.omenEffect === 'annul_desecrated' || consumable.omenEffect === 'chaos_lowest') return 1.8;
      if (consumable.omenEffect?.startsWith('chaos_') || consumable.omenEffect?.startsWith('annul_')) return 1.2;
      if (consumable.omenEffect?.startsWith('essence_')) return 0.6;
      if (consumable.omenEffect === 'divine_sanctify') return 1.0;
      if (consumable.omenEffect?.startsWith('desecrate_')) return 0.25;
      return 0.35;
    case 'bone':
      return consumable.boneTier === 'ancient' ? 0.5 : consumable.boneTier === 'preserved' ? 0.04 : 0.008;
    case 'essence':
      if (consumable.essenceTier === 'perfect' || consumable.essenceTier === 'corrupted') return 0.35;
      if (consumable.essenceTier === 'greater') return 0.06;
      if (consumable.essenceTier === 'normal') return 0.015;
      return 0.005;
    case 'flux':
      return 0.05;
    case 'conquerors':
      if (consumable.conquerorsKind === 'tier_upgrade') return 1.5;
      if (consumable.conquerorsKind === 'bloodvial') return 1.0;
      return consumable.tier === 'perfect' ? 0.8 : consumable.tier === 'greater' ? 0.2 : 0.05;
    case 'vaal':
      return 0.5;
    case 'catalyst':
      return 0.01;
    default:
      return 0.05;
  }
}

interface CachedRates {
  cacheKey: string;
  computedAt: number;
  rates: CraftingMarketRates;
}

let ratesCache: CachedRates | null = null;

/**
 * Computes live Divine, Chaos, and Exalted prices for every crafting consumable in data/crafting-db.json
 * directly from POE2SCANNER's SQLite hourly snapshots + fresh live OCR order books.
 */
export function getLiveCraftingMarketRates(service: ScannerService): CraftingMarketRates {
  const league = service.getResolvedLeague();
  const latestHourTs = service.db.getLatestHourTs(league);
  const config = service.getConfig();
  const liveBooks = service.getLiveBooks(false);
  const nowSec = Math.floor(Date.now() / 1000);
  const freshBooks = liveBooks.filter(
    (b) => nowSec - b.captured_at <= getFreshnessTtlSeconds(b.have_id, b.want_id, config),
  );

  const cacheKey = `${league}|${latestHourTs ?? 'none'}|${freshBooks.length}|${freshBooks[0]?.captured_at ?? 0}`;
  if (ratesCache && ratesCache.cacheKey === cacheKey && Date.now() - ratesCache.computedAt < 15_000) {
    return ratesCache.rates;
  }

  const { db: craftingDb } = loadCraftingDb();
  const bridgeSet = new Set<string>([
    ...DEFAULT_BRIDGE_CURRENCIES,
    ...config.bridge_currencies,
  ]);

  // Walk backwards through up to 6 most recent hours so thinly-traded omens/essences still get real market prices
  const divPriceMap = new Map<string, number>();
  const sourceMap = new Map<string, 'live_book' | 'hourly_vwap' | 'estimated'>();
  divPriceMap.set(ITEM_IDS.DIVINE, 1.0);
  sourceMap.set(ITEM_IDS.DIVINE, 'hourly_vwap');

  if (latestHourTs !== null) {
    const recentHours = service.db.getRecentHours(league, 6);
    for (const hourTs of recentHours) {
      const rows = service.db.getSnapshotsForHour(league, hourTs);
      const hourPrices = computeDivPricesForHour(rows, ITEM_IDS.DIVINE, bridgeSet);
      for (const [itemId, divVal] of hourPrices) {
        if (!divPriceMap.has(itemId) && Number.isFinite(divVal) && divVal > 0) {
          divPriceMap.set(itemId, divVal);
          sourceMap.set(itemId, 'hourly_vwap');
        }
      }
    }
  }

  // Overlay fresh live OCR order books when paired directly against Divine / Chaos / Exalted
  const applyLiveBookPrice = (targetId: string, divPerTarget: number) => {
    if (!Number.isFinite(divPerTarget) || divPerTarget <= 0) return;
    divPriceMap.set(targetId, divPerTarget);
    sourceMap.set(targetId, 'live_book');
  };

  for (const book of freshBooks) {
    if (book.best_ratio <= 0) continue;
    // best_ratio = want / have
    if (book.have_id === ITEM_IDS.DIVINE) {
      // 1 Div buys best_ratio of want_id => 1 want_id = 1 / best_ratio Div
      applyLiveBookPrice(book.want_id, 1 / book.best_ratio);
    } else if (book.want_id === ITEM_IDS.DIVINE) {
      // 1 have_id buys best_ratio of Div => 1 have_id = best_ratio Div
      applyLiveBookPrice(book.have_id, book.best_ratio);
    }
  }

  const divPerEx = divPriceMap.get(ITEM_IDS.EXALTED) ?? 1 / 200;
  const divPerChaos = divPriceMap.get(ITEM_IDS.CHAOS) ?? 1 / 50;
  const exPerDiv = divPerEx > 0 ? 1 / divPerEx : 200;
  const chaosPerDiv = divPerChaos > 0 ? 1 / divPerChaos : 50;
  const exPerChaos = divPerEx > 0 ? divPerChaos / divPerEx : exPerDiv / chaosPerDiv;

  const prices: Record<string, CraftingPriceEntry> = {};
  for (const consumable of Object.values(craftingDb.consumables)) {
    const liveDiv = divPriceMap.get(consumable.id);
    const hasLive = liveDiv !== undefined && Number.isFinite(liveDiv) && liveDiv > 0;
    const divPrice = hasLive ? liveDiv : estimateFallbackDivPrice(consumable);
    const src = hasLive ? (sourceMap.get(consumable.id) ?? 'hourly_vwap') : 'estimated';

    prices[consumable.id] = {
      id: consumable.id,
      name: consumable.name,
      kind: consumable.kind,
      divPrice,
      chaosPrice: divPrice * chaosPerDiv,
      exPrice: divPrice * exPerDiv,
      source: src,
    };
  }

  const rates: CraftingMarketRates = {
    league,
    latestHourTs,
    exPerDiv,
    chaosPerDiv,
    exPerChaos,
    prices,
  };

  ratesCache = { cacheKey, computedAt: Date.now(), rates };
  return rates;
}
