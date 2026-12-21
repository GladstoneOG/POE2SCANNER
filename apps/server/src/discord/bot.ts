import {
  Client,
  Events,
  GatewayIntentBits,
  REST,
  Routes,
  type ChatInputCommandInteraction,
  type TextBasedChannel,
} from 'discord.js';
import type { Opportunity, ScannerConfig, SolverResult } from '@poe2-scanner/shared';
import type { RecomputeReason, ScannerService } from '../state/scannerService.js';
import {
  buildOpportunityAlertEmbed,
  buildSlashCommands,
  executeSlashCommand,
} from './commands.js';

export interface DiscordBotOptions {
  service: ScannerService;
  token?: string;
  clientId?: string;
  guildId?: string;
  alertChannelId?: string;
  dashboardUrl?: string;
  logger?: { info: (msg: string) => void; warn: (msg: string) => void };
}

/**
 * Select alert-worthy opportunities on `hourly_poll` or `ocr_push` while enforcing
 * profit/ROI thresholds, falling-knife safety, and per-opportunity cooldown deduplication.
 */
export function selectAlertableOpportunities(
  opportunities: Opportunity[],
  config: ScannerConfig,
  reason: 'hourly_poll' | 'ocr_push',
  cooldownMap: Map<string, number>,
  nowSec = Math.floor(Date.now() / 1000),
  maxPerBurst = 3,
): Opportunity[] {
  const cooldownSec = Math.max(1, config.alert_cooldown_minutes) * 60;

  // Prune expired cooldown entries
  for (const [id, lastSent] of cooldownMap) {
    if (nowSec - lastSent >= cooldownSec) cooldownMap.delete(id);
  }

  const eligible = opportunities.filter((opp) => {
    if (opp.has_crashing_leg) return false;
    const profitTrueDiv = opp.est_net_profit_true_div ?? opp.est_net_profit_div;
    if (profitTrueDiv < config.alert_min_profit_div) return false;
    if (opp.roi_pct < config.alert_min_roi_pct) return false;
    if (reason === 'ocr_push' && !opp.has_live_override) return false;

    const lastSent = cooldownMap.get(opp.id);
    if (lastSent !== undefined && nowSec - lastSent < cooldownSec) return false;
    return true;
  });

  // Prioritize live-verified chains first, then highest Est. Net Profit (true Div eq.)
  eligible.sort((a, b) => {
    if (a.has_live_override !== b.has_live_override) {
      return a.has_live_override ? -1 : 1;
    }
    return (
      (b.est_net_profit_true_div ?? b.est_net_profit_div) -
      (a.est_net_profit_true_div ?? a.est_net_profit_div)
    );
  });

  const picked = eligible.slice(0, maxPerBurst);
  for (const opp of picked) {
    cooldownMap.set(opp.id, nowSec);
  }
  return picked;
}

export class DiscordScannerBot {
  private client: Client | null = null;
  private readonly cooldownMap = new Map<string, number>();
  private readonly dashboardUrl: string;
  private readonly logger: { info: (msg: string) => void; warn: (msg: string) => void };
  private updateHandler:
    | ((evt: { reason: RecomputeReason; result: SolverResult }) => void)
    | null = null;

  constructor(private readonly opts: DiscordBotOptions) {
    this.dashboardUrl = opts.dashboardUrl ?? '';
    this.logger = opts.logger ?? console;
  }

  public async start(): Promise<void> {
    const token = this.opts.token?.trim();
    if (!token) {
      this.logger.info('[Discord] DISCORD_BOT_TOKEN not set — running without Discord bot.');
      return;
    }

    const clientId = this.opts.clientId?.trim();
    const guildId = this.opts.guildId?.trim();

    if (clientId) {
      await this.registerCommands(token, clientId, guildId);
    } else {
      this.logger.warn(
        '[Discord] DISCORD_CLIENT_ID not set — skipping slash command registration.',
      );
    }

    const client = new Client({
      intents: [GatewayIntentBits.Guilds],
    });
    this.client = client;

    client.once(Events.ClientReady, (readyClient) => {
      this.logger.info(`[Discord] Logged in as ${readyClient.user.tag}`);
    });

    client.on(Events.InteractionCreate, async (interaction) => {
      if (!interaction.isChatInputCommand()) return;
      await this.handleSlashCommand(interaction);
    });

    this.updateHandler = ({ reason, result }) => {
      if (reason !== 'hourly_poll' && reason !== 'ocr_push') return;
      void this.dispatchAlerts(reason, result);
    };
    this.opts.service.on('opportunities_updated', this.updateHandler);

    await client.login(token);
  }

  public async stop(): Promise<void> {
    if (this.updateHandler) {
      this.opts.service.off('opportunities_updated', this.updateHandler);
      this.updateHandler = null;
    }
    if (this.client) {
      await this.client.destroy();
      this.client = null;
    }
  }

  private async registerCommands(token: string, clientId: string, guildId?: string): Promise<void> {
    const rest = new REST({ version: '10' }).setToken(token);
    const body = buildSlashCommands().map((cmd) => cmd.toJSON());

    if (guildId) {
      await rest.put(Routes.applicationGuildCommands(clientId, guildId), { body });
      this.logger.info(
        `[Discord] Registered ${body.length} guild slash commands for guild ${guildId}`,
      );
    } else {
      await rest.put(Routes.applicationCommands(clientId), { body });
      this.logger.info(`[Discord] Registered ${body.length} global slash commands`);
    }
  }

  private async handleSlashCommand(interaction: ChatInputCommandInteraction): Promise<void> {
    try {
      await interaction.deferReply();
      const options: Record<string, string | number | boolean | null | undefined> = {
        divs: interaction.options.getNumber('divs'),
        currency: interaction.options.getString('currency'),
        budget: interaction.options.getInteger('budget'),
        steps: interaction.options.getInteger('steps'),
        mode: interaction.options.getString('mode'),
        minutes: interaction.options.getInteger('minutes'),
        item_name: interaction.options.getString('item_name'),
      };

      const userLabel = interaction.user.username || interaction.user.tag;
      const response = executeSlashCommand(
        this.opts.service,
        interaction.commandName,
        options,
        userLabel,
        this.dashboardUrl,
      );

      await interaction.editReply({
        content: response.content,
        embeds: response.embeds,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unexpected Discord command error';
      this.logger.warn(`[Discord] Command /${interaction.commandName} error: ${msg}`);
      if (interaction.deferred || interaction.replied) {
        await interaction.editReply({ content: `Command failed: ${msg}` }).catch(() => {});
      } else {
        await interaction.reply({ content: `Command failed: ${msg}`, ephemeral: true }).catch(() => {});
      }
    }
  }

  private async dispatchAlerts(
    reason: 'hourly_poll' | 'ocr_push',
    result: SolverResult,
  ): Promise<void> {
    const channelId = this.opts.alertChannelId?.trim();
    if (!channelId || !this.client || !this.client.isReady()) return;

    const config = this.opts.service.getConfig();
    const picked = selectAlertableOpportunities(
      result.opportunities,
      config,
      reason,
      this.cooldownMap,
    );
    if (picked.length === 0) return;

    try {
      const channel = await this.client.channels.fetch(channelId);
      if (!channel || !channel.isTextBased() || !('send' in channel)) {
        this.logger.warn(`[Discord] Alert channel ${channelId} is not a sendable text channel`);
        return;
      }

      const embeds = picked.map((opp) =>
        buildOpportunityAlertEmbed(opp, reason, this.dashboardUrl),
      );
      await (channel as TextBasedChannel & { send: (payload: { embeds: typeof embeds }) => Promise<unknown> }).send({
        embeds,
      });
      this.logger.info(`[Discord] Sent ${embeds.length} ${reason} alert embed(s) to #${channelId}`);
    } catch (err) {
      this.logger.warn(
        `[Discord] Failed to send alert embeds: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}
