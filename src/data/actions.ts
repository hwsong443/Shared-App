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
  return () => {
    restoreRecipe(store, deletedHead);
  };
}

export function restoreRecipe(store: HouseholdStore, head: RecipeHead): Undo {
  const { ops, changeId } = headDeleteOps(store, head, false);
  store.commit({ kind: 'recipe', label: `Restore “${head.name}”`, ops, target: { path: path.recipe(head.id), changeId, baseChangeId: head.changeId } });
  const restored = { ...head, deleted: false, deletedAtMs: null, changeId };
  store.overlayHead(restored);
  return () => {
    deleteRecipe(store, restored);
  };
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

/** Outcome of tapping Undo: done, refused because a cell changed since, or already used. */
export type UndoResult = { kind: 'done' } | { kind: 'refused'; message: string; dateKey: string } | { kind: 'already' };
export type Undo = () => UndoResult | void;

export interface CellRef {
  dateKey: string;
  slot: Slot;
}

/** A cell's state by value. `changeId` null means no document exists (logically empty). */
export interface CellSnapshot extends CellRef {
  choice: MealChoice | null;
  changeId: string | null;
}

interface CellWrite extends CellRef {
  choice: MealChoice | null;
  /** The revision this write is based on; the rules reject it if the cell has changed. */
  expected: string | null;
}

export function choiceOf(m: Meal | undefined): MealChoice | null {
  return m?.recipeId && m.versionId && m.servings ? { recipeId: m.recipeId, versionId: m.versionId, servings: m.servings } : null;
}

export function snapshotCell(store: HouseholdStore, cell: CellRef): CellSnapshot {
  const m = store.meals.get(mealId(cell.dateKey, cell.slot));
  return { ...cell, choice: choiceOf(m), changeId: m?.changeId ?? null };
}

const cellLabel = (c: CellRef) => `${c.dateKey} ${c.slot}`;

/**
 * Writes one or more cells in ONE batch, each with a fresh change ID and its own expected
 * base revision, so either every cell changes or none does (also when replayed offline).
 * Cleared cells keep a tombstone (recipeId null) so later writes stay conditional.
 */
function writeCells(store: HouseholdStore, writes: CellWrite[], label: string, recovery: Record<string, unknown>): Record<string, string> {
  const produced: Record<string, string> = {};
  const ops: WriteOp[] = [];
  const targets: { path: string; changeId: string; baseChangeId: string | null }[] = [];
  const optimistic: Meal[] = [];
  for (const w of writes) {
    const id = mealId(w.dateKey, w.slot);
    const changeId = newId();
    produced[id] = changeId;
    const data = {
      id,
      dateKey: w.dateKey,
      slot: w.slot,
      recipeId: w.choice?.recipeId ?? null,
      versionId: w.choice?.versionId ?? null,
      servings: w.choice?.servings ?? null,
      changeId,
      baseChangeId: w.expected,
      updatedBy: store.uid,
      schemaVersion: SCHEMA_VERSION,
    };
    ops.push({ path: path.meal(id), data, merge: false, stamp: ['updatedAt'] });
    targets.push({ path: path.meal(id), changeId, baseChangeId: w.expected });
    optimistic.push({ id, dateKey: w.dateKey, slot: w.slot, recipeId: data.recipeId, versionId: data.versionId, servings: data.servings, changeId, updatedBy: store.uid, updatedAtMs: Date.now() });
  }
  store.commit({ kind: 'meal', label, ops, target: targets[targets.length - 1], targets, recovery: { ...recovery, produced } });
  for (const m of optimistic) store.meals.set(m.id, m);
  store.bump();
  return produced;
}

/**
 * Builds a one-shot Undo that restores every cell to its original value, conditional on each
 * cell still holding exactly the revision our operation produced. A newer remote edit is never
 * overwritten: the Undo is refused locally if we already know, and rejected by the rules otherwise.
 */
function makeUndo(store: HouseholdStore, label: string, before: CellSnapshot[], produced: Record<string, string>): Undo {
  let used = false;
  return () => {
    if (used) return { kind: 'already' };
    used = true;
    for (const b of before) {
      const id = mealId(b.dateKey, b.slot);
      const cur = store.meals.get(id);
      if (cur && cur.changeId !== produced[id]) {
        return { kind: 'refused', message: `Not undone: ${cellLabel(b)} was changed on the other phone. Check the plan.`, dateKey: b.dateKey };
      }
    }
    writeCells(
      store,
      before.map((b) => ({ dateKey: b.dateKey, slot: b.slot, choice: b.choice, expected: produced[mealId(b.dateKey, b.slot)] ?? null })),
      `Undo: ${label}`,
      { type: 'undo', cells: before },
    );
    return { kind: 'done' };
  };
}

/**
 * Sets (or clears, with null) one slot based on the revision the user saw (`expected`,
 * defaulting to the locally known one). Used for add, replace, servings, latest version and remove.
 */
export function setMeal(store: HouseholdStore, dateKey: string, slot: Slot, choice: MealChoice | null, label: string, expected?: string | null): Undo {
  const before = snapshotCell(store, { dateKey, slot });
  const base = expected === undefined ? before.changeId : expected;
  const produced = writeCells(store, [{ dateKey, slot, choice, expected: base }], label, { type: 'set', dateKey, slot, choice, before });
  return makeUndo(store, label, [{ ...before, changeId: base }], produced);
}

/** True if the local copy of the cell still has the revision the user reviewed. */
export function stillReviewed(store: HouseholdStore, reviewed: CellSnapshot): boolean {
  return (store.meals.get(mealId(reviewed.dateKey, reviewed.slot))?.changeId ?? null) === reviewed.changeId;
}

/**
 * B4: applies a decision the user made while looking at `reviewed`. The write is conditional on
 * exactly that revision (also when replayed offline), and Undo restores exactly that state.
 * Refused locally if the cell already changed; never retried against a newer revision.
 */
export function setMealReviewed(store: HouseholdStore, reviewed: CellSnapshot, choice: MealChoice | null, label: string): Undo | null {
  if (!stillReviewed(store, reviewed)) return null;
  const produced = writeCells(store, [{ dateKey: reviewed.dateKey, slot: reviewed.slot, choice, expected: reviewed.changeId }], label, {
    type: 'set',
    dateKey: reviewed.dateKey,
    slot: reviewed.slot,
    choice,
    before: reviewed,
  });
  return makeUndo(store, label, [reviewed], produced);
}

export interface MoveTarget extends CellRef {
  /** The destination exactly as resolved and shown to the user. */
  changeId: string | null;
  choice: MealChoice | null;
}

/**
 * Moves a meal atomically: the source is cleared and the destination set in one batch, each
 * conditional on the revision the user saw. Purchases and manual extras stay on their dates.
 */
export function moveMeal(store: HouseholdStore, from: Meal | CellSnapshot, to: MoveTarget): Undo {
  const choice = 'choice' in from ? from.choice : choiceOf(from);
  if (!choice) return () => ({ kind: 'already' });
  if (from.dateKey === to.dateKey && from.slot === to.slot) return () => ({ kind: 'already' });
  const source: CellSnapshot = { dateKey: from.dateKey, slot: from.slot, choice, changeId: from.changeId };
  const dest: CellSnapshot = { dateKey: to.dateKey, slot: to.slot, choice: to.choice, changeId: to.changeId };
  const produced = writeCells(
    store,
    [
      { dateKey: source.dateKey, slot: source.slot, choice: null, expected: source.changeId },
      { dateKey: dest.dateKey, slot: dest.slot, choice, expected: dest.changeId },
    ],
    'Move meal',
    { type: 'move', source, dest, choice },
  );
  return makeUndo(store, 'Move meal', [source, dest], produced);
}

// ---------- shopping ----------

/**
 * Per-day state for a generated row. The optimistic in-memory view is the complete row; the remote
 * write is a SPARSE patch with only the fields the user changed (plus identity and author), so two
 * phones editing different fields of a brand-new row both survive, whichever arrives first.
 * Absent fields read as defaults (purchased/adjust null, checked/excluded false). Explicit resets
 * (null/false) are always sent.
 */
function itemOp(store: HouseholdStore, dateKey: string, key: string, patch: Record<string, unknown>): WriteOp {
  const id = itemDocId(dateKey, key);
  const existing = store.items.get(id);
  const view = {
    id,
    dateKey,
    key,
    purchased: existing?.purchased ?? null,
    checked: existing?.checked ?? false,
    adjust: existing?.adjust ?? null,
    excluded: existing?.excluded ?? false,
    ...patch,
  };
  store.setItem({ id, dateKey, key, purchased: view.purchased as string | null, checked: view.checked as boolean, adjust: view.adjust as string | null, excluded: view.excluded as boolean });
  return { path: path.item(id), data: { id, dateKey, key, ...patch, updatedBy: store.uid }, merge: true, stamp: ['updatedAt'] };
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
  store.setExtra({ id, dateKey, ...fields, purchased: false, deleted: false, createdAtMs: Date.now() });
  store.commit({ kind: 'other', label: `Add ${fields.name}`, ops: [{ path: path.extra(id), data, merge: false, stamp: ['createdAt', 'updatedAt'] }] });
  return id;
}

export function updateExtra(store: HouseholdStore, extra: Extra, patch: Partial<Pick<Extra, 'name' | 'qty' | 'unit' | 'text' | 'purchased' | 'deleted'>>, label: string): void {
  store.setExtra({ ...extra, ...patch });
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
