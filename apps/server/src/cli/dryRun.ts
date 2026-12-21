import '../config/env.js';
import { ScannerDb } from '../db/database.js';
import { backfillHourlySnapshots } from '../poller/gggPoller.js';
import { solveMarket } from '../engine/solver.js';
import { resolveDbPath } from '../config/paths.js';

async function main() {
  const hoursArg = Number(process.argv[2] ?? 6);
  const hours = Number.isFinite(hoursArg) && hoursArg > 0 ? Math.floor(hoursArg) : 6;
  const userAgent = process.env.GGG_USER_AGENT ?? 'poe2-flipper/0.1 (contact: dev@local)';
  const dbPath = resolveDbPath();

  console.log(`[Dry-Run] Backfilling last ${hours}h from live GGG API into ${dbPath}...`);
  const db = new ScannerDb(dbPath);

  try {
    await backfillHourlySnapshots(db, {
      hours,
      userAgent,
      delayMs: 1500,
      onProgress: ({ index, total, hourTs, skipped, inserted }) => {
        const iso = new Date(hourTs * 1000).toISOString();
        console.log(
          `  [${index}/${total}] ${iso} -> ${skipped ? 'cached' : `${inserted} markets ingested`}`,
        );
      },
    });

    const config = db.getConfig();
    const result = solveMarket(db, config);

    console.log('\n=== SOLVER STATS ===');
    console.log(
      `League: ${result.stats.league} | Latest Hour: ${
        result.stats.latest_hour_ts ? new Date(result.stats.latest_hour_ts * 1000).toISOString() : 'none'
      }`,
    );
    console.log(
      `Graph: ${result.stats.node_count} nodes, ${result.stats.edge_count} directed edges | Solve latency: ${result.stats.solve_ms}ms`,
    );
    console.log(
      `Found: ${result.opportunities.length} opportunities (cycles=${result.stats.cycle_count}, spreads=${result.stats.spread_count}, cross_base=${result.stats.cross_base_count})`,
    );

    console.log('\n=== TOP 10 OPPORTUNITIES ===');
    result.opportunities.slice(0, 10).forEach((opp, idx) => {
      const flags = [
        opp.has_crashing_leg ? 'CRASHING' : '',
        opp.has_spike_risk ? 'SPIKE_RISK' : '',
        opp.has_drying_volume ? 'DRYING_UP' : '',
        opp.has_live_override ? `LIVE(${opp.live_leg_count}/${opp.steps})` : 'HOURLY',
      ]
        .filter(Boolean)
        .join(', ');
      const unit = opp.anchor_short_name;
      console.log(
        `${String(idx + 1).padStart(2)}. [${opp.pricing_mode}/${opp.kind}] ${opp.path_names.join(' -> ')} | ` +
          `Net: +${Math.round(opp.est_net_profit_div).toLocaleString()} ${unit} (${opp.roi_pct.toFixed(1)}% ROI, ${opp.profit_per_hop_pct.toFixed(1)}%/hop) | ` +
          `Cap: ${Math.round(opp.deployable_div).toLocaleString()} ${unit} | Persist: ${opp.persistence_hits}/${opp.persistence_window}h | ${flags}`,
      );
    });
  } finally {
    db.close();
  }
}

main().catch((err) => {
  console.error('[Dry-Run] Failed:', err);
  process.exit(1);
});
