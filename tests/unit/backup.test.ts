import { describe, expect, it } from 'vitest';
import { BackupError, IMPORT_ORDER, flattenBackup, parseBackup, planImport, type BackupFile, type Collection, type Existing } from '../../src/domain/backup';
import { itemDocId } from '../../src/domain/shopping';

const version = {
  id: 'v1', recipeId: 'r1', name: 'Lemon orzo', servings: 2, minutes: 15,
  ingredients: [{ id: 'i1', name: 'Orzo', qty: '160', unit: 'g', text: null }],
  steps: ['Boil the orzo until tender, then drain.'], createdBy: 'u', createdAtMs: 1, schemaVersion: 1,
};
const head = {
  id: 'r1', name: 'Lemon orzo', nameKey: 'lemon orzo', search: 'lemon orzo · orzo', minutes: 15, servings: 2, ingredientCount: 1,
  currentVersionId: 'v1', changeId: 'c1', deleted: false, deletedAtMs: null, updatedBy: 'u', updatedAtMs: 1, schemaVersion: 1,
};
const key = 'orzo|mass';
const good = (): BackupFile => ({
  format: 'meal-planner-backup', schemaVersion: 1, exportedAtMs: 1, complete: true, timeZone: 'Europe/London',
  recipes: [head], recipeVersions: [version], favourites: [{ recipeId: 'r1', favourite: true }],
  meals: [{ id: '2028-02-29_dinner', dateKey: '2028-02-29', slot: 'dinner', recipeId: 'r1', versionId: 'v1', servings: 3, changeId: 'm1', updatedBy: 'u', updatedAtMs: 1 }],
  shopItems: [{ id: itemDocId('2028-02-29', key), dateKey: '2028-02-29', key, purchased: '240', checked: false, adjust: '-40', excluded: false }],
  shopExtras: [{ id: 'e1', dateKey: '2028-02-29', name: 'Bin bags', qty: null, unit: '', text: null, purchased: true, deleted: false, createdAtMs: 1 }],
});
const empty = (): Existing => Object.fromEntries(IMPORT_ORDER.map((c) => [c, new Map()])) as Existing;

describe('backup format', () => {
  it('round-trips a valid backup, including leap day and units', () => {
    const b = parseBackup(JSON.stringify(good()));
    expect(b.meals[0]!.dateKey).toBe('2028-02-29');
    expect(flattenBackup(b).map((r) => r.collection)).toEqual(['recipeVersions', 'recipes', 'favourites', 'meals', 'shopItems', 'shopExtras']);
  });

  it.each([
    ['not JSON', 'nope'],
    ['wrong format', JSON.stringify({ ...good(), format: 'other' })],
    ['future schema', JSON.stringify({ ...good(), schemaVersion: 2 })],
    ['path-like id', JSON.stringify({ ...good(), shopExtras: [{ ...good().shopExtras[0], id: '../../private/household' }] })],
    ['invalid date', JSON.stringify({ ...good(), meals: [{ ...good().meals[0], dateKey: '2027-02-29', id: '2027-02-29_dinner' }] })],
    ['negative purchase', JSON.stringify({ ...good(), shopItems: [{ ...good().shopItems[0], purchased: '-1' }] })],
    ['missing version reference', JSON.stringify({ ...good(), meals: [{ ...good().meals[0], versionId: 'nope' }] })],
    ['meal id mismatch', JSON.stringify({ ...good(), meals: [{ ...good().meals[0], id: 'x' }] })],
    ['unknown unit', JSON.stringify({ ...good(), recipeVersions: [{ ...version, ingredients: [{ ...version.ingredients[0], unit: 'furlong' }] }] })],
    ['servings out of bounds', JSON.stringify({ ...good(), recipes: [{ ...head, servings: 0 }] })],
    ['duplicate ids', JSON.stringify({ ...good(), recipeVersions: [version, version] })],
    ['F16 duplicate favourites with opposite values', JSON.stringify({ ...good(), favourites: [{ recipeId: 'r1', favourite: true }, { recipeId: 'r1', favourite: false }] })],
    ['F16 identical duplicate favourites', JSON.stringify({ ...good(), favourites: [{ recipeId: 'r1', favourite: true }, { recipeId: 'r1', favourite: true }] })],
  ])('rejects %s', (_name, text) => {
    expect(() => parseBackup(text)).toThrow(BackupError);
  });

  it('merges non-destructively: adds missing, skips identical, reports conflicts', () => {
    const b = parseBackup(JSON.stringify(good()));
    const first = planImport(b, empty());
    expect(first.ops).toHaveLength(6);
    expect(first.conflicts).toHaveLength(0);

    // Reimporting the same backup over the imported state adds nothing and overwrites nothing.
    const existing = empty();
    for (const op of first.ops) existing[op.collection as Collection].set(op.id, op.data);
    const again = planImport(b, existing);
    expect(again.ops).toHaveLength(0);
    expect(again.skipped).toBe(6);

    // A newer change on the server is a conflict, never overwritten.
    existing.meals.set('2028-02-29_dinner', { changeId: 'newer' });
    const third = planImport(b, existing);
    expect(third.ops).toHaveLength(0);
    expect(third.conflicts.map((c) => c.collection)).toEqual(['meals']);
  });
});
