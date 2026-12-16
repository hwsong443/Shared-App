/**
 * Firestore Security Rules tests against the real emulator with the shipped rules.
 * Run via `npm run test:local` (starts isolated emulators) — not part of `npm run check`.
 */
import { assertFails, assertSucceeds, initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest';
import { doc, getDoc, getDocs, collection, serverTimestamp, setDoc, updateDoc, deleteDoc, writeBatch, Timestamp, type Firestore } from 'firebase/firestore';

const PROJECT = process.env.MP_TEST_PROJECT ?? 'demo-meal-planner-test';
const [host, port] = (process.env.FIRESTORE_EMULATOR_HOST ?? '127.0.0.1:8180').split(':');
const A = 'uid-alex';
const B = 'uid-sam';
const C = 'uid-outsider';
const H = 'households/shared';

let env: RulesTestEnvironment;

beforeAll(async () => {
  env = await initializeTestEnvironment({
    projectId: PROJECT,
    firestore: { rules: readFileSync('firestore.rules', 'utf8'), host: host!, port: Number(port) },
  });
});
afterAll(async () => env?.cleanup());

const version = (id: string, recipeId: string, uid: string) => ({
  id,
  recipeId,
  name: 'Lemon orzo',
  servings: 2,
  minutes: 15,
  ingredients: [{ id: 'i1', name: 'Orzo', qty: '160', unit: 'g', text: null }],
  steps: ['Boil the orzo until tender, then drain.'],
  createdBy: uid,
  createdAt: serverTimestamp(),
  schemaVersion: 1,
});
const head = (id: string, versionId: string, uid: string, changeId: string, baseChangeId: string | null, extra: Record<string, unknown> = {}) => ({
  id,
  name: 'Lemon orzo',
  nameKey: 'lemon orzo',
  search: 'lemon orzo · orzo',
  minutes: 15,
  servings: 2,
  ingredientCount: 1,
  currentVersionId: versionId,
  changeId,
  baseChangeId,
  deleted: false,
  deletedAt: null,
  createdAt: serverTimestamp(),
  updatedBy: uid,
  updatedAt: serverTimestamp(),
  schemaVersion: 1,
  ...extra,
});
const headUpdate = (...args: Parameters<typeof head>) => {
  const { createdAt: _omit, ...rest } = head(...args);
  return rest;
};
const meal = (dateKey: string, slot: string, uid: string, changeId: string, baseChangeId: string | null, recipe: { r: string; v: string; s: number } | null) => ({
  id: `${dateKey}_${slot}`,
  dateKey,
  slot,
  recipeId: recipe?.r ?? null,
  versionId: recipe?.v ?? null,
  servings: recipe?.s ?? null,
  changeId,
  baseChangeId,
  updatedBy: uid,
  updatedAt: serverTimestamp(),
  schemaVersion: 1,
});

async function seed(members: unknown = [A, B]) {
  // null = no allowlist document at all
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    if (members !== null) await setDoc(doc(db, 'private/household'), { members });
    await setDoc(doc(db, H), { name: 'Test', timeZone: 'Europe/London', schemaVersion: 1 });
    await setDoc(doc(db, `${H}/recipeVersions/v1`), { ...version('v1', 'r1', A), createdAt: Timestamp.now() });
    await setDoc(doc(db, `${H}/recipes/r1`), { ...head('r1', 'v1', A, 'c1', null), createdAt: Timestamp.now(), updatedAt: Timestamp.now() });
    await setDoc(doc(db, `${H}/meals/2026-12-15_dinner`), { ...meal('2026-12-15', 'dinner', A, 'm1', null, { r: 'r1', v: 'v1', s: 2 }), updatedAt: Timestamp.now() });
    await setDoc(doc(db, `${H}/status/usage`), { source: 'test', checkedAt: Timestamp.now(), reads: 1 });
  });
}

const as = (uid: string | null): Firestore => (uid ? env.authenticatedContext(uid).firestore() : env.unauthenticatedContext().firestore()) as unknown as Firestore;

describe('membership', () => {
  beforeEach(() => seed());
  it('both authorised users can read household data', async () => {
    await assertSucceeds(getDoc(doc(as(A), H)));
    await assertSucceeds(getDoc(doc(as(B), `${H}/recipes/r1`)));
    await assertSucceeds(getDocs(collection(as(B), `${H}/meals`)));
  });
  it('signed-out and a third signed-in user are denied', async () => {
    await assertFails(getDoc(doc(as(null), H)));
    await assertFails(getDoc(doc(as(C), H)));
    await assertFails(getDocs(collection(as(C), `${H}/recipes`)));
    await assertFails(setDoc(doc(as(C), `${H}/favourites/r1`), { recipeId: 'r1', favourite: true, updatedBy: C, updatedAt: serverTimestamp() }));
  });
  it('no client can read or modify the allowlist', async () => {
    await assertFails(getDoc(doc(as(A), 'private/household')));
    await assertFails(setDoc(doc(as(A), 'private/household'), { members: [A, C] }));
    await assertFails(updateDoc(doc(as(B), 'private/household'), { members: [B, C] }));
  });
  it('other households and unknown paths are denied', async () => {
    await assertFails(getDoc(doc(as(A), 'households/other')));
    await assertFails(setDoc(doc(as(A), 'anything/else'), { x: 1 }));
    await assertFails(setDoc(doc(as(A), `${H}/unknown/x`), { x: 1 }));
  });
});

describe('invalid allowlist denies everything', () => {
  for (const [name, members] of [
    ['missing', null],
    ['one member', [A]],
    ['three members', [A, B, C]],
    ['duplicate', [A, A]],
    ['empty string', [A, '']],
    ['not a list', 'uid-alex'],
  ] as const) {
    it(name, async () => {
      await seed(members);
      await assertFails(getDoc(doc(as(A), H)));
    });
  }
});

describe('recipes and immutable versions', () => {
  beforeEach(() => seed());
  it('creates a version and head atomically', async () => {
    const db = as(B);
    const b = writeBatch(db);
    b.set(doc(db, `${H}/recipeVersions/v2`), version('v2', 'r2', B));
    b.set(doc(db, `${H}/recipes/r2`), head('r2', 'v2', B, 'c2', null));
    await assertSucceeds(b.commit());
  });
  it('rejects a head whose version does not exist or belongs to another recipe', async () => {
    await assertFails(setDoc(doc(as(A), `${H}/recipes/r3`), head('r3', 'nope', A, 'c3', null)));
    await assertFails(setDoc(doc(as(A), `${H}/recipes/r3`), head('r3', 'v1', A, 'c3', null)));
  });
  it('versions are immutable and cannot be deleted', async () => {
    await assertFails(updateDoc(doc(as(A), `${H}/recipeVersions/v1`), { name: 'Changed' }));
    await assertFails(setDoc(doc(as(A), `${H}/recipeVersions/v1`), version('v1', 'r1', A)));
    await assertFails(deleteDoc(doc(as(A), `${H}/recipeVersions/v1`)));
  });
  it('author must be the signed-in user', async () => {
    await assertFails(setDoc(doc(as(A), `${H}/recipeVersions/v9`), version('v9', 'r1', B)));
  });
  it('accepts an edit based on the current change and rejects a stale one', async () => {
    const db = as(A);
    const ok = writeBatch(db);
    ok.set(doc(db, `${H}/recipeVersions/v2`), version('v2', 'r1', A));
    ok.set(doc(db, `${H}/recipes/r1`), headUpdate('r1', 'v2', A, 'c2', 'c1'), { merge: true });
    await assertSucceeds(ok.commit());
    // Sam edited from c1 while offline — now stale.
    const sam = as(B);
    const stale = writeBatch(sam);
    stale.set(doc(sam, `${H}/recipeVersions/v3`), version('v3', 'r1', B));
    stale.set(doc(sam, `${H}/recipes/r1`), headUpdate('r1', 'v3', B, 'c3', 'c1'), { merge: true });
    await assertFails(stale.commit());
  });
  it('soft delete and restore follow the change chain; hard delete is denied', async () => {
    const db = as(B);
    await assertSucceeds(setDoc(doc(db, `${H}/recipes/r1`), { changeId: 'd1', baseChangeId: 'c1', deleted: true, deletedAt: serverTimestamp(), updatedBy: B, updatedAt: serverTimestamp() }, { merge: true }));
    await assertFails(setDoc(doc(db, `${H}/recipes/r1`), { changeId: 'd2', baseChangeId: 'c1', deleted: false, deletedAt: null, updatedBy: B, updatedAt: serverTimestamp() }, { merge: true }));
    await assertSucceeds(setDoc(doc(db, `${H}/recipes/r1`), { changeId: 'd2', baseChangeId: 'd1', deleted: false, deletedAt: null, updatedBy: B, updatedAt: serverTimestamp() }, { merge: true }));
    await assertFails(deleteDoc(doc(db, `${H}/recipes/r1`)));
  });
  it('rejects bad fields, bounds and spoofed metadata', async () => {
    const db = as(A);
    const mk = (extra: Record<string, unknown>) => {
      const b = writeBatch(db);
      b.set(doc(db, `${H}/recipeVersions/vx`), version('vx', 'rx', A));
      b.set(doc(db, `${H}/recipes/rx`), head('rx', 'vx', A, 'cx', null, extra));
      return b.commit();
    };
    await assertFails(mk({ servings: 0 }));
    await assertFails(mk({ minutes: 'soon' }));
    await assertFails(mk({ name: '' }));
    await assertFails(mk({ updatedBy: B }));
    await assertFails(mk({ mealType: 'dinner' }));
    await assertFails(mk({ baseChangeId: 'something' }));
  });
});

describe('meals', () => {
  beforeEach(() => seed());
  it('sets an empty slot and replaces with the current change', async () => {
    await assertSucceeds(setDoc(doc(as(A), `${H}/meals/2026-12-15_lunch`), meal('2026-12-15', 'lunch', A, 'n1', null, { r: 'r1', v: 'v1', s: 2 })));
    await assertSucceeds(setDoc(doc(as(B), `${H}/meals/2026-12-15_dinner`), meal('2026-12-15', 'dinner', B, 'm2', 'm1', null)));
  });
  it('rejects stale slot edits, including offline replays', async () => {
    await assertFails(setDoc(doc(as(B), `${H}/meals/2026-12-15_dinner`), meal('2026-12-15', 'dinner', B, 'm9', null, null)));
    await assertFails(setDoc(doc(as(B), `${H}/meals/2026-12-15_dinner`), meal('2026-12-15', 'dinner', B, 'm9', 'old', null)));
  });
  it('rejects mismatched ids, bad slots, and unknown versions', async () => {
    await assertFails(setDoc(doc(as(A), `${H}/meals/2026-12-15_lunch`), meal('2026-12-16', 'lunch', A, 'n1', null, null)));
    await assertFails(setDoc(doc(as(A), `${H}/meals/2026-12-15_brunch`), meal('2026-12-15', 'brunch', A, 'n1', null, null)));
    await assertFails(setDoc(doc(as(A), `${H}/meals/2026-12-15_lunch`), meal('2026-12-15', 'lunch', A, 'n1', null, { r: 'r1', v: 'missing', s: 2 })));
    await assertFails(setDoc(doc(as(A), `${H}/meals/2026-12-15_lunch`), meal('2026-12-15', 'lunch', A, 'n1', null, { r: 'r1', v: 'v1', s: 0 })));
  });
  it('a move is atomic: one stale half fails the whole batch', async () => {
    const db = as(A);
    const b = writeBatch(db);
    b.set(doc(db, `${H}/meals/2026-12-15_dinner`), meal('2026-12-15', 'dinner', A, 'm2', 'm1', null));
    b.set(doc(db, `${H}/meals/2026-12-16_dinner`), meal('2026-12-16', 'dinner', A, 'k1', 'stale', { r: 'r1', v: 'v1', s: 2 }));
    await assertFails(b.commit());
    let recipeId: unknown;
    await env.withSecurityRulesDisabled(async (ctx) => {
      recipeId = (await getDoc(doc(ctx.firestore() as unknown as Firestore, `${H}/meals/2026-12-15_dinner`))).get('recipeId');
    });
    if (recipeId !== 'r1') throw new Error('source half was applied despite failure');
  });
});

describe('shopping state', () => {
  beforeEach(() => seed());
  const item = (uid: string, extra: Record<string, unknown> = {}) => ({
    id: '2026-12-15~basil%7Cu%3Abunch',
    dateKey: '2026-12-15',
    key: 'basil|u:bunch',
    purchased: '1',
    checked: false,
    adjust: null,
    excluded: false,
    updatedBy: uid,
    updatedAt: serverTimestamp(),
    ...extra,
  });
  it('writes valid item states and rejects invalid quantities or date mismatch', async () => {
    await assertSucceeds(setDoc(doc(as(A), `${H}/shopItems/2026-12-15~basil%7Cu%3Abunch`), item(A)));
    await assertSucceeds(setDoc(doc(as(B), `${H}/shopItems/2026-12-15~basil%7Cu%3Abunch`), { purchased: null, updatedBy: B, updatedAt: serverTimestamp() }, { merge: true }));
    await assertFails(setDoc(doc(as(A), `${H}/shopItems/2026-12-15~x`), item(A, { id: '2026-12-15~x', purchased: '-5' })));
    await assertFails(setDoc(doc(as(A), `${H}/shopItems/2026-12-16~x`), item(A, { id: '2026-12-16~x' })));
    await assertFails(deleteDoc(doc(as(A), `${H}/shopItems/2026-12-15~basil%7Cu%3Abunch`)));
  });
  it('F05: sparse first writes from two phones both survive; present values are still validated', async () => {
    const id = '2026-12-15~chicken%7Cmass';
    const ident = { id, dateKey: '2026-12-15', key: 'chicken|mass' };
    await assertSucceeds(setDoc(doc(as(A), `${H}/shopItems/${id}`), { ...ident, purchased: '500', updatedBy: A, updatedAt: serverTimestamp() }, { merge: true }));
    await assertSucceeds(setDoc(doc(as(B), `${H}/shopItems/${id}`), { ...ident, adjust: '100', updatedBy: B, updatedAt: serverTimestamp() }, { merge: true }));
    let data: Record<string, unknown> | undefined;
    await env.withSecurityRulesDisabled(async (ctx) => {
      data = (await getDoc(doc(ctx.firestore() as unknown as Firestore, `${H}/shopItems/${id}`))).data();
    });
    if (data?.purchased !== '500' || data?.adjust !== '100') throw new Error(`lost a concurrent field: ${JSON.stringify(data)}`);
    // Explicit resets are allowed; invalid present values and missing identity are not.
    await assertSucceeds(setDoc(doc(as(A), `${H}/shopItems/${id}`), { ...ident, purchased: null, excluded: false, updatedBy: A, updatedAt: serverTimestamp() }, { merge: true }));
    await assertFails(setDoc(doc(as(A), `${H}/shopItems/2026-12-15~x`), { id: '2026-12-15~x', dateKey: '2026-12-15', key: 'x|mass', checked: 'yes', updatedBy: A, updatedAt: serverTimestamp() }));
    await assertFails(setDoc(doc(as(A), `${H}/shopItems/2026-12-15~y`), { id: '2026-12-15~y', dateKey: '2026-12-15', key: 'y|mass', adjust: '1.5', updatedBy: A, updatedAt: serverTimestamp() }));
    await assertFails(setDoc(doc(as(A), `${H}/shopItems/2026-12-15~z`), { id: '2026-12-15~z', key: 'z|mass', purchased: '1', updatedBy: A, updatedAt: serverTimestamp() }));
    await assertFails(setDoc(doc(as(C), `${H}/shopItems/${id}`), { ...ident, purchased: '1', updatedBy: C, updatedAt: serverTimestamp() }, { merge: true }));
  });

  it('extras: create, edit, soft delete; immutable creator', async () => {
    const e = { id: 'e1', dateKey: '2026-12-15', name: 'Washing-up liquid', qty: '1', unit: '', text: null, purchased: false, deleted: false, createdAt: serverTimestamp(), createdBy: A, updatedBy: A, updatedAt: serverTimestamp() };
    await assertSucceeds(setDoc(doc(as(A), `${H}/shopExtras/e1`), e));
    await assertSucceeds(setDoc(doc(as(B), `${H}/shopExtras/e1`), { deleted: true, updatedBy: B, updatedAt: serverTimestamp() }, { merge: true }));
    await assertFails(setDoc(doc(as(B), `${H}/shopExtras/e1`), { createdBy: B, updatedBy: B, updatedAt: serverTimestamp() }, { merge: true }));
    await assertFails(setDoc(doc(as(A), `${H}/shopExtras/e2`), { ...e, id: 'e2', name: '' }));
  });
});

describe('usage and metadata', () => {
  beforeEach(() => seed());
  it('usage summary is read-only to the app', async () => {
    await assertSucceeds(getDoc(doc(as(A), `${H}/status/usage`)));
    await assertFails(setDoc(doc(as(A), `${H}/status/usage`), { reads: 0 }));
    await assertFails(setDoc(doc(as(A), `${H}/status/monitor`), { x: 1 }));
  });
  it('members may change only the time zone', async () => {
    await assertSucceeds(updateDoc(doc(as(A), H), { timeZone: 'Europe/Paris', updatedBy: A, updatedAt: serverTimestamp() }));
    await assertFails(updateDoc(doc(as(A), H), { name: 'Mine', updatedBy: A, updatedAt: serverTimestamp() }));
    await assertFails(deleteDoc(doc(as(A), H)));
  });
});
