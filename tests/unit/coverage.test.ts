import { describe, expect, it } from 'vitest';
import { baselineFrom, covKey, isCovered, parseStored, sameValue, type CoverageValue } from '../../src/data/coverage';

const D = '2026-12-15';
const clean = { fromCache: false, hasPendingWrites: false };
const base = (kind: 'meals' | 'items' | 'extras', docs: { id: string; dateKey: string }[], meta = clean) => baselineFrom(kind, [D], docs, meta);
const v = (m: Map<string, CoverageValue> | null, k: string) => m?.get(k);

describe('B2 coverage by identity', () => {
  it('lunch A confirmed; offline cache has only a new pending dinner C: not covered', () => {
    const b = base('meals', [{ id: `${D}_lunch`, dateKey: D }]);
    expect(v(b, covKey('meals', D))).toBe(1);
    expect(isCovered('meals', D, v(b, covKey('meals', D)), new Set([`${D}_dinner`]))).toBe(false);
    expect(isCovered('meals', D, v(b, covKey('meals', D)), new Set([`${D}_lunch`, `${D}_dinner`]))).toBe(true);
  });
  it('a cleared slot (tombstone document) is required like any other confirmed document', () => {
    const b = base('meals', [{ id: `${D}_lunch`, dateKey: D }, { id: `${D}_dinner`, dateKey: D }]);
    expect(isCovered('meals', D, v(b, covKey('meals', D)), new Set([`${D}_lunch`]))).toBe(false);
  });
  it('confirmed orzo state; cache has a pending salt state instead (equal counts, different IDs): not covered', () => {
    for (const kind of ['items', 'extras'] as const) {
      const b = base(kind, [{ id: 'orzo', dateKey: D }]);
      expect(isCovered(kind, D, v(b, covKey(kind, D)), new Set(['salt']))).toBe(false);
      expect(isCovered(kind, D, v(b, covKey(kind, D)), new Set(['orzo', 'salt']))).toBe(true);
    }
  });
  it('a server snapshot with unresolved pending writes never establishes or lowers a baseline', () => {
    expect(base('items', [], { fromCache: false, hasPendingWrites: true })).toBeNull();
    expect(base('items', [{ id: 'orzo', dateKey: D }], { fromCache: true, hasPendingWrites: false })).toBeNull();
  });
  it('a later clean server result replaces the baseline, including legitimate removals', () => {
    const b = base('items', []);
    expect(v(b, covKey('items', D))).toEqual([]);
    expect(isCovered('items', D, [], new Set())).toBe(true); // confirmed empty stays usable
  });
  it('unknown day (no baseline) or no hydrated membership is never covered', () => {
    expect(isCovered('items', D, undefined, new Set())).toBe(false);
    expect(isCovered('items', D, [], undefined)).toBe(false);
  });
  it('a hydrated day with a pending edit to an existing item, and a new pending extra, stays covered', () => {
    expect(isCovered('items', D, ['orzo'], new Set(['orzo']))).toBe(true);
    expect(isCovered('extras', D, ['bread'], new Set(['bread', 'new-pending']))).toBe(true);
  });
  it('dates with no documents in a range become confirmed-empty; other dates are ignored', () => {
    const b = baselineFrom('meals', [D, '2026-12-16'], [{ id: '2026-12-16_dinner', dateKey: '2026-12-16' }, { id: '2030-01-01_lunch', dateKey: '2030-01-01' }], clean)!;
    expect(b.get(covKey('meals', D))).toBe(0);
    expect(b.get(covKey('meals', '2026-12-16'))).toBe(2);
    expect(b.has(covKey('meals', '2030-01-01'))).toBe(false);
  });
  it('persisted records: legacy count-only, truncated or malformed data is dropped as unknown', () => {
    expect(parseStored([['items:2026-12-15', 1]]).size).toBe(0); // v1 count-only array
    expect(parseStored({ v: 2, entries: [['meals:x', 7], ['items:x', [1]], ['extras:x', ['a']], 'junk'] }).size).toBe(1);
    expect(parseStored(null).size).toBe(0);
    expect(sameValue(['a'], ['a'])).toBe(true);
    expect(sameValue(1, 2)).toBe(false);
  });
});
