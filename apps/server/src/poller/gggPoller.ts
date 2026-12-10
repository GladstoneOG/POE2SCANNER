import type { GggExchangeResponse } from '@poe2-scanner/shared';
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

/**
 * Background hourly poller that wakes shortly after `:00` UTC, checks the next
 * `next_change_id` bucket once per hour (retrying politely every 2 min if the CDN
 * hasn't published the new bucket yet), inserts into SQLite, and triggers a callback.
 */
export class GggHourlyPoller {
  private timer: NodeJS.Timeout | null = null;
  private stopped = false;

  constructor(
    private readonly db: ScannerDb,
    private readonly userAgent: string,
    private readonly onNewHour: (hourTs: number, marketCount: number) => void,
    private readonly logger: { info: (msg: string) => void; warn: (msg: string) => void } = console,
  ) {}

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
  }

  private scheduleNext(delayMs: number): void {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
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

        const res = await fetchGggHour(targetHour, this.userAgent);
        if (!res.published) {
          this.logger.info(
            `[Poller] Hour ${targetHour} not published yet on GGG CDN; retrying in 2m`,
          );
          this.scheduleNext(2 * 60 * 1000);
          return;
        }

        const inserted = this.db.insertHourlyMarkets(targetHour, res.markets);
        this.db.setPollerState('next_change_id', String(res.nextChangeId));
        this.db.setPollerState('last_fetched_hour_ts', String(targetHour));
        this.db.pruneOldSnapshots(30);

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

      // Compute wait until next UTC hour + 90 seconds buffer
      const nowMs = Date.now();
      const nextHourStartMs = (currentUtcHourTs(nowMs) + 3600) * 1000;
      const waitMs = Math.max(60_000, nextHourStartMs + 90_000 - nowMs);
      if (fetchedAny) {
        this.logger.info(`[Poller] Caught up. Next poll in ${Math.round(waitMs / 60000)}m`);
      }
      this.scheduleNext(waitMs);
    } catch (err) {
      this.logger.warn(`[Poller] Poll error: ${err instanceof Error ? err.message : String(err)}`);
      this.scheduleNext(5 * 60 * 1000);
    }
  }
}
