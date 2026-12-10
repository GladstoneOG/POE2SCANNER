import goldFeesData from './goldFees.json' with { type: 'json' };
import { getItemMetadata } from './metadata.js';
import type { ItemCategory } from './types.js';

export interface GoldFeeTable {
  category_defaults: Record<ItemCategory, number>;
  item_overrides: Record<string, number>;
}

const DEFAULT_TABLE: GoldFeeTable = goldFeesData as GoldFeeTable;

/**
 * Gold fee per 1 requested (`want_id`) unit on the PoE 2 Currency Exchange.
 */
export function getGoldFeePerUnit(wantItemId: string, customTable?: Partial<GoldFeeTable>): number {
  const overrides = customTable?.item_overrides ?? DEFAULT_TABLE.item_overrides;
  if (wantItemId in overrides) {
    return overrides[wantItemId];
  }
  const meta = getItemMetadata(wantItemId);
  const catDefaults = customTable?.category_defaults ?? DEFAULT_TABLE.category_defaults;
  return catDefaults[meta.category] ?? DEFAULT_TABLE.category_defaults.Uncategorized ?? 200;
}

export function getDefaultGoldFeeTable(): GoldFeeTable {
  return {
    category_defaults: { ...DEFAULT_TABLE.category_defaults },
    item_overrides: { ...DEFAULT_TABLE.item_overrides },
  };
}

/**
 * Compute Net Div per 10,000 Gold for a flip.
 */
export function computeDivPer10kGold(estNetProfitDiv: number, totalGoldCost: number): number | null {
  if (totalGoldCost <= 0) return null;
  return (estNetProfitDiv / totalGoldCost) * 10_000;
}
