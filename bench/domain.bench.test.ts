/**
 * Local CPU microbenchmarks of pure domain logic (not screen latency, not iPhone speed).
 * Run with: npx vitest run --project bench   (not part of `npm run check`).
 * Variants run in alternating order: 12 warm-up batches, then 60 measured batches each.
 * Results (median ms per operation, p95 of batch averages) are written to .local/bench.json.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { describe, it } from 'vitest';
import { formatAccessible, monthGrid } from '../src/domain/dates';
import { matchesSearch, sortHeads } from '../src/domain/recipe';
import { buildDayShopping, type PlannedMealInput } from '../src/domain/shopping';
import type { ItemState, RecipeHead } from '../src/domain/types';
import * as recipeMod from '../src/domain/recipe';
import * as shoppingMod from '../src/domain/shopping';

type Variant = { name: string; run: () => unknown };
const results: Record<string, unknown> = {};

function measure(label: string, opsPerBatch: number, variants: Variant[]) {
  const samples: Record<string, number[]> = Object.fromEntries(variants.map((v) => [v.name, []]));
  for (let w = 0; w < 12; w++) for (const v of variants) v.run();
  for (let b = 0; b < 60; b++) {
    const order = b % 2 === 0 ? variants : [...variants].reverse();
    for (const v of order) {
      const t = performance.now();
      v.run();
      samples[v.name]!.push((performance.now() - t) / opsPerBatch);
    }
  }
  const stat = (xs: number[]) => {
    const s = [...xs].sort((a, b) => a - b);
    return { median: +s[Math.floor(s.length / 2)]!.toFixed(5), p95: +s[Math.floor(s.length * 0.95)]!.toFixed(5), n: s.length };
  };
  results[label] = Object.fromEntries(Object.entries(samples).map(([k, v]) => [k, stat(v)]));
}

function heads(n: number): RecipeHead[] {
  return sortHeads(
    Array.from({ length: n }, (_, i) => ({
      id: `r${i}`, name: `Recipe ${i}`, nameKey: `recipe ${String(i).padStart(5, '0')}`,
      search: `recipe ${i} · ingredient ${i % 120} · ingredient ${(i * 7) % 120} · basil · orzo`, minutes: 10, servings: 2, ingredientCount: 3,
      currentVersionId: `v${i}`, changeId: 'c', deleted: false, deletedAtMs: null, updatedBy: 'u', updatedAtMs: 1, schemaVersion: 1,
    })),
  );
}
const QUERIES = ['', 'b', 'ba', 'bas', 'basil', 'basil o', 'basil orzo', 'ingredient 1', 'recipe 3', 'zz', 'RECIPE', '  orzo  '];

describe('bench', () => {
  it('search', () => {
    const prepared = (recipeMod as Record<string, unknown>).filterHeads as ((h: RecipeHead[], q: string) => RecipeHead[]) | undefined;
    for (const n of [6, 365, 3650]) {
      const hs = heads(n);
      const variants: Variant[] = [{ name: 'baseline', run: () => QUERIES.map((q) => hs.filter((h) => matchesSearch(h, q))) }];
      if (prepared) variants.push({ name: 'prepared', run: () => QUERIES.map((q) => prepared(hs, q)) });
      measure(`search-${n}`, QUERIES.length, variants);
    }
  });

  it('shopping toggle', () => {
    const ing = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `i${i}`, name: `Item ${i}`, qty: String(50 + i), unit: i % 3 ? 'g' : 'ml', text: null }));
    for (const rows of [6, 20]) {
      const meals: PlannedMealInput[] = [
        { slot: 'lunch', recipeId: 'a', recipeName: 'A', plannedServings: 2, baseServings: 2, ingredients: ing(rows / 2) },
        { slot: 'dinner', recipeId: 'b', recipeName: 'B', plannedServings: 3, baseServings: 2, ingredients: ing(rows) },
      ];
      const states: ItemState[] = [];
      let k = 0;
      const toggle = () => {
        const key = `item ${k++ % rows}|mass`;
        const i = states.findIndex((s) => s.key === key);
        if (i >= 0) states[i] = { ...states[i]!, purchased: states[i]!.purchased ? null : '50' };
        else states.push({ id: key, dateKey: 'd', key, purchased: '50', checked: false, adjust: null, excluded: false });
      };
      const variants: Variant[] = [{ name: 'baseline', run: () => { for (let t = 0; t < 50; t++) { toggle(); buildDayShopping(meals, states, []); } } }];
      const s = shoppingMod as Record<string, unknown>;
      if (typeof s.applyDayState === 'function' && typeof s.computeRequirements === 'function') {
        const req = (s.computeRequirements as (m: PlannedMealInput[]) => unknown)(meals);
        const apply = s.applyDayState as (r: unknown, st: ItemState[], e: []) => unknown;
        variants.push({ name: 'cachedRequirements', run: () => { for (let t = 0; t < 50; t++) { toggle(); apply(req, states, []); } } });
      }
      measure(`shopping-${rows}rows`, 50, variants);
    }
  });

  it('calendar', () => {
    const baseline = () => monthGrid(2026, 12).flat().map((d) => formatAccessible(d.key));
    const cache = new Map<string, string[]>();
    const memo = () => {
      let v = cache.get('2026-12');
      if (!v) cache.set('2026-12', (v = baseline()));
      return v;
    };
    measure('calendar-35cells', 1, [
      { name: 'baseline', run: baseline },
      { name: 'memoised', run: memo },
    ]);
    mkdirSync('.local', { recursive: true });
    writeFileSync(`.local/bench-${process.env.BENCH_LABEL ?? 'run'}.json`, JSON.stringify(results, null, 1));
    console.info(JSON.stringify(results));
  });
});
