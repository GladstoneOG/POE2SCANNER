import { useEffect, useState } from 'react';
import {
  ALL_ITEM_CATEGORIES,
  ANCHOR_CURRENCY_OPTIONS,
  DEFAULT_BRIDGE_CURRENCIES,
  ITEM_CATEGORY_LABELS,
  ITEM_IDS,
  getAnchorCurrencyOption,
  getItemMetadata,
  type ClientInfo,
  type ItemCategory,
  type LeagueInfo,
  type ScannerConfig,
} from '@poe2-scanner/shared';
import { Check, Copy, KeyRound, Plus, Save, Shield, UserCheck, UserX } from 'lucide-react';
import { createClient, fetchClients, toggleClientEnabled } from '../lib/api';

interface SettingsPanelProps {
  config: ScannerConfig;
  leagues: LeagueInfo[];
  onSaveConfig: (patch: Partial<ScannerConfig>) => Promise<void>;
}

const CANDIDATE_BRIDGES: string[] = Array.from(
  new Set([
    ...DEFAULT_BRIDGE_CURRENCIES,
    ITEM_IDS.REGAL,
    ITEM_IDS.VAAL,
    ITEM_IDS.ALCHEMY,
    ITEM_IDS.GREATER_CHAOS,
    ITEM_IDS.PERFECT_CHAOS,
    ITEM_IDS.GCP,
    ITEM_IDS.FRACTURING,
  ]),
);

export function SettingsPanel({ config, leagues, onSaveConfig }: SettingsPanelProps) {
  const [draft, setDraft] = useState<ScannerConfig>(config);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [clients, setClients] = useState<ClientInfo[]>([]);
  const [newClientName, setNewClientName] = useState('');
  const [issuedToken, setIssuedToken] = useState<{ name: string; token: string } | null>(null);
  const [copiedToken, setCopiedToken] = useState(false);

  useEffect(() => {
    setDraft(config);
  }, [config]);

  useEffect(() => {
    fetchClients()
      .then((res) => setClients(res.clients))
      .catch(() => {});
  }, []);

  const anchorOpt = getAnchorCurrencyOption(draft.anchor_currency_id);
  const anchorUnit = getItemMetadata(draft.anchor_currency_id).shortName;

  const handleAnchorChange = (currencyId: string) => {
    const nextOpt = getAnchorCurrencyOption(currencyId);
    setDraft((prev) => ({
      ...prev,
      anchor_currency_id: nextOpt.id,
      budget_div: nextOpt.defaultBudget,
      bridge_currencies: prev.bridge_currencies.includes(nextOpt.id)
        ? prev.bridge_currencies
        : [...prev.bridge_currencies, nextOpt.id],
    }));
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setSavedNotice(null);
    try {
      await onSaveConfig({
        ...draft,
        budget_div: Math.max(1, Math.floor(draft.budget_div)),
      });
      setSavedNotice('Saved to SQLite, re-solved, and broadcast live.');
      window.setTimeout(() => setSavedNotice(null), 4000);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save config');
    } finally {
      setSaving(false);
    }
  };

  const toggleBridge = (id: string) => {
    if (id === draft.anchor_currency_id) return;
    setDraft((prev) => {
      const has = prev.bridge_currencies.includes(id);
      return {
        ...prev,
        bridge_currencies: has
          ? prev.bridge_currencies.filter((x) => x !== id)
          : [...prev.bridge_currencies, id],
      };
    });
  };

  const toggleCategory = (cat: ItemCategory) => {
    setDraft((prev) => {
      const has = prev.enabled_categories.includes(cat);
      return {
        ...prev,
        enabled_categories: has
          ? prev.enabled_categories.filter((c) => c !== cat)
          : [...prev.enabled_categories, cat],
      };
    });
  };

  const handleAddClient = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = newClientName.trim();
    if (!name) return;
    try {
      const res = await createClient(name);
      setClients((prev) => [...prev, res.client]);
      setIssuedToken({ name: res.client.client_name, token: res.token });
      setNewClientName('');
      setCopiedToken(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create client');
    }
  };

  const handleToggleClient = async (client: ClientInfo) => {
    try {
      const res = await toggleClientEnabled(client.id, !client.enabled);
      setClients(res.clients);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update client');
    }
  };

  const copyToken = async () => {
    if (!issuedToken) return;
    await navigator.clipboard.writeText(issuedToken.token);
    setCopiedToken(true);
    window.setTimeout(() => setCopiedToken(false), 2000);
  };

  const numField = (
    label: string,
    key: keyof ScannerConfig,
    step = 'any',
    min?: number,
    max?: number,
    hint?: string,
  ) => (
    <label className="block space-y-1">
      <span className="text-xs font-medium text-zinc-300">{label}</span>
      <input
        type="number"
        step={step}
        min={min}
        max={max}
        value={Number(draft[key])}
        onChange={(e) =>
          setDraft((prev) => ({
            ...prev,
            [key]: e.target.value === '' ? 0 : Number(e.target.value),
          }))
        }
        className="w-full rounded border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 font-mono text-xs text-zinc-100 focus:border-amber-500 focus:outline-none"
      />
      {hint && <span className="block text-[10px] text-zinc-500">{hint}</span>}
    </label>
  );

  return (
    <div className="space-y-5">
      <form onSubmit={handleSave} className="space-y-4">
        {error && (
          <div className="rounded border border-rose-500/40 bg-rose-950/30 px-3 py-2 text-xs text-rose-300">
            {error}
          </div>
        )}
        {savedNotice && (
          <div className="rounded border border-emerald-500/40 bg-emerald-950/30 px-3 py-2 text-xs text-emerald-300">
            {savedNotice}
          </div>
        )}

        <div className="rounded-lg border border-zinc-800 bg-zinc-900 p-4">
          <h3 className="mb-3 text-sm font-semibold text-zinc-100">Solver &amp; Bankroll</h3>
          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-4">
            <label className="block space-y-1">
              <span className="text-xs font-medium text-zinc-300">Active League</span>
              <select
                value={draft.league}
                onChange={(e) => setDraft((prev) => ({ ...prev, league: e.target.value }))}
                className="w-full rounded border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-100 focus:border-amber-500 focus:outline-none"
              >
                <option value="auto">Auto (highest active volume)</option>
                {leagues.some((l) => l.status === 'active') && (
                  <optgroup label="Active Leagues (GGG Official)">
                    {leagues
                      .filter((l) => l.status === 'active')
                      .map((l) => (
                        <option key={l.name} value={l.name}>
                          {l.name} ({l.market_count} pairs)
                        </option>
                      ))}
                  </optgroup>
                )}
                {leagues.some((l) => l.status === 'past') && (
                  <optgroup label="Past Leagues (Cached in SQLite)">
                    {leagues
                      .filter((l) => l.status === 'past')
                      .map((l) => (
                        <option key={l.name} value={l.name}>
                          {l.name} ({l.market_count} pairs)
                        </option>
                      ))}
                  </optgroup>
                )}
              </select>
            </label>

            <label className="block space-y-1">
              <span className="text-xs font-medium text-zinc-300">Starting Currency (Anchor)</span>
              <select
                value={draft.anchor_currency_id}
                onChange={(e) => handleAnchorChange(e.target.value)}
                className="w-full rounded border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-100 focus:border-amber-500 focus:outline-none"
              >
                {ANCHOR_CURRENCY_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label} ({opt.shortName})
                  </option>
                ))}
              </select>
              <span className="block text-[10px] text-zinc-500">
                All cycles start and end in this currency
              </span>
            </label>

            {numField(
              `Bankroll Budget (${anchorUnit})`,
              'budget_div',
              String(anchorOpt.budgetStep),
              1,
              1000000,
              `Max whole-unit ${anchorOpt.label} capital`,
            )}
            {numField('Max Hops (max_steps)', 'max_steps', '1', 2, 5, '2 to 5 steps (default 4)')}
            {numField('Per-Hop Hurdle (%)', 'per_hop_hurdle_pct', '0.1', 0, 20, 'Extra required ROI per hop past step 2')}
            {numField('Volume Alpha (0.01–1.0)', 'volume_alpha', '0.01', 0.01, 1, 'Max hourly market share (default 0.12)')}
            {numField('Min Leg Volume (Div/h)', 'min_leg_volume_div', '1', 0, 10000, 'Always measured in Divine eq./h to block dead markets')}
            {numField('Min ROI (%)', 'min_roi_pct', '0.5', 0, 500, 'Minimum realized integer ROI to surface')}

            <label className="flex items-center justify-between rounded border border-zinc-800 bg-zinc-950 px-3 py-2">
              <div>
                <span className="block text-xs font-medium text-zinc-200">Gold Efficiency Mode</span>
                <span className="text-[10px] text-zinc-500">Show &amp; sort {anchorUnit} / 10k Gold</span>
              </div>
              <input
                type="checkbox"
                checked={draft.gold_efficiency_enabled}
                onChange={(e) =>
                  setDraft((prev) => ({ ...prev, gold_efficiency_enabled: e.target.checked }))
                }
                className="h-4 w-4 accent-amber-500"
              />
            </label>
          </div>
        </div>

        <div className="rounded-lg border border-zinc-800 bg-zinc-900 p-4">
          <h3 className="mb-3 text-sm font-semibold text-zinc-100">
            Live OCR Freshness, Risk Guards &amp; Discord Alerts
          </h3>
          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-4">
            {numField('Global Freshness TTL (min)', 'freshness_ttl_minutes', '1', 1, 180)}
            {numField('Bridge Pair TTL (min)', 'bridge_freshness_ttl_minutes', '1', 1, 180, 'Fast-moving bridges (e.g. 8m)')}
            {numField('Target Category TTL (min)', 'target_freshness_ttl_minutes', '1', 1, 180, 'Slower target items (e.g. 30m)')}
            {numField('OCR Outlier Max Multiplier', 'ocr_outlier_max_multiplier', '0.5', 1.5, 20, 'Quarantine >3x off hourly VWAP')}
            {numField('Falling-Knife Threshold (%)', 'falling_knife_threshold_pct', '1', -80, -1, 'Default -8% over 12h–24h')}
            {numField('Spike Z-Score Threshold', 'spike_zscore_threshold', '0.1', 1, 10, '72h rolling stddev anomaly')}
            {numField('Alert Min Profit (Div eq.)', 'alert_min_profit_div', '0.5', 0, 1000, 'Measured in Divine Orb equivalents')}
            {numField('Alert Min ROI (%)', 'alert_min_roi_pct', '0.5', 0, 500)}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div className="rounded-lg border border-zinc-800 bg-zinc-900 p-4">
            <h3 className="mb-1 text-sm font-semibold text-zinc-100">Bridge Currencies</h3>
            <p className="mb-3 text-xs text-zinc-400">
              Liquid routing hubs allowed as intermediate hops across multi-step cycles
            </p>
            <div className="flex flex-wrap gap-1.5">
              {CANDIDATE_BRIDGES.map((id) => {
                const meta = getItemMetadata(id);
                const active = draft.bridge_currencies.includes(id);
                const isAnchor = id === draft.anchor_currency_id;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => toggleBridge(id)}
                    className={`rounded border px-2.5 py-1 text-xs font-medium ${
                      active
                        ? 'border-amber-500/50 bg-amber-500/15 text-amber-200'
                        : 'border-zinc-800 bg-zinc-950 text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    {meta.name} {isAnchor && '(Anchor)'}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="rounded-lg border border-zinc-800 bg-zinc-900 p-4">
            <h3 className="mb-1 text-sm font-semibold text-zinc-100">Enabled Solver Categories</h3>
            <p className="mb-3 text-xs text-zinc-400">
              Toggle item buckets included in arbitrage, spread, and cross-base scanning
            </p>
            <div className="grid grid-cols-2 gap-1.5">
              {ALL_ITEM_CATEGORIES.map((cat) => {
                const active = draft.enabled_categories.includes(cat);
                return (
                  <label
                    key={cat}
                    className={`flex cursor-pointer items-center gap-2 rounded border px-2.5 py-1.5 text-xs ${
                      active
                        ? 'border-zinc-700 bg-zinc-800/70 text-zinc-100'
                        : 'border-zinc-800 bg-zinc-950 text-zinc-500'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={active}
                      onChange={() => toggleCategory(cat)}
                      className="accent-amber-500"
                    />
                    {ITEM_CATEGORY_LABELS[cat]}
                  </label>
                );
              })}
            </div>
          </div>
        </div>

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-1.5 rounded bg-amber-500 px-4 py-2 text-xs font-semibold text-zinc-950 hover:bg-amber-400 disabled:opacity-50"
          >
            <Save className="h-4 w-4" />
            {saving ? 'Saving & Re-Solving…' : 'Save Settings & Re-Solve Live'}
          </button>
        </div>
      </form>

      {/* OCR Companion Clients */}
      <div className="rounded-lg border border-zinc-800 bg-zinc-900 p-4">
        <div className="mb-3">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-zinc-100">
            <KeyRound className="h-4 w-4 text-amber-400" />
            OCR Companion Clients (Friend Bearer Tokens)
          </h3>
          <p className="text-xs text-zinc-400">
            Personal tokens for <code className="text-zinc-300">POST /api/ocr/push</code> attribution &amp; revocation
          </p>
        </div>

        <form onSubmit={handleAddClient} className="mb-4 flex gap-2">
          <input
            type="text"
            value={newClientName}
            onChange={(e) => setNewClientName(e.target.value)}
            placeholder="Friend nickname (e.g. Alex, Sam)..."
            className="max-w-xs flex-1 rounded border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-100 focus:border-amber-500 focus:outline-none"
          />
          <button
            type="submit"
            className="inline-flex items-center gap-1 rounded border border-amber-500/40 bg-amber-500/15 px-3 py-1.5 text-xs font-medium text-amber-200 hover:bg-amber-500/25"
          >
            <Plus className="h-3.5 w-3.5" /> Generate Token
          </button>
        </form>

        {issuedToken && (
          <div className="mb-4 rounded border border-emerald-500/40 bg-emerald-950/25 p-3 text-xs">
            <div className="font-semibold text-emerald-300">
              Token created for {issuedToken.name} (shown once — copy now!):
            </div>
            <div className="mt-1.5 flex items-center gap-2">
              <code className="flex-1 overflow-x-auto rounded bg-zinc-950 px-2.5 py-1.5 font-mono text-[11px] text-amber-300">
                {issuedToken.token}
              </code>
              <button
                type="button"
                onClick={() => void copyToken()}
                className="inline-flex items-center gap-1 rounded bg-zinc-800 px-2.5 py-1.5 text-zinc-200 hover:bg-zinc-700"
              >
                {copiedToken ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                {copiedToken ? 'Copied' : 'Copy'}
              </button>
            </div>
          </div>
        )}

        {clients.length === 0 ? (
          <div className="text-xs text-zinc-500">
            No OCR clients registered yet. Create one above or run{' '}
            <code className="text-zinc-300">npm.cmd run client:add -- Alex</code>.
          </div>
        ) : (
          <div className="divide-y divide-zinc-800 rounded border border-zinc-800 bg-zinc-950">
            {clients.map((c) => (
              <div key={c.id} className="flex items-center justify-between px-3 py-2 text-xs">
                <div className="flex items-center gap-2">
                  <Shield className={`h-3.5 w-3.5 ${c.enabled ? 'text-emerald-400' : 'text-zinc-600'}`} />
                  <span className="font-medium text-zinc-200">{c.client_name}</span>
                  <span className="text-[11px] text-zinc-500">
                    {c.last_seen_at
                      ? `Last push ${new Date(c.last_seen_at * 1000).toLocaleString()}`
                      : 'Never pushed yet'}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => void handleToggleClient(c)}
                  className={`inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium ${
                    c.enabled
                      ? 'bg-emerald-500/15 text-emerald-300 hover:bg-rose-500/20 hover:text-rose-300'
                      : 'bg-zinc-800 text-zinc-400 hover:bg-emerald-500/20 hover:text-emerald-300'
                  }`}
                >
                  {c.enabled ? <UserCheck className="h-3 w-3" /> : <UserX className="h-3 w-3" />}
                  {c.enabled ? 'Enabled' : 'Revoked'}
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
