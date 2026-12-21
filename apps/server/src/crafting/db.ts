import fs from 'node:fs';
import path from 'node:path';
import type {
  CraftingBaseItem,
  CraftingDb,
  CraftingItemClass,
  RawModGroup,
} from '@poe2-scanner/shared';
import { REPO_ROOT } from '../config/paths.js';

export interface CraftingDbIndex {
  db: CraftingDb;
  baseById: Map<string, CraftingBaseItem>;
  classById: Map<string, CraftingItemClass>;
  modGroupById: Map<string, RawModGroup>;
}

let cachedIndex: CraftingDbIndex | null = null;

export function resolveCraftingDbPath(): string {
  const envPath = process.env.CRAFTING_DB_PATH?.trim();
  if (envPath) {
    return path.isAbsolute(envPath) ? envPath : path.resolve(REPO_ROOT, envPath);
  }
  return path.resolve(REPO_ROOT, 'data/crafting-db.json');
}

export function loadCraftingDb(forceReload = false): CraftingDbIndex {
  if (cachedIndex && !forceReload) {
    return cachedIndex;
  }

  const dbPath = resolveCraftingDbPath();
  if (!fs.existsSync(dbPath)) {
    throw new Error(
      `Crafting database not found at ${dbPath}. Run "npm run sync:crafting" to generate it from repoe-fork/poe2.`,
    );
  }

  const raw = fs.readFileSync(dbPath, 'utf8');
  const db = JSON.parse(raw) as CraftingDb;

  const baseById = new Map<string, CraftingBaseItem>();
  for (const b of db.baseItems) baseById.set(b.id, b);

  const classById = new Map<string, CraftingItemClass>();
  for (const c of db.itemClasses) classById.set(c.id, c);

  const modGroupById = new Map<string, RawModGroup>();
  for (const mg of db.modGroups) modGroupById.set(mg.id, mg);

  cachedIndex = { db, baseById, classById, modGroupById };
  return cachedIndex;
}
