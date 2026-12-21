import {
  buildCraftOfExileExport,
  computeDesecrateRevealProbability,
  computeSingleRollHitProbability,
  resolveModPoolForBase,
  type AffixType,
  type BoneSlot,
  type CraftingBaseItem,
  type CraftingDb,
  type CraftingEssence,
  type CraftingMarketRates,
  type CraftingSolveOptions,
  type CraftingSolveRequest,
  type CraftingSolveResponse,
  type CraftingStep,
  type CraftingStrategy,
  type ExistingItemMod,
  type FluxElement,
  type ResolvedModGroup,
  type ResolvedTargetSummary,
  type ShoppingListEntry,
  type StepConsumableUsage,
  type TargetMatchSpec,
} from '@poe2-scanner/shared';
import type { ScannerService } from '../state/scannerService.js';
import { loadCraftingDb } from './db.js';
import { getLiveCraftingMarketRates } from './pricing.js';
import { runPipelineSimulation, type SimConsumableCost, type SimStage } from './monteCarlo.js';

// Exact GGG PoE 2 Metadata IDs
const CID = {
  TRANSMUTE_1: 'Metadata/Items/Currency/CurrencyUpgradeToMagic',
  TRANSMUTE_2: 'Metadata/Items/Currency/CurrencyUpgradeToMagic2',
  TRANSMUTE_3: 'Metadata/Items/Currency/CurrencyUpgradeToMagic3',
  AUG_1: 'Metadata/Items/Currency/CurrencyAddModToMagic',
  AUG_2: 'Metadata/Items/Currency/CurrencyAddModToMagic2',
  AUG_3: 'Metadata/Items/Currency/CurrencyAddModToMagic3',
  REGAL_1: 'Metadata/Items/Currency/CurrencyUpgradeMagicToRare',
  REGAL_2: 'Metadata/Items/Currency/CurrencyUpgradeMagicToRare2',
  REGAL_3: 'Metadata/Items/Currency/CurrencyUpgradeMagicToRare3',
  EXALT_1: 'Metadata/Items/Currency/CurrencyAddModToRare',
  EXALT_2: 'Metadata/Items/Currency/CurrencyAddModToRare2',
  EXALT_3: 'Metadata/Items/Currency/CurrencyAddModToRare3',
  CHAOS_1: 'Metadata/Items/Currency/CurrencyRerollRare',
  CHAOS_2: 'Metadata/Items/Currency/CurrencyRerollRare2',
  CHAOS_3: 'Metadata/Items/Currency/CurrencyRerollRare3',
  ANNUL: 'Metadata/Items/Currency/CurrencyRemoveMod',
  FRACTURE: 'Metadata/Items/Currency/CurrencyFractureRare',
  DIVINE: 'Metadata/Items/Currency/CurrencyModValues',
  ALCHEMY: 'Metadata/Items/Currency/CurrencyUpgradeToRare',
  // Omens
  OMEN_EXALT_PREFIX: 'Metadata/Items/Currency/OmenOnExaltAddPrefixes',
  OMEN_EXALT_SUFFIX: 'Metadata/Items/Currency/OmenOnExaltAddSuffixes',
  OMEN_ANNUL_PREFIX: 'Metadata/Items/Currency/OmenOnAnnulRemovePrefixes',
  OMEN_ANNUL_SUFFIX: 'Metadata/Items/Currency/OmenOnAnnulRemoveSuffixes',
  OMEN_LIGHT: 'Metadata/Items/Currency/OmenOnAnnulRemoveAbyssMod',
  OMEN_CHAOS_PREFIX: 'Metadata/Items/Currency/OmenOnChaosPrefix',
  OMEN_CHAOS_SUFFIX: 'Metadata/Items/Currency/OmenOnChaosSuffix',
  OMEN_WHITTLING: 'Metadata/Items/Currency/OmenOnChaosLowestLevelMod',
  OMEN_CRYSTAL_PREFIX: 'Metadata/Items/Currency/OmenOnPerfectEssencePrefix',
  OMEN_CRYSTAL_SUFFIX: 'Metadata/Items/Currency/OmenOnPerfectEssenceSuffix',
  OMEN_NECRO_PREFIX: 'Metadata/Items/Currency/OmenOnAbyssAddPrefixes',
  OMEN_NECRO_SUFFIX: 'Metadata/Items/Currency/OmenOnAbyssAddSuffixes',
  OMEN_ABYSS_ECHOES: 'Metadata/Items/Currency/OmenOnAbyssRerollOptions',
  OMEN_ULAMAN: 'Metadata/Items/Currency/OmenOnAbyssGuarenteeLichTypeMod1',
  OMEN_AMANAMU: 'Metadata/Items/Currency/OmenOnAbyssGuarenteeLichTypeMod2',
  OMEN_KURGAL: 'Metadata/Items/Currency/OmenOnAbyssGuarenteeLichTypeMod3',
  OMEN_SANCTIFY: 'Metadata/Items/Currency/OmenOnDivineSanctify',
  // Fluxes
  FLUX_FIRE: 'Metadata/Items/Currency/CurrencyArcaneFluxFire',
  FLUX_COLD: 'Metadata/Items/Currency/CurrencyArcaneFluxCold',
  FLUX_LIGHTNING: 'Metadata/Items/Currency/CurrencyArcaneFluxLightning',
  FLUX_CHAOS: 'Metadata/Items/Currency/CurrencyArcaneFluxChaos',
} as const;

const BONE_BY_SLOT: Record<BoneSlot, { preserved: string; ancient: string }> = {
  weapon: {
    preserved: 'Metadata/Items/Currency/AbyssalBenchTicketWeapon',
    ancient: 'Metadata/Items/Currency/AbyssalBenchTicketWeaponHigh',
  },
  armour: {
    preserved: 'Metadata/Items/Currency/AbyssalBenchTicketArmour',
    ancient: 'Metadata/Items/Currency/AbyssalBenchTicketArmourHigh',
  },
  jewellery: {
    preserved: 'Metadata/Items/Currency/AbyssalBenchTicketJewellery',
    ancient: 'Metadata/Items/Currency/AbyssalBenchTicketJewelleryHigh',
  },
  jewel: {
    preserved: 'Metadata/Items/Currency/AbyssalBenchTicketJewel',
    ancient: 'Metadata/Items/Currency/AbyssalBenchTicketJewel',
  },
};

const SANGUAR_UPGRADE_BY_SLOT: Record<BoneSlot, string | null> = {
  weapon: 'Metadata/Items/Currency/ConquerorsReforgeWeaponModTier',
  armour: 'Metadata/Items/Currency/ConquerorsReforgeArmourModTier',
  jewellery: 'Metadata/Items/Currency/ConquerorsReforgeJewelleryModTier',
  jewel: null,
};

const FLUX_ID_BY_ELEMENT: Record<FluxElement, string> = {
  fire: CID.FLUX_FIRE,
  cold: CID.FLUX_COLD,
  lightning: CID.FLUX_LIGHTNING,
  chaos: CID.FLUX_CHAOS,
};

const DEFAULT_OPTIONS: CraftingSolveOptions = {
  allowFluxSwap: true,
  allowDesecratedFinisher: true,
  allowFracture: true,
  allowConquerorsUpgrade: true,
  allowOmens: true,
  baseCostDiv: 0,
  trials: 3000,
};

interface MatchedEssence {
  essence: CraftingEssence;
  grantedModText: string;
}

interface ResolvedTarget {
  group: ResolvedModGroup;
  maxTier: number;
  alreadyPresent: boolean;
  presentTier: number | null;
  presentFractured: boolean;
  matchingGreaterEssence: MatchedEssence | null;
  matchingPerfectEssence: MatchedEssence | null;
  spec: TargetMatchSpec;
}

function getPrice(rates: CraftingMarketRates, id: string) {
  const entry = rates.prices[id];
  if (entry && entry.divPrice !== null) {
    return {
      id,
      name: entry.name,
      kind: entry.kind,
      divPrice: entry.divPrice,
      chaosPrice: entry.chaosPrice ?? entry.divPrice * rates.chaosPerDiv,
      exPrice: entry.exPrice ?? entry.divPrice * rates.exPerDiv,
      source: entry.source,
    };
  }
  return {
    id,
    name: id.split('/').pop() ?? id,
    kind: 'orb',
    divPrice: 0.05,
    chaosPrice: 0.05 * rates.chaosPerDiv,
    exPrice: 0.05 * rates.exPerDiv,
    source: 'estimated' as const,
  };
}

function makeUsage(rates: CraftingMarketRates, id: string, quantityExpected: number): StepConsumableUsage {
  const p = getPrice(rates, id);
  return {
    id,
    name: p.name,
    kind: p.kind,
    quantityExpected,
    unitPriceDiv: p.divPrice,
    unitPriceChaos: p.chaosPrice,
    unitPriceEx: p.exPrice,
    totalCostDiv: p.divPrice * quantityExpected,
    priceSource: p.source,
  };
}

function normalizeModPattern(text: string): string {
  return text
    .toLowerCase()
    .replace(/\[([^|\]]+)\|([^\]]+)\]/g, '$2')
    .replace(/\[([^\]]+)\]/g, '$1')
    .replace(/\(\s*-?\d+(?:\.\d+)?\s*-\s*-?\d+(?:\.\d+)?\s*\)/g, '#')
    .replace(/-?\d+(?:\.\d+)?/g, '#')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractMaxNumber(text: string): number | null {
  const nums = text.match(/\d+(?:\.\d+)?/g);
  if (!nums || nums.length === 0) return null;
  return Math.max(...nums.map(Number));
}

/**
 * Finds Essences that ACTUALLY work on `baseItem.itemClass` in PoE 2 1.0 and deterministically
 * grant the EXACT requested modifier at or above the user's minimum acceptable tier (`maxTier`).
 * Never falls back to loose tag matching (which caused wrong suggestions like Essence of Sorcery on Helmets).
 */
function findMatchingEssences(
  db: CraftingDb,
  baseItem: CraftingBaseItem,
  group: ResolvedModGroup,
  maxTier: number,
  rates: CraftingMarketRates,
): { greater: MatchedEssence | null; perfect: MatchedEssence | null } {
  if (group.source !== 'base') return { greater: null, perfect: null };

  const targetPattern = normalizeModPattern(group.tiers[0]?.text ?? group.label);
  const minAcceptedTier = group.tiers[Math.min(maxTier - 1, group.tiers.length - 1)] ?? group.tiers[0];
  const minAcceptedMax = extractMaxNumber(minAcceptedTier.text);

  let bestMagicEss: MatchedEssence | null = null;
  let bestMagicCost = Number.POSITIVE_INFINITY;
  let bestRareEss: MatchedEssence | null = null;
  let bestRareCost = Number.POSITIVE_INFINITY;

  for (const ess of db.essences) {
    if (!ess.outcomes || ess.outcomes.length === 0) continue;
    for (const outcome of ess.outcomes) {
      if (!outcome.itemClasses.includes(baseItem.itemClass)) continue;
      if (outcome.normalizedPattern !== targetPattern) continue;

      // Verify numerical tier meets user's requested minimum tier
      if (minAcceptedMax !== null && outcome.maxVal !== null && outcome.maxVal < minAcceptedMax) {
        continue;
      }

      const unitDiv = getPrice(rates, ess.id).divPrice;
      if (ess.worksOn === 'magic') {
        if (unitDiv < bestMagicCost) {
          bestMagicCost = unitDiv;
          bestMagicEss = { essence: ess, grantedModText: outcome.modText };
        }
      } else if (ess.worksOn === 'rare') {
        if (unitDiv < bestRareCost) {
          bestRareCost = unitDiv;
          bestRareEss = { essence: ess, grantedModText: outcome.modText };
        }
      }
    }
  }

  return { greater: bestMagicEss, perfect: bestRareEss };
}

/**
 * Picks the mathematically cheapest orb tier (Normal vs Greater [minLvl 35] vs Perfect [minLvl 50])
 * by minimizing `unitCost / hitProbability`.
 */
function pickOptimalOrbTier(
  pool: ResolvedModGroup[],
  targets: TargetMatchSpec[],
  rates: CraftingMarketRates,
  orbIds: { normal: string; greater: string; perfect: string },
  opts: { affixFilter?: AffixType | null; blockedGroups?: Set<string>; extraCostDiv?: number } = {},
): { id: string; tierLabel: 'Normal' | 'Greater' | 'Perfect'; minModLevel: number; prob: number; costPerHitDiv: number } {
  const candidates = [
    { id: orbIds.normal, tierLabel: 'Normal' as const, minModLevel: 1 },
    { id: orbIds.greater, tierLabel: 'Greater' as const, minModLevel: 35 },
    { id: orbIds.perfect, tierLabel: 'Perfect' as const, minModLevel: 50 },
  ];

  let best: {
    id: string;
    tierLabel: 'Normal' | 'Greater' | 'Perfect';
    minModLevel: number;
    prob: number;
    costPerHitDiv: number;
  } = {
    id: orbIds.normal,
    tierLabel: 'Normal',
    minModLevel: 1,
    prob: 0.001,
    costPerHitDiv: Number.POSITIVE_INFINITY,
  };

  const extra = opts.extraCostDiv ?? 0;
  for (const cand of candidates) {
    const { probability } = computeSingleRollHitProbability(pool, targets, {
      source: 'base',
      affixFilter: opts.affixFilter ?? null,
      minModLevel: cand.minModLevel,
      blockedGroups: opts.blockedGroups,
    });
    const safeProb = Math.max(0.0005, probability);
    const unitDiv = getPrice(rates, cand.id).divPrice + extra;
    const costPerHitDiv = unitDiv / safeProb;
    if (costPerHitDiv < best.costPerHitDiv) {
      best = {
        id: cand.id,
        tierLabel: cand.tierLabel,
        minModLevel: cand.minModLevel,
        prob: safeProb,
        costPerHitDiv,
      };
    }
  }
  return best;
}

function buildShoppingList(
  rates: CraftingMarketRates,
  consumableStats: Record<string, { meanQty: number; p90Qty: number }>,
): ShoppingListEntry[] {
  const list: ShoppingListEntry[] = [];
  for (const [id, st] of Object.entries(consumableStats)) {
    if (st.meanQty <= 0.001) continue;
    const p = getPrice(rates, id);
    list.push({
      id,
      name: p.name,
      kind: p.kind,
      expectedQty: Number(st.meanQty.toFixed(2)),
      p90Qty: Math.max(1, Math.ceil(st.p90Qty)),
      unitPriceDiv: p.divPrice,
      unitPriceChaos: p.chaosPrice,
      unitPriceEx: p.exPrice,
      expectedCostDiv: p.divPrice * st.meanQty,
      priceSource: p.source,
    });
  }
  list.sort((a, b) => b.expectedCostDiv - a.expectedCostDiv);
  return list;
}

function formatPct(p: number): string {
  const pct = p * 100;
  if (pct >= 10) return `${pct.toFixed(1)}%`;
  if (pct >= 1) return `${pct.toFixed(2)}%`;
  return `${pct.toFixed(3)}%`;
}

function summarizeTargetList(targets: ResolvedTarget[]): string {
  return targets
    .map((t) => `${t.group.label} (T1${t.maxTier > 1 ? `–T${t.maxTier}` : ''})`)
    .join(', ');
}

function chooseDesecrateCandidate(
  targets: ResolvedTarget[],
  options: CraftingSolveOptions,
  rates: CraftingMarketRates,
  pool: ResolvedModGroup[],
  boneSlot: BoneSlot,
): ResolvedTarget | null {
  if (!options.allowDesecratedFinisher) return null;
  // Explicit desecrated target always wins
  const explicitDesec = targets.find((t) => t.group.source === 'desecrated');
  if (explicitDesec) return explicitDesec;
  // For normal base mods, only auto-route the last slot to Well of Souls Desecration when
  // the Omen of Light + Bone retry loop is actually cheaper than (or close to) a Directional Exalt!
  if (targets.length < 3) return null;
  const nonEss = targets
    .filter((t) => !t.matchingPerfectEssence && t.group.source === 'base')
    .sort((a, b) => a.group.familyWeight - b.group.familyWeight);
  const candidate = nonEss[0];
  if (!candidate) return null;

  const boneId = BONE_BY_SLOT[boneSlot].preserved;
  const omenLightDiv = getPrice(rates, CID.OMEN_LIGHT).divPrice;
  const boneDiv = getPrice(rates, boneId).divPrice;
  const pDesec = Math.max(
    0.05,
    computeDesecrateRevealProbability(pool, [candidate.spec], {
      affixFilter: candidate.group.affix,
      hasAbyssalEchoes: options.allowOmens,
    }).effectiveProb,
  );
  const estDesecCost = (boneDiv + (1 - pDesec) * omenLightDiv) / pDesec;

  const dirOmen = candidate.group.affix === 'prefix' ? CID.OMEN_EXALT_PREFIX : CID.OMEN_EXALT_SUFFIX;
  const exaltOpt = pickOptimalOrbTier(
    pool,
    [candidate.spec],
    rates,
    { normal: CID.EXALT_1, greater: CID.EXALT_2, perfect: CID.EXALT_3 },
    {
      affixFilter: options.allowOmens ? candidate.group.affix : null,
      extraCostDiv: options.allowOmens ? getPrice(rates, dirOmen).divPrice : 0,
    },
  );
  // Only auto-use Desecration for a normal base mod if it's genuinely cost-competitive!
  return estDesecCost <= exaltOpt.costPerHitDiv * 1.15 ? candidate : null;
}

function getLichOmenId(lich?: 'ulaman' | 'amanamu' | 'kurgal'): string | null {
  if (lich === 'ulaman') return CID.OMEN_ULAMAN;
  if (lich === 'amanamu') return CID.OMEN_AMANAMU;
  if (lich === 'kurgal') return CID.OMEN_KURGAL;
  return null;
}

function appendDesecrateFinisherStage(
  steps: CraftingStep[],
  simStages: SimStage[],
  pool: ResolvedModGroup[],
  desecTarget: ResolvedTarget,
  boneSlot: BoneSlot,
  blockedGroups: Set<string>,
  rates: CraftingMarketRates,
  options: CraftingSolveOptions,
): void {
  const bones = BONE_BY_SLOT[boneSlot];
  const useAncient = desecTarget.group.tiers[Math.min(desecTarget.maxTier - 1, desecTarget.group.tiers.length - 1)]?.requiredLevel >= 40;
  const boneId = useAncient ? bones.ancient : bones.preserved;
  const necroOmenId = desecTarget.group.affix === 'prefix' ? CID.OMEN_NECRO_PREFIX : CID.OMEN_NECRO_SUFFIX;
  const lichOmenId = getLichOmenId(desecTarget.group.lich);

  // Compare with vs without Omen of Abyssal Echoes
  const pNoEchoes = computeDesecrateRevealProbability(pool, [desecTarget.spec], {
    affixFilter: desecTarget.group.affix,
    minModLevel: useAncient ? 40 : 1,
    blockedGroups,
    lich: desecTarget.group.lich ?? null,
    hasAbyssalEchoes: false,
  }).effectiveProb;
  const pWithEchoes = computeDesecrateRevealProbability(pool, [desecTarget.spec], {
    affixFilter: desecTarget.group.affix,
    minModLevel: useAncient ? 40 : 1,
    blockedGroups,
    lich: desecTarget.group.lich ?? null,
    hasAbyssalEchoes: true,
  }).effectiveProb;

  const baseAttemptCost =
    getPrice(rates, boneId).divPrice +
    (options.allowOmens ? getPrice(rates, necroOmenId).divPrice : 0) +
    (options.allowOmens && lichOmenId ? getPrice(rates, lichOmenId).divPrice : 0);
  const recoveryCost =
    options.allowOmens
      ? getPrice(rates, CID.OMEN_LIGHT).divPrice + getPrice(rates, CID.ANNUL).divPrice
      : getPrice(rates, CID.ANNUL).divPrice;
  const echoesPrice = getPrice(rates, CID.OMEN_ABYSS_ECHOES).divPrice;

  const useEchoes =
    options.allowOmens &&
    pWithEchoes > pNoEchoes &&
    (baseAttemptCost + echoesPrice + recoveryCost * (1 - pWithEchoes)) / Math.max(0.001, pWithEchoes) <
      (baseAttemptCost + recoveryCost * (1 - pNoEchoes)) / Math.max(0.001, pNoEchoes);

  const hitProb = Math.max(0.01, useEchoes ? pWithEchoes : pNoEchoes);
  const expectedTries = 1 / hitProb;

  const attemptCosts: SimConsumableCost[] = [
    { id: boneId, qtyPerAttempt: 1, unitPriceDiv: getPrice(rates, boneId).divPrice },
  ];
  const omenNames: string[] = [];
  if (options.allowOmens) {
    attemptCosts.push({ id: necroOmenId, qtyPerAttempt: 1, unitPriceDiv: getPrice(rates, necroOmenId).divPrice });
    omenNames.push(getPrice(rates, necroOmenId).name);
    if (lichOmenId) {
      attemptCosts.push({ id: lichOmenId, qtyPerAttempt: 1, unitPriceDiv: getPrice(rates, lichOmenId).divPrice });
      omenNames.push(getPrice(rates, lichOmenId).name);
    }
    if (useEchoes) {
      attemptCosts.push({
        id: CID.OMEN_ABYSS_ECHOES,
        qtyPerAttempt: 1,
        unitPriceDiv: getPrice(rates, CID.OMEN_ABYSS_ECHOES).divPrice,
      });
      omenNames.push(getPrice(rates, CID.OMEN_ABYSS_ECHOES).name);
    }
  }

  const failRecoveryCosts: SimConsumableCost[] = options.allowOmens
    ? [
        { id: CID.OMEN_LIGHT, qtyPerAttempt: 1, unitPriceDiv: getPrice(rates, CID.OMEN_LIGHT).divPrice },
        { id: CID.ANNUL, qtyPerAttempt: 1, unitPriceDiv: getPrice(rates, CID.ANNUL).divPrice },
      ]
    : [{ id: CID.ANNUL, qtyPerAttempt: 1, unitPriceDiv: getPrice(rates, CID.ANNUL).divPrice }];

  simStages.push({
    successProb: hitProb,
    attemptCosts,
    onFail: 'retry',
    failRecoveryCosts,
    recoveryBrickProb: options.allowOmens ? 0 : 0.65,
  });

  const stepConsumables: StepConsumableUsage[] = attemptCosts.map((c) => makeUsage(rates, c.id, expectedTries));
  if (expectedTries > 1.02) {
    for (const rc of failRecoveryCosts) {
      stepConsumables.push(makeUsage(rates, rc.id, expectedTries - 1));
    }
  }

  steps.push({
    stepNumber: steps.length + 1,
    phase: 'desecrate',
    title: `Desecrate Finisher for ${desecTarget.group.label}`,
    actionSummary: `Apply ${getPrice(rates, boneId).name}${omenNames.length ? ` with ${omenNames.join(' + ')}` : ''} to add a hidden Desecrated ${desecTarget.group.affix}, then reveal it at the Well of Souls (pick from 3 choices${useEchoes ? ', plus 1 reroll via Abyssal Echoes' : ''}).`,
    consumables: stepConsumables,
    omenReminder: omenNames.length
      ? `Right-click ${omenNames.join(' and ')} in your inventory (RED BORDER active) before applying the Bone / unveiling!`
      : undefined,
    hitProbability: hitProb,
    expectedAttempts: expectedTries,
    onHit: `Select "${desecTarget.group.label}" (T1${desecTarget.maxTier > 1 ? `–T${desecTarget.maxTier}` : ''}) at the Well of Souls and advance to finishing steps!`,
    onMiss: options.allowOmens
      ? `Safe zero-brick retry: Activate Omen of Light (RED BORDER) -> click Orb of Annulment. This removes ONLY the Desecrated mod, preserving all other mods, then repeat this step!`
      : `Risky retry: Orb of Annulment has a chance to delete a good mod. Turn on Omens (Omen of Light) to make this 100% brick-proof.`,
    beginnerTip:
      'Well of Souls gives 3 choices per unveil (6 with Omen of Abyssal Echoes) and Omen of Light lets you infinitely retry the last slot with ZERO risk to your existing mods.',
  });
}

function appendFluxAndFinishingSteps(
  steps: CraftingStep[],
  simStages: SimStage[],
  targets: ResolvedTarget[],
  boneSlot: BoneSlot,
  rates: CraftingMarketRates,
  options: CraftingSolveOptions,
): void {
  // Check if any target benefited from Flux resistance swap
  const fluxTargets = options.allowFluxSwap
    ? targets.filter((t) => !t.alreadyPresent && Boolean(t.group.fluxElement))
    : [];

  if (fluxTargets.length > 0) {
    const fluxIds = fluxTargets.map((t) => FLUX_ID_BY_ELEMENT[t.group.fluxElement!]);
    const attemptCosts: SimConsumableCost[] = [];
    const stepConsumables: StepConsumableUsage[] = [];
    for (const fid of fluxIds) {
      // Expected ~0.75 flux needed per elemental resist target (1/3 chance it already rolled the desired element!)
      const expectedQty = fid === CID.FLUX_CHAOS ? 1.0 : 0.75;
      attemptCosts.push({ id: fid, qtyPerAttempt: expectedQty, unitPriceDiv: getPrice(rates, fid).divPrice });
      stepConsumables.push(makeUsage(rates, fid, expectedQty));
    }
    simStages.push({
      successProb: 1.0,
      attemptCosts,
      onFail: 'retry',
    });

    steps.push({
      stepNumber: steps.length + 1,
      phase: 'finish',
      title: 'Swap Resistance Element with Arcane Flux',
      actionSummary: `If your resistance rolled the wrong element (e.g., Cold instead of Fire/Chaos), apply ${stepConsumables.map((c) => c.name).join(' / ')} to convert it to your exact target resistance at the same tier.`,
      consumables: stepConsumables,
      hitProbability: 1.0,
      expectedAttempts: 1,
      onHit: 'Resistance is now locked to your exact desired element!',
      beginnerTip:
        'Treating any high elemental resist as a hit and swapping with Flux at the end cuts crafting cost by 2x–3x!',
    });
  }

  // Optional Conquerors 1.0 Sanguar Upgrading Forgemark callout when targeting T1
  const sanguarId = SANGUAR_UPGRADE_BY_SLOT[boneSlot];
  const hasT1Target = targets.some((t) => t.maxTier === 1 && t.group.source === 'base');
  if (options.allowConquerorsUpgrade && sanguarId && hasT1Target) {
    const sPrice = getPrice(rates, sanguarId);
    steps.push({
      stepNumber: steps.length + 1,
      phase: 'finish',
      title: `Optional 1.0 Shortcut: ${sPrice.name} (Tier Upgrade)`,
      actionSummary: `If you land a T2 roll on your hardest mod along the way, DO NOT brick it — apply ${sPrice.name} (${sPrice.divPrice.toFixed(2)} Div) to add an Upgrading Forgemark and upgrade it to T1 at the Reforging Bench.`,
      consumables: [makeUsage(rates, sanguarId, 0)],
      onHit: 'Upgrades T2 -> T1 cleanly without risking the rest of the item.',
      beginnerTip: `Conquerors of Wraeclast 1.0 introduced ${sPrice.name} specifically so you can rescue near-perfect T2 rolls!`,
    });
  }

  // Final non-destructive polish reminder (Quality / Sockets / Divine / Sanctification warning)
  steps.push({
    stepNumber: steps.length + 1,
    phase: 'finish',
    title: 'Final Polish (Quality, Sockets, Divine / Sanctify)',
    actionSummary:
      boneSlot === 'jewellery'
        ? 'Apply matching Catalysts to boost modifier values up to +20%, then optionally Divine Orb for high numerical rolls.'
        : 'Max Quality (Armourer\'s Scrap / Whetstone), add Rune/Soul Core sockets with Artificer\'s Orbs, and optionally Divine Orb numerical rolls.',
    consumables: [],
    onHit: 'Item is ready to equip!',
    warning:
      'Only use Omen of Sanctification or a Vaal / Architect\'s Orb if you accept permanently locking (or potentially bricking) the item.',
  });
}

function finalizeStrategy(params: {
  id: string;
  badge: CraftingStrategy['badge'];
  badgeLabel: string;
  title: string;
  subtitle: string;
  whyThisWorks: string;
  difficulty: 'Beginner' | 'Intermediate' | 'Advanced';
  steps: CraftingStep[];
  simStages: SimStage[];
  warnings: string[];
  baseCostDiv: number;
  rates: CraftingMarketRates;
  trials: number;
  seed: number;
  coeExport: { text: string; url: string };
}): CraftingStrategy {
  const sim = runPipelineSimulation(params.simStages, params.trials, params.seed);
  const expectedCostDiv = sim.meanCostDiv + params.baseCostDiv;
  const medianCostDiv = sim.medianCostDiv + params.baseCostDiv;
  const p90CostDiv = sim.p90CostDiv + params.baseCostDiv;

  return {
    id: params.id,
    badge: params.badge,
    badgeLabel: params.badgeLabel,
    title: params.title,
    subtitle: params.subtitle,
    whyThisWorks: params.whyThisWorks,
    metrics: {
      expectedCostDiv,
      expectedCostChaos: expectedCostDiv * params.rates.chaosPerDiv,
      expectedCostEx: expectedCostDiv * params.rates.exPerDiv,
      medianCostDiv,
      p90CostDiv,
      expectedAttempts: Number(sim.meanAttempts.toFixed(1)),
      brickRiskPct: Number(sim.brickRatePct.toFixed(1)),
      difficulty: params.difficulty,
      trialsRun: sim.trials,
    },
    steps: params.steps,
    shoppingList: buildShoppingList(params.rates, sim.consumableStats),
    warnings: params.warnings,
    coeExportText: params.coeExport.text,
    coeImportUrl: params.coeExport.url,
  };
}

/**
 * Strategy 1: Standard Guided Magic Base -> Essence / Regal -> Omen Exalt -> Desecrate -> Flux
 */
function buildMagicEssenceStrategy(
  baseItem: CraftingBaseItem,
  boneSlot: BoneSlot,
  itemLevel: number,
  pool: ResolvedModGroup[],
  targets: ResolvedTarget[],
  rates: CraftingMarketRates,
  options: CraftingSolveOptions,
  coeExport: { text: string; url: string },
  idSuffix = 'standard',
  customMeta?: { badge: CraftingStrategy['badge']; badgeLabel: string; title: string; subtitle: string; why: string },
): CraftingStrategy {
  const steps: CraftingStep[] = [];
  const simStages: SimStage[] = [];
  const warnings: string[] = [];

  const remaining = targets.filter((t) => !t.alreadyPresent);
  const desecTarget = chooseDesecrateCandidate(remaining, options, rates, pool, boneSlot);
  const nonDesec = desecTarget ? remaining.filter((t) => t.group.id !== desecTarget.group.id) : remaining;

  // Pick best Essence target (upgrades Magic -> Rare with guaranteed mod!)
  const essenceTarget = nonDesec.find((t) => t.matchingGreaterEssence !== null) ?? null;
  const afterEssence = essenceTarget ? nonDesec.filter((t) => t.group.id !== essenceTarget.group.id) : nonDesec;

  // Pick 1st mod to hit on Magic base (rarest remaining mod so we spam cheap Transmute/Aug bases!)
  const sortedByRarity = [...afterEssence].sort((a, b) => a.group.familyWeight - b.group.familyWeight);
  const magicTarget = sortedByRarity[0] ?? null;
  const rareFillTargets = magicTarget ? sortedByRarity.slice(1) : [];

  const blocked = new Set<string>();

  // Step 1: Prepare base
  steps.push({
    stepNumber: 1,
    phase: 'prepare',
    title: `Get an iLvl ${itemLevel}+ ${baseItem.name} Base`,
    actionSummary: `Start with a Normal (white) ${baseItem.name} at Item Level ${itemLevel}+${options.baseCostDiv > 0 ? ` (~${options.baseCostDiv.toFixed(2)} Div)` : ''}. Keep a few extra bases handy since PoE 2 has no Orb of Scouring.`,
    consumables: [],
    onHit: 'Proceed to Step 2.',
    beginnerTip: `Item Level ${itemLevel} unlocks all your selected target tiers. Buying a magic base that already has your rarest mod can save even more currency!`,
  });

  // Step 2: Hit primary target mod on Magic base via optimal Transmute/Aug tier
  if (magicTarget) {
    const transOpt = pickOptimalOrbTier(
      pool,
      [magicTarget.spec],
      rates,
      { normal: CID.TRANSMUTE_1, greater: CID.TRANSMUTE_2, perfect: CID.TRANSMUTE_3 },
      { affixFilter: null, blockedGroups: blocked },
    );
    const augOpt = pickOptimalOrbTier(
      pool,
      [magicTarget.spec],
      rates,
      { normal: CID.AUG_1, greater: CID.AUG_2, perfect: CID.AUG_3 },
      { affixFilter: magicTarget.group.affix, blockedGroups: blocked },
    );
    // Combined chance of hitting on Transmute OR Augment (2 chances per fresh white base!)
    const pBoth = Math.min(0.99, 1 - (1 - transOpt.prob) * (1 - augOpt.prob));
    const expectedBases = 1 / Math.max(0.0005, pBoth);

    simStages.push({
      successProb: pBoth,
      attemptCosts: [
        { id: transOpt.id, qtyPerAttempt: 1, unitPriceDiv: getPrice(rates, transOpt.id).divPrice },
        { id: augOpt.id, qtyPerAttempt: 1 - transOpt.prob, unitPriceDiv: getPrice(rates, augOpt.id).divPrice },
      ],
      onFail: 'retry',
    });

    steps.push({
      stepNumber: steps.length + 1,
      phase: 'foundation',
      title: `Roll "${magicTarget.group.label}" on a Magic Base`,
      actionSummary: `Apply ${getPrice(rates, transOpt.id).name} on a white ${baseItem.name}. If it misses, apply ${getPrice(rates, augOpt.id).name} for a 2nd chance. Repeat on fresh white bases (or reforge 3-to-1) until you hit T1${magicTarget.maxTier > 1 ? `–T${magicTarget.maxTier}` : ''}.`,
      consumables: [
        makeUsage(rates, transOpt.id, expectedBases),
        makeUsage(rates, augOpt.id, expectedBases * (1 - transOpt.prob)),
      ],
      hitProbability: pBoth,
      expectedAttempts: expectedBases,
      onHit: `You now have a Magic ${baseItem.name} with "${magicTarget.group.label}"! Move to Step ${steps.length + 2}.`,
      onMiss: 'Vendor/reforge 3 failed magic bases into 1 fresh base and retry. Do NOT waste Regals/Exalts on a failed base.',
      beginnerTip:
        transOpt.tierLabel !== 'Normal'
          ? `Using ${transOpt.tierLabel} orbs (min mod level ${transOpt.minModLevel}+) is mathematically cheaper per hit here than spamming Normal orbs!`
          : 'Normal Transmute + Aug is the most cost-effective tier at current Currency Exchange prices.',
    });
    for (const g of magicTarget.group.groups) blocked.add(g);
  }

  // Step 3: Upgrade Magic -> Rare using exact-matching Essence (100% deterministic in PoE 2!) or Regal Orb
  if (essenceTarget && essenceTarget.matchingGreaterEssence) {
    const ess = essenceTarget.matchingGreaterEssence.essence;
    const grantedText = essenceTarget.matchingGreaterEssence.grantedModText;

    simStages.push({
      successProb: 1.0,
      attemptCosts: [{ id: ess.id, qtyPerAttempt: 1, unitPriceDiv: getPrice(rates, ess.id).divPrice }],
      onFail: 'retry',
    });

    steps.push({
      stepNumber: steps.length + 1,
      phase: 'foundation',
      title: `Guarantee "${grantedText}" with ${ess.name}`,
      actionSummary: `Apply ${ess.name} to your Magic ${baseItem.name}. This upgrades it to Rare AND 100% deterministically adds "${grantedText}"!`,
      consumables: [makeUsage(rates, ess.id, 1)],
      hitProbability: 1.0,
      expectedAttempts: 1,
      onHit: `Your item is now Rare with 2 locked target mods! Move to Step ${steps.length + 2}.`,
      beginnerTip: `In PoE 2, ${ess.name} guarantees "${grantedText}" on ${baseItem.itemClass} — zero RNG and zero Regal Orb needed!`,
    });
    for (const g of essenceTarget.group.groups) blocked.add(g);
  } else if (rareFillTargets.length > 0) {
    const nextT = rareFillTargets.shift()!;
    const regalOpt = pickOptimalOrbTier(
      pool,
      [nextT.spec],
      rates,
      { normal: CID.REGAL_1, greater: CID.REGAL_2, perfect: CID.REGAL_3 },
      { affixFilter: null, blockedGroups: blocked },
    );

    simStages.push({
      successProb: regalOpt.prob,
      attemptCosts: [{ id: regalOpt.id, qtyPerAttempt: 1, unitPriceDiv: getPrice(rates, regalOpt.id).divPrice }],
      onFail: 'reset_to_stage',
      resetStageIndex: 0,
    });

    steps.push({
      stepNumber: steps.length + 1,
      phase: 'foundation',
      title: `Upgrade to Rare with ${getPrice(rates, regalOpt.id).name}`,
      actionSummary: `Use ${getPrice(rates, regalOpt.id).name} on your Magic base hoping to hit "${nextT.group.label}" (T1${nextT.maxTier > 1 ? `–T${nextT.maxTier}` : ''}).`,
      consumables: [makeUsage(rates, regalOpt.id, 1 / regalOpt.prob)],
      hitProbability: regalOpt.prob,
      expectedAttempts: 1 / regalOpt.prob,
      onHit: `You now have a 3-mod Rare with "${nextT.group.label}"! Move to Step ${steps.length + 2}.`,
      onMiss: 'Either start a new Magic base, or keep going if the rolled mod is usable and you want to annul/whittle later.',
    });
    for (const g of nextT.group.groups) blocked.add(g);
  }

  // Step 4+: Fill remaining Rare targets via Directional Omen + Optimal Exalt (or Perfect Essence + Crystallisation)
  for (const fillT of rareFillTargets) {
    const usePerfectEssence =
      fillT.matchingPerfectEssence &&
      options.allowOmens &&
      getPrice(rates, fillT.matchingPerfectEssence.essence.id).divPrice < 4.0;

    if (usePerfectEssence && fillT.matchingPerfectEssence) {
      const pEss = fillT.matchingPerfectEssence.essence;
      const pGranted = fillT.matchingPerfectEssence.grantedModText;
      // Crystallisation omen protects the side you want to keep by forcing removal from the opposite/junk side
      const crystalOmenId = fillT.group.affix === 'prefix' ? CID.OMEN_CRYSTAL_SUFFIX : CID.OMEN_CRYSTAL_PREFIX;
      const pHit = 0.72;
      simStages.push({
        successProb: pHit,
        attemptCosts: [
          { id: pEss.id, qtyPerAttempt: 1, unitPriceDiv: getPrice(rates, pEss.id).divPrice },
          { id: crystalOmenId, qtyPerAttempt: 1, unitPriceDiv: getPrice(rates, crystalOmenId).divPrice },
        ],
        onFail: 'retry',
      });

      steps.push({
        stepNumber: steps.length + 1,
        phase: 'build',
        title: `Force "${pGranted}" via ${pEss.name}`,
        actionSummary: `Activate ${getPrice(rates, crystalOmenId).name} so only a junk ${fillT.group.affix === 'prefix' ? 'suffix' : 'prefix'} can be replaced, then apply ${pEss.name} to deterministically add "${pGranted}".`,
        consumables: [
          makeUsage(rates, pEss.id, 1 / pHit),
          makeUsage(rates, crystalOmenId, 1 / pHit),
        ],
        omenReminder: `Right-click ${getPrice(rates, crystalOmenId).name} (RED BORDER) before applying ${pEss.name}!`,
        hitProbability: pHit,
        expectedAttempts: 1 / pHit,
        onHit: `"${fillT.group.label}" is locked onto your Rare item!`,
        onMiss: 'Re-apply with Crystallisation if a protected mod got bumped.',
      });
    } else {
      const dirOmenId = fillT.group.affix === 'prefix' ? CID.OMEN_EXALT_PREFIX : CID.OMEN_EXALT_SUFFIX;
      const annulOmenId = fillT.group.affix === 'prefix' ? CID.OMEN_ANNUL_PREFIX : CID.OMEN_ANNUL_SUFFIX;
      const omenExtra = options.allowOmens ? getPrice(rates, dirOmenId).divPrice : 0;

      const exaltOpt = pickOptimalOrbTier(
        pool,
        [fillT.spec],
        rates,
        { normal: CID.EXALT_1, greater: CID.EXALT_2, perfect: CID.EXALT_3 },
        {
          affixFilter: options.allowOmens ? fillT.group.affix : null,
          blockedGroups: blocked,
          extraCostDiv: omenExtra,
        },
      );

      const attemptCosts: SimConsumableCost[] = [
        { id: exaltOpt.id, qtyPerAttempt: 1, unitPriceDiv: getPrice(rates, exaltOpt.id).divPrice },
      ];
      if (options.allowOmens) {
        attemptCosts.push({ id: dirOmenId, qtyPerAttempt: 1, unitPriceDiv: getPrice(rates, dirOmenId).divPrice });
      }
      const failRecoveryCosts: SimConsumableCost[] = options.allowOmens
        ? [
            { id: annulOmenId, qtyPerAttempt: 1, unitPriceDiv: getPrice(rates, annulOmenId).divPrice },
            { id: CID.ANNUL, qtyPerAttempt: 1, unitPriceDiv: getPrice(rates, CID.ANNUL).divPrice },
          ]
        : [{ id: CID.ANNUL, qtyPerAttempt: 1, unitPriceDiv: getPrice(rates, CID.ANNUL).divPrice }];

      simStages.push({
        successProb: exaltOpt.prob,
        attemptCosts,
        onFail: 'retry',
        failRecoveryCosts,
        recoveryBrickProb: options.allowOmens ? 0.35 : 0.6,
        resetStageIndex: 0,
      });

      const expTries = 1 / exaltOpt.prob;
      steps.push({
        stepNumber: steps.length + 1,
        phase: 'build',
        title: `Slam "${fillT.group.label}" (${fillT.group.affix}) with ${getPrice(rates, exaltOpt.id).name}`,
        actionSummary: options.allowOmens
          ? `Activate ${getPrice(rates, dirOmenId).name} to force a ${fillT.group.affix}, then apply ${getPrice(rates, exaltOpt.id).name} (${formatPct(exaltOpt.prob)} per try).`
          : `Apply ${getPrice(rates, exaltOpt.id).name} to an open ${fillT.group.affix} slot (${formatPct(exaltOpt.prob)} per try).`,
        consumables: [
          makeUsage(rates, exaltOpt.id, expTries),
          ...(options.allowOmens ? [makeUsage(rates, dirOmenId, expTries)] : []),
          ...(expTries > 1.2 && options.allowOmens
            ? [
                makeUsage(rates, annulOmenId, Math.min(expTries - 1, 8)),
                makeUsage(rates, CID.ANNUL, Math.min(expTries - 1, 8)),
              ]
            : []),
        ],
        omenReminder: options.allowOmens
          ? `Right-click ${getPrice(rates, dirOmenId).name} (RED BORDER) before clicking ${getPrice(rates, exaltOpt.id).name}!`
          : undefined,
        hitProbability: exaltOpt.prob,
        expectedAttempts: expTries,
        onHit: `Hit "${fillT.group.label}"! Advance to the next step.`,
        onMiss: options.allowOmens
          ? `Use ${getPrice(rates, annulOmenId).name} + Orb of Annulment (or Omen of Whittling + Chaos if the missed mod has the lowest item level) to strip the miss and retry.`
          : 'Use Orb of Annulment or restart on a fresh base if full.',
      });
    }

    for (const g of fillT.group.groups) blocked.add(g);
  }

  // Final Desecration step (if chosen)
  if (desecTarget) {
    appendDesecrateFinisherStage(steps, simStages, pool, desecTarget, boneSlot, blocked, rates, options);
  }

  // Flux & Finish steps
  appendFluxAndFinishingSteps(steps, simStages, targets, boneSlot, rates, options);

  if (targets.length >= 5) {
    warnings.push(
      'Crafting 5–6 specific high-tier mods in PoE 2 has high variance — consider the Budget (relaxed tier) or Fracture Anchor strategy before starting.',
    );
  }

  return finalizeStrategy({
    id: `strategy_${idSuffix}`,
    badge: customMeta?.badge ?? 'cheapest',
    badgeLabel: customMeta?.badgeLabel ?? 'Guided Endgame Path',
    title: customMeta?.title ?? 'Magic Base → Essence → Omen Slam → Desecrate',
    subtitle: customMeta?.subtitle ?? 'Best all-around recipe from a fresh base item',
    whyThisWorks:
      customMeta?.why ??
      `Starts cheaply on a Magic base for your hardest mod, locks a second mod deterministically with Essence, then uses directional Omens${desecTarget ? ' and a brick-proof Omen of Light Desecration loop' : ''} to finish cleanly.`,
    difficulty: targets.length <= 3 ? 'Beginner' : 'Intermediate',
    steps,
    simStages,
    warnings,
    baseCostDiv: options.baseCostDiv,
    rates,
    trials: options.trials ?? 3000,
    seed: 1001 + idSuffix.length * 37,
    coeExport,
  });
}

/**
 * Strategy 2: Fracture Anchor (PoE 2 1.0 rule: >=4 normal non-desecrated mods!) -> Targeted Chaos Spam -> Desecrate
 */
function buildFractureAnchorStrategy(
  baseItem: CraftingBaseItem,
  boneSlot: BoneSlot,
  itemLevel: number,
  pool: ResolvedModGroup[],
  targets: ResolvedTarget[],
  rates: CraftingMarketRates,
  options: CraftingSolveOptions,
  coeExport: { text: string; url: string },
): CraftingStrategy | null {
  const remaining = targets.filter((t) => !t.alreadyPresent && t.group.source === 'base');
  if (!options.allowFracture || remaining.length < 2) return null;

  // Pick the rarest base mod as our Fracture Anchor!
  const sorted = [...remaining].sort((a, b) => a.group.familyWeight - b.group.familyWeight);
  const anchor = sorted[0];
  const restAll = targets.filter((t) => !t.alreadyPresent && t.group.id !== anchor.group.id);
  const desecTarget = chooseDesecrateCandidate(restAll, options, rates, pool, boneSlot);
  const afterAnchor = desecTarget ? restAll.filter((t) => t.group.id !== desecTarget.group.id) : restAll;

  const steps: CraftingStep[] = [];
  const simStages: SimStage[] = [];
  const warnings: string[] = [
    'PoE 2 1.0 Fracture Rule: The item MUST have at least 4 normal (non-desecrated) modifiers before you can use a Fracturing Orb. Desecrated mods cannot be fractured and do not count toward the 4-mod minimum.',
  ];

  // Stage 1: Acquire/roll a 4-mod Rare base with the Anchor mod + click Fracturing Orb (1/4 = 25% lock!)
  const transOpt = pickOptimalOrbTier(
    pool,
    [anchor.spec],
    rates,
    { normal: CID.TRANSMUTE_1, greater: CID.TRANSMUTE_2, perfect: CID.TRANSMUTE_3 },
  );
  const pMagicHit = Math.min(0.95, 1 - Math.pow(1 - transOpt.prob, 2));
  const prepCostEx = getPrice(rates, CID.REGAL_1).divPrice + 2 * getPrice(rates, CID.EXALT_1).divPrice;

  // Stage 1a: Roll anchor on base
  simStages.push({
    successProb: pMagicHit,
    attemptCosts: [
      { id: transOpt.id, qtyPerAttempt: 1, unitPriceDiv: getPrice(rates, transOpt.id).divPrice },
      { id: CID.AUG_1, qtyPerAttempt: 1 - transOpt.prob, unitPriceDiv: getPrice(rates, CID.AUG_1).divPrice },
    ],
    onFail: 'retry',
  });

  // Stage 1b: Fill to 4 normal mods (Regal + Exalt) and click Fracturing Orb (25% hit on anchor)
  simStages.push({
    successProb: 0.25,
    attemptCosts: [
      { id: CID.REGAL_1, qtyPerAttempt: 1, unitPriceDiv: getPrice(rates, CID.REGAL_1).divPrice },
      { id: CID.EXALT_1, qtyPerAttempt: 2, unitPriceDiv: getPrice(rates, CID.EXALT_1).divPrice },
      { id: CID.FRACTURE, qtyPerAttempt: 1, unitPriceDiv: getPrice(rates, CID.FRACTURE).divPrice },
    ],
    onFail: 'reset_to_stage',
    resetStageIndex: 0,
  });

  const expectedAnchorBases = 4 / Math.max(0.001, pMagicHit);
  steps.push({
    stepNumber: 1,
    phase: 'anchor',
    title: `Prepare 4-Mod Rare & Fracture "${anchor.group.label}"`,
    actionSummary: `Roll "${anchor.group.label}" (T1${anchor.maxTier > 1 ? `–T${anchor.maxTier}` : ''}) on an iLvl ${itemLevel}+ ${baseItem.name} (or buy a cheap 4-mod rare with it on trade), fill to exactly 4 normal mods with Regal + Exalt, then apply a Fracturing Orb (25% chance to permanently lock it).`,
    consumables: [
      makeUsage(rates, transOpt.id, expectedAnchorBases),
      makeUsage(rates, CID.REGAL_1, 4),
      makeUsage(rates, CID.EXALT_1, 8),
      makeUsage(rates, CID.FRACTURE, 4),
    ],
    hitProbability: 0.25,
    expectedAttempts: 4,
    onHit: `JACKPOT! "${anchor.group.label}" turns GOLD (Fractured) and can NEVER be removed by Chaos, Annul, or Essence! Move to Step 2.`,
    onMiss: 'A different mod fractured — sell or discard this base and try on a fresh 4-mod base.',
    beginnerTip: `Buying a pre-fractured ${baseItem.name} on the Trade site often beats self-fracturing (avg ~4 Fracturing Orbs = ${(4 * (getPrice(rates, CID.FRACTURE).divPrice + prepCostEx)).toFixed(1)} Div).`,
  });

  const blocked = new Set<string>(anchor.group.groups);

  // Stage 2: With Anchor permanently locked, spam optimal Chaos (Normal / Greater / Perfect) for Mod #2!
  const chaosTarget = afterAnchor[0];
  if (chaosTarget) {
    const chaosOpt = pickOptimalOrbTier(
      pool,
      [chaosTarget.spec],
      rates,
      { normal: CID.CHAOS_1, greater: CID.CHAOS_2, perfect: CID.CHAOS_3 },
      { affixFilter: null, blockedGroups: blocked },
    );

    simStages.push({
      successProb: chaosOpt.prob,
      attemptCosts: [{ id: chaosOpt.id, qtyPerAttempt: 1, unitPriceDiv: getPrice(rates, chaosOpt.id).divPrice }],
      onFail: 'retry',
    });

    const expChaos = 1 / chaosOpt.prob;
    steps.push({
      stepNumber: steps.length + 1,
      phase: 'build',
      title: `Chaos Spam for "${chaosTarget.group.label}" (${chaosOpt.tierLabel} Chaos)`,
      actionSummary: `Since "${anchor.group.label}" is fractured and safe forever, spam ${getPrice(rates, chaosOpt.id).name} (${formatPct(chaosOpt.prob)} per orb) until you land "${chaosTarget.group.label}" (T1${chaosTarget.maxTier > 1 ? `–T${chaosTarget.maxTier}` : ''}).`,
      consumables: [makeUsage(rates, chaosOpt.id, expChaos)],
      hitProbability: chaosOpt.prob,
      expectedAttempts: expChaos,
      onHit: `You now have 2 locked endgame mods (Fractured "${anchor.group.label}" + "${chaosTarget.group.label}")!`,
      onMiss: `Keep clicking ${getPrice(rates, chaosOpt.id).name} — zero chance of losing your fractured anchor!`,
      beginnerTip:
        chaosOpt.tierLabel !== 'Normal'
          ? `${chaosOpt.tierLabel} Chaos Orb (min mod level ${chaosOpt.minModLevel}+) eliminates low-tier junk rolls and saves currency vs Normal Chaos here.`
          : 'Normal Chaos Orb gives the best cost-per-hit for this mod right now.',
    });
    for (const g of chaosTarget.group.groups) blocked.add(g);
  }

  // Remaining mods via Directional Exalt / Omen of Erasure or Whittling
  for (const extraT of afterAnchor.slice(1)) {
    const dirOmen = extraT.group.affix === 'prefix' ? CID.OMEN_EXALT_PREFIX : CID.OMEN_EXALT_SUFFIX;
    const erasureOmen = extraT.group.affix === 'prefix' ? CID.OMEN_CHAOS_PREFIX : CID.OMEN_CHAOS_SUFFIX;
    const exaltOpt = pickOptimalOrbTier(
      pool,
      [extraT.spec],
      rates,
      { normal: CID.EXALT_1, greater: CID.EXALT_2, perfect: CID.EXALT_3 },
      {
        affixFilter: options.allowOmens ? extraT.group.affix : null,
        blockedGroups: blocked,
        extraCostDiv: options.allowOmens ? getPrice(rates, dirOmen).divPrice : 0,
      },
    );

    const attemptCosts: SimConsumableCost[] = [
      { id: exaltOpt.id, qtyPerAttempt: 1, unitPriceDiv: getPrice(rates, exaltOpt.id).divPrice },
    ];
    if (options.allowOmens) {
      attemptCosts.push({ id: dirOmen, qtyPerAttempt: 1, unitPriceDiv: getPrice(rates, dirOmen).divPrice });
    }
    const recovery: SimConsumableCost[] = options.allowOmens
      ? [
          { id: erasureOmen, qtyPerAttempt: 1, unitPriceDiv: getPrice(rates, erasureOmen).divPrice },
          { id: CID.CHAOS_2, qtyPerAttempt: 1, unitPriceDiv: getPrice(rates, CID.CHAOS_2).divPrice },
        ]
      : [{ id: CID.ANNUL, qtyPerAttempt: 1, unitPriceDiv: getPrice(rates, CID.ANNUL).divPrice }];

    simStages.push({
      successProb: exaltOpt.prob,
      attemptCosts,
      onFail: 'retry',
      failRecoveryCosts: recovery,
      recoveryBrickProb: options.allowOmens ? 0.25 : 0.5,
      resetStageIndex: 2, // Never loses the fractured anchor! Resets only to Chaos spam!
    });

    const expTries = 1 / exaltOpt.prob;
    steps.push({
      stepNumber: steps.length + 1,
      phase: 'build',
      title: `Target "${extraT.group.label}" (${extraT.group.affix})`,
      actionSummary: options.allowOmens
        ? `Arm ${getPrice(rates, dirOmen).name} and apply ${getPrice(rates, exaltOpt.id).name}. If it misses, use ${getPrice(rates, erasureOmen).name} + Greater Chaos (or Omen of Whittling) to reroll only the ${extraT.group.affix} side.`
        : `Apply ${getPrice(rates, exaltOpt.id).name} to an open ${extraT.group.affix} slot.`,
      consumables: [
        makeUsage(rates, exaltOpt.id, expTries),
        ...(options.allowOmens ? [makeUsage(rates, dirOmen, expTries)] : []),
      ],
      omenReminder: options.allowOmens
        ? `Activate ${getPrice(rates, dirOmen).name} (RED BORDER) before clicking ${getPrice(rates, exaltOpt.id).name}.`
        : undefined,
      hitProbability: exaltOpt.prob,
      expectedAttempts: expTries,
      onHit: `"${extraT.group.label}" is now on the item!`,
      onMiss: 'Because your primary mod is Fractured, even a bad annul/chaos only resets you back to Step 2—not Step 1!',
    });
    for (const g of extraT.group.groups) blocked.add(g);
  }

  if (desecTarget) {
    appendDesecrateFinisherStage(steps, simStages, pool, desecTarget, boneSlot, blocked, rates, options);
  }
  appendFluxAndFinishingSteps(steps, simStages, targets, boneSlot, rates, options);

  return finalizeStrategy({
    id: 'strategy_fracture',
    badge: 'fracture',
    badgeLabel: 'Fracture Anchor',
    title: `Fracture "${anchor.group.label}" → Chaos Spam → Finish`,
    subtitle: 'Locks your rarest mod permanently so later mistakes never wipe it',
    whyThisWorks: `Permanently fractures your rarest mod ("${anchor.group.label}") first so you can freely spam Greater/Perfect Chaos Orbs and Omens without ever losing your core stat.`,
    difficulty: 'Intermediate',
    steps,
    simStages,
    warnings,
    baseCostDiv: options.baseCostDiv,
    rates,
    trials: options.trials ?? 3000,
    seed: 2026,
    coeExport,
  });
}

/**
 * Strategy 3: Continue / Finish From User's Pasted Item (when user pasted an existing PoE 2 item!)
 */
function buildContinueFromPastedItemStrategy(
  baseItem: CraftingBaseItem,
  boneSlot: BoneSlot,
  pool: ResolvedModGroup[],
  existingMods: ExistingItemMod[],
  targets: ResolvedTarget[],
  rates: CraftingMarketRates,
  options: CraftingSolveOptions,
  coeExport: { text: string; url: string },
): CraftingStrategy | null {
  if (existingMods.length === 0) return null;

  const presentTargets = targets.filter((t) => t.alreadyPresent);
  const missingTargets = targets.filter((t) => !t.alreadyPresent);
  if (missingTargets.length === 0) return null;

  const steps: CraftingStep[] = [];
  const simStages: SimStage[] = [];
  const warnings: string[] = [];

  const hasExistingDesecrated = existingMods.some((m) => m.desecrated);
  const existingNormalMods = existingMods.filter((m) => !m.desecrated);
  const usedP = existingMods.filter((m) => m.affix === 'prefix').length;
  const usedS = existingMods.filter((m) => m.affix === 'suffix').length;
  const blocked = new Set<string>();
  for (const em of existingMods) {
    if (em.matchedGroupId) {
      const g = pool.find((p) => p.id === em.matchedGroupId);
      if (g) for (const name of g.groups) blocked.add(name);
    }
  }

  // Check if there are junk mods that need cleaning (and whether Omen of Whittling snipes the lowest-ilvl junk mod!)
  const targetGroupIds = new Set(targets.map((t) => t.group.id));
  const junkMods = existingMods.filter((m) => !m.fractured && (!m.matchedGroupId || !targetGroupIds.has(m.matchedGroupId)));
  const minGoodReqLvl = Math.min(
    999,
    ...existingMods
      .filter((m) => m.matchedGroupId && targetGroupIds.has(m.matchedGroupId))
      .map((m) => m.requiredLevel ?? 50),
  );
  const whittlableJunk = junkMods.find((j) => (j.requiredLevel ?? 99) < minGoodReqLvl);

  steps.push({
    stepNumber: 1,
    phase: 'prepare',
    title: `Starting State: Your Pasted ${baseItem.name}`,
    actionSummary: `Detected ${existingMods.length} existing mod(s) (${usedP}/3 Prefixes, ${usedS}/3 Suffixes; ${presentTargets.length}/${targets.length} targets already hit). Continuing directly from your current item!`,
    consumables: [],
    onHit: 'Follow the targeted finishing steps below.',
    beginnerTip:
      presentTargets.length > 0
        ? `Already locked in: ${presentTargets.map((t) => t.group.label).join(', ')}.`
        : 'None of your desired targets are on this item yet — you may also compare against crafting from a fresh base.',
  });

  // If a junk desecrated mod is occupying the desecrated slot, clean it safely with Omen of Light!
  const junkDesecrated = junkMods.find((j) => j.desecrated);
  if (junkDesecrated && options.allowOmens) {
    simStages.push({
      successProb: 1.0,
      attemptCosts: [
        { id: CID.OMEN_LIGHT, qtyPerAttempt: 1, unitPriceDiv: getPrice(rates, CID.OMEN_LIGHT).divPrice },
        { id: CID.ANNUL, qtyPerAttempt: 1, unitPriceDiv: getPrice(rates, CID.ANNUL).divPrice },
      ],
      onFail: 'retry',
    });
    steps.push({
      stepNumber: steps.length + 1,
      phase: 'build',
      title: 'Clean Unwanted Desecrated Mod Safely (Omen of Light)',
      actionSummary: `Activate Omen of Light + Orb of Annulment to remove "${junkDesecrated.rawText}" with 100% safety to all other mods.`,
      consumables: [makeUsage(rates, CID.OMEN_LIGHT, 1), makeUsage(rates, CID.ANNUL, 1)],
      omenReminder: 'Right-click Omen of Light (RED BORDER) before clicking Orb of Annulment!',
      hitProbability: 1.0,
      expectedAttempts: 1,
      onHit: 'Desecrated slot is now clean and ready to reuse!',
    });
  }

  // If a side is full (3/3) and we need a mod on that side, suggest Omen of Whittling or Sinistral/Dextral Annulment
  const needP = missingTargets.filter((t) => t.group.affix === 'prefix').length;
  const needS = missingTargets.filter((t) => t.group.affix === 'suffix').length;
  const needCleanP = Math.max(0, usedP + needP - 3);
  const needCleanS = Math.max(0, usedS + needS - 3);

  if (needCleanP > 0 || needCleanS > 0) {
    if (whittlableJunk && options.allowOmens) {
      const targetSide = missingTargets.find((t) => t.group.affix === whittlableJunk.affix) ?? missingTargets[0];
      const pWhittle = computeSingleRollHitProbability(pool, [targetSide.spec], {
        source: 'base',
        affixFilter: null,
        minModLevel: 35,
        blockedGroups: blocked,
      }).probability;
      const safeP = Math.max(0.01, pWhittle);
      simStages.push({
        successProb: safeP,
        attemptCosts: [
          { id: CID.OMEN_WHITTLING, qtyPerAttempt: 1, unitPriceDiv: getPrice(rates, CID.OMEN_WHITTLING).divPrice },
          { id: CID.CHAOS_2, qtyPerAttempt: 1, unitPriceDiv: getPrice(rates, CID.CHAOS_2).divPrice },
        ],
        onFail: 'retry',
      });
      steps.push({
        stepNumber: steps.length + 1,
        phase: 'build',
        title: `Snipe Lowest-Level Junk Mod ("${whittlableJunk.rawText}") with Omen of Whittling`,
        actionSummary: `Because "${whittlableJunk.rawText}" (req lvl ${whittlableJunk.requiredLevel ?? '?'}) has a lower modifier level than your keeper mods, Omen of Whittling + Greater Chaos Orb will deterministically replace ONLY that junk mod!`,
        consumables: [
          makeUsage(rates, CID.OMEN_WHITTLING, 1 / safeP),
          makeUsage(rates, CID.CHAOS_2, 1 / safeP),
        ],
        omenReminder: 'Arm Omen of Whittling (RED BORDER) and verify the orange highlight hovers over the junk mod before clicking Chaos Orb!',
        hitProbability: safeP,
        expectedAttempts: 1 / safeP,
        onHit: 'Junk mod replaced cleanly without touching your high-tier keepers!',
        onMiss: 'Double-check which mod is now lowest level before Whittling again!',
      });
    } else if (options.allowOmens) {
      const side: AffixType = needCleanP > 0 ? 'prefix' : 'suffix';
      const annulOmen = side === 'prefix' ? CID.OMEN_ANNUL_PREFIX : CID.OMEN_ANNUL_SUFFIX;
      const junkOnSide = junkMods.filter((j) => j.affix === side).length;
      const totalOnSide = side === 'prefix' ? usedP : usedS;
      const pClean = Math.max(0.25, junkOnSide / Math.max(1, totalOnSide));
      simStages.push({
        successProb: pClean,
        attemptCosts: [
          { id: annulOmen, qtyPerAttempt: 1, unitPriceDiv: getPrice(rates, annulOmen).divPrice },
          { id: CID.ANNUL, qtyPerAttempt: 1, unitPriceDiv: getPrice(rates, CID.ANNUL).divPrice },
        ],
        onFail: 'retry',
      });
      steps.push({
        stepNumber: steps.length + 1,
        phase: 'build',
        title: `Open a ${side} Slot via ${getPrice(rates, annulOmen).name}`,
        actionSummary: `Your ${side} slots are full (${totalOnSide}/3). Use ${getPrice(rates, annulOmen).name} + Orb of Annulment (${formatPct(pClean)} chance to hit a junk ${side}).`,
        consumables: [makeUsage(rates, annulOmen, 1), makeUsage(rates, CID.ANNUL, 1)],
        omenReminder: `Right-click ${getPrice(rates, annulOmen).name} (RED BORDER) before clicking Orb of Annulment!`,
        hitProbability: pClean,
        expectedAttempts: 1,
        onHit: `Opened a clean ${side} slot!`,
        onMiss: 'If a keeper mod was removed, check the fresh-base strategies to compare recovery cost.',
      });
    }
  }

  // Can we still Desecrate? Only if no non-junk desecrated mod is already on the item!
  const canDesecrate = options.allowDesecratedFinisher && (!hasExistingDesecrated || Boolean(junkDesecrated));
  const desecTarget = canDesecrate ? chooseDesecrateCandidate(missingTargets, options, rates, pool, boneSlot) : null;
  const toExalt = desecTarget ? missingTargets.filter((t) => t.group.id !== desecTarget.group.id) : missingTargets;

  for (const t of toExalt) {
    const dirOmen = t.group.affix === 'prefix' ? CID.OMEN_EXALT_PREFIX : CID.OMEN_EXALT_SUFFIX;
    const exaltOpt = pickOptimalOrbTier(
      pool,
      [t.spec],
      rates,
      { normal: CID.EXALT_1, greater: CID.EXALT_2, perfect: CID.EXALT_3 },
      {
        affixFilter: options.allowOmens ? t.group.affix : null,
        blockedGroups: blocked,
        extraCostDiv: options.allowOmens ? getPrice(rates, dirOmen).divPrice : 0,
      },
    );
    const attemptCosts: SimConsumableCost[] = [
      { id: exaltOpt.id, qtyPerAttempt: 1, unitPriceDiv: getPrice(rates, exaltOpt.id).divPrice },
    ];
    if (options.allowOmens) {
      attemptCosts.push({ id: dirOmen, qtyPerAttempt: 1, unitPriceDiv: getPrice(rates, dirOmen).divPrice });
    }
    simStages.push({
      successProb: exaltOpt.prob,
      attemptCosts,
      onFail: 'retry',
    });

    const expTries = 1 / exaltOpt.prob;
    steps.push({
      stepNumber: steps.length + 1,
      phase: 'build',
      title: `Add "${t.group.label}" (${t.group.affix})`,
      actionSummary: options.allowOmens
        ? `Arm ${getPrice(rates, dirOmen).name} and apply ${getPrice(rates, exaltOpt.id).name} (${formatPct(exaltOpt.prob)} per try).`
        : `Apply ${getPrice(rates, exaltOpt.id).name} (${formatPct(exaltOpt.prob)} per try).`,
      consumables: [
        makeUsage(rates, exaltOpt.id, expTries),
        ...(options.allowOmens ? [makeUsage(rates, dirOmen, expTries)] : []),
      ],
      omenReminder: options.allowOmens ? `Arm ${getPrice(rates, dirOmen).name} (RED BORDER) first!` : undefined,
      hitProbability: exaltOpt.prob,
      expectedAttempts: expTries,
      onHit: `Hit "${t.group.label}"!`,
      onMiss: 'Use Sinistral/Dextral Annulment or Omen of Whittling to clear the missed mod if space runs out.',
    });
    for (const g of t.group.groups) blocked.add(g);
  }

  if (desecTarget) {
    appendDesecrateFinisherStage(steps, simStages, pool, desecTarget, boneSlot, blocked, rates, options);
  }
  appendFluxAndFinishingSteps(steps, simStages, targets, boneSlot, rates, options);

  if (existingNormalMods.length < 4 && options.allowFracture) {
    warnings.push(
      `Note: Your pasted item currently has ${existingNormalMods.length} normal mod(s) — you would need ${4 - existingNormalMods.length} more normal mod(s) before a Fracturing Orb can be used (PoE 2 1.0 rule).`,
    );
  }

  return finalizeStrategy({
    id: 'strategy_from_item',
    badge: 'from_item',
    badgeLabel: 'Continue Your Item',
    title: `Finish Your Pasted ${baseItem.name}`,
    subtitle: `Builds directly on your ${presentTargets.length} existing target mod(s)`,
    whyThisWorks: 'Tailored to your exact open Prefix/Suffix slots, checking for safe Omen of Light / Omen of Whittling cleanup before slamming remaining mods.',
    difficulty: 'Intermediate',
    steps,
    simStages,
    warnings,
    baseCostDiv: 0,
    rates,
    trials: options.trials ?? 3000,
    seed: 3003,
    coeExport,
  });
}

/**
 * Main Crafting Solver entry point.
 */
export function solveCraftingRequest(
  service: ScannerService,
  req: CraftingSolveRequest,
): CraftingSolveResponse {
  const t0 = performance.now();
  const { db, baseById, classById } = loadCraftingDb();
  const baseItem = baseById.get(req.baseItemId);
  if (!baseItem) {
    throw new Error(`Unknown base item ID: ${req.baseItemId}`);
  }

  const itemClass = classById.get(baseItem.itemClass);
  const boneSlot: BoneSlot = itemClass?.boneSlot ?? 'armour';
  const itemLevel = Math.max(1, Math.min(100, Math.floor(req.itemLevel || 82)));
  const options: CraftingSolveOptions = { ...DEFAULT_OPTIONS, ...(req.options ?? {}) };
  const existingMods = req.existingMods ?? [];

  const rates = getLiveCraftingMarketRates(service);
  const pool = resolveModPoolForBase(db, baseItem, itemLevel);
  const poolById = new Map(pool.map((g) => [g.id, g]));

  if (!req.targets || req.targets.length === 0) {
    throw new Error('Select at least 1 target modifier to generate a crafting guide.');
  }

  // Resolve requested targets
  const resolvedTargets: ResolvedTarget[] = [];
  let prefixCount = 0;
  let suffixCount = 0;
  let desecCount = 0;

  for (const t of req.targets) {
    const group = poolById.get(t.groupId);
    if (!group) continue;
    if (group.affix === 'prefix') prefixCount++;
    if (group.affix === 'suffix') suffixCount++;
    if (group.source === 'desecrated') desecCount++;

    const clampedMaxTier = Math.max(1, Math.min(group.tiers.length, Math.floor(t.maxTier || 1)));
    const existingMatch = existingMods.find(
      (m) => m.matchedGroupId === group.id && (m.tier === null || m.tier <= clampedMaxTier),
    );
    const ess = findMatchingEssences(db, baseItem, group, clampedMaxTier, rates);

    resolvedTargets.push({
      group,
      maxTier: clampedMaxTier,
      alreadyPresent: Boolean(existingMatch),
      presentTier: existingMatch?.tier ?? null,
      presentFractured: Boolean(existingMatch?.fractured),
      matchingGreaterEssence: ess.greater,
      matchingPerfectEssence: ess.perfect,
      spec: {
        groupId: group.id,
        maxTier: clampedMaxTier,
        allowFluxSwap: options.allowFluxSwap && Boolean(group.fluxElement),
        fluxElement: group.fluxElement,
      },
    });
  }

  if (resolvedTargets.length === 0) {
    throw new Error('None of the selected modifiers can roll on this base item at the chosen Item Level.');
  }
  if (prefixCount > 3) {
    throw new Error(`Too many Prefixes selected (${prefixCount}/3). Rare items in PoE 2 can have at most 3 Prefixes.`);
  }
  if (suffixCount > 3) {
    throw new Error(`Too many Suffixes selected (${suffixCount}/3). Rare items in PoE 2 can have at most 3 Suffixes.`);
  }
  if (desecCount > 1) {
    throw new Error(`Too many Desecrated mods selected (${desecCount}/1). An item can hold at most 1 Desecrated modifier.`);
  }

  // Build Craft of Exile Beta export text/link for the target item (or pasted item)
  const coeMods =
    existingMods.length > 0
      ? existingMods.map((m) => ({ text: m.rawText, fractured: m.fractured, desecrated: m.desecrated }))
      : resolvedTargets.map((t) => ({
          text: t.group.tiers[0]?.text ?? t.group.label,
          desecrated: t.group.source === 'desecrated',
        }));
  const coeExport = buildCraftOfExileExport(baseItem, itemLevel, req.startingRarity ?? 'rare', coeMods);

  const strategies: CraftingStrategy[] = [];

  // 1. Continue from pasted item (if present)
  const fromItem = buildContinueFromPastedItemStrategy(
    baseItem,
    boneSlot,
    pool,
    existingMods,
    resolvedTargets,
    rates,
    options,
    coeExport,
  );
  if (fromItem) strategies.push(fromItem);

  // 2. Standard Magic -> Essence -> Omen Slam -> Desecrate
  const standardStrat = buildMagicEssenceStrategy(
    baseItem,
    boneSlot,
    itemLevel,
    pool,
    resolvedTargets,
    rates,
    options,
    coeExport,
    'standard',
  );
  strategies.push(standardStrat);

  // 3. Fracture Anchor strategy (for >= 2 base targets)
  const fractureStrat = buildFractureAnchorStrategy(
    baseItem,
    boneSlot,
    itemLevel,
    pool,
    resolvedTargets,
    rates,
    options,
    coeExport,
  );
  if (fractureStrat) strategies.push(fractureStrat);

  // 4. Budget / Relaxed-Tier Alternative (when user asks for strict T1 or T2 on multi-tier mods!)
  const canRelax = resolvedTargets.some((t) => !t.alreadyPresent && t.maxTier <= 2 && t.group.tiers.length > t.maxTier);
  if (canRelax) {
    const relaxedTargets: ResolvedTarget[] = resolvedTargets.map((t) => {
      const relaxedMax = Math.min(t.group.tiers.length, t.maxTier + 1);
      const relaxedEss = findMatchingEssences(db, baseItem, t.group, relaxedMax, rates);
      return {
        ...t,
        maxTier: relaxedMax,
        matchingGreaterEssence: relaxedEss.greater,
        matchingPerfectEssence: relaxedEss.perfect,
        spec: { ...t.spec, maxTier: relaxedMax },
      };
    });
    const budgetStrat = buildMagicEssenceStrategy(
      baseItem,
      boneSlot,
      itemLevel,
      pool,
      relaxedTargets,
      rates,
      options,
      coeExport,
      'budget',
      {
        badge: 'budget',
        badgeLabel: 'Budget (+1 Tier Relaxed)',
        title: 'Relax Tiers by +1 (e.g. T1 → T1–T2)',
        subtitle: `Accepting ${summarizeTargetList(relaxedTargets)} dramatically lowers crafting cost`,
        why: 'Endgame T1 modifiers have steep rarity decay in PoE 2. Accepting T2 (and upgrading key T2s later with a Conquerors Sanguar Forgemark) often cuts expected cost by 50%–80%!',
      },
    );
    strategies.push(budgetStrat);
  }

  // Assign Cheapest / Safest badges intelligently among exact-target strategies
  const exactStrats = strategies.filter((s) => s.badge !== 'budget' && s.badge !== 'from_item');
  if (exactStrats.length >= 2) {
    const sortedCost = [...exactStrats].sort((a, b) => a.metrics.expectedCostDiv - b.metrics.expectedCostDiv);
    sortedCost[0].badge = 'cheapest';
    sortedCost[0].badgeLabel = 'Cheapest Expected';
    const other = sortedCost[1];
    if (other.metrics.brickRiskPct <= sortedCost[0].metrics.brickRiskPct) {
      other.badge = 'safest';
      other.badgeLabel = 'Safest / Anchored';
    }
  } else if (exactStrats.length === 1) {
    exactStrats[0].badge = 'cheapest';
    exactStrats[0].badgeLabel = 'Recommended Path';
  }

  // Sort: Continue Your Item first, then exact strategies by expected cost, then Budget
  strategies.sort((a, b) => {
    const rank = (s: CraftingStrategy) =>
      s.badge === 'from_item' ? 0 : s.badge === 'budget' ? 3 : 1;
    const ra = rank(a);
    const rb = rank(b);
    if (ra !== rb) return ra - rb;
    return a.metrics.expectedCostDiv - b.metrics.expectedCostDiv;
  });

  const targetSummaries: ResolvedTargetSummary[] = resolvedTargets.map((t) => {
    const worstTier = t.group.tiers[t.maxTier - 1] ?? t.group.tiers[0];
    const bestTier = t.group.tiers[0];
    return {
      groupId: t.group.id,
      label: t.group.label,
      affix: t.group.affix,
      source: t.group.source,
      maxTier: t.maxTier,
      tierRangeText: t.maxTier === 1 ? bestTier.text : `T1: ${bestTier.text}  →  T${t.maxTier}: ${worstTier.text}`,
      minRequiredLevel: bestTier.requiredLevel,
      alreadyPresent: t.alreadyPresent,
      fluxElement: t.group.fluxElement,
      matchingEssenceName:
        t.matchingGreaterEssence?.essence.name ?? t.matchingPerfectEssence?.essence.name,
    };
  });

  return {
    league: rates.league,
    latestHourTs: rates.latestHourTs,
    rates: {
      exPerDiv: rates.exPerDiv,
      chaosPerDiv: rates.chaosPerDiv,
      exPerChaos: rates.exPerChaos,
    },
    baseItem,
    itemLevel,
    targets: targetSummaries,
    strategies,
    weightModelNote: db.weightModelNote,
    solveMs: Math.round(performance.now() - t0),
  };
}
