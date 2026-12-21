import type { GggExchangeResponse, PollerStatus } from '@poe2-scanner/shared';
import type { ScannerDb } from '../db/database.js';

const GGG_BASE_URL = 'https://web.poecdn.com/api/currency-exchange/poe2';
const GGG_LEAGUES_URL = 'https://www.pathofexile.com/api/trade2/data/leagues';

/**
 * Fetch currently active official PoE 2 leagues from GGG's public trade2 metadata endpoint.
 * Returns league IDs (e.g. ["Standard", "Hardcore", "New Challenge League"]).
 * Fails soft to [] if offline or rate-limited.
 */
export async function fetchOfficialActiveLeagues(userAgent: string): Promise<string[]> {
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 6000);
    try {
      const res = await fetch(GGG_LEAGUES_URL, {
        headers: {
          'User-Agent': userAgent,
          Accept: 'application/json',
        },
        signal: controller.signal,
      });
      if (!res.ok) return [];
      const data = (await res.json()) as { result?: Array<{ id?: string; realm?: string }> };
      if (!Array.isArray(data.result)) return [];
      return data.result
        .filter((l) => l && typeof l.id === 'string' && (!l.realm || l.realm === 'poe2'))
        .map((l) => l.id as string);
    } finally {
      clearTimeout(timeout);
    }
  } catch {
    return [];
  }
}

export interface FetchHourResult {
  hourTs: number;
  published: boolean;
  nextChangeId: number;
  marketCount: number;
  markets: GggExchangeResponse['markets'];
}

export function currentUtcHourTs(nowMs = Date.now()): number {
  return Math.floor(nowMs / 1000 / 3600) * 3600;
}

export function latestCompletedHourTs(nowMs = Date.now()): number {
  return currentUtcHourTs(nowMs) - 3600;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function fetchGggHour(
  hourTs: number,
  userAgent: string,
  maxRetries = 3,
): Promise<FetchHourResult> {
  const url = `${GGG_BASE_URL}/${hourTs}`;
  let attempt = 0;

  while (true) {
    attempt++;
    const res = await fetch(url, {
      headers: {
        'User-Agent': userAgent,
        Accept: 'application/json',
      },
    });

    if (res.status === 404) {
      // Unpublished current or future hourly bucket
      let nextChangeId = hourTs;
      try {
        const body = (await res.json()) as Partial<GggExchangeResponse>;
        if (typeof body.next_change_id === 'number') {
          nextChangeId = body.next_change_id;
        }
      } catch {
        // ignore JSON parse errors on 404
      }
      return {
        hourTs,
        published: false,
        nextChangeId,
        marketCount: 0,
        markets: [],
      };
    }

    if (res.status === 429 || res.status >= 500) {
      if (attempt >= maxRetries) {
        throw new Error(`GGG API ${url} failed with HTTP ${res.status} after ${attempt} attempts`);
      }
      const retryAfter = Number(res.headers.get('retry-after'));
      const backoffMs = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 2000 * attempt;
      await sleep(backoffMs);
      continue;
    }

    if (!res.ok) {
      throw new Error(`GGG API ${url} returned unexpected HTTP ${res.status}`);
    }

    const data = (await res.json()) as GggExchangeResponse;
    const markets = Array.isArray(data.markets) ? data.markets : [];
    return {
      hourTs,
      published: markets.length > 0 || data.next_change_id > hourTs,
      nextChangeId: typeof data.next_change_id === 'number' ? data.next_change_id : hourTs + 3600,
      marketCount: markets.length,
      markets,
    };
  }
}

export interface BackfillOptions {
  hours: number;
  userAgent: string;
  delayMs?: number;
  force?: boolean;
  onProgress?: (info: {
    index: number;
    total: number;
    hourTs: number;
    skipped: boolean;
    inserted: number;
  }) => void;
}

/**
 * Politely backfills the last N completed hourly buckets from GGG's CDN into SQLite.
 * Respects 1.5s delay between requests and skips already-stored hours unless `force` is true.
 */
export async function backfillHourlySnapshots(
  db: ScannerDb,
  opts: BackfillOptions,
): Promise<{ fetched: number; skipped: number; totalMarkets: number; latestHourTs: number | null }> {
  const hours = Math.max(1, Math.floor(opts.hours));
  const delayMs = opts.delayMs ?? 1500;
  const endHour = latestCompletedHourTs();
  const startHour = endHour - (hours - 1) * 3600;

  let fetched = 0;
  let skipped = 0;
  let totalMarkets = 0;
  let latestHourTs: number | null = null;
  let requestsMade = 0;

  for (let i = 0; i < hours; i++) {
    const hourTs = startHour + i * 3600;
    if (!opts.force && db.hasHourSnapshot(hourTs)) {
      skipped++;
      latestHourTs = hourTs;
      opts.onProgress?.({ index: i + 1, total: hours, hourTs, skipped: true, inserted: 0 });
      continue;
    }

    if (requestsMade > 0 && delayMs > 0) {
      await sleep(delayMs);
    }

    const result = await fetchGggHour(hourTs, opts.userAgent);
    requestsMade++;

    let inserted = 0;
    if (result.published && result.markets.length > 0) {
      inserted = db.insertHourlyMarkets(hourTs, result.markets);
      totalMarkets += inserted;
      latestHourTs = hourTs;
      db.setPollerState('next_change_id', String(result.nextChangeId));
      db.setPollerState('last_fetched_hour_ts', String(hourTs));
    }
    fetched++;
    opts.onProgress?.({ index: i + 1, total: hours, hourTs, skipped: false, inserted });
  }

  db.pruneOldSnapshots(30);
  return { fetched, skipped, totalMarkets, latestHourTs };
}

const POLL_INTERVAL_MS = 30 * 60 * 1000; // Fixed 30-minute poll interval

/**
 * Background hourly poller that runs once every 30 minutes regardless of outcome
 * (success, waiting for CDN, or error), inserts new buckets into SQLite, and triggers a callback.
 */
export class GggHourlyPoller {
  private timer: NodeJS.Timeout | null = null;
  private stopped = false;
  private status: PollerStatus;

  constructor(
    private readonly db: ScannerDb,
    private readonly userAgent: string,
    private readonly onNewHour: (hourTs: number, marketCount: number) => void,
    private readonly logger: { info: (msg: string) => void; warn: (msg: string) => void } = console,
    private readonly onStatusChange?: (status: PollerStatus) => void,
  ) {
    const parseNum = (val: string | null): number | null => {
      if (!val) return null;
      const n = Number(val);
      return Number.isFinite(n) && n > 0 ? n : null;
    };
    const savedStatus = this.db.getPollerState('last_poll_status');
    const validStatus =
      savedStatus === 'ok' || savedStatus === 'waiting' || savedStatus === 'error'
        ? savedStatus
        : 'idle';
    this.status = {
      status: validStatus,
      last_poll_at: parseNum(this.db.getPollerState('last_poll_at')),
      last_success_at: parseNum(this.db.getPollerState('last_success_at')),
      last_ingested_hour_ts: parseNum(this.db.getPollerState('last_fetched_hour_ts')),
      last_market_count: parseNum(this.db.getPollerState('last_market_count')),
      last_error: this.db.getPollerState('last_poll_error') || null,
      consecutive_failures: Number(this.db.getPollerState('consecutive_failures') ?? 0) || 0,
      next_poll_at: null,
    };
  }

  public getStatus(): PollerStatus {
    return { ...this.status };
  }

  private emitStatus(patch: Partial<PollerStatus>): void {
    this.status = { ...this.status, ...patch };
    this.onStatusChange?.(this.getStatus());
  }

  private persistStatus(): void {
    this.db.setPollerState('last_poll_status', this.status.status);
    if (this.status.last_poll_at != null) {
      this.db.setPollerState('last_poll_at', String(this.status.last_poll_at));
    }
    if (this.status.last_success_at != null) {
      this.db.setPollerState('last_success_at', String(this.status.last_success_at));
    }
    if (this.status.last_market_count != null) {
      this.db.setPollerState('last_market_count', String(this.status.last_market_count));
    }
    this.db.setPollerState('last_poll_error', this.status.last_error ?? '');
    this.db.setPollerState('consecutive_failures', String(this.status.consecutive_failures));
  }

  public start(): void {
    this.stopped = false;
    this.scheduleNext(5_000);
  }

  public stop(): void {
    this.stopped = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.emitStatus({ next_poll_at: null });
  }

  private scheduleNext(delayMs: number): void {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    const nextPollAt = Math.floor((Date.now() + delayMs) / 1000);
    this.emitStatus({ next_poll_at: nextPollAt });
    this.timer = setTimeout(() => {
      void this.tick();
    }, delayMs);
  }

  private getTargetHourTs(): number {
    const saved = Number(this.db.getPollerState('next_change_id'));
    const latestCompleted = latestCompletedHourTs();
    if (Number.isFinite(saved) && saved > 0) {
      // Never lag behind more than 48h on normal tick; backfill handles deep gaps
      return Math.max(saved, latestCompleted - 48 * 3600);
    }
    return latestCompleted;
  }

  private async tick(): Promise<void> {
    if (this.stopped) return;
    const pollStartedAt = Math.floor(Date.now() / 1000);
    this.emitStatus({ status: 'polling', last_poll_at: pollStartedAt, next_poll_at: null });
    try {
      let targetHour = this.getTargetHourTs();
      const maxHour = latestCompletedHourTs();

      // Catch up any missed completed hours politely (1.5s spacing)
      let fetchedAny = false;
      while (targetHour <= maxHour && !this.stopped) {
        if (this.db.hasHourSnapshot(targetHour)) {
          targetHour += 3600;
          this.db.setPollerState('next_change_id', String(targetHour));
          continue;
        }

        const res = await fetchGggHour(targetHour, this.userAgent, 1);
        if (!res.published) {
          this.logger.info(
            `[Poller] Hour ${targetHour} not published yet on GGG CDN; next poll in 30m`,
          );
          this.emitStatus({
            status: 'waiting',
            last_poll_at: Math.floor(Date.now() / 1000),
            last_error: null,
            consecutive_failures: 0,
          });
          this.persistStatus();
          this.scheduleNext(POLL_INTERVAL_MS);
          return;
        }

        const inserted = this.db.insertHourlyMarkets(targetHour, res.markets);
        this.db.setPollerState('next_change_id', String(res.nextChangeId));
        this.db.setPollerState('last_fetched_hour_ts', String(targetHour));
        this.db.pruneOldSnapshots(30);

        const nowSec = Math.floor(Date.now() / 1000);
        this.emitStatus({
          status: 'ok',
          last_poll_at: nowSec,
          last_success_at: nowSec,
          last_ingested_hour_ts: targetHour,
          last_market_count: inserted,
          last_error: null,
          consecutive_failures: 0,
        });
        this.persistStatus();

        this.logger.info(
          `[Poller] Ingested hour ${targetHour} (${new Date(targetHour * 1000).toISOString()}): ${inserted} markets`,
        );
        fetchedAny = true;
        this.onNewHour(targetHour, inserted);

        targetHour = res.nextChangeId;
        if (targetHour <= maxHour) {
          await sleep(1500);
        }
      }

      // Caught up cleanly
      const doneSec = Math.floor(Date.now() / 1000);
      if (!fetchedAny) {
        this.emitStatus({
          status: 'ok',
          last_poll_at: doneSec,
          last_success_at: doneSec,
          last_error: null,
          consecutive_failures: 0,
        });
        this.persistStatus();
      }

      if (fetchedAny) {
        this.logger.info(`[Poller] Caught up. Next poll in 30m`);
      }
      this.scheduleNext(POLL_INTERVAL_MS);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`[Poller] Poll error: ${msg}. Next poll in 30m`);
      this.emitStatus({
        status: 'error',
        last_poll_at: Math.floor(Date.now() / 1000),
        last_error: msg,
        consecutive_failures: this.status.consecutive_failures + 1,
      });
      this.persistStatus();
      this.scheduleNext(POLL_INTERVAL_MS);
    }
  }
}
