/** Shared domain types. Pure data — no Firebase or React imports. */

export const SCHEMA_VERSION = 1;

export type Slot = 'lunch' | 'dinner';
export const SLOTS: readonly Slot[] = ['lunch', 'dinner'];

/** A recipe ingredient row. Either a numeric quantity (qty + unit) or a descriptive amount (text). */
export interface IngredientRow {
  id: string;
  name: string;
  /** Exact decimal/fraction string as entered, e.g. "160", "0.5", "1/2". Null for descriptive amounts. */
  qty: string | null;
  /** Unit id from UNITS ('' for a bare count). */
  unit: string;
  /** Descriptive amount such as "to taste" when qty is null. */
  text: string | null;
}

/** Immutable saved recipe content. */
export interface RecipeVersion {
  id: string;
  recipeId: string;
  name: string;
  servings: number;
  minutes: number;
  ingredients: IngredientRow[];
  steps: string[];
  createdBy: string;
  createdAtMs: number | null;
  schemaVersion: number;
}

/** Library head: pointer to the current version plus compact list/search fields. */
export interface RecipeHead {
  id: string;
  name: string;
  nameKey: string;
  search: string;
  minutes: number;
  servings: number;
  ingredientCount: number;
  currentVersionId: string;
  changeId: string;
  deleted: boolean;
  deletedAtMs: number | null;
  updatedBy: string;
  updatedAtMs: number | null;
  schemaVersion: number;
}

export interface Meal {
  id: string; // `${dateKey}_${slot}`
  dateKey: string;
  slot: Slot;
  recipeId: string | null; // null = cleared slot tombstone
  versionId: string | null;
  servings: number | null;
  changeId: string;
  updatedBy: string;
  updatedAtMs: number | null;
}

/** Sparse per-day state for a generated shopping row. */
export interface ItemState {
  id: string; // `${dateKey}~${encodedKey}`
  dateKey: string;
  key: string;
  /** Purchased amount in the row's base unit, canonical rational; null = none. */
  purchased: string | null;
  /** For unquantified (descriptive) rows only. */
  checked: boolean;
  /** Signed delta in base units applied to the computed need; null = none. */
  adjust: string | null;
  excluded: boolean;
}

export interface Extra {
  id: string;
  dateKey: string;
  name: string;
  qty: string | null;
  unit: string;
  text: string | null;
  purchased: boolean;
  deleted: boolean;
  createdAtMs: number | null;
}

export interface Favourite {
  recipeId: string;
  favourite: boolean;
}

export interface HouseholdMeta {
  name: string;
  timeZone: string;
  schemaVersion: number;
}
