import { describe, expect, it } from 'vitest';
import { requirementDiff } from '../../src/domain/shopping';
import type { IngredientRow, RecipeVersion } from '../../src/domain/types';

const ing = (id: string, name: string, qty: string | null, unit: string, text: string | null = null): IngredientRow => ({ id, name, qty, unit, text }) as IngredientRow;
const ver = (ingredients: IngredientRow[], extra: Partial<RecipeVersion> = {}): RecipeVersion =>
  ({ id: 'v', recipeId: 'r', name: 'Soup', servings: 2, minutes: 10, ingredients, steps: ['x'], createdBy: 'u', createdAtMs: 1, schemaVersion: 1, ...extra }) as RecipeVersion;
const kinds = (d: ReturnType<typeof requirementDiff>) => d.map((c) => (c.kind === 'renamed' ? `renamed:${c.to}` : `${c.kind}:${c.label}`));

describe('F14 requirementDiff', () => {
  it('detects a descriptive amount change with the same key (salt: to taste → one pinch)', () => {
    const a = ver([ing('1', 'Salt', null, '', 'to taste')]);
    const b = ver([ing('1', 'Salt', null, '', 'one pinch')]);
    const d = requirementDiff(a, b, 2);
    expect(kinds(d)).toEqual(['change:Salt']);
    const c = d[0] as Extract<(typeof d)[number], { kind: 'change' }>;
    expect(c.from.texts).toEqual(['to taste']);
    expect(c.to.texts).toEqual(['one pinch']);
  });
  it('reports additions and removals', () => {
    const d = requirementDiff(ver([ing('1', 'Rice', '100', 'g')]), ver([ing('2', 'Pine nuts', '30', 'g')]), 2);
    expect(kinds(d).sort()).toEqual(['add:Pine nuts', 'remove:Rice']);
  });
  it('treats equivalent units as equal and compares exact values, not rounded strings', () => {
    expect(requirementDiff(ver([ing('1', 'Flour', '1', 'kg')]), ver([ing('1', 'Flour', '1000', 'g')]), 2)).toEqual([]);
    // 1/3 vs 0.333 differ in exact value even though both display as about 0.33.
    expect(kinds(requirementDiff(ver([ing('1', 'Milk', '1/3', 'l')]), ver([ing('1', 'Milk', '0.333', 'l')]), 2))).toEqual(['change:Milk']);
  });
  it('aggregates repeated labels before comparing', () => {
    const a = ver([ing('1', 'Butter', '20', 'g'), ing('2', 'Butter', '10', 'g')]);
    const b = ver([ing('1', 'Butter', '30', 'g')]);
    expect(requirementDiff(a, b, 2)).toEqual([]);
    expect(kinds(requirementDiff(a, ver([ing('1', 'Butter', '20', 'g')]), 2))).toEqual(['change:Butter']);
  });
  it('scales by planned servings and notices base-serving changes', () => {
    const a = ver([ing('1', 'Rice', '100', 'g')], { servings: 2 });
    const b = ver([ing('1', 'Rice', '100', 'g')], { servings: 4 });
    const d = requirementDiff(a, b, 4);
    expect(kinds(d)).toEqual(['change:Rice']);
    const c = d[0] as Extract<(typeof d)[number], { kind: 'change' }>;
    expect(c.from.total!.eq(c.to.total!.add(c.to.total!))).toBe(true); // 200 g vs 100 g
  });
  it('reports a rename', () => {
    expect(kinds(requirementDiff(ver([]), ver([], { name: 'Stew' }), 2))).toEqual(['renamed:Stew']);
  });
});
