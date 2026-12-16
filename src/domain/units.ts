import { Rational } from './rational';

export type Dimension = 'mass' | 'volume' | 'count';

interface UnitDef {
  id: string;
  dimension: Dimension;
  /** Factor to the dimension's base unit (g for mass, ml for volume). Count units are never converted. */
  factor: Rational;
  singular: string;
  plural: string;
}

const u = (id: string, dimension: Dimension, factor: number, singular: string, plural = singular): UnitDef => ({
  id,
  dimension,
  factor: Rational.of(factor),
  singular,
  plural,
});

/**
 * Supported units. Only kg/g and l/ml convert. Everything else is its own count unit:
 * we never infer weight from volume or assume a bunch equals a whole.
 */
export const UNITS: readonly UnitDef[] = [
  u('g', 'mass', 1, 'g'),
  u('kg', 'mass', 1000, 'kg'),
  u('ml', 'volume', 1, 'ml'),
  u('l', 'volume', 1000, 'L'),
  u('whole', 'count', 1, 'whole'),
  u('', 'count', 1, ''),
  u('piece', 'count', 1, 'piece', 'pieces'),
  u('slice', 'count', 1, 'slice', 'slices'),
  u('clove', 'count', 1, 'clove', 'cloves'),
  u('ball', 'count', 1, 'ball', 'balls'),
  u('bunch', 'count', 1, 'bunch', 'bunches'),
  u('sprig', 'count', 1, 'sprig', 'sprigs'),
  u('handful', 'count', 1, 'handful', 'handfuls'),
  u('can', 'count', 1, 'can', 'cans'),
  u('jar', 'count', 1, 'jar', 'jars'),
  u('pack', 'count', 1, 'pack', 'packs'),
  u('tbsp', 'count', 1, 'tbsp'),
  u('tsp', 'count', 1, 'tsp'),
  u('pinch', 'count', 1, 'pinch', 'pinches'),
  u('cup', 'count', 1, 'cup', 'cups'),
];

export const UNIT_IDS = UNITS.map((x) => x.id);

/** Units offered in the editor's selector, in display order. */
export const EDITOR_UNITS: readonly string[] = [
  'g', 'kg', 'ml', 'l', 'whole', 'piece', 'slice', 'clove', 'ball', 'bunch', 'sprig',
  'handful', 'can', 'jar', 'pack', 'tbsp', 'tsp', 'pinch', 'cup', '',
];

export function unitDef(id: string): UnitDef | undefined {
  return UNITS.find((x) => x.id === id);
}

export function isKnownUnit(id: string): boolean {
  return unitDef(id) !== undefined;
}

/** Merge key component: mass and volume merge within dimension; count units only with themselves. */
export function dimensionKey(unitId: string): string {
  const def = unitDef(unitId);
  if (!def) return `u:${unitId}`;
  if (def.dimension === 'mass') return 'mass';
  if (def.dimension === 'volume') return 'volume';
  return `u:${def.id}`;
}

/** Converts a quantity to the dimension's base unit (g, ml, or the count unit itself). */
export function toBase(qty: Rational, unitId: string): Rational {
  const def = unitDef(unitId);
  return def ? qty.mul(def.factor) : qty;
}

export function unitLabel(unitId: string, qty: Rational | null): string {
  const def = unitDef(unitId);
  if (!def) return unitId;
  if (qty && qty.eq(Rational.ONE)) return def.singular;
  return qty && qty.cmp(Rational.ONE) < 0 ? def.singular : def.plural;
}

const FRACTIONS: Record<string, string> = {
  '1/2': '½',
  '1/3': '⅓',
  '2/3': '⅔',
  '1/4': '¼',
  '3/4': '¾',
  '1/8': '⅛',
};

/** Human number: count units show common fractions (½), others decimals (max 2 dp). */
export function formatNumber(q: Rational, preferFractions: boolean): string {
  if (preferFractions && q.d !== 1n) {
    const whole = q.n / q.d;
    const rem = Rational.of(q.n - whole * q.d, q.d);
    const glyph = FRACTIONS[rem.toCanonical()];
    if (glyph) return whole > 0n ? `${whole}${glyph}` : glyph;
  }
  return q.toDecimalString(2);
}

/**
 * Formats a base-unit amount for a merge dimension.
 * Mass ≥ 1000 g shows kg; volume ≥ 1000 ml shows L.
 */
export function formatAmount(base: Rational, dimKey: string, opts: { hideWhole?: boolean } = {}): string {
  const thousand = Rational.of(1000);
  if (dimKey === 'mass') {
    return base.cmp(thousand) >= 0 ? `${base.div(thousand).toDecimalString(2)} kg` : `${base.toDecimalString(1)} g`;
  }
  if (dimKey === 'volume') {
    return base.cmp(thousand) >= 0 ? `${base.div(thousand).toDecimalString(2)} L` : `${base.toDecimalString(1)} ml`;
  }
  const unitId = dimKey.startsWith('u:') ? dimKey.slice(2) : dimKey;
  const num = formatNumber(base, true);
  if (unitId === '' || (unitId === 'whole' && opts.hideWhole)) return num;
  return `${num} ${unitLabel(unitId, base)}`;
}

/** Formats an ingredient as written in a recipe (no unit conversion). */
export function formatRecipeAmount(qty: Rational | null, unitId: string, text: string | null): string {
  if (!qty) return text ?? '';
  const num = formatNumber(qty, unitDef(unitId)?.dimension === 'count');
  if (unitId === '') return num;
  return `${num} ${unitLabel(unitId, qty)}`;
}

/** Conservative name normalisation: Unicode NFKC, trim, collapse whitespace, case-fold. */
export function normaliseName(name: string): string {
  return name.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLocaleLowerCase('en-GB');
}

/** Tidies a label for display without changing its meaning. */
export function tidyLabel(name: string): string {
  return name.normalize('NFKC').trim().replace(/\s+/gu, ' ');
}
