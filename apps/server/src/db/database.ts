import Database from 'better-sqlite3';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_SCANNER_CONFIG,
  type ClientInfo,
  type FlipClaim,
  type GggMarketEntry,
  type HistoryPoint,
  type HourlySnapshotRow,
  type LeagueInfo,
  type LeagueStatus,
  type LiveOrderBook,
  type OrderBookTier,
  type ScannerConfig,
} from '@poe2-scanner/shared';
import { parseGggMarketEntry } from '../poller/parser.js';

function sha256(input: string): string {
  return crypto.createHash('sha256').update(input).digest('hex');
}

export class ScannerDb {
  public readonly db: Database.Database;

  constructor(dbPath: string) {
    if (dbPath !== ':memory:') {
      const dir = path.dirname(path.resolve(dbPath));
      fs.mkdirSync(dir, { recursive: true });
    }
    this.db = new Database(dbPath);
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('synchronous = NORMAL');
    this.db.pragma('foreign_keys = ON');
    this.migrate();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS hourly_snapshots (
        hour_ts INTEGER NOT NULL,
        league TEXT NOT NULL,
        item_a TEXT NOT NULL,
        item_b TEXT NOT NULL,
        volume_a REAL NOT NULL,
        volume_b REAL NOT NULL,
        lowest_stock_a REAL NOT NULL DEFAULT 0,
        lowest_stock_b REAL NOT NULL DEFAULT 0,
        highest_stock_a REAL NOT NULL DEFAULT 0,
        highest_stock_b REAL NOT NULL DEFAULT 0,
        lowest_ratio_a REAL NOT NULL DEFAULT 0,
        lowest_ratio_b REAL NOT NULL DEFAULT 0,
        highest_ratio_a REAL NOT NULL DEFAULT 0,
        highest_ratio_b REAL NOT NULL DEFAULT 0,
        PRIMARY KEY (hour_ts, league, item_a, item_b)
      );

      CREATE INDEX IF NOT EXISTS idx_snapshots_league_hour
        ON hourly_snapshots (league, hour_ts);

      CREATE INDEX IF NOT EXISTS idx_snapshots_pair
        ON hourly_snapshots (league, item_a, item_b, hour_ts);

      CREATE INDEX IF NOT EXISTS idx_snapshots_pair_rev
        ON hourly_snapshots (league, item_b, item_a, hour_ts);

      CREATE TABLE IF NOT EXISTS live_order_books (
        league TEXT NOT NULL,
        have_id TEXT NOT NULL,
        want_id TEXT NOT NULL,
        tiers_json TEXT NOT NULL,
        best_ratio REAL NOT NULL,
        total_visible_stock REAL NOT NULL,
        captured_at INTEGER NOT NULL,
        submitted_by TEXT NOT NULL,
        quarantined INTEGER NOT NULL DEFAULT 0,
        quarantine_reason TEXT,
        PRIMARY KEY (league, have_id, want_id)
      );

      CREATE TABLE IF NOT EXISTS config (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS clients (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        client_name TEXT NOT NULL UNIQUE,
        token_hash TEXT NOT NULL UNIQUE,
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL,
        last_seen_at INTEGER
      );

      CREATE TABLE IF NOT EXISTS flip_claims (
        opportunity_id TEXT PRIMARY KEY,
        claimed_by TEXT NOT NULL,
        claimed_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS poller_state (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);
  }

  public close(): void {
    this.db.close();
  }

  // --------------------------------------------------------------------------
  // Hourly Snapshots
  // --------------------------------------------------------------------------

  public insertHourlyMarkets(hourTs: number, markets: GggMarketEntry[]): number {
    const stmt = this.db.prepare(`
      INSERT INTO hourly_snapshots (
        hour_ts, league, item_a, item_b,
        volume_a, volume_b,
        lowest_stock_a, lowest_stock_b,
        highest_stock_a, highest_stock_b,
        lowest_ratio_a, lowest_ratio_b,
        highest_ratio_a, highest_ratio_b
      ) VALUES (
        @hour_ts, @league, @item_a, @item_b,
        @volume_a, @volume_b,
        @lowest_stock_a, @lowest_stock_b,
        @highest_stock_a, @highest_stock_b,
        @lowest_ratio_a, @lowest_ratio_b,
        @highest_ratio_a, @highest_ratio_b
      )
      ON CONFLICT (hour_ts, league, item_a, item_b) DO UPDATE SET
        volume_a = excluded.volume_a,
        volume_b = excluded.volume_b,
        lowest_stock_a = excluded.lowest_stock_a,
        lowest_stock_b = excluded.lowest_stock_b,
        highest_stock_a = excluded.highest_stock_a,
        highest_stock_b = excluded.highest_stock_b,
        lowest_ratio_a = excluded.lowest_ratio_a,
        lowest_ratio_b = excluded.lowest_ratio_b,
        highest_ratio_a = excluded.highest_ratio_a,
        highest_ratio_b = excluded.highest_ratio_b
    `);

    const tx = this.db.transaction((rows: GggMarketEntry[]) => {
      let inserted = 0;
      for (const m of rows) {
        const parsed = parseGggMarketEntry(m, hourTs);
        if (!parsed) continue;
        stmt.run(parsed);
        inserted++;
      }
      return inserted;
    });

    return tx(markets);
  }

  public insertSnapshotRows(rows: HourlySnapshotRow[]): void {
    const stmt = this.db.prepare(`
      INSERT OR REPLACE INTO hourly_snapshots (
        hour_ts, league, item_a, item_b,
        volume_a, volume_b,
        lowest_stock_a, lowest_stock_b,
        highest_stock_a, highest_stock_b,
        lowest_ratio_a, lowest_ratio_b,
        highest_ratio_a, highest_ratio_b
      ) VALUES (
        @hour_ts, @league, @item_a, @item_b,
        @volume_a, @volume_b,
        @lowest_stock_a, @lowest_stock_b,
        @highest_stock_a, @highest_stock_b,
        @lowest_ratio_a, @lowest_ratio_b,
        @highest_ratio_a, @highest_ratio_b
      )
    `);
    const tx = this.db.transaction((items: HourlySnapshotRow[]) => {
      for (const r of items) stmt.run(r);
    });
    tx(rows);
  }

  public hasHourSnapshot(hourTs: number): boolean {
    const row = this.db
      .prepare('SELECT 1 as ok FROM hourly_snapshots WHERE hour_ts = ? LIMIT 1')
      .get(hourTs) as { ok: number } | undefined;
    return Boolean(row);
  }

  public pruneOldSnapshots(retentionDays = 30): number {
    const cutoff = Math.floor(Date.now() / 1000) - retentionDays * 86400;
    const res = this.db.prepare('DELETE FROM hourly_snapshots WHERE hour_ts < ?').run(cutoff);
    return res.changes;
  }

  public getLeaguesSummary(
    officialActiveLeagues: string[] = [],
    includePrivate = false,
  ): LeagueInfo[] {
    const globalLatest = this.db
      .prepare('SELECT MAX(hour_ts) as ts FROM hourly_snapshots')
      .get() as { ts: number | null };

    const rows = this.db
      .prepare(
        `SELECT s.league, MAX(s.hour_ts) as latest_hour_ts,
                (SELECT COUNT(*) FROM hourly_snapshots s2
                 WHERE s2.league = s.league AND s2.hour_ts = MAX(s.hour_ts)) as market_count
         FROM hourly_snapshots s
         GROUP BY s.league`,
      )
      .all() as Array<{ league: string; latest_hour_ts: number; market_count: number }>;

    const officialSet = new Set(officialActiveLeagues);
    const isPrivate = (name: string) => /\(PL\d+\)\s*$/i.test(name);
    const isHardcore = (name: string) => name === 'Hardcore' || /^HC\s/i.test(name);

    const map = new Map<string, LeagueInfo>();

    for (const r of rows) {
      const priv = isPrivate(r.league);
      if (priv && !includePrivate) continue;
      const isRecent =
        globalLatest.ts !== null && globalLatest.ts - r.latest_hour_ts <= 6 * 3600;

      let status: LeagueStatus;
      if (priv) {
        status = 'private';
      } else if (officialSet.size > 0) {
        status = officialSet.has(r.league) ? 'active' : 'past';
      } else {
        status = isRecent ? 'active' : 'past';
      }

      map.set(r.league, {
        name: r.league,
        status,
        is_hardcore: isHardcore(r.league),
        market_count: r.market_count,
        latest_hour_ts: r.latest_hour_ts,
      });
    }

    // Ensure every officially active GGG league appears even if 0 trades yet
    for (const name of officialActiveLeagues) {
      if (!map.has(name) && !isPrivate(name)) {
        map.set(name, {
          name,
          status: 'active',
          is_hardcore: isHardcore(name),
          market_count: 0,
          latest_hour_ts: null,
        });
      }
    }

    const orderRank: Record<LeagueStatus, number> = { active: 0, past: 1, private: 2 };
    return Array.from(map.values()).sort((a, b) => {
      if (orderRank[a.status] !== orderRank[b.status]) {
        return orderRank[a.status] - orderRank[b.status];
      }
      if (a.status === 'active') {
        if (b.market_count !== a.market_count) return b.market_count - a.market_count;
        if (a.is_hardcore !== b.is_hardcore) return a.is_hardcore ? 1 : -1;
      }
      if ((b.latest_hour_ts ?? 0) !== (a.latest_hour_ts ?? 0)) {
        return (b.latest_hour_ts ?? 0) - (a.latest_hour_ts ?? 0);
      }
      return b.market_count - a.market_count || a.name.localeCompare(b.name);
    });
  }

  public getAvailableLeagues(officialActiveLeagues: string[] = []): string[] {
    return this.getLeaguesSummary(officialActiveLeagues)
      .filter((l) => l.status !== 'private')
      .map((l) => l.name);
  }

  public resolveLeague(configuredLeague: string, officialActiveLeagues: string[] = []): string {
    const summary = this.getLeaguesSummary(officialActiveLeagues);
    const allNames = new Set(summary.map((l) => l.name));
    if (configuredLeague && configuredLeague !== 'auto' && allNames.has(configuredLeague)) {
      return configuredLeague;
    }
    // Prefer highest-volume ACTIVE non-private league with markets
    const bestActive = summary.find((l) => l.status === 'active' && l.market_count > 0);
    if (bestActive) return bestActive.name;
    const anyNonPrivate = summary.find((l) => l.status !== 'private');
    if (anyNonPrivate) return anyNonPrivate.name;
    return summary[0]?.name ?? (configuredLeague === 'auto' ? 'Standard' : configuredLeague);
  }

  public getLatestHourTs(league: string): number | null {
    const row = this.db
      .prepare('SELECT MAX(hour_ts) as ts FROM hourly_snapshots WHERE league = ?')
      .get(league) as { ts: number | null };
    return row?.ts ?? null;
  }

  public getRecentHours(league: string, limit: number): number[] {
    const rows = this.db
      .prepare(
        `SELECT DISTINCT hour_ts FROM hourly_snapshots
         WHERE league = ?
         ORDER BY hour_ts DESC
         LIMIT ?`,
      )
      .all(league, limit) as Array<{ hour_ts: number }>;
    return rows.map((r) => r.hour_ts);
  }

  public getSnapshotsForHour(league: string, hourTs: number): HourlySnapshotRow[] {
    return this.db
      .prepare('SELECT * FROM hourly_snapshots WHERE league = ? AND hour_ts = ?')
      .all(league, hourTs) as HourlySnapshotRow[];
  }

  public getSnapshotsSince(league: string, sinceHourTs: number): HourlySnapshotRow[] {
    return this.db
      .prepare(
        `SELECT * FROM hourly_snapshots
         WHERE league = ? AND hour_ts >= ?
         ORDER BY hour_ts ASC`,
      )
      .all(league, sinceHourTs) as HourlySnapshotRow[];
  }

  public getDistinctItems(league: string): string[] {
    const rows = this.db
      .prepare(
        `SELECT DISTINCT item_a as id FROM hourly_snapshots WHERE league = ?
         UNION
         SELECT DISTINCT item_b as id FROM hourly_snapshots WHERE league = ?`,
      )
      .all(league, league) as Array<{ id: string }>;
    return rows.map((r) => r.id);
  }

  /**
   * Fetch full hourly history for a directed pair (have -> want) since `sinceHourTs`.
   */
  public getPairHistory(
    league: string,
    haveId: string,
    wantId: string,
    sinceHourTs: number,
    divPerUnitMap?: Map<string, number>,
  ): HistoryPoint[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM hourly_snapshots
         WHERE league = ?
           AND hour_ts >= ?
           AND ((item_a = ? AND item_b = ?) OR (item_a = ? AND item_b = ?))
         ORDER BY hour_ts ASC`,
      )
      .all(league, sinceHourTs, haveId, wantId, wantId, haveId) as HourlySnapshotRow[];

    const points: HistoryPoint[] = [];
    for (const r of rows) {
      const forward = r.item_a === haveId && r.item_b === wantId;
      const volHave = forward ? r.volume_a : r.volume_b;
      const volWant = forward ? r.volume_b : r.volume_a;
      if (volHave <= 0 || volWant <= 0) continue;

      const vwap = volWant / volHave;
      const lowHave = forward ? r.lowest_ratio_a : r.lowest_ratio_b;
      const lowWant = forward ? r.lowest_ratio_b : r.lowest_ratio_a;
      const highHave = forward ? r.highest_ratio_a : r.highest_ratio_b;
      const highWant = forward ? r.highest_ratio_b : r.highest_ratio_a;

      const candidates: number[] = [vwap];
      if (lowHave > 0 && lowWant > 0) candidates.push(lowWant / lowHave);
      if (highHave > 0 && highWant > 0) candidates.push(highWant / highHave);

      const minRatio = Math.min(...candidates);
      const maxRatio = Math.max(...candidates);
      const spreadPct = vwap > 0 ? ((maxRatio - minRatio) / vwap) * 100 : 0;

      const divHave = divPerUnitMap?.get(haveId);
      const divWant = divPerUnitMap?.get(wantId);
      let volumeDiv = 0;
      if (divHave && divHave > 0) volumeDiv = volHave * divHave;
      else if (divWant && divWant > 0) volumeDiv = volWant * divWant;

      points.push({
        hour_ts: r.hour_ts,
        vwap_ratio: vwap,
        min_ratio: minRatio,
        max_ratio: maxRatio,
        volume_have: volHave,
        volume_want: volWant,
        volume_div: volumeDiv,
        spread_pct: spreadPct,
      });
    }
    return points;
  }

  public getLatestHourlyVwap(league: string, haveId: string, wantId: string): number | null {
    const row = this.db
      .prepare(
        `SELECT * FROM hourly_snapshots
         WHERE league = ?
           AND ((item_a = ? AND item_b = ?) OR (item_a = ? AND item_b = ?))
           AND volume_a > 0 AND volume_b > 0
         ORDER BY hour_ts DESC
         LIMIT 1`,
      )
      .get(league, haveId, wantId, wantId, haveId) as HourlySnapshotRow | undefined;

    if (!row) return null;
    if (row.item_a === haveId && row.item_b === wantId) {
      return row.volume_b / row.volume_a;
    }
    return row.volume_a / row.volume_b;
  }

  // --------------------------------------------------------------------------
  // Live Order Books (Crowdsourced OCR Cache)
  // --------------------------------------------------------------------------

  public upsertLiveOrderBook(book: LiveOrderBook): { updated: boolean; book: LiveOrderBook } {
    const existing = this.db
      .prepare(
        `SELECT captured_at FROM live_order_books
         WHERE league = ? AND have_id = ? AND want_id = ?`,
      )
      .get(book.league, book.have_id, book.want_id) as { captured_at: number } | undefined;

    if (existing && book.captured_at < existing.captured_at) {
      const current = this.getLiveOrderBook(book.league, book.have_id, book.want_id)!;
      return { updated: false, book: current };
    }

    this.db
      .prepare(
        `INSERT INTO live_order_books (
           league, have_id, want_id, tiers_json, best_ratio,
           total_visible_stock, captured_at, submitted_by,
           quarantined, quarantine_reason
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (league, have_id, want_id) DO UPDATE SET
           tiers_json = excluded.tiers_json,
           best_ratio = excluded.best_ratio,
           total_visible_stock = excluded.total_visible_stock,
           captured_at = excluded.captured_at,
           submitted_by = excluded.submitted_by,
           quarantined = excluded.quarantined,
           quarantine_reason = excluded.quarantine_reason`,
      )
      .run(
        book.league,
        book.have_id,
        book.want_id,
        JSON.stringify(book.tiers),
        book.best_ratio,
        book.total_visible_stock,
        book.captured_at,
        book.submitted_by,
        book.quarantined ? 1 : 0,
        book.quarantine_reason ?? null,
      );

    return { updated: true, book };
  }

  public getLiveOrderBook(league: string, haveId: string, wantId: string): LiveOrderBook | null {
    const row = this.db
      .prepare(
        `SELECT * FROM live_order_books
         WHERE league = ? AND have_id = ? AND want_id = ?`,
      )
      .get(league, haveId, wantId) as Record<string, unknown> | undefined;

    return row ? this.mapLiveBookRow(row) : null;
  }

  public getLiveOrderBooks(league: string, includeQuarantined = false): LiveOrderBook[] {
    const sql = includeQuarantined
      ? 'SELECT * FROM live_order_books WHERE league = ? ORDER BY captured_at DESC'
      : 'SELECT * FROM live_order_books WHERE league = ? AND quarantined = 0 ORDER BY captured_at DESC';
    const rows = this.db.prepare(sql).all(league) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapLiveBookRow(r));
  }

  public deleteLiveOrderBook(league: string, haveId: string, wantId: string): boolean {
    const res = this.db
      .prepare('DELETE FROM live_order_books WHERE league = ? AND have_id = ? AND want_id = ?')
      .run(league, haveId, wantId);
    return res.changes > 0;
  }

  private mapLiveBookRow(row: Record<string, unknown>): LiveOrderBook {
    return {
      league: String(row.league),
      have_id: String(row.have_id),
      want_id: String(row.want_id),
      tiers: JSON.parse(String(row.tiers_json)) as OrderBookTier[],
      best_ratio: Number(row.best_ratio),
      total_visible_stock: Number(row.total_visible_stock),
      captured_at: Number(row.captured_at),
      submitted_by: String(row.submitted_by),
      quarantined: Boolean(row.quarantined),
      quarantine_reason: row.quarantine_reason ? String(row.quarantine_reason) : null,
    };
  }

  // --------------------------------------------------------------------------
  // Config
  // --------------------------------------------------------------------------

  public getConfig(): ScannerConfig {
    const rows = this.db.prepare('SELECT key, value_json FROM config').all() as Array<{
      key: string;
      value_json: string;
    }>;
    const merged: Record<string, unknown> = { ...DEFAULT_SCANNER_CONFIG };
    for (const row of rows) {
      try {
        merged[row.key] = JSON.parse(row.value_json);
      } catch {
        // ignore corrupted entry
      }
    }
    return merged as unknown as ScannerConfig;
  }

  public updateConfig(patch: Partial<ScannerConfig>): ScannerConfig {
    const now = Math.floor(Date.now() / 1000);
    const stmt = this.db.prepare(`
      INSERT INTO config (key, value_json, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT (key) DO UPDATE SET
        value_json = excluded.value_json,
        updated_at = excluded.updated_at
    `);

    const tx = this.db.transaction((entries: Array<[string, unknown]>) => {
      for (const [k, v] of entries) {
        if (v !== undefined) {
          stmt.run(k, JSON.stringify(v), now);
        }
      }
    });
    tx(Object.entries(patch));
    return this.getConfig();
  }

  // --------------------------------------------------------------------------
  // OCR Clients (Bearer Token Auth)
  // --------------------------------------------------------------------------

  public addClient(clientName: string): { client: ClientInfo; token: string } {
    const rawToken = `poe2_${crypto.randomBytes(24).toString('hex')}`;
    const tokenHash = sha256(rawToken);
    const now = Math.floor(Date.now() / 1000);

    const res = this.db
      .prepare(
        `INSERT INTO clients (client_name, token_hash, enabled, created_at)
         VALUES (?, ?, 1, ?)`,
      )
      .run(clientName, tokenHash, now);

    return {
      token: rawToken,
      client: {
        id: Number(res.lastInsertRowid),
        client_name: clientName,
        enabled: true,
        created_at: now,
        last_seen_at: null,
      },
    };
  }

  public authenticateClient(rawToken: string): ClientInfo | null {
    const tokenHash = sha256(rawToken);
    const row = this.db
      .prepare('SELECT * FROM clients WHERE token_hash = ? AND enabled = 1')
      .get(tokenHash) as Record<string, unknown> | undefined;

    if (!row) return null;
    const now = Math.floor(Date.now() / 1000);
    this.db.prepare('UPDATE clients SET last_seen_at = ? WHERE id = ?').run(now, row.id);

    return {
      id: Number(row.id),
      client_name: String(row.client_name),
      enabled: true,
      created_at: Number(row.created_at),
      last_seen_at: now,
    };
  }

  public listClients(): ClientInfo[] {
    const rows = this.db
      .prepare('SELECT id, client_name, enabled, created_at, last_seen_at FROM clients ORDER BY id ASC')
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: Number(r.id),
      client_name: String(r.client_name),
      enabled: Boolean(r.enabled),
      created_at: Number(r.created_at),
      last_seen_at: r.last_seen_at != null ? Number(r.last_seen_at) : null,
    }));
  }

  public setClientEnabled(id: number, enabled: boolean): boolean {
    const res = this.db
      .prepare('UPDATE clients SET enabled = ? WHERE id = ?')
      .run(enabled ? 1 : 0, id);
    return res.changes > 0;
  }

  // --------------------------------------------------------------------------
  // Flip Claims (15-min auto-expiring locks)
  // --------------------------------------------------------------------------

  public getActiveClaims(nowSec = Math.floor(Date.now() / 1000)): FlipClaim[] {
    this.db.prepare('DELETE FROM flip_claims WHERE expires_at <= ?').run(nowSec);
    return this.db
      .prepare('SELECT opportunity_id, claimed_by, claimed_at, expires_at FROM flip_claims')
      .all() as FlipClaim[];
  }

  public toggleClaim(
    opportunityId: string,
    userName: string,
    ttlSeconds = 900,
    nowSec = Math.floor(Date.now() / 1000),
  ): { claimed: boolean; claim: FlipClaim | null; claims: FlipClaim[] } {
    this.db.prepare('DELETE FROM flip_claims WHERE expires_at <= ?').run(nowSec);

    const existing = this.db
      .prepare('SELECT * FROM flip_claims WHERE opportunity_id = ?')
      .get(opportunityId) as FlipClaim | undefined;

    if (existing && existing.claimed_by === userName) {
      this.db.prepare('DELETE FROM flip_claims WHERE opportunity_id = ?').run(opportunityId);
      return { claimed: false, claim: null, claims: this.getActiveClaims(nowSec) };
    }

    const claim: FlipClaim = {
      opportunity_id: opportunityId,
      claimed_by: userName,
      claimed_at: nowSec,
      expires_at: nowSec + ttlSeconds,
    };

    this.db
      .prepare(
        `INSERT INTO flip_claims (opportunity_id, claimed_by, claimed_at, expires_at)
         VALUES (@opportunity_id, @claimed_by, @claimed_at, @expires_at)
         ON CONFLICT (opportunity_id) DO UPDATE SET
           claimed_by = excluded.claimed_by,
           claimed_at = excluded.claimed_at,
           expires_at = excluded.expires_at`,
      )
      .run(claim);

    return { claimed: true, claim, claims: this.getActiveClaims(nowSec) };
  }

  // --------------------------------------------------------------------------
  // Poller State
  // --------------------------------------------------------------------------

  public getPollerState(key: string): string | null {
    const row = this.db
      .prepare('SELECT value FROM poller_state WHERE key = ?')
      .get(key) as { value: string } | undefined;
    return row?.value ?? null;
  }

  public setPollerState(key: string, value: string): void {
    this.db
      .prepare(
        `INSERT INTO poller_state (key, value) VALUES (?, ?)
         ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
      )
      .run(key, value);
  }
}
