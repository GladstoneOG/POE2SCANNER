import type {
  ClientInfo,
  CraftingBaseItem,
  CraftingItemClass,
  CraftingMarketRates,
  CraftingSolveRequest,
  CraftingSolveResponse,
  FlipClaim,
  HistoryPoint,
  ItemMetadata,
  LeagueInfo,
  LiveOrderBook,
  ParsedPoe2Item,
  PollerStatus,
  ResolvedModGroup,
  ScannerConfig,
  SolverResult,
  UserIdentity,
} from '@poe2-scanner/shared';

const NICKNAME_KEY = 'poe2_scanner_nickname';
const PASSCODE_KEY = 'poe2_scanner_passcode';

export function getSavedNickname(): string {
  return localStorage.getItem(NICKNAME_KEY) || 'Trader';
}

export function setSavedNickname(name: string): void {
  localStorage.setItem(NICKNAME_KEY, name.trim() || 'Trader');
}

export function getSavedPasscode(): string {
  return localStorage.getItem(PASSCODE_KEY) || '';
}

export function setSavedPasscode(code: string): void {
  localStorage.setItem(PASSCODE_KEY, code);
}

function authHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Scanner-User': getSavedNickname(),
  };
  const passcode = getSavedPasscode();
  if (passcode) headers['X-Scanner-Passcode'] = passcode;
  return headers;
}

async function jsonFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      ...authHeaders(),
      ...(init?.headers ?? {}),
    },
  });
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try {
      const body = (await res.json()) as { error?: string };
      if (body.error) msg = body.error;
    } catch {
      // ignore
    }
    throw new Error(msg);
  }
  return (await res.json()) as T;
}

export async function fetchMe(): Promise<{ identity: UserIdentity; passcode_required: boolean }> {
  return jsonFetch('/api/me');
}

export async function fetchOpportunities(): Promise<{
  result: SolverResult;
  config: ScannerConfig;
  live_books: LiveOrderBook[];
  claims: FlipClaim[];
  available_leagues: string[];
  leagues: LeagueInfo[];
  poller?: PollerStatus;
}> {
  return jsonFetch('/api/opportunities');
}

export async function triggerManualScan(): Promise<{ result: SolverResult }> {
  return jsonFetch('/api/scan', { method: 'POST', body: '{}' });
}

export async function updateConfig(
  patch: Partial<ScannerConfig>,
): Promise<{ config: ScannerConfig; result: SolverResult }> {
  return jsonFetch('/api/config', { method: 'PUT', body: JSON.stringify(patch) });
}

export async function toggleClaim(
  opportunityId: string,
  userName?: string,
): Promise<{ claimed: boolean; claim: FlipClaim | null; claims: FlipClaim[] }> {
  return jsonFetch('/api/claims/toggle', {
    method: 'POST',
    body: JSON.stringify({ opportunity_id: opportunityId, user_name: userName }),
  });
}

export async function rejectLiveBook(
  haveId: string,
  wantId: string,
  league?: string,
): Promise<{ deleted: boolean; result: SolverResult }> {
  return jsonFetch('/api/ocr/reject', {
    method: 'POST',
    body: JSON.stringify({ have_id: haveId, want_id: wantId, league }),
  });
}

export interface PairHistoryResponse {
  league: string;
  have: ItemMetadata;
  want: ItemMetadata;
  links: {
    have: { poe2scout: string; poeNinja: string };
    want: { poe2scout: string; poeNinja: string };
  };
  points: HistoryPoint[];
  live_book: (LiveOrderBook & { ttl_seconds: number; age_seconds: number; is_fresh: boolean }) | null;
}

export async function fetchPairHistory(
  haveId: string,
  wantId: string,
  range: '24h' | '7d' | '30d' = '7d',
): Promise<PairHistoryResponse> {
  const params = new URLSearchParams({ have: haveId, want: wantId, range });
  return jsonFetch(`/api/history?${params.toString()}`);
}

export async function fetchClients(): Promise<{ clients: ClientInfo[] }> {
  return jsonFetch('/api/clients');
}

export async function createClient(
  clientName: string,
): Promise<{ client: ClientInfo; token: string }> {
  return jsonFetch('/api/clients', {
    method: 'POST',
    body: JSON.stringify({ client_name: clientName }),
  });
}

export async function toggleClientEnabled(
  id: number,
  enabled: boolean,
): Promise<{ clients: ClientInfo[] }> {
  return jsonFetch(`/api/clients/${id}`, {
    method: 'PATCH',
    body: JSON.stringify({ enabled }),
  });
}

// ============================================================================
// PoE 2 Crafting Guide API
// ============================================================================

export interface CraftingCatalogResponse {
  version: string;
  league: string;
  dataLeague: string;
  syncedAt: string;
  weightModelNote: string;
  itemClasses: CraftingItemClass[];
  baseItems: CraftingBaseItem[];
}

export interface CraftingModsResponse {
  baseItem: CraftingBaseItem;
  itemLevel: number;
  mods: ResolvedModGroup[];
}

export async function fetchCraftingCatalog(): Promise<CraftingCatalogResponse> {
  return jsonFetch('/api/crafting/catalog');
}

export async function fetchCraftingMods(
  baseId: string,
  ilvl: number,
): Promise<CraftingModsResponse> {
  const params = new URLSearchParams({ baseId, ilvl: String(ilvl) });
  return jsonFetch(`/api/crafting/mods?${params.toString()}`);
}

export async function fetchCraftingPrices(): Promise<CraftingMarketRates> {
  return jsonFetch('/api/crafting/prices');
}

export async function parseCraftingItem(text: string): Promise<ParsedPoe2Item> {
  return jsonFetch('/api/crafting/parse-item', {
    method: 'POST',
    body: JSON.stringify({ text }),
  });
}

export async function solveCrafting(req: CraftingSolveRequest): Promise<CraftingSolveResponse> {
  return jsonFetch('/api/crafting/solve', {
    method: 'POST',
    body: JSON.stringify(req),
  });
}
