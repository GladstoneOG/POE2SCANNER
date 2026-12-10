import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ITEM_IDS, type GggMarketEntry } from '@poe2-scanner/shared';
import { buildDirectedEdgeMetrics, parseGggMarketEntry } from './parser.js';

describe('GGG Market Parser & Ratio Directionality Regression Suite', () => {
  it('strictly indexes dicts by currency ID when market_id is "itemB|itemA" while dicts are ordered { itemA, itemB }', () => {
    const itemA = ITEM_IDS.DIVINE;
    const itemB = ITEM_IDS.CHAOS;

    // Deliberately reverse market_id / market_pair order ("itemB|itemA")
    // while dictionary keys are ordered { [itemA], [itemB] }!
    // True market: 1 Divine = 5 Chaos (100 Div <-> 500 Chaos, bounds 4:1 .. 6:1)
    const rawEntry: GggMarketEntry = {
      league: 'Standard',
      market_id: `${itemB}|${itemA}`,
      market_pair: [itemB, itemA],
      volume_traded: {
        [itemA]: 100,
        [itemB]: 500,
      },
      lowest_stock: {
        [itemA]: 400,
        [itemB]: 2000,
      },
      highest_stock: {
        [itemA]: 500,
        [itemB]: 2500,
      },
      lowest_ratio: {
        [itemA]: 1,
        [itemB]: 4,
      },
      highest_ratio: {
        [itemA]: 1,
        [itemB]: 6,
      },
    };

    const row = parseGggMarketEntry(rawEntry, 1796800000);
    assert.ok(row);
    // Stored as item_a = itemB (Chaos), item_b = itemA (Divine)
    assert.equal(row.item_a, itemB);
    assert.equal(row.item_b, itemA);
    assert.equal(row.volume_a, 500);
    assert.equal(row.volume_b, 100);

    // Directed edge Chaos -> Divine (A_TO_B): spending Chaos to receive Divine => 100/500 = 0.20 Div/Chaos
    const chaosToDiv = buildDirectedEdgeMetrics(row, 'A_TO_B');
    assert.ok(chaosToDiv);
    assert.equal(chaosToDiv.from, itemB);
    assert.equal(chaosToDiv.to, itemA);
    assert.ok(Math.abs(chaosToDiv.raw_vwap_ratio - 0.2) < 1e-9);
    assert.ok(Math.abs(chaosToDiv.min_ratio - 1 / 6) < 1e-9);
    assert.ok(Math.abs(chaosToDiv.max_ratio - 1 / 4) < 1e-9);

    // Directed edge Divine -> Chaos (B_TO_A): spending Divine to receive Chaos => 500/100 = 5.0 Chaos/Div
    const divToChaos = buildDirectedEdgeMetrics(row, 'B_TO_A');
    assert.ok(divToChaos);
    assert.equal(divToChaos.from, itemA);
    assert.equal(divToChaos.to, itemB);
    assert.ok(Math.abs(divToChaos.raw_vwap_ratio - 5.0) < 1e-9);
    assert.ok(Math.abs(divToChaos.min_ratio - 4.0) < 1e-9);
    assert.ok(Math.abs(divToChaos.max_ratio - 6.0) < 1e-9);

    // Verify exact reciprocality between directed edges
    assert.ok(Math.abs(chaosToDiv.raw_vwap_ratio * divToChaos.raw_vwap_ratio - 1.0) < 1e-9);
    assert.ok(Math.abs(chaosToDiv.min_ratio * divToChaos.max_ratio - 1.0) < 1e-9);
    assert.ok(Math.abs(chaosToDiv.max_ratio * divToChaos.min_ratio - 1.0) < 1e-9);
  });

  it('guards against ask-skewed VWAP on wide-spread one-sided books (real Standard SuppGem5|Chaos snapshot)', () => {
    const gem = 'Metadata/Items/Gems/SupportGemUncut5';
    const chaos = ITEM_IDS.CHAOS;

    // Exact live Standard snapshot from 2026-12-10T05:00:00Z:
    // 29 gems traded for 251 Chaos (ask-skewed VWAP = 8.66 Chaos/Gem),
    // but lowest_stock[Chaos] = 0 and spread is 38x (bid 0.5 Chaos vs ask 19 Chaos).
    const rawEntry: GggMarketEntry = {
      league: 'Standard',
      market_id: `${gem}|${chaos}`,
      market_pair: [gem, chaos],
      volume_traded: { [gem]: 29, [chaos]: 251 },
      lowest_stock: { [gem]: 92, [chaos]: 0 },
      highest_stock: { [gem]: 104, [chaos]: 15 },
      lowest_ratio: { [gem]: 1, [chaos]: 19 },
      highest_ratio: { [gem]: 2, [chaos]: 1 },
    };

    const row = parseGggMarketEntry(rawEntry, 1796878800)!;
    const gemToChaos = buildDirectedEdgeMetrics(row, 'A_TO_B')!;

    assert.ok(Math.abs(gemToChaos.raw_vwap_ratio - 251 / 29) < 1e-6);
    assert.equal(gemToChaos.min_ratio, 0.5);
    assert.equal(gemToChaos.max_ratio, 19);
    assert.equal(gemToChaos.spread_factor, 38);
    // Conservative VWAP must clamp down near the 0.5 Chaos bid, NOT use the 8.66 Chaos ask-skewed VWAP!
    assert.ok(
      gemToChaos.conservative_vwap_ratio <= 0.6,
      `Expected conservative VWAP <= 0.6 Chaos/Gem, got ${gemToChaos.conservative_vwap_ratio}`,
    );
  });
});
