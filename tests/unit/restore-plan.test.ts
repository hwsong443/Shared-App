import { describe, expect, it } from 'vitest';
import type { Collection } from '../../src/domain/backup';
import { RESTORE_ACCESS_BUDGET, RULE_ACCESS_LIMIT_PER_COMMIT, RULE_ACCESS_LIMIT_PER_OPERATION, nextChunkEnd, ruleAccessCost } from '../../src/domain/restorePlan';

const rec = (collection: Collection, data: Record<string, unknown> = {}) => ({ collection, data });
const chunks = (rs: ReturnType<typeof rec>[]) => {
  const out: ReturnType<typeof rec>[][] = [];
  for (let i = 0; i < rs.length; ) {
    const e = nextChunkEnd(rs, i);
    expect(e).toBeGreaterThan(i); // always advances
    out.push(rs.slice(i, e));
    i = e;
  }
  return out;
};

describe('B3 restore chunk planner', () => {
  it('per-operation costs stay within the per-operation limit', () => {
    for (const c of ['recipes', 'recipeVersions', 'favourites', 'meals', 'shopItems', 'shopExtras'] as Collection[]) {
      expect(ruleAccessCost(c, { recipeId: 'r' })).toBeLessThanOrEqual(RULE_ACCESS_LIMIT_PER_OPERATION);
    }
  });
  it('never exceeds the per-commit budget, never crosses collections, covers every record once', () => {
    const rs = [
      ...Array.from({ length: 3653 }, () => rec('recipeVersions')),
      ...Array.from({ length: 365 }, () => rec('recipes')),
      ...Array.from({ length: 7 }, () => rec('favourites')),
      ...Array.from({ length: 7306 }, (_, i) => rec('meals', { recipeId: i % 5 ? 'r' : null })),
      ...Array.from({ length: 1000 }, () => rec('shopItems')),
      ...Array.from({ length: 41 }, () => rec('shopExtras')),
    ];
    const cs = chunks(rs);
    expect(cs.flat().length).toBe(rs.length);
    for (const c of cs) {
      expect(new Set(c.map((r) => r.collection)).size).toBe(1);
      const cost = c.reduce((s, r) => s + ruleAccessCost(r.collection, r.data), 0);
      expect(cost).toBeLessThanOrEqual(RESTORE_ACCESS_BUDGET);
      expect(cost).toBeLessThanOrEqual(RULE_ACCESS_LIMIT_PER_COMMIT);
    }
    expect(cs.filter((c) => c[0]!.collection === 'recipes').every((c) => c.length <= 6)).toBe(true);
  });
  it('handles chunk boundaries, a mixed final chunk and empty input', () => {
    expect(nextChunkEnd([], 0)).toBe(0);
    const rs = [rec('recipes'), rec('recipes'), rec('meals', { recipeId: 'r' }), rec('meals', { recipeId: null })];
    expect(chunks(rs).map((c) => c.length)).toEqual([2, 2]);
    expect(nextChunkEnd(rs, 4)).toBe(4);
  });
});
