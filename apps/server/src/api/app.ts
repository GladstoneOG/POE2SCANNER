import Fastify, { type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import fastifyStatic from '@fastify/static';
import fs from 'node:fs';
import path from 'node:path';
import { WebSocketServer, WebSocket } from 'ws';
import {
  getItemMetadata,
  parsePoe2ClipboardItem,
  resolveModPoolForBase,
  type CraftingSolveRequest,
  type LiveBookPushPayload,
  type ScannerConfig,
  type WsServerMessage,
} from '@poe2-scanner/shared';
import type { ScannerService } from '../state/scannerService.js';
import { getFreshnessTtlSeconds } from '../engine/solver.js';
import { resolveUserIdentity } from './identity.js';
import { loadCraftingDb } from '../crafting/db.js';
import { getLiveCraftingMarketRates } from '../crafting/pricing.js';
import { solveCraftingRequest } from '../crafting/planner.js';

export interface CreateAppOptions {
  service: ScannerService;
  webDistPath?: string;
  devFallbackPasscode?: string;
  logger?: boolean;
}

export async function createServerApp(opts: CreateAppOptions): Promise<{
  app: FastifyInstance;
  wss: WebSocketServer;
  broadcast: (msg: WsServerMessage) => void;
}> {
  const { service, webDistPath, devFallbackPasscode } = opts;

  const app = Fastify({
    logger: opts.logger ?? false,
  });

  await app.register(cors, {
    origin: true,
    credentials: true,
  });

  // Optional dev fallback passcode check when Tailscale headers aren't present
  const checkWriteAccess = (
    req: Parameters<typeof resolveUserIdentity>[0],
  ): { ok: true; user: ReturnType<typeof resolveUserIdentity> } | { ok: false; error: string } => {
    const user = resolveUserIdentity(req);
    if (user.source === 'tailscale' || !devFallbackPasscode) {
      return { ok: true, user };
    }
    const provided = String(req.headers['x-scanner-passcode'] ?? '');
    if (provided !== devFallbackPasscode) {
      return { ok: false, error: 'Invalid local dev passcode' };
    }
    return { ok: true, user };
  };

  // --------------------------------------------------------------------------
  // Health & Identity
  // --------------------------------------------------------------------------

  app.get('/api/health', async () => {
    const stats = service.getLatestResult().stats;
    return {
      status: 'ok',
      league: stats.league,
      latest_hour_ts: stats.latest_hour_ts,
      opportunities: service.getLatestResult().opportunities.length,
      active_live_books: stats.active_live_books,
      solve_ms: stats.solve_ms,
      poller: service.getPollerStatus(),
    };
  });

  app.get('/api/me', async (req) => {
    return {
      identity: resolveUserIdentity(req),
      passcode_required: Boolean(devFallbackPasscode),
    };
  });

  // --------------------------------------------------------------------------
  // Opportunities & Manual Re-Solve
  // --------------------------------------------------------------------------

  app.get('/api/opportunities', async () => {
    return {
      result: service.getLatestResult(),
      config: service.getConfig(),
      live_books: service.getLiveBooks(true),
      claims: service.getActiveClaims(),
      available_leagues: service.getAvailableLeagues(),
      leagues: service.getLeaguesSummary(),
      poller: service.getPollerStatus(),
    };
  });

  app.get('/api/leagues', async () => {
    return {
      resolved_league: service.getResolvedLeague(),
      leagues: service.getLeaguesSummary(),
    };
  });

  app.post('/api/scan', async (req, reply) => {
    const access = checkWriteAccess(req);
    if (!access.ok) return reply.code(403).send({ error: access.error });
    const result = service.recompute('manual_scan', access.user.name);
    return { result };
  });

  // --------------------------------------------------------------------------
  // Historical SQLite Price + Volume Charts
  // --------------------------------------------------------------------------

  const parseRangeHours = (range?: string): number => {
    if (!range) return 168;
    const r = range.toLowerCase();
    if (r === '24h') return 24;
    if (r === '7d') return 168;
    if (r === '30d') return 720;
    const parsed = Number(r);
    return Number.isFinite(parsed) && parsed > 0 ? Math.min(720, Math.floor(parsed)) : 168;
  };

  app.get<{
    Params: { haveId: string; wantId: string };
    Querystring: { range?: string; league?: string };
  }>('/api/history/:haveId/:wantId', async (req) => {
    const haveId = decodeURIComponent(req.params.haveId);
    const wantId = decodeURIComponent(req.params.wantId);
    const rangeHours = parseRangeHours(req.query.range);
    return service.getPairHistory(haveId, wantId, rangeHours, req.query.league);
  });

  app.get<{
    Querystring: { have?: string; want?: string; range?: string; league?: string };
  }>('/api/history', async (req, reply) => {
    if (!req.query.have || !req.query.want) {
      return reply.code(400).send({ error: 'Missing required query params: have, want' });
    }
    const rangeHours = parseRangeHours(req.query.range);
    return service.getPairHistory(req.query.have, req.query.want, rangeHours, req.query.league);
  });

  // --------------------------------------------------------------------------
  // Crowdsourced Live OCR Order Books
  // --------------------------------------------------------------------------

  app.post<{ Body: LiveBookPushPayload }>('/api/ocr/push', async (req, reply) => {
    const authHeader = String(req.headers.authorization ?? '');
    const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
    if (!match) {
      return reply.code(401).send({ error: 'Missing Authorization: Bearer <token> header' });
    }

    const client = service.db.authenticateClient(match[1].trim());
    if (!client) {
      return reply.code(401).send({ error: 'Invalid or disabled client token' });
    }

    const body = req.body;
    if (!body || !body.have_id || !body.want_id || !Array.isArray(body.tiers) || body.tiers.length === 0) {
      return reply.code(400).send({
        error: 'Body must include have_id, want_id, and non-empty tiers[]',
      });
    }

    try {
      const outcome = service.pushLiveOrderBook(body, client.client_name);
      return reply.code(outcome.quarantined ? 202 : 200).send(outcome);
    } catch (err) {
      return reply.code(400).send({
        error: err instanceof Error ? err.message : 'Invalid order book payload',
      });
    }
  });

  app.get<{ Querystring: { includeQuarantined?: string; league?: string } }>(
    '/api/ocr/books',
    async (req) => {
      const includeQ = req.query.includeQuarantined !== 'false';
      const config = service.getConfig();
      const league = req.query.league || service.getResolvedLeague();
      const nowSec = Math.floor(Date.now() / 1000);

      const books = service.db.getLiveOrderBooks(league, includeQ).map((b) => {
        const ttlSec = getFreshnessTtlSeconds(b.have_id, b.want_id, config);
        const ageSec = Math.max(0, nowSec - b.captured_at);
        return {
          ...b,
          have_name: getItemMetadata(b.have_id).name,
          want_name: getItemMetadata(b.want_id).name,
          ttl_seconds: ttlSec,
          age_seconds: ageSec,
          remaining_seconds: Math.max(0, ttlSec - ageSec),
          is_fresh: !b.quarantined && ageSec <= ttlSec,
        };
      });

      return { league, books };
    },
  );

  app.post<{ Body: { league?: string; have_id: string; want_id: string } }>(
    '/api/ocr/reject',
    async (req, reply) => {
      const access = checkWriteAccess(req);
      if (!access.ok) return reply.code(403).send({ error: access.error });
      if (!req.body?.have_id || !req.body?.want_id) {
        return reply.code(400).send({ error: 'Missing have_id or want_id' });
      }
      const outcome = service.rejectLiveOrderBook(
        req.body.have_id,
        req.body.want_id,
        req.body.league,
        access.user.name,
      );
      return outcome;
    },
  );

  // --------------------------------------------------------------------------
  // Flip Claims (15-min auto-expiring locks)
  // --------------------------------------------------------------------------

  app.get('/api/claims', async () => {
    return { claims: service.getActiveClaims() };
  });

  app.post<{ Body: { opportunity_id: string; user_name?: string } }>(
    '/api/claims/toggle',
    async (req, reply) => {
      const access = checkWriteAccess(req);
      if (!access.ok) return reply.code(403).send({ error: access.error });
      if (!req.body?.opportunity_id) {
        return reply.code(400).send({ error: 'Missing opportunity_id' });
      }
      const claimer =
        access.user.source === 'tailscale'
          ? access.user.name
          : req.body.user_name?.trim() || access.user.name;

      return service.toggleClaim(req.body.opportunity_id, claimer);
    },
  );

  // --------------------------------------------------------------------------
  // Config
  // --------------------------------------------------------------------------

  app.get('/api/config', async () => {
    return {
      config: service.getConfig(),
      available_leagues: service.getAvailableLeagues(),
      leagues: service.getLeaguesSummary(),
    };
  });

  app.put<{ Body: Partial<ScannerConfig> }>('/api/config', async (req, reply) => {
    const access = checkWriteAccess(req);
    if (!access.ok) return reply.code(403).send({ error: access.error });
    const patch = req.body ?? {};
    const outcome = service.updateConfig(patch, access.user.name);
    return outcome;
  });

  // --------------------------------------------------------------------------
  // OCR Clients Management
  // --------------------------------------------------------------------------

  app.get('/api/clients', async () => {
    return { clients: service.db.listClients() };
  });

  app.post<{ Body: { client_name: string } }>('/api/clients', async (req, reply) => {
    const access = checkWriteAccess(req);
    if (!access.ok) return reply.code(403).send({ error: access.error });
    const name = req.body?.client_name?.trim();
    if (!name) return reply.code(400).send({ error: 'client_name is required' });
    try {
      const created = service.db.addClient(name);
      return reply.code(201).send(created);
    } catch (err) {
      return reply.code(409).send({
        error: err instanceof Error ? err.message : 'Client name already exists',
      });
    }
  });

  app.patch<{ Params: { id: string }; Body: { enabled: boolean } }>(
    '/api/clients/:id',
    async (req, reply) => {
      const access = checkWriteAccess(req);
      if (!access.ok) return reply.code(403).send({ error: access.error });
      const id = Number(req.params.id);
      if (!Number.isFinite(id)) return reply.code(400).send({ error: 'Invalid client id' });
      const ok = service.db.setClientEnabled(id, Boolean(req.body?.enabled));
      if (!ok) return reply.code(404).send({ error: 'Client not found' });
      return { clients: service.db.listClients() };
    },
  );

  // --------------------------------------------------------------------------
  // Known & Observed Items
  // --------------------------------------------------------------------------

  app.get('/api/items', async () => {
    const league = service.getResolvedLeague();
    const ids = service.db.getDistinctItems(league);
    const items = ids.map((id) => getItemMetadata(id)).sort((a, b) => a.name.localeCompare(b.name));
    return { league, items };
  });

  // --------------------------------------------------------------------------
  // PoE 2 Step-by-Step Crafting Guide & Strategy Optimizer
  // --------------------------------------------------------------------------

  app.get('/api/crafting/catalog', async (_req, reply) => {
    try {
      const { db } = loadCraftingDb();
      return {
        version: db.version,
        league: service.getResolvedLeague(),
        dataLeague: db.league,
        syncedAt: db.syncedAt,
        weightModelNote: db.weightModelNote,
        itemClasses: db.itemClasses,
        baseItems: db.baseItems,
      };
    } catch (err) {
      return reply.code(503).send({
        error: err instanceof Error ? err.message : 'Crafting database unavailable',
      });
    }
  });

  app.get<{ Querystring: { baseId?: string; ilvl?: string } }>(
    '/api/crafting/mods',
    async (req, reply) => {
      const baseId = req.query.baseId?.trim();
      if (!baseId) {
        return reply.code(400).send({ error: 'Missing required baseId query parameter' });
      }
      const { db, baseById } = loadCraftingDb();
      const baseItem = baseById.get(baseId);
      if (!baseItem) {
        return reply.code(404).send({ error: `Base item not found: ${baseId}` });
      }
      const rawIlvl = Number(req.query.ilvl ?? 82);
      const itemLevel = Number.isFinite(rawIlvl) ? Math.max(1, Math.min(100, Math.floor(rawIlvl))) : 82;
      const mods = resolveModPoolForBase(db, baseItem, itemLevel);
      return {
        baseItem,
        itemLevel,
        mods,
      };
    },
  );

  app.get('/api/crafting/prices', async (_req, reply) => {
    try {
      return getLiveCraftingMarketRates(service);
    } catch (err) {
      return reply.code(503).send({
        error: err instanceof Error ? err.message : 'Unable to load crafting prices',
      });
    }
  });

  app.post<{ Body: { text?: string } }>('/api/crafting/parse-item', async (req, reply) => {
    const text = String(req.body?.text ?? '');
    if (!text.trim()) {
      return reply.code(400).send({ error: 'Clipboard item text is required' });
    }
    const { db } = loadCraftingDb();
    return parsePoe2ClipboardItem(text, db);
  });

  app.post<{ Body: CraftingSolveRequest }>('/api/crafting/solve', async (req, reply) => {
    try {
      const body = req.body;
      if (!body || !body.baseItemId) {
        return reply.code(400).send({ error: 'baseItemId and targets are required' });
      }
      return solveCraftingRequest(service, body);
    } catch (err) {
      return reply.code(400).send({
        error: err instanceof Error ? err.message : 'Failed to solve crafting strategy',
      });
    }
  });

  // --------------------------------------------------------------------------
  // Serve Built React Dashboard (Single-Port Tailscale Monolith)
  // --------------------------------------------------------------------------

  if (webDistPath && fs.existsSync(webDistPath)) {
    await app.register(fastifyStatic, {
      root: path.resolve(webDistPath),
      prefix: '/',
    });

    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api') || req.url.startsWith('/ws')) {
        return reply.code(404).send({ error: 'Not found' });
      }
      return reply.sendFile('index.html');
    });
  }

  // --------------------------------------------------------------------------
  // WebSocket Broadcast Hub (/ws)
  // --------------------------------------------------------------------------

  const wss = new WebSocketServer({ noServer: true });

  const broadcast = (msg: WsServerMessage) => {
    const data = JSON.stringify(msg);
    for (const client of wss.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(data);
      }
    }
  };

  app.server.on('upgrade', (request, socket, head) => {
    const urlPath = (request.url ?? '').split('?')[0];
    if (urlPath !== '/ws') {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit('connection', ws, request);
    });
  });

  wss.on('connection', (ws) => {
    const snapshot: WsServerMessage = {
      type: 'snapshot',
      payload: {
        result: service.getLatestResult(),
        config: service.getConfig(),
        live_books: service.getLiveBooks(true),
        claims: service.getActiveClaims(),
        available_leagues: service.getAvailableLeagues(),
        leagues: service.getLeaguesSummary(),
        poller: service.getPollerStatus(),
      },
    };
    ws.send(JSON.stringify(snapshot));

    ws.on('message', (raw) => {
      try {
        const parsed = JSON.parse(String(raw)) as { type?: string };
        if (parsed.type === 'ping') {
          ws.send(JSON.stringify({ type: 'pong', payload: { ts: Date.now() } }));
        }
      } catch {
        // ignore malformed frames
      }
    });
  });

  service.on('opportunities_updated', (payload) => {
    broadcast({ type: 'opportunities_updated', payload });
  });
  service.on('config_updated', (payload) => {
    broadcast({ type: 'config_updated', payload });
  });
  service.on('claims_updated', (payload) => {
    broadcast({ type: 'claims_updated', payload });
  });
  service.on('book_pushed', (payload) => {
    broadcast({ type: 'book_pushed', payload });
  });
  service.on('poller_updated', (payload) => {
    broadcast({ type: 'poller_updated', payload });
  });

  app.addHook('onClose', async () => {
    for (const c of wss.clients) c.terminate();
    wss.close();
  });

  return { app, wss, broadcast };
}
