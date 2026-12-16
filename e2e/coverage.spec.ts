/**
 * F10/B2: offline, a day is complete only when every document the server confirmed for it is in
 * the cache-hydrated result (by identity, not count). Eviction is simulated by deleting entries
 * from the SDK's IndexedDB remote-document cache while offline, then booting a fresh document.
 */
import { expect, test, type Page } from '@playwright/test';
import { itemDocId } from '../fixtures/demo-data.mjs';
import { commit } from '../scripts/emulator-rest.mjs';
import { A, ALEX, C, D, HD, ensureOfflineReady, env, evictCached, goTab, offlineReload, openPlan, seedMealFixture, serverCell, signedInContext, waitForQueuedWrites, waitSynced } from './helpers';

test.describe.configure({ timeout: 150_000 });
const H = 'households/shared';
const LIME = itemDocId(D, 'lime|u:whole');
const notSaved = (page: Page) => page.getByText('This day hasn’t been saved on this phone yet');
const shopRow = (page: Page, name: string) => page.getByTestId('shop-row').filter({ hasText: name });
/** Barrier: a meals listener covering `d` delivered its (cache) result in this document. */
const mealsHydrated = (page: Page, d: string) =>
  page.waitForFunction(
    (dd) => [...((globalThis as unknown as { __mpDebug?: { ranges: Map<string, { hydrated: Set<string> }> } }).__mpDebug?.ranges ?? [])].some(([k, r]) => k.startsWith('meals:') && k.split(':')[1]! <= dd && dd <= k.split(':')[2]! && r.hydrated.has(k)),
    d,
    { timeout: 20_000 },
  );
const hydrated = (page: Page, d: string) =>
  page.waitForFunction((dd) => (globalThis as unknown as { __mpDebug?: { ranges: Map<string, { hydrated: Set<string> }> } }).__mpDebug?.ranges.get(`day:${dd}`)?.hydrated.size === 2, d, { timeout: 20_000 });

test('a server-confirmed empty day stays definitively empty after a full offline restart; a never-visited day does not', async ({ browser }) => {
  await seedMealFixture();
  const { page, context } = await signedInContext(browser, ALEX);
  await openPlan(page, HD);
  await expect(page.getByTestId('meal-lunch')).toContainText('Choose recipe');
  await waitSynced(page);
  await offlineReload(page);
  await expect(page.getByTestId('meal-lunch')).toContainText('Choose recipe', { timeout: 20_000 });
  await openPlan(page, '2027-03-30');
  await mealsHydrated(page, '2027-03-30');
  await expect(notSaved(page)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Choose recipe' })).toHaveCount(0);
  await context.close();
});

test('lunch A confirmed; restart offline with lunch evicted and only a new pending dinner: not shown as empty or complete', async ({ browser }) => {
  await seedMealFixture();
  await commit(env.fsHost, env.projectId, [{ path: `${H}/meals/${HD}_lunch`, data: { id: `${HD}_lunch`, dateKey: HD, slot: 'lunch', recipeId: A.recipeId, versionId: A.v1, servings: 2, changeId: 'b2-a', baseChangeId: null, updatedBy: ALEX.uid, schemaVersion: 1 }, serverTime: ['updatedAt'] }]);
  const { page, context } = await signedInContext(browser, ALEX);
  // C's current version is loaded online so it can be planned offline.
  await page.goto(`/recipes/${C.recipeId}`);
  await expect(page.getByText(C.name).first()).toBeVisible();
  await openPlan(page, HD);
  await expect(page.getByTestId('meal-lunch')).toContainText(A.name);
  await waitSynced(page);
  // Online: the shell is installed and THIS document is controlled (may reload the same route once).
  await ensureOfflineReady(page);
  await expect(page.getByTestId('meal-lunch')).toContainText(A.name);
  await waitSynced(page);
  const coverage = () => page.evaluate((d) => {
    const k = Object.keys(localStorage).find((x) => x.endsWith(':coverage.v2:shared'));
    const e = k ? (JSON.parse(localStorage.getItem(k)!).entries as [string, unknown][]).find(([key]) => key === `meals:${d}`) : undefined;
    return e?.[1] ?? null;
  }, HD);
  expect(await coverage()).toBe(1); // server confirmed lunch only

  await page.context().setOffline(true);
  // New pending dinner C (offline), durably queued in the SDK's IndexedDB (not just React state).
  await page.getByTestId('meal-dinner').getByRole('button', { name: 'Choose recipe' }).click();
  await page.getByTestId('pick-row').filter({ hasText: C.name }).click();
  await page.getByTestId('add-to-slot').click();
  await expect(page.getByTestId('meal-dinner')).toContainText(C.name);
  await waitForQueuedWrites(page, 1);
  await evictCached(page, [{ collection: 'meals', id: `${HD}_lunch` }]); // only lunch, verified gone
  expect(await coverage()).toBe(1); // the confirmed expectation is retained

  await offlineReload(page); // fresh document, same route and worker, still offline
  // The app booted at the intended date (no second navigation).
  await expect(page.getByRole('button', { name: /Wednesday 10 February 2027/ })).toHaveAttribute('aria-pressed', 'true');
  await mealsHydrated(page, HD);
  await expect(notSaved(page)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Choose recipe' })).toHaveCount(0);
  await expect(page.getByTestId('meal-dinner')).toHaveCount(0); // the pending dinner doesn't stand in for the day

  // Only now reconnect: the day converges on the same date, the pending dinner syncs once.
  await page.context().setOffline(false);
  await expect(page.getByTestId('meal-lunch')).toContainText(A.name, { timeout: 30_000 });
  await expect(page.getByTestId('meal-dinner')).toContainText(C.name);
  await expect.poll(async () => (await serverCell(HD, 'dinner'))?.recipeId ?? null, { timeout: 30_000 }).toBe(C.recipeId);
  expect((await serverCell(HD, 'lunch'))?.changeId).toBe('b2-a'); // lunch untouched
  await waitSynced(page);
  expect(await page.evaluate(() => (globalThis as unknown as { __mpDebug: { journal: { all(): unknown[] } } }).__mpDebug.journal.all().length)).toBe(0);
  await context.close();
});

test('confirmed shopping state evicted while a different pending state exists: list is not complete', async ({ browser }) => {
  await seedMealFixture();
  await commit(env.fsHost, env.projectId, [
    { path: `${H}/shopItems/${LIME}`, data: { id: LIME, dateKey: D, key: 'lime|u:whole', purchased: '1', updatedBy: ALEX.uid }, serverTime: ['updatedAt'] },
  ]);
  const { page, context } = await signedInContext(browser, ALEX);
  await openPlan(page, D);
  await goTab(page, 'Shop');
  await expect(shopRow(page, 'Lime')).toContainText('1 remaining');
  await waitSynced(page);
  await ensureOfflineReady(page);
  await expect(shopRow(page, 'Lime')).toContainText('1 remaining');
  await page.context().setOffline(true);
  await shopRow(page, 'Chicken thighs').getByRole('checkbox').check(); // pending, different ID
  await expect(shopRow(page, 'Chicken thighs').getByRole('checkbox')).toBeChecked();
  await evictCached(page, [{ collection: 'shopItems', id: LIME }]);
  await offlineReload(page);
  await hydrated(page, D);
  await expect(page.getByText('Not available offline').first()).toBeVisible();
  await expect(page.getByTestId('shop-row')).toHaveCount(0);
  await context.close();
});

test('a confirmed manual extra evicted from the cache: list is not complete', async ({ browser }) => {
  await seedMealFixture();
  await commit(env.fsHost, env.projectId, [{ path: `${H}/shopExtras/xtra-cov`, data: { id: 'xtra-cov', dateKey: D, name: 'Bread', qty: '1', unit: '', text: null, purchased: false, deleted: false, createdBy: ALEX.uid }, serverTime: ['createdAt', 'updatedAt'] }]);
  const { page, context } = await signedInContext(browser, ALEX);
  await openPlan(page, D);
  await goTab(page, 'Shop');
  await expect(shopRow(page, 'Bread')).toBeVisible();
  await waitSynced(page);
  await ensureOfflineReady(page);
  await expect(shopRow(page, 'Bread')).toBeVisible();
  await page.context().setOffline(true);
  await evictCached(page, [{ collection: 'shopExtras', id: 'xtra-cov' }]);
  await offlineReload(page);
  await hydrated(page, D);
  await expect(page.getByText('Not available offline').first()).toBeVisible();
  await expect(page.getByTestId('shop-row')).toHaveCount(0);
  await context.close();
});

test('legacy markers alone never certify a day; a warmed day with a pending edit works after an offline restart and converges', async ({ browser }) => {
  await seedMealFixture();
  const { page, context } = await signedInContext(browser, ALEX);
  await openPlan(page, D);
  await goTab(page, 'Shop');
  await expect(shopRow(page, 'Lime')).toBeVisible();
  await waitSynced(page);
  await ensureOfflineReady(page); // before planting the legacy marker (a reload would remove it)
  await expect(shopRow(page, 'Lime')).toBeVisible();
  await page.evaluate(() => {
    const k = Object.keys(localStorage).find((x) => x.endsWith(':coverage.v2:shared'))!.replace(/coverage\.v2:shared$/, 'knownDays');
    localStorage.setItem(k, JSON.stringify(['meals:2027-04-01', 'items:2027-04-01', 'extras:2027-04-01']));
  });
  await page.context().setOffline(true);
  await shopRow(page, 'Lime').getByRole('checkbox').check();
  await expect(shopRow(page, 'Lime').getByRole('checkbox')).toBeChecked();
  await offlineReload(page);
  await expect(shopRow(page, 'Lime').getByRole('checkbox')).toBeChecked({ timeout: 20_000 });
  await openPlan(page, '2027-04-01');
  await mealsHydrated(page, '2027-04-01');
  await expect(notSaved(page)).toBeVisible();
  // Reconnect, then a later reload shows the server-confirmed result.
  await page.context().setOffline(false);
  await openPlan(page, D);
  await goTab(page, 'Shop');
  await waitSynced(page);
  await page.reload();
  await expect(shopRow(page, 'Lime').getByRole('checkbox')).toBeChecked({ timeout: 20_000 });
  await context.close();
});
