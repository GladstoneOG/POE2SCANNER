import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { ITEM_IDS, type HourlySnapshotRow, type WsServerMessage } from '@poe2-scanner/shared';
import { ScannerDb } from '../db/database.js';
import { ScannerService } from '../state/scannerService.js';
import { createServerApp } from './app.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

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
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('Timed out waiting for expected WebSocket message');
}

describe('Phase 2 REST API, WebSocket Broadcasts, Claims & Static Web Serving', () => {
  it('verifies OCR push -> hybrid re-solve -> WS broadcast, SQLite charts, config updates, claims sync across 2 clients, and static dashboard serving', async () => {
    const db = new ScannerDb(':memory:');
    const nowSec = Math.floor(Date.now() / 1000);
    const nowHour = Math.floor(nowSec / 3600) * 3600 - 3600;

    // Seed 6 hours of baseline market data
    const rows: HourlySnapshotRow[] = [];
    for (let h = 0; h < 6; h++) {
      const ts = nowHour - h * 3600;
      rows.push(
        makeRow(ts, ITEM_IDS.DIVINE, ITEM_IDS.CHAOS, 500, 25000), // 1 Div = 50 Chaos
        makeRow(ts, ITEM_IDS.CHAOS, ITEM_IDS.EXALTED, 5000, 50000), // 1 Chaos = 10 Ex
        makeRow(ts, ITEM_IDS.EXALTED, ITEM_IDS.DIVINE, 50000, 100), // 500 Ex = 1 Div
      );
    }
    db.insertSnapshotRows(rows);
    const { token } = db.addClient('Alex');

    const service = new ScannerService(db);
    const webDistPath = path.resolve(__dirname, '../../../web/dist');
    const { app } = await createServerApp({ service, webDistPath });

    const addr = await app.listen({ host: '127.0.0.1', port: 0 });
    const port = new URL(addr).port;
    const baseHttp = `http://127.0.0.1:${port}`;
    const baseWs = `ws://127.0.0.1:${port}/ws`;

    // Connect two simulated browser tabs simultaneously
    const tab1 = await connectWs(baseWs);
    const tab2 = await connectWs(baseWs);

    try {
      // Both tabs receive initial snapshot over WS
      await waitForMessage(tab1.messages, (m) => m.type === 'snapshot');
      await waitForMessage(tab2.messages, (m) => m.type === 'snapshot');

      // 1. Static React dashboard served on single port
      const htmlRes = await fetch(`${baseHttp}/`);
      assert.equal(htmlRes.status, 200);
      const htmlText = await htmlRes.text();
      assert.ok(htmlText.includes('PoE 2 Exchange Scanner'));

      // 2. Tailscale identity detection
      const tsMeRes = await fetch(`${baseHttp}/api/me`, {
        headers: { 'Tailscale-User-Name': 'Alex', 'Tailscale-User-Login': 'alex@tailnet' },
      });
      const tsMe = (await tsMeRes.json()) as { identity: { name: string; source: string } };
      assert.equal(tsMe.identity.source, 'tailscale');
      assert.equal(tsMe.identity.name, 'Alex');

      // 3. History endpoint loads directly from SQLite
      const histRes = await fetch(
        `${baseHttp}/api/history/${encodeURIComponent(ITEM_IDS.DIVINE)}/${encodeURIComponent(ITEM_IDS.CHAOS)}?range=7d`,
      );
      assert.equal(histRes.status, 200);
      const hist = (await histRes.json()) as { points: Array<{ vwap_ratio: number }> };
      assert.equal(hist.points.length, 6);
      assert.equal(hist.points[0].vwap_ratio, 50);

      // 4. OCR push requires valid Bearer token
      const unauthRes = await fetch(`${baseHttp}/api/ocr/push`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          league: 'Standard',
          have_id: ITEM_IDS.DIVINE,
          want_id: ITEM_IDS.CHAOS,
          tiers: [{ ratio_left: 1, ratio_right: 56, stock_available: 600 }],
        }),
      });
      assert.equal(unauthRes.status, 401);

      // 5. Valid OCR push triggers instant hybrid re-solve & broadcasts over WS to BOTH tabs
      const pushRes = await fetch(`${baseHttp}/api/ocr/push`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          league: 'Standard',
          have_id: ITEM_IDS.DIVINE,
          want_id: ITEM_IDS.CHAOS,
          tiers: [
            { ratio_left: 1, ratio_right: 56, stock_available: 600 },
            { ratio_left: 1, ratio_right: 55, stock_available: 1200 },
          ],
          captured_at: nowSec,
        }),
      });
      assert.equal(pushRes.status, 200);
      const pushBody = (await pushRes.json()) as { accepted: boolean; solve_ms: number };
      assert.equal(pushBody.accepted, true);
      assert.ok(pushBody.solve_ms < 250);

      const wsUpdate1 = await waitForMessage(
        tab1.messages,
        (m) => m.type === 'opportunities_updated' && m.payload.reason === 'ocr_push',
      );
      const wsUpdate2 = await waitForMessage(
        tab2.messages,
        (m) => m.type === 'opportunities_updated' && m.payload.reason === 'ocr_push',
      );
      assert.equal(wsUpdate1.type, 'opportunities_updated');
      assert.equal(wsUpdate2.type, 'opportunities_updated');

      const liveOpp = wsUpdate1.payload.result.opportunities.find((o) => o.has_live_override);
      assert.ok(liveOpp, 'Expected live-overridden opportunity in WS broadcast');

      // 6. Claim flip syncs across both tabs over WebSocket
      const claimRes = await fetch(`${baseHttp}/api/claims/toggle`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Scanner-User': 'Alex',
        },
        body: JSON.stringify({ opportunity_id: liveOpp.id }),
      });
      assert.equal(claimRes.status, 200);

      const claimSyncTab2 = await waitForMessage(
        tab2.messages,
        (m) => m.type === 'claims_updated' && m.payload.claims.some((c) => c.opportunity_id === liveOpp.id),
      );
      assert.equal(claimSyncTab2.type, 'claims_updated');
      assert.equal(claimSyncTab2.payload.claims[0].claimed_by, 'Alex');

      // 7. Settings change triggers immediate re-solve + WS broadcast
      const cfgRes = await fetch(`${baseHttp}/api/config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'X-Scanner-User': 'Alex' },
        body: JSON.stringify({ budget_div: 25, gold_efficiency_enabled: true }),
      });
      assert.equal(cfgRes.status, 200);

      const cfgWsTab2 = await waitForMessage(
        tab2.messages,
        (m) => m.type === 'config_updated' && m.payload.config.budget_div === 25,
      );
      assert.equal(cfgWsTab2.type, 'config_updated');
      assert.equal(cfgWsTab2.payload.config.gold_efficiency_enabled, true);

      await waitForMessage(
        tab2.messages,
        (m) => m.type === 'opportunities_updated' && m.payload.reason === 'config_updated',
      );
    } finally {
      tab1.ws.close();
      tab2.ws.close();
      await app.close();
      db.close();
    }
  });
});
