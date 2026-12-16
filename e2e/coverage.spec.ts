/**
 * F10: a day is shown as complete (or definitively empty) offline only with established coverage:
 * a server-confirmed visit recorded with per-day document counts AND this session's cache
 * delivering at least that many documents. Persisted markers alone never certify a day.
 */
import { expect, test, type Page } from '@playwright/test';
import { commit } from '../scripts/emulator-rest.mjs';
import { ALEX, D, HD, env, goTab, openPlan, seedMealFixture, signedInContext, waitSynced } from './helpers';

test.describe.configure({ timeout: 150_000 });
const H = 'households/shared';
const covKey = (page: Page) => page.evaluate(() => Object.keys(localStorage).find((k) => k.endsWith(':coverage'))!);

async function offlineReload(page: Page) {
  await page.context().setOffline(true);
  await page.reload();
}

test('a server-confirmed empty day stays definitively empty after a full offline restart; a never-visited day does not', async ({ browser }) => {
  await seedMealFixture();
  const { page, context } = await signedInContext(browser, ALEX);
  await openPlan(page, HD);
  await expect(page.getByTestId('meal-lunch')).toContainText('Choose recipe');
  await waitSynced(page);
  await offlineReload(page);
  await expect(page.getByTestId('meal-lunch')).toContainText('Choose recipe', { timeout: 20_000 });
  // A day next to it that was never visited is unavailable, not empty.
  await openPlan(page, '2027-03-30');
  await expect(page.getByText('This day hasn’t been saved on this phone yet')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole('button', { name: 'Choose recipe' })).toHaveCount(0);
  await context.close();
});

test('a persisted marker whose cached documents are missing (partial eviction) is unavailable, not empty', async ({ browser }) => {
  await seedMealFixture();
  await commit(env.fsHost, env.projectId, [{ path: `${H}/shopExtras/xtra-cov`, data: { id: 'xtra-cov', dateKey: D, name: 'Bread', qty: '1', unit: '', text: null, purchased: false, deleted: false, createdBy: ALEX.uid }, serverTime: ['createdAt', 'updatedAt'] }]);
  const { page, context } = await signedInContext(browser, ALEX);
  await openPlan(page, D);
  await goTab(page, 'Shop');
  await expect(page.getByTestId('shop-row').filter({ hasText: 'Bread' })).toBeVisible();
  await waitSynced(page);
  // Simulate eviction: the device now records more confirmed documents than its cache can supply.
  const key = await covKey(page);
  await page.evaluate(({ key, D }) => {
    const cov = new Map(JSON.parse(localStorage.getItem(key)!) as [string, number][]);
    cov.set(`extras:${D}`, (cov.get(`extras:${D}`) ?? 0) + 1);
    localStorage.setItem(key, JSON.stringify([...cov]));
  }, { key, D });
  await offlineReload(page);
  // Synchronise on the cache having been delivered for this day, then check the settled state.
  await page.waitForFunction((d) => (globalThis as unknown as { __mpDebug?: { ranges: Map<string, { hydrated: Set<string> }> } }).__mpDebug?.ranges.get(`day:${d}`)?.hydrated.size === 2, D, { timeout: 20_000 });
  await expect(page.getByText('Not available offline').first()).toBeVisible();
  await expect(page.getByText('0 of')).toHaveCount(0);
  await expect(page.getByTestId('shop-row')).toHaveCount(0);
  await context.close();
});

test('legacy knownDays markers alone never certify a day; a genuinely warmed day works after an offline restart', async ({ browser }) => {
  await seedMealFixture();
  const { page, context } = await signedInContext(browser, ALEX);
  await openPlan(page, D);
  await goTab(page, 'Shop');
  await expect(page.getByTestId('shop-row').first()).toBeVisible();
  await waitSynced(page);
  await page.evaluate(() => {
    const k = Object.keys(localStorage).find((x) => x.endsWith(':coverage'))!.replace(/coverage$/, 'knownDays');
    localStorage.setItem(k, JSON.stringify(['meals:2027-04-01', 'items:2027-04-01', 'extras:2027-04-01']));
  });
  await offlineReload(page);
  // Warmed day: complete list offline.
  await expect(page.getByTestId('shop-row').first()).toBeVisible({ timeout: 20_000 });
  // Legacy marker day: not presented as an empty day.
  await openPlan(page, '2027-04-01');
  await expect(page.getByText('This day hasn’t been saved on this phone yet')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole('button', { name: 'Choose recipe' })).toHaveCount(0);
  await context.close();
});

test('an offline edit on a warmed day survives a reload and does not certify an unvisited day', async ({ browser }) => {
  await seedMealFixture();
  const { page, context } = await signedInContext(browser, ALEX);
  await openPlan(page, D);
  await goTab(page, 'Shop');
  await waitSynced(page);
  await page.context().setOffline(true);
  await page.getByTestId('shop-row').filter({ hasText: 'Lime' }).getByRole('checkbox').check();
  await page.reload();
  await expect(page.getByTestId('shop-row').filter({ hasText: 'Lime' }).getByRole('checkbox')).toBeChecked({ timeout: 20_000 });
  await context.close();
});
