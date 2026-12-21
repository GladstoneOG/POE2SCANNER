import { EmbedBuilder, SlashCommandBuilder } from 'discord.js';
import {
  ITEM_IDS,
  getAnchorCurrencyOption,
  getItemMetadata,
  resolveItemIdsByQuery,
  type Opportunity,
  type ScannerConfig,
  type SolverResult,
} from '@poe2-scanner/shared';
import type { ScannerService } from '../state/scannerService.js';
import { getFreshnessTtlSeconds } from '../engine/solver.js';
import { computeDivPricesForHour } from '../engine/trends.js';

const POE_GOLD_COLOR = 0xdfb86b;
const LIVE_EMERALD_COLOR = 0x10b981;
const INFO_SKY_COLOR = 0x38bdf8;

function fmtInt(v: number): string {
  if (!Number.isFinite(v)) return '—';
  return Math.round(v).toLocaleString();
}

function fmtDiv(v: number): string {
  if (!Number.isFinite(v)) return '—';
  return Math.abs(v) >= 100 ? v.toFixed(1) : v.toFixed(2);
}

function fmtPct(v: number | null | undefined, signed = false): string {
  if (v == null || !Number.isFinite(v)) return '—';
  const sign = signed && v > 0 ? '+' : '';
  return `${sign}${v.toFixed(1)}%`;
}

function fmtRatio(v: number): string {
  if (!Number.isFinite(v) || v <= 0) return '—';
  if (v >= 100) return Math.round(v).toLocaleString();
  if (v >= 10) return v.toFixed(2);
  if (v >= 1) return v.toFixed(3);
  return v.toFixed(4);
}

export function buildOpportunityDeepLink(dashboardUrl: string, oppId: string): string | null {
  const base = dashboardUrl.trim().replace(/\/+$/, '');
  if (!base) return null;
  return `${base}/?opp=${encodeURIComponent(oppId)}`;
}

export function buildSlashCommands() {
  return [
    new SlashCommandBuilder()
      .setName('budget')
      .setDescription('Set the shared scanner bankroll budget in the active starting currency')
      .addNumberOption((opt) =>
        opt
          .setName('divs')
          .setDescription('Integer bankroll budget in active starting currency (e.g. 50)')
          .setMinValue(1)
          .setMaxValue(1000000)
          .setRequired(true),
      ),
    new SlashCommandBuilder()
      .setName('currency')
      .setDescription('Switch the starting/ending anchor currency (Divine, Chaos, or Exalted)')
      .addStringOption((opt) =>
        opt
          .setName('currency')
          .setDescription('Starting currency for all routes')
          .setRequired(true)
          .addChoices(
            { name: 'Divine Orb (Div)', value: ITEM_IDS.DIVINE },
            { name: 'Chaos Orb (Chaos)', value: ITEM_IDS.CHAOS },
            { name: 'Exalted Orb (Ex)', value: ITEM_IDS.EXALTED },
          ),
      )
      .addIntegerOption((opt) =>
        opt
          .setName('budget')
          .setDescription('Optional bankroll budget in the new starting currency')
          .setMinValue(1)
          .setMaxValue(1000000)
          .setRequired(false),
      ),
    new SlashCommandBuilder()
      .setName('maxsteps')
      .setDescription('Set maximum arbitrage cycle hops (2 to 5)')
      .addIntegerOption((opt) =>
        opt
          .setName('steps')
          .setDescription('Maximum steps in cycle (2-5)')
          .setMinValue(2)
          .setMaxValue(5)
          .setRequired(true),
      ),
    new SlashCommandBuilder()
      .setName('gold')
      .setDescription('Toggle Gold Efficiency scoring & Div/10k Gold output')
      .addStringOption((opt) =>
        opt
          .setName('mode')
          .setDescription('Turn Gold efficiency mode on or off')
          .setRequired(true)
          .addChoices({ name: 'on', value: 'on' }, { name: 'off', value: 'off' }),
      ),
    new SlashCommandBuilder()
      .setName('freshness')
      .setDescription('Set live OCR order-book freshness TTL in minutes')
      .addIntegerOption((opt) =>
        opt
          .setName('minutes')
          .setDescription('Freshness TTL in minutes (1-180)')
          .setMinValue(1)
          .setMaxValue(180)
          .setRequired(true),
      ),
    new SlashCommandBuilder()
      .setName('scan')
      .setDescription('Recompute the market graph now and post the top 5 opportunities'),
    new SlashCommandBuilder()
      .setName('pair')
      .setDescription('Inspect 6h/24h/7d trend, spreads, live OCR status, and routes for an item')
      .addStringOption((opt) =>
        opt
          .setName('item_name')
          .setDescription('Item name or ticker (e.g. Chaos, Annul, Omen of Whittling)')
          .setRequired(true),
      ),
  ];
}

export function buildOpportunityAlertEmbed(
  opp: Opportunity,
  reason: 'hourly_poll' | 'ocr_push',
  dashboardUrl: string,
): EmbedBuilder {
  const deepLink = buildOpportunityDeepLink(dashboardUrl, opp.id);
  const unit = opp.anchor_short_name || getItemMetadata(opp.anchor_currency_id || ITEM_IDS.DIVINE).shortName;
  const titlePrefix = reason === 'ocr_push' ? '⚡ Live OCR Verified' : '📊 Hourly Opportunity';
  const legBadges = opp.legs
    .map((l, i) => {
      const qtyStr = `${fmtInt(l.have_qty_int)} ${getItemMetadata(l.have_id).shortName} → ${fmtInt(l.want_qty_int)} ${getItemMetadata(l.want_id).shortName}`;
      return l.source === 'LIVE' && l.live_book
        ? `L${i + 1}: **LIVE** (${l.live_book.submitted_by}) ${qtyStr} (1:${fmtRatio(l.effective_ratio)})`
        : `L${i + 1}: HOURLY ${qtyStr} (1:${fmtRatio(l.effective_ratio)})`;
    })
    .join('\n');

  const flags: string[] = [];
  if (opp.has_spike_risk) flags.push('SPIKE_RISK');
  if (opp.has_drying_volume) flags.push('DRYING_UP');
  if (opp.has_wall_warning) flags.push('WALL_WARNING');
  if (opp.has_crashing_leg) flags.push('CRASHING');

  const embed = new EmbedBuilder()
    .setColor(opp.has_live_override ? LIVE_EMERALD_COLOR : POE_GOLD_COLOR)
    .setTitle(`${titlePrefix}: ${opp.path_names.join(' → ')}`)
    .setDescription(
      `League: **${opp.league}** · Mode: **${opp.pricing_mode}** · Type: **${opp.kind}**`,
    )
    .addFields(
      {
        name: 'Est. Profit / ROI',
        value: `**+${fmtInt(opp.est_net_profit_div)} ${unit}** (${fmtPct(opp.roi_pct, true)} · ${fmtPct(opp.profit_per_hop_pct, true)}/hop)`,
        inline: true,
      },
      {
        name: 'Deployable Cap',
        value: `${fmtInt(opp.deployable_div)} ${unit} → ${fmtInt(opp.end_anchor_int)} ${unit} (Min leg ${fmtDiv(opp.bottleneck_volume_div)} ${unit}/h)`,
        inline: true,
      },
      {
        name: 'Persistence',
        value: `${opp.persistence_hits}/${opp.persistence_window} hrs`,
        inline: true,
      },
      {
        name: 'Legs Breakdown',
        value: legBadges || '—',
        inline: false,
      },
    )
    .setTimestamp(new Date(opp.computed_at * 1000));

  if (opp.net_div_per_10k_gold != null) {
    embed.addFields({
      name: 'Gold Efficiency',
      value: `${fmtDiv(opp.net_div_per_10k_gold)} ${unit} / 10k Gold (${opp.total_gold_cost.toLocaleString()} Gold total)`,
      inline: false,
    });
  }

  if (flags.length > 0) {
    embed.addFields({ name: 'Risk Signals', value: flags.join(' · '), inline: false });
  }

  if (deepLink) {
    embed.setURL(deepLink);
    embed.addFields({ name: 'Dashboard', value: `[Open Route & Playbook](${deepLink})`, inline: false });
  }

  return embed;
}

export function buildTopScanEmbed(
  result: SolverResult,
  config: ScannerConfig,
  dashboardUrl: string,
): EmbedBuilder {
  const anchorUnit = getItemMetadata(config.anchor_currency_id).shortName;
  const top5 = result.opportunities.slice(0, 5);
  const lines = top5.map((opp, idx) => {
    const unit = opp.anchor_short_name || anchorUnit;
    const liveTag = opp.has_live_override ? `🟢 LIVE(${opp.live_leg_count}/${opp.steps})` : '🕒 HOURLY';
    const goldTag =
      config.gold_efficiency_enabled && opp.net_div_per_10k_gold != null
        ? ` · ${fmtDiv(opp.net_div_per_10k_gold)} ${unit}/10kG`
        : '';
    const link = buildOpportunityDeepLink(dashboardUrl, opp.id);
    const route = link ? `[${opp.path_names.join(' → ')}](${link})` : opp.path_names.join(' → ');
    return (
      `**${idx + 1}.** [${opp.pricing_mode}/${opp.kind}] ${route}\n` +
      `↳ **+${fmtInt(opp.est_net_profit_div)} ${unit}** (${fmtPct(opp.roi_pct, true)}) · Cap ${fmtInt(opp.deployable_div)} ${unit} · ${opp.persistence_hits}/${opp.persistence_window}h · ${liveTag}${goldTag}`
    );
  });

  const embed = new EmbedBuilder()
    .setColor(POE_GOLD_COLOR)
    .setTitle(`Top 5 Opportunities — ${result.stats.league}`)
    .setDescription(lines.length > 0 ? lines.join('\n\n') : 'No opportunities above current thresholds.')
    .setFooter({
      text: `Budget ${fmtInt(config.budget_div)} ${anchorUnit} · MaxHops ${config.max_steps} · ${result.stats.node_count} items · ${result.stats.solve_ms}ms`,
    })
    .setTimestamp(new Date(result.stats.computed_at * 1000));

  const cleanBase = dashboardUrl.trim().replace(/\/+$/, '');
  if (cleanBase) embed.setURL(cleanBase);
  return embed;
}

export function buildPairAnalysisEmbed(
  service: ScannerService,
  query: string,
  dashboardUrl: string,
): EmbedBuilder {
  const league = service.getResolvedLeague();
  const config = service.getConfig();
  const distinctIds = service.db.getDistinctItems(league);
  const matches = resolveItemIdsByQuery(query, distinctIds);

  if (matches.length === 0) {
    return new EmbedBuilder()
      .setColor(0xf43f5e)
      .setTitle(`Item Not Found: "${query}"`)
      .setDescription(`No Currency Exchange item matched \`${query}\` in **${league}**.`);
  }

  const target = matches[0];
  const anchorId = config.anchor_currency_id;
  const latestHour = service.db.getLatestHourTs(league);

  // Determine 6h / 24h / 7d trend against anchor (or Chaos if querying Divine itself)
  const refId = target.id === anchorId ? ITEM_IDS.CHAOS : anchorId;
  const refMeta = getItemMetadata(refId);
  const hist = service.getPairHistory(refId, target.id, 168, league);
  const pts = hist.points;
  const latestPt = pts.length > 0 ? pts[pts.length - 1] : null;

  const pctSince = (hoursAgo: number): number | null => {
    if (!latestPt || !latestHour) return null;
    const cutoff = latestHour - hoursAgo * 3600;
    let best = null as (typeof pts)[number] | null;
    let bestDist = Infinity;
    for (const p of pts) {
      const dist = Math.abs(p.hour_ts - cutoff);
      if (dist <= 3 * 3600 && dist < bestDist) {
        best = p;
        bestDist = dist;
      }
    }
    if (!best || best.vwap_ratio <= 0 || latestPt.vwap_ratio <= 0) return null;
    // Price of 1 target in refId = 1 / vwap_ratio (ref per target)
    const oldPrice = 1 / best.vwap_ratio;
    const newPrice = 1 / latestPt.vwap_ratio;
    return ((newPrice - oldPrice) / oldPrice) * 100;
  };

  // Current rates & spreads across bridge markets in the latest hour
  const spreadLines: string[] = [];
  if (latestHour !== null) {
    const rows = service.db.getSnapshotsForHour(league, latestHour);
    const bridgeSet = new Set(config.bridge_currencies);
    bridgeSet.add(anchorId);
    const divPrices = computeDivPricesForHour(rows, anchorId, bridgeSet);
    const divVal = divPrices.get(target.id);
    if (divVal !== undefined) {
      const anchorShort = getItemMetadata(anchorId).shortName;
      spreadLines.push(`Ref Valuation: **1 ${target.shortName} = ${fmtRatio(divVal)} ${anchorShort}**`);
    }
    for (const r of rows) {
      if (r.volume_a <= 0 || r.volume_b <= 0) continue;
      if (r.item_a !== target.id && r.item_b !== target.id) continue;
      const otherId = r.item_a === target.id ? r.item_b : r.item_a;
      const otherMeta = getItemMetadata(otherId);
      const targetVol = r.item_a === target.id ? r.volume_a : r.volume_b;
      const otherVol = r.item_a === target.id ? r.volume_b : r.volume_a;
      const vwapOtherPerTarget = otherVol / targetVol;
      const rLow =
        r.lowest_ratio_a > 0 && r.lowest_ratio_b > 0
          ? (r.item_a === target.id
              ? r.lowest_ratio_b / r.lowest_ratio_a
              : r.lowest_ratio_a / r.lowest_ratio_b)
          : vwapOtherPerTarget;
      const rHigh =
        r.highest_ratio_a > 0 && r.highest_ratio_b > 0
          ? (r.item_a === target.id
              ? r.highest_ratio_b / r.highest_ratio_a
              : r.highest_ratio_a / r.highest_ratio_b)
          : vwapOtherPerTarget;
      const minR = Math.min(rLow, rHigh);
      const maxR = Math.max(rLow, rHigh);
      const spreadPct = vwapOtherPerTarget > 0 ? ((maxR - minR) / vwapOtherPerTarget) * 100 : 0;
      spreadLines.push(
        `• vs **${otherMeta.shortName}**: VWAP \`${fmtRatio(vwapOtherPerTarget)}\` (Range \`${fmtRatio(minR)}–${fmtRatio(maxR)}\`, Spread ${spreadPct.toFixed(1)}%, Vol ${Math.round(targetVol).toLocaleString()})`,
      );
      if (spreadLines.length >= 6) break;
    }
  }

  // Live OCR books touching this item
  const nowSec = Math.floor(Date.now() / 1000);
  const liveBooks = service
    .getLiveBooks(true)
    .filter((b) => b.have_id === target.id || b.want_id === target.id);
  const liveSummary =
    liveBooks.length > 0
      ? liveBooks
          .slice(0, 3)
          .map((b) => {
            const ttl = getFreshnessTtlSeconds(b.have_id, b.want_id, config);
            const age = Math.max(0, nowSec - b.captured_at);
            const rem = Math.max(0, ttl - age);
            const status = b.quarantined
              ? 'QUARANTINED'
              : rem > 0
                ? `FRESH (${Math.ceil(rem / 60)}m left)`
                : 'STALE';
            return `${getItemMetadata(b.have_id).shortName}→${getItemMetadata(b.want_id).shortName}: 1:${fmtRatio(b.best_ratio)} by **${b.submitted_by}** [${status}]`;
          })
          .join('\n')
      : 'No live OCR scans cached for this item yet (press `F8` in-game to verify).';

  // Best opportunities touching this item
  const relatedOpps = service
    .getLatestResult()
    .opportunities.filter((o) => o.path.includes(target.id))
    .slice(0, 3);
  const routeLines =
    relatedOpps.length > 0
      ? relatedOpps
          .map((o) => {
            const link = buildOpportunityDeepLink(dashboardUrl, o.id);
            const pathStr = link ? `[${o.path_names.join(' → ')}](${link})` : o.path_names.join(' → ');
            const unit = o.anchor_short_name || getItemMetadata(o.anchor_currency_id || anchorId).shortName;
            return `• [${o.pricing_mode}/${o.kind}] ${pathStr}: **+${fmtInt(o.est_net_profit_div)} ${unit}** (${fmtPct(o.roi_pct, true)})`;
          })
          .join('\n')
      : 'No active profitable routes currently include this item.';

  const embed = new EmbedBuilder()
    .setColor(INFO_SKY_COLOR)
    .setTitle(`${target.name} (${target.category}) — ${league}`)
    .addFields(
      {
        name: `Price Momentum (vs ${refMeta.shortName})`,
        value: `6h: **${fmtPct(pctSince(6), true)}** · 24h: **${fmtPct(pctSince(24), true)}** · 7d: **${fmtPct(pctSince(168), true)}**`,
        inline: false,
      },
      {
        name: 'Current Markets & Spreads',
        value: spreadLines.length > 0 ? spreadLines.join('\n') : 'No active markets in latest hour.',
        inline: false,
      },
      {
        name: 'Live OCR Book Status',
        value: liveSummary,
        inline: false,
      },
      {
        name: 'Best Routes Including This Item',
        value: routeLines,
        inline: false,
      },
    )
    .setTimestamp();

  return embed;
}

export interface SlashCommandExecutionResult {
  content?: string;
  embeds?: EmbedBuilder[];
}

export function executeSlashCommand(
  service: ScannerService,
  commandName: string,
  options: Record<string, string | number | boolean | null | undefined>,
  userLabel: string,
  dashboardUrl: string,
): SlashCommandExecutionResult {
  switch (commandName) {
    case 'budget': {
      const amount = Math.floor(Number(options.divs));
      if (!Number.isFinite(amount) || amount < 1) {
        return { content: 'Please provide a valid whole-integer budget (`>= 1`).' };
      }
      const { config, result } = service.updateConfig({ budget_div: amount }, `discord:${userLabel}`);
      const unit = getItemMetadata(config.anchor_currency_id).shortName;
      return {
        content: `Updated bankroll budget to **${fmtInt(config.budget_div)} ${unit}** (re-solved ${result.opportunities.length} opportunities in ${result.stats.solve_ms}ms and pushed to web dashboards).`,
      };
    }

    case 'currency': {
      const currencyId = String(options.currency ?? '').trim();
      const opt = getAnchorCurrencyOption(currencyId);
      if (opt.id !== currencyId) {
        return { content: 'Please pick one of Divine Orb, Chaos Orb, or Exalted Orb.' };
      }
      const curCfg = service.getConfig();
      const budgetOpt = options.budget != null ? Math.floor(Number(options.budget)) : opt.defaultBudget;
      const nextBudget = Number.isFinite(budgetOpt) && budgetOpt >= 1 ? budgetOpt : opt.defaultBudget;
      const nextBridges = curCfg.bridge_currencies.includes(opt.id)
        ? curCfg.bridge_currencies
        : [...curCfg.bridge_currencies, opt.id];
      const { config, result } = service.updateConfig(
        {
          anchor_currency_id: opt.id,
          budget_div: nextBudget,
          bridge_currencies: nextBridges,
        },
        `discord:${userLabel}`,
      );
      return {
        content: `Switched starting currency to **${opt.label}** with budget **${fmtInt(config.budget_div)} ${opt.shortName}** (re-solved ${result.opportunities.length} opportunities in ${result.stats.solve_ms}ms and pushed to web dashboards).`,
      };
    }

    case 'maxsteps': {
      const steps = Math.floor(Number(options.steps));
      if (!Number.isFinite(steps) || steps < 2 || steps > 5) {
        return { content: 'Please provide `steps` between `2` and `5`.' };
      }
      const { config, result } = service.updateConfig({ max_steps: steps }, `discord:${userLabel}`);
      return {
        content: `Updated max hops to **${config.max_steps} steps** (re-solved ${result.opportunities.length} opportunities in ${result.stats.solve_ms}ms and pushed to web dashboards).`,
      };
    }

    case 'gold': {
      const mode = String(options.mode ?? '').toLowerCase();
      if (mode !== 'on' && mode !== 'off') {
        return { content: 'Please specify `on` or `off`.' };
      }
      const enabled = mode === 'on';
      const { config, result } = service.updateConfig(
        { gold_efficiency_enabled: enabled },
        `discord:${userLabel}`,
      );
      return {
        content: `Gold Efficiency mode is now **${config.gold_efficiency_enabled ? 'ON' : 'OFF'}** (re-solved ${result.opportunities.length} opportunities in ${result.stats.solve_ms}ms and pushed to web dashboards).`,
      };
    }

    case 'freshness': {
      const minutes = Math.floor(Number(options.minutes));
      if (!Number.isFinite(minutes) || minutes < 1 || minutes > 180) {
        return { content: 'Please provide `minutes` between `1` and `180`.' };
      }
      const { config, result } = service.updateConfig(
        {
          freshness_ttl_minutes: minutes,
          bridge_freshness_ttl_minutes: minutes,
          target_freshness_ttl_minutes: minutes,
        },
        `discord:${userLabel}`,
      );
      return {
        content: `Updated live OCR freshness TTL to **${config.freshness_ttl_minutes} minutes** (re-solved ${result.opportunities.length} opportunities in ${result.stats.solve_ms}ms and pushed to web dashboards).`,
      };
    }

    case 'scan': {
      const result = service.recompute('manual_scan', `discord:${userLabel}`);
      const embed = buildTopScanEmbed(result, service.getConfig(), dashboardUrl);
      return { embeds: [embed] };
    }

    case 'pair': {
      const itemName = String(options.item_name ?? '').trim();
      if (!itemName) {
        return { content: 'Please provide an `item_name` (e.g. `Chaos`, `Annul`, `Omen`).' };
      }
      const embed = buildPairAnalysisEmbed(service, itemName, dashboardUrl);
      return { embeds: [embed] };
    }

    default:
      return { content: `Unknown command: \`${commandName}\`` };
  }
}
