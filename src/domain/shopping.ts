/**
 * Daily shopping engine. Pure and deterministic: both phones derive the same
 * list from the same meals, recipe versions and sparse per-day state.
 *
 * Only the user's changes are persisted (purchases, adjustments, exclusions,
 * manual extras) — never a copied ingredient list.
 */
import { Rational, parseCanonical, parseQuantity } from './rational';
import type { Extra, IngredientRow, ItemState, RecipeVersion, Slot } from './types';
import { dimensionKey, formatAmount, formatRecipeAmount, normaliseName, tidyLabel, toBase } from './units';

export interface PlannedMealInput {
  slot: Slot;
  recipeId: string;
  recipeName: string;
  plannedServings: number;
  baseServings: number;
  ingredients: readonly IngredientRow[];
}

export interface RowSource {
  slot: Slot;
  recipeId: string;
  recipeName: string;
}

export interface GeneratedRow {
  kind: 'generated';
  key: string;
  label: string;
  dimKey: string;
  /** Requirement from meals before any manual adjustment (base units); null for descriptive rows. */
  baseNeed: Rational | null;
  /** Requirement after the day's adjustment (never negative). */
  need: Rational | null;
  purchased: Rational;
  remaining: Rational | null;
  /** Descriptive amounts such as "to taste", kept explicit. */
  texts: string[];
  sources: RowSource[];
  excluded: boolean;
  adjusted: boolean;
  complete: boolean;
  partial: boolean;
  /** Display string for the current need, e.g. "300 g", "1 bunch", "to taste". */
  needLabel: string;
  remainingLabel: string | null;
  purchasedLabel: string | null;
}

export interface ExtraRow {
  kind: 'extra';
  id: string;
  key: string;
  label: string;
  amountLabel: string;
  complete: boolean;
  createdAtMs: number | null;
}

export type ShoppingRow = GeneratedRow | ExtraRow;

export interface DayShopping {
  /** Included rows in stable order: generated (first appearance) then extras (creation order). */
  rows: ShoppingRow[];
  /** Generated rows excluded for this day (restorable). */
  excludedRows: GeneratedRow[];
  includedCount: number;
  boughtCount: number;
}

const SLOT_ORDER: Record<Slot, number> = { lunch: 0, dinner: 1 };

/** Stable, date-independent merge key for an ingredient. */
export function itemKey(name: string, unit: string, isText: boolean): string {
  return `${normaliseName(name)}|${isText ? 'text' : dimensionKey(unit)}`;
}

/** Firestore-safe document id for a date-scoped item key. */
export function itemDocId(dateKey: string, key: string): string {
  return `${dateKey}~${encodeURIComponent(key).replace(/\./g, '%2E').replace(/~/g, '%7E')}`;
}

interface Acc {
  key: string;
  label: string;
  dimKey: string;
  total: Rational | null;
  texts: string[];
  sources: RowSource[];
  order: number;
}

/** Scales one ingredient for planned servings. Returns base-unit amount or null (descriptive). */
export function scaledIngredient(row: IngredientRow, planned: number, base: number): Rational | null {
  if (row.qty == null) return null;
  const q = parseQuantity(row.qty);
  if (!q) return null;
  return toBase(q, row.unit).mul(Rational.of(planned, base));
}

export function computeRequirements(meals: readonly PlannedMealInput[]): Acc[] {
  const accs = new Map<string, Acc>();
  let order = 0;
  const sorted = [...meals].sort((a, b) => SLOT_ORDER[a.slot] - SLOT_ORDER[b.slot]);
  for (const meal of sorted) {
    if (meal.baseServings <= 0 || meal.plannedServings <= 0) continue;
    for (const ing of meal.ingredients) {
      const label = tidyLabel(ing.name);
      if (!label) continue;
      const amount = scaledIngredient(ing, meal.plannedServings, meal.baseServings);
      const isText = amount === null;
      const key = itemKey(ing.name, ing.unit, isText);
      let acc = accs.get(key);
      if (!acc) {
        acc = { key, label, dimKey: isText ? 'text' : dimensionKey(ing.unit), total: isText ? null : Rational.ZERO, texts: [], sources: [], order: order++ };
        accs.set(key, acc);
      }
      if (amount && acc.total) acc.total = acc.total.add(amount);
      if (isText) {
        const t = (ing.text ?? '').trim();
        if (t && !acc.texts.includes(t)) acc.texts.push(t);
      }
      // One source entry per meal slot (planning the same recipe twice lists both slots).
      if (!acc.sources.some((s) => s.slot === meal.slot && s.recipeId === meal.recipeId)) {
        acc.sources.push({ slot: meal.slot, recipeId: meal.recipeId, recipeName: meal.recipeName });
      }
    }
  }
  return [...accs.values()].sort((a, b) => a.order - b.order);
}

function emptyState(key: string): Pick<ItemState, 'purchased' | 'checked' | 'adjust' | 'excluded' | 'key'> {
  return { key, purchased: null, checked: false, adjust: null, excluded: false };
}

/** Composes the immutable requirements with the day's purchases, exclusions, adjustments and extras. */
export function buildDayShopping(
  meals: readonly PlannedMealInput[],
  states: readonly Pick<ItemState, 'key' | 'purchased' | 'checked' | 'adjust' | 'excluded'>[],
  extras: readonly Extra[],
): DayShopping {
  return applyDayState(computeRequirements(meals), states, extras);
}

/**
 * Applies the mutable day state to precomputed requirements. Requirements depend only on the
 * planned meals (versions and servings), so callers may cache them across ticks.
 */
export function applyDayState(
  requirements: readonly Requirement[],
  states: readonly Pick<ItemState, 'key' | 'purchased' | 'checked' | 'adjust' | 'excluded'>[],
  extras: readonly Extra[],
): DayShopping {
  const stateByKey = new Map(states.map((s) => [s.key, s]));
  const rows: ShoppingRow[] = [];
  const excludedRows: GeneratedRow[] = [];

  for (const acc of requirements) {
    const st = stateByKey.get(acc.key) ?? emptyState(acc.key);
    const row = toGeneratedRow(acc, st);
    if (row.excluded) excludedRows.push(row);
    else rows.push(row);
  }
  // Orphaned states (no meal needs them) are simply not shown.

  const liveExtras = extras
    .filter((e) => !e.deleted)
    .sort((a, b) => (a.createdAtMs ?? Number.MAX_SAFE_INTEGER) - (b.createdAtMs ?? Number.MAX_SAFE_INTEGER) || a.id.localeCompare(b.id));
  for (const e of liveExtras) {
    const q = e.qty != null ? parseQuantity(e.qty) : null;
    rows.push({
      kind: 'extra',
      id: e.id,
      key: `extra:${e.id}`,
      label: tidyLabel(e.name),
      amountLabel: formatRecipeAmount(q, e.unit, e.text),
      complete: e.purchased,
      createdAtMs: e.createdAtMs,
    });
  }

  const boughtCount = rows.filter((r) => r.complete).length;
  return { rows, excludedRows, includedCount: rows.length, boughtCount };
}

function toGeneratedRow(acc: Acc, st: Pick<ItemState, 'purchased' | 'checked' | 'adjust' | 'excluded'>): GeneratedRow {
  const isText = acc.total === null;
  const adjust = parseCanonical(st.adjust);
  const purchased = parseCanonical(st.purchased) ?? Rational.ZERO;
  let need: Rational | null = null;
  let remaining: Rational | null = null;
  let complete: boolean;
  let partial = false;
  if (isText) {
    complete = st.checked;
  } else {
    need = acc.total!.add(adjust ?? Rational.ZERO).max(Rational.ZERO);
    remaining = need.sub(purchased).max(Rational.ZERO);
    complete = need.isPositive() ? remaining.isZero() : purchased.isPositive() || need.isZero();
    partial = !complete && purchased.isPositive();
  }
  const fmt = (q: Rational) => formatAmount(q, acc.dimKey, { hideWhole: true });
  return {
    kind: 'generated',
    key: acc.key,
    label: acc.label,
    dimKey: acc.dimKey,
    baseNeed: acc.total,
    need,
    purchased,
    remaining,
    texts: acc.texts,
    sources: acc.sources,
    excluded: st.excluded,
    adjusted: !!adjust && !adjust.isZero(),
    complete,
    partial,
    needLabel: need ? fmt(need) : acc.texts.join(', ') || 'as needed',
    remainingLabel: remaining && partial ? `${fmt(remaining)} remaining` : null,
    purchasedLabel: purchased.isPositive() ? fmt(purchased) : null,
  };
}

/**
 * The explicit desired state written when a row is ticked or unticked.
 * Ticking covers the current need (not an increment); unticking clears it.
 * Writing desired values (not deltas) means simultaneous ticks can't double a purchase.
 */
export function tickPatch(row: GeneratedRow, tick: boolean): { purchased: string | null; checked: boolean } {
  if (row.need === null) return { purchased: null, checked: tick };
  return { purchased: tick ? row.need.toCanonical() : null, checked: false };
}

/** Partial purchase: user enters how much they bought (in the row's display unit for mass/volume base). */
export function purchasePatch(amountBase: Rational): { purchased: string | null } {
  return { purchased: amountBase.isPositive() ? amountBase.toCanonical() : null };
}

/** Adjustment so the day's need becomes `desiredBase`; stores a signed delta from the meal requirement. */
export function adjustPatch(row: GeneratedRow, desiredBase: Rational): { adjust: string | null } {
  if (row.baseNeed === null) return { adjust: null };
  const delta = desiredBase.sub(row.baseNeed);
  return { adjust: delta.isZero() ? null : delta.toCanonical() };
}

/** Converts a user-entered amount for a row into base units (kg→g, l→ml when typed with that unit). */
export function parseRowAmount(input: string, dimKey: string): Rational | null {
  const m = /^\s*([\d.,/ ]+?)\s*(kg|g|l|ml)?\s*$/i.exec(input);
  if (!m) return null;
  const q = parseQuantity(m[1]!);
  if (!q) return null;
  const unit = (m[2] ?? '').toLowerCase();
  if (dimKey === 'mass') return unit === 'kg' ? q.mul(Rational.of(1000)) : unit === '' || unit === 'g' ? q : null;
  if (dimKey === 'volume') return unit === 'l' ? q.mul(Rational.of(1000)) : unit === '' || unit === 'ml' ? q : null;
  return unit === '' ? q : null;
}

/** Display unit suffix for amount inputs. */
export function rowInputUnit(dimKey: string): string {
  if (dimKey === 'mass') return 'g';
  if (dimKey === 'volume') return 'ml';
  return dimKey.startsWith('u:') ? dimKey.slice(2) : '';
}

export type Requirement = Acc;

export type RequirementChange =
  | { kind: 'renamed'; to: string }
  | { kind: 'add'; key: string; label: string; to: Requirement }
  | { kind: 'remove'; key: string; label: string; from: Requirement }
  | { kind: 'change'; key: string; label: string; from: Requirement; to: Requirement };

/**
 * F14: differences between two versions' shopping requirements at the same planned servings,
 * compared on exact domain values (rationals in base units and descriptive texts), never on
 * rounded display strings. Equivalent units (1 kg vs 1000 g) are equal.
 */
export function requirementDiff(oldV: RecipeVersion, newV: RecipeVersion, servings: number): RequirementChange[] {
  const req = (v: RecipeVersion) =>
    new Map(computeRequirements([{ slot: 'lunch', recipeId: v.recipeId, recipeName: v.name, plannedServings: servings, baseServings: v.servings, ingredients: v.ingredients }]).map((a) => [a.key, a]));
  const a = req(oldV);
  const b = req(newV);
  const out: RequirementChange[] = [];
  if (oldV.name !== newV.name) out.push({ kind: 'renamed', to: newV.name });
  const sameTexts = (x: string[], y: string[]) => x.length === y.length && [...x].sort().join('\u0000') === [...y].sort().join('\u0000');
  for (const [k, nb] of b) {
    const na = a.get(k);
    if (!na) out.push({ kind: 'add', key: k, label: nb.label, to: nb });
    else {
      const totalsDiffer = (na.total === null) !== (nb.total === null) || (na.total !== null && nb.total !== null && !na.total.eq(nb.total));
      if (totalsDiffer || !sameTexts(na.texts, nb.texts)) out.push({ kind: 'change', key: k, label: nb.label, from: na, to: nb });
    }
  }
  for (const [k, na] of a) if (!b.has(k)) out.push({ kind: 'remove', key: k, label: na.label, from: na });
  return out;
}
