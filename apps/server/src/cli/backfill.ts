import '../config/env.js';
import { ScannerDb } from '../db/database.js';
import { backfillHourlySnapshots } from '../poller/gggPoller.js';
import { resolveDbPath } from '../config/paths.js';

function parseArgs(): { hours: number; force: boolean; delayMs: number } {
  const args = process.argv.slice(2);
  let hours = Number(process.env.BACKFILL_HOURS ?? 168);
  let force = false;
  let delayMs = 1500;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if ((arg === '--backfill-hours' || arg === '--hours') && args[i + 1]) {
      hours = Number(args[++i]);
    } else if (arg.startsWith('--backfill-hours=')) {
      hours = Number(arg.split('=')[1]);
    } else if (arg === '--force') {
      force = true;
    } else if (arg === '--delay-ms' && args[i + 1]) {
      delayMs = Number(args[++i]);
    }
  }

  return {
    hours: Number.isFinite(hours) && hours > 0 ? Math.floor(hours) : 168,
    force,
    delayMs: Number.isFinite(delayMs) && delayMs >= 0 ? delayMs : 1500,
  };
}

async function main() {
  const { hours, force, delayMs } = parseArgs();
  const dbPath = resolveDbPath();
  const userAgent = process.env.GGG_USER_AGENT ?? 'poe2-flipper/0.1 (contact: dev@local)';

  console.log(`[Backfill] Opening SQLite DB: ${dbPath}`);
  console.log(`[Backfill] Requesting last ${hours} completed hours (delay=${delayMs}ms, force=${force})`);

  const db = new ScannerDb(dbPath);
  try {
    const res = await backfillHourlySnapshots(db, {
      hours,
      userAgent,
      delayMs,
      force,
      onProgress: ({ index, total, hourTs, skipped, inserted }) => {
        const iso = new Date(hourTs * 1000).toISOString();
        if (skipped) {
          console.log(`  [${index}/${total}] ${iso} (ts=${hourTs}) -> skipped (already cached)`);
        } else {
          console.log(`  [${index}/${total}] ${iso} (ts=${hourTs}) -> ingested ${inserted} markets`);
        }
      },
    });
    console.log(
      `[Backfill] Done! fetched=${res.fetched}, skipped=${res.skipped}, totalMarkets=${res.totalMarkets}, leagues=${db.getAvailableLeagues().join(', ')}`,
    );
  } finally {
    db.close();
  }
}

main().catch((err) => {
  console.error('[Backfill] Fatal error:', err);
  process.exit(1);
});
