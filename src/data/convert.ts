/** Defensive conversion from Firestore data to domain types. Malformed documents are skipped. */
import type { DocumentData, Timestamp } from 'firebase/firestore';
import type { Extra, IngredientRow, ItemState, Meal, RecipeHead, RecipeVersion } from '../domain/types';

const ms = (v: unknown): number | null => {
  const t = v as Timestamp | null | undefined;
  return t && typeof t.toMillis === 'function' ? t.toMillis() : null;
};
const str = (v: unknown, d = '') => (typeof v === 'string' ? v : d);
const num = (v: unknown, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const strOrNull = (v: unknown) => (typeof v === 'string' ? v : null);

export function toHead(id: string, d: DocumentData): RecipeHead | null {
  if (typeof d.name !== 'string' || typeof d.currentVersionId !== 'string') return null;
  return {
    id,
    name: d.name,
    nameKey: str(d.nameKey, d.name.toLowerCase()),
    search: str(d.search),
    minutes: num(d.minutes),
    servings: num(d.servings, 1),
    ingredientCount: num(d.ingredientCount),
    currentVersionId: d.currentVersionId,
    changeId: str(d.changeId),
    deleted: d.deleted === true,
    deletedAtMs: ms(d.deletedAt),
    updatedBy: str(d.updatedBy),
    updatedAtMs: ms(d.updatedAt),
    schemaVersion: num(d.schemaVersion, 1),
  };
}

export function toVersion(id: string, d: DocumentData): RecipeVersion | null {
  if (typeof d.recipeId !== 'string' || !Array.isArray(d.ingredients) || !Array.isArray(d.steps)) return null;
  return {
    id,
    recipeId: d.recipeId,
    name: str(d.name),
    servings: num(d.servings, 1),
    minutes: num(d.minutes),
    ingredients: (d.ingredients as unknown[]).map((r, i): IngredientRow => {
      const o = (r ?? {}) as Record<string, unknown>;
      return { id: str(o.id, `i${i}`), name: str(o.name), qty: strOrNull(o.qty), unit: str(o.unit), text: strOrNull(o.text) };
    }),
    steps: (d.steps as unknown[]).map((s) => str(s)),
    createdBy: str(d.createdBy),
    createdAtMs: ms(d.createdAt),
    schemaVersion: num(d.schemaVersion, 1),
  };
}

export function toMeal(id: string, d: DocumentData): Meal | null {
  if (typeof d.dateKey !== 'string' || (d.slot !== 'lunch' && d.slot !== 'dinner')) return null;
  return {
    id,
    dateKey: d.dateKey,
    slot: d.slot,
    recipeId: strOrNull(d.recipeId),
    versionId: strOrNull(d.versionId),
    servings: typeof d.servings === 'number' ? d.servings : null,
    changeId: str(d.changeId),
    updatedBy: str(d.updatedBy),
    updatedAtMs: ms(d.updatedAt),
  };
}

export function toItem(id: string, d: DocumentData): ItemState | null {
  if (typeof d.key !== 'string' || typeof d.dateKey !== 'string') return null;
  return {
    id,
    dateKey: d.dateKey,
    key: d.key,
    purchased: strOrNull(d.purchased),
    checked: d.checked === true,
    adjust: strOrNull(d.adjust),
    excluded: d.excluded === true,
  };
}

export function toExtra(id: string, d: DocumentData): Extra | null {
  if (typeof d.name !== 'string' || typeof d.dateKey !== 'string') return null;
  return {
    id,
    dateKey: d.dateKey,
    name: d.name,
    qty: strOrNull(d.qty),
    unit: str(d.unit),
    text: strOrNull(d.text),
    purchased: d.purchased === true,
    deleted: d.deleted === true,
    // Pending local creates have no server time yet: keep them last, in stable order.
    createdAtMs: ms(d.createdAt) ?? Number.MAX_SAFE_INTEGER,
  };
}
