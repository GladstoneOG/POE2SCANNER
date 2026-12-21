import { useEffect, useMemo, useState } from 'react';
import { getItemMetadata, type Opportunity, type ScannerConfig, type UserIdentity } from '@poe2-scanner/shared';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Coins,
  Hammer,
  Radio,
  RefreshCw,
  Settings,
  Sparkles,
  TrendingUp,
  User,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { useScannerStream } from './hooks/useScannerStream';
import {
  fetchMe,
  getSavedNickname,
  rejectLiveBook,
  setSavedNickname,
  toggleClaim,
  triggerManualScan,
  updateConfig,
} from './lib/api';
import { QuickControlsBar } from './components/QuickControlsBar';
import { OpportunitiesTable } from './components/OpportunitiesTable';
import { OpportunityDrawer } from './components/OpportunityDrawer';
import { LiveCoveragePanel } from './components/LiveCoveragePanel';
import { SettingsPanel } from './components/SettingsPanel';
import { CraftingGuidePanel } from './components/CraftingGuidePanel';
import { formatInt, formatWibDateTime, formatWibTime } from './lib/format';

type TabKey = 'opportunities' | 'crafting' | 'coverage' | 'settings';

export function App() {
  const stream = useScannerStream();
  const [activeTab, setActiveTab] = useState<TabKey>('opportunities');
  const [selectedOppId, setSelectedOppId] = useState<string | null>(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('opp');
  });
  const [identity, setIdentity] = useState<UserIdentity>({
    name: getSavedNickname(),
    login: null,
    source: 'fallback',
  });
  const [editingNick, setEditingNick] = useState(false);
  const [nickDraft, setNickDraft] = useState(getSavedNickname());
  const [scanning, setScanning] = useState(false);

  useEffect(() => {
    fetchMe()
      .then((res) => {
        setIdentity(res.identity);
        if (res.identity.source === 'fallback') {
          setNickDraft(res.identity.name);
        }
      })
      .catch(() => {});
  }, []);

  const currentUser = identity.source === 'tailscale' ? identity.name : getSavedNickname();

  const selectedOpp: Opportunity | null = useMemo(() => {
    if (!selectedOppId || !stream.result) return null;
    return stream.result.opportunities.find((o) => o.id === selectedOppId) ?? null;
  }, [selectedOppId, stream.result]);

  const selectedClaim = useMemo(() => {
    if (!selectedOppId) return null;
    return stream.claims.find((c) => c.opportunity_id === selectedOppId) ?? null;
  }, [selectedOppId, stream.claims]);

  const handleSelectOpp = (opp: Opportunity) => {
    setSelectedOppId(opp.id);
    const url = new URL(window.location.href);
    url.searchParams.set('opp', opp.id);
    window.history.replaceState({}, '', url.toString());
  };

  const handleCloseDrawer = () => {
    setSelectedOppId(null);
    const url = new URL(window.location.href);
    url.searchParams.delete('opp');
    window.history.replaceState({}, '', url.toString());
  };

  const handleToggleClaim = async (oppId: string) => {
    try {
      await toggleClaim(oppId, currentUser);
    } catch (err) {
      console.error('Claim toggle failed:', err);
    }
  };

  const handleManualScan = async () => {
    setScanning(true);
    try {
      await triggerManualScan();
    } finally {
      setScanning(false);
    }
  };

  const handleSaveConfig = async (patch: Partial<ScannerConfig>) => {
    await updateConfig(patch);
  };

  const handleRejectBook = async (haveId: string, wantId: string, league: string) => {
    await rejectLiveBook(haveId, wantId, league);
  };

  const handleSaveNickname = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = nickDraft.trim() || 'Trader';
    setSavedNickname(cleaned);
    setIdentity({ name: cleaned, login: null, source: 'fallback' });
    setEditingNick(false);
  };

  const stats = stream.result?.stats;
  const poller = stream.poller;
  const freshLiveCount = stats?.active_live_books ?? 0;
  const opportunities = stream.result?.opportunities ?? [];

  const pollerTooltip = useMemo(() => {
    if (!poller) return 'Hourly GGG API poller status unavailable';
    const lines: string[] = [`Status: ${poller.status.toUpperCase()}`];
    if (poller.last_poll_at) {
      lines.push(`Last poll: ${formatWibDateTime(poller.last_poll_at)}`);
    }
    if (poller.last_success_at) {
      lines.push(`Last success: ${formatWibDateTime(poller.last_success_at)}`);
    }
    if (poller.last_ingested_hour_ts) {
      const mkt = poller.last_market_count != null ? ` (${poller.last_market_count} markets)` : '';
      lines.push(`Last ingested bucket: ${formatWibDateTime(poller.last_ingested_hour_ts)}${mkt}`);
    }
    if (poller.next_poll_at) {
      lines.push(`Next poll: ${formatWibDateTime(poller.next_poll_at)}`);
    }
    if (poller.last_error) {
      lines.push(`Error: ${poller.last_error}`);
    }
    return lines.join('\n');
  }, [poller]);

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100">
      {/* Top Bar (flat, zero GPU blur) */}
      <header className="sticky top-0 z-30 border-b border-zinc-800 bg-zinc-950/95">
        <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-3 px-4 py-2.5">
          {/* Title & League Selector */}
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-amber-500 text-zinc-950">
              <Coins className="h-4 w-4" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-sm font-bold tracking-tight text-zinc-100 sm:text-base">
                  PoE 2 Exchange Scanner
                </h1>
                <select
                  aria-label="Select PoE 2 League"
                  value={stream.config.league}
                  onChange={(e) => void handleSaveConfig({ league: e.target.value })}
                  className="rounded border border-zinc-700 bg-zinc-900 px-2 py-0.5 text-xs font-semibold text-amber-300 focus:border-amber-500 focus:outline-none"
                >
                  <option value="auto" className="bg-zinc-950 text-zinc-100">
                    Auto: {stats?.league ?? 'Standard'}
                  </option>
                  {stream.leagues.some((l) => l.status === 'active') && (
                    <optgroup label="Active Leagues" className="bg-zinc-950 text-zinc-400">
                      {stream.leagues
                        .filter((l) => l.status === 'active')
                        .map((l) => (
                          <option
                            key={l.name}
                            value={l.name}
                            className="bg-zinc-950 text-zinc-100"
                          >
                            {l.name} ({l.market_count})
                          </option>
                        ))}
                    </optgroup>
                  )}
                  {stream.leagues.some((l) => l.status === 'past') && (
                    <optgroup label="Past Leagues (Cached)" className="bg-zinc-950 text-zinc-400">
                      {stream.leagues
                        .filter((l) => l.status === 'past')
                        .map((l) => (
                          <option
                            key={l.name}
                            value={l.name}
                            className="bg-zinc-950 text-zinc-100"
                          >
                            {l.name} ({l.market_count})
                          </option>
                        ))}
                    </optgroup>
                  )}
                </select>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-[11px] text-zinc-400">
                <span>
                  {stats?.latest_hour_ts
                    ? `GGG Snapshot: ${formatWibTime(stats.latest_hour_ts)}`
                    : 'Waiting for snapshot…'}
                </span>
                {poller && (
                  <>
                    <span>·</span>
                    <span
                      title={pollerTooltip}
                      className={`inline-flex cursor-help items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium ${
                        poller.status === 'ok'
                          ? 'bg-emerald-500/15 text-emerald-300'
                          : poller.status === 'error'
                            ? 'bg-rose-500/15 text-rose-300'
                            : poller.status === 'waiting'
                              ? 'bg-amber-500/15 text-amber-300'
                              : poller.status === 'polling'
                                ? 'bg-sky-500/15 text-sky-300'
                                : 'bg-zinc-800 text-zinc-400'
                      }`}
                    >
                      {poller.status === 'ok' ? (
                        <CheckCircle2 className="h-3 w-3" />
                      ) : poller.status === 'error' ? (
                        <AlertTriangle className="h-3 w-3" />
                      ) : poller.status === 'polling' ? (
                        <RefreshCw className="h-3 w-3 animate-spin" />
                      ) : (
                        <Clock className="h-3 w-3" />
                      )}
                      {poller.status === 'ok'
                        ? `Poll OK${poller.last_poll_at ? ` · ${formatWibTime(poller.last_poll_at)}` : ''}`
                        : poller.status === 'error'
                          ? `Poll Failed${poller.consecutive_failures > 1 ? ` (×${poller.consecutive_failures})` : ''}${poller.last_poll_at ? ` · ${formatWibTime(poller.last_poll_at)}` : ''}`
                          : poller.status === 'waiting'
                            ? `CDN Pending${poller.last_poll_at ? ` · ${formatWibTime(poller.last_poll_at)}` : ''}`
                            : poller.status === 'polling'
                              ? 'Polling GGG…'
                              : 'Poll Idle'}
                    </span>
                  </>
                )}
                {stats && (
                  <>
                    <span>·</span>
                    <span className="font-mono text-zinc-300">{stats.node_count} items</span>
                    <span>·</span>
                    <span className="font-mono text-emerald-400">{stats.solve_ms}ms</span>
                  </>
                )}
              </div>
            </div>
          </div>

          {/* Right Controls */}
          <div className="flex flex-wrap items-center gap-2">
            <div
              className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                stream.connected
                  ? 'bg-emerald-500/15 text-emerald-300'
                  : 'bg-amber-500/15 text-amber-300'
              }`}
            >
              {stream.connected ? <Wifi className="h-3.5 w-3.5" /> : <WifiOff className="h-3.5 w-3.5" />}
              {stream.connected ? 'LIVE WS' : 'RECONNECTING'}
            </div>

            {identity.source === 'tailscale' ? (
              <div
                className="inline-flex items-center gap-1.5 rounded border border-zinc-800 bg-zinc-900 px-2.5 py-1 text-xs text-zinc-200"
                title={`Tailscale: ${identity.login ?? identity.name}`}
              >
                <User className="h-3.5 w-3.5 text-sky-400" />
                <span>{identity.name}</span>
                <span className="rounded bg-sky-500/20 px-1 text-[10px] text-sky-300">TS</span>
              </div>
            ) : editingNick ? (
              <form onSubmit={handleSaveNickname} className="inline-flex items-center gap-1">
                <input
                  type="text"
                  value={nickDraft}
                  onChange={(e) => setNickDraft(e.target.value)}
                  className="w-28 rounded border border-amber-500 bg-zinc-900 px-2 py-1 text-xs text-zinc-100 focus:outline-none"
                  autoFocus
                />
                <button
                  type="submit"
                  className="rounded bg-amber-500 px-2 py-1 text-xs font-semibold text-zinc-950"
                >
                  OK
                </button>
              </form>
            ) : (
              <button
                type="button"
                onClick={() => setEditingNick(true)}
                className="inline-flex items-center gap-1.5 rounded border border-zinc-800 bg-zinc-900 px-2.5 py-1 text-xs text-zinc-300 hover:border-zinc-700 hover:text-zinc-100"
              >
                <User className="h-3.5 w-3.5 text-amber-400" />
                {currentUser}
              </button>
            )}

            <button
              type="button"
              onClick={() => void handleManualScan()}
              disabled={scanning}
              className="inline-flex items-center gap-1.5 rounded border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-xs font-medium text-zinc-200 hover:border-zinc-600 hover:text-white disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${scanning ? 'animate-spin' : ''}`} />
              Re-Solve
            </button>
          </div>
        </div>

        {/* Navigation Tabs */}
        <div className="mx-auto flex max-w-[1440px] items-center justify-between border-t border-zinc-900 px-4">
          <nav className="flex gap-1">
            {(
              [
                ['opportunities', 'Opportunities', TrendingUp],
                ['crafting', 'Crafting Guide', Hammer],
                ['coverage', 'Live Coverage', Radio],
                ['settings', 'Settings', Settings],
              ] as const
            ).map(([key, label, Icon]) => (
              <button
                key={key}
                type="button"
                onClick={() => setActiveTab(key)}
                className={`inline-flex items-center gap-1.5 border-b-2 px-3.5 py-2 text-xs font-semibold ${
                  activeTab === key
                    ? 'border-amber-400 text-amber-300'
                    : 'border-transparent text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {label}
                {key === 'coverage' && freshLiveCount > 0 && (
                  <span className="rounded-full bg-emerald-500/20 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300">
                    {freshLiveCount}
                  </span>
                )}
              </button>
            ))}
          </nav>

          <div className="hidden items-center gap-3 text-[11px] text-zinc-400 md:flex">
            <span>
              Budget:{' '}
              <strong className="font-mono text-amber-300">
                {formatInt(stream.config.budget_div)}{' '}
                {getItemMetadata(stream.config.anchor_currency_id).shortName}
              </strong>
            </span>
            <span>
              Hops: <strong className="font-mono text-zinc-200">{stream.config.max_steps}</strong>
            </span>
            <span>
              Alpha: <strong className="font-mono text-zinc-200">{Math.round(stream.config.volume_alpha * 100)}%</strong>
            </span>
            {stream.config.gold_efficiency_enabled && (
              <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-amber-300">Gold ON</span>
            )}
          </div>
        </div>
      </header>

      {/* Live WebSocket Event Toast */}
      {stream.lastEventBanner && (
        <div className="mx-auto max-w-[1440px] px-4 pt-2.5">
          <div className="flex items-center gap-2 rounded border border-emerald-500/40 bg-emerald-950/35 px-3 py-1.5 text-xs text-emerald-200">
            <Sparkles className="h-3.5 w-3.5 text-emerald-400" />
            {stream.lastEventBanner}
          </div>
        </div>
      )}

      {/* Main Content */}
      <main className="mx-auto max-w-[1440px] px-4 py-3.5">
        {stream.loading && !stream.result ? (
          <div className="flex h-64 items-center justify-center gap-2 text-sm text-zinc-400">
            <Activity className="h-5 w-5 animate-pulse text-amber-400" />
            Loading market graph from SQLite…
          </div>
        ) : activeTab === 'opportunities' ? (
          <div className="space-y-3">
            <QuickControlsBar
              config={stream.config}
              topOpportunity={opportunities[0] ?? null}
              liveBookCount={freshLiveCount}
              totalOpportunities={opportunities.length}
              onUpdateConfig={handleSaveConfig}
              onSelectTop={handleSelectOpp}
            />
            <OpportunitiesTable
              opportunities={opportunities}
              config={stream.config}
              claims={stream.claims}
              currentUser={currentUser}
              nowSec={stream.nowSec}
              selectedId={selectedOppId}
              onSelect={handleSelectOpp}
              onToggleClaim={(id) => void handleToggleClaim(id)}
            />
          </div>
        ) : activeTab === 'crafting' ? (
          <CraftingGuidePanel />
        ) : activeTab === 'coverage' ? (
          <LiveCoveragePanel
            liveBooks={stream.liveBooks}
            staleWantedLegs={stream.result?.stale_wanted_legs ?? []}
            config={stream.config}
            nowSec={stream.nowSec}
            onRejectBook={handleRejectBook}
          />
        ) : (
          <SettingsPanel
            config={stream.config}
            leagues={stream.leagues}
            onSaveConfig={handleSaveConfig}
          />
        )}
      </main>

      {/* Opportunity Detail & Live Order Book Drawer */}
      <OpportunityDrawer
        opportunity={selectedOpp}
        claim={selectedClaim}
        currentUser={currentUser}
        nowSec={stream.nowSec}
        onClose={handleCloseDrawer}
        onToggleClaim={(id) => void handleToggleClaim(id)}
        onRejectBook={handleRejectBook}
      />
    </div>
  );
}

export default App;
