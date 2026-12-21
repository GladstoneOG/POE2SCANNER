import './config/env.js';
import { ScannerDb } from './db/database.js';
import {
  backfillHourlySnapshots,
  fetchOfficialActiveLeagues,
  GggHourlyPoller,
} from './poller/gggPoller.js';
import { ScannerService } from './state/scannerService.js';
import { createServerApp } from './api/app.js';
import { resolveDbPath, resolveWebDistPath } from './config/paths.js';
import { DiscordScannerBot } from './discord/bot.js';

async function main() {
  const host = process.env.HOST ?? '127.0.0.1';
  const port = Number(process.env.PORT ?? 3000);
  const dbPath = resolveDbPath();
  const userAgent = process.env.GGG_USER_AGENT ?? 'poe2-flipper/0.1 (contact: dev@local)';
  const defaultLeague = process.env.DEFAULT_LEAGUE ?? 'auto';
  const initialBackfillHours = Number(process.env.BACKFILL_HOURS ?? 24);
  const devFallbackPasscode = process.env.DEV_FALLBACK_PASSCODE || undefined;
  const webDistPath = resolveWebDistPath();

  const db = new ScannerDb(dbPath);
  if (defaultLeague && db.getConfig().league === 'auto' && defaultLeague !== 'auto') {
    db.updateConfig({ league: defaultLeague });
  }

  const service = new ScannerService(db);

  // Fetch official active PoE 2 leagues from GGG (non-fatal if offline)
  const officialLeagues = await fetchOfficialActiveLeagues(userAgent);
  if (officialLeagues.length > 0) {
    service.setOfficialActiveLeagues(officialLeagues);
  }
  const leagueRefreshTimer = setInterval(() => {
    fetchOfficialActiveLeagues(userAgent)
      .then((list) => {
        if (list.length > 0) service.setOfficialActiveLeagues(list);
      })
      .catch(() => {});
  }, 60 * 60 * 1000);

  // If DB is completely empty on first startup, quickly pull the latest 6 hours synchronously
  // (or kick off polite background backfill) so the dashboard has real data immediately!
  if (db.getAvailableLeagues().length === 0) {
    const bootHours = Math.min(6, Math.max(1, initialBackfillHours));
    console.log(`[Server] Empty DB detected — fetching latest ${bootHours}h from GGG CDN...`);
    try {
      await backfillHourlySnapshots(db, {
        hours: bootHours,
        userAgent,
        delayMs: 1500,
      });
      service.recompute('hourly_poll', 'initial-boot');
    } catch (err) {
      console.warn('[Server] Initial fetch failed (will retry via poller):', err);
    }
  }

  const { app } = await createServerApp({
    service,
    webDistPath,
    devFallbackPasscode,
    logger: false,
  });

  const poller = new GggHourlyPoller(
    db,
    userAgent,
    (hourTs, count) => {
      console.log(`[Server] Re-solving after new hourly bucket ${hourTs} (${count} markets)`);
      service.recompute('hourly_poll', 'ggg-poller');
    },
    console,
    (status) => {
      service.setPollerStatus(status);
    },
  );
  service.setPollerStatus(poller.getStatus());
  poller.start();

  const discordBot = new DiscordScannerBot({
    service,
    token: process.env.DISCORD_BOT_TOKEN,
    clientId: process.env.DISCORD_CLIENT_ID,
    guildId: process.env.DISCORD_GUILD_ID,
    alertChannelId: process.env.DISCORD_ALERT_CHANNEL_ID,
    dashboardUrl: process.env.PUBLIC_DASHBOARD_URL ?? `http://${host}:${port}`,
  });
  try {
    await discordBot.start();
  } catch (err) {
    console.warn(
      '[Discord] Failed to start bot (continuing web server):',
      err instanceof Error ? err.message : err,
    );
  }

  await app.listen({ host, port });
  console.log(`\n🚀 PoE 2 Currency Exchange Scanner listening on http://${host}:${port}`);
  console.log(`   SQLite DB : ${dbPath}`);
  console.log(`   Web Dist  : ${webDistPath}`);
  console.log(
    `   Opportunities: ${service.getLatestResult().opportunities.length} (solved in ${service.getLatestResult().stats.solve_ms}ms)\n`,
  );

  const shutdown = async () => {
    console.log('\n[Server] Shutting down gracefully...');
    clearInterval(leagueRefreshTimer);
    poller.stop();
    await discordBot.stop();
    await app.close();
    db.close();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

main().catch((err) => {
  console.error('[Server] Fatal startup error:', err);
  process.exit(1);
});
