/**
 * Portable, versioned backup format, validation and non-destructive merge planning.
 * Pure: the Firebase layer supplies existing records and performs the writes.
 * A backup never contains logins, authorisation, credentials, usage data or device preferences.
 */
import { isValidDateKey, isValidTimeZone } from './dates';
import { parseCanonical, parseQuantity } from './rational';
import { LIMITS } from './recipe';
import { itemDocId } from './shopping';
import type { Extra, IngredientRow, ItemState, Meal, RecipeHead, RecipeVersion, Slot } from './types';
import { isKnownUnit } from './units';

export const BACKUP_FORMAT = 'meal-planner-backup';
export const BACKUP_SCHEMA = 1;

export interface BackupFile {
  format: typeof BACKUP_FORMAT;
  schemaVersion: typeof BACKUP_SCHEMA;
  exportedAtMs: number;
  complete: boolean;
  timeZone: string;
  recipes: RecipeHead[];
  recipeVersions: RecipeVersion[];
  favourites: { recipeId: string; favourite: boolean }[];
  meals: Meal[];
  shopItems: ItemState[];
  shopExtras: Extra[];
}

export type Collection = 'recipeVersions' | 'recipes' | 'favourites' | 'meals' | 'shopItems' | 'shopExtras';
export const IMPORT_ORDER: Collection[] = ['recipeVersions', 'recipes', 'favourites', 'meals', 'shopItems', 'shopExtras'];

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const isStr = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max;
const isInt = (v: unknown, min: number, max: number): v is number => Number.isInteger(v) && (v as number) >= min && (v as number) <= max;
const isMs = (v: unknown) => v === null || (typeof v === 'number' && Number.isFinite(v) && v >= 0);

export class BackupError extends Error {}

function fail(path: string, msg: string): never {
  throw new BackupError(`${path}: ${msg}`);
}

function ingredient(x: unknown, p: string): IngredientRow {
  const o = obj(x, p);
  if (!isStr(o.id, 64) || !ID_RE.test(o.id)) fail(p, 'invalid ingredient id');
  if (!isStr(o.name, LIMITS.ingredientNameMax) || !o.name.trim()) fail(p, 'invalid ingredient name');
  if (o.qty === null) {
    if (!isStr(o.text, LIMITS.textAmountMax) || !o.text.trim()) fail(p, 'descriptive amount missing');
    return { id: o.id, name: o.name, qty: null, unit: '', text: o.text };
  }
  if (!isStr(o.qty, LIMITS.qtyMax) || !parseQuantity(o.qty)?.isPositive()) fail(p, 'invalid quantity');
  if (!isStr(o.unit, 20) || !isKnownUnit(o.unit)) fail(p, 'unknown unit');
  return { id: o.id, name: o.name, qty: o.qty, unit: o.unit, text: null };
}

function obj(x: unknown, p: string): Record<string, unknown> {
  if (!x || typeof x !== 'object' || Array.isArray(x)) fail(p, 'expected an object');
  return x as Record<string, unknown>;
}

function arr(x: unknown, p: string, max: number): unknown[] {
  if (!Array.isArray(x)) fail(p, 'expected a list');
  if (x.length > max) fail(p, 'too many entries');
  return x;
}

function version(x: unknown, p: string): RecipeVersion {
  const o = obj(x, p);
  if (!isStr(o.id, 64) || !ID_RE.test(o.id)) fail(p, 'invalid id');
  if (!isStr(o.recipeId, 64) || !ID_RE.test(o.recipeId)) fail(p, 'invalid recipeId');
  if (!isStr(o.name, LIMITS.nameMax) || !o.name.trim()) fail(p, 'invalid name');
  if (!isInt(o.servings, 1, LIMITS.servingsMax)) fail(p, 'invalid servings');
  if (!isInt(o.minutes, 1, LIMITS.minutesMax)) fail(p, 'invalid minutes');
  const ings = arr(o.ingredients, `${p}.ingredients`, LIMITS.ingredientsMax).map((r, i) => ingredient(r, `${p}.ingredients[${i}]`));
  if (!ings.length) fail(p, 'no ingredients');
  const steps = arr(o.steps, `${p}.steps`, LIMITS.stepsMax);
  if (!steps.length || !steps.every((s) => isStr(s, LIMITS.stepMax) && s.trim())) fail(p, 'invalid method');
  if (!isStr(o.createdBy, 128)) fail(p, 'invalid author');
  if (!isMs(o.createdAtMs)) fail(p, 'invalid timestamp');
  return {
    id: o.id, recipeId: o.recipeId, name: o.name, servings: o.servings, minutes: o.minutes,
    ingredients: ings, steps: steps as string[], createdBy: o.createdBy,
    createdAtMs: (o.createdAtMs as number | null) ?? null, schemaVersion: 1,
  };
}

function head(x: unknown, p: string): RecipeHead {
  const o = obj(x, p);
  for (const f of ['id', 'currentVersionId', 'changeId'] as const)
    if (!isStr(o[f], 64) || !ID_RE.test(o[f] as string)) fail(p, `invalid ${f}`);
  if (!isStr(o.name, LIMITS.nameMax) || !isStr(o.nameKey, LIMITS.nameMax) || !isStr(o.search, LIMITS.searchMax)) fail(p, 'invalid text');
  if (!isInt(o.minutes, 1, LIMITS.minutesMax) || !isInt(o.servings, 1, LIMITS.servingsMax) || !isInt(o.ingredientCount, 1, LIMITS.ingredientsMax)) fail(p, 'invalid numbers');
  if (typeof o.deleted !== 'boolean') fail(p, 'invalid deleted flag');
  if (!isMs(o.deletedAtMs) || !isMs(o.updatedAtMs)) fail(p, 'invalid timestamp');
  if (!isStr(o.updatedBy, 128)) fail(p, 'invalid author');
  return {
    id: o.id as string, name: o.name, nameKey: o.nameKey, search: o.search, minutes: o.minutes, servings: o.servings,
    ingredientCount: o.ingredientCount, currentVersionId: o.currentVersionId as string, changeId: o.changeId as string,
    deleted: o.deleted, deletedAtMs: (o.deletedAtMs as number | null) ?? null, updatedBy: o.updatedBy,
    updatedAtMs: (o.updatedAtMs as number | null) ?? null, schemaVersion: 1,
  };
}

function meal(x: unknown, p: string): Meal {
  const o = obj(x, p);
  if (!isStr(o.dateKey, 10) || !isValidDateKey(o.dateKey)) fail(p, 'invalid date');
  if (o.slot !== 'lunch' && o.slot !== 'dinner') fail(p, 'invalid slot');
  if (o.id !== `${o.dateKey}_${o.slot}`) fail(p, 'id does not match date and slot');
  if (!isStr(o.changeId, 64) || !ID_RE.test(o.changeId)) fail(p, 'invalid changeId');
  const cleared = o.recipeId === null;
  if (cleared) {
    if (o.versionId !== null || o.servings !== null) fail(p, 'cleared slot must not reference a recipe');
  } else {
    if (!isStr(o.recipeId, 64) || !ID_RE.test(o.recipeId)) fail(p, 'invalid recipeId');
    if (!isStr(o.versionId, 64) || !ID_RE.test(o.versionId)) fail(p, 'invalid versionId');
    if (!isInt(o.servings, 1, LIMITS.servingsMax)) fail(p, 'invalid servings');
  }
  if (!isStr(o.updatedBy, 128) || !isMs(o.updatedAtMs)) fail(p, 'invalid metadata');
  return {
    id: o.id as string, dateKey: o.dateKey, slot: o.slot as Slot,
    recipeId: (o.recipeId as string | null) ?? null, versionId: (o.versionId as string | null) ?? null,
    servings: (o.servings as number | null) ?? null, changeId: o.changeId, updatedBy: o.updatedBy,
    updatedAtMs: (o.updatedAtMs as number | null) ?? null,
  };
}

const canonOk = (v: unknown, allowNeg: boolean) =>
  v === null || (isStr(v, 64) && parseCanonical(v) !== null && (allowNeg || !parseCanonical(v)!.isNegative()));

function item(x: unknown, p: string): ItemState {
  const o = obj(x, p);
  if (!isStr(o.dateKey, 10) || !isValidDateKey(o.dateKey)) fail(p, 'invalid date');
  if (!isStr(o.key, 260) || !o.key.includes('|')) fail(p, 'invalid key');
  if (o.id !== itemDocId(o.dateKey, o.key)) fail(p, 'id does not match date and key');
  if (!canonOk(o.purchased, false) || !canonOk(o.adjust, true)) fail(p, 'invalid quantity');
  if (typeof o.checked !== 'boolean' || typeof o.excluded !== 'boolean') fail(p, 'invalid flags');
  return { id: o.id as string, dateKey: o.dateKey, key: o.key, purchased: (o.purchased as string | null) ?? null, checked: o.checked, adjust: (o.adjust as string | null) ?? null, excluded: o.excluded };
}

function extra(x: unknown, p: string): Extra {
  const o = obj(x, p);
  if (!isStr(o.id, 64) || !ID_RE.test(o.id)) fail(p, 'invalid id');
  if (!isStr(o.dateKey, 10) || !isValidDateKey(o.dateKey)) fail(p, 'invalid date');
  if (!isStr(o.name, LIMITS.ingredientNameMax) || !o.name.trim()) fail(p, 'invalid name');
  if (o.qty !== null && !(isStr(o.qty, LIMITS.qtyMax) && parseQuantity(o.qty)?.isPositive())) fail(p, 'invalid quantity');
  if (!isStr(o.unit, 20) || !isKnownUnit(o.unit)) fail(p, 'invalid unit');
  if (o.text !== null && !isStr(o.text, LIMITS.textAmountMax)) fail(p, 'invalid amount text');
  if (typeof o.purchased !== 'boolean' || typeof o.deleted !== 'boolean' || !isMs(o.createdAtMs)) fail(p, 'invalid flags');
  return { id: o.id, dateKey: o.dateKey, name: o.name, qty: (o.qty as string | null) ?? null, unit: o.unit, text: (o.text as string | null) ?? null, purchased: o.purchased, deleted: o.deleted, createdAtMs: (o.createdAtMs as number | null) ?? null };
}

const MAX_RECORDS = 500_000;

/** Validates schema, bounds and references. Throws BackupError with a readable path. */
export function parseBackup(text: string): BackupFile {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new BackupError('This file is not valid JSON.');
  }
  const o = obj(raw, 'backup');
  if (o.format !== BACKUP_FORMAT) fail('backup', 'not a Meal Planner backup');
  if (o.schemaVersion !== BACKUP_SCHEMA) fail('backup', `unsupported schema version ${String(o.schemaVersion)}`);
  if (typeof o.exportedAtMs !== 'number' || typeof o.complete !== 'boolean') fail('backup', 'missing metadata');
  if (!isStr(o.timeZone, 64) || !isValidTimeZone(o.timeZone)) fail('backup', 'invalid time zone');
  const b: BackupFile = {
    format: BACKUP_FORMAT,
    schemaVersion: BACKUP_SCHEMA,
    exportedAtMs: o.exportedAtMs,
    complete: o.complete,
    timeZone: o.timeZone,
    recipeVersions: arr(o.recipeVersions, 'recipeVersions', MAX_RECORDS).map((x, i) => version(x, `recipeVersions[${i}]`)),
    recipes: arr(o.recipes, 'recipes', MAX_RECORDS).map((x, i) => head(x, `recipes[${i}]`)),
    favourites: arr(o.favourites, 'favourites', MAX_RECORDS).map((x, i) => {
      const f = obj(x, `favourites[${i}]`);
      if (!isStr(f.recipeId, 64) || !ID_RE.test(f.recipeId) || typeof f.favourite !== 'boolean') fail(`favourites[${i}]`, 'invalid favourite');
      return { recipeId: f.recipeId, favourite: f.favourite };
    }),
    meals: arr(o.meals, 'meals', MAX_RECORDS).map((x, i) => meal(x, `meals[${i}]`)),
    shopItems: arr(o.shopItems, 'shopItems', MAX_RECORDS).map((x, i) => item(x, `shopItems[${i}]`)),
    shopExtras: arr(o.shopExtras, 'shopExtras', MAX_RECORDS).map((x, i) => extra(x, `shopExtras[${i}]`)),
  };
  // References and uniqueness.
  const versions = new Map<string, RecipeVersion>();
  for (const v of b.recipeVersions) {
    if (versions.has(v.id)) fail('recipeVersions', `duplicate id ${v.id}`);
    versions.set(v.id, v);
  }
  const heads = new Set<string>();
  for (const h of b.recipes) {
    if (heads.has(h.id)) fail('recipes', `duplicate id ${h.id}`);
    heads.add(h.id);
    const v = versions.get(h.currentVersionId);
    if (!v || v.recipeId !== h.id) fail(`recipes ${h.id}`, 'current version missing from backup');
  }
  for (const v of b.recipeVersions) if (!heads.has(v.recipeId)) fail(`recipeVersions ${v.id}`, 'recipe missing from backup');
  const favs = new Set<string>();
  for (const f of b.favourites) {
    // A favourite is one document per recipe: a duplicate (even with the same value) is ambiguous.
    if (favs.has(f.recipeId)) fail('favourites', `duplicate id ${f.recipeId}`);
    favs.add(f.recipeId);
    if (!heads.has(f.recipeId)) fail(`favourites ${f.recipeId}`, 'recipe missing from backup');
  }
  const mealIds = new Set<string>();
  for (const m of b.meals) {
    if (mealIds.has(m.id)) fail('meals', `duplicate id ${m.id}`);
    mealIds.add(m.id);
    if (m.versionId) {
      const v = versions.get(m.versionId);
      if (!v || v.recipeId !== m.recipeId) fail(`meals ${m.id}`, 'pinned version missing from backup');
    }
  }
  const dupCheck = (list: { id: string }[], name: string) => {
    const s = new Set<string>();
    for (const x of list) {
      if (s.has(x.id)) fail(name, `duplicate id ${x.id}`);
      s.add(x.id);
    }
  };
  dupCheck(b.shopItems, 'shopItems');
  dupCheck(b.shopExtras, 'shopExtras');
  return b;
}

export interface ImportOp {
  collection: Collection;
  id: string;
  data: Record<string, unknown>;
}

export interface ImportConflict {
  collection: Collection;
  id: string;
  reason: string;
}

export interface ImportPlan {
  ops: ImportOp[];
  skipped: number;
  conflicts: ImportConflict[];
  counts: Record<Collection, { add: number; skip: number; conflict: number }>;
}

/** Existing records looked up by the Firebase layer; values are the comparable fields. */
export type Existing = Record<Collection, Map<string, Record<string, unknown>>>;

export function comparable(c: Collection, r: Record<string, unknown>): string {
  switch (c) {
    case 'recipeVersions':
      return JSON.stringify([r.recipeId, r.name, r.servings, r.minutes, r.ingredients, r.steps]);
    case 'recipes':
    case 'meals':
      return String(r.changeId);
    case 'favourites':
      return String(r.favourite);
    case 'shopItems':
      return JSON.stringify([r.purchased ?? null, r.checked ?? false, r.adjust ?? null, r.excluded ?? false]);
    case 'shopExtras':
      return JSON.stringify([r.name, r.qty ?? null, r.unit, r.text ?? null, r.purchased, r.deleted]);
  }
}

/**
 * Non-destructive merge by stable id: add what's missing, skip identical records,
 * report differing ones as conflicts and never overwrite them.
 */
export function planImport(b: BackupFile, existing: Existing): ImportPlan {
  const counts = Object.fromEntries(IMPORT_ORDER.map((c) => [c, { add: 0, skip: 0, conflict: 0 }])) as ImportPlan['counts'];
  const ops: ImportOp[] = [];
  const conflicts: ImportConflict[] = [];
  let skipped = 0;
  const lists: Record<Collection, { id: string; data: Record<string, unknown> }[]> = {
    recipeVersions: b.recipeVersions.map((v) => ({ id: v.id, data: v as unknown as Record<string, unknown> })),
    recipes: b.recipes.map((h) => ({ id: h.id, data: h as unknown as Record<string, unknown> })),
    favourites: b.favourites.map((f) => ({ id: f.recipeId, data: f as unknown as Record<string, unknown> })),
    meals: b.meals.map((m) => ({ id: m.id, data: m as unknown as Record<string, unknown> })),
    shopItems: b.shopItems.map((i) => ({ id: i.id, data: i as unknown as Record<string, unknown> })),
    shopExtras: b.shopExtras.map((e) => ({ id: e.id, data: e as unknown as Record<string, unknown> })),
  };
  for (const c of IMPORT_ORDER) {
    for (const rec of lists[c]) {
      const cur = existing[c].get(rec.id);
      const kind = classifyRecord(c, rec.data, cur);
      if (kind === 'add') {
        ops.push({ collection: c, id: rec.id, data: rec.data });
        counts[c].add++;
      } else if (kind === 'skip') {
        skipped++;
        counts[c].skip++;
      } else {
        conflicts.push({ collection: c, id: rec.id, reason: 'A different version already exists; kept the current one.' });
        counts[c].conflict++;
      }
    }
  }
  return { ops, skipped, conflicts, counts };
}

/** Classifies one backup record against the current record (if any). */
export function classifyRecord(c: Collection, rec: Record<string, unknown>, cur: Record<string, unknown> | undefined): 'add' | 'skip' | 'conflict' {
  if (!cur) return 'add';
  return comparable(c, cur) === comparable(c, rec) ? 'skip' : 'conflict';
}

/** Flattens a validated backup into records in safe write order (versions before heads and meals). */
export function flattenBackup(b: BackupFile): { collection: Collection; id: string; data: Record<string, unknown> }[] {
  const out: { collection: Collection; id: string; data: Record<string, unknown> }[] = [];
  const push = (collection: Collection, list: object[]) => {
    for (const x of list) {
      const r = x as Record<string, unknown>;
      out.push({ collection, id: String(collection === 'favourites' ? r.recipeId : r.id), data: r });
    }
  };
  push('recipeVersions', b.recipeVersions);
  push('recipes', b.recipes);
  push('favourites', b.favourites);
  push('meals', b.meals);
  push('shopItems', b.shopItems);
  push('shopExtras', b.shopExtras);
  return out;
}

/** Simple stable fingerprint for resumable-import checkpoints. */
export function fingerprint(text: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ c, 0x5bd1e995) >>> 0;
  }
  return `${text.length.toString(36)}-${h1.toString(36)}-${h2.toString(36)}`;
}
