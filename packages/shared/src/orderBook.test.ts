import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  walkOrderBook,
  validateOcrAgainstVwap,
  getItemMetadata,
  getGoldFeePerUnit,
  isCurrencyExchangeEligible,
  computeDivPer10kGold,
  simulateIntegerCycle,
  findOptimalIntegerStart,
  findMinProfitableIntegerStart,
  ANCHOR_CURRENCY_OPTIONS,
  getAnchorCurrencyOption,
  ITEM_IDS,
} from './index.js';

describe('packages/shared orderBook math', () => {
  it('walks multiple tiers in best-rate-first order and computes weighted sweep', () => {
    // Buying Chaos (want) with Div (have):
    // Tier A: 1 Div -> 10 Chaos, stock 20 Chaos (consumes 2 Div)
    // Tier B: 1 Div -> 8 Chaos, stock 40 Chaos (consumes 5 Div)
    const walk = walkOrderBook(
      [
        { ratio_left: 1, ratio_right: 8, stock_available: 40 },
        { ratio_left: 1, ratio_right: 10, stock_available: 20 },
      ],
      4, // spend 4 Div: 2 Div @ 10 + 2 Div @ 8 = 36 Chaos -> weighted 9.0 Chaos/Div
    );

    assert.equal(walk.tiers_consumed, 2);
    assert.ok(Math.abs(walk.want_received - 36) < 1e-6);
    assert.ok(Math.abs(walk.instant_sweep_ratio - 9.0) < 1e-6);
    assert.equal(walk.sweep_fillable_pct, 100);
    assert.ok(walk.recommended_undercut_ratio > 10);
  });

  it('detects stock walls accurately', () => {
    const walk = walkOrderBook(
      [
        { ratio_left: 1, ratio_right: 10, stock_available: 20 },
        { ratio_left: 1, ratio_right: 9.5, stock_available: 1500 },
        { ratio_left: 1, ratio_right: 9, stock_available: 30 },
      ],
      5,
    );

    assert.equal(walk.wall_tier_index, 1);
    assert.ok(walk.wall_warning && walk.wall_warning.includes('Large stock wall'));
  });

  it('quarantines >3x OCR outliers against hourly VWAP', () => {
    const ok = validateOcrAgainstVwap(11.5, 10.0, 3.0);
    assert.equal(ok.valid, true);

    const tooHigh = validateOcrAgainstVwap(35.0, 10.0, 3.0);
    assert.equal(tooHigh.valid, false);
    assert.ok(tooHigh.reason?.includes('deviates'));

    const tooLow = validateOcrAgainstVwap(2.0, 10.0, 3.0);
    assert.equal(tooLow.valid, false);
  });

  it('maps metadata IDs to exact official PoE 2 names, excludes non-exchange items, and falls back gracefully', () => {
    assert.equal(getItemMetadata(ITEM_IDS.DIVINE).name, 'Divine Orb');
    assert.equal(getItemMetadata(ITEM_IDS.PERFECT_EXALTED).category, 'CoreCurrency');
    assert.equal(getItemMetadata('Metadata/Items/Gems/SkillGemUncut20').category, 'UncutGems');
    assert.equal(getItemMetadata('Metadata/Items/Gem/SupportGemAtzirisCommunion').category, 'LineageSupportGems');
    assert.equal(getItemMetadata('Metadata/Items/Currency/OmenOnChaosPrefix').category, 'Omens');

    // Verify official in-game names (no cryptic internal GGG dev names!)
    const infuser = getItemMetadata('Metadata/Items/Currency/CurrencyIncursionWeaponOrArmourQualityHigh');
    assert.equal(infuser.name, "Vaal Armourer's Infuser");
    assert.equal(infuser.category, 'VaalCurrency');

    const omen = getItemMetadata('Metadata/Items/Currency/OmenSellVendorRandomise');
    assert.equal(omen.name, 'Omen of Bartering');
    assert.equal(omen.category, 'Omens');

    const bone = getItemMetadata('Metadata/Items/Currency/AbyssalBenchTicketJewelleryHigh');
    assert.equal(bone.name, 'Ancient Collarbone');
    assert.equal(bone.category, 'AbyssalBones');

    // Non-exchangeable equipment / unique categories strictly excluded
    assert.equal(isCurrencyExchangeEligible(ITEM_IDS.DIVINE), true);
    assert.equal(isCurrencyExchangeEligible('Metadata/Items/Weapons/TwoHandWeapons/Bows/Bow1'), false);
    assert.equal(isCurrencyExchangeEligible('Metadata/Items/Armours/BodyArmours/BodyStr1'), false);
    assert.equal(isCurrencyExchangeEligible('Metadata/Items/Jewels/JewelDex'), false);
    assert.equal(isCurrencyExchangeEligible('Metadata/Items/Maps/MapTier15'), false);

    const unknown = getItemMetadata('Metadata/Items/FutureLeague/SuperMysteryOrb');
    assert.equal(unknown.category, 'Uncategorized');
    assert.equal(unknown.name, 'Super Mystery Orb');
  });

  it('computes Gold fee lookup and Div per 10k Gold', () => {
    assert.equal(getGoldFeePerUnit(ITEM_IDS.DIVINE), 800);
    assert.equal(computeDivPer10kGold(2.5, 25_000), 1.0);
  });

  it('simulates strict integer I Have / I Want orders and trims overpayment into leftover change', () => {
    // 1 Div = 50 Chaos, 1 Chaos = 1/48.5 Div -> 7 Div -> 350 Chaos -> 7 Div (340 Chaos used, 10 Chaos change)
    const legs = [
      { haveId: ITEM_IDS.DIVINE, wantId: ITEM_IDS.CHAOS, rate: 50 },
      { haveId: ITEM_IDS.CHAOS, wantId: ITEM_IDS.DIVINE, rate: 1 / 48.5 },
    ];
    const sim7 = simulateIntegerCycle(legs, 7, 'VWAP');
    assert.equal(sim7.executable, true);
    assert.equal(sim7.actualStartInt, 7);
    assert.equal(sim7.steps[0].haveQtyInt, 7);
    assert.equal(sim7.steps[0].wantQtyInt, 350);
    assert.equal(sim7.steps[1].wantQtyInt, 7);
    assert.equal(sim7.steps[1].haveQtyInt, 340); // ceil(7 * 48.5) = 340, NOT 350!
    assert.equal(sim7.steps[1].leftoverHaveInt, 10);
    assert.equal(sim7.endInt, 7);
    assert.equal(sim7.profitInt, 0); // Strict whole-Div profit is 0!
    assert.equal(sim7.leftoverItems.length, 1);
    assert.equal(sim7.leftoverItems[0].qty, 10);
    assert.equal(sim7.leftoverItems[0].item_id, ITEM_IDS.CHAOS);

    // At 33 Div: 33 * 50 = 1650 Chaos; floor(1650 / 48.5) = 34 Div -> +1 whole Div profit!
    const minStart = findMinProfitableIntegerStart(legs, 100, 'VWAP');
    assert.equal(minStart, 33);
    const sim33 = simulateIntegerCycle(legs, 33, 'VWAP');
    assert.equal(sim33.endInt, 34);
    assert.equal(sim33.profitInt, 1);
  });

  it('finds non-monotonic integer sweet spots with minimal capital for maximum whole-unit profit', () => {
    // Div -> Annul at 2.35, Annul -> Div at 0.45 (continuous +5.75%)
    // Cap = 21 Div:
    // - S=20 -> 47 Annul -> floor(21.15) = 21 Div (+1 Div, 5.0% ROI)
    // - S=21 -> 49 Annul -> floor(22.05) = 22 Div (+1 Div, 4.76% ROI)
    // Optimizer must prefer S=20 over S=21 (same +1 Div profit, less capital / higher ROI!)
    const legs = [
      { haveId: ITEM_IDS.DIVINE, wantId: ITEM_IDS.ANNUL, rate: 2.35 },
      { haveId: ITEM_IDS.ANNUL, wantId: ITEM_IDS.DIVINE, rate: 0.45 },
    ];
    const opt = findOptimalIntegerStart(legs, 21, 'VWAP', 1.5, 0);
    assert.ok(opt);
    assert.equal(opt.actualStartInt, 20);
    assert.equal(opt.endInt, 21);
    assert.equal(opt.profitInt, 1);
    assert.equal(opt.steps[0].haveQtyInt, 20);
    assert.equal(opt.steps[0].wantQtyInt, 47);

    // If cap is only 19 Div, no integer start produces >= +1 whole Div -> must return null
    const none = findOptimalIntegerStart(legs, 19, 'VWAP', 1.5, 0);
    assert.equal(none, null);
  });

  it('exposes anchor currency options for Divine, Chaos, and Exalted', () => {
    assert.equal(ANCHOR_CURRENCY_OPTIONS.length, 3);
    assert.equal(getAnchorCurrencyOption(ITEM_IDS.DIVINE).shortName, 'Div');
    assert.equal(getAnchorCurrencyOption(ITEM_IDS.CHAOS).shortName, 'Chaos');
    assert.equal(getAnchorCurrencyOption(ITEM_IDS.EXALTED).shortName, 'Ex');
  });
});
