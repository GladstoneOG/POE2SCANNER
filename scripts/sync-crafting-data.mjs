#!/usr/bin/env node
/**
 * Syncs Path of Exile 2 crafting data (base items, mod pools, tiers, desecrated/conquerors mods,
 * essences, omens, bones, alloys, fluxes, and Conquerors 1.0 reforge items) from repoe-fork/poe2
 * into data/crafting-db.json, and refreshes missing 1.0 currency names in packages/shared/src/itemCatalog.json.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const REPOE_BASE = 'https://repoe-fork.github.io/poe2/';

const CRAFTING_DB_PATH = path.resolve(REPO_ROOT, 'data/crafting-db.json');
const ITEM_CATALOG_PATH = path.resolve(REPO_ROOT, 'packages/shared/src/itemCatalog.json');

const CRAFTABLE_CLASS_META = {
  // Weapons
  Bow: { label: 'Bows', category: 'Weapons', boneSlot: 'weapon', conquerorsSlot: 'weapon' },
  Crossbow: { label: 'Crossbows', category: 'Weapons', boneSlot: 'weapon', conquerorsSlot: 'weapon' },
  Wand: { label: 'Wands', category: 'Weapons', boneSlot: 'weapon', conquerorsSlot: 'weapon' },
  Staff: { label: 'Staves', category: 'Weapons', boneSlot: 'weapon', conquerorsSlot: 'weapon' },
  Sceptre: { label: 'Sceptres', category: 'Weapons', boneSlot: 'weapon', conquerorsSlot: 'weapon' },
  Warstaff: { label: 'Quarterstaves', category: 'Weapons', boneSlot: 'weapon', conquerorsSlot: 'weapon' },
  Spear: { label: 'Spears', category: 'Weapons', boneSlot: 'weapon', conquerorsSlot: 'weapon' },
  'One Hand Mace': { label: 'One Hand Maces', category: 'Weapons', boneSlot: 'weapon', conquerorsSlot: 'weapon' },
  'Two Hand Mace': { label: 'Two Hand Maces', category: 'Weapons', boneSlot: 'weapon', conquerorsSlot: 'weapon' },
  'One Hand Sword': { label: 'One Hand Swords', category: 'Weapons', boneSlot: 'weapon', conquerorsSlot: 'weapon' },
  'Two Hand Sword': { label: 'Two Hand Swords', category: 'Weapons', boneSlot: 'weapon', conquerorsSlot: 'weapon' },
  'One Hand Axe': { label: 'One Hand Axes', category: 'Weapons', boneSlot: 'weapon', conquerorsSlot: 'weapon' },
  'Two Hand Axe': { label: 'Two Hand Axes', category: 'Weapons', boneSlot: 'weapon', conquerorsSlot: 'weapon' },
  Dagger: { label: 'Daggers', category: 'Weapons', boneSlot: 'weapon', conquerorsSlot: 'weapon' },
  Claw: { label: 'Claws', category: 'Weapons', boneSlot: 'weapon', conquerorsSlot: 'weapon' },
  Flail: { label: 'Flails', category: 'Weapons', boneSlot: 'weapon', conquerorsSlot: 'weapon' },
  Talisman: { label: 'Talismans', category: 'Weapons', boneSlot: 'weapon', conquerorsSlot: 'weapon' },

  // Armour
  'Body Armour': { label: 'Body Armours', category: 'Armour', boneSlot: 'armour', conquerorsSlot: 'armour' },
  Helmet: { label: 'Helmets', category: 'Armour', boneSlot: 'armour', conquerorsSlot: 'armour' },
  Gloves: { label: 'Gloves', category: 'Armour', boneSlot: 'armour', conquerorsSlot: 'armour' },
  Boots: { label: 'Boots', category: 'Armour', boneSlot: 'armour', conquerorsSlot: 'armour' },

  // Offhand
  Quiver: { label: 'Quivers', category: 'Offhand', boneSlot: 'weapon', conquerorsSlot: 'weapon' },
  Focus: { label: 'Foci', category: 'Offhand', boneSlot: 'armour', conquerorsSlot: 'armour' },
  TowerShield: { label: 'Tower Shields', category: 'Offhand', boneSlot: 'armour', conquerorsSlot: 'armour' },
  Targe: { label: 'Targes', category: 'Offhand', boneSlot: 'armour', conquerorsSlot: 'armour' },
  CrestShield: { label: 'Crest Shields', category: 'Offhand', boneSlot: 'armour', conquerorsSlot: 'armour' },
  Buckler: { label: 'Bucklers', category: 'Offhand', boneSlot: 'armour', conquerorsSlot: 'armour' },

  // Jewellery
  Ring: { label: 'Rings', category: 'Jewellery', boneSlot: 'jewellery', conquerorsSlot: 'jewellery' },
  Amulet: { label: 'Amulets', category: 'Jewellery', boneSlot: 'jewellery', conquerorsSlot: 'jewellery' },
  Belt: { label: 'Belts', category: 'Jewellery', boneSlot: 'jewellery', conquerorsSlot: 'jewellery' },

  // Jewels
  Jewel: { label: 'Jewels', category: 'Jewels', boneSlot: 'jewel', conquerorsSlot: 'jewel' },
};

function cleanPoeText(raw) {
  if (!raw || typeof raw !== 'string') return '';
  return raw
    .replace(/\[([^|\]]+)\|([^\]]+)\]/g, '$2')
    .replace(/\[([^\]]+)\]/g, '$1')
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

function estimateFamilyWeight(group, text, tags, source) {
  const g = (group || '').toLowerCase();
  const t = (text || '').toLowerCase();
  const tagSet = new Set(tags || []);

  if (source === 'desecrated') {
    if (/level of all|additional arrow|spirit|skill gems/.test(t)) return 200;
    if (/critical|speed|damage as extra|penetration|chaos resistance/.test(t)) return 450;
    return 750;
  }
  if (source === 'conquerors') {
    if (/level of all|additional|surpassing/.test(t)) return 250;
    return 500;
  }

  if (
    /level of all .*skill gems|level of all .*skills|additional arrow|additional projectile/.test(t) ||
    g.includes('gemlevel') ||
    g.includes('additionalarrow')
  ) {
    return 150;
  }
  if (g.includes('spirit') || /\+\(\d+-\d+\) to spirit|\+\d+ to spirit/.test(t)) {
    return 250;
  }
  if (g.includes('movementvelocity') || g.includes('movementspeed') || t.includes('increased movement speed')) {
    return 350;
  }
  if (g.includes('localincreasedphysicaldamagepercent') && !g.includes('accuracy')) {
    return 350;
  }
  if (
    tagSet.has('critical') ||
    g.includes('crit') ||
    g.includes('attackspeed') ||
    g.includes('castspeed') ||
    g.includes('chaosresistance') ||
    g.includes('allresistances') ||
    (t.includes('gain ') && t.includes('as extra'))
  ) {
    return 450;
  }
  if (
    g.includes('spelldamage') ||
    g.includes('addeddamage') ||
    g.includes('physicaldamage') ||
    g.includes('firedamage') ||
    g.includes('colddamage') ||
    g.includes('lightningdamage') ||
    g.includes('itemfoundrarity') ||
    g.includes('leech') ||
    g.includes('minion')
  ) {
    return 650;
  }
  return 1000;
}

function detectFluxElement(group, text, tags) {
  const t = (text || '').toLowerCase();
  const tagSet = new Set(tags || []);
  if (
    /^\+\(\d+-\d+\)% to fire resistance$/.test(t) ||
    (tagSet.has('fire_resistance') &&
      !tagSet.has('cold_resistance') &&
      !tagSet.has('lightning_resistance') &&
      !tagSet.has('chaos_resistance') &&
      group === 'FireResistance')
  ) {
    return 'fire';
  }
  if (
    /^\+\(\d+-\d+\)% to cold resistance$/.test(t) ||
    (tagSet.has('cold_resistance') &&
      !tagSet.has('fire_resistance') &&
      !tagSet.has('lightning_resistance') &&
      !tagSet.has('chaos_resistance') &&
      group === 'ColdResistance')
  ) {
    return 'cold';
  }
  if (
    /^\+\(\d+-\d+\)% to lightning resistance$/.test(t) ||
    (tagSet.has('lightning_resistance') &&
      !tagSet.has('fire_resistance') &&
      !tagSet.has('cold_resistance') &&
      !tagSet.has('chaos_resistance') &&
      group === 'LightningResistance')
  ) {
    return 'lightning';
  }
  if (
    /^\+\(\d+-\d+\)% to chaos resistance$/.test(t) ||
    (tagSet.has('chaos_resistance') &&
      !tagSet.has('fire_resistance') &&
      !tagSet.has('cold_resistance') &&
      !tagSet.has('lightning_resistance') &&
      group === 'ChaosResistance')
  ) {
    return 'chaos';
  }
  return undefined;
}

function makeGroupLabel(tiers) {
  const topText = tiers[0]?.text || '';
  return topText
    .replace(/\(\d+(?:\.\d+)?-\d+(?:\.\d+)?\)/g, '#')
    .replace(/\b\d+(?:\.\d+)?\b/g, '#');
}

function formatPropRange(val) {
  if (val == null) return null;
  if (typeof val === 'number') return String(val);
  if (typeof val === 'object') {
    const min = val.min ?? val.max;
    const max = val.max ?? val.min;
    if (min == null && max == null) return null;
    return min === max ? String(min) : `${min}-${max}`;
  }
  return String(val);
}

function summarizeProperties(props) {
  if (!props || typeof props !== 'object') return undefined;
  const parts = [];
  const ar = formatPropRange(props.armour);
  const ev = formatPropRange(props.evasion);
  const es = formatPropRange(props.energy_shield);
  if (ar) parts.push(`AR ${ar}`);
  if (ev) parts.push(`EV ${ev}`);
  if (es) parts.push(`ES ${es}`);
  if (props.physical_damage_min && props.physical_damage_max) {
    parts.push(`Phys ${props.physical_damage_min}-${props.physical_damage_max}`);
  }
  if (props.attack_time) {
    const aps = (1000 / props.attack_time).toFixed(2);
    parts.push(`${aps} APS`);
  }
  if (props.critical_strike_chance) {
    parts.push(`${(props.critical_strike_chance / 100).toFixed(1)}% Crit`);
  }
  const blk = formatPropRange(props.block);
  if (blk) parts.push(`${blk}% Block`);
  return parts.length > 0 ? parts.join(' · ') : undefined;
}

const ONE_HAND_MELEE = ['One Hand Mace', 'One Hand Sword', 'One Hand Axe', 'Dagger', 'Claw', 'Flail', 'Spear'];
const TWO_HAND_MELEE = ['Two Hand Mace', 'Two Hand Sword', 'Two Hand Axe', 'Warstaff'];
const ALL_MELEE = [...ONE_HAND_MELEE, ...TWO_HAND_MELEE];
const ALL_RANGED = ['Bow', 'Crossbow'];
const ALL_CASTER_WEAPONS = ['Wand', 'Staff', 'Sceptre'];
const ALL_WEAPONS = [...ALL_MELEE, ...ALL_RANGED, ...ALL_CASTER_WEAPONS, 'Talisman'];
const ALL_SHIELDS = ['TowerShield', 'Targe', 'CrestShield', 'Buckler'];
const ALL_ARMOUR = ['Body Armour', 'Helmet', 'Gloves', 'Boots', ...ALL_SHIELDS, 'Focus'];
const ALL_JEWELLERY = ['Ring', 'Amulet'];
const ALL_EQUIPMENT = [...ALL_WEAPONS, ...ALL_ARMOUR, ...ALL_JEWELLERY, 'Belt', 'Quiver'];

function expandSlotLabel(rawSlot) {
  const tokens = rawSlot
    .split(/\s+or\s+|,\s*/i)
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean);
  const out = new Set();
  for (const tok of tokens) {
    switch (tok) {
      case 'helmet': out.add('Helmet'); break;
      case 'body armour': out.add('Body Armour'); break;
      case 'gloves': out.add('Gloves'); break;
      case 'boots': out.add('Boots'); break;
      case 'ring': out.add('Ring'); break;
      case 'amulet': out.add('Amulet'); break;
      case 'belt': out.add('Belt'); break;
      case 'quiver': out.add('Quiver'); break;
      case 'focus': out.add('Focus'); break;
      case 'wand': out.add('Wand'); break;
      case 'staff': out.add('Staff'); break;
      case 'sceptre': out.add('Sceptre'); break;
      case 'bow': out.add('Bow'); break;
      case 'crossbow': out.add('Crossbow'); break;
      case 'quarterstaff': out.add('Warstaff'); break;
      case 'spear': out.add('Spear'); break;
      case 'talisman': out.add('Talisman'); break;
      case 'mace': out.add('One Hand Mace'); out.add('Two Hand Mace'); break;
      case 'shield': ALL_SHIELDS.forEach((c) => out.add(c)); break;
      case 'armour': ALL_ARMOUR.forEach((c) => out.add(c)); break;
      case 'jewellery': ALL_JEWELLERY.forEach((c) => out.add(c)); break;
      case 'caster weapon': ALL_CASTER_WEAPONS.forEach((c) => out.add(c)); break;
      case 'ranged weapon': ALL_RANGED.forEach((c) => out.add(c)); break;
      case 'one handed melee weapon': ONE_HAND_MELEE.forEach((c) => out.add(c)); break;
      case 'two handed melee weapon': TWO_HAND_MELEE.forEach((c) => out.add(c)); break;
      case 'melee weapon': ALL_MELEE.forEach((c) => out.add(c)); break;
      case 'martial weapon': [...ALL_MELEE, ...ALL_RANGED].forEach((c) => out.add(c)); break;
      case 'weapons': case 'weapon': ALL_WEAPONS.forEach((c) => out.add(c)); break;
      case 'equipment': ALL_EQUIPMENT.forEach((c) => out.add(c)); break;
      default: break;
    }
  }
  return Array.from(out);
}

function normalizeEssencePattern(text) {
  return text
    .toLowerCase()
    .replace(/\(\s*-?\d+(?:\.\d+)?\s*-\s*-?\d+(?:\.\d+)?\s*\)/g, '#')
    .replace(/-?\d+(?:\.\d+)?/g, '#')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractEssenceMaxVal(text) {
  const nums = text.match(/\d+(?:\.\d+)?/g);
  if (!nums || nums.length === 0) return null;
  return Math.max(...nums.map(Number));
}

async function fetchPoe2DbEssenceOutcomes() {
  try {
    const html = await fetch('https://poe2db.tw/us/Essence', {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; POE2SCANNER-Sync/1.0)' },
    }).then((r) => {
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.text();
    });

    const stripHtml = (s) =>
      s
        .replace(/<span class="ndash">[^<]*<\/span>/g, '-')
        .replace(/<[^>]+>/g, '')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&#39;/g, "'")
        .replace(/&quot;/g, '"')
        .replace(/—|–/g, '-')
        .replace(/\s+/g, ' ')
        .trim();

    const anchorRegex =
      /<a[^>]*href="[^"]*"[^>]*>(?:<img[^>]*>)?((?:Lesser |Greater |Perfect )?Essence of [A-Za-z ]+?)<\/a>/g;
    const hits = [];
    let m;
    while ((m = anchorRegex.exec(html)) !== null) {
      hits.push({ name: stripHtml(m[1]), start: m.index + m[0].length, fullStart: m.index });
    }

    const byName = new Map();
    for (let i = 0; i < hits.length; i++) {
      const cur = hits[i];
      if (byName.has(cur.name)) continue;
      const end = i + 1 < hits.length ? hits[i + 1].fullStart : Math.min(html.length, cur.start + 6000);
      const chunk = html.slice(cur.start, Math.min(end, cur.start + 4000));
      const cutIdx = chunk.search(/<div class="col">/);
      const body = cutIdx > 0 ? chunk.slice(0, cutIdx) : chunk;
      const modLines = [...body.matchAll(/<div class="explicitMod">([\s\S]*?)<\/div>/g)].map((x) =>
        stripHtml(x[1]),
      );
      const outcomes = [];
      for (const line of modLines) {
        if (/^(Upgrades a|Removes a random)/i.test(line)) continue;
        const colonIdx = line.indexOf(':');
        if (colonIdx > 0) {
          const rawSlots = line.slice(0, colonIdx);
          const modText = line.slice(colonIdx + 1).trim();
          const itemClasses = expandSlotLabel(rawSlots);
          if (itemClasses.length > 0 && modText) {
            outcomes.push({
              itemClasses,
              modText,
              normalizedPattern: normalizeEssencePattern(modText),
              maxVal: extractEssenceMaxVal(modText),
            });
          }
        }
      }
      if (outcomes.length > 0) byName.set(cur.name, outcomes);
    }
    console.log(`Fetched exact per-item-class outcomes for ${byName.size} Essences from PoE2DB.`);
    return byName;
  } catch (err) {
    console.warn(`Warning: Failed to fetch PoE2DB Essence outcomes (${err.message}); essences will have empty outcomes.`);
    return new Map();
  }
}

const ESSENCE_FAMILY_RULES = [
  { key: 'Life', tags: ['life'], groups: ['IncreasedLife', 'LifeRegeneration'], desc: 'Forces a Life modifier' },
  { key: 'Mana', tags: ['mana'], groups: ['IncreasedMana', 'ManaRegeneration'], desc: 'Forces a Mana modifier' },
  { key: 'Defences', tags: ['defences'], groups: ['DefencesPercent', 'BaseLocalDefences', 'BaseLocalDefencesAndLife'], desc: 'Forces a Defence (Armour/Evasion/ES) modifier' },
  { key: 'Physical', tags: ['physical_damage', 'physical'], groups: ['LocalAddedPhysicalDamage', 'LocalIncreasedPhysicalDamagePercent', 'PhysicalDamage'], desc: 'Forces a Physical Damage modifier' },
  { key: 'Fire', tags: ['fire_damage'], groups: ['LocalAddedFireDamage', 'FireDamage', 'SpellAddedFireDamage'], desc: 'Forces a Fire Damage modifier' },
  { key: 'Cold', tags: ['cold_damage'], groups: ['LocalAddedColdDamage', 'ColdDamage', 'SpellAddedColdDamage'], desc: 'Forces a Cold Damage modifier' },
  { key: 'Lightning', tags: ['lightning_damage'], groups: ['LocalAddedLightningDamage', 'LightningDamage', 'SpellAddedLightningDamage'], desc: 'Forces a Lightning Damage modifier' },
  { key: 'Chaos', tags: ['chaos_damage', 'chaos_resistance', 'chaos'], groups: ['ChaosResistance', 'ChaosDamage', 'LocalAddedChaosDamage'], desc: 'Forces a Chaos modifier' },
  { key: 'FireResist', tags: ['fire_resistance'], groups: ['FireResistance'], desc: 'Forces a Fire Resistance modifier' },
  { key: 'ColdResist', tags: ['cold_resistance'], groups: ['ColdResistance'], desc: 'Forces a Cold Resistance modifier' },
  { key: 'LightningResist', tags: ['lightning_resistance'], groups: ['LightningResistance'], desc: 'Forces a Lightning Resistance modifier' },
  { key: 'Speed', tags: ['speed'], groups: ['MovementVelocity', 'IncreasedAttackSpeed', 'IncreasedCastSpeed'], desc: 'Forces a Speed (Attack/Movement Speed) modifier' },
  { key: 'SpeedCaster', tags: ['caster', 'speed'], groups: ['IncreasedCastSpeed', 'SkillSpeed'], desc: 'Forces a Cast / Skill Speed modifier' },
  { key: 'Attack', tags: ['attack'], groups: ['IncreasedAttackSpeed', 'IncreaseSocketedGemLevel', 'LocalIncreasedPhysicalDamagePercent', 'GlobalAttackDamage'], desc: 'Forces an Attack modifier' },
  { key: 'Caster', tags: ['caster'], groups: ['SpellDamage', 'IncreaseSocketedGemLevel', 'SpellCriticalStrikeChance'], desc: 'Forces a Caster / Spell modifier' },
  { key: 'Critical', tags: ['critical'], groups: ['CriticalStrikeChanceIncrease', 'CriticalStrikeMultiplier', 'SpellCriticalStrikeChance'], desc: 'Forces a Critical modifier' },
  { key: 'Attribute', tags: ['attribute'], groups: ['Strength', 'Dexterity', 'Intelligence', 'AllAttributes'], desc: 'Forces an Attribute modifier' },
  { key: 'Rarity', tags: ['drop'], groups: ['ItemFoundRarityIncrease', 'ItemFoundRarityIncreasePrefix'], desc: 'Forces an Item Rarity modifier' },
  { key: 'Ally', tags: ['minion'], groups: ['MinionDamage', 'MinionLife', 'Spirit'], desc: 'Forces a Minion / Ally modifier' },
];

async function main() {
  console.log('Fetching PoE 2 1.0 data from repoe-fork/poe2 and exact Essence tables from poe2db.tw...');
  const [baseItemsRaw, modsRaw, poe2dbEssences] = await Promise.all([
    fetch(`${REPOE_BASE}base_items.min.json`).then((r) => {
      if (!r.ok) throw new Error(`base_items fetch failed: ${r.status}`);
      return r.json();
    }),
    fetch(`${REPOE_BASE}mods.min.json`).then((r) => {
      if (!r.ok) throw new Error(`mods fetch failed: ${r.status}`);
      return r.json();
    }),
    fetchPoe2DbEssenceOutcomes(),
  ]);

  console.log(`Loaded ${Object.keys(baseItemsRaw).length} base_items and ${Object.keys(modsRaw).length} mods.`);

  // 1. Update packages/shared/src/itemCatalog.json with newly released 1.0 currencies
  const catalog = JSON.parse(fs.readFileSync(ITEM_CATALOG_PATH, 'utf8'));
  let addedCatalogEntries = 0;
  for (const [id, item] of Object.entries(baseItemsRaw)) {
    if (catalog[id]) continue;
    if (!item?.name || item.release_state !== 'released') continue;
    if (id.startsWith('Metadata/Items/Currency/ConquerorsReforge') || id === 'Metadata/Items/Currency/ConquerorsBloodmoon') {
      catalog[id] = { n: item.name, c: 'CoreCurrency' };
      addedCatalogEntries++;
    } else if (id.startsWith('Metadata/Items/Currency/Conquerors/')) {
      catalog[id] = { n: item.name, c: 'PinnacleAndFragments' };
      addedCatalogEntries++;
    } else if (id.startsWith('Metadata/Items/Currency/CurrencyVerisium')) {
      catalog[id] = { n: item.name, c: 'Verisium' };
      addedCatalogEntries++;
    } else if (id.startsWith('Metadata/Items/Gems/SupportGem') || id.startsWith('Metadata/Items/Gem/SupportGem')) {
      catalog[id] = { n: item.name, c: 'LineageSupportGems' };
      addedCatalogEntries++;
    }
  }
  if (addedCatalogEntries > 0) {
    fs.writeFileSync(ITEM_CATALOG_PATH, JSON.stringify(catalog, null, 2) + '\n', 'utf8');
    console.log(`Updated itemCatalog.json with ${addedCatalogEntries} new 1.0 items.`);
  } else {
    console.log('itemCatalog.json already up to date.');
  }

  // 2. Build craftable Base Items list
  const baseItems = [];
  const allCraftableTags = new Set();

  for (const [id, item] of Object.entries(baseItemsRaw)) {
    const classMeta = CRAFTABLE_CLASS_META[item.item_class];
    if (!classMeta) continue;
    if (item.release_state !== 'released') continue;
    if (!item.name || item.name.startsWith('[DNT]')) continue;
    const tags = Array.isArray(item.tags) ? item.tags : [];
    if (tags.includes('not_for_sale') || tags.includes('demigods') || tags.includes('ezomyte_basetype_quest')) continue;

    const implicits = [];
    for (const impId of item.implicits || []) {
      const impMod = modsRaw[impId];
      if (impMod?.text) implicits.push(cleanPoeText(impMod.text));
    }

    for (const t of tags) allCraftableTags.add(t);

    baseItems.push({
      id,
      name: item.name,
      itemClass: item.item_class,
      dropLevel: item.drop_level ?? 1,
      tags,
      implicits,
      summary: summarizeProperties(item.properties),
    });
  }

  baseItems.sort((a, b) => a.itemClass.localeCompare(b.itemClass) || b.dropLevel - a.dropLevel || a.name.localeCompare(b.name));

  const seenBaseKey = new Set();
  const dedupedBaseItems = [];
  for (const b of baseItems) {
    const k = `${b.itemClass}|${b.name}`;
    if (seenBaseKey.has(k)) continue;
    seenBaseKey.add(k);
    dedupedBaseItems.push(b);
  }

  const dedupClassCounts = {};
  for (const b of dedupedBaseItems) {
    dedupClassCounts[b.itemClass] = (dedupClassCounts[b.itemClass] || 0) + 1;
  }

  const itemClasses = Object.entries(CRAFTABLE_CLASS_META)
    .filter(([cls]) => (dedupClassCounts[cls] || 0) > 0)
    .map(([id, meta]) => ({
      id,
      label: meta.label,
      category: meta.category,
      boneSlot: meta.boneSlot,
      conquerorsSlot: meta.conquerorsSlot,
      baseCount: dedupClassCounts[id],
    }));

  // 3. Build Mod Groups (per-tier spawnRules so families like IncreasedLife never split across item types!)
  // Bucket by: source | affix | primaryGroup | statSignature | lich | conquerorFaction
  const groupedMods = new Map();

  for (const [modId, mod] of Object.entries(modsRaw)) {
    if (!mod || !mod.text) continue;
    const affix = mod.generation_type;
    if (affix !== 'prefix' && affix !== 'suffix') continue;

    let source = null;
    if (mod.domain === 'item') source = 'base';
    else if (mod.domain === 'desecrated') source = 'desecrated';
    else if (mod.domain === 'conquerors') source = 'conquerors';
    else continue;

    const rawSpawn = Array.isArray(mod.spawn_weights) ? mod.spawn_weights : [];
    const spawnRules = rawSpawn
      .filter((sw) => sw && typeof sw.tag === 'string')
      .map((sw) => ({ tag: sw.tag, allow: (sw.weight ?? 0) > 0 }));

    const canSpawnOnCraftable = spawnRules.some(
      (r) => r.allow && r.tag !== 'default' && allCraftableTags.has(r.tag),
    );
    if (!canSpawnOnCraftable) continue;

    const cleanText = cleanPoeText(mod.text);
    if (!cleanText) continue;

    const groups = Array.isArray(mod.groups) && mod.groups.length > 0 ? mod.groups : [mod.type || modId];
    const primaryGroup = groups[0];
    const tags = Array.isArray(mod.implicit_tags) ? mod.implicit_tags : [];
    const statSig = (mod.stats || [])
      .map((s) => s.id)
      .sort()
      .join('+');

    let lich;
    if (tags.includes('ulaman_mod')) lich = 'ulaman';
    else if (tags.includes('amanamu_mod')) lich = 'amanamu';
    else if (tags.includes('kurgal_mod')) lich = 'kurgal';

    let conquerorFaction;
    if (tags.includes('conquerors_karui_mod')) conquerorFaction = 'karui';
    else if (tags.includes('conquerors_ezomyte_mod')) conquerorFaction = 'ezomyte';
    else if (tags.includes('conquerors_maraketh_mod')) conquerorFaction = 'maraketh';

    const bucketKey = `${source}|${affix}|${primaryGroup}|${statSig}|${lich || ''}|${conquerorFaction || ''}`;
    let bucket = groupedMods.get(bucketKey);
    if (!bucket) {
      bucket = {
        affix,
        source,
        group: primaryGroup,
        groups: new Set(groups),
        tags: new Set(tags),
        lich,
        conquerorFaction,
        tiersRaw: [],
      };
      groupedMods.set(bucketKey, bucket);
    } else {
      for (const g of groups) bucket.groups.add(g);
      for (const t of tags) bucket.tags.add(t);
    }

    bucket.tiersRaw.push({
      id: modId,
      name: mod.name || '',
      requiredLevel: mod.required_level ?? 1,
      text: cleanText,
      spawnRules,
      stats: (mod.stats || []).map((s) => ({
        id: s.id,
        min: s.min ?? 0,
        max: s.max ?? 0,
      })),
    });
  }

  const modGroups = [];
  let modGroupSeq = 1;
  for (const bucket of groupedMods.values()) {
    // Sort highest requiredLevel / strongest roll first
    bucket.tiersRaw.sort((a, b) => {
      if (b.requiredLevel !== a.requiredLevel) return b.requiredLevel - a.requiredLevel;
      const maxA = Math.max(0, ...a.stats.map((s) => Math.abs(s.max)));
      const maxB = Math.max(0, ...b.stats.map((s) => Math.abs(s.max)));
      return maxB - maxA;
    });

    const tags = Array.from(bucket.tags);
    const familyWeight = estimateFamilyWeight(bucket.group, bucket.tiersRaw[0]?.text, tags, bucket.source);
    const fluxElement = bucket.source === 'base' ? detectFluxElement(bucket.group, bucket.tiersRaw[0]?.text, tags) : undefined;

    modGroups.push({
      id: `mg_${modGroupSeq++}`,
      affix: bucket.affix,
      source: bucket.source,
      group: bucket.group,
      groups: Array.from(bucket.groups),
      label: makeGroupLabel(bucket.tiersRaw),
      tags,
      familyWeight,
      fluxElement,
      lich: bucket.lich,
      conquerorFaction: bucket.conquerorFaction,
      tiers: bucket.tiersRaw,
    });
  }

  // 4. Build Essences mapping
  const essences = [];
  const tierPrefixes = [
    { tier: 'lesser', idPrefix: 'Metadata/Items/Currency/CurrencyLesserEssence', minModTier: 5, worksOn: 'magic' },
    { tier: 'normal', idPrefix: 'Metadata/Items/Currency/CurrencyEssence', minModTier: 4, worksOn: 'magic' },
    { tier: 'greater', idPrefix: 'Metadata/Items/Currency/CurrencyGreaterEssence', minModTier: 2, worksOn: 'magic' },
    { tier: 'perfect', idPrefix: 'Metadata/Items/Currency/CurrencyPerfectEssence', minModTier: 1, worksOn: 'rare' },
  ];

  for (const fam of ESSENCE_FAMILY_RULES) {
    for (const tp of tierPrefixes) {
      const id = `${tp.idPrefix}${fam.key}`;
      const baseItem = baseItemsRaw[id];
      if (!baseItem) continue;
      essences.push({
        id,
        name: baseItem.name,
        tier: tp.tier,
        worksOn: tp.worksOn,
        familyKey: fam.key,
        targetTags: fam.tags,
        targetGroups: fam.groups,
        approxMinTier: tp.minModTier,
        description: cleanPoeText(baseItem.properties?.description || fam.desc),
        outcomes: poe2dbEssences.get(baseItem.name) ?? [],
      });
    }
  }

  for (const [id, item] of Object.entries(baseItemsRaw)) {
    if (!id.startsWith('Metadata/Items/Currency/CurrencyCorruptedEssence')) continue;
    essences.push({
      id,
      name: item.name,
      tier: 'corrupted',
      worksOn: 'rare',
      familyKey: id.replace('Metadata/Items/Currency/CurrencyCorruptedEssence', ''),
      targetTags: ['essence'],
      targetGroups: [],
      approxMinTier: 1,
      description: cleanPoeText(item.properties?.description || 'Replaces a random modifier with a Corrupted Essence modifier'),
      outcomes: poe2dbEssences.get(item.name) ?? [],
    });
  }

  // 5. Consumables Registry
  const consumables = {};
  const addConsumable = (id, extra) => {
    const raw = baseItemsRaw[id];
    const cat = catalog[id];
    const name = raw?.name || cat?.n || id.split('/').pop();
    consumables[id] = {
      id,
      name,
      description: cleanPoeText(raw?.properties?.description || extra.fallbackDesc || ''),
      directions: cleanPoeText(raw?.properties?.directions || ''),
      ...extra,
    };
  };

  addConsumable('Metadata/Items/Currency/CurrencyUpgradeToMagic', { kind: 'orb', orbAction: 'transmute', tier: 'normal', minModLevel: 1 });
  addConsumable('Metadata/Items/Currency/CurrencyUpgradeToMagic2', { kind: 'orb', orbAction: 'transmute', tier: 'greater', minModLevel: 35 });
  addConsumable('Metadata/Items/Currency/CurrencyUpgradeToMagic3', { kind: 'orb', orbAction: 'transmute', tier: 'perfect', minModLevel: 50 });

  addConsumable('Metadata/Items/Currency/CurrencyAddModToMagic', { kind: 'orb', orbAction: 'augment', tier: 'normal', minModLevel: 1 });
  addConsumable('Metadata/Items/Currency/CurrencyAddModToMagic2', { kind: 'orb', orbAction: 'augment', tier: 'greater', minModLevel: 35 });
  addConsumable('Metadata/Items/Currency/CurrencyAddModToMagic3', { kind: 'orb', orbAction: 'augment', tier: 'perfect', minModLevel: 50 });

  addConsumable('Metadata/Items/Currency/CurrencyUpgradeMagicToRare', { kind: 'orb', orbAction: 'regal', tier: 'normal', minModLevel: 1 });
  addConsumable('Metadata/Items/Currency/CurrencyUpgradeMagicToRare2', { kind: 'orb', orbAction: 'regal', tier: 'greater', minModLevel: 35 });
  addConsumable('Metadata/Items/Currency/CurrencyUpgradeMagicToRare3', { kind: 'orb', orbAction: 'regal', tier: 'perfect', minModLevel: 50 });

  addConsumable('Metadata/Items/Currency/CurrencyUpgradeToRare', { kind: 'orb', orbAction: 'alchemy', tier: 'normal', minModLevel: 1 });

  addConsumable('Metadata/Items/Currency/CurrencyAddModToRare', { kind: 'orb', orbAction: 'exalt', tier: 'normal', minModLevel: 1 });
  addConsumable('Metadata/Items/Currency/CurrencyAddModToRare2', { kind: 'orb', orbAction: 'exalt', tier: 'greater', minModLevel: 35 });
  addConsumable('Metadata/Items/Currency/CurrencyAddModToRare3', { kind: 'orb', orbAction: 'exalt', tier: 'perfect', minModLevel: 50 });

  addConsumable('Metadata/Items/Currency/CurrencyRerollRare', { kind: 'orb', orbAction: 'chaos', tier: 'normal', minModLevel: 1 });
  addConsumable('Metadata/Items/Currency/CurrencyRerollRare2', { kind: 'orb', orbAction: 'chaos', tier: 'greater', minModLevel: 35 });
  addConsumable('Metadata/Items/Currency/CurrencyRerollRare3', { kind: 'orb', orbAction: 'chaos', tier: 'perfect', minModLevel: 50 });

  addConsumable('Metadata/Items/Currency/CurrencyRemoveMod', { kind: 'orb', orbAction: 'annul', tier: 'normal' });
  addConsumable('Metadata/Items/Currency/CurrencyFractureRare', { kind: 'orb', orbAction: 'fracture', tier: 'normal' });
  addConsumable('Metadata/Items/Currency/CurrencyModValues', { kind: 'orb', orbAction: 'divine', tier: 'normal' });
  addConsumable('Metadata/Items/Currency/CurrencyCorrupt', { kind: 'orb', orbAction: 'vaal', tier: 'normal' });
  addConsumable('Metadata/Items/Currency/CurrencyAddEquipmentSocket', { kind: 'orb', orbAction: 'artificer', tier: 'normal' });
  addConsumable('Metadata/Items/Currency/CurrencyArmourQuality', { kind: 'orb', orbAction: 'quality_armour', tier: 'normal' });
  addConsumable('Metadata/Items/Currency/CurrencyWeaponQuality', { kind: 'orb', orbAction: 'quality_weapon', tier: 'normal' });
  addConsumable('Metadata/Items/Currency/CurrencyHinekorasLock', { kind: 'orb', orbAction: 'lock', tier: 'normal' });

  const omenDefs = [
    ['Metadata/Items/Currency/OmenOnExaltAddPrefixes', 'exalt_prefix'],
    ['Metadata/Items/Currency/OmenOnExaltAddSuffixes', 'exalt_suffix'],
    ['Metadata/Items/Currency/OmenOnExaltAddTwoMods', 'exalt_two'],
    ['Metadata/Items/Currency/OmenOnExaltConsumeQuality', 'exalt_catalyse'],
    ['Metadata/Items/Currency/OmenOnAnnulRemovePrefixes', 'annul_prefix'],
    ['Metadata/Items/Currency/OmenOnAnnulRemoveSuffixes', 'annul_suffix'],
    ['Metadata/Items/Currency/OmenOnAnnulRemoveAbyssMod', 'annul_desecrated'],
    ['Metadata/Items/Currency/OmenOnChaosPrefix', 'chaos_prefix'],
    ['Metadata/Items/Currency/OmenOnChaosSuffix', 'chaos_suffix'],
    ['Metadata/Items/Currency/OmenOnChaosLowestLevelMod', 'chaos_lowest'],
    ['Metadata/Items/Currency/OmenOnPerfectEssencePrefix', 'essence_remove_prefix'],
    ['Metadata/Items/Currency/OmenOnPerfectEssenceSuffix', 'essence_remove_suffix'],
    ['Metadata/Items/Currency/OmenOnAbyssAddPrefixes', 'desecrate_prefix'],
    ['Metadata/Items/Currency/OmenOnAbyssAddSuffixes', 'desecrate_suffix'],
    ['Metadata/Items/Currency/OmenOnAbyssRerollOptions', 'desecrate_reroll'],
    ['Metadata/Items/Currency/OmenOnAbyssGuarenteeLichTypeMod1', 'desecrate_ulaman'],
    ['Metadata/Items/Currency/OmenOnAbyssGuarenteeLichTypeMod2', 'desecrate_amanamu'],
    ['Metadata/Items/Currency/OmenOnAbyssGuarenteeLichTypeMod3', 'desecrate_kurgal'],
    ['Metadata/Items/Currency/OmenOnDivineSanctify', 'divine_sanctify'],
    ['Metadata/Items/Currency/OmenOnDivineRerollImplicits', 'divine_implicit'],
  ];
  for (const [id, omenEffect] of omenDefs) {
    addConsumable(id, { kind: 'omen', omenEffect });
  }

  const boneDefs = [
    ['Metadata/Items/Currency/AbyssalBenchTicketWeaponLow', 'weapon', 'gnawed', 1],
    ['Metadata/Items/Currency/AbyssalBenchTicketWeapon', 'weapon', 'preserved', 1],
    ['Metadata/Items/Currency/AbyssalBenchTicketWeaponHigh', 'weapon', 'ancient', 40],
    ['Metadata/Items/Currency/AbyssalBenchTicketArmourLow', 'armour', 'gnawed', 1],
    ['Metadata/Items/Currency/AbyssalBenchTicketArmour', 'armour', 'preserved', 1],
    ['Metadata/Items/Currency/AbyssalBenchTicketArmourHigh', 'armour', 'ancient', 40],
    ['Metadata/Items/Currency/AbyssalBenchTicketJewelleryLow', 'jewellery', 'gnawed', 1],
    ['Metadata/Items/Currency/AbyssalBenchTicketJewellery', 'jewellery', 'preserved', 1],
    ['Metadata/Items/Currency/AbyssalBenchTicketJewelleryHigh', 'jewellery', 'ancient', 40],
    ['Metadata/Items/Currency/AbyssalBenchTicketJewel', 'jewel', 'preserved', 1],
  ];
  for (const [id, boneSlot, boneTier, minModLevel] of boneDefs) {
    addConsumable(id, { kind: 'bone', boneSlot, boneTier, minModLevel });
  }

  addConsumable('Metadata/Items/Currency/CurrencyArcaneFluxFire', { kind: 'flux', fluxTarget: 'fire' });
  addConsumable('Metadata/Items/Currency/CurrencyArcaneFluxCold', { kind: 'flux', fluxTarget: 'cold' });
  addConsumable('Metadata/Items/Currency/CurrencyArcaneFluxLightning', { kind: 'flux', fluxTarget: 'lightning' });
  addConsumable('Metadata/Items/Currency/CurrencyArcaneFluxChaos', { kind: 'flux', fluxTarget: 'chaos' });

  const conqDefs = [
    ['Metadata/Items/Currency/ConquerorsReforgeWeaponLow', 'forgemark', 'weapon', 'normal'],
    ['Metadata/Items/Currency/ConquerorsReforgeWeapon', 'forgemark', 'weapon', 'greater'],
    ['Metadata/Items/Currency/ConquerorsReforgeWeaponHigh', 'forgemark', 'weapon', 'perfect'],
    ['Metadata/Items/Currency/ConquerorsReforgeWeaponModTier', 'tier_upgrade', 'weapon', 'sanguar'],
    ['Metadata/Items/Currency/ConquerorsReforgeArmourLow', 'forgemark', 'armour', 'normal'],
    ['Metadata/Items/Currency/ConquerorsReforgeArmour', 'forgemark', 'armour', 'greater'],
    ['Metadata/Items/Currency/ConquerorsReforgeArmourHigh', 'forgemark', 'armour', 'perfect'],
    ['Metadata/Items/Currency/ConquerorsReforgeArmourModTier', 'tier_upgrade', 'armour', 'sanguar'],
    ['Metadata/Items/Currency/ConquerorsReforgeJewelleryLow', 'forgemark', 'jewellery', 'normal'],
    ['Metadata/Items/Currency/ConquerorsReforgeJewellery', 'forgemark', 'jewellery', 'greater'],
    ['Metadata/Items/Currency/ConquerorsReforgeJewelleryHigh', 'forgemark', 'jewellery', 'perfect'],
    ['Metadata/Items/Currency/ConquerorsReforgeJewelleryModTier', 'tier_upgrade', 'jewellery', 'sanguar'],
    ['Metadata/Items/Currency/ConquerorsReforgeJewel', 'forgemark', 'jewel', 'normal'],
    ['Metadata/Items/Currency/ConquerorsReforgeKarui', 'bloodvial', 'any', 'karui'],
    ['Metadata/Items/Currency/ConquerorsReforgeEzomyte', 'bloodvial', 'any', 'ezomyte'],
    ['Metadata/Items/Currency/ConquerorsReforgeMaraketh', 'bloodvial', 'any', 'maraketh'],
    ['Metadata/Items/Currency/ConquerorsReforgeVampireJewellery', 'bloodvial', 'jewellery', 'sevira'],
    ['Metadata/Items/Currency/ConquerorsReforgeVampireJewel', 'bloodvial', 'jewel', 'sevira'],
  ];
  for (const [id, conquerorsKind, conquerorsSlot, tier] of conqDefs) {
    addConsumable(id, { kind: 'conquerors', conquerorsKind, conquerorsSlot, tier });
  }

  addConsumable('Metadata/Items/Currency/CurrencyIncursionDoubleCorrupt', { kind: 'vaal', vaalAction: 'double_corrupt' });
  addConsumable('Metadata/Items/Currency/CurrencyIncursionWeaponOrArmourQualityHigh', { kind: 'vaal', vaalAction: 'quality_armour_high' });
  addConsumable('Metadata/Items/Currency/CurrencyIncursionMartialWeaponQuality', { kind: 'vaal', vaalAction: 'quality_martial' });
  addConsumable('Metadata/Items/Currency/CurrencyIncursionCasterWeaponQuality', { kind: 'vaal', vaalAction: 'quality_caster' });
  addConsumable('Metadata/Items/Currency/CurrencyIncursionJewelleryQuality', { kind: 'vaal', vaalAction: 'quality_jewellery' });
  addConsumable('Metadata/Items/Currency/CurrencyIncursionVaalIncubator', { kind: 'vaal', vaalAction: 'siphoner' });

  for (const e of essences) {
    addConsumable(e.id, { kind: 'essence', essenceTier: e.tier, worksOn: e.worksOn, familyKey: e.familyKey });
  }

  for (const [id, item] of Object.entries(baseItemsRaw)) {
    if (id.startsWith('Metadata/Items/Currency/CurrencyJewelleryQuality') && item.release_state === 'released') {
      addConsumable(id, { kind: 'catalyst', catalystSlot: 'jewellery' });
    }
  }

  const output = {
    version: '1.0.0c',
    league: 'Conquerors of Wraeclast',
    syncedAt: new Date().toISOString(),
    source: 'repoe-fork/poe2',
    weightModelNote:
      'Calibrated PoE 2 1.0 tier-weight model (GGG does not publish raw mod weights in client files; probabilities reflect community tier-rarity curves).',
    itemClasses,
    baseItems: dedupedBaseItems,
    modGroups,
    essences,
    consumables,
  };

  fs.mkdirSync(path.dirname(CRAFTING_DB_PATH), { recursive: true });
  fs.writeFileSync(CRAFTING_DB_PATH, JSON.stringify(output), 'utf8');

  const sizeMb = (fs.statSync(CRAFTING_DB_PATH).size / (1024 * 1024)).toFixed(2);
  console.log(`\nWrote ${CRAFTING_DB_PATH} (${sizeMb} MB):`);
  console.log(`  Item Classes : ${itemClasses.length}`);
  console.log(`  Base Items   : ${dedupedBaseItems.length}`);
  console.log(`  Mod Groups   : ${modGroups.length} (Base: ${modGroups.filter((m) => m.source === 'base').length}, Desecrated: ${modGroups.filter((m) => m.source === 'desecrated').length}, Conquerors: ${modGroups.filter((m) => m.source === 'conquerors').length})`);
  console.log(`  Essences     : ${essences.length}`);
  console.log(`  Consumables  : ${Object.keys(consumables).length}`);
}

main().catch((err) => {
  console.error('Sync failed:', err);
  process.exit(1);
});
