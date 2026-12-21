import type {
  CraftingBaseItem,
  CraftingDb,
  ExistingItemMod,
  ItemRarity,
  ParsedPoe2Item,
  ResolvedModGroup,
} from './types.js';
import { resolveModPoolForBase } from './probability.js';

/**
 * Normalizes a numeric stat line into a structural pattern for fuzzy matching
 * against RePoE mod tier templates like "+(120-139) to maximum Life" or "+4 to Level of all Projectile Skills".
 */
function normalizeStatPattern(text: string): string {
  return text
    .toLowerCase()
    .replace(/\((?:desecrated|fractured|implicit|crafted|enchant|rune|augmented)\)/gi, '')
    .replace(/\[([^|\]]+)\|([^\]]+)\]/g, '$2')
    .replace(/\[([^\]]+)\]/g, '$1')
    .replace(/\(\s*-?\d+(?:\.\d+)?\s*-\s*-?\d+(?:\.\d+)?\s*\)/g, '#')
    .replace(/-?\d+(?:\.\d+)?/g, '#')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractNumbers(text: string): number[] {
  const cleaned = text.replace(/\((?:desecrated|fractured|implicit|crafted|enchant|rune|augmented)\)/gi, '');
  const matches = cleaned.match(/-?\d+(?:\.\d+)?/g);
  return matches ? matches.map(Number) : [];
}

/**
 * Attempts to match a pasted explicit mod line to a ResolvedModGroup and exact Tier
 * by comparing its structural text pattern and rolled numerical values against tier stat ranges.
 */
function matchModLineToPool(
  rawLine: string,
  pool: ResolvedModGroup[],
  isDesecrated: boolean,
): { group: ResolvedModGroup | null; tier: number | null; requiredLevel: number | null } {
  const pattern = normalizeStatPattern(rawLine);
  const nums = extractNumbers(rawLine);

  // Prefer matching source first (desecrated vs base), then fallback across all
  const orderedPool = isDesecrated
    ? [...pool.filter((g) => g.source === 'desecrated'), ...pool.filter((g) => g.source !== 'desecrated')]
    : [...pool.filter((g) => g.source === 'base'), ...pool.filter((g) => g.source !== 'base')];

  for (const group of orderedPool) {
    const groupPat = normalizeStatPattern(group.tiers[0]?.text || group.label);
    // Support single-line match or first-line match for multi-line hybrid mods
    const firstLinePat = groupPat.split('\n')[0]?.trim() || groupPat;
    if (pattern !== groupPat && pattern !== firstLinePat) continue;

    // Match exact tier based on rolled numbers inside [min, max]
    if (nums.length > 0) {
      for (const tier of group.tiers) {
        const ranges = [...tier.text.matchAll(/\((\d+(?:\.\d+)?)-(\d+(?:\.\d+)?)\)/g)].map((m) => [
          Number(m[1]),
          Number(m[2]),
        ]);
        if (ranges.length > 0) {
          const allFit = ranges.every(([lo, hi], idx) => {
            const v = Math.abs(nums[idx] ?? NaN);
            return Number.isFinite(v) && v >= Math.min(lo, hi) - 0.01 && v <= Math.max(lo, hi) + 0.01;
          });
          if (allFit) {
            return { group, tier: tier.tier, requiredLevel: tier.requiredLevel };
          }
        } else {
          // Exact fixed number (e.g. "+4 to Level of all Projectile Skills")
          const tierNums = extractNumbers(tier.text);
          if (tierNums.length > 0 && Math.abs(tierNums[0] - nums[0]) < 0.01) {
            return { group, tier: tier.tier, requiredLevel: tier.requiredLevel };
          }
        }
      }
      // Fallback: pick closest tier by first stat max
      let bestTier = group.tiers[0];
      let bestDist = Infinity;
      for (const tier of group.tiers) {
        const tierNums = extractNumbers(tier.text);
        const ref = tierNums.length >= 2 ? (tierNums[0] + tierNums[1]) / 2 : (tierNums[0] ?? 0);
        const dist = Math.abs(ref - Math.abs(nums[0]));
        if (dist < bestDist) {
          bestDist = dist;
          bestTier = tier;
        }
      }
      return { group, tier: bestTier.tier, requiredLevel: bestTier.requiredLevel };
    }

    return { group, tier: 1, requiredLevel: group.tiers[0]?.requiredLevel ?? 1 };
  }

  return { group: null, tier: null, requiredLevel: null };
}

/**
 * Parses a Path of Exile 2 in-game clipboard item (Ctrl+C) into structured rarity,
 * base item, item level, flags, implicits, and matched explicit modifiers.
 */
export function parsePoe2ClipboardItem(rawText: string, db: CraftingDb): ParsedPoe2Item {
  const warnings: string[] = [];
  const normalized = rawText.replace(/\r\n/g, '\n').trim();
  const sections = normalized
    .split(/\n-{4,}\n/)
    .map((sec) =>
      sec
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean),
    )
    .filter((lines) => lines.length > 0);

  let itemClass: string | null = null;
  let rarity: ItemRarity | 'unique' = 'rare';
  let name: string | null = null;
  let baseName: string | null = null;
  let itemLevel = 82;
  let quality = 0;
  let sockets = 0;
  let corrupted = false;
  let sanctified = false;
  let mirrored = false;
  const implicits: string[] = [];
  const rawExplicitLines: string[] = [];

  if (sections.length === 0) {
    return {
      itemClass: null,
      rarity: 'rare',
      name: null,
      baseName: null,
      matchedBaseId: null,
      itemLevel: 82,
      quality: 0,
      sockets: 0,
      corrupted: false,
      sanctified: false,
      mirrored: false,
      implicits: [],
      explicits: [],
      openPrefixes: 3,
      openSuffixes: 3,
      warnings: ['Paste an item copied from Path of Exile 2 (Ctrl+C).'],
    };
  }

  // Header section
  const header = sections[0];
  const nonMetaHeader: string[] = [];
  for (const line of header) {
    if (line.startsWith('Item Class:')) {
      itemClass = line.replace('Item Class:', '').trim();
    } else if (line.startsWith('Rarity:')) {
      const r = line.replace('Rarity:', '').trim().toLowerCase();
      if (r === 'normal' || r === 'magic' || r === 'rare' || r === 'unique') {
        rarity = r;
      }
    } else {
      nonMetaHeader.push(line);
    }
  }

  if (nonMetaHeader.length >= 2) {
    name = nonMetaHeader[0];
    baseName = nonMetaHeader[nonMetaHeader.length - 1];
  } else if (nonMetaHeader.length === 1) {
    baseName = nonMetaHeader[0];
  }

  // Inspect remaining sections
  const metadataRegex =
    /^(Quality|Armour|Evasion Rating|Energy Shield|Physical Damage|Elemental Damage|Critical Hit Chance|Attacks per Second|Reload Time|Block chance|Requires|Requirements|Level|Str|Dex|Int|Sockets|Item Level|Spirit|Charm Slots|Note):/i;

  for (let i = 1; i < sections.length; i++) {
    const sec = sections[i];
    if (sec.length === 1 && sec[0].toLowerCase() === 'corrupted') {
      corrupted = true;
      continue;
    }
    if (sec.length === 1 && sec[0].toLowerCase() === 'sanctified') {
      sanctified = true;
      continue;
    }
    if (sec.length === 1 && sec[0].toLowerCase() === 'mirrored') {
      mirrored = true;
      continue;
    }

    let isMetaSection = false;
    for (const line of sec) {
      const ilvlMatch = line.match(/^Item Level:\s*(\d+)/i);
      if (ilvlMatch) {
        itemLevel = Math.max(1, Math.min(100, Number(ilvlMatch[1])));
        isMetaSection = true;
      }
      const qualMatch = line.match(/^Quality:\s*\+?(\d+)%/i);
      if (qualMatch) {
        quality = Number(qualMatch[1]);
        isMetaSection = true;
      }
      const sockMatch = line.match(/^Sockets:\s*(.+)/i);
      if (sockMatch) {
        sockets = sockMatch[1].trim().split(/\s+/).filter(Boolean).length;
        isMetaSection = true;
      }
      if (metadataRegex.test(line)) {
        isMetaSection = true;
      }
    }
    if (isMetaSection) continue;

    // Implicit / Enchant / Rune section?
    if (sec.every((l) => /\((?:implicit|enchant|rune)\)/i.test(l))) {
      for (const l of sec) implicits.push(l);
      continue;
    }

    // Flavor text / Note / Unidentified?
    if (sec.length === 1 && (/^Unidentified$/i.test(sec[0]) || /^Note:/i.test(sec[0]))) {
      continue;
    }

    // Explicit modifiers block
    for (const line of sec) {
      if (/\((?:implicit|enchant|rune)\)/i.test(line)) {
        implicits.push(line);
      } else {
        rawExplicitLines.push(line);
      }
    }
  }

  // Match Base Item (exact name first, then substring for magic items like "Hale Gemini Bow of the Fox")
  let matchedBase: CraftingBaseItem | null = null;
  if (baseName) {
    const cleanBase = baseName.replace(/^(Superior|Exceptional)\s+/i, '').trim().toLowerCase();
    matchedBase =
      db.baseItems.find((b) => b.name.toLowerCase() === cleanBase) ??
      db.baseItems
        .slice()
        .sort((a, b) => b.name.length - a.name.length)
        .find((b) => cleanBase.includes(b.name.toLowerCase())) ??
      null;
  }

  if (!matchedBase) {
    warnings.push(
      baseName
        ? `Could not auto-match base "${baseName}" — please pick the base item manually.`
        : 'Could not detect base item name — please pick the base item manually.',
    );
  }
  if (rarity === 'unique') {
    warnings.push('Unique items cannot be crafted with normal explicit currency orbs.');
  }
  if (corrupted) {
    warnings.push('This item is Corrupted — normal orbs/omens/essences cannot modify it (only Temple/Vaal currencies).');
  }
  if (sanctified) {
    warnings.push('This item is Sanctified — its modifiers are permanently locked.');
  }

  const pool = matchedBase ? resolveModPoolForBase(db, matchedBase, itemLevel) : [];
  const explicits: ExistingItemMod[] = [];

  for (const line of rawExplicitLines) {
    const fractured = /\(fractured\)/i.test(line);
    const desecrated = /\(desecrated\)/i.test(line);
    const cleaned = line.replace(/\s*\((?:fractured|desecrated|crafted)\)\s*/gi, '').trim();
    const match = pool.length > 0 ? matchModLineToPool(cleaned, pool, desecrated) : { group: null, tier: null, requiredLevel: null };
    explicits.push({
      rawText: cleaned,
      matchedGroupId: match.group?.id ?? null,
      matchedLabel: match.group?.label ?? null,
      affix: match.group?.affix ?? 'unknown',
      tier: match.tier,
      requiredLevel: match.requiredLevel,
      fractured,
      desecrated,
    });
  }

  const maxPerSide = rarity === 'magic' ? 1 : 3;
  const usedP = explicits.filter((e) => e.affix === 'prefix').length;
  const usedS = explicits.filter((e) => e.affix === 'suffix').length;

  return {
    itemClass: matchedBase?.itemClass ?? itemClass,
    rarity,
    name,
    baseName: matchedBase?.name ?? baseName,
    matchedBaseId: matchedBase?.id ?? null,
    itemLevel,
    quality,
    sockets,
    corrupted,
    sanctified,
    mirrored,
    implicits,
    explicits,
    openPrefixes: Math.max(0, maxPerSide - usedP),
    openSuffixes: Math.max(0, maxPerSide - usedS),
    warnings,
  };
}

/**
 * Generates standard PoE 2 clipboard item text and a direct Craft of Exile Beta import URL
 * (`https://beta.craftofexile.com/?game=poe2&eimport=...`) so users can practice clicking orbs.
 */
export function buildCraftOfExileExport(
  baseItem: CraftingBaseItem,
  itemLevel: number,
  rarity: ItemRarity,
  mods: Array<{ text: string; fractured?: boolean; desecrated?: boolean }>,
): { text: string; url: string } {
  const rarityTitle = rarity === 'normal' ? 'Normal' : rarity === 'magic' ? 'Magic' : 'Rare';
  const lines: string[] = [
    `Item Class: ${baseItem.itemClass}`,
    `Rarity: ${rarityTitle}`,
    ...(rarity === 'rare' ? ['Crafted Project'] : []),
    baseItem.name,
    '--------',
    `Item Level: ${itemLevel}`,
  ];

  if (baseItem.implicits.length > 0) {
    lines.push('--------');
    for (const imp of baseItem.implicits) {
      lines.push(`${imp} (implicit)`);
    }
  }

  if (mods.length > 0) {
    lines.push('--------');
    for (const m of mods) {
      const suffix = m.fractured ? ' (fractured)' : m.desecrated ? ' (desecrated)' : '';
      // Replace range like (120-139) with midpoint integer so CoE parses it cleanly
      const concrete = m.text.replace(/\((\d+(?:\.\d+)?)-(\d+(?:\.\d+)?)\)/g, (_, a, b) => {
        const mid = (Number(a) + Number(b)) / 2;
        return Number.isInteger(mid) ? String(mid) : mid.toFixed(1);
      });
      lines.push(`${concrete}${suffix}`);
    }
  }

  const text = lines.join('\n');
  const url = `https://beta.craftofexile.com/?game=poe2&eimport=${encodeURIComponent(text)}`;
  return { text, url };
}
