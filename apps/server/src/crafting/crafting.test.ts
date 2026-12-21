import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  ITEM_IDS,
  computeDesecrateRevealProbability,
  computeSingleRollHitProbability,
  parsePoe2ClipboardItem,
  resolveModPoolForBase,
  type HourlySnapshotRow,
} from '@poe2-scanner/shared';
import { ScannerDb } from '../db/database.js';
import { ScannerService } from '../state/scannerService.js';
import { createServerApp } from '../api/app.js';
import { loadCraftingDb } from './db.js';
import { runPipelineSimulation } from './monteCarlo.js';
import { solveCraftingRequest } from './planner.js';

function makeSnapshot(hourTs: number, a: string, b: string, volA: number, volB: number): HourlySnapshotRow {
  return {
    hour_ts: hourTs,
    league: 'Conquerors of Wraeclast',
    item_a: a,
    item_b: b,
    volume_a: volA,
    volume_b: volB,
    lowest_stock_a: volA,
    lowest_stock_b: volB,
    highest_stock_a: volA * 2,
    highest_stock_b: volB * 2,
    lowest_ratio_a: 1000,
    lowest_ratio_b: 1000,
    highest_ratio_a: 1000,
    highest_ratio_b: 1000,
  };
}

function makeSeededService(): ScannerService {
  const db = new ScannerDb(':memory:');
  const nowHour = Math.floor(Date.now() / 1000 / 3600) * 3600 - 3600;
  db.insertSnapshotRows([
    makeSnapshot(nowHour, ITEM_IDS.DIVINE, ITEM_IDS.CHAOS, 100, 5000), // 1 Div = 50 Chaos
    makeSnapshot(nowHour, ITEM_IDS.DIVINE, ITEM_IDS.EXALTED, 100, 20000), // 1 Div = 200 Ex
    makeSnapshot(nowHour, ITEM_IDS.DIVINE, ITEM_IDS.FRACTURING, 100, 50), // 1 Frac = 2 Div
    makeSnapshot(nowHour, ITEM_IDS.DIVINE, 'Metadata/Items/Currency/OmenOnAnnulRemoveAbyssMod', 100, 40), // Omen of Light = 2.5 Div
    makeSnapshot(nowHour, ITEM_IDS.DIVINE, 'Metadata/Items/Currency/CurrencyArcaneFluxFire', 10, 200), // Blazing Flux = 0.05 Div
  ]);
  return new ScannerService(db);
}

describe('PoE 2 Crafting Engine, Parser, Probability & REST API', () => {
  it('loads PoE 2 1.0 crafting DB and resolves distinct base-specific tier ladders', () => {
    const { db } = loadCraftingDb();
    assert.ok(db.baseItems.length > 500, 'Expected hundreds of craftable PoE 2 base items');
    assert.ok(db.modGroups.length > 300, 'Expected base + desecrated + conquerors mod groups');

    const ring = db.baseItems.find((b) => b.itemClass === 'Ring');
    const body = db.baseItems.find((b) => b.itemClass === 'Body Armour');
    assert.ok(ring && body);

    const ringPool = resolveModPoolForBase(db, ring, 82);
    const bodyPool = resolveModPoolForBase(db, body, 82);

    const ringLife = ringPool.find((m) => m.source === 'base' && m.group === 'IncreasedLife');
    const bodyLife = bodyPool.find((m) => m.source === 'base' && m.group === 'IncreasedLife');
    assert.ok(ringLife && bodyLife);
    assert.ok(bodyLife.tiers.length > ringLife.tiers.length, 'Body Armour should have higher Life tiers than Ring');
    assert.equal(ringLife.tiers[0].tier, 1);
    assert.equal(bodyLife.tiers[0].tier, 1);

    // Regression: no base item summary may ever stringify as "[object Object]"
    for (const b of db.baseItems) {
      assert.ok(
        !b.summary || !b.summary.includes('[object Object]'),
        `Bad summary on ${b.name}: ${b.summary}`,
      );
    }
    const tiara = db.baseItems.find((b) => b.name === 'Ancestral Tiara');
    assert.ok(tiara, 'Expected Ancestral Tiara in base items');
    assert.equal(tiara.summary, 'ES 109');
  });

  it('never recommends invalid Essences (e.g. Essence of Sorcery for Minion Skills on a Helmet)', () => {
    const service = makeSeededService();
    const { db } = loadCraftingDb();
    const tiara = db.baseItems.find((b) => b.name === 'Ancestral Tiara')!;
    const pool = resolveModPoolForBase(db, tiara, 82);
    const minionLvl = pool.find(
      (m) => m.source === 'base' && m.label.toLowerCase().includes('minion skills'),
    )!;
    const life = pool.find((m) => m.source === 'base' && m.group === 'IncreasedLife')!;
    assert.ok(minionLvl && life);

    const res = solveCraftingRequest(service, {
      baseItemId: tiara.id,
      itemLevel: 82,
      targets: [
        { groupId: minionLvl.id, maxTier: 1 },
        { groupId: life.id, maxTier: 2 }, // Helmet T2 Life is +(120-139), matched by Greater Essence of the Body!
      ],
      options: { trials: 400 },
    });

    const minionSummary = res.targets.find((t) => t.groupId === minionLvl.id);
    assert.equal(
      minionSummary?.matchingEssenceName,
      undefined,
      'No Essence should claim to grant +Level of all Minion Skills on a Helmet',
    );
    for (const strat of res.strategies) {
      for (const step of strat.steps) {
        assert.ok(
          !step.title.includes('Essence of Sorcery') && !step.actionSummary.includes('Essence of Sorcery'),
          `Greater/Perfect Essence of Sorcery must NEVER appear on a Helmet craft: ${step.title}`,
        );
      }
    }
  });

  it('Greater/Perfect minModLevel and Flux resistance equivalence strictly increase hit probability', () => {
    const { db } = loadCraftingDb();
    const ring = db.baseItems.find((b) => b.itemClass === 'Ring')!;
    const pool = resolveModPoolForBase(db, ring, 82);
    const fireRes = pool.find((m) => m.source === 'base' && m.fluxElement === 'fire')!;
    assert.ok(fireRes);

    const pNormal = computeSingleRollHitProbability(pool, [{ groupId: fireRes.id, maxTier: 1 }], {
      affixFilter: 'suffix',
      minModLevel: 1,
    }).probability;
    const pPerfect = computeSingleRollHitProbability(pool, [{ groupId: fireRes.id, maxTier: 1 }], {
      affixFilter: 'suffix',
      minModLevel: 50,
    }).probability;
    const pFlux = computeSingleRollHitProbability(
      pool,
      [{ groupId: fireRes.id, maxTier: 1, allowFluxSwap: true, fluxElement: 'fire' }],
      { affixFilter: 'suffix', minModLevel: 1 },
    ).probability;

    assert.ok(pPerfect > pNormal, `Perfect orb (${pPerfect}) should beat Normal orb (${pNormal}) for T1`);
    assert.ok(pFlux > pNormal * 2.2, `Flux swap (${pFlux}) should nearly triple Fire Res odds (${pNormal})`);
  });

  it('Omen of Abyssal Echoes boosts Well of Souls Desecration reveal probability', () => {
    const { db } = loadCraftingDb();
    const ring = db.baseItems.find((b) => b.itemClass === 'Ring')!;
    const pool = resolveModPoolForBase(db, ring, 82);
    const desecMod = pool.find((m) => m.source === 'desecrated')!;
    assert.ok(desecMod);

    const noEchoes = computeDesecrateRevealProbability(pool, [{ groupId: desecMod.id, maxTier: 1 }], {
      affixFilter: desecMod.affix,
      lich: desecMod.lich ?? null,
      hasAbyssalEchoes: false,
    });
    const withEchoes = computeDesecrateRevealProbability(pool, [{ groupId: desecMod.id, maxTier: 1 }], {
      affixFilter: desecMod.affix,
      lich: desecMod.lich ?? null,
      hasAbyssalEchoes: true,
    });

    assert.ok(noEchoes.effectiveProb > 0);
    assert.ok(withEchoes.effectiveProb > noEchoes.effectiveProb);
  });

  it('parses PoE 2 Ctrl+C clipboard item with fractured and desecrated modifiers', () => {
    const { db } = loadCraftingDb();
    const ring = db.baseItems.find((b) => b.itemClass === 'Ring')!;
    const sample = [
      'Item Class: Rings',
      'Rarity: Rare',
      'Vortex Loop',
      ring.name,
      '--------',
      'Item Level: 82',
      '--------',
      '+128 to maximum Life (fractured)',
      '+43% to Fire Resistance',
      '+15% to Lightning and Chaos Resistances (desecrated)',
    ].join('\n');

    const parsed = parsePoe2ClipboardItem(sample, db);
    assert.equal(parsed.rarity, 'rare');
    assert.equal(parsed.matchedBaseId, ring.id);
    assert.equal(parsed.itemLevel, 82);
    assert.equal(parsed.explicits.length, 3);
    assert.equal(parsed.explicits[0].fractured, true);
    assert.equal(parsed.explicits[0].affix, 'prefix');
    assert.equal(parsed.explicits[0].tier, 1);
    assert.equal(parsed.explicits[2].desecrated, true);
  });

  it('Monte Carlo simulator converges closely to analytical geometric expectation', () => {
    // 1 stage with p=0.25 and cost=2 Div -> exact mean = 8 Div
    const res = runPipelineSimulation(
      [
        {
          successProb: 0.25,
          attemptCosts: [{ id: 'test_orb', qtyPerAttempt: 1, unitPriceDiv: 2 }],
          onFail: 'retry',
        },
      ],
      4000,
      42,
    );
    assert.ok(Math.abs(res.meanCostDiv - 8) < 0.5, `Expected ~8 Div, got ${res.meanCostDiv}`);
    assert.ok(res.p90CostDiv > res.medianCostDiv);
    assert.ok(res.consumableStats.test_orb.meanQty > 3.5 && res.consumableStats.test_orb.meanQty < 4.5);
  });

  it('solves multi-target crafts via planner and serves all /api/crafting/* REST endpoints', async () => {
    const service = makeSeededService();
    const { db } = loadCraftingDb();
    const ring = db.baseItems.find((b) => b.itemClass === 'Ring')!;
    const pool = resolveModPoolForBase(db, ring, 82);

    const life = pool.find((m) => m.source === 'base' && m.group === 'IncreasedLife')!;
    const fireRes = pool.find((m) => m.source === 'base' && m.fluxElement === 'fire')!;
    const chaosRes = pool.find((m) => m.source === 'base' && m.fluxElement === 'chaos')!;

    const direct = solveCraftingRequest(service, {
      baseItemId: ring.id,
      itemLevel: 82,
      targets: [
        { groupId: life.id, maxTier: 1 },
        { groupId: fireRes.id, maxTier: 1 },
        { groupId: chaosRes.id, maxTier: 2 },
      ],
      options: { trials: 500 },
    });

    assert.ok(direct.strategies.length >= 2, 'Expected multiple ranked strategies (incl. Fracture & Budget)');
    for (const s of direct.strategies) {
      assert.ok(s.steps.length >= 3);
      assert.ok(s.metrics.expectedCostDiv > 0);
      assert.ok(s.coeImportUrl.startsWith('https://beta.craftofexile.com/?game=poe2&eimport='));
    }

    // Verify REST API endpoints
    const { app } = await createServerApp({ service });
    const addr = await app.listen({ host: '127.0.0.1', port: 0 });
    const baseUrl = `http://127.0.0.1:${new URL(addr).port}`;

    try {
      const catRes = await fetch(`${baseUrl}/api/crafting/catalog`);
      assert.equal(catRes.status, 200);
      const catJson = (await catRes.json()) as { itemClasses: unknown[]; baseItems: unknown[] };
      assert.ok(catJson.itemClasses.length > 10);

      const modsRes = await fetch(`${baseUrl}/api/crafting/mods?baseId=${encodeURIComponent(ring.id)}&ilvl=82`);
      assert.equal(modsRes.status, 200);
      const modsJson = (await modsRes.json()) as { mods: unknown[] };
      assert.ok(modsJson.mods.length > 20);

      const pricesRes = await fetch(`${baseUrl}/api/crafting/prices`);
      assert.equal(pricesRes.status, 200);
      const pricesJson = (await pricesRes.json()) as { exPerDiv: number; chaosPerDiv: number };
      assert.equal(pricesJson.chaosPerDiv, 50);
      assert.equal(pricesJson.exPerDiv, 200);

      const solveRes = await fetch(`${baseUrl}/api/crafting/solve`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          baseItemId: ring.id,
          itemLevel: 82,
          targets: [
            { groupId: life.id, maxTier: 1 },
            { groupId: fireRes.id, maxTier: 1 },
          ],
          options: { trials: 400 },
        }),
      });
      assert.equal(solveRes.status, 200);
      const solveJson = (await solveRes.json()) as { strategies: unknown[] };
      assert.ok(solveJson.strategies.length >= 2);
    } finally {
      await app.close();
    }
  });
});
