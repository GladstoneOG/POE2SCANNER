// ============================================================================
// PoE 2 Crafting Guide & Strategy Optimizer Types
// ============================================================================

export type AffixType = 'prefix' | 'suffix';
export type ModSource = 'base' | 'desecrated' | 'conquerors';
export type ItemRarity = 'normal' | 'magic' | 'rare';
export type BoneSlot = 'weapon' | 'armour' | 'jewellery' | 'jewel';
export type FluxElement = 'fire' | 'cold' | 'lightning' | 'chaos';
export type LichType = 'ulaman' | 'amanamu' | 'kurgal';
export type ConquerorFaction = 'karui' | 'ezomyte' | 'maraketh';

export interface SpawnRule {
  tag: string;
  allow: boolean;
}

export interface ModStatRange {
  id: string;
  min: number;
  max: number;
}

export interface RawModTier {
  id: string;
  name: string;
  requiredLevel: number;
  text: string;
  spawnRules: SpawnRule[];
  stats: ModStatRange[];
}

export interface RawModGroup {
  id: string;
  affix: AffixType;
  source: ModSource;
  group: string;
  groups: string[];
  label: string;
  tags: string[];
  familyWeight: number;
  fluxElement?: FluxElement;
  lich?: LichType;
  conquerorFaction?: ConquerorFaction;
  tiers: RawModTier[];
}

export interface ResolvedModTier {
  id: string;
  tier: number; // 1 = highest/best for this base item & ilvl
  name: string;
  requiredLevel: number;
  text: string;
  weight: number;
  stats: ModStatRange[];
}

export interface ResolvedModGroup {
  id: string;
  affix: AffixType;
  source: ModSource;
  group: string;
  groups: string[];
  label: string;
  tags: string[];
  familyWeight: number;
  fluxElement?: FluxElement;
  lich?: LichType;
  conquerorFaction?: ConquerorFaction;
  tiers: ResolvedModTier[];
  totalWeight: number;
}

export interface CraftingItemClass {
  id: string;
  label: string;
  category: 'Weapons' | 'Armour' | 'Offhand' | 'Jewellery' | 'Jewels';
  boneSlot: BoneSlot;
  conquerorsSlot: BoneSlot;
  baseCount: number;
}

export interface CraftingBaseItem {
  id: string;
  name: string;
  itemClass: string;
  dropLevel: number;
  tags: string[];
  implicits: string[];
  summary?: string;
}

export interface EssenceOutcome {
  itemClasses: string[];
  modText: string;
  normalizedPattern: string;
  maxVal: number | null;
}

export interface CraftingEssence {
  id: string;
  name: string;
  tier: 'lesser' | 'normal' | 'greater' | 'perfect' | 'corrupted';
  worksOn: 'magic' | 'rare';
  familyKey: string;
  targetTags: string[];
  targetGroups: string[];
  approxMinTier: number;
  description: string;
  /** Exact PoE 2 per-item-class guaranteed modifier outcomes (from PoE2DB). */
  outcomes: EssenceOutcome[];
}

export interface CraftingConsumable {
  id: string;
  name: string;
  kind: 'orb' | 'omen' | 'bone' | 'flux' | 'conquerors' | 'vaal' | 'essence' | 'catalyst';
  description: string;
  directions?: string;
  orbAction?: string;
  tier?: string;
  minModLevel?: number;
  omenEffect?: string;
  boneSlot?: BoneSlot;
  boneTier?: 'gnawed' | 'preserved' | 'ancient';
  fluxTarget?: FluxElement;
  conquerorsKind?: 'forgemark' | 'tier_upgrade' | 'bloodvial';
  conquerorsSlot?: BoneSlot | 'any';
  vaalAction?: string;
  essenceTier?: string;
  worksOn?: 'magic' | 'rare';
  familyKey?: string;
  catalystSlot?: string;
}

export interface CraftingDb {
  version: string;
  league: string;
  syncedAt: string;
  source: string;
  weightModelNote: string;
  itemClasses: CraftingItemClass[];
  baseItems: CraftingBaseItem[];
  modGroups: RawModGroup[];
  essences: CraftingEssence[];
  consumables: Record<string, CraftingConsumable>;
}

// ============================================================================
// Live Consumable Pricing
// ============================================================================

export interface CraftingPriceEntry {
  id: string;
  name: string;
  kind: string;
  divPrice: number | null;
  chaosPrice: number | null;
  exPrice: number | null;
  source: 'live_book' | 'hourly_vwap' | 'estimated';
}

export interface CraftingMarketRates {
  league: string;
  latestHourTs: number | null;
  exPerDiv: number;
  chaosPerDiv: number;
  exPerChaos: number;
  prices: Record<string, CraftingPriceEntry>;
}

// ============================================================================
// Item Clipboard Parser (Ctrl+C from PoE 2)
// ============================================================================

export interface ExistingItemMod {
  rawText: string;
  matchedGroupId: string | null;
  matchedLabel: string | null;
  affix: AffixType | 'unknown';
  tier: number | null;
  requiredLevel: number | null;
  fractured: boolean;
  desecrated: boolean;
  essence?: boolean;
}

export interface ParsedPoe2Item {
  itemClass: string | null;
  rarity: ItemRarity | 'unique';
  name: string | null;
  baseName: string | null;
  matchedBaseId: string | null;
  itemLevel: number;
  quality: number;
  sockets: number;
  corrupted: boolean;
  sanctified: boolean;
  mirrored: boolean;
  implicits: string[];
  explicits: ExistingItemMod[];
  openPrefixes: number;
  openSuffixes: number;
  warnings: string[];
}

// ============================================================================
// Solve Request & Step-by-Step Playbook Response
// ============================================================================

export interface CraftingTargetMod {
  groupId: string;
  /** Maximum acceptable tier number (e.g. 1 = T1 only, 2 = T1-T2, 3 = T1-T3). */
  maxTier: number;
  /** Optional priority hint */
  priority?: 'core' | 'nice_to_have';
}

export interface CraftingSolveOptions {
  allowFluxSwap: boolean;
  allowDesecratedFinisher: boolean;
  allowFracture: boolean;
  allowConquerorsUpgrade: boolean;
  allowOmens: boolean;
  /** Optional base item cost in Divines (0 if user already owns the base). */
  baseCostDiv: number;
  /** Monte Carlo trial count (default 4000). */
  trials?: number;
}

export interface CraftingSolveRequest {
  baseItemId: string;
  itemLevel: number;
  startingRarity?: ItemRarity;
  existingMods?: ExistingItemMod[];
  targets: CraftingTargetMod[];
  options?: Partial<CraftingSolveOptions>;
}

export interface StepConsumableUsage {
  id: string;
  name: string;
  kind: string;
  quantityExpected: number;
  unitPriceDiv: number;
  unitPriceChaos: number;
  unitPriceEx: number;
  totalCostDiv: number;
  priceSource: 'live_book' | 'hourly_vwap' | 'estimated';
}

export interface CraftingStep {
  stepNumber: number;
  phase: 'prepare' | 'foundation' | 'anchor' | 'build' | 'desecrate' | 'finish';
  title: string;
  actionSummary: string;
  consumables: StepConsumableUsage[];
  /** Explicit reminder when an Omen must be toggled ON (red border) in inventory before clicking orb. */
  omenReminder?: string;
  hitProbability?: number;
  expectedAttempts?: number;
  onHit: string;
  onMiss?: string;
  beginnerTip?: string;
  warning?: string;
}

export interface ShoppingListEntry {
  id: string;
  name: string;
  kind: string;
  expectedQty: number;
  p90Qty: number;
  unitPriceDiv: number;
  unitPriceChaos: number;
  unitPriceEx: number;
  expectedCostDiv: number;
  priceSource: 'live_book' | 'hourly_vwap' | 'estimated';
}

export interface StrategyMetrics {
  expectedCostDiv: number;
  expectedCostChaos: number;
  expectedCostEx: number;
  medianCostDiv: number;
  p90CostDiv: number;
  expectedAttempts: number;
  brickRiskPct: number;
  difficulty: 'Beginner' | 'Intermediate' | 'Advanced';
  trialsRun: number;
}

export interface CraftingStrategy {
  id: string;
  badge: 'cheapest' | 'safest' | 'budget' | 'from_item' | 'desecrate' | 'fracture';
  badgeLabel: string;
  title: string;
  subtitle: string;
  whyThisWorks: string;
  metrics: StrategyMetrics;
  steps: CraftingStep[];
  shoppingList: ShoppingListEntry[];
  warnings: string[];
  coeExportText: string;
  coeImportUrl: string;
}

export interface ResolvedTargetSummary {
  groupId: string;
  label: string;
  affix: AffixType;
  source: ModSource;
  maxTier: number;
  tierRangeText: string;
  minRequiredLevel: number;
  alreadyPresent: boolean;
  fluxElement?: FluxElement;
  matchingEssenceName?: string;
}

export interface CraftingSolveResponse {
  league: string;
  latestHourTs: number | null;
  rates: {
    exPerDiv: number;
    chaosPerDiv: number;
    exPerChaos: number;
  };
  baseItem: CraftingBaseItem;
  itemLevel: number;
  targets: ResolvedTargetSummary[];
  strategies: CraftingStrategy[];
  weightModelNote: string;
  solveMs: number;
}
