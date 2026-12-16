import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { DEMO_USERS, FIXTURE_DATE, OUTSIDER, RECIPES } from '../fixtures/demo-data.mjs';
import { commit, getDocRaw } from '../scripts/emulator-rest.mjs';
import { seed } from '../scripts/seed.mjs';

export const env = {
  projectId: process.env.MP_TEST_PROJECT ?? 'demo-meal-planner-test',
  authHost: process.env.FIREBASE_AUTH_EMULATOR_HOST ?? '127.0.0.1:9199',
  fsHost: process.env.FIRESTORE_EMULATOR_HOST ?? '127.0.0.1:8180',
};

export const ALEX = DEMO_USERS[0]!;
export const SAM = DEMO_USERS[1]!;
export { OUTSIDER, FIXTURE_DATE };

/** Fresh, deterministic data for each test. */
export async function reseed(fixture: 'a' | 'b' | 'none' | 'empty' = 'a', opts: { keepAuth?: boolean } = {}) {
  await seed({ ...env, fixture, reset: true, resetAuth: !opts.keepAuth, dates: [FIXTURE_DATE] });
}

/** Freezes wall-clock time at noon on Tuesday 15 December 2026 (Europe/London), leaving timers real. */
export async function freezeDate(page: Page) {
  await page.clock.setFixedTime(new Date('2026-12-15T12:00:00Z'));
}

export async function signIn(page: Page, user: { email: string; password: string }, opts: { freeze?: boolean } = {}) {
  if (opts.freeze !== false) await freezeDate(page);
  await page.goto('/');
  await page.getByLabel('Email').fill(user.email);
  await page.getByLabel('Password').fill(user.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

export async function signedInContext(browser: Browser, user: { email: string; password: string }, viewport = { width: 402, height: 874 }): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  await signIn(page, user);
  await expect(page.getByTestId('today')).toBeVisible();
  return { context, page };
}

export async function waitSynced(page: Page) {
  await expect(page.getByTestId('sync-badge').first()).toHaveAttribute('data-state', 'synced', { timeout: 20_000 });
}

export async function goTab(page: Page, name: 'Today' | 'Recipes' | 'Plan' | 'Shop') {
  await page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name }).click();
}

// ---------- meal-cell fixture (F01-F04, F12) ----------

const H = 'households/shared';
export const D = FIXTURE_DATE; // household-local fixed date (Tue 15 Dec 2026)
export const D1 = '2026-12-16'; // D+1
export const HD = '2027-02-10'; // outside the watched week and the warmed range
/** Meals A/B/C (not users): A = Pesto rigatoni pinned v1, B = Chicken tacos, C = Tomato soup. */
export const A = { recipeId: 'rcp-pesto-rigatoni', name: 'Pesto rigatoni', v1: 'ver-pesto-rigatoni-1', v2: 'ver-pesto-rigatoni-2' };
export const B = { recipeId: 'rcp-chicken-tacos', name: 'Chicken tacos', v1: 'ver-chicken-tacos-1' };
export const C = { recipeId: 'rcp-tomato-soup', name: 'Tomato soup', v1: 'ver-tomato-soup-1' };

const cellDoc = (dateKey: string, slot: string, recipe: { recipeId: string; v1: string } | null, servings: number | null, changeId: string) => ({
  path: `${H}/meals/${dateKey}_${slot}`,
  data: { id: `${dateKey}_${slot}`, dateKey, slot, recipeId: recipe?.recipeId ?? null, versionId: recipe?.v1 ?? null, servings, changeId, baseChangeId: null, updatedBy: ALEX.uid, schemaVersion: 1 },
  serverTime: ['updatedAt'],
});

/** D lunch = A(v1, 2), D dinner = B(4); library A is at a different v2 (so a silent upgrade is visible). */
export async function seedMealFixture(extra: { cleared?: string[] } = {}) {
  await reseed('none');
  const r = RECIPES.find((x: { id: string }) => x.id === A.recipeId)!;
  const v2 = { id: A.v2, recipeId: A.recipeId, name: 'Pesto rigatoni', servings: 2, minutes: 20, ingredients: [...r.ingredients.slice(0, 2), { id: 'i9', name: 'Pine nuts', qty: '30', unit: 'g', text: null }], steps: r.steps, createdBy: ALEX.uid, schemaVersion: 1 };
  const docs = [
    { path: `${H}/recipeVersions/${A.v2}`, data: v2, serverTime: ['createdAt'] },
    cellDoc(D, 'lunch', A, 2, 'seed-a'),
    cellDoc(D, 'dinner', B, 4, 'seed-b'),
    ...(extra.cleared ?? []).map((c) => cellDoc(c.split('_')[0]!, c.split('_')[1]!, null, null, `seed-cleared-${c}`)),
  ];
  await commit(env.fsHost, env.projectId, docs);
  // Point the library head at v2 (meal stays pinned to v1).
  await commit(env.fsHost, env.projectId, [{ path: `${H}/recipes/${A.recipeId}`, data: { ...(await headData(A.recipeId)), currentVersionId: A.v2, changeId: 'seed-a-v2' }, serverTime: ['updatedAt'] }]);
}

async function headData(recipeId: string) {
  const raw = await getDocRaw(env.fsHost, env.projectId, `${H}/recipes/${recipeId}`);
  return decodeFields(raw.fields);
}

function decode(v: Record<string, unknown>): unknown {
  if ('stringValue' in v) return v.stringValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('booleanValue' in v) return v.booleanValue;
  if ('nullValue' in v) return null;
  if ('doubleValue' in v) return v.doubleValue;
  if ('timestampValue' in v) return v.timestampValue;
  if ('arrayValue' in v) return ((v.arrayValue as { values?: Record<string, unknown>[] }).values ?? []).map(decode);
  if ('mapValue' in v) return decodeFields((v.mapValue as { fields?: Record<string, Record<string, unknown>> }).fields ?? {});
  return undefined;
}
export function decodeFields(fields: Record<string, Record<string, unknown>> = {}): Record<string, unknown> {
  return Object.fromEntries(Object.entries(fields).filter(([k]) => !['createdAt', 'updatedAt', 'deletedAt'].includes(k)).map(([k, v]) => [k, decode(v)]));
}

/** Server truth for a cell (owner read, bypassing rules). null = no document. */
export async function serverCell(dateKey: string, slot: string): Promise<{ recipeId: string | null; versionId: string | null; servings: number | null; changeId: string } | null> {
  const raw = await getDocRaw(env.fsHost, env.projectId, `${H}/meals/${dateKey}_${slot}`);
  return raw ? (decodeFields(raw.fields) as never) : null;
}
export async function serverDoc(path: string) {
  const raw = await getDocRaw(env.fsHost, env.projectId, `${H}/${path}`);
  return raw ? decodeFields(raw.fields) : null;
}

/** Opens Plan on a date via deep link (works for any date, including H). */
export async function openPlan(page: Page, dateKey: string) {
  await page.goto(`/plan?d=${dateKey}`);
  await expect(page.getByTestId('plan')).toBeVisible();
}

/** Opens the slot menu and the move dialog, chooses a destination and waits for it to resolve. */
export async function startMove(page: Page, slot: 'lunch' | 'dinner', toDate: string, toSlot: 'lunch' | 'dinner', expectKind: string) {
  await page.getByTestId(`meal-${slot}`).getByRole('button', { name: /options/ }).click();
  await page.getByRole('button', { name: 'Move to another day or slot' }).click();
  await page.getByLabel('Date', { exact: true }).fill(toDate);
  await page.getByRole('radio', { name: toSlot === 'lunch' ? 'Lunch' : 'Dinner' }).check();
  await expect(page.getByTestId('move-dest-status')).toHaveAttribute('data-kind', expectKind, { timeout: 15_000 });
}

/** Sets a slot through the Picker UI on the given date. */
export async function chooseRecipe(page: Page, dateKey: string, slot: 'lunch' | 'dinner', name: string) {
  await openPlan(page, dateKey);
  const card = page.getByTestId(`meal-${slot}`);
  const choose = card.getByRole('button', { name: 'Choose recipe' });
  // Wait until the slot has resolved (empty or planned), not while it is still loading.
  await expect(choose.or(card.getByRole('button', { name: /options/ }))).toBeVisible({ timeout: 15_000 });
  if (await choose.count()) await choose.click();
  else {
    await card.getByRole('button', { name: /options/ }).click();
    await page.getByRole('button', { name: 'Replace recipe' }).click();
  }
  await page.getByTestId('pick-row').filter({ hasText: name }).click();
  await page.getByTestId('add-to-slot').click();
  const replace = page.getByRole('button', { name: 'Replace', exact: true });
  if (await replace.isVisible().catch(() => false)) await replace.click();
  await expect(page.getByTestId(`meal-${slot}`)).toContainText(name);
}

/**
 * B1: readiness barrier before an offline reload. The service worker that will answer the
 * navigation must be ACTIVATED with the app shell precached (worker readiness alone does not prove
 * the precache is complete), and Firestore must have flushed the current state to IndexedDB is the
 * caller's job (wait for the expected UI/pending state first). Never waits for server
 * acknowledgement of an intentionally offline write.
 */
export async function waitForOfflineShell(page: Page) {
  await page.waitForFunction(
    async () => {
      const reg = await navigator.serviceWorker?.getRegistration();
      if (reg?.active?.state !== 'activated') return false;
      for (const name of await caches.keys()) {
        const c = await caches.open(name);
        for (const req of await c.keys()) if (new URL(req.url).pathname === '/index.html') return true;
      }
      return false;
    },
    null,
    { timeout: 30_000, polling: 100 },
  );
}

/**
 * Disconnects and reloads, then proves a FRESH document booted offline (not the previous DOM),
 * served by the service worker, with the browser reporting no connection.
 */
export async function offlineReload(page: Page) {
  await waitForOfflineShell(page);
  await page.evaluate(() => ((window as unknown as { __mpPrevDoc?: boolean }).__mpPrevDoc = true));
  await page.context().setOffline(true);
  await page.reload();
  await page.waitForFunction(() => document.readyState !== 'loading');
  const fresh = await page.evaluate(() => ({
    prev: (window as unknown as { __mpPrevDoc?: boolean }).__mpPrevDoc === true,
    online: navigator.onLine,
    controlled: !!navigator.serviceWorker?.controller,
  }));
  expect(fresh.prev, 'the previous document survived; the reload did not happen').toBe(false);
  expect(fresh.online).toBe(false);
  expect(fresh.controlled, 'the offline document was not served by the service worker').toBe(true);
}

/** Test-only cache eviction: removes documents from the Firestore SDK's IndexedDB remote-document cache. */
export async function evictCached(page: Page, docs: { collection: string; id: string }[]) {
  const removed = await page.evaluate(async (targets) => {
    const name = (await indexedDB.databases()).map((d) => d.name ?? '').find((n) => n.startsWith('firestore/') && n.endsWith('/main'));
    if (!name) return -1;
    const db: IDBDatabase = await new Promise((res, rej) => {
      const q = indexedDB.open(name);
      q.onsuccess = () => res(q.result);
      q.onerror = () => rej(q.error);
    });
    const tx = db.transaction('remoteDocumentsV14', 'readwrite');
    const st = tx.objectStore('remoteDocumentsV14');
    let n = 0;
    await new Promise<void>((res) => {
      const cur = st.openCursor();
      cur.onsuccess = () => {
        const c = cur.result;
        if (!c) return res();
        const [, group, , id] = c.primaryKey as [string[], string, unknown, string];
        if (targets.some((t) => t.collection === group && t.id === id)) {
          c.delete();
          n++;
        }
        c.continue();
      };
    });
    await new Promise((res) => (tx.oncomplete = res));
    db.close();
    return n;
  }, docs);
  expect(removed, 'evicted cache entries').toBe(docs.length);
}
