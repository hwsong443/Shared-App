#!/usr/bin/env node
// Seeds SYNTHETIC demo data into the local emulators. Refuses any non-demo project or non-local host.
import { DEMO_TIME_ZONE, DEMO_USERS, FIXTURE_A, FIXTURE_B, FIXTURE_DATE, HOUSEHOLD_ID, OUTSIDER, RECIPES, itemDocId } from '../fixtures/demo-data.mjs';
import { assertDemoTarget, clearAuth, clearFirestore, commit, createUser, getDocRaw } from './emulator-rest.mjs';

const H = `households/${HOUSEHOLD_ID}`;
const norm = (s) => s.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLocaleLowerCase('en-GB');

export function recipeDocs(recipes = RECIPES, uid = DEMO_USERS[0].uid) {
  const docs = [];
  for (const r of recipes) {
    docs.push({
      path: `${H}/recipeVersions/${r.versionId}`,
      data: { id: r.versionId, recipeId: r.id, name: r.name, servings: r.servings, minutes: r.minutes, ingredients: r.ingredients, steps: r.steps, createdBy: uid, schemaVersion: 1 },
      serverTime: ['createdAt'],
    });
    docs.push({
      path: `${H}/recipes/${r.id}`,
      data: {
        id: r.id,
        name: r.name,
        nameKey: norm(r.name),
        search: [norm(r.name), ...r.ingredients.map((i) => norm(i.name))].join(' · '),
        minutes: r.minutes,
        servings: r.servings,
        ingredientCount: r.ingredients.length,
        currentVersionId: r.versionId,
        changeId: `seed-${r.id}`,
        baseChangeId: null,
        deleted: false,
        deletedAt: null,
        updatedBy: uid,
        schemaVersion: 1,
      },
      serverTime: ['createdAt', 'updatedAt'],
    });
    docs.push({ path: `${H}/favourites/${r.id}`, data: { recipeId: r.id, favourite: !!r.favourite, updatedBy: uid }, serverTime: ['updatedAt'] });
  }
  return docs;
}

export function dayDocs(fixture, dateKey, uid = DEMO_USERS[0].uid) {
  const docs = [];
  for (const m of fixture.meals) {
    const r = RECIPES.find((x) => x.id === m.recipeId);
    const id = `${dateKey}_${m.slot}`;
    docs.push({
      path: `${H}/meals/${id}`,
      data: { id, dateKey, slot: m.slot, recipeId: r.id, versionId: r.versionId, servings: m.servings, changeId: `seed-${id}`, baseChangeId: null, updatedBy: uid, schemaVersion: 1 },
      serverTime: ['updatedAt'],
    });
  }
  for (const [name, dim, amount] of fixture.purchases ?? []) {
    const key = `${name}|${dim}`;
    const id = itemDocId(dateKey, key);
    docs.push({ path: `${H}/shopItems/${id}`, data: { id, dateKey, key, purchased: amount, checked: false, adjust: null, excluded: false, updatedBy: uid }, serverTime: ['updatedAt'] });
  }
  return docs;
}

export function householdDocs(members = DEMO_USERS.map((u) => u.uid), timeZone = DEMO_TIME_ZONE) {
  return [
    // Owner-provisioned allowlist: exactly two UIDs. Clients can never read or write it.
    { path: 'private/household', data: { members } },
    { path: H, data: { name: 'Demo household', timeZone, schemaVersion: 1 } },
  ];
}

/**
 * @param {{ authHost: string, fsHost: string, projectId: string, fixture?: 'a'|'b'|'none'|'empty', dates?: string[], reset?: boolean, ifEmpty?: boolean, outsider?: boolean, resetAuth?: boolean }} o
 */
export async function seed(o) {
  assertDemoTarget(o.projectId, o.authHost, o.fsHost);
  if (o.ifEmpty && (await getDocRaw(o.fsHost, o.projectId, 'private/household'))) return { seeded: false };
  if (o.reset) {
    await clearFirestore(o.fsHost, o.projectId);
    if (o.resetAuth !== false) await clearAuth(o.authHost, o.projectId);
  }
  for (const u of DEMO_USERS) await createUser(o.authHost, o.projectId, u);
  if (o.outsider !== false) await createUser(o.authHost, o.projectId, OUTSIDER);
  // 'empty': only the account/membership/household setup (no library, plan or shopping data).
  if (o.fixture === 'empty') {
    await commit(o.fsHost, o.projectId, householdDocs());
    return { seeded: true };
  }
  const fixture = o.fixture === 'b' ? FIXTURE_B : o.fixture === 'none' ? { meals: [], purchases: [] } : FIXTURE_A;
  const docs = [...householdDocs(), ...recipeDocs()];
  for (const d of o.dates?.length ? o.dates : [FIXTURE_DATE]) docs.push(...dayDocs(fixture, d));
  await commit(o.fsHost, o.projectId, docs);
  return { seeded: true };
}

// CLI
if (typeof process !== 'undefined' && import.meta.url === `file://${process.argv[1]}`) {
  const arg = (n, d) => {
    const i = process.argv.indexOf(`--${n}`);
    return i > 0 ? process.argv[i + 1] : d;
  };
  const projectId = arg('project', 'demo-meal-planner');
  const res = await seed({
    projectId,
    authHost: arg('auth', '127.0.0.1:9099'),
    fsHost: arg('firestore', '127.0.0.1:8080'),
    fixture: arg('fixture', 'a'),
    dates: (arg('dates', '') || '').split(',').filter(Boolean),
    reset: process.argv.includes('--reset'),
    ifEmpty: process.argv.includes('--if-empty'),
  }).catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
  console.info(res.seeded ? `Seeded demo data into ${projectId}.` : 'Demo data already present — kept it.');
}
