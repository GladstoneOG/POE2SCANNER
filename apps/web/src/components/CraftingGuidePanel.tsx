import { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  CraftingBaseItem,
  CraftingItemClass,
  CraftingMarketRates,
  CraftingSolveOptions,
  CraftingSolveResponse,
  CraftingStrategy,
  ExistingItemMod,
  ParsedPoe2Item,
  ResolvedModGroup,
} from '@poe2-scanner/shared';
import {
  AlertTriangle,
  BookOpen,
  Check,
  CheckCircle2,
  ClipboardPaste,
  Coins,
  Copy,
  ExternalLink,
  Flame,
  Hammer,
  Info,
  Layers,
  Plus,
  RefreshCw,
  Search,
  Shield,
  Sparkles,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import {
  fetchCraftingCatalog,
  fetchCraftingMods,
  fetchCraftingPrices,
  parseCraftingItem,
  solveCrafting,
  type CraftingCatalogResponse,
} from '../lib/api';
import { CurrencyOrbBadge } from './CurrencyOrbBadge';

interface SelectedTarget {
  groupId: string;
  maxTier: number;
}

type ModTabFilter = 'all' | 'prefix' | 'suffix' | 'desecrated' | 'conquerors';

interface QuickPreset {
  id: string;
  label: string;
  hint: string;
  itemClass: string;
  ilvl: number;
  modMatchers: Array<{ match: (m: ResolvedModGroup) => boolean; maxTier: number }>;
}

const QUICK_PRESETS: QuickPreset[] = [
  {
    id: 'ring_life_res',
    label: 'Life + Triple Res Ring',
    hint: 'Showcases Flux swap & Essence',
    itemClass: 'Ring',
    ilvl: 82,
    modMatchers: [
      { match: (m) => m.source === 'base' && m.group === 'IncreasedLife', maxTier: 2 },
      { match: (m) => m.source === 'base' && m.fluxElement === 'fire', maxTier: 2 },
      { match: (m) => m.source === 'base' && m.fluxElement === 'cold', maxTier: 2 },
      { match: (m) => m.source === 'base' && m.fluxElement === 'chaos', maxTier: 2 },
    ],
  },
  {
    id: 'boots_ms_life',
    label: 'MS + Life + Res Boots',
    hint: 'Classic endgame starter craft',
    itemClass: 'Boots',
    ilvl: 82,
    modMatchers: [
      { match: (m) => m.source === 'base' && m.label.toLowerCase().includes('movement speed'), maxTier: 2 },
      { match: (m) => m.source === 'base' && m.group === 'IncreasedLife', maxTier: 2 },
      { match: (m) => m.source === 'base' && m.fluxElement === 'lightning', maxTier: 2 },
    ],
  },
  {
    id: 'bow_phys_proj',
    label: 'Phys + Proj Skills Bow',
    hint: 'High-value Fracture / Desecrate',
    itemClass: 'Bow',
    ilvl: 82,
    modMatchers: [
      { match: (m) => m.source === 'base' && m.group === 'LocalIncreasedPhysicalDamagePercent' && !m.label.toLowerCase().includes('accuracy'), maxTier: 2 },
      { match: (m) => m.source === 'base' && m.group === 'LocalAddedPhysicalDamage', maxTier: 2 },
      { match: (m) => m.source === 'base' && m.label.toLowerCase().includes('level of all projectile'), maxTier: 1 },
    ],
  },
  {
    id: 'body_life_res',
    label: 'Endgame Life Body Armour',
    hint: 'Fracture vs Omen Meta-Craft',
    itemClass: 'Body Armour',
    ilvl: 82,
    modMatchers: [
      { match: (m) => m.source === 'base' && m.group === 'IncreasedLife', maxTier: 2 },
      { match: (m) => m.source === 'base' && m.fluxElement === 'fire', maxTier: 2 },
      { match: (m) => m.source === 'base' && m.fluxElement === 'chaos', maxTier: 2 },
    ],
  },
];

function formatDiv(val: number): string {
  if (!Number.isFinite(val)) return '—';
  if (val >= 100) return `${val.toFixed(0)} Div`;
  if (val >= 10) return `${val.toFixed(1)} Div`;
  if (val >= 0.1) return `${val.toFixed(2)} Div`;
  return `${val.toFixed(3)} Div`;
}

function formatSmartCost(div: number, rates: { chaosPerDiv: number; exPerDiv: number }): string {
  if (!Number.isFinite(div) || div <= 0) return '0 Ex';
  if (div >= 0.25) return formatDiv(div);
  const chaos = div * rates.chaosPerDiv;
  if (chaos >= 1) return `${chaos.toFixed(1)} Chaos`;
  const ex = div * rates.exPerDiv;
  return `${Math.max(0.1, ex).toFixed(1)} Ex`;
}

function formatQty(q: number): string {
  if (q >= 100) return `${Math.round(q)}×`;
  if (q >= 10) return `${q.toFixed(1)}×`;
  if (q >= 1) return `${q.toFixed(2)}×`;
  return `${q.toFixed(2)}×`;
}

function phaseBadgeStyle(phase: string): string {
  switch (phase) {
    case 'prepare':
      return 'bg-zinc-800 text-zinc-300 border-zinc-700';
    case 'foundation':
      return 'bg-sky-500/15 text-sky-300 border-sky-500/30';
    case 'anchor':
      return 'bg-amber-500/20 text-amber-300 border-amber-500/40';
    case 'build':
      return 'bg-indigo-500/15 text-indigo-300 border-indigo-500/30';
    case 'desecrate':
      return 'bg-teal-500/15 text-teal-300 border-teal-500/35';
    case 'finish':
      return 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30';
    default:
      return 'bg-zinc-800 text-zinc-300 border-zinc-700';
  }
}

function strategyBadgeStyle(badge: CraftingStrategy['badge']): string {
  switch (badge) {
    case 'from_item':
      return 'bg-sky-500/20 text-sky-300 border-sky-500/40';
    case 'cheapest':
      return 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40';
    case 'safest':
      return 'bg-teal-500/20 text-teal-300 border-teal-500/40';
    case 'fracture':
      return 'bg-amber-500/20 text-amber-300 border-amber-500/40';
    case 'budget':
      return 'bg-purple-500/20 text-purple-300 border-purple-500/40';
    default:
      return 'bg-zinc-800 text-zinc-300 border-zinc-700';
  }
}

export function CraftingGuidePanel() {
  const [catalog, setCatalog] = useState<CraftingCatalogResponse | null>(null);
  const [prices, setPrices] = useState<CraftingMarketRates | null>(null);
  const [loadingInit, setLoadingInit] = useState(true);
  const [initError, setInitError] = useState<string | null>(null);

  // Builder state
  const [startMode, setStartMode] = useState<'base' | 'paste'>('base');
  const [selectedCategory, setSelectedCategory] = useState<CraftingItemClass['category']>('Jewellery');
  const [selectedClassId, setSelectedClassId] = useState<string>('Ring');
  const [selectedBaseId, setSelectedBaseId] = useState<string>('');
  const [itemLevel, setItemLevel] = useState<number>(82);

  // Paste item state
  const [clipboardInput, setClipboardInput] = useState<string>('');
  const [parsedItem, setParsedItem] = useState<ParsedPoe2Item | null>(null);
  const [parsingItem, setParsingItem] = useState(false);

  // Mod pool & targets
  const [modPool, setModPool] = useState<ResolvedModGroup[]>([]);
  const [loadingMods, setLoadingMods] = useState(false);
  const [modTab, setModTab] = useState<ModTabFilter>('all');
  const [modSearch, setModSearch] = useState('');
  const [selectedTargets, setSelectedTargets] = useState<SelectedTarget[]>([]);

  // Solver options
  const [options, setOptions] = useState<CraftingSolveOptions>({
    allowFluxSwap: true,
    allowDesecratedFinisher: true,
    allowFracture: true,
    allowConquerorsUpgrade: true,
    allowOmens: true,
    baseCostDiv: 0,
    trials: 3000,
  });

  // Result state
  const [solving, setSolving] = useState(false);
  const [solveError, setSolveError] = useState<string | null>(null);
  const [solution, setSolution] = useState<CraftingSolveResponse | null>(null);
  const [activeStrategyId, setActiveStrategyId] = useState<string | null>(null);
  const [completedSteps, setCompletedSteps] = useState<Record<string, boolean>>({});
  const [copiedCoe, setCopiedCoe] = useState(false);

  // Price drawer
  const [showPriceDrawer, setShowPriceDrawer] = useState(false);
  const [priceSearch, setPriceSearch] = useState('');
  const [priceKindFilter, setPriceKindFilter] = useState<string>('all');

  // Pending preset auto-apply
  const [pendingPreset, setPendingPreset] = useState<QuickPreset | null>(null);

  // 1. Load catalog & live prices on mount
  useEffect(() => {
    let active = true;
    setLoadingInit(true);
    Promise.all([fetchCraftingCatalog(), fetchCraftingPrices()])
      .then(([cat, pr]) => {
        if (!active) return;
        setCatalog(cat);
        setPrices(pr);
        const defaultClass = cat.itemClasses.find((c) => c.id === 'Ring') ?? cat.itemClasses[0];
        if (defaultClass) {
          setSelectedCategory(defaultClass.category);
          setSelectedClassId(defaultClass.id);
          const firstBase = cat.baseItems.find((b) => b.itemClass === defaultClass.id);
          if (firstBase) setSelectedBaseId(firstBase.id);
        }
        setLoadingInit(false);
      })
      .catch((err) => {
        if (!active) return;
        setInitError(err instanceof Error ? err.message : 'Failed to load crafting database');
        setLoadingInit(false);
      });
    return () => {
      active = false;
    };
  }, []);

  // Classes in selected category
  const classesInCategory = useMemo(() => {
    if (!catalog) return [];
    return catalog.itemClasses.filter((c) => c.category === selectedCategory);
  }, [catalog, selectedCategory]);

  // Bases in selected class
  const basesInClass = useMemo(() => {
    if (!catalog) return [];
    return catalog.baseItems.filter((b) => b.itemClass === selectedClassId);
  }, [catalog, selectedClassId]);

  const activeBase: CraftingBaseItem | null = useMemo(() => {
    if (!catalog || !selectedBaseId) return null;
    return catalog.baseItems.find((b) => b.id === selectedBaseId) ?? null;
  }, [catalog, selectedBaseId]);

  // 2. Load mod pool whenever base item or ilvl changes
  useEffect(() => {
    if (!selectedBaseId) return;
    let active = true;
    setLoadingMods(true);
    fetchCraftingMods(selectedBaseId, itemLevel)
      .then((res) => {
        if (!active) return;
        setModPool(res.mods);
        // Drop any selected targets that no longer exist on this base/ilvl
        const validIds = new Set(res.mods.map((m) => m.id));
        setSelectedTargets((prev) => prev.filter((t) => validIds.has(t.groupId)));
        setLoadingMods(false);
      })
      .catch(() => {
        if (!active) return;
        setLoadingMods(false);
      });
    return () => {
      active = false;
    };
  }, [selectedBaseId, itemLevel]);

  const modPoolById = useMemo(() => {
    const m = new Map<string, ResolvedModGroup>();
    for (const g of modPool) m.set(g.id, g);
    return m;
  }, [modPool]);

  const runSolve = useCallback(
    async (
      baseId: string,
      ilvl: number,
      targets: SelectedTarget[],
      existingMods: ExistingItemMod[],
      opts: CraftingSolveOptions,
    ) => {
      if (!baseId || targets.length === 0) return;
      setSolving(true);
      setSolveError(null);
      try {
        const res = await solveCrafting({
          baseItemId: baseId,
          itemLevel: ilvl,
          startingRarity: existingMods.length > 0 ? 'rare' : 'normal',
          existingMods,
          targets,
          options: opts,
        });
        setSolution(res);
        setActiveStrategyId(res.strategies[0]?.id ?? null);
        setCompletedSteps({});
      } catch (err) {
        setSolveError(err instanceof Error ? err.message : 'Failed to generate crafting guide');
      } finally {
        setSolving(false);
      }
    },
    [],
  );

  // Execute pending quick preset once mod pool finishes loading
  useEffect(() => {
    if (!pendingPreset || loadingMods || !activeBase || activeBase.itemClass !== pendingPreset.itemClass) {
      return;
    }
    const matched: SelectedTarget[] = [];
    for (const matcher of pendingPreset.modMatchers) {
      const hit = modPool.find(matcher.match);
      if (hit && !matched.some((x) => x.groupId === hit.id)) {
        matched.push({ groupId: hit.id, maxTier: Math.min(matcher.maxTier, hit.tiers.length) });
      }
    }
    setSelectedTargets(matched);
    setPendingPreset(null);
    if (matched.length > 0) {
      void runSolve(activeBase.id, pendingPreset.ilvl, matched, [], options);
    }
  }, [pendingPreset, loadingMods, activeBase, modPool, options, runSolve]);

  const handleCategoryChange = (cat: CraftingItemClass['category']) => {
    setSelectedCategory(cat);
    if (!catalog) return;
    const firstCls = catalog.itemClasses.find((c) => c.category === cat);
    if (firstCls) {
      setSelectedClassId(firstCls.id);
      const firstBase = catalog.baseItems.find((b) => b.itemClass === firstCls.id);
      if (firstBase) {
        setSelectedBaseId(firstBase.id);
        setSelectedTargets([]);
        setParsedItem(null);
        setSolution(null);
      }
    }
  };

  const handleClassChange = (clsId: string) => {
    setSelectedClassId(clsId);
    if (!catalog) return;
    const firstBase = catalog.baseItems.find((b) => b.itemClass === clsId);
    if (firstBase) {
      setSelectedBaseId(firstBase.id);
      setSelectedTargets([]);
      setParsedItem(null);
      setSolution(null);
    }
  };

  const handleApplyPreset = (preset: QuickPreset) => {
    if (!catalog) return;
    const cls = catalog.itemClasses.find((c) => c.id === preset.itemClass);
    const base = catalog.baseItems.find((b) => b.itemClass === preset.itemClass);
    if (!cls || !base) return;

    setStartMode('base');
    setParsedItem(null);
    setSelectedCategory(cls.category);
    setSelectedClassId(cls.id);
    setItemLevel(preset.ilvl);
    setPendingPreset(preset);
    if (base.id !== selectedBaseId) {
      setSelectedBaseId(base.id);
    }
  };

  const handleParseClipboard = async () => {
    if (!clipboardInput.trim()) return;
    setParsingItem(true);
    setSolveError(null);
    try {
      const parsed = await parseCraftingItem(clipboardInput);
      setParsedItem(parsed);
      if (parsed.matchedBaseId && catalog) {
        const b = catalog.baseItems.find((x) => x.id === parsed.matchedBaseId);
        if (b) {
          const cls = catalog.itemClasses.find((c) => c.id === b.itemClass);
          if (cls) setSelectedCategory(cls.category);
          setSelectedClassId(b.itemClass);
          setSelectedBaseId(b.id);
        }
      }
      setItemLevel(parsed.itemLevel);
    } catch (err) {
      setSolveError(err instanceof Error ? err.message : 'Failed to parse item text');
    } finally {
      setParsingItem(false);
    }
  };

  const selectedPrefixCount = useMemo(
    () => selectedTargets.filter((t) => modPoolById.get(t.groupId)?.affix === 'prefix').length,
    [selectedTargets, modPoolById],
  );
  const selectedSuffixCount = useMemo(
    () => selectedTargets.filter((t) => modPoolById.get(t.groupId)?.affix === 'suffix').length,
    [selectedTargets, modPoolById],
  );
  const selectedDesecCount = useMemo(
    () => selectedTargets.filter((t) => modPoolById.get(t.groupId)?.source === 'desecrated').length,
    [selectedTargets, modPoolById],
  );

  const handleAddTarget = (group: ResolvedModGroup) => {
    if (selectedTargets.some((t) => t.groupId === group.id)) return;
    if (group.affix === 'prefix' && selectedPrefixCount >= 3) return;
    if (group.affix === 'suffix' && selectedSuffixCount >= 3) return;
    if (group.source === 'desecrated' && selectedDesecCount >= 1) return;
    const defaultMaxTier = Math.min(group.tiers.length, group.tiers.length >= 4 ? 2 : 1);
    setSelectedTargets((prev) => [...prev, { groupId: group.id, maxTier: defaultMaxTier }]);
  };

  const handleRemoveTarget = (groupId: string) => {
    setSelectedTargets((prev) => prev.filter((t) => t.groupId !== groupId));
  };

  const handleTierChange = (groupId: string, maxTier: number) => {
    setSelectedTargets((prev) =>
      prev.map((t) => (t.groupId === groupId ? { ...t, maxTier } : t)),
    );
  };

  const filteredMods = useMemo(() => {
    const q = modSearch.trim().toLowerCase();
    return modPool.filter((m) => {
      if (modTab === 'prefix' && (m.source !== 'base' || m.affix !== 'prefix')) return false;
      if (modTab === 'suffix' && (m.source !== 'base' || m.affix !== 'suffix')) return false;
      if (modTab === 'desecrated' && m.source !== 'desecrated') return false;
      if (modTab === 'conquerors' && m.source !== 'conquerors') return false;
      if (q) {
        const hay = `${m.label} ${m.tiers[0]?.text ?? ''} ${m.tags.join(' ')} ${m.lich ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [modPool, modTab, modSearch]);

  const activeStrategy: CraftingStrategy | null = useMemo(() => {
    if (!solution || solution.strategies.length === 0) return null;
    return solution.strategies.find((s) => s.id === activeStrategyId) ?? solution.strategies[0];
  }, [solution, activeStrategyId]);

  const filteredPriceEntries = useMemo(() => {
    if (!prices) return [];
    const q = priceSearch.trim().toLowerCase();
    return Object.values(prices.prices)
      .filter((p) => {
        if (priceKindFilter !== 'all' && p.kind !== priceKindFilter) return false;
        if (q && !p.name.toLowerCase().includes(q)) return false;
        return true;
      })
      .sort((a, b) => (b.divPrice ?? 0) - (a.divPrice ?? 0));
  }, [prices, priceSearch, priceKindFilter]);

  const handleCopyCoe = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedCoe(true);
      setTimeout(() => setCopiedCoe(false), 1800);
    } catch {
      // fallback ignore
    }
  };

  if (loadingInit) {
    return (
      <div className="flex h-64 items-center justify-center gap-2 text-sm text-zinc-400">
        <Hammer className="h-5 w-5 animate-pulse text-amber-400" />
        Loading PoE 2 1.0 crafting database & live Currency Exchange prices…
      </div>
    );
  }

  if (initError || !catalog) {
    return (
      <div className="rounded-lg border border-rose-500/40 bg-rose-950/30 p-5 text-sm text-rose-200">
        <div className="flex items-center gap-2 font-semibold">
          <AlertTriangle className="h-4 w-4 text-rose-400" />
          Crafting Database Unavailable
        </div>
        <p className="mt-1 text-xs text-rose-300/90">
          {initError ?? 'Run `npm run sync:crafting` to generate data/crafting-db.json.'}
        </p>
      </div>
    );
  }

  const completedCount = activeStrategy
    ? activeStrategy.steps.filter((s) => completedSteps[`${activeStrategy.id}_${s.stepNumber}`]).length
    : 0;

  return (
    <div className="space-y-3.5">
      {/* Top Banner: Patch, Live Rates, Quick Presets & Price Lookup */}
      <div className="rounded-lg border border-zinc-800 bg-zinc-900/75 p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="flex items-center gap-1.5 text-sm font-bold text-amber-300">
                <Hammer className="h-4 w-4" />
                PoE 2 Step-by-Step Crafting Guide & Cost Optimizer
              </h2>
              <span className="rounded border border-amber-500/30 bg-amber-500/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-amber-300">
                Patch {catalog.version} · {catalog.dataLeague}
              </span>
            </div>
            <p className="mt-0.5 text-xs text-zinc-400">
              Pick the mods you want (or paste your item from PoE 2) → get exact step-by-step orb, essence, omen,
              desecration & flux instructions priced live from your Currency Exchange database.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {prices && (
              <div className="flex items-center gap-2 rounded border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 font-mono text-[11px]">
                <span className="text-amber-300">1 Div</span>
                <span className="text-zinc-500">=</span>
                <span className="text-zinc-200">{prices.chaosPerDiv.toFixed(1)} Chaos</span>
                <span className="text-zinc-600">·</span>
                <span className="text-orange-300">{Math.round(prices.exPerDiv)} Ex</span>
              </div>
            )}
            <button
              type="button"
              onClick={() => setShowPriceDrawer((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-xs font-medium text-zinc-200 hover:border-amber-500/50 hover:text-amber-300"
            >
              <Coins className="h-3.5 w-3.5 text-amber-400" />
              {showPriceDrawer ? 'Hide Live Prices' : 'Live Crafting Prices'}
            </button>
          </div>
        </div>

        {/* 1-Click Beginner Presets */}
        <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-zinc-800/80 pt-2.5">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
            Quick Examples:
          </span>
          {QUICK_PRESETS.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => handleApplyPreset(p)}
              title={p.hint}
              className="inline-flex items-center gap-1.5 rounded border border-zinc-700/80 bg-zinc-950 px-2.5 py-1 text-xs text-zinc-200 transition hover:border-amber-500/60 hover:bg-amber-500/10 hover:text-amber-200"
            >
              <Sparkles className="h-3 w-3 text-amber-400" />
              {p.label}
            </button>
          ))}
        </div>
      </div>

      {/* Expandable Live Consumables Price Table */}
      {showPriceDrawer && prices && (
        <div className="rounded-lg border border-amber-500/30 bg-zinc-900/90 p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5">
            <div>
              <h3 className="text-xs font-bold text-amber-300">
                Live Crafting Consumable Exchange Rates ({prices.league})
              </h3>
              <p className="text-[11px] text-zinc-400">
                Pulled directly from your SQLite GGG Currency Exchange snapshots & fresh OCR order books.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="pointer-events-none absolute left-2 top-1.5 h-3.5 w-3.5 text-zinc-500" />
                <input
                  type="text"
                  value={priceSearch}
                  onChange={(e) => setPriceSearch(e.target.value)}
                  placeholder="Filter orb, omen, bone…"
                  className="w-48 rounded border border-zinc-700 bg-zinc-950 py-1 pl-7 pr-2 text-xs text-zinc-100 focus:border-amber-500 focus:outline-none"
                />
              </div>
              <select
                value={priceKindFilter}
                onChange={(e) => setPriceKindFilter(e.target.value)}
                className="rounded border border-zinc-700 bg-zinc-950 px-2 py-1 text-xs text-zinc-200 focus:border-amber-500 focus:outline-none"
              >
                <option value="all">All Types</option>
                <option value="orb">Core & Greater/Perfect Orbs</option>
                <option value="omen">Omens</option>
                <option value="essence">Essences</option>
                <option value="bone">Abyssal Bones</option>
                <option value="flux">Arcane Fluxes</option>
                <option value="conquerors">Conquerors 1.0 Forgemarks</option>
                <option value="vaal">Vaal / Temple</option>
                <option value="catalyst">Catalysts</option>
              </select>
              <button
                type="button"
                onClick={() => setShowPriceDrawer(false)}
                className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          <div className="max-h-64 overflow-y-auto rounded border border-zinc-800 bg-zinc-950">
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 border-b border-zinc-800 bg-zinc-900 text-[10px] uppercase text-zinc-400">
                <tr>
                  <th className="px-3 py-1.5">Consumable</th>
                  <th className="px-2 py-1.5">Type</th>
                  <th className="px-2 py-1.5 text-right">Divine</th>
                  <th className="px-2 py-1.5 text-right">Chaos</th>
                  <th className="px-2 py-1.5 text-right">Exalted</th>
                  <th className="px-2 py-1.5 text-right">Source</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800/60">
                {filteredPriceEntries.map((entry) => (
                  <tr key={entry.id} className="hover:bg-zinc-900/60">
                    <td className="px-3 py-1.5">
                      <span className="inline-flex items-center gap-1.5 font-medium text-zinc-100">
                        <CurrencyOrbBadge itemId={entry.id} />
                        {entry.name}
                      </span>
                    </td>
                    <td className="px-2 py-1.5 text-[11px] capitalize text-zinc-400">{entry.kind}</td>
                    <td className="px-2 py-1.5 text-right font-mono text-amber-300">
                      {entry.divPrice != null ? formatDiv(entry.divPrice) : '—'}
                    </td>
                    <td className="px-2 py-1.5 text-right font-mono text-zinc-300">
                      {entry.chaosPrice != null ? `${entry.chaosPrice.toFixed(1)}c` : '—'}
                    </td>
                    <td className="px-2 py-1.5 text-right font-mono text-orange-300">
                      {entry.exPrice != null ? `${entry.exPrice.toFixed(1)} Ex` : '—'}
                    </td>
                    <td className="px-2 py-1.5 text-right">
                      <span
                        className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                          entry.source === 'live_book'
                            ? 'bg-emerald-500/20 text-emerald-300'
                            : entry.source === 'hourly_vwap'
                              ? 'bg-sky-500/15 text-sky-300'
                              : 'bg-zinc-800 text-zinc-400'
                        }`}
                      >
                        {entry.source === 'live_book' ? 'LIVE OCR' : entry.source === 'hourly_vwap' ? 'GGG VWAP' : 'EST'}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Main 2-Column Layout: Left = Item & Target Builder, Right = Ranked Strategies & Playbook */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        {/* LEFT COLUMN (5 cols): Item Setup + Mod Picker */}
        <div className="space-y-3.5 xl:col-span-5">
          {/* Card 1: Starting Item Setup */}
          <div className="rounded-lg border border-zinc-800 bg-zinc-900/75 p-3.5">
            <div className="flex items-center justify-between gap-2 pb-2.5">
              <h3 className="text-xs font-bold uppercase tracking-wider text-zinc-300">
                1. Starting Item
              </h3>
              <div className="inline-flex rounded border border-zinc-700 bg-zinc-950 p-0.5 text-[11px]">
                <button
                  type="button"
                  onClick={() => setStartMode('base')}
                  className={`rounded px-2.5 py-1 font-medium ${
                    startMode === 'base' ? 'bg-amber-500 text-zinc-950' : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  Fresh Base
                </button>
                <button
                  type="button"
                  onClick={() => setStartMode('paste')}
                  className={`inline-flex items-center gap-1 rounded px-2.5 py-1 font-medium ${
                    startMode === 'paste' ? 'bg-amber-500 text-zinc-950' : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  <ClipboardPaste className="h-3 w-3" />
                  Paste Item (Ctrl+C)
                </button>
              </div>
            </div>

            {startMode === 'paste' ? (
              <div className="space-y-2.5">
                <textarea
                  rows={5}
                  value={clipboardInput}
                  onChange={(e) => setClipboardInput(e.target.value)}
                  placeholder="Hover an item in Path of Exile 2, press Ctrl+C, then paste it here..."
                  className="w-full rounded border border-zinc-700 bg-zinc-950 p-2 font-mono text-[11px] text-zinc-200 placeholder-zinc-500 focus:border-amber-500 focus:outline-none"
                />
                <div className="flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => void handleParseClipboard()}
                    disabled={parsingItem || !clipboardInput.trim()}
                    className="inline-flex items-center gap-1.5 rounded bg-amber-500 px-3 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-amber-400 disabled:opacity-50"
                  >
                    <ClipboardPaste className="h-3.5 w-3.5" />
                    {parsingItem ? 'Parsing…' : 'Parse In-Game Item'}
                  </button>
                  {parsedItem && (
                    <button
                      type="button"
                      onClick={() => {
                        setParsedItem(null);
                        setClipboardInput('');
                      }}
                      className="text-xs text-zinc-400 hover:text-zinc-200"
                    >
                      Clear Pasted Item
                    </button>
                  )}
                </div>

                {parsedItem && (
                  <div className="rounded border border-zinc-700 bg-zinc-950 p-2.5 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-1">
                      <span className="font-bold text-amber-300">
                        {parsedItem.baseName ?? 'Unknown Base'}
                      </span>
                      <span className="font-mono text-[11px] text-zinc-400">
                        iLvl {parsedItem.itemLevel} · Open: {parsedItem.openPrefixes}P / {parsedItem.openSuffixes}S
                      </span>
                    </div>
                    {parsedItem.explicits.length > 0 && (
                      <ul className="mt-2 space-y-1">
                        {parsedItem.explicits.map((m, idx) => (
                          <li key={idx} className="flex items-center justify-between gap-2 text-[11px]">
                            <span
                              className={
                                m.fractured
                                  ? 'text-amber-300'
                                  : m.desecrated
                                    ? 'text-teal-300'
                                    : 'text-zinc-200'
                              }
                            >
                              {m.rawText}
                              {m.fractured ? ' (Fractured)' : ''}
                              {m.desecrated ? ' (Desecrated)' : ''}
                            </span>
                            <span className="shrink-0 font-mono text-[10px] text-zinc-400">
                              {m.affix !== 'unknown' ? m.affix[0].toUpperCase() : '?'}
                              {m.tier ? ` T${m.tier}` : ''}
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}
                    {parsedItem.warnings.length > 0 && (
                      <div className="mt-2 space-y-1 border-t border-zinc-800 pt-1.5 text-[11px] text-amber-300">
                        {parsedItem.warnings.map((w, i) => (
                          <div key={i} className="flex items-start gap-1">
                            <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
                            <span>{w}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            ) : (
              <div className="space-y-2.5">
                {/* Category Pills */}
                <div className="flex flex-wrap gap-1">
                  {(['Weapons', 'Armour', 'Offhand', 'Jewellery', 'Jewels'] as const).map((cat) => (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => handleCategoryChange(cat)}
                      className={`rounded border px-2.5 py-1 text-xs font-medium ${
                        selectedCategory === cat
                          ? 'border-amber-500/60 bg-amber-500/20 text-amber-200'
                          : 'border-zinc-800 bg-zinc-950 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200'
                      }`}
                    >
                      {cat}
                    </button>
                  ))}
                </div>

                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-zinc-400">
                      Item Class
                    </label>
                    <select
                      value={selectedClassId}
                      onChange={(e) => handleClassChange(e.target.value)}
                      className="w-full rounded border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-100 focus:border-amber-500 focus:outline-none"
                    >
                      {classesInCategory.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.label} ({c.baseCount})
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-zinc-400">
                      Base Item
                    </label>
                    <select
                      value={selectedBaseId}
                      onChange={(e) => {
                        setSelectedBaseId(e.target.value);
                        setSolution(null);
                      }}
                      className="w-full rounded border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-100 focus:border-amber-500 focus:outline-none"
                    >
                      {basesInClass.map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.name} (Req {b.dropLevel})
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {/* iLvl & Optional Base Cost */}
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="mb-1 flex items-center justify-between text-[11px] font-medium text-zinc-400">
                      <span>Item Level (iLvl)</span>
                      <span className="font-mono text-amber-300">{itemLevel}</span>
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={100}
                      value={itemLevel}
                      onChange={(e) => setItemLevel(Math.max(1, Math.min(100, Number(e.target.value) || 82)))}
                      className="w-full rounded border border-zinc-700 bg-zinc-950 px-2.5 py-1 font-mono text-xs text-zinc-100 focus:border-amber-500 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-zinc-400">
                      Base Cost (Div, optional)
                    </label>
                    <input
                      type="number"
                      min={0}
                      step={0.1}
                      value={options.baseCostDiv}
                      onChange={(e) =>
                        setOptions((o) => ({ ...o, baseCostDiv: Math.max(0, Number(e.target.value) || 0) }))
                      }
                      className="w-full rounded border border-zinc-700 bg-zinc-950 px-2.5 py-1 font-mono text-xs text-zinc-100 focus:border-amber-500 focus:outline-none"
                    />
                  </div>
                </div>

                {/* Selected Base Details */}
                {activeBase && (activeBase.summary || activeBase.implicits.length > 0) && (
                  <div className="rounded border border-zinc-800 bg-zinc-950/90 px-2.5 py-1.5 text-[11px] text-zinc-300">
                    {activeBase.summary && (
                      <div className="font-mono text-zinc-400">{activeBase.summary}</div>
                    )}
                    {activeBase.implicits.map((imp, idx) => (
                      <div key={idx} className="text-sky-300">
                        Implicit: {imp}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Card 2: Desired Target Modifiers */}
          <div className="rounded-lg border border-zinc-800 bg-zinc-900/75 p-3.5">
            <div className="flex items-center justify-between gap-2 pb-2">
              <h3 className="text-xs font-bold uppercase tracking-wider text-zinc-300">
                2. Target Modifiers
              </h3>
              <div className="flex items-center gap-2 font-mono text-[11px]">
                <span className={selectedPrefixCount >= 3 ? 'text-amber-300' : 'text-sky-300'}>
                  {selectedPrefixCount}/3 P
                </span>
                <span className="text-zinc-600">·</span>
                <span className={selectedSuffixCount >= 3 ? 'text-amber-300' : 'text-emerald-300'}>
                  {selectedSuffixCount}/3 S
                </span>
                {selectedTargets.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedTargets([]);
                      setSolution(null);
                    }}
                    className="ml-1 text-[10px] text-zinc-400 hover:text-rose-300"
                  >
                    Clear
                  </button>
                )}
              </div>
            </div>

            {/* Selected Targets Tray */}
            {selectedTargets.length === 0 ? (
              <div className="rounded border border-dashed border-zinc-700 bg-zinc-950/50 p-3 text-center text-xs text-zinc-500">
                Click 1–6 modifiers from the pool below (or pick a Quick Example above).
              </div>
            ) : (
              <div className="space-y-1.5">
                {selectedTargets.map((st) => {
                  const g = modPoolById.get(st.groupId);
                  if (!g) return null;
                  const chosenTier = g.tiers[Math.min(st.maxTier - 1, g.tiers.length - 1)] ?? g.tiers[0];
                  return (
                    <div
                      key={st.groupId}
                      className="rounded border border-zinc-700/80 bg-zinc-950 p-2 text-xs"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span
                              className={`rounded px-1 py-0.5 font-mono text-[10px] font-bold uppercase ${
                                g.source === 'desecrated'
                                  ? 'bg-teal-500/20 text-teal-300'
                                  : g.source === 'conquerors'
                                    ? 'bg-rose-500/20 text-rose-300'
                                    : g.affix === 'prefix'
                                      ? 'bg-sky-500/20 text-sky-300'
                                      : 'bg-emerald-500/20 text-emerald-300'
                              }`}
                            >
                              {g.source === 'desecrated'
                                ? `Desec ${g.affix[0].toUpperCase()}`
                                : g.source === 'conquerors'
                                  ? `Conq ${g.affix[0].toUpperCase()}`
                                  : g.affix === 'prefix'
                                    ? 'Prefix'
                                    : 'Suffix'}
                            </span>
                            {g.fluxElement && options.allowFluxSwap && (
                              <span
                                title="Any elemental resistance of equal tier counts as a hit — swap cheaply with Flux at the end!"
                                className="rounded bg-amber-500/15 px-1 py-0.5 text-[10px] text-amber-300"
                              >
                                Flux ✓
                              </span>
                            )}
                            <span className="truncate font-medium text-zinc-100">
                              {g.label.replace(/\n/g, ' / ')}
                            </span>
                          </div>
                          <div className="mt-1 text-[11px] text-zinc-400">
                            Accepts: <span className="text-zinc-200">{g.tiers[0].text.replace(/\n/g, ' / ')}</span>
                            {st.maxTier > 1 && (
                              <>
                                {' '}
                                down to <span className="text-zinc-300">{chosenTier.text.replace(/\n/g, ' / ')}</span>
                              </>
                            )}
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-1.5">
                          <select
                            aria-label="Minimum acceptable tier"
                            value={st.maxTier}
                            onChange={(e) => handleTierChange(st.groupId, Number(e.target.value))}
                            className="rounded border border-zinc-700 bg-zinc-900 px-1.5 py-1 font-mono text-[11px] text-amber-300 focus:border-amber-500 focus:outline-none"
                          >
                            {g.tiers.map((tier) => (
                              <option key={tier.tier} value={tier.tier}>
                                {tier.tier === 1 ? 'T1 Only' : `T1–T${tier.tier}`} (iLvl {tier.requiredLevel}+)
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            onClick={() => handleRemoveTarget(st.groupId)}
                            className="rounded p-1 text-zinc-500 hover:bg-zinc-800 hover:text-rose-400"
                            title="Remove modifier"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Crafting Rule Toggles */}
            <div className="mt-3 grid grid-cols-2 gap-1.5 border-t border-zinc-800 pt-2.5 text-[11px]">
              {(
                [
                  ['allowOmens', 'Use Omens (Sinistral/Light)'],
                  ['allowDesecratedFinisher', 'Abyss Desecrate Finisher'],
                  ['allowFracture', 'Fracture Anchor (4+ mods)'],
                  ['allowFluxSwap', 'Flux Resist Swap (Cheaper!)'],
                  ['allowConquerorsUpgrade', '1.0 Sanguar T2→T1 Tip'],
                ] as const
              ).map(([key, label]) => (
                <label
                  key={key}
                  className="flex cursor-pointer items-center gap-1.5 rounded border border-zinc-800/80 bg-zinc-950/60 px-2 py-1 text-zinc-300 hover:border-zinc-700"
                >
                  <input
                    type="checkbox"
                    checked={Boolean(options[key])}
                    onChange={(e) => setOptions((o) => ({ ...o, [key]: e.target.checked }))}
                    className="accent-amber-500"
                  />
                  <span className="truncate">{label}</span>
                </label>
              ))}
            </div>

            {/* Big Solve CTA */}
            <button
              type="button"
              disabled={solving || !selectedBaseId || selectedTargets.length === 0}
              onClick={() =>
                void runSolve(
                  selectedBaseId,
                  itemLevel,
                  selectedTargets,
                  startMode === 'paste' && parsedItem ? parsedItem.explicits : [],
                  options,
                )
              }
              className="mt-3 flex w-full items-center justify-center gap-2 rounded-lg bg-amber-500 px-4 py-2.5 text-xs font-bold text-zinc-950 shadow transition hover:bg-amber-400 disabled:cursor-not-allowed disabled:opacity-45"
            >
              {solving ? (
                <>
                  <RefreshCw className="h-4 w-4 animate-spin" />
                  Simulating 3,000+ Crafting Trials…
                </>
              ) : (
                <>
                  <Zap className="h-4 w-4" />
                  Generate Step-by-Step Crafting Guide ({selectedTargets.length} Mod
                  {selectedTargets.length === 1 ? '' : 's'})
                </>
              )}
            </button>

            {solveError && (
              <div className="mt-2 rounded border border-rose-500/40 bg-rose-950/40 px-2.5 py-2 text-xs text-rose-200">
                {solveError}
              </div>
            )}
          </div>

          {/* Card 3: Searchable Mod Pool Browser */}
          <div className="rounded-lg border border-zinc-800 bg-zinc-900/75 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2">
              <h3 className="text-xs font-bold uppercase tracking-wider text-zinc-300">
                Available Mod Pool ({modPool.length})
              </h3>
              <div className="relative flex-1 sm:max-w-[200px]">
                <Search className="pointer-events-none absolute left-2 top-1.5 h-3.5 w-3.5 text-zinc-500" />
                <input
                  type="text"
                  value={modSearch}
                  onChange={(e) => setModSearch(e.target.value)}
                  placeholder="Search life, speed, crit…"
                  className="w-full rounded border border-zinc-700 bg-zinc-950 py-1 pl-7 pr-2 text-xs text-zinc-100 focus:border-amber-500 focus:outline-none"
                />
              </div>
            </div>

            <div className="mb-2 flex flex-wrap gap-1">
              {(
                [
                  ['all', 'All'],
                  ['prefix', 'Prefixes'],
                  ['suffix', 'Suffixes'],
                  ['desecrated', 'Desecrated (Abyss)'],
                  ['conquerors', 'Conquerors 1.0'],
                ] as const
              ).map(([tabKey, label]) => (
                <button
                  key={tabKey}
                  type="button"
                  onClick={() => setModTab(tabKey)}
                  className={`rounded px-2 py-1 text-[11px] font-medium ${
                    modTab === tabKey
                      ? 'bg-zinc-700 text-zinc-100'
                      : 'bg-zinc-950 text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="max-h-[340px] space-y-1 overflow-y-auto pr-1">
              {loadingMods ? (
                <div className="py-8 text-center text-xs text-zinc-500">Loading mod pool…</div>
              ) : filteredMods.length === 0 ? (
                <div className="py-8 text-center text-xs text-zinc-500">
                  No modifiers match your filter on this base item.
                </div>
              ) : (
                filteredMods.map((g) => {
                  const isAdded = selectedTargets.some((t) => t.groupId === g.id);
                  const sideFull =
                    (g.affix === 'prefix' && selectedPrefixCount >= 3) ||
                    (g.affix === 'suffix' && selectedSuffixCount >= 3) ||
                    (g.source === 'desecrated' && selectedDesecCount >= 1);
                  return (
                    <button
                      key={g.id}
                      type="button"
                      disabled={isAdded || sideFull}
                      onClick={() => handleAddTarget(g)}
                      className={`flex w-full items-center justify-between gap-2 rounded border px-2.5 py-1.5 text-left text-xs transition ${
                        isAdded
                          ? 'border-amber-500/40 bg-amber-500/10 text-amber-200'
                          : sideFull
                            ? 'cursor-not-allowed border-zinc-800/60 bg-zinc-950/30 text-zinc-600'
                            : 'border-zinc-800 bg-zinc-950 text-zinc-200 hover:border-amber-500/50 hover:bg-zinc-900'
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span
                            className={`shrink-0 rounded px-1 py-0.5 font-mono text-[9px] font-bold uppercase ${
                              g.source === 'desecrated'
                                ? 'bg-teal-500/20 text-teal-300'
                                : g.source === 'conquerors'
                                  ? 'bg-rose-500/20 text-rose-300'
                                  : g.affix === 'prefix'
                                    ? 'bg-sky-500/20 text-sky-300'
                                    : 'bg-emerald-500/20 text-emerald-300'
                            }`}
                          >
                            {g.source === 'desecrated'
                              ? `D-${g.affix[0].toUpperCase()}`
                              : g.source === 'conquerors'
                                ? `C-${g.affix[0].toUpperCase()}`
                                : g.affix[0].toUpperCase()}
                          </span>
                          <span className="truncate font-medium">
                            {g.tiers[0].text.replace(/\n/g, ' / ')}
                          </span>
                        </div>
                        <div className="mt-0.5 flex items-center gap-2 text-[10px] text-zinc-500">
                          <span>
                            {g.tiers.length} Tier{g.tiers.length === 1 ? '' : 's'}
                          </span>
                          <span>·</span>
                          <span>T1 iLvl {g.tiers[0].requiredLevel}+</span>
                          {g.lich && (
                            <>
                              <span>·</span>
                              <span className="capitalize text-teal-400">{g.lich}</span>
                            </>
                          )}
                          {g.fluxElement && (
                            <>
                              <span>·</span>
                              <span className="text-amber-400">Fluxable</span>
                            </>
                          )}
                        </div>
                      </div>
                      <span className="shrink-0">
                        {isAdded ? (
                          <Check className="h-3.5 w-3.5 text-amber-400" />
                        ) : (
                          <Plus className="h-3.5 w-3.5 text-zinc-400" />
                        )}
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        </div>

        {/* RIGHT COLUMN (7 cols): Strategy Comparison + Interactive Step-by-Step Playbook */}
        <div className="space-y-3.5 xl:col-span-7">
          {!solution ? (
            <div className="flex min-h-[520px] flex-col items-center justify-center rounded-lg border border-dashed border-zinc-800 bg-zinc-900/40 p-8 text-center">
              <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-amber-500/15 text-amber-400">
                <BookOpen className="h-6 w-6" />
              </div>
              <h3 className="mt-3 text-base font-bold text-zinc-100">
                Your Step-by-Step Crafting Playbook Will Appear Here
              </h3>
              <p className="mt-1.5 max-w-md text-xs text-zinc-400">
                Select a base item (or paste an item from PoE 2 with <kbd className="rounded bg-zinc-800 px-1 py-0.5 font-mono text-zinc-200">Ctrl+C</kbd>),
                add 1–6 desired modifiers on the left, and click{' '}
                <strong className="text-amber-300">Generate Step-by-Step Crafting Guide</strong> — or try one of the{' '}
                <strong className="text-zinc-200">Quick Examples</strong> above!
              </p>
              <div className="mt-5 grid max-w-lg grid-cols-1 gap-2 text-left text-[11px] text-zinc-400 sm:grid-cols-3">
                <div className="rounded border border-zinc-800 bg-zinc-950/70 p-2.5">
                  <div className="font-semibold text-amber-300">Exact Omen Prompts</div>
                  <p className="mt-0.5">Tells you which Omen to arm (red border) before every risky orb click.</p>
                </div>
                <div className="rounded border border-zinc-800 bg-zinc-950/70 p-2.5">
                  <div className="font-semibold text-teal-300">If Hit / If Miss</div>
                  <p className="mt-0.5">Clear recovery branches (like Omen of Light loops) so you never panic.</p>
                </div>
                <div className="rounded border border-zinc-800 bg-zinc-950/70 p-2.5">
                  <div className="font-semibold text-emerald-300">Live Exchange Costs</div>
                  <p className="mt-0.5">Mean, Median & P90 bankroll estimates in live Div, Chaos & Ex.</p>
                </div>
              </div>
            </div>
          ) : (
            <>
              {/* Strategy Comparison Selector Cards */}
              <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
                {solution.strategies.map((strat) => {
                  const isSelected = strat.id === activeStrategy?.id;
                  return (
                    <button
                      key={strat.id}
                      type="button"
                      onClick={() => setActiveStrategyId(strat.id)}
                      className={`rounded-lg border p-3 text-left transition ${
                        isSelected
                          ? 'border-amber-400 bg-zinc-900 shadow-lg shadow-amber-500/5'
                          : 'border-zinc-800 bg-zinc-900/60 hover:border-zinc-700 hover:bg-zinc-900'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className={`rounded border px-1.5 py-0.5 text-[10px] font-bold uppercase ${strategyBadgeStyle(strat.badge)}`}
                        >
                          {strat.badgeLabel}
                        </span>
                        <span className="font-mono text-[10px] text-zinc-400">
                          {strat.metrics.difficulty}
                        </span>
                      </div>

                      <div className="mt-1.5 text-sm font-bold text-zinc-100">{strat.title}</div>
                      <div className="mt-0.5 text-[11px] text-zinc-400">{strat.subtitle}</div>

                      <div className="mt-2.5 grid grid-cols-3 gap-2 border-t border-zinc-800/80 pt-2 font-mono">
                        <div>
                          <div className="text-[10px] text-zinc-500">Avg Cost</div>
                          <div className="text-xs font-bold text-amber-300">
                            {formatSmartCost(strat.metrics.expectedCostDiv, solution.rates)}
                          </div>
                        </div>
                        <div>
                          <div className="text-[10px] text-zinc-500">Median / P90</div>
                          <div className="text-[11px] text-zinc-200">
                            {formatSmartCost(strat.metrics.medianCostDiv, solution.rates)} /{' '}
                            <span className="text-orange-300">
                              {formatSmartCost(strat.metrics.p90CostDiv, solution.rates)}
                            </span>
                          </div>
                        </div>
                        <div>
                          <div className="text-[10px] text-zinc-500">Brick / Reset</div>
                          <div
                            className={`text-xs font-semibold ${
                              strat.metrics.brickRiskPct <= 10
                                ? 'text-emerald-400'
                                : strat.metrics.brickRiskPct <= 45
                                  ? 'text-amber-300'
                                  : 'text-rose-400'
                            }`}
                          >
                            {strat.metrics.brickRiskPct.toFixed(0)}%
                          </div>
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>

              {/* Active Strategy Detailed Playbook */}
              {activeStrategy && (
                <div className="space-y-3.5 rounded-lg border border-zinc-800 bg-zinc-900/75 p-4">
                  {/* Strategy Header & Actions */}
                  <div className="flex flex-wrap items-start justify-between gap-3 border-b border-zinc-800 pb-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`rounded border px-2 py-0.5 text-[10px] font-bold uppercase ${strategyBadgeStyle(activeStrategy.badge)}`}
                        >
                          {activeStrategy.badgeLabel}
                        </span>
                        <span className="font-mono text-[11px] text-zinc-400">
                          {activeStrategy.metrics.trialsRun.toLocaleString()} Monte Carlo trials · {solution.solveMs}ms
                        </span>
                      </div>
                      <h3 className="mt-1 text-base font-bold text-zinc-100">
                        {activeStrategy.title}
                      </h3>
                      <p className="mt-1 text-xs text-zinc-300">{activeStrategy.whyThisWorks}</p>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <a
                        href={activeStrategy.coeImportUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 rounded border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 text-xs font-semibold text-amber-300 hover:bg-amber-500/20"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                        Practice in Craft of Exile Beta
                      </a>
                      <button
                        type="button"
                        onClick={() => void handleCopyCoe(activeStrategy.coeExportText)}
                        className="inline-flex items-center gap-1 rounded border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-300 hover:border-zinc-600 hover:text-zinc-100"
                      >
                        {copiedCoe ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                        {copiedCoe ? 'Copied!' : 'Copy Item'}
                      </button>
                    </div>
                  </div>

                  {/* Cost Summary Strip */}
                  <div className="grid grid-cols-2 gap-2 rounded-lg border border-zinc-800 bg-zinc-950 p-3 sm:grid-cols-4">
                    <div>
                      <div className="text-[10px] uppercase text-zinc-500">Expected (Mean)</div>
                      <div className="font-mono text-sm font-bold text-amber-300">
                        {formatDiv(activeStrategy.metrics.expectedCostDiv)}
                      </div>
                      <div className="font-mono text-[10px] text-zinc-400">
                        {Math.round(activeStrategy.metrics.expectedCostChaos)}c ·{' '}
                        {Math.round(activeStrategy.metrics.expectedCostEx)} Ex
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] uppercase text-zinc-500">Typical (Median P50)</div>
                      <div className="font-mono text-sm font-bold text-emerald-300">
                        {formatDiv(activeStrategy.metrics.medianCostDiv)}
                      </div>
                      <div className="font-mono text-[10px] text-zinc-400">50% finish under this</div>
                    </div>
                    <div>
                      <div className="text-[10px] uppercase text-zinc-500">Unlucky (P90 Budget)</div>
                      <div className="font-mono text-sm font-bold text-orange-300">
                        {formatDiv(activeStrategy.metrics.p90CostDiv)}
                      </div>
                      <div className="font-mono text-[10px] text-zinc-400">Safe bankroll target</div>
                    </div>
                    <div>
                      <div className="text-[10px] uppercase text-zinc-500">Progress Checklist</div>
                      <div className="font-mono text-sm font-bold text-sky-300">
                        {completedCount} / {activeStrategy.steps.length} Done
                      </div>
                      <button
                        type="button"
                        onClick={() => setCompletedSteps({})}
                        className="text-[10px] text-zinc-400 underline hover:text-zinc-200"
                      >
                        Reset checkboxes
                      </button>
                    </div>
                  </div>

                  {/* Strategy-level warnings (e.g. 1.0 Fracture rule) */}
                  {activeStrategy.warnings.length > 0 && (
                    <div className="space-y-1.5">
                      {activeStrategy.warnings.map((w, idx) => (
                        <div
                          key={idx}
                          className="flex items-start gap-2 rounded border border-amber-500/35 bg-amber-950/25 px-3 py-2 text-xs text-amber-200"
                        >
                          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                          <span>{w}</span>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Step-by-Step Interactive Playbook */}
                  <div className="space-y-2.5">
                    <h4 className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-zinc-300">
                      <Layers className="h-3.5 w-3.5 text-amber-400" />
                      Step-by-Step Instructions
                    </h4>

                    {activeStrategy.steps.map((step) => {
                      const stepKey = `${activeStrategy.id}_${step.stepNumber}`;
                      const isDone = Boolean(completedSteps[stepKey]);
                      return (
                        <div
                          key={stepKey}
                          className={`rounded-lg border p-3 transition ${
                            isDone
                              ? 'border-emerald-500/35 bg-emerald-950/15 opacity-75'
                              : 'border-zinc-800 bg-zinc-950/90'
                          }`}
                        >
                          <div className="flex items-start gap-2.5">
                            <button
                              type="button"
                              onClick={() =>
                                setCompletedSteps((prev) => ({ ...prev, [stepKey]: !prev[stepKey] }))
                              }
                              className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded border text-xs font-bold ${
                                isDone
                                  ? 'border-emerald-400 bg-emerald-500 text-zinc-950'
                                  : 'border-zinc-600 bg-zinc-900 text-zinc-300 hover:border-amber-400'
                              }`}
                              title="Mark step complete"
                            >
                              {isDone ? <Check className="h-3.5 w-3.5" /> : step.stepNumber}
                            </button>

                            <div className="min-w-0 flex-1 space-y-2">
                              {/* Step Title Row */}
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span
                                    className={`rounded border px-1.5 py-0.5 font-mono text-[9px] font-bold uppercase ${phaseBadgeStyle(step.phase)}`}
                                  >
                                    {step.phase}
                                  </span>
                                  <span
                                    className={`text-sm font-bold ${
                                      isDone ? 'text-zinc-400 line-through' : 'text-zinc-100'
                                    }`}
                                  >
                                    {step.title}
                                  </span>
                                </div>
                                {step.hitProbability !== undefined && step.hitProbability < 1 && (
                                  <span className="rounded bg-zinc-900 px-2 py-0.5 font-mono text-[11px] text-amber-300">
                                    {(step.hitProbability * 100).toFixed(step.hitProbability >= 0.1 ? 1 : 2)}% hit
                                    {step.expectedAttempts ? ` · ~${step.expectedAttempts.toFixed(1)} tries` : ''}
                                  </span>
                                )}
                              </div>

                              {/* Plain-English Action */}
                              <p className="text-xs leading-relaxed text-zinc-200">{step.actionSummary}</p>

                              {/* Omen Red-Border Reminder */}
                              {step.omenReminder && (
                                <div className="flex items-start gap-2 rounded border border-rose-500/45 bg-rose-950/35 px-2.5 py-1.5 text-xs text-rose-200">
                                  <Flame className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
                                  <div>
                                    <strong className="text-rose-300">ARM OMEN FIRST: </strong>
                                    {step.omenReminder}
                                  </div>
                                </div>
                              )}

                              {/* Consumables Strip */}
                              {step.consumables.length > 0 && (
                                <div className="flex flex-wrap gap-1.5">
                                  {step.consumables.map((c) => (
                                    <span
                                      key={c.id}
                                      className="inline-flex items-center gap-1.5 rounded border border-zinc-800 bg-zinc-900 px-2 py-1 text-[11px]"
                                    >
                                      <CurrencyOrbBadge itemId={c.id} />
                                      <span className="font-medium text-zinc-100">{c.name}</span>
                                      {c.quantityExpected > 0 && (
                                        <span className="font-mono text-amber-300">
                                          ~{formatQty(c.quantityExpected)}
                                        </span>
                                      )}
                                      <span className="font-mono text-[10px] text-zinc-400">
                                        ({formatSmartCost(c.unitPriceDiv, solution.rates)} ea)
                                      </span>
                                    </span>
                                  ))}
                                </div>
                              )}

                              {/* If Hit / If Miss Decision Tree */}
                              <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                                <div className="rounded border border-emerald-500/25 bg-emerald-950/20 px-2.5 py-1.5 text-[11px] text-emerald-200">
                                  <span className="font-bold text-emerald-400">IF HIT → </span>
                                  {step.onHit}
                                </div>
                                {step.onMiss && (
                                  <div className="rounded border border-amber-500/25 bg-amber-950/20 px-2.5 py-1.5 text-[11px] text-amber-200">
                                    <span className="font-bold text-amber-400">IF MISS → </span>
                                    {step.onMiss}
                                  </div>
                                )}
                              </div>

                              {/* Beginner Tip / Warning */}
                              {step.beginnerTip && (
                                <div className="flex items-start gap-1.5 text-[11px] text-sky-300/90">
                                  <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-sky-400" />
                                  <span>{step.beginnerTip}</span>
                                </div>
                              )}
                              {step.warning && (
                                <div className="flex items-start gap-1.5 text-[11px] text-rose-300">
                                  <Shield className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
                                  <span>{step.warning}</span>
                                </div>
                              )}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* Total Shopping List (Live Exchange Prices) */}
                  {activeStrategy.shoppingList.length > 0 && (
                    <div className="space-y-2 border-t border-zinc-800 pt-3">
                      <h4 className="flex items-center justify-between text-xs font-bold uppercase tracking-wider text-zinc-300">
                        <span className="flex items-center gap-1.5">
                          <Coins className="h-3.5 w-3.5 text-amber-400" />
                          Shopping List (Live {solution.league} Rates)
                        </span>
                        <span className="font-mono text-[11px] font-normal text-zinc-400">
                          Total Est: <strong className="text-amber-300">{formatDiv(activeStrategy.metrics.expectedCostDiv)}</strong>
                        </span>
                      </h4>

                      <div className="overflow-x-auto rounded border border-zinc-800 bg-zinc-950">
                        <table className="w-full text-left text-xs">
                          <thead className="border-b border-zinc-800 bg-zinc-900 text-[10px] uppercase text-zinc-400">
                            <tr>
                              <th className="px-3 py-1.5">Consumable</th>
                              <th className="px-2 py-1.5 text-right">Avg Qty</th>
                              <th className="px-2 py-1.5 text-right">P90 Stock</th>
                              <th className="px-2 py-1.5 text-right">Unit Price</th>
                              <th className="px-3 py-1.5 text-right">Avg Subtotal</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-zinc-800/60">
                            {activeStrategy.shoppingList.map((item) => (
                              <tr key={item.id} className="hover:bg-zinc-900/50">
                                <td className="px-3 py-1.5">
                                  <span className="inline-flex items-center gap-1.5 font-medium text-zinc-100">
                                    <CurrencyOrbBadge itemId={item.id} />
                                    {item.name}
                                    {item.priceSource === 'estimated' && (
                                      <span className="rounded bg-zinc-800 px-1 text-[9px] text-zinc-400">
                                        EST
                                      </span>
                                    )}
                                  </span>
                                </td>
                                <td className="px-2 py-1.5 text-right font-mono text-zinc-200">
                                  {formatQty(item.expectedQty)}
                                </td>
                                <td className="px-2 py-1.5 text-right font-mono text-orange-300">
                                  {item.p90Qty}×
                                </td>
                                <td className="px-2 py-1.5 text-right font-mono text-zinc-400">
                                  {formatSmartCost(item.unitPriceDiv, solution.rates)}
                                </td>
                                <td className="px-3 py-1.5 text-right font-mono font-semibold text-amber-300">
                                  {formatSmartCost(item.expectedCostDiv, solution.rates)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}

                  {/* Honest Probability Model Footer */}
                  <div className="flex items-start gap-1.5 rounded border border-zinc-800/80 bg-zinc-950/60 px-2.5 py-2 text-[11px] text-zinc-400">
                    <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-zinc-500" />
                    <span>{solution.weightModelNote}</span>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
