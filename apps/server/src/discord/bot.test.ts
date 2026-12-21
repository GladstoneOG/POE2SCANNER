import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import {
  DEFAULT_SCANNER_CONFIG,
  ITEM_IDS,
  type HourlySnapshotRow,
  type WsServerMessage,
} from '@poe2-scanner/shared';
import { ScannerDb } from '../db/database.js';
import { ScannerService } from '../state/scannerService.js';
import { createServerApp } from '../api/app.js';
import {
  buildOpportunityAlertEmbed,
  buildSlashCommands,
  executeSlashCommand,
} from './commands.js';
import { selectAlertableOpportunities } from './bot.js';

function makeRow(hourTs: number, a: string, b: string, volA: number, volB: number): HourlySnapshotRow {
  return {
    hour_ts: hourTs,
    league: 'Standard',
    item_a: a,
    item_b: b,
    volume_a: volA,
    volume_b: volB,
    lowest_stock_a: volA,
    lowest_stock_b: volB,
    highest_stock_a: volA * 2,
    highest_stock_b: volB * 2,
    lowest_ratio_a: Math.max(1, Math.round((volA / volB) * 980)),
    lowest_ratio_b: 1000,
    highest_ratio_a: Math.max(1, Math.round((volA / volB) * 1020)),
    highest_ratio_b: 1000,
  };
}

function connectWs(url: string): Promise<{ ws: WebSocket; messages: WsServerMessage[] }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const messages: WsServerMessage[] = [];
    ws.on('message', (raw) => {
      messages.push(JSON.parse(String(raw)) as WsServerMessage);
    });
    ws.once('open', () => resolve({ ws, messages }));
    ws.once('error', reject);
  });
}

async function waitForMessage(
  messages: WsServerMessage[],
  predicate: (m: WsServerMessage) => boolean,
  timeoutMs = 3000,
): Promise<WsServerMessage> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const hit = messages.find(predicate);
    if (hit) return hit;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error('Timed out waiting for expected WebSocket message');
}

describe('Phase 3 Embedded Discord Bot, Slash Commands & Alert Deduplication', () => {
  it('registers all 7 required slash commands cleanly', () => {
    const cmds = buildSlashCommands().map((c) => c.toJSON());
    const names = cmds.map((c) => c.name);
    assert.deepEqual(names, ['budget', 'currency', 'maxsteps', 'gold', 'freshness', 'scan', 'pair']);
    assert.equal(cmds.find((c) => c.name === 'budget')?.options?.[0]?.name, 'divs');
    assert.equal(cmds.find((c) => c.name === 'currency')?.options?.[0]?.name, 'currency');
    assert.equal(cmds.find((c) => c.name === 'maxsteps')?.options?.[0]?.name, 'steps');
    assert.equal(cmds.find((c) => c.name === 'gold')?.options?.[0]?.name, 'mode');
    assert.equal(cmds.find((c) => c.name === 'freshness')?.options?.[0]?.name, 'minutes');
    assert.equal(cmds.find((c) => c.name === 'pair')?.options?.[0]?.name, 'item_name');
  });

  it('mutates SQLite config via slash commands and broadcasts live WebSocket updates', async () => {
    const db = new ScannerDb(':memory:');
    const nowSec = Math.floor(Date.now() / 1000);
    const nowHour = Math.floor(nowSec / 3600) * 3600 - 3600;

    // Seed 6h market with a profitable 3-hop cycle: Div -> Chaos -> Exalt -> Div (+10% ROI)
    const rows: HourlySnapshotRow[] = [];
    for (let h = 0; h < 6; h++) {
      const ts = nowHour - h * 3600;
      rows.push(
        makeRow(ts, ITEM_IDS.DIVINE, ITEM_IDS.CHAOS, 500, 25000), // 1 Div = 50 Chaos
        makeRow(ts, ITEM_IDS.CHAOS, ITEM_IDS.EXALTED, 5000, 55000), // 1 Chaos = 11 Ex
        makeRow(ts, ITEM_IDS.EXALTED, ITEM_IDS.DIVINE, 50000, 100), // 500 Ex = 1 Div -> +10%
      );
    }
    db.insertSnapshotRows(rows);

    const service = new ScannerService(db);
    const { app } = await createServerApp({ service });
    const addr = await app.listen({ host: '127.0.0.1', port: 0 });
    const port = new URL(addr).port;
    const { ws, messages } = await connectWs(`ws://127.0.0.1:${port}/ws`);

    const dashboardUrl = 'https://poe2-scanner.tailnet.ts.net';

    try {
      await waitForMessage(messages, (m) => m.type === 'snapshot');

      // /budget 120
      const r1 = executeSlashCommand(service, 'budget', { divs: 120 }, 'Alex', dashboardUrl);
      assert.ok(r1.content?.includes('120 Div'));
      assert.equal(db.getConfig().budget_div, 120);
      await waitForMessage(
        messages,
        (m) => m.type === 'config_updated' && m.payload.config.budget_div === 120,
      );

      // /maxsteps 3
      const r2 = executeSlashCommand(service, 'maxsteps', { steps: 3 }, 'Alex', dashboardUrl);
      assert.ok(r2.content?.includes('3 steps'));
      assert.equal(db.getConfig().max_steps, 3);
      await waitForMessage(
        messages,
        (m) => m.type === 'config_updated' && m.payload.config.max_steps === 3,
      );

      // /gold on
      const r3 = executeSlashCommand(service, 'gold', { mode: 'on' }, 'Alex', dashboardUrl);
      assert.ok(r3.content?.includes('ON'));
      assert.equal(db.getConfig().gold_efficiency_enabled, true);

      // /freshness 22
      const r4 = executeSlashCommand(service, 'freshness', { minutes: 22 }, 'Alex', dashboardUrl);
      assert.ok(r4.content?.includes('22 minutes'));
      assert.equal(db.getConfig().freshness_ttl_minutes, 22);

      // /scan
      const r5 = executeSlashCommand(service, 'scan', {}, 'Alex', dashboardUrl);
      assert.equal(r5.embeds?.length, 1);
      const scanJson = r5.embeds![0].toJSON();
      assert.ok(scanJson.title?.includes('Top 5 Opportunities'));
      assert.ok(scanJson.description?.includes('Div →'));
      assert.ok(scanJson.description?.includes('https://poe2-scanner.tailnet.ts.net/?opp='));

      // /pair Chaos
      const r6 = executeSlashCommand(service, 'pair', { item_name: 'Chaos' }, 'Alex', dashboardUrl);
      assert.equal(r6.embeds?.length, 1);
      const pairJson = r6.embeds![0].toJSON();
      assert.ok(pairJson.title?.includes('Chaos Orb'));
      assert.ok(pairJson.fields?.some((f) => f.name.includes('Current Markets')));

      // Build opportunity alert embed
      const topOpp = service.getLatestResult().opportunities[0];
      assert.ok(topOpp);
      const alertEmbed = buildOpportunityAlertEmbed(topOpp, 'hourly_poll', dashboardUrl).toJSON();
      assert.ok(alertEmbed.url?.startsWith('https://poe2-scanner.tailnet.ts.net/?opp='));
      assert.ok(alertEmbed.fields?.some((f) => f.name === 'Gold Efficiency'));

      // /currency Chaos
      const r7 = executeSlashCommand(
        service,
        'currency',
        { currency: ITEM_IDS.CHAOS, budget: 500 },
        'Alex',
        dashboardUrl,
      );
      assert.ok(r7.content?.includes('Chaos Orb'));
      assert.equal(db.getConfig().anchor_currency_id, ITEM_IDS.CHAOS);
      assert.equal(db.getConfig().budget_div, 500);
      await waitForMessage(
        messages,
        (m) => m.type === 'config_updated' && m.payload.config.anchor_currency_id === ITEM_IDS.CHAOS,
      );
    } finally {
      ws.close();
      await app.close();
      db.close();
    }
  });

  it('enforces profit/ROI thresholds and cooldown deduplication on Discord alerts', () => {
    const db = new ScannerDb(':memory:');
    const nowHour = 1796800000;
    db.insertSnapshotRows([
      makeRow(nowHour, ITEM_IDS.DIVINE, ITEM_IDS.CHAOS, 500, 25000),
      makeRow(nowHour, ITEM_IDS.CHAOS, ITEM_IDS.EXALTED, 5000, 55000),
      makeRow(nowHour, ITEM_IDS.EXALTED, ITEM_IDS.DIVINE, 50000, 100),
    ]);
    const service = new ScannerService(db);
    const opps = service.getLatestResult().opportunities;
    assert.ok(opps.length > 0);

    const cfg = {
      ...DEFAULT_SCANNER_CONFIG,
      alert_min_profit_div: 0.5,
      alert_min_roi_pct: 5.0,
      alert_cooldown_minutes: 30,
    };

    const cooldown = new Map<string, number>();
    const first = selectAlertableOpportunities(opps, cfg, 'hourly_poll', cooldown, nowHour);
    assert.ok(first.length > 0);

    // 10 minutes later -> deduplicated by 30m cooldown!
    const second = selectAlertableOpportunities(opps, cfg, 'hourly_poll', cooldown, nowHour + 600);
    assert.equal(second.length, 0);

    // 31 minutes later -> cooldown expired, eligible again
    const third = selectAlertableOpportunities(opps, cfg, 'hourly_poll', cooldown, nowHour + 1860);
    assert.ok(third.length > 0);

    db.close();
  });
});
