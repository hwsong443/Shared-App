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

export function generate(uid) {
  const rand = rng(42);
  const H = 'households/shared';
  const recipes = [];
  const versions = [];
  // 365 recipes × 10 versions = 3,650, plus 3 more = 3,653 versions.
  for (let r = 0; r < 365; r++) {
    const n = r < 3 ? 11 : 10;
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
  for (const dateKey of dateKeys()) {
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
