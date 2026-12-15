/**
 * All user-initiated writes. Each produces explicit desired values for independent
 * small documents, so unrelated simultaneous edits survive and the same tick from
 * both phones can never double a purchase.
 */
import { headFieldsFromVersion, newId, versionFromDraft, type RecipeDraft } from '../domain/recipe';
import { itemDocId, tickPatch, type GeneratedRow } from '../domain/shopping';
import type { Extra, Meal, RecipeHead, Slot } from '../domain/types';
import { SCHEMA_VERSION } from '../domain/types';
import type { WriteOp } from './journal';
import { HOUSEHOLD, mealId } from './paths';
import type { HouseholdStore } from './store';

const P = `households/${HOUSEHOLD}`;
const path = {
  recipe: (id: string) => `${P}/recipes/${id}`,
  version: (id: string) => `${P}/recipeVersions/${id}`,
  favourite: (id: string) => `${P}/favourites/${id}`,
  meal: (id: string) => `${P}/meals/${id}`,
  item: (id: string) => `${P}/shopItems/${id}`,
  extra: (id: string) => `${P}/shopExtras/${id}`,
  household: () => P,
};

export type Undo = () => void;

// ---------- recipes ----------

export interface SaveResult {
  recipeId: string;
  versionId: string;
  journalId: string;
}

/**
 * Saves a whole recipe version and its head atomically (one batch).
 * `base` is the head the edit started from (null for a new recipe); the rules reject
 * the batch if the head changed meanwhile, even when replayed after being offline.
 */
export function saveRecipe(store: HouseholdStore, draft: RecipeDraft, base: RecipeHead | null, opts: { asCopy?: boolean } = {}): SaveResult {
  const recipeId = base && !opts.asCopy ? base.id : newId();
  const versionId = newId();
  const changeId = newId();
  const v = versionFromDraft(draft, { versionId, recipeId, uid: store.uid });
  const head = {
    id: recipeId,
    ...headFieldsFromVersion(v),
    changeId,
    baseChangeId: base && !opts.asCopy ? base.changeId : null,
    deleted: false,
    deletedAt: null,
    updatedBy: store.uid,
    schemaVersion: SCHEMA_VERSION,
  };
  const ops: WriteOp[] = [
    { path: path.version(versionId), data: { ...v }, merge: false, stamp: ['createdAt'] },
    {
      path: path.recipe(recipeId),
      data: head,
      merge: false,
      stamp: base && !opts.asCopy ? ['updatedAt'] : ['updatedAt', 'createdAt'],
    },
  ];
  if (base && !opts.asCopy) {
    // Keep the original creation time: rules forbid changing it.
    ops[1]!.merge = true;
  }
  const journalId = store.commit({
    kind: 'recipe',
    label: `Save “${v.name}”`,
    ops,
    target: { path: path.recipe(recipeId), changeId, baseChangeId: head.baseChangeId },
    recovery: { draft, recipeId, versionId, baseChangeId: head.baseChangeId },
  });
  store.versions.set(versionId, { ...v, createdAtMs: Date.now() });
  store.overlayHead({
    ...head,
    deletedAtMs: null,
    updatedAtMs: Date.now(),
  });
  return { recipeId, versionId, journalId };
}

function headDeleteOps(store: HouseholdStore, head: RecipeHead, deleted: boolean): { ops: WriteOp[]; changeId: string } {
  const changeId = newId();
  const data: Record<string, unknown> = {
    id: head.id,
    changeId,
    baseChangeId: head.changeId,
    deleted,
    deletedAt: null,
    updatedBy: store.uid,
  };
  return { ops: [{ path: path.recipe(head.id), data, merge: true, stamp: deleted ? ['updatedAt', 'deletedAt'] : ['updatedAt'] }], changeId };
}

/** Soft delete into Recently Deleted. Scheduled meals keep their pinned versions. */
export function deleteRecipe(store: HouseholdStore, head: RecipeHead): Undo {
  const { ops, changeId } = headDeleteOps(store, head, true);
  store.commit({ kind: 'recipe', label: `Delete “${head.name}”`, ops, target: { path: path.recipe(head.id), changeId, baseChangeId: head.changeId } });
  const deletedHead = { ...head, deleted: true, deletedAtMs: Date.now(), changeId };
  store.overlayHead(deletedHead);
  return () => restoreRecipe(store, deletedHead);
}

export function restoreRecipe(store: HouseholdStore, head: RecipeHead): Undo {
  const { ops, changeId } = headDeleteOps(store, head, false);
  store.commit({ kind: 'recipe', label: `Restore “${head.name}”`, ops, target: { path: path.recipe(head.id), changeId, baseChangeId: head.changeId } });
  const restored = { ...head, deleted: false, deletedAtMs: null, changeId };
  store.overlayHead(restored);
  return () => deleteRecipe(store, restored);
}

export function setFavourite(store: HouseholdStore, recipeId: string, favourite: boolean): void {
  store.favourites.set(recipeId, favourite);
  store.commit({
    kind: 'other',
    label: favourite ? 'Add favourite' : 'Remove favourite',
    ops: [{ path: path.favourite(recipeId), data: { recipeId, favourite, updatedBy: store.uid }, merge: false, stamp: ['updatedAt'] }],
  });
}

// ---------- meals ----------

export interface MealChoice {
  recipeId: string;
  versionId: string;
  servings: number;
}

function mealOp(store: HouseholdStore, dateKey: string, slot: Slot, choice: MealChoice | null, base: Meal | undefined) {
  const id = mealId(dateKey, slot);
  const changeId = newId();
  const data = {
    id,
    dateKey,
    slot,
    recipeId: choice?.recipeId ?? null,
    versionId: choice?.versionId ?? null,
    servings: choice?.servings ?? null,
    changeId,
    baseChangeId: base?.changeId ?? null,
    updatedBy: store.uid,
    schemaVersion: SCHEMA_VERSION,
  };
  const op: WriteOp = { path: path.meal(id), data, merge: false, stamp: ['updatedAt'] };
  const meal: Meal = { id, dateKey, slot, recipeId: data.recipeId, versionId: data.versionId, servings: data.servings, changeId, updatedBy: store.uid, updatedAtMs: Date.now() };
  return { op, meal, changeId, baseChangeId: data.baseChangeId };
}

/** Sets (or clears, with null) one slot. Returns an Undo that restores the previous state. */
export function setMeal(store: HouseholdStore, dateKey: string, slot: Slot, choice: MealChoice | null, label: string): Undo {
  const base = store.meals.get(mealId(dateKey, slot));
  const { op, meal, changeId, baseChangeId } = mealOp(store, dateKey, slot, choice, base);
  store.commit({ kind: 'meal', label, ops: [op], target: { path: op.path, changeId, baseChangeId }, recovery: { dateKey, slot, choice } });
  store.meals.set(meal.id, meal);
  store.bump();
  const previous: MealChoice | null = base?.recipeId && base.versionId && base.servings ? { recipeId: base.recipeId, versionId: base.versionId, servings: base.servings } : null;
  return () => setMeal(store, dateKey, slot, previous, `Undo: ${label}`);
}

/**
 * Moves a meal to another date/slot atomically: both halves in one batch, each checked
 * against its own change token, so a move can never half-apply or duplicate.
 */
export function moveMeal(store: HouseholdStore, from: Meal, toDate: string, toSlot: Slot): Undo {
  if (!from.recipeId || !from.versionId || !from.servings) return () => {};
  const target = store.meals.get(mealId(toDate, toSlot));
  const choice = { recipeId: from.recipeId, versionId: from.versionId, servings: from.servings };
  const a = mealOp(store, from.dateKey, from.slot, null, from);
  const b = mealOp(store, toDate, toSlot, choice, target);
  store.commit({
    kind: 'meal',
    label: 'Move meal',
    ops: [a.op, b.op],
    target: { path: b.op.path, changeId: b.changeId, baseChangeId: b.baseChangeId },
    recovery: { dateKey: toDate, slot: toSlot, choice },
  });
  store.meals.set(a.meal.id, a.meal);
  store.meals.set(b.meal.id, b.meal);
  store.bump();
  return () => {
    const moved = store.meals.get(b.meal.id);
    if (moved) moveMeal(store, moved, from.dateKey, from.slot);
  };
}

// ---------- shopping ----------

function itemOp(store: HouseholdStore, dateKey: string, key: string, patch: Record<string, unknown>): WriteOp {
  const id = itemDocId(dateKey, key);
  const existing = store.items.get(id);
  // Full desired document (independent row); fields not in the patch keep their current value.
  const data = {
    id,
    dateKey,
    key,
    purchased: existing?.purchased ?? null,
    checked: existing?.checked ?? false,
    adjust: existing?.adjust ?? null,
    excluded: existing?.excluded ?? false,
    ...patch,
    updatedBy: store.uid,
  };
  store.items.set(id, { id, dateKey, key, purchased: data.purchased as string | null, checked: data.checked as boolean, adjust: data.adjust as string | null, excluded: data.excluded as boolean });
  // merge:true writes only the explicit fields we set; the other phone's concurrent change to a
  // different field of the same row survives.
  const fields: Record<string, unknown> = { id, dateKey, key, ...patch, updatedBy: store.uid };
  if (!existing) Object.assign(fields, { purchased: data.purchased, checked: data.checked, adjust: data.adjust, excluded: data.excluded });
  return { path: path.item(id), data: fields, merge: true, stamp: ['updatedAt'] };
}

export function setItemState(store: HouseholdStore, dateKey: string, key: string, patch: Record<string, unknown>, label: string): void {
  store.commit({ kind: 'other', label, ops: [itemOp(store, dateKey, key, patch)] });
  store.bump();
}

export function tickRow(store: HouseholdStore, dateKey: string, row: GeneratedRow, tick: boolean): void {
  setItemState(store, dateKey, row.key, tickPatch(row, tick), tick ? `Bought ${row.label}` : `Unticked ${row.label}`);
}

export function excludeRow(store: HouseholdStore, dateKey: string, row: GeneratedRow): Undo {
  setItemState(store, dateKey, row.key, { excluded: true }, `Removed ${row.label}`);
  return () => setItemState(store, dateKey, row.key, { excluded: false }, `Restored ${row.label}`);
}

export function addExtra(store: HouseholdStore, dateKey: string, fields: Pick<Extra, 'name' | 'qty' | 'unit' | 'text'>): string {
  const id = newId();
  const data = { id, dateKey, ...fields, purchased: false, deleted: false, createdBy: store.uid, updatedBy: store.uid };
  store.extras.set(id, { id, dateKey, ...fields, purchased: false, deleted: false, createdAtMs: Date.now() });
  store.commit({ kind: 'other', label: `Add ${fields.name}`, ops: [{ path: path.extra(id), data, merge: false, stamp: ['createdAt', 'updatedAt'] }] });
  return id;
}

export function updateExtra(store: HouseholdStore, extra: Extra, patch: Partial<Pick<Extra, 'name' | 'qty' | 'unit' | 'text' | 'purchased' | 'deleted'>>, label: string): void {
  store.extras.set(extra.id, { ...extra, ...patch });
  store.commit({
    kind: 'other',
    label,
    ops: [{ path: path.extra(extra.id), data: { id: extra.id, dateKey: extra.dateKey, ...patch, updatedBy: store.uid }, merge: true, stamp: ['updatedAt'] }],
  });
  store.bump();
}

export function deleteExtra(store: HouseholdStore, extra: Extra): Undo {
  updateExtra(store, extra, { deleted: true }, `Removed ${extra.name}`);
  // Undo flips only the deleted flag, so edits from the other phone are preserved.
  return () => {
    const cur = store.extras.get(extra.id) ?? extra;
    updateExtra(store, cur, { deleted: false }, `Restored ${extra.name}`);
  };
}

export function setTimeZone(store: HouseholdStore, timeZone: string): void {
  store.commit({ kind: 'other', label: 'Change time zone', ops: [{ path: path.household(), data: { timeZone, updatedBy: store.uid }, merge: true, stamp: ['updatedAt'] }] });
}
