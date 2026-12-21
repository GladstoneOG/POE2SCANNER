import { EventEmitter } from 'node:events';
import {
  getExternalMarketLinks,
  getItemMetadata,
  normalizeOrderBookTiers,
  tierRate,
  validateOcrAgainstVwap,
  type FlipClaim,
  type HistoryPoint,
  type LeagueInfo,
  type LiveBookPushPayload,
  type LiveOrderBook,
  type PollerStatus,
  type ScannerConfig,
  type SolverResult,
} from '@poe2-scanner/shared';
import type { ScannerDb } from '../db/database.js';
import { computeDivPricesForHour } from '../engine/trends.js';
import { getFreshnessTtlSeconds, solveMarket } from '../engine/solver.js';

export type RecomputeReason =
  | 'hourly_poll'
  | 'ocr_push'
  | 'ocr_rejected'
  | 'config_updated'
  | 'manual_scan'
  | 'startup';

export interface PushBookOutcome {
  accepted: boolean;
  updated: boolean;
  quarantined: boolean;
  reason: string | null;
  book: LiveOrderBook;
  solve_ms: number | null;
}

export class ScannerService extends EventEmitter {
  private latestResult: SolverResult;
  private officialActiveLeagues: string[] = [];
  private pollerStatus: PollerStatus = {
    status: 'idle',
    last_poll_at: null,
    last_success_at: null,
    last_ingested_hour_ts: null,
    last_market_count: null,
    last_error: null,
    consecutive_failures: 0,
    next_poll_at: null,
  };

  constructor(public readonly db: ScannerDb) {
    super();
    this.latestResult = solveMarket(this.db, this.db.getConfig());
  }

  public getPollerStatus(): PollerStatus {
    return { ...this.pollerStatus };
  }

  public setPollerStatus(status: PollerStatus): void {
    this.pollerStatus = { ...status };
    this.emit('poller_updated', { poller: this.getPollerStatus() });
  }

  public setOfficialActiveLeagues(leagues: string[]): void {
    this.officialActiveLeagues = leagues;
  }

  public getLatestResult(): SolverResult {
    return this.latestResult;
  }

  public getConfig(): ScannerConfig {
    return this.db.getConfig();
  }

  public getResolvedLeague(): string {
    return this.db.resolveLeague(this.db.getConfig().league, this.officialActiveLeagues);
  }

  public getLiveBooks(includeQuarantined = true): LiveOrderBook[] {
    const league = this.getResolvedLeague();
    return this.db.getLiveOrderBooks(league, includeQuarantined);
  }

  public getActiveClaims(): FlipClaim[] {
    return this.db.getActiveClaims();
  }

  public getAvailableLeagues(): string[] {
    return this.db.getAvailableLeagues(this.officialActiveLeagues);
  }

  public getLeaguesSummary(): LeagueInfo[] {
    return this.db.getLeaguesSummary(this.officialActiveLeagues);
  }

  public recompute(reason: RecomputeReason, triggeredBy?: string): SolverResult {
    const config = this.db.getConfig();
    const resolvedLeague = this.getResolvedLeague();
    this.latestResult = solveMarket(this.db, config, { leagueOverride: resolvedLeague });
    if (reason !== 'startup') {
      this.emit('opportunities_updated', {
        reason,
        result: this.latestResult,
        live_books: this.getLiveBooks(true),
        triggered_by: triggeredBy,
      });
    }
    return this.latestResult;
  }

  public pushLiveOrderBook(payload: LiveBookPushPayload, submittedBy: string): PushBookOutcome {
    const config = this.db.getConfig();
    const league = payload.league?.trim() || this.getResolvedLeague();
    const tiers = normalizeOrderBookTiers(payload.tiers ?? []);

    if (tiers.length === 0) {
      throw new Error('Order book push must contain at least one valid tier with positive ratio and stock');
    }

    const bestRatio = tierRate(tiers[0]);
    const totalVisibleStock = tiers.reduce((sum, t) => sum + t.stock_available, 0);
    const capturedAt =
      typeof payload.captured_at === 'number' && Number.isFinite(payload.captured_at) && payload.captured_at > 0
        ? Math.floor(payload.captured_at)
        : Math.floor(Date.now() / 1000);

    // OCR Sanity Validator: compare best ratio against latest hourly VWAP
    const hourlyVwap = this.db.getLatestHourlyVwap(league, payload.have_id, payload.want_id);
    const validation = validateOcrAgainstVwap(
      bestRatio,
      hourlyVwap,
      config.ocr_outlier_max_multiplier,
    );

    const book: LiveOrderBook = {
      league,
      have_id: payload.have_id,
      want_id: payload.want_id,
      tiers,
      best_ratio: bestRatio,
      total_visible_stock: totalVisibleStock,
      captured_at: capturedAt,
      submitted_by: submittedBy,
      quarantined: !validation.valid,
      quarantine_reason: validation.reason,
    };

    const { updated, book: stored } = this.db.upsertLiveOrderBook(book);
    this.emit('book_pushed', { book: stored });

    let solveMs: number | null = null;
    if (updated && !stored.quarantined) {
      const res = this.recompute('ocr_push', submittedBy);
      solveMs = res.stats.solve_ms;
    }

    return {
      accepted: !stored.quarantined,
      updated,
      quarantined: stored.quarantined,
      reason: stored.quarantine_reason ?? null,
      book: stored,
      solve_ms: solveMs,
    };
  }

  public rejectLiveOrderBook(
    haveId: string,
    wantId: string,
    leagueOverride?: string,
    rejectedBy?: string,
  ): { deleted: boolean; result: SolverResult } {
    const league = leagueOverride || this.getResolvedLeague();
    const deleted = this.db.deleteLiveOrderBook(league, haveId, wantId);
    const result = this.recompute('ocr_rejected', rejectedBy);
    return { deleted, result };
  }

  public updateConfig(patch: Partial<ScannerConfig>, updatedBy?: string): {
    config: ScannerConfig;
    result: SolverResult;
  } {
    const config = this.db.updateConfig(patch);
    this.emit('config_updated', { config, updated_by: updatedBy });
    const result = this.recompute('config_updated', updatedBy);
    return { config, result };
  }

  public toggleClaim(opportunityId: string, userName: string): {
    claimed: boolean;
    claim: FlipClaim | null;
    claims: FlipClaim[];
  } {
    const outcome = this.db.toggleClaim(opportunityId, userName, 900);
    this.emit('claims_updated', { claims: outcome.claims });
    return outcome;
  }

  public getPairHistory(
    haveId: string,
    wantId: string,
    rangeHours = 168,
    leagueOverride?: string,
  ): {
    league: string;
    have: ReturnType<typeof getItemMetadata>;
    want: ReturnType<typeof getItemMetadata>;
    links: { have: { poe2scout: string; poeNinja: string }; want: { poe2scout: string; poeNinja: string } };
    points: HistoryPoint[];
    live_book: (LiveOrderBook & { ttl_seconds: number; age_seconds: number; is_fresh: boolean }) | null;
  } {
    const config = this.db.getConfig();
    const league = leagueOverride || this.getResolvedLeague();
    const latestHour = this.db.getLatestHourTs(league) ?? Math.floor(Date.now() / 1000);
    const sinceTs = latestHour - Math.max(1, rangeHours) * 3600;

    // Build latest Div price map for volume_div calculation
    const latestRows = this.db.getSnapshotsForHour(league, latestHour);
    const bridgeSet = new Set(config.bridge_currencies);
    bridgeSet.add(config.anchor_currency_id);
    const divPrices = computeDivPricesForHour(latestRows, config.anchor_currency_id, bridgeSet);

    const points = this.db.getPairHistory(league, haveId, wantId, sinceTs, divPrices);
    const rawBook = this.db.getLiveOrderBook(league, haveId, wantId);
    const nowSec = Math.floor(Date.now() / 1000);

    let liveBook: (LiveOrderBook & { ttl_seconds: number; age_seconds: number; is_fresh: boolean }) | null = null;
    if (rawBook) {
      const ttlSec = getFreshnessTtlSeconds(haveId, wantId, config);
      const ageSec = Math.max(0, nowSec - rawBook.captured_at);
      liveBook = {
        ...rawBook,
        ttl_seconds: ttlSec,
        age_seconds: ageSec,
        is_fresh: !rawBook.quarantined && ageSec <= ttlSec,
      };
    }

    return {
      league,
      have: getItemMetadata(haveId),
      want: getItemMetadata(wantId),
      links: {
        have: getExternalMarketLinks(haveId),
        want: getExternalMarketLinks(wantId),
      },
      points,
      live_book: liveBook,
    };
  }
}
