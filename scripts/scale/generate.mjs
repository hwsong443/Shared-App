// Deterministic ten-year synthetic workload: 3,653 days, 3,653 recipe versions,
// 7,306 scheduled meals and 73,060 item states (+ heads, favourites, metadata).
import { itemDocId } from '../../fixtures/demo-data.mjs';

export const DAYS = 3653;
export const END = '2026-12-15';

function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s ^ (s >>> 15), 2246822507) + 0x9e3779b9) >>> 0) / 2 ** 32);
}
export function dateKeys(end = END, n = DAYS) {
  const out = [];
  const d = new Date(`${end}T00:00:00Z`);
  for (let i = n - 1; i >= 0; i--) out.push(new Date(d.getTime() - i * 86_400_000).toISOString().slice(0, 10));
  return out;
}

/** Days covered for a fixture of `years` (the ten-year fixture is the original 3,653 days). */
export function daysFor(years) {
  return years === 10 ? DAYS : years * 365 + Math.floor(years / 4);
}

export function generate(uid, years = 10) {
  const rand = rng(42);
  const days = daysFor(years);
  const H = 'households/shared';
  const recipes = [];
  const versions = [];
  // 365 recipes × `years` versions, plus 3 more (ten years: 3,650 + 3 = 3,653 versions).
  for (let r = 0; r < 365; r++) {
    const n = r < 3 ? years + 1 : years;
    const vs = [];
    for (let v = 0; v < n; v++) {
      const id = `sv-${r}-${v}`;
      const ingredients = Array.from({ length: 10 }, (_, i) => ({ id: `i${i}`, name: `Ingredient ${(r * 7 + i) % 120}`, qty: String(50 + ((r + i + v) % 20) * 10), unit: i % 3 === 0 ? 'ml' : 'g', text: null }));
      vs.push({ path: `${H}/recipeVersions/${id}`, data: { id, recipeId: `sr-${r}`, name: `Recipe ${r} v${v}`, servings: 2, minutes: 10 + (r % 50), ingredients, steps: ['Prepare everything.', 'Cook until done.', 'Serve.'], createdBy: uid, schemaVersion: 1 }, serverTime: ['createdAt'] });
    }
    versions.push(...vs);
    const last = vs.at(-1).data;
    recipes.push({ path: `${H}/recipes/sr-${r}`, data: { id: `sr-${r}`, name: `Recipe ${r}`, nameKey: `recipe ${r}`, search: `recipe ${r}`, minutes: last.minutes, servings: 2, ingredientCount: 10, currentVersionId: last.id, changeId: `sc-${r}`, baseChangeId: null, deleted: false, deletedAt: null, updatedBy: uid, schemaVersion: 1 }, serverTime: ['createdAt', 'updatedAt'] });
  }
  const meals = [];
  const items = [];
  for (const dateKey of dateKeys(END, days)) {
    for (const slot of ['lunch', 'dinner']) {
      const v = versions[Math.floor(rand() * versions.length)].data;
      const id = `${dateKey}_${slot}`;
      meals.push({ path: `${H}/meals/${id}`, data: { id, dateKey, slot, recipeId: v.recipeId, versionId: v.id, servings: 2, changeId: `sm-${id}`, baseChangeId: null, updatedBy: uid, schemaVersion: 1 }, serverTime: ['updatedAt'] });
    }
    for (let i = 0; i < 20; i++) {
      const key = `ingredient ${i}|mass`;
      const id = itemDocId(dateKey, key);
      items.push({ path: `${H}/shopItems/${id}`, data: { id, dateKey, key, purchased: rand() < 0.8 ? String(100 + i) : null, checked: false, adjust: null, excluded: false, updatedBy: uid }, serverTime: ['updatedAt'] });
    }
  }
  return { recipes, versions, meals, items };
}

/**
 * B6 edge records for round trips (counted separately): favourites (true and false), a deleted
 * recipe, a cleared-slot tombstone, adjusted/excluded/descriptive item states and manual extras.
 * Overrides existing generated documents by path where it changes them.
 */
export function edgeCases(uid, base) {
  const H = 'households/shared';
  const rand = rng(7);
  const keys = dateKeys(END, 30);
  const favourites = Array.from({ length: 12 }, (_, r) => ({ path: `${H}/favourites/sr-${r}`, data: { recipeId: `sr-${r}`, favourite: r % 3 !== 2, updatedBy: uid }, serverTime: ['updatedAt'] }));
  const del = base.recipes.at(-1);
  const deleted = { path: del.path, data: { ...del.data, deleted: true, deletedAt: null }, serverTime: ['createdAt', 'updatedAt', 'deletedAt'] };
  const tomb = { id: `${keys[0]}_lunch`, dateKey: keys[0], slot: 'lunch' };
  const tombstone = { path: `${H}/meals/${tomb.id}`, data: { ...tomb, recipeId: null, versionId: null, servings: null, changeId: `sm-${tomb.id}-cleared`, baseChangeId: null, updatedBy: uid, schemaVersion: 1 }, serverTime: ['updatedAt'] };
  const items = [];
  const extras = [];
  for (const [i, dateKey] of keys.entries()) {
    const id0 = itemDocId(dateKey, 'ingredient 0|mass');
    const id1 = itemDocId(dateKey, 'ingredient 1|mass');
    items.push({ path: `${H}/shopItems/${id0}`, data: { id: id0, dateKey, key: 'ingredient 0|mass', purchased: null, checked: false, adjust: i % 2 ? '-10' : '25/2', excluded: false, updatedBy: uid }, serverTime: ['updatedAt'] });
    items.push({ path: `${H}/shopItems/${id1}`, data: { id: id1, dateKey, key: 'ingredient 1|mass', purchased: null, checked: false, adjust: null, excluded: true, updatedBy: uid }, serverTime: ['updatedAt'] });
    const ids = itemDocId(dateKey, 'salt|text');
    items.push({ path: `${H}/shopItems/${ids}`, data: { id: ids, dateKey, key: 'salt|text', purchased: null, checked: i % 2 === 0, adjust: null, excluded: false, updatedBy: uid }, serverTime: ['updatedAt'] });
    for (let k = 0; k < 2; k++) {
      const id = `sx-${dateKey}-${k}`;
      const text = k === 1 ? 'a handful' : null;
      extras.push({ path: `${H}/shopExtras/${id}`, data: { id, dateKey, name: `Extra ${k} for ${dateKey}`, qty: k === 1 ? null : String(1 + Math.floor(rand() * 5)), unit: k === 1 ? '' : 'g', text, purchased: rand() < 0.5, deleted: i % 10 === 9 && k === 0, createdBy: uid, updatedBy: uid }, serverTime: ['createdAt', 'updatedAt'] });
    }
  }
  return { favourites, deleted, tombstone, items, extras };
}

/** Rough Firestore storage projection (documented formula; not billing). */
export function projectStorage(docs) {
  const size = (v) => {
    if (v === null || v === undefined) return 1;
    if (typeof v === 'string') return Buffer.byteLength(v) + 1;
    if (typeof v === 'number') return 8;
    if (typeof v === 'boolean') return 1;
    if (Array.isArray(v)) return v.reduce((s, x) => s + size(x), 0);
    return Object.entries(v).reduce((s, [k, x]) => s + Buffer.byteLength(k) + 1 + size(x), 0);
  };
  let docBytes = 0;
  let indexBytes = 0;
  for (const d of docs) {
    const name = d.path.split('/').reduce((s, seg) => s + Buffer.byteLength(seg) + 1, 16);
    const fields = size(d.data) + (d.serverTime?.length ?? 0) * (8 + 10);
    docBytes += name + fields + 32;
    // Automatic single-field indexes: ascending + descending entries per scalar field
    // (excluding exempted fields), approximated.
    const indexed = Object.entries(d.data).filter(([k, v]) => !Array.isArray(v) && !['search', 'name', 'key', 'ingredients', 'steps'].includes(k));
    indexBytes += indexed.reduce((s, [k, v]) => s + 2 * (name + Buffer.byteLength(k) + size(v) + 32), 0);
  }
  return { docBytes, indexBytes };
}
