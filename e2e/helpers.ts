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
 * B1: the app shell can serve an offline navigation: the registration is ACTIVATED and its
 * precache holds /index.html (the navigation fallback for every app route, query strings
 * included) plus every script and stylesheet the current document uses.
 */
export async function waitForOfflineShell(page: Page) {
  await page.waitForFunction(
    async () => {
      const reg = await navigator.serviceWorker?.getRegistration();
      if (reg?.active?.state !== 'activated' || reg.scope !== `${location.origin}/`) return false;
      const need = new Set(['/index.html']);
      document.querySelectorAll<HTMLScriptElement>('script[src]').forEach((e) => need.add(new URL(e.src).pathname));
      document.querySelectorAll<HTMLLinkElement>('link[rel=stylesheet][href]').forEach((e) => need.add(new URL(e.href).pathname));
      for (const name of await caches.keys()) {
        const c = await caches.open(name);
        for (const req of await c.keys()) need.delete(new URL(req.url).pathname);
      }
      return need.size === 0;
    },
    null,
    { timeout: 30_000, polling: 100 },
  );
}

/** Service-worker state of the current document, for assertions and failure diagnostics. */
const workerState = (page: Page) =>
  page.evaluate(async () => {
    const reg = await navigator.serviceWorker?.getRegistration();
    return {
      url: location.pathname + location.search,
      online: navigator.onLine,
      controller: navigator.serviceWorker?.controller?.scriptURL ?? null,
      scope: reg?.scope ?? null,
      active: reg?.active?.state ?? null,
      waiting: reg?.waiting?.state ?? null,
      installing: reg?.installing?.state ?? null,
    };
  });

/**
 * B1: call while ONLINE, before any offline edit. With `registerType: 'prompt'` the worker never
 * claims open pages, so the document that registered it (and any document whose navigation began
 * before activation) is NOT controlled. Evidence: in Chromium, 7 of 11 offline-reload call sites
 * started from an uncontrolled page; in CI WebKit (run 49853846032), an online page.reload() of an
 * uncontrolled page still produced an uncontrolled page for 30 s, i.e. WebKit did not route that
 * reload through the worker. A new navigation to the same route does go through the worker, so
 * readiness is obtained with page.goto (the selected date is kept in session storage).
 */
export async function ensureOfflineReady(page: Page) {
  const s0 = await workerState(page);
  expect(s0.online, 'ensureOfflineReady must run before disconnecting').toBe(true);
  await waitForOfflineShell(page);
  if (!(await workerState(page)).controller) {
    await page.goto(new URL(page.url()).pathname + new URL(page.url()).search);
    await page
      .waitForFunction(() => !!navigator.serviceWorker?.controller, null, { timeout: 15_000 })
      .catch(async (e: Error) => {
        throw new Error(`still not controlled after a new navigation: ${JSON.stringify(await workerState(page))}`, { cause: e });
      });
    await waitForOfflineShell(page);
  }
  const s = await workerState(page);
  expect(s.controller, `document not controlled: ${JSON.stringify(s)}`).toBe(`${new URL(page.url()).origin}/sw.js`);
}

/**
 * Restarts the app while OFFLINE and proves a FRESH document booted (not the previous DOM),
 * served by the same service worker, with the browser still offline. The current document must
 * already be controlled (ensureOfflineReady before disconnecting); if the caller is still online,
 * this prepares and disconnects first. A failed reload is rethrown with bounded diagnostics.
 */
export async function offlineReload(page: Page) {
  if ((await workerState(page)).online) {
    await ensureOfflineReady(page);
    await page.context().setOffline(true);
  }
  await waitForOfflineShell(page);
  const before = await workerState(page);
  expect(before.controller, `offline reload from an uncontrolled document (call ensureOfflineReady before going offline): ${JSON.stringify(before)}`).not.toBeNull();
  await page.evaluate(() => ((window as unknown as { __mpPrevDoc?: boolean }).__mpPrevDoc = true));
  const events: string[] = [];
  const onFail = (r: { url(): string; failure(): { errorText: string } | null }) => events.length < 20 && events.push(`requestfailed ${r.url()} ${r.failure()?.errorText ?? ''}`);
  const onErr = (e: Error) => events.length < 20 && events.push(`pageerror ${e.message}`);
  page.on('requestfailed', onFail);
  page.on('pageerror', onErr);
  try {
    await page.reload();
  } catch (e) {
    const after = await workerState(page).catch((x: Error) => ({ unavailable: x.message }));
    throw new Error(`${(e as Error).message}\nbefore: ${JSON.stringify(before)}\nafter: ${JSON.stringify(after)}\nevents: ${events.join(' | ') || 'none'}`, { cause: e });
  } finally {
    page.off('requestfailed', onFail);
    page.off('pageerror', onErr);
  }
  await page.waitForFunction(() => document.readyState !== 'loading');
  const fresh = await page.evaluate(() => (window as unknown as { __mpPrevDoc?: boolean }).__mpPrevDoc === true);
  const after = await workerState(page);
  expect(fresh, 'the previous document survived; the reload did not happen').toBe(false);
  expect(after.online).toBe(false);
  expect(after.url, 'reloaded a different route').toBe(before.url);
  expect(after.controller, 'the offline document was not served by the service worker').toBe(before.controller);
}

/** Durable local write: at least `n` mutation batches are in the SDK's IndexedDB queue. */
export async function waitForQueuedWrites(page: Page, n = 1) {
  await page.waitForFunction(
    async (min) => {
      const name = (await indexedDB.databases()).map((d) => d.name ?? '').find((x) => x.startsWith('firestore/') && x.endsWith('/main'));
      if (!name) return false;
      const db: IDBDatabase = await new Promise((res, rej) => {
        const q = indexedDB.open(name);
        q.onsuccess = () => res(q.result);
        q.onerror = () => rej(q.error);
      });
      try {
        const count: number = await new Promise((res, rej) => {
          const q = db.transaction('mutations', 'readonly').objectStore('mutations').count();
          q.onsuccess = () => res(q.result);
          q.onerror = () => rej(q.error);
        });
        return count >= min;
      } finally {
        db.close();
      }
    },
    n,
    { timeout: 15_000, polling: 100 },
  );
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
    const done = new Promise<void>((res, rej) => {
      tx.oncomplete = () => res();
      tx.onerror = tx.onabort = () => rej(tx.error);
    });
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
    await done; // the deletion transaction has committed
    // Verify: none of the targets remain in the cache.
    const left: number = await new Promise((res) => {
      let k = 0;
      const cur = db.transaction('remoteDocumentsV14', 'readonly').objectStore('remoteDocumentsV14').openCursor();
      cur.onsuccess = () => {
        const c = cur.result;
        if (!c) return res(k);
        const [, group, , id] = c.primaryKey as [string[], string, unknown, string];
        if (targets.some((t) => t.collection === group && t.id === id)) k++;
        c.continue();
      };
    });
    db.close();
    return left === 0 ? n : -2;
  }, docs);
  expect(removed, 'evicted cache entries').toBe(docs.length);
}
