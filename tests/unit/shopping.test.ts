import { describe, expect, it } from 'vitest';
import { RECIPES, FIXTURE_A, itemDocId as fixtureItemDocId } from '../../fixtures/demo-data.mjs';
import { Rational } from '../../src/domain/rational';
import {
  adjustPatch,
  buildDayShopping,
  itemDocId,
  itemKey,
  parseRowAmount,
  tickPatch,
  type GeneratedRow,
  type PlannedMealInput,
} from '../../src/domain/shopping';
import type { IngredientRow, ItemState, Slot } from '../../src/domain/types';

type FixtureRecipe = (typeof RECIPES)[number];
const recipe = (id: string): FixtureRecipe => RECIPES.find((r: FixtureRecipe) => r.id === id)!;

function planned(recipeId: string, slot: Slot, servings = 2): PlannedMealInput {
  const r = recipe(recipeId);
  return { slot, recipeId, recipeName: r.name, plannedServings: servings, baseServings: r.servings, ingredients: r.ingredients as IngredientRow[] };
}

const ing = (name: string, qty: string | null, unit: string, text: string | null = null): IngredientRow => ({ id: name, name, qty, unit, text });
const meal = (slot: Slot, ingredients: IngredientRow[], plannedServings = 2, baseServings = 2, recipeId = `r-${slot}`): PlannedMealInput => ({
  slot, recipeId, recipeName: recipeId, plannedServings, baseServings, ingredients,
});
const state = (key: string, s: Partial<ItemState>): ItemState => ({
  id: key, dateKey: '2026-12-15', key, purchased: null, checked: false, adjust: null, excluded: false, ...s,
});
const gen = (rows: ReturnType<typeof buildDayShopping>['rows']) => rows.filter((r): r is GeneratedRow => r.kind === 'generated');

describe('daily shopping engine', () => {
  it('Fixture A: six combined items, 300 g cherry tomatoes, basil and sourdough bought', () => {
    const meals = FIXTURE_A.meals.map((m: { slot: string; recipeId: string; servings: number }) => planned(m.recipeId, m.slot as Slot, m.servings));
    const states = FIXTURE_A.purchases.map(([name, dim, amount]: string[]) => state(`${name}|${dim}`, { purchased: amount! }));
    const day = buildDayShopping(meals, states, []);
    expect(day.includedCount).toBe(6);
    expect(day.boughtCount).toBe(2);
    const tomatoes = gen(day.rows).find((r) => r.label === 'Cherry tomatoes')!;
    expect(tomatoes.needLabel).toBe('300 g');
    expect(tomatoes.sources.map((s) => s.slot)).toEqual(['lunch', 'dinner']);
    const basil = gen(day.rows).find((r) => r.label === 'Basil')!;
    expect(basil.needLabel).toBe('1 bunch');
    expect(basil.complete).toBe(true);
    expect(gen(day.rows).find((r) => r.label === 'Sourdough')!.complete).toBe(true);
  });

  it('Fixture B: toast plus Lemon orzo gives eight distinct items', () => {
    const day = buildDayShopping([planned('rcp-burrata-toast', 'lunch'), planned('rcp-lemon-orzo', 'dinner')], [], []);
    expect(day.includedCount).toBe(8);
    expect(day.boughtCount).toBe(0);
  });

  it('buying 500 g then adding a 300 g meal leaves 300 g remaining, not ticked', () => {
    const key = itemKey('Chicken', 'g', false);
    const one = [meal('lunch', [ing('Chicken', '500', 'g')])];
    let row = gen(buildDayShopping(one, [], []).rows)[0]!;
    const bought = tickPatch(row, true);
    expect(bought.purchased).toBe('500');
    const two = [...one, meal('dinner', [ing('Chicken', '300', 'g')])];
    row = gen(buildDayShopping(two, [state(key, bought)], []).rows)[0]!;
    expect(row.needLabel).toBe('800 g');
    expect(row.remainingLabel).toBe('300 g remaining');
    expect(row.complete).toBe(false);
    expect(row.partial).toBe(true);
    // Buying the remainder completes it (tick sets desired = current need, not an increment).
    row = gen(buildDayShopping(two, [state(key, tickPatch(row, true))], []).rows)[0]!;
    expect(row.complete).toBe(true);
    expect(row.purchased.toCanonical()).toBe('800');
  });

  it('removing a meal reduces only its contribution and can re-complete a row', () => {
    const key = itemKey('Chicken', 'g', false);
    const one = [meal('lunch', [ing('Chicken', '500', 'g')])];
    const row = gen(buildDayShopping(one, [state(key, { purchased: '500' })], []).rows)[0]!;
    expect(row.complete).toBe(true);
    expect(row.needLabel).toBe('500 g');
  });

  it('merges 0.5 kg and 250 g into one 750 g row; ml stays separate', () => {
    const day = buildDayShopping(
      [meal('lunch', [ing('Yoghurt', '0.5', 'kg')]), meal('dinner', [ing('yoghurt ', '250', 'g'), ing('Yoghurt', '100', 'ml')])],
      [],
      [],
    );
    const rows = gen(day.rows);
    expect(rows).toHaveLength(2);
    expect(rows[0]!.needLabel).toBe('750 g');
    expect(rows[1]!.needLabel).toBe('100 ml');
  });

  it('converts L/ml and shows large amounts in kg / L', () => {
    const day = buildDayShopping([meal('lunch', [ing('Stock', '1.5', 'l'), ing('Flour', '1', 'kg')]), meal('dinner', [ing('Stock', '250', 'ml'), ing('Flour', '250', 'g')])], [], []);
    expect(gen(day.rows).map((r) => r.needLabel)).toEqual(['1.75 L', '1.25 kg']);
  });

  it('never merges different count units or different names', () => {
    const day = buildDayShopping([meal('lunch', [ing('Basil', '1', 'bunch'), ing('Basil', '1', 'whole'), ing('Spring onion', '2', 'whole'), ing('Spring onions', '1', 'whole')])], [], []);
    expect(gen(day.rows)).toHaveLength(4);
  });

  it('the same recipe in both slots counts both', () => {
    const r = [ing('Orzo', '160', 'g')];
    const day = buildDayShopping([meal('lunch', r, 2, 2, 'same'), meal('dinner', r, 2, 2, 'same')], [], []);
    const row = gen(day.rows)[0]!;
    expect(row.needLabel).toBe('320 g');
    expect(row.sources.map((s) => s.slot)).toEqual(['lunch', 'dinner']);
  });

  it('scales by planned / base servings exactly, including thirds', () => {
    const day = buildDayShopping([meal('lunch', [ing('Rice', '100', 'g'), ing('Egg', '1', 'whole')], 1, 3)], [], []);
    const rows = gen(day.rows);
    expect(rows[0]!.need!.toCanonical()).toBe('100/3');
    expect(rows[0]!.needLabel).toBe('33.3 g');
    expect(rows[1]!.needLabel).toBe('⅓');
  });

  it('keeps descriptive amounts explicit with boolean purchase', () => {
    const key = itemKey('Salt', '', true);
    const day = buildDayShopping([meal('lunch', [ing('Salt', null, '', 'to taste')])], [state(key, { checked: true })], []);
    const row = gen(day.rows)[0]!;
    expect(row.needLabel).toBe('to taste');
    expect(row.complete).toBe(true);
    expect(tickPatch(row, false)).toEqual({ purchased: null, checked: false });
  });

  it('excess purchase completes; remaining never goes below zero', () => {
    const key = itemKey('Feta', 'g', false);
    const row = gen(buildDayShopping([meal('lunch', [ing('Feta', '60', 'g')])], [state(key, { purchased: '200' })], []).rows)[0]!;
    expect(row.complete).toBe(true);
    expect(row.remaining!.toCanonical()).toBe('0');
  });

  it('adjustments, exclusions and restore', () => {
    const key = itemKey('Feta', 'g', false);
    const meals = [meal('lunch', [ing('Feta', '60', 'g'), ing('Orzo', '160', 'g')])];
    const row = gen(buildDayShopping(meals, [], []).rows)[0]!;
    const patch = adjustPatch(row, Rational.of(100));
    expect(patch.adjust).toBe('40');
    const adjusted = gen(buildDayShopping(meals, [state(key, patch)], []).rows)[0]!;
    expect(adjusted.needLabel).toBe('100 g');
    expect(adjusted.adjusted).toBe(true);
    const excluded = buildDayShopping(meals, [state(key, { excluded: true })], []);
    expect(excluded.includedCount).toBe(1);
    expect(excluded.excludedRows.map((r) => r.label)).toEqual(['Feta']);
    expect(buildDayShopping(meals, [state(key, { excluded: false })], []).includedCount).toBe(2);
  });

  it('extras survive meal changes; orphaned generated states are hidden', () => {
    const extras = [{ id: 'x1', dateKey: '2026-12-15', name: 'Washing-up liquid', qty: '1', unit: '', text: null, purchased: false, deleted: false, createdAtMs: 1 }];
    const orphan = state(itemKey('Chicken', 'g', false), { purchased: '500' });
    const day = buildDayShopping([], [orphan], extras);
    expect(day.rows.map((r) => r.label)).toEqual(['Washing-up liquid']);
    expect(day.includedCount).toBe(1);
    const deleted = buildDayShopping([], [], [{ ...extras[0]!, deleted: true }]);
    expect(deleted.includedCount).toBe(0);
    expect(deleted.boughtCount).toBe(0);
  });

  it('parses row amounts with units', () => {
    expect(parseRowAmount('0.3 kg', 'mass')!.toCanonical()).toBe('300');
    expect(parseRowAmount('250', 'mass')!.toCanonical()).toBe('250');
    expect(parseRowAmount('1 l', 'volume')!.toCanonical()).toBe('1000');
    expect(parseRowAmount('2 kg', 'volume')).toBeNull();
  });

  it('item doc ids are Firestore-safe and match the fixture helper', () => {
    const key = itemKey('Crème fraîche / light', 'ml', false);
    const id = itemDocId('2026-12-15', key);
    expect(id).not.toMatch(/\//);
    expect(id).toBe(fixtureItemDocId('2026-12-15', key));
  });
});

describe('8b cached requirements', () => {
  it('re-applying day state to cached requirements equals the uncached build, and never mutates the cache', async () => {
    const { applyDayState, buildDayShopping, computeRequirements } = await import('../../src/domain/shopping');
    const meals = [
      { slot: 'lunch' as const, recipeId: 'r1', recipeName: 'A', plannedServings: 3, baseServings: 2, ingredients: [{ id: 'i1', name: 'Rice', qty: '100', unit: 'g', text: null }, { id: 'i2', name: 'Salt', qty: null, unit: '', text: 'to taste' }] },
      { slot: 'dinner' as const, recipeId: 'r2', recipeName: 'B', plannedServings: 2, baseServings: 2, ingredients: [{ id: 'i1', name: 'Rice', qty: '0.2', unit: 'kg', text: null }] },
    ];
    const ser = (x: unknown) => JSON.stringify(x, (_k, v) => (typeof v === 'bigint' ? `${v}n` : v));
    const req = computeRequirements(meals as never);
    const snapshot = ser(req);
    const states = [
      [],
      [{ key: 'rice|mass', purchased: '200', checked: false, adjust: null, excluded: false }],
      [{ key: 'rice|mass', purchased: '200', checked: false, adjust: '-50', excluded: false }, { key: 'salt|text', purchased: null, checked: true, adjust: null, excluded: false }],
      [{ key: 'rice|mass', purchased: null, checked: false, adjust: null, excluded: true }],
    ];
    const extras = [{ id: 'e1', dateKey: '2026-12-15', name: 'Milk', qty: '1', unit: 'l', text: null, purchased: false, deleted: false, createdAtMs: 1 }];
    for (const st of states) {
      expect(ser(applyDayState(req, st, extras as never))).toBe(ser(buildDayShopping(meals as never, st, extras as never)));
    }
    expect(ser(req)).toBe(snapshot);
  });
});
