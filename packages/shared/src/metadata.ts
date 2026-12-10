import itemCatalogData from './itemCatalog.json' with { type: 'json' };
import {
  DEFAULT_BRIDGE_CURRENCIES,
  ITEM_IDS,
  type ItemCategory,
  type ItemMetadata,
} from './types.js';

interface CatalogEntry {
  /** Official in-game PoE 2 display name (sourced from RePoE game data) */
  n: string;
  /** Normalized Currency Exchange category */
  c: ItemCategory;
}

const CATALOG = itemCatalogData as Record<string, CatalogEntry>;

/**
 * Concise short ticker overrides for high-frequency routing currencies.
 */
const SHORT_NAME_OVERRIDES: Record<string, { shortName: string; iconSlug?: string }> = {
  [ITEM_IDS.DIVINE]: { shortName: 'Div', iconSlug: 'divine' },
  [ITEM_IDS.EXALTED]: { shortName: 'Ex', iconSlug: 'exalted' },
  [ITEM_IDS.GREATER_EXALTED]: { shortName: 'G.Ex', iconSlug: 'greater-exalted' },
  [ITEM_IDS.PERFECT_EXALTED]: { shortName: 'Perf Ex', iconSlug: 'perfect-exalted' },
  [ITEM_IDS.CHAOS]: { shortName: 'Chaos', iconSlug: 'chaos' },
  [ITEM_IDS.GREATER_CHAOS]: { shortName: 'G.Chaos', iconSlug: 'greater-chaos' },
  [ITEM_IDS.PERFECT_CHAOS]: { shortName: 'Perf Chaos', iconSlug: 'perfect-chaos' },
  [ITEM_IDS.ANNUL]: { shortName: 'Annul', iconSlug: 'annul' },
  [ITEM_IDS.REGAL]: { shortName: 'Regal', iconSlug: 'regal' },
  'Metadata/Items/Currency/CurrencyUpgradeMagicToRare2': { shortName: 'G.Regal' },
  'Metadata/Items/Currency/CurrencyUpgradeMagicToRare3': { shortName: 'Perf Regal' },
  [ITEM_IDS.VAAL]: { shortName: 'Vaal', iconSlug: 'vaal' },
  [ITEM_IDS.ALCHEMY]: { shortName: 'Alch', iconSlug: 'alchemy' },
  [ITEM_IDS.MIRROR]: { shortName: 'Mirror', iconSlug: 'mirror' },
  [ITEM_IDS.CHANCE]: { shortName: 'Chance', iconSlug: 'chance' },
  [ITEM_IDS.FRACTURING]: { shortName: 'Frac' },
  [ITEM_IDS.HINEKORAS_LOCK]: { shortName: 'Lock' },
  [ITEM_IDS.GCP]: { shortName: 'GCP' },
  'Metadata/Items/Currency/CurrencyUpgradeToMagic': { shortName: 'Transm' },
  'Metadata/Items/Currency/CurrencyUpgradeToMagic2': { shortName: 'G.Transm' },
  'Metadata/Items/Currency/CurrencyUpgradeToMagic3': { shortName: 'P.Transm' },
  'Metadata/Items/Currency/CurrencyAddModToMagic': { shortName: 'Aug' },
  'Metadata/Items/Currency/CurrencyAddModToMagic2': { shortName: 'G.Aug' },
  'Metadata/Items/Currency/CurrencyAddModToMagic3': { shortName: 'P.Aug' },
  'Metadata/Items/Currency/CurrencyAddEquipmentSocket': { shortName: 'Artificer' },
  'Metadata/Items/Currency/CurrencyAddSkillGemSocket3': { shortName: 'L.Jewel' },
  'Metadata/Items/Currency/CurrencyAddSkillGemSocket4': { shortName: 'G.Jewel' },
  'Metadata/Items/Currency/CurrencyAddSkillGemSocket5': { shortName: 'P.Jewel' },
  'Metadata/Items/Currency/CurrencyArmourQuality': { shortName: 'Scrap' },
  'Metadata/Items/Currency/CurrencyWeaponQuality': { shortName: 'Whetstone' },
  'Metadata/Items/Currency/CurrencyFlaskQuality': { shortName: 'Bauble' },
  'Metadata/Items/Currency/CurrencyMagicQuality': { shortName: 'Etcher' },
  'Metadata/Items/Currency/CurrencyIdentification': { shortName: 'Wisdom' },
};

/**
 * Metadata prefixes belonging to non-exchangeable equipment / Unique item categories
 * (Armour, Weapons, Accessories, Flasks, Jewels, Maps, Sanctum Relics).
 * Excluded strictly so non-Currency-Exchange items can never pollute the solver.
 */
const NON_EXCHANGE_PREFIXES = [
  'Metadata/Items/Armours/',
  'Metadata/Items/Weapons/',
  'Metadata/Items/Rings/',
  'Metadata/Items/Amulets/',
  'Metadata/Items/Belts/',
  'Metadata/Items/Quivers/',
  'Metadata/Items/Flasks/',
  'Metadata/Items/Charms/',
  'Metadata/Items/Jewels/',
  'Metadata/Items/Maps/',
  'Metadata/Items/Relics/',
  'Metadata/Items/Sanctum/',
];

const BRIDGE_SET = new Set<string>(DEFAULT_BRIDGE_CURRENCIES);
const metadataCache = new Map<string, ItemMetadata>();

/**
 * Returns true if a metadata ID represents an item eligible for the in-game PoE 2 Currency Exchange
 * (strictly excluding equipment, Unique item categories, Flasks, Jewels, Maps, and Sanctum Relics).
 */
export function isCurrencyExchangeEligible(id: string): boolean {
  if (id in CATALOG) return true;
  for (const prefix of NON_EXCHANGE_PREFIXES) {
    if (id.startsWith(prefix)) return false;
  }
  return true;
}

function splitCamelCase(raw: string): string {
  return raw
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/([a-zA-Z])(\d+)/g, '$1 $2')
    .replace(/(\d+)([a-zA-Z])/g, '$1 $2')
    .replace(/_/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function deriveShortName(name: string): string {
  if (name.length <= 16) return name;
  const shortened = name
    .replace(/^Uncut Skill Gem \(Level (\d+)\)$/, 'Skill Gem Lv$1')
    .replace(/^Uncut Spirit Gem \(Level (\d+)\)$/, 'Spirit Gem Lv$1')
    .replace(/^Uncut Support Gem \(Level (\d+)\)$/, 'Supp Gem Lv$1')
    .replace(/^Greater Essence of /, 'G.Ess ')
    .replace(/^Perfect Essence of /, 'P.Ess ')
    .replace(/^Corrupted Essence of /, 'C.Ess ')
    .replace(/^Essence of /, 'Ess ')
    .replace(/^Omen of /, 'Omen ')
    .replace(/^Soul Core of /, 'SC ')
    .replace(/^Distilled /, 'Dist ')
    .replace(/^Concentrated Liquid /, 'Conc. ')
    .replace(/^Potent Liquid /, 'Potent ')
    .replace(/ Catalyst$/, ' Cat.');
  if (shortened.length <= 18) return shortened;
  return `${shortened.slice(0, 17)}…`;
}

function classifyFallback(id: string): { name: string; category: ItemCategory } {
  const leaf = id.split('/').pop() ?? id;

  if (id.startsWith('Metadata/Items/Gems/')) {
    if (leaf.startsWith('SkillGemUncut')) {
      return { name: `Uncut Skill Gem (Level ${leaf.replace('SkillGemUncut', '')})`, category: 'UncutGems' };
    }
    if (leaf.startsWith('ReservationGemUncut')) {
      return { name: `Uncut Spirit Gem (Level ${leaf.replace('ReservationGemUncut', '')})`, category: 'UncutGems' };
    }
    if (leaf.startsWith('SupportGemUncut')) {
      return { name: `Uncut Support Gem (Level ${leaf.replace('SupportGemUncut', '')})`, category: 'UncutGems' };
    }
  }
  if (id.startsWith('Metadata/Items/Gem/')) {
    return { name: splitCamelCase(leaf.replace(/^SupportGem/, '')), category: 'LineageSupportGems' };
  }
  if (leaf.startsWith('Omen')) {
    return { name: `Omen of ${splitCamelCase(leaf.replace(/^Omen(On)?/, ''))}`, category: 'Omens' };
  }
  if (id.startsWith('Metadata/Items/SoulCores/')) {
    return { name: splitCamelCase(leaf), category: 'RunesAndSoulCores' };
  }
  if (id.startsWith('Metadata/Items/Tablets/') || leaf.includes('Tablet')) {
    return { name: splitCamelCase(leaf.replace(/^Currency/, '')), category: 'Tablets' };
  }
  if (
    id.startsWith('Metadata/Items/Pinnacle/') ||
    id.startsWith('Metadata/Items/MapFragments/') ||
    id.startsWith('Metadata/Items/Ultimatum/') ||
    id.startsWith('Metadata/Items/Expedition/')
  ) {
    return { name: splitCamelCase(leaf.replace(/^Currency/, '')), category: 'PinnacleAndFragments' };
  }

  return { name: splitCamelCase(leaf), category: 'Uncategorized' };
}

export function getItemMetadata(id: string): ItemMetadata {
  const cached = metadataCache.get(id);
  if (cached) return cached;

  const catalogEntry = CATALOG[id];
  const shortOverride = SHORT_NAME_OVERRIDES[id];

  if (catalogEntry) {
    const meta: ItemMetadata = {
      id,
      name: catalogEntry.n,
      shortName: shortOverride?.shortName ?? deriveShortName(catalogEntry.n),
      category: catalogEntry.c,
      isDefaultBridge: BRIDGE_SET.has(id),
      iconSlug: shortOverride?.iconSlug,
    };
    metadataCache.set(id, meta);
    return meta;
  }

  const fallback = classifyFallback(id);
  const meta: ItemMetadata = {
    id,
    name: fallback.name,
    shortName: shortOverride?.shortName ?? deriveShortName(fallback.name),
    category: fallback.category,
    isDefaultBridge: BRIDGE_SET.has(id),
    iconSlug: shortOverride?.iconSlug,
  };
  metadataCache.set(id, meta);
  return meta;
}

export function getAllKnownItems(): ItemMetadata[] {
  return Object.keys(CATALOG).map((id) => getItemMetadata(id));
}

/**
 * Resolve a human query (item name, short name, or metadata ID) against known + observed item IDs.
 */
export function resolveItemIdsByQuery(query: string, candidateIds: string[]): ItemMetadata[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const uniqueIds = Array.from(new Set([...Object.keys(CATALOG), ...candidateIds]));
  const matches: Array<{ meta: ItemMetadata; rank: number }> = [];

  for (const id of uniqueIds) {
    if (!isCurrencyExchangeEligible(id)) continue;
    const meta = getItemMetadata(id);
    const nameL = meta.name.toLowerCase();
    const shortL = meta.shortName.toLowerCase();
    const idL = id.toLowerCase();

    if (idL === q || nameL === q || shortL === q) {
      matches.push({ meta, rank: 0 });
    } else if (nameL.startsWith(q) || shortL.startsWith(q)) {
      matches.push({ meta, rank: 1 });
    } else if (nameL.includes(q) || shortL.includes(q) || idL.includes(q)) {
      matches.push({ meta, rank: 2 });
    }
  }

  matches.sort((a, b) => a.rank - b.rank || a.meta.name.localeCompare(b.meta.name));
  return matches.map((m) => m.meta);
}

/**
 * Generate convenient outbound lookup links for poe2scout & poe.ninja.
 */
export function getExternalMarketLinks(itemId: string): { poe2scout: string; poeNinja: string } {
  const meta = getItemMetadata(itemId);
  const q = encodeURIComponent(meta.name);
  return {
    poe2scout: `https://poe2scout.com/economy/currency?search=${q}`,
    poeNinja: `https://poe.ninja/poe2/economy?search=${q}`,
  };
}
