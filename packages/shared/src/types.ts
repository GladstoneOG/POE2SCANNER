// ============================================================================
// GGG Public Currency Exchange API Payload (verified against live endpoint)
// GET https://web.poecdn.com/api/currency-exchange/poe2/{unix_timestamp}
// ============================================================================

export interface GggMarketEntry {
  league: string;
  market_id: string;
  market_pair: [string, string];
  volume_traded: Record<string, number>;
  lowest_stock: Record<string, number>;
  highest_stock: Record<string, number>;
  lowest_ratio: Record<string, number>;
  highest_ratio: Record<string, number>;
}

export interface GggExchangeResponse {
  next_change_id: number;
  markets: GggMarketEntry[];
}

// ============================================================================
// Item Taxonomy & Metadata
// ============================================================================

export type ItemCategory =
  | 'CoreCurrency'
  | 'AbyssalBones'
  | 'VaalCurrency'
  | 'Verisium'
  | 'UncutGems'
  | 'LineageSupportGems'
  | 'Essences'
  | 'Catalysts'
  | 'DeliriumLiquids'
  | 'Omens'
  | 'RunesAndSoulCores'
  | 'PinnacleAndFragments'
  | 'Tablets'
  | 'Uncategorized';

export const ALL_ITEM_CATEGORIES: ItemCategory[] = [
  'CoreCurrency',
  'AbyssalBones',
  'VaalCurrency',
  'Verisium',
  'UncutGems',
  'LineageSupportGems',
  'Essences',
  'Catalysts',
  'DeliriumLiquids',
  'Omens',
  'RunesAndSoulCores',
  'PinnacleAndFragments',
  'Tablets',
  'Uncategorized',
];

export const ITEM_CATEGORY_LABELS: Record<ItemCategory, string> = {
  CoreCurrency: 'Core & Crafting Currencies',
  AbyssalBones: 'Abyssal Bones',
  VaalCurrency: 'Vaal / Incursion Orbs',
  Verisium: 'Verisium Metals & Alloys',
  UncutGems: 'Uncut Gems',
  LineageSupportGems: 'Lineage Support Gems',
  Essences: 'Essences',
  Catalysts: 'Catalysts',
  DeliriumLiquids: 'Delirium Liquids',
  Omens: 'Omens',
  RunesAndSoulCores: 'Runes & Soul Cores',
  PinnacleAndFragments: 'Pinnacle Fragments & Keys',
  Tablets: 'Tablets',
  Uncategorized: 'Uncategorized',
};

export type LeagueStatus = 'active' | 'past' | 'private';

export interface LeagueInfo {
  name: string;
  status: LeagueStatus;
  is_hardcore: boolean;
  market_count: number;
  latest_hour_ts: number | null;
}

export interface ItemMetadata {
  id: string;
  name: string;
  shortName: string;
  category: ItemCategory;
  isDefaultBridge: boolean;
  iconSlug?: string;
}

// Well-known PoE 2 core currency IDs (verified from live GGG API)
export const ITEM_IDS = {
  DIVINE: 'Metadata/Items/Currency/CurrencyModValues',
  EXALTED: 'Metadata/Items/Currency/CurrencyAddModToRare',
  GREATER_EXALTED: 'Metadata/Items/Currency/CurrencyAddModToRare2',
  PERFECT_EXALTED: 'Metadata/Items/Currency/CurrencyAddModToRare3',
  CHAOS: 'Metadata/Items/Currency/CurrencyRerollRare',
  GREATER_CHAOS: 'Metadata/Items/Currency/CurrencyRerollRare2',
  PERFECT_CHAOS: 'Metadata/Items/Currency/CurrencyRerollRare3',
  ANNUL: 'Metadata/Items/Currency/CurrencyRemoveMod',
  REGAL: 'Metadata/Items/Currency/CurrencyUpgradeMagicToRare',
  VAAL: 'Metadata/Items/Currency/CurrencyCorrupt',
  ALCHEMY: 'Metadata/Items/Currency/CurrencyUpgradeToRare',
  MIRROR: 'Metadata/Items/Currency/CurrencyDuplicate',
  CHANCE: 'Metadata/Items/Currency/CurrencyUpgradeRandomly',
  FRACTURING: 'Metadata/Items/Currency/CurrencyFractureRare',
  HINEKORAS_LOCK: 'Metadata/Items/Currency/CurrencyHinekorasLock',
  GCP: 'Metadata/Items/Currency/CurrencyGemQuality',
} as const;

export const DEFAULT_BRIDGE_CURRENCIES: string[] = [
  ITEM_IDS.DIVINE,
  ITEM_IDS.CHAOS,
  ITEM_IDS.EXALTED,
  ITEM_IDS.ANNUL,
  ITEM_IDS.GREATER_EXALTED,
  ITEM_IDS.PERFECT_EXALTED,
];

export interface AnchorCurrencyOption {
  id: string;
  label: string;
  shortName: string;
  defaultBudget: number;
  budgetPresets: number[];
  budgetStep: number;
}

export const ANCHOR_CURRENCY_OPTIONS: AnchorCurrencyOption[] = [
  {
    id: ITEM_IDS.DIVINE,
    label: 'Divine Orb',
    shortName: 'Div',
    defaultBudget: 50,
    budgetPresets: [10, 50, 100, 250],
    budgetStep: 1,
  },
  {
    id: ITEM_IDS.CHAOS,
    label: 'Chaos Orb',
    shortName: 'Chaos',
    defaultBudget: 500,
    budgetPresets: [100, 500, 1000, 5000],
    budgetStep: 10,
  },
  {
    id: ITEM_IDS.EXALTED,
    label: 'Exalted Orb',
    shortName: 'Ex',
    defaultBudget: 1000,
    budgetPresets: [500, 1000, 5000, 10000],
    budgetStep: 50,
  },
];

export function getAnchorCurrencyOption(anchorId: string): AnchorCurrencyOption {
  const found = ANCHOR_CURRENCY_OPTIONS.find((opt) => opt.id === anchorId);
  if (found) return found;
  return ANCHOR_CURRENCY_OPTIONS[0];
}

// ============================================================================
// Historical Market Snapshots & Trends
// ============================================================================

export interface HourlySnapshotRow {
  hour_ts: number;
  league: string;
  item_a: string;
  item_b: string;
  volume_a: number;
  volume_b: number;
  lowest_stock_a: number;
  lowest_stock_b: number;
  highest_stock_a: number;
  highest_stock_b: number;
  lowest_ratio_a: number;
  lowest_ratio_b: number;
  highest_ratio_a: number;
  highest_ratio_b: number;
}

export interface HistoryPoint {
  hour_ts: number;
  /** want / have VWAP ratio */
  vwap_ratio: number;
  /** minimum want / have ratio seen during the hour */
  min_ratio: number;
  /** maximum want / have ratio seen during the hour */
  max_ratio: number;
  /** volume of `have` traded */
  volume_have: number;
  /** volume of `want` traded */
  volume_want: number;
  /** approximate Divine-equivalent volume for this pair */
  volume_div: number;
  /** spread percentage ((max - min) / vwap * 100) */
  spread_pct: number;
}

export type MomentumLabel = 'UP' | 'FLAT' | 'DOWN' | 'CRASHING';
export type VolumeMomentumLabel = 'SURGING' | 'STEADY' | 'DRYING_UP';

export interface LegTrend {
  change_6h_pct: number | null;
  change_24h_pct: number | null;
  change_7d_pct: number | null;
  momentum: MomentumLabel;
  falling_knife: boolean;
  spike_zscore: number | null;
  spike_risk: boolean;
  volume_3h_avg: number;
  volume_24h_avg: number;
  volume_momentum: VolumeMomentumLabel;
  sparkline_24h: number[];
}

// ============================================================================
// Crowdsourced Live Order Books (OCR Companion)
// ============================================================================

export interface OrderBookTier {
  /** Units of `have_id` spent */
  ratio_left: number;
  /** Units of `want_id` received */
  ratio_right: number;
  /** Available stock of `want_id` listed at this tier */
  stock_available: number;
}

export interface LiveOrderBook {
  league: string;
  have_id: string;
  want_id: string;
  tiers: OrderBookTier[];
  /** Best want / have ratio from visible tiers */
  best_ratio: number;
  /** Total visible stock of want_id across tiers */
  total_visible_stock: number;
  /** Unix timestamp (seconds) when OCR screenshot was captured */
  captured_at: number;
  /** Friendly client name from authenticated clients table */
  submitted_by: string;
  /** Whether quarantined by outlier validator */
  quarantined: boolean;
  quarantine_reason?: string | null;
}

export interface LiveBookPushPayload {
  league: string;
  have_id: string;
  want_id: string;
  tiers: OrderBookTier[];
  captured_at?: number;
}

export interface WalkTheBookResult {
  /** Weighted average want / have ratio if sweeping visible tiers for target input */
  instant_sweep_ratio: number;
  /** Exact want received for the requested input_have */
  want_received: number;
  /** Exact have spent (may be < input_have if book is thinner than budget) */
  have_spent: number;
  /** Percentage (0..100) of requested input_have fillable immediately */
  sweep_fillable_pct: number;
  /** Number of visible tiers touched during sweep */
  tiers_consumed: number;
  /** Recommended undercut/limit ratio (want / have) beating the top competitive wall */
  recommended_undercut_ratio: number;
  /** Expected % edge gained by resting at undercut vs instant sweep */
  undercut_edge_pct: number;
  /** Wall detection warning, if any */
  wall_warning: string | null;
  /** Index of detected wall tier (0-based), or null */
  wall_tier_index: number | null;
}

export interface LiveBookValidationResult {
  valid: boolean;
  deviation_ratio: number | null;
  reason: string | null;
}

// ============================================================================
// Solver Output & Opportunities
// ============================================================================

export type PricingMode = 'VWAP' | 'LIMIT';
export type OpportunityKind = 'CYCLE' | 'SPREAD' | 'CROSS_BASE';

export interface LeftoverItem {
  item_id: string;
  item_name: string;
  short_name: string;
  qty: number;
}

export interface OpportunityLeg {
  have_id: string;
  want_id: string;
  have_name: string;
  want_name: string;
  have_category: ItemCategory;
  want_category: ItemCategory;
  /** Effective want / have market ratio used for this leg */
  effective_ratio: number;
  /** Exact integer "I Have" quantity entered in-game at optimal deployable size */
  have_qty_int: number;
  /** Exact integer "I Want" quantity entered in-game at optimal deployable size */
  want_qty_int: number;
  /** Exact integer unspent change kept in stash from incoming balance */
  leftover_have_int: number;
  /** Underlying hourly VWAP ratio (want / have) */
  hourly_vwap_ratio: number;
  /** Hourly min/max ratio bounds (want / have) */
  hourly_min_ratio: number;
  hourly_max_ratio: number;
  /** Hourly volume of this pair in anchor currency equivalents */
  hourly_volume_div: number;
  /** Pricing source used for this leg */
  source: 'LIVE' | 'HOURLY';
  pricing_mode: PricingMode;
  /** Live order book metadata when source === 'LIVE' */
  live_book?: {
    submitted_by: string;
    captured_at: number;
    age_seconds: number;
    ttl_seconds: number;
    remaining_seconds: number;
    tiers: OrderBookTier[];
    total_visible_stock: number;
    walk: WalkTheBookResult;
  };
  /** Historical trend signals for this leg */
  trend: LegTrend;
  /** Estimated Gold cost for this leg at deployable capital */
  estimated_gold: number;
}

export interface Opportunity {
  /** Deterministic key for deduplication, claims, and deep links */
  id: string;
  kind: OpportunityKind;
  league: string;
  pricing_mode: PricingMode;
  /** Starting/ending currency metadata ID for this cycle */
  anchor_currency_id: string;
  /** Short display ticker for the starting currency (e.g. Div, Chaos, Ex) */
  anchor_short_name: string;
  /** Sequence of item IDs, e.g. [Div, Annul, Chaos, PerfEx, Div] */
  path: string[];
  path_names: string[];
  steps: number;
  legs: OpportunityLeg[];
  /** Realized integer cycle multiplier (end_anchor_int / deployable_div) */
  gross_multiplier: number;
  /** Realized integer ROI percentage */
  roi_pct: number;
  /** Required hurdle ROI percentage (based on per_hop_hurdle_pct) */
  hurdle_pct: number;
  /** ROI above hurdle */
  net_edge_pct: number;
  /** Profit % divided by step count */
  profit_per_hop_pct: number;
  /** Optimal whole-integer starting capital deployed (in anchor currency units) */
  deployable_div: number;
  /** Exact whole-integer starting currency returned at the end of the cycle */
  end_anchor_int: number;
  /** Minimum hourly leg volume in anchor currency equivalents across the cycle */
  bottleneck_volume_div: number;
  /** Strict whole-integer net profit in anchor currency (end_anchor_int - deployable_div) */
  est_net_profit_div: number;
  /** Estimated net profit converted to Divine Orb equivalents (for alert thresholds) */
  est_net_profit_true_div: number;
  /** Bonus leftover intermediate items kept in stash (not counted in profit or ROI) */
  leftover_items: LeftoverItem[];
  /** Multi-hour persistence (e.g. profitable in 4 out of last 6 hours) */
  persistence_hits: number;
  persistence_window: number;
  /** Live verification summary */
  live_leg_count: number;
  has_live_override: boolean;
  all_legs_live: boolean;
  /** Risk flags rolled up across legs */
  has_crashing_leg: boolean;
  has_spike_risk: boolean;
  has_drying_volume: boolean;
  has_wall_warning: boolean;
  /** Categories touched (excluding anchor) */
  categories: ItemCategory[];
  /** Gold efficiency metrics */
  total_gold_cost: number;
  net_div_per_10k_gold: number | null;
  /** Composite ranking score */
  score: number;
  /** Timestamp when computed */
  computed_at: number;
}

export interface StaleWantedLeg {
  have_id: string;
  want_id: string;
  have_name: string;
  want_name: string;
  opportunity_count: number;
  top_roi_pct: number;
  hourly_volume_div: number;
  last_scanned_at: number | null;
  last_scanned_by: string | null;
}

export interface SolverStats {
  league: string;
  latest_hour_ts: number | null;
  node_count: number;
  edge_count: number;
  active_live_books: number;
  cycle_count: number;
  spread_count: number;
  cross_base_count: number;
  solve_ms: number;
  computed_at: number;
}

export type PollerRunStatus = 'idle' | 'polling' | 'ok' | 'waiting' | 'error';

export interface PollerStatus {
  status: PollerRunStatus;
  /** Unix timestamp (seconds) of the last poll attempt */
  last_poll_at: number | null;
  /** Unix timestamp (seconds) of the last successful poll */
  last_success_at: number | null;
  /** Latest hourly bucket timestamp (seconds) ingested by the poller */
  last_ingested_hour_ts: number | null;
  /** Market count ingested in the last successful hour */
  last_market_count: number | null;
  /** Last error message if the last poll failed */
  last_error: string | null;
  /** Number of consecutive failed poll attempts */
  consecutive_failures: number;
  /** Unix timestamp (seconds) of the next scheduled poll */
  next_poll_at: number | null;
}

export interface SolverResult {
  stats: SolverStats;
  opportunities: Opportunity[];
  stale_wanted_legs: StaleWantedLeg[];
}

// ============================================================================
// Configuration, Claims, Clients, Identity
// ============================================================================

export interface ScannerConfig {
  league: string;
  anchor_currency_id: string;
  budget_div: number;
  max_steps: number;
  per_hop_hurdle_pct: number;
  volume_alpha: number;
  min_leg_volume_div: number;
  min_roi_pct: number;
  gold_efficiency_enabled: boolean;
  freshness_ttl_minutes: number;
  bridge_freshness_ttl_minutes: number;
  target_freshness_ttl_minutes: number;
  falling_knife_threshold_pct: number;
  spike_zscore_threshold: number;
  ocr_outlier_max_multiplier: number;
  alert_min_profit_div: number;
  alert_min_roi_pct: number;
  alert_cooldown_minutes: number;
  bridge_currencies: string[];
  enabled_categories: ItemCategory[];
}

export const DEFAULT_SCANNER_CONFIG: ScannerConfig = {
  league: 'auto',
  anchor_currency_id: ITEM_IDS.DIVINE,
  budget_div: 50,
  max_steps: 4,
  per_hop_hurdle_pct: 1.5,
  volume_alpha: 0.12,
  min_leg_volume_div: 5,
  min_roi_pct: 1.5,
  gold_efficiency_enabled: false,
  freshness_ttl_minutes: 15,
  bridge_freshness_ttl_minutes: 8,
  target_freshness_ttl_minutes: 30,
  falling_knife_threshold_pct: -8,
  spike_zscore_threshold: 2.5,
  ocr_outlier_max_multiplier: 3.0,
  alert_min_profit_div: 2.0,
  alert_min_roi_pct: 5.0,
  alert_cooldown_minutes: 30,
  bridge_currencies: [...DEFAULT_BRIDGE_CURRENCIES],
  enabled_categories: [
    'CoreCurrency',
    'AbyssalBones',
    'VaalCurrency',
    'Verisium',
    'UncutGems',
    'LineageSupportGems',
    'Essences',
    'Catalysts',
    'DeliriumLiquids',
    'Omens',
    'RunesAndSoulCores',
    'PinnacleAndFragments',
    'Tablets',
    'Uncategorized',
  ],
};

export interface FlipClaim {
  opportunity_id: string;
  claimed_by: string;
  claimed_at: number;
  expires_at: number;
}

export interface ClientInfo {
  id: number;
  client_name: string;
  enabled: boolean;
  created_at: number;
  last_seen_at: number | null;
}

export interface UserIdentity {
  name: string;
  login: string | null;
  source: 'tailscale' | 'fallback';
}

// ============================================================================
// WebSocket Protocol
// ============================================================================

export type WsServerMessage =
  | {
      type: 'snapshot';
      payload: {
        result: SolverResult;
        config: ScannerConfig;
        live_books: LiveOrderBook[];
        claims: FlipClaim[];
        available_leagues: string[];
        leagues: LeagueInfo[];
        poller: PollerStatus;
      };
    }
  | {
      type: 'poller_updated';
      payload: {
        poller: PollerStatus;
      };
    }
  | {
      type: 'opportunities_updated';
      payload: {
        reason: 'hourly_poll' | 'ocr_push' | 'ocr_rejected' | 'config_updated' | 'manual_scan';
        result: SolverResult;
        live_books: LiveOrderBook[];
        triggered_by?: string;
      };
    }
  | {
      type: 'config_updated';
      payload: {
        config: ScannerConfig;
        updated_by?: string;
      };
    }
  | {
      type: 'claims_updated';
      payload: {
        claims: FlipClaim[];
      };
    }
  | {
      type: 'book_pushed';
      payload: {
        book: LiveOrderBook;
      };
    }
  | {
      type: 'pong';
      payload: { ts: number };
    };
