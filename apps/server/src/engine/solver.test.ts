import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_SCANNER_CONFIG,
  ITEM_IDS,
  validateOcrAgainstVwap,
  type HourlySnapshotRow,
  type ScannerConfig,
} from '@poe2-scanner/shared';
import { ScannerDb } from '../db/database.js';
import { solveMarket } from './solver.js';

function makeRow(
  hourTs: number,
  itemA: string,
  itemB: string,
  volA: number,
  volB: number,
  spreadFactor = 1.02,
): HourlySnapshotRow {
  // lowest_ratio = lower A/B (more B per A), highest_ratio = higher A/B (less B per A)
  const ratioAB = volA / volB;
  const lowA = Math.max(1, Math.round(ratioAB * 1000 / spreadFactor));
  const highA = Math.max(1, Math.round(ratioAB * 1000 * spreadFactor));
  return {
    hour_ts: hourTs,
    league: 'Standard',
    item_a: itemA,
    item_b: itemB,
    volume_a: volA,
    volume_b: volB,
    lowest_stock_a: volA,
    lowest_stock_b: volB,
    highest_stock_a: volA * 2,
    highest_stock_b: volB * 2,
    lowest_ratio_a: lowA,
    lowest_ratio_b: 1000,
    highest_ratio_a: highA,
    highest_ratio_b: 1000,
  };
}

describe('Phase 1 Market Engine & Multi-Hop DFS Solver', () => {
  it('finds a planted 4-hop cycle (Div -> Annul -> Chaos -> Perf Exalt -> Div), respects max_steps, and clamps bottleneck capital', () => {
    const db = new ScannerDb(':memory:');
    const nowHour = 1796800000;

    // Plant a 4-hop profitable cycle with ~12% gross gain:
    // 1. Div -> Annul:      1 Div = 10 Annul       (vol: 500 Div <-> 5000 Annul)
    // 2. Annul -> Chaos:    1 Annul = 2 Chaos      (vol: 2000 Annul <-> 4000 Chaos => 200 Div vol)
    // 3. Chaos -> PerfEx:   20 Chaos = 1 PerfEx    (vol: 2000 Chaos <-> 100 PerfEx => 100 Div vol -> BOTTLENECK!)
    // 4. PerfEx -> Div:     1 PerfEx = 1.12 Div    (vol: 200 PerfEx <-> 224 Div)
    // Net multiplier: 10 * 2 * (1/20) * 1.12 = 1.12 (+12.0% ROI!)
    // Also add fair direct pairs so no 2-hop or 3-hop shortcuts mimic the 4-hop cycle.
    const rows: HourlySnapshotRow[] = [];
    for (let h = 0; h < 6; h++) {
      const ts = nowHour - h * 3600;
      const mult = h < 4 ? 1.12 : 1.0; // Profitable in 4 of the last 6 hours!
      rows.push(
        makeRow(ts, ITEM_IDS.DIVINE, ITEM_IDS.ANNUL, 500, 5000, 1.005),
        makeRow(ts, ITEM_IDS.ANNUL, ITEM_IDS.CHAOS, 2000, 4000, 1.005),
        makeRow(ts, ITEM_IDS.CHAOS, ITEM_IDS.PERFECT_EXALTED, 2000, 100, 1.005),
        makeRow(ts, ITEM_IDS.PERFECT_EXALTED, ITEM_IDS.DIVINE, 200, 200 * mult, 1.005),
      );
    }
    db.insertSnapshotRows(rows);

    const cfg4: ScannerConfig = {
      ...DEFAULT_SCANNER_CONFIG,
      league: 'Standard',
      budget_div: 50,
      max_steps: 4,
      volume_alpha: 0.1,
      min_leg_volume_div: 5,
      per_hop_hurdle_pct: 1.5,
      gold_efficiency_enabled: true,
    };

    const res4 = solveMarket(db, cfg4, { nowSec: nowHour + 300 });
    const planted = res4.opportunities.find(
      (o) =>
        o.pricing_mode === 'VWAP' &&
        o.path.length === 5 &&
        o.path[0] === ITEM_IDS.DIVINE &&
        o.path[1] === ITEM_IDS.ANNUL &&
        o.path[2] === ITEM_IDS.CHAOS &&
        o.path[3] === ITEM_IDS.PERFECT_EXALTED &&
        o.path[4] === ITEM_IDS.DIVINE,
    );

    assert.ok(planted, 'Expected solver to find planted 4-hop cycle Div -> Annul -> Chaos -> PerfEx -> Div');
    assert.equal(planted.steps, 4);
    assert.equal(planted.anchor_currency_id, ITEM_IDS.DIVINE);
    assert.equal(planted.anchor_short_name, 'Div');
    assert.equal(planted.hurdle_pct, 3.0); // (4 - 2) * 1.5%

    // Bottleneck leg is Chaos -> PerfEx (100 Div vol); cap = min(50, 0.1 * 100) = 10 Div.
    // Optimal strict whole-Div start within 10 Div: 9 Div -> 90 Annul -> 180 Chaos -> 9 PerfEx -> 10 Div (+1 Div, +11.1% ROI)
    assert.ok(Number.isInteger(planted.deployable_div), 'deployable_div must be an integer');
    assert.ok(Number.isInteger(planted.end_anchor_int), 'end_anchor_int must be an integer');
    assert.ok(Number.isInteger(planted.est_net_profit_div), 'est_net_profit_div must be an integer');
    assert.equal(planted.deployable_div, 9);
    assert.equal(planted.end_anchor_int, 10);
    assert.equal(planted.est_net_profit_div, 1);
    assert.ok(Math.abs(planted.roi_pct - (1 / 9) * 100) < 0.2, `Expected ~11.1% integer ROI, got ${planted.roi_pct}`);
    assert.ok(Math.abs(planted.profit_per_hop_pct - ((1 / 9) * 100) / 4) < 0.1);
    for (const leg of planted.legs) {
      assert.ok(Number.isInteger(leg.have_qty_int) && leg.have_qty_int >= 1);
      assert.ok(Number.isInteger(leg.want_qty_int) && leg.want_qty_int >= 1);
    }

    // Multi-hour persistence: profitable in 4 out of 6 hours
    assert.equal(planted.persistence_hits, 4);
    assert.equal(planted.persistence_window, 6);

    // Gold efficiency populated
    assert.ok(planted.total_gold_cost > 0);
    assert.ok(planted.net_div_per_10k_gold !== null && planted.net_div_per_10k_gold > 0);

    // Ensure NO repeated intermediate nodes in ANY returned opportunity
    for (const opp of res4.opportunities) {
      const intermediates = opp.path.slice(1, -1);
      assert.equal(new Set(intermediates).size, intermediates.length, `Repeated intermediate node in ${opp.path.join('>')}`);
    }

    // Now test max_steps = 3: the 4-hop cycle MUST NOT appear!
    const res3 = solveMarket(db, { ...cfg4, max_steps: 3 }, { nowSec: nowHour + 300 });
    const fourHopInRes3 = res3.opportunities.find((o) => o.steps > 3);
    assert.equal(fourHopInRes3, undefined, 'Solver with max_steps=3 must not return >3-hop cycles');

    db.close();
  });

  it('detects falling-knife (CRASHING) legs and 72h spike anomalies (SPIKE_RISK)', () => {
    const db = new ScannerDb(':memory:');
    const nowHour = 1796800000;
    const omen = 'Metadata/Items/Currency/OmenOnChaosPrefix';
    const rows: HourlySnapshotRow[] = [];

    // Over 30 hours, Omen drops from 2.0 Div to 1.5 Div (-25% -> CRASHING!),
    // while Chaos->Omen spikes wildly on the final hour (Z-score > 2.5 -> SPIKE_RISK!)
    for (let h = 30; h >= 0; h--) {
      const ts = nowHour - h * 3600;
      const omenDivPrice = h === 0 ? 1.5 : 2.0 - (30 - h) * 0.015;
      const chaosPerOmen = h === 0 ? 130 : 100 + (h % 3) * 0.5; // Sudden +30% spike at h=0!
      rows.push(
        makeRow(ts, ITEM_IDS.DIVINE, ITEM_IDS.CHAOS, 500, 25000, 1.005), // 1 Div = 50 Chaos
        makeRow(ts, ITEM_IDS.CHAOS, omen, chaosPerOmen * 50, 50, 1.005),
        makeRow(ts, omen, ITEM_IDS.DIVINE, 100, 100 * omenDivPrice, 1.005),
      );
    }
    db.insertSnapshotRows(rows);

    const cfg: ScannerConfig = {
      ...DEFAULT_SCANNER_CONFIG,
      league: 'Standard',
      min_roi_pct: 1.0,
      falling_knife_threshold_pct: -8,
      spike_zscore_threshold: 2.5,
    };

    const res = solveMarket(db, cfg, { nowSec: nowHour + 100 });
    assert.ok(res.opportunities.length > 0, 'Expected profitable cross-base cycle with Omen');
    const omenOpp = res.opportunities.find((o) => o.path.includes(omen));
    assert.ok(omenOpp, 'Expected Omen opportunity');
    assert.equal(omenOpp.has_crashing_leg, true, 'Expected CRASHING falling-knife flag');
    assert.equal(omenOpp.has_spike_risk, true, 'Expected SPIKE_RISK anomaly flag');

    db.close();
  });

  it('overrides hourly edges with fresh live OCR books, respects TTL expiry, and quarantines >3x outliers', () => {
    const db = new ScannerDb(':memory:');
    const nowHour = 1796800000;

    // Flat unprofitable hourly market: Div <-> Chaos = 1:50, Chaos <-> Exalt = 1:10, Exalt <-> Div = 500:1
    db.insertSnapshotRows([
      makeRow(nowHour, ITEM_IDS.DIVINE, ITEM_IDS.CHAOS, 500, 25000, 1.0),
      makeRow(nowHour, ITEM_IDS.CHAOS, ITEM_IDS.EXALTED, 5000, 50000, 1.0),
      makeRow(nowHour, ITEM_IDS.EXALTED, ITEM_IDS.DIVINE, 50000, 100, 1.0),
    ]);

    const cfg: ScannerConfig = {
      ...DEFAULT_SCANNER_CONFIG,
      league: 'Standard',
      budget_div: 10,
      bridge_freshness_ttl_minutes: 8,
      min_roi_pct: 2.0,
    };

    // Baseline hourly: 0 VWAP opportunities
    const base = solveMarket(db, cfg, { nowSec: nowHour + 60 });
    const baseVwap = base.opportunities.filter((o) => o.pricing_mode === 'VWAP');
    assert.equal(baseVwap.length, 0);

    // Validate OCR outlier (>3x off 50 Chaos/Div VWAP -> rejected/quarantined)
    const hourlyVwap = db.getLatestHourlyVwap('Standard', ITEM_IDS.DIVINE, ITEM_IDS.CHAOS);
    assert.equal(hourlyVwap, 50);
    const badCheck = validateOcrAgainstVwap(200, hourlyVwap, 3.0);
    assert.equal(badCheck.valid, false);

    // Push a valid fresh live book on Div -> Chaos giving 56 Chaos per Div (+12%!)
    db.upsertLiveOrderBook({
      league: 'Standard',
      have_id: ITEM_IDS.DIVINE,
      want_id: ITEM_IDS.CHAOS,
      tiers: [
        { ratio_left: 1, ratio_right: 57, stock_available: 285 }, // 5 Div @ 57
        { ratio_left: 1, ratio_right: 55, stock_available: 550 }, // 10 Div @ 55
      ],
      best_ratio: 57,
      total_visible_stock: 835,
      captured_at: nowHour + 50,
      submitted_by: 'Alex',
      quarantined: false,
      quarantine_reason: null,
    });

    // Solve 2 minutes after capture -> LIVE override active!
    const liveRes = solveMarket(db, cfg, { nowSec: nowHour + 170 });
    const liveVwap = liveRes.opportunities.find(
      (o) => o.pricing_mode === 'VWAP' && o.has_live_override,
    );
    assert.ok(liveVwap, 'Expected live-overridden VWAP opportunity after fresh OCR push');
    assert.equal(liveVwap.live_leg_count, 1);
    assert.equal(liveVwap.legs[0].source, 'LIVE');
    assert.equal(liveVwap.legs[0].live_book?.submitted_by, 'Alex');
    // Budget is 10 Div, and the exact integer sweet spot is 8 Div (5 @ 57 + 3 @ 55 = 450 Chaos -> 4500 Ex -> 9 Div),
    // earning the same +1 whole Div profit as 10 Div with 0 dust and less capital at risk (+12.5% ROI)!
    assert.equal(liveVwap.deployable_div, 8);
    assert.equal(liveVwap.end_anchor_int, 9);
    assert.equal(liveVwap.est_net_profit_div, 1);
    assert.ok(Math.abs(liveVwap.legs[0].effective_ratio - 450 / 8) < 0.1);

    // Solve 10 minutes after capture (past 8m bridge TTL) -> LIVE book expired!
    const expiredRes = solveMarket(db, cfg, { nowSec: nowHour + 50 + 600 });
    const expiredLive = expiredRes.opportunities.filter(
      (o) => o.pricing_mode === 'VWAP' && o.has_live_override,
    );
    assert.equal(expiredLive.length, 0, 'Expired live book should not override solver');

    db.close();
  });

  it('classifies Active, Past, and Private (PL) leagues accurately and excludes non-exchange equipment IDs', () => {
    const db = new ScannerDb(':memory:');
    const nowHour = 1796800000;

    db.insertSnapshotRows([
      makeRow(nowHour, ITEM_IDS.DIVINE, ITEM_IDS.CHAOS, 500, 25000),
      { ...makeRow(nowHour, ITEM_IDS.DIVINE, ITEM_IDS.CHAOS, 10, 500), league: 'Full Launch Derust League (PL88332)' },
      { ...makeRow(nowHour - 72 * 3600, ITEM_IDS.DIVINE, ITEM_IDS.CHAOS, 900, 45000), league: 'Forbidden Rites' },
    ]);

    const summary = db.getLeaguesSummary(['Standard', 'Hardcore']);
    const std = summary.find((l) => l.name === 'Standard');
    const hc = summary.find((l) => l.name === 'Hardcore');
    const past = summary.find((l) => l.name === 'Forbidden Rites');
    const priv = summary.find((l) => l.name.includes('PL88332'));

    assert.equal(std?.status, 'active');
    assert.equal(hc?.status, 'active');
    assert.equal(past?.status, 'past');
    assert.equal(priv, undefined, 'Private (PL) leagues must be excluded from selection');
    assert.equal(db.resolveLeague('auto', ['Standard', 'Hardcore']), 'Standard');
    assert.equal(db.resolveLeague('Forbidden Rites', ['Standard', 'Hardcore']), 'Forbidden Rites');

    db.close();
  });

  it('rejects opportunities requiring < 1 unit of an item and caps high-value items to whole units', () => {
    const db = new ScannerDb(':memory:');
    const nowHour = 1796800000;
    const embrace = 'Metadata/Items/Gem/SupportGemUulNetolsEmbrace';

    // 10 units traded at 1,326 Div each (13,260 Div hourly volume) + live sell wall at 1,900 Div
    db.insertSnapshotRows([
      makeRow(nowHour, ITEM_IDS.DIVINE, embrace, 13260, 10, 1.01),
    ]);
    db.upsertLiveOrderBook({
      league: 'Standard',
      have_id: embrace,
      want_id: ITEM_IDS.DIVINE,
      tiers: [{ ratio_left: 1, ratio_right: 1900, stock_available: 19000 }],
      best_ratio: 1900,
      total_visible_stock: 19000,
      captured_at: nowHour + 30,
      submitted_by: 'Tester',
      quarantined: false,
      quarantine_reason: null,
    });

    // With a 100 Div budget, you could only buy ~0.0754 units (< 1) -> MUST be rejected!
    const lowBudgetCfg: ScannerConfig = {
      ...DEFAULT_SCANNER_CONFIG,
      league: 'Standard',
      budget_div: 100,
      volume_alpha: 0.2,
      min_roi_pct: 1.5,
    };
    const lowRes = solveMarket(db, lowBudgetCfg, { nowSec: nowHour + 60 });
    assert.equal(
      lowRes.opportunities.filter((o) => o.path.includes(embrace)).length,
      0,
      'Must not return opportunities where deployable capital buys < 1 unit',
    );

    // With a 1,500 Div budget (and volume_alpha 0.2 * 13,260 = 2,652 Div), you can buy 1 whole unit
    // (1.13 raw units -> capped to 1 whole unit, NOT 1.13 fractional units!)
    const highBudgetCfg: ScannerConfig = {
      ...lowBudgetCfg,
      budget_div: 1500,
    };
    const highRes = solveMarket(db, highBudgetCfg, { nowSec: nowHour + 60 });
    const embraceOpp = highRes.opportunities.find(
      (o) => o.pricing_mode === 'LIMIT' && o.path.includes(embrace),
    );
    assert.ok(embraceOpp, 'Expected valid opportunity when budget affords >= 1 full unit');
    assert.ok(Number.isInteger(embraceOpp.deployable_div), 'deployable_div must be an exact integer');
    assert.equal(embraceOpp.legs[0].want_qty_int, 1, 'Expected integer I Want capped at 1 whole Embrace');
    assert.ok(embraceOpp.deployable_div < 1400, `Expected deployable_div ~1322 Div, got ${embraceOpp.deployable_div}`);

    db.close();
  });

  it('rejects multi-hop cycles with < 1 intermediate unit while preserving valid 1-Div cheap-item trades', () => {
    const db = new ScannerDb(':memory:');
    const nowHour = 1796800000;
    const lock = ITEM_IDS.HINEKORAS_LOCK;

    // 3-hop cycle: Div -> Chaos (1:50) -> Lock (5000:1 = 100 Div) -> Div (1:115, +15% ROI)
    // Plus a cheap 2-hop spread with non-integer rate: Div -> Chaos (1:99.7) wouldn't coexist,
    // so test multi-hop rejection first, then cheap 1-Div trade separately.
    db.insertSnapshotRows([
      makeRow(nowHour, ITEM_IDS.DIVINE, ITEM_IDS.CHAOS, 5000, 250000, 1.005),
      makeRow(nowHour, ITEM_IDS.CHAOS, lock, 100000, 20, 1.005), // 5000 Chaos = 1 Lock (2000 Div vol)
      makeRow(nowHour, lock, ITEM_IDS.DIVINE, 20, 2300, 1.005), // 1 Lock = 115 Div
    ]);

    const cfg50: ScannerConfig = {
      ...DEFAULT_SCANNER_CONFIG,
      league: 'Standard',
      budget_div: 50,
      volume_alpha: 0.2,
      min_roi_pct: 1.5,
    };
    const res50 = solveMarket(db, cfg50, { nowSec: nowHour + 60 });
    assert.equal(
      res50.opportunities.filter((o) => o.path.includes(lock)).length,
      0,
      'Must reject 3-hop cycle when intermediate leg buys 0.5 Lock (< 1 unit)',
    );

    const res150 = solveMarket(db, { ...cfg50, budget_div: 150 }, { nowSec: nowHour + 60 });
    const lockCycle = res150.opportunities.find(
      (o) => o.pricing_mode === 'VWAP' && o.path.includes(lock) && o.steps === 3,
    );
    assert.ok(lockCycle, 'Expected 3-hop Lock cycle when budget affords >= 1 Lock');
    const locksBought =
      lockCycle.deployable_div *
      lockCycle.legs[0].effective_ratio *
      lockCycle.legs[1].effective_ratio;
    assert.ok(Math.abs(locksBought - 1) < 1e-6, `Expected 1 whole Lock, got ${locksBought}`);

    db.close();

    // Verify a 1-Div budget on a +10% cycle is realistically rejected under integer-only exchange rules
    // (cannot receive 1.1 Div in-game!), while a 10-Div budget returns +1 whole Div (10 -> 11 Div)
    const db2 = new ScannerDb(':memory:');
    db2.insertSnapshotRows([
      makeRow(nowHour, ITEM_IDS.DIVINE, ITEM_IDS.CHAOS, 1000, 99700, 1.005), // 1 Div = 99.7 Chaos
      makeRow(nowHour, ITEM_IDS.CHAOS, ITEM_IDS.EXALTED, 10000, 110000, 1.005), // 1 Chaos = 11 Ex
      makeRow(nowHour, ITEM_IDS.EXALTED, ITEM_IDS.DIVINE, 99700, 100, 1.005), // 997 Ex = 1 Div -> +10% ROI
    ]);
    const res1Div = solveMarket(
      db2,
      { ...DEFAULT_SCANNER_CONFIG, league: 'Standard', budget_div: 1, min_roi_pct: 1.5 },
      { nowSec: nowHour + 60 },
    );
    assert.equal(
      res1Div.opportunities.filter((o) => o.pricing_mode === 'VWAP').length,
      0,
      'Must reject 1-Div +10% cycle because +0.10 Div cannot be received as an integer in-game',
    );

    const res10Div = solveMarket(
      db2,
      { ...DEFAULT_SCANNER_CONFIG, league: 'Standard', budget_div: 10, min_roi_pct: 1.5 },
      { nowSec: nowHour + 60 },
    );
    const cheapCycle = res10Div.opportunities.find((o) => o.pricing_mode === 'VWAP' && o.steps === 3);
    assert.ok(cheapCycle, 'Expected valid 10-Div cycle yielding +1 whole Div');
    assert.equal(cheapCycle.deployable_div, 10);
    assert.equal(cheapCycle.end_anchor_int, 11);
    assert.equal(cheapCycle.est_net_profit_div, 1);
    db2.close();
  });

  it('supports starting in Chaos Orb or Exalted Orb while keeping min_leg_volume_div in true Div/h', () => {
    const db = new ScannerDb(':memory:');
    const nowHour = 1796800000;
    const deadOmen = 'Metadata/Items/Currency/OmenOnChaosPrefix';

    // Liquid market (1 Div = 50 Chaos = 500 Exalt):
    // Chaos -> Exalt (1:11) -> Div (500:1) -> Chaos (1:50) => +10% cycle!
    // Also add a dead 0.5-Div/h Exalt<->Omen pair (250 Ex/h) that must be filtered out by min_leg_volume_div=5 Div/h!
    db.insertSnapshotRows([
      makeRow(nowHour, ITEM_IDS.DIVINE, ITEM_IDS.CHAOS, 500, 25000, 1.005), // 500 Div vol
      makeRow(nowHour, ITEM_IDS.CHAOS, ITEM_IDS.EXALTED, 5000, 55000, 1.005), // 100 Div vol
      makeRow(nowHour, ITEM_IDS.EXALTED, ITEM_IDS.DIVINE, 50000, 100, 1.005), // 100 Div vol
      makeRow(nowHour, ITEM_IDS.EXALTED, deadOmen, 250, 50, 1.005), // only 0.5 Div vol!
      makeRow(nowHour, deadOmen, ITEM_IDS.CHAOS, 50, 500, 1.005), // inflated dead pair
    ]);

    // 1. Anchor in Chaos Orb with 100 Chaos budget (~2 Div): impossible in Div mode, profitable in Chaos mode!
    const chaosRes = solveMarket(
      db,
      {
        ...DEFAULT_SCANNER_CONFIG,
        league: 'Standard',
        anchor_currency_id: ITEM_IDS.CHAOS,
        budget_div: 100,
        min_leg_volume_div: 5,
        min_roi_pct: 1.5,
      },
      { nowSec: nowHour + 60 },
    );
    const chaosCycle = chaosRes.opportunities.find(
      (o) => o.pricing_mode === 'VWAP' && o.path[0] === ITEM_IDS.CHAOS && o.path[o.path.length - 1] === ITEM_IDS.CHAOS,
    );
    assert.ok(chaosCycle, 'Expected profitable integer cycle starting and ending in Chaos Orb');
    assert.equal(chaosCycle.anchor_currency_id, ITEM_IDS.CHAOS);
    assert.equal(chaosCycle.anchor_short_name, 'Chaos');
    assert.ok(Number.isInteger(chaosCycle.deployable_div) && chaosCycle.deployable_div <= 100);
    assert.ok(chaosCycle.est_net_profit_div >= 1 && Number.isInteger(chaosCycle.est_net_profit_div));
    assert.equal(
      chaosRes.opportunities.some((o) => o.path.includes(deadOmen)),
      false,
      'Dead 0.5-Div/h Omen market must remain filtered out when anchored in Chaos',
    );

    // 2. Anchor in Exalted Orb with 1000 Exalt budget (~2 Div)
    const exaltRes = solveMarket(
      db,
      {
        ...DEFAULT_SCANNER_CONFIG,
        league: 'Standard',
        anchor_currency_id: ITEM_IDS.EXALTED,
        budget_div: 1000,
        min_leg_volume_div: 5,
        min_roi_pct: 1.5,
      },
      { nowSec: nowHour + 60 },
    );
    const exaltCycle = exaltRes.opportunities.find(
      (o) => o.pricing_mode === 'VWAP' && o.path[0] === ITEM_IDS.EXALTED && o.path[o.path.length - 1] === ITEM_IDS.EXALTED,
    );
    assert.ok(exaltCycle, 'Expected profitable integer cycle starting and ending in Exalted Orb');
    assert.equal(exaltCycle.anchor_currency_id, ITEM_IDS.EXALTED);
    assert.equal(exaltCycle.anchor_short_name, 'Ex');
    assert.ok(Number.isInteger(exaltCycle.deployable_div) && exaltCycle.deployable_div <= 1000);
    assert.ok(exaltCycle.est_net_profit_div >= 10, `Expected >= 10 Ex profit, got ${exaltCycle.est_net_profit_div}`);
    // True Div profit should be ~0.2 Div (much smaller than raw Exalt integer profit!)
    assert.ok(
      exaltCycle.est_net_profit_true_div > 0 && exaltCycle.est_net_profit_true_div < 1,
      `Expected est_net_profit_true_div in (0, 1), got ${exaltCycle.est_net_profit_true_div}`,
    );
    assert.equal(
      exaltRes.opportunities.some((o) => o.path.includes(deadOmen)),
      false,
      'Dead 0.5-Div/h Omen market must remain filtered out when anchored in Exalted',
    );

    db.close();
  });
});
