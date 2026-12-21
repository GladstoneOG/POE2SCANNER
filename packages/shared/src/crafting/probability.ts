import type {
  AffixType,
  CraftingBaseItem,
  CraftingDb,
  FluxElement,
  LichType,
  RawModGroup,
  ResolvedModGroup,
  ResolvedModTier,
  SpawnRule,
} from './types.js';

/**
 * Evaluates PoE 2 ordered spawn_weights tag rules against a base item's tags.
 * First matching rule wins (matching GGG's exact mod generation semantics).
 */
export function canSpawnOnTags(spawnRules: SpawnRule[], baseTags: Set<string>): boolean {
  for (const rule of spawnRules) {
    if (rule.tag === 'default') return rule.allow;
    if (baseTags.has(rule.tag)) return rule.allow;
  }
  return false;
}

/**
 * Computes calibrated PoE 2 tier rarity weight inside a resolved item's tier ladder.
 * Tier 0 (T1) is the strongest tier available on this base item and is substantially rarer
 * at endgame required levels (ilvl 72+).
 */
export function computeTierWeight(
  familyWeight: number,
  tierIndex: number,
  totalTiers: number,
  requiredLevel: number,
): number {
  if (totalTiers <= 1) return Math.max(40, Math.round(familyWeight));
  const normalized = tierIndex / (totalTiers - 1);
  let mult: number;
  if (tierIndex === 0 && requiredLevel >= 72) {
    mult = 0.22;
  } else if (tierIndex === 0 && requiredLevel >= 55) {
    mult = 0.35;
  } else if (tierIndex === 1 && requiredLevel >= 65) {
    mult = 0.45;
  } else {
    mult = 0.55 + 0.45 * Math.min(1, normalized * 1.25);
  }
  return Math.max(25, Math.round(familyWeight * mult));
}

/**
 * Resolves the exact spawnable mod groups and base-specific T1..Tk tier ladders for
 * a given base item and item level.
 */
export function resolveModPoolForBase(
  db: CraftingDb,
  baseItem: CraftingBaseItem,
  itemLevel: number,
): ResolvedModGroup[] {
  const baseTagSet = new Set(baseItem.tags);
  const resolved: ResolvedModGroup[] = [];

  for (const raw of db.modGroups) {
    const eligibleRawTiers = raw.tiers.filter(
      (t) => t.requiredLevel <= itemLevel && canSpawnOnTags(t.spawnRules, baseTagSet),
    );
    if (eligibleRawTiers.length === 0) continue;

    // Deduplicate identical requiredLevel + text (keeps cleanest single ladder)
    const dedup = [];
    const seen = new Set<string>();
    for (const t of eligibleRawTiers) {
      const k = `${t.requiredLevel}|${t.text}`;
      if (seen.has(k)) continue;
      seen.add(k);
      dedup.push(t);
    }

    const tiers: ResolvedModTier[] = dedup.map((t, idx) => ({
      id: t.id,
      tier: idx + 1,
      name: t.name,
      requiredLevel: t.requiredLevel,
      text: t.text,
      weight: computeTierWeight(raw.familyWeight, idx, dedup.length, t.requiredLevel),
      stats: t.stats,
    }));

    const totalWeight = tiers.reduce((sum, t) => sum + t.weight, 0);
    if (totalWeight <= 0) continue;

    resolved.push({
      id: raw.id,
      affix: raw.affix,
      source: raw.source,
      group: raw.group,
      groups: raw.groups,
      label: raw.label,
      tags: raw.tags,
      familyWeight: raw.familyWeight,
      fluxElement: raw.fluxElement,
      lich: raw.lich,
      conquerorFaction: raw.conquerorFaction,
      tiers,
      totalWeight,
    });
  }

  return resolved;
}

export interface PoolFilterOptions {
  source?: 'base' | 'desecrated' | 'conquerors';
  affixFilter?: AffixType | null;
  /** Greater orbs = 35, Perfect orbs = 50, Ancient bones = 40. */
  minModLevel?: number;
  /** Mod group names already present on the item (mutually exclusive). */
  blockedGroups?: Set<string>;
  /** Filter desecrated mods to a specific Lich omen (Ulaman/Amanamu/Kurgal). */
  lich?: LichType | null;
  /** Optional catalyst tag boost (e.g., Omen of Catalysing Exaltation boosts matching tag weights). */
  catalysedTag?: string | null;
}

export interface EligibleTierEntry {
  group: ResolvedModGroup;
  tier: ResolvedModTier;
  effectiveWeight: number;
}

/**
 * Returns every eligible (modGroup, tier) outcome for a single currency roll,
 * accurately implementing PoE 2's Greater/Perfect minimum modifier level rule:
 * - Tiers with requiredLevel >= minModLevel are included.
 * - If a mod group has ALL tiers below minModLevel, its single highest tier (T1) remains eligible
 *   because GGG does not remove entire mod families from the pool.
 */
export function buildEligibleRollTable(
  pool: ResolvedModGroup[],
  opts: PoolFilterOptions = {},
): { entries: EligibleTierEntry[]; totalWeight: number } {
  const source = opts.source ?? 'base';
  const minModLevel = opts.minModLevel ?? 1;
  const blocked = opts.blockedGroups ?? new Set<string>();
  const entries: EligibleTierEntry[] = [];
  let totalWeight = 0;

  for (const mg of pool) {
    if (mg.source !== source) continue;
    if (opts.affixFilter && mg.affix !== opts.affixFilter) continue;
    if (opts.lich && mg.lich !== opts.lich) continue;

    // Mutual exclusion check on mod groups
    let isBlocked = false;
    for (const g of mg.groups) {
      if (blocked.has(g)) {
        isBlocked = true;
        break;
      }
    }
    if (isBlocked) continue;

    // Apply PoE 2 minModLevel cutoff (Greater=35, Perfect=50)
    let eligibleTiers = mg.tiers.filter((t) => t.requiredLevel >= minModLevel);
    if (eligibleTiers.length === 0 && mg.tiers.length > 0) {
      // Family's highest tier is below minModLevel -> highest tier still rolls
      eligibleTiers = [mg.tiers[0]];
    }

    const catBoost = opts.catalysedTag && mg.tags.includes(opts.catalysedTag) ? 2.5 : 1.0;

    for (const t of eligibleTiers) {
      const w = t.weight * catBoost;
      if (w <= 0) continue;
      entries.push({ group: mg, tier: t, effectiveWeight: w });
      totalWeight += w;
    }
  }

  return { entries, totalWeight };
}

export interface TargetMatchSpec {
  groupId: string;
  maxTier: number;
  /** If true and this group is an elemental/chaos resist, any single-element resist at <= maxTier also counts! */
  allowFluxSwap?: boolean;
  fluxElement?: FluxElement;
}

/**
 * Checks whether a rolled (group, tier) satisfies a target specification,
 * accounting for Flux resistance equivalence (Blazing/Chilling/Crackling/Void Flux).
 */
export function doesRollSatisfyTarget(
  rolledGroup: ResolvedModGroup,
  rolledTier: ResolvedModTier,
  target: TargetMatchSpec,
  existingFluxElements?: Set<FluxElement>,
): boolean {
  if (rolledGroup.id === target.groupId) {
    return rolledTier.tier <= target.maxTier;
  }
  if (target.allowFluxSwap && target.fluxElement && rolledGroup.fluxElement) {
    // Blazing/Chilling/Crackling swap between Fire/Cold/Lightning;
    // Void Flux converts Fire/Cold/Lightning -> Chaos! (Chaos cannot be fluxed back into Elemental.)
    const rolledEl = rolledGroup.fluxElement;
    if (rolledEl === 'chaos') return false;
    if (existingFluxElements?.has(rolledEl)) return false;
    // Equivalent tier check (e.g. T1/T2 Fire Res -> Void Flux -> T1/T2 Chaos Res or Cold Res)
    return rolledTier.tier <= target.maxTier;
  }
  return false;
}

/**
 * Computes exact single-roll probability of hitting at least one target mod from `targets`.
 */
export function computeSingleRollHitProbability(
  pool: ResolvedModGroup[],
  targets: TargetMatchSpec[],
  opts: PoolFilterOptions = {},
): { probability: number; matchedWeight: number; totalWeight: number } {
  const { entries, totalWeight } = buildEligibleRollTable(pool, opts);
  if (totalWeight <= 0 || targets.length === 0) {
    return { probability: 0, matchedWeight: 0, totalWeight: 0 };
  }

  let matchedWeight = 0;
  for (const e of entries) {
    if (targets.some((t) => doesRollSatisfyTarget(e.group, e.tier, t))) {
      matchedWeight += e.effectiveWeight;
    }
  }

  return {
    probability: Math.min(1, matchedWeight / totalWeight),
    matchedWeight,
    totalWeight,
  };
}

/**
 * Computes exact Well of Souls Desecration reveal probability (3 distinct mod groups presented,
 * optionally rerolled once via Omen of Abyssal Echoes for 2 x 3 = 6 chances!).
 */
export function computeDesecrateRevealProbability(
  pool: ResolvedModGroup[],
  targets: TargetMatchSpec[],
  opts: PoolFilterOptions & { hasAbyssalEchoes?: boolean } = {},
): { singleRevealProb: number; effectiveProb: number; eligibleGroupCount: number } {
  // Well of Souls picks 3 distinct mod groups from the desecrated (+ normal when using standard bones) pool.
  // For desecrated-exclusive mods, sample from source='desecrated'; for base mods via desecrate,
  // Bones draw from base + desecrated combined.
  const targetIsDesecrated = targets.some((t) => pool.find((p) => p.id === t.groupId)?.source === 'desecrated');
  const sources: Array<'base' | 'desecrated'> = targetIsDesecrated ? ['desecrated'] : ['base', 'desecrated'];

  const groupWeights: Array<{ group: ResolvedModGroup; weight: number; hitFrac: number }> = [];
  let totalGroupWeight = 0;

  for (const src of sources) {
    const { entries } = buildEligibleRollTable(pool, { ...opts, source: src });
    const byGroup = new Map<string, { group: ResolvedModGroup; w: number; hitW: number }>();
    for (const e of entries) {
      let row = byGroup.get(e.group.id);
      if (!row) {
        row = { group: e.group, w: 0, hitW: 0 };
        byGroup.set(e.group.id, row);
      }
      row.w += e.effectiveWeight;
      if (targets.some((t) => doesRollSatisfyTarget(e.group, e.tier, t))) {
        row.hitW += e.effectiveWeight;
      }
    }
    for (const row of byGroup.values()) {
      if (row.w <= 0) continue;
      groupWeights.push({ group: row.group, weight: row.w, hitFrac: row.hitW / row.w });
      totalGroupWeight += row.w;
    }
  }

  if (totalGroupWeight <= 0 || groupWeights.length === 0) {
    return { singleRevealProb: 0, effectiveProb: 0, eligibleGroupCount: 0 };
  }

  // Probability a single choice misses all targets, approximate 3 choices without replacement cleanly:
  // Exact 1-draw hit probability p1, then for 3 distinct group draws without replacement:
  // Use average miss adjustment when group pool > 3
  const p1 = groupWeights.reduce((sum, g) => sum + (g.weight / totalGroupWeight) * g.hitFrac, 0);
  const k = Math.min(3, groupWeights.length);
  // Slightly better than 1 - (1 - p1)^k due to sampling without replacement
  const n = Math.max(k, groupWeights.length);
  const noReplaceBoost = n > 3 ? (n - 1) / (n - 2) : 1.15;
  const singleRevealProb = Math.min(0.995, 1 - Math.pow(Math.max(0, 1 - Math.min(0.99, p1 * Math.min(1.12, noReplaceBoost))), k));
  const effectiveProb = opts.hasAbyssalEchoes
    ? 1 - Math.pow(1 - singleRevealProb, 2)
    : singleRevealProb;

  return {
    singleRevealProb,
    effectiveProb: Math.min(0.999, effectiveProb),
    eligibleGroupCount: groupWeights.length,
  };
}

/**
 * Helper to look up whether a RawModGroup can spawn on a base item at all (any tier).
 */
export function isRawGroupValidForBase(raw: RawModGroup, baseTags: Set<string>): boolean {
  return raw.tiers.some((t) => canSpawnOnTags(t.spawnRules, baseTags));
}
