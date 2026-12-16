import { parseQuantity } from './rational';
import type { IngredientRow, RecipeHead, RecipeVersion } from './types';
import { SCHEMA_VERSION } from './types';
import { isKnownUnit, normaliseName, tidyLabel } from './units';

export const LIMITS = {
  nameMax: 200,
  ingredientNameMax: 200,
  textAmountMax: 60,
  qtyMax: 24,
  stepMax: 4000,
  ingredientsMax: 100,
  stepsMax: 60,
  servingsMax: 100,
  minutesMax: 10_080,
  searchMax: 1500,
} as const;

export interface RecipeDraft {
  name: string;
  servings: number;
  minutes: string;
  ingredients: IngredientRow[];
  steps: { id: string; text: string }[];
}

export type DraftErrors = Partial<{
  name: string;
  servings: string;
  minutes: string;
  ingredients: string;
  steps: string;
}> & { rows?: Record<string, string>; stepRows?: Record<string, string> };

/** Generates an opaque, URL-safe id. */
export function newId(): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(36).padStart(2, '0')).join('').slice(0, 20);
}

export function emptyDraft(): RecipeDraft {
  return {
    name: '',
    servings: 2,
    minutes: '',
    ingredients: [{ id: newId(), name: '', qty: '', unit: 'g', text: null }],
    steps: [{ id: newId(), text: '' }],
  };
}

export function draftFromVersion(v: RecipeVersion): RecipeDraft {
  return {
    name: v.name,
    servings: v.servings,
    minutes: String(v.minutes),
    ingredients: v.ingredients.map((r) => ({ ...r })),
    steps: v.steps.map((text) => ({ id: newId(), text })),
  };
}

function isBlankRow(r: IngredientRow): boolean {
  return !r.name.trim() && !(r.qty ?? '').trim() && !(r.text ?? '').trim();
}

/** Validates a draft. Blank trailing rows are ignored rather than reported. */
export function validateDraft(d: RecipeDraft): DraftErrors {
  const e: DraftErrors = {};
  const name = tidyLabel(d.name);
  if (!name) e.name = 'Enter a recipe name.';
  else if (name.length > LIMITS.nameMax) e.name = `Keep the name under ${LIMITS.nameMax} characters.`;

  if (!Number.isInteger(d.servings) || d.servings < 1 || d.servings > LIMITS.servingsMax)
    e.servings = `Servings must be a whole number from 1 to ${LIMITS.servingsMax}.`;

  const mins = d.minutes.trim();
  if (!/^\d+$/.test(mins) || Number(mins) < 1 || Number(mins) > LIMITS.minutesMax)
    e.minutes = 'Enter the total time in whole minutes.';

  const rows: Record<string, string> = {};
  const used = d.ingredients.filter((r) => !isBlankRow(r));
  for (const r of used) {
    if (!tidyLabel(r.name)) rows[r.id] = 'Name this ingredient.';
    else if (r.name.length > LIMITS.ingredientNameMax) rows[r.id] = 'Ingredient name is too long.';
    else if (r.text !== null) {
      if (!r.text.trim()) rows[r.id] = 'Describe the amount, e.g. “to taste”.';
      else if (r.text.length > LIMITS.textAmountMax) rows[r.id] = 'Amount description is too long.';
    } else {
      const q = parseQuantity(r.qty ?? '');
      if (!q || !q.isPositive()) rows[r.id] = 'Enter a quantity like 160, 0.5 or 1/2 — or choose “to taste”.';
      else if ((r.qty ?? '').length > LIMITS.qtyMax) rows[r.id] = 'Quantity is too long.';
      else if (!isKnownUnit(r.unit)) rows[r.id] = 'Choose a unit.';
    }
  }
  if (Object.keys(rows).length) e.rows = rows;
  if (used.length === 0) e.ingredients = 'Add at least one ingredient.';
  else if (used.length > LIMITS.ingredientsMax) e.ingredients = `Up to ${LIMITS.ingredientsMax} ingredients.`;

  const steps = d.steps.filter((s) => s.text.trim());
  const stepRows: Record<string, string> = {};
  for (const s of steps) if (s.text.length > LIMITS.stepMax) stepRows[s.id] = 'This step is too long.';
  if (Object.keys(stepRows).length) e.stepRows = stepRows;
  if (steps.length === 0) e.steps = 'Add at least one method step.';
  else if (steps.length > LIMITS.stepsMax) e.steps = `Up to ${LIMITS.stepsMax} steps.`;
  return e;
}

export function hasErrors(e: DraftErrors): boolean {
  return Object.keys(e).length > 0;
}

/** Builds the immutable version content from a valid draft. */
export function versionFromDraft(
  d: RecipeDraft,
  ids: { versionId: string; recipeId: string; uid: string },
): Omit<RecipeVersion, 'createdAtMs'> {
  return {
    id: ids.versionId,
    recipeId: ids.recipeId,
    name: tidyLabel(d.name),
    servings: d.servings,
    minutes: Number(d.minutes.trim()),
    ingredients: d.ingredients
      .filter((r) => !isBlankRow(r))
      .map((r) => ({
        id: r.id,
        name: tidyLabel(r.name),
        qty: r.text !== null ? null : (r.qty ?? '').trim(),
        unit: r.text !== null ? '' : r.unit,
        text: r.text !== null ? r.text.trim() : null,
      })),
    steps: d.steps.map((s) => s.text.trim()).filter(Boolean),
    createdBy: ids.uid,
    schemaVersion: SCHEMA_VERSION,
  };
}

export function searchText(v: Pick<RecipeVersion, 'name' | 'ingredients'>): string {
  const parts = [normaliseName(v.name), ...v.ingredients.map((i) => normaliseName(i.name))];
  return parts.join(' · ').slice(0, LIMITS.searchMax);
}

export function headFieldsFromVersion(v: Omit<RecipeVersion, 'createdAtMs'>) {
  return {
    name: v.name,
    nameKey: normaliseName(v.name),
    search: searchText(v),
    minutes: v.minutes,
    servings: v.servings,
    ingredientCount: v.ingredients.length,
    currentVersionId: v.id,
  };
}

/** Alphabetical, case-insensitive, stable on id. */
export function sortHeads<T extends Pick<RecipeHead, 'nameKey' | 'id'>>(heads: T[]): T[] {
  return [...heads].sort((a, b) => a.nameKey.localeCompare(b.nameKey, 'en-GB') || a.id.localeCompare(b.id));
}

/**
 * Prepares a search once per query (normalised and split outside the row loop).
 * Every term must appear as a substring of the stored `search` text.
 */
export function prepareSearch(query: string): ((head: Pick<RecipeHead, 'search'>) => boolean) | null {
  const q = normaliseName(query);
  if (!q) return null;
  const terms = q.split(' ');
  return (head) => {
    for (const t of terms) if (!head.search.includes(t)) return false;
    return true;
  };
}

export function matchesSearch(head: Pick<RecipeHead, 'search'>, query: string): boolean {
  const p = prepareSearch(query);
  return p ? p(head) : true;
}

/** Shared list filter for Recipes and the Picker: keeps the given (sorted) order; empty query returns the input. */
export function filterHeads<T extends Pick<RecipeHead, 'search'>>(heads: T[], query: string): T[] {
  const p = prepareSearch(query);
  return p ? heads.filter(p) : heads;
}

export function draftsEqual(a: RecipeDraft, b: RecipeDraft): boolean {
  const strip = (d: RecipeDraft) => ({
    name: d.name,
    servings: d.servings,
    minutes: d.minutes,
    ingredients: d.ingredients.filter((r) => !isBlankRow(r)).map(({ name, qty, unit, text }) => ({ name, qty, unit, text })),
    steps: d.steps.map((s) => s.text).filter((t) => t.trim()),
  });
  return JSON.stringify(strip(a)) === JSON.stringify(strip(b));
}

export function moveItem<T>(list: T[], from: number, to: number): T[] {
  if (to < 0 || to >= list.length || from === to) return list;
  const next = [...list];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item!);
  return next;
}
