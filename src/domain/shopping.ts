/**
 * Daily shopping engine. Pure and deterministic: both phones derive the same
 * list from the same meals, recipe versions and sparse per-day state.
 *
 * Only the user's changes are persisted (purchases, adjustments, exclusions,
 * manual extras) — never a copied ingredient list.
 */
import { Rational, parseCanonical, parseQuantity } from './rational';
import type { Extra, IngredientRow, ItemState, Slot } from './types';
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

export function buildDayShopping(
  meals: readonly PlannedMealInput[],
  states: readonly Pick<ItemState, 'key' | 'purchased' | 'checked' | 'adjust' | 'excluded'>[],
  extras: readonly Extra[],
): DayShopping {
  const stateByKey = new Map(states.map((s) => [s.key, s]));
  const rows: ShoppingRow[] = [];
  const excludedRows: GeneratedRow[] = [];

  for (const acc of computeRequirements(meals)) {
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
