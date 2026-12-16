/**
 * F09: a missing or unreachable pinned version is requested once per meaningful moment, not on
 * every store update; Retry and reconnect recover; shopping is never shown as complete meanwhile.
 */
import { expect, test, type Page } from '@playwright/test';
import { commit } from '../scripts/emulator-rest.mjs';
import { A, ALEX, D, HD, env, openPlan, seedMealFixture, signedInContext, waitSynced } from './helpers';

test.describe.configure({ timeout: 150_000 });
const H = 'households/shared';
const MISSING = 'ver-f09-missing';

const fetches = (page: Page, id: string) => page.evaluate((v) => (window as unknown as { __mpDebug: { versionFetches: Map<string, number> } }).__mpDebug.versionFetches.get(v) ?? 0, id);
const bumpTimes = (page: Page, n: number) => page.evaluate((k) => { const s = (window as unknown as { __mpDebug: { bump(): void } }).__mpDebug; for (let i = 0; i < k; i++) s.bump(); }, n);
const meal = (dateKey: string, slot: string, versionId: string) => ({
  path: `${H}/meals/${dateKey}_${slot}`,
  data: { id: `${dateKey}_${slot}`, dateKey, slot, recipeId: A.recipeId, versionId, servings: 2, changeId: `f09-${dateKey}-${slot}`, baseChangeId: null, updatedBy: ALEX.uid, schemaVersion: 1 },
  serverTime: ['updatedAt'],
});
const version = (id: string) => ({ path: `${H}/recipeVersions/${id}`, data: { id, recipeId: A.recipeId, name: 'Recovered pasta', servings: 2, minutes: 15, ingredients: [{ id: 'i1', name: 'Rigatoni', qty: '200', unit: 'g', text: null }], steps: ['Boil.'], createdBy: ALEX.uid, schemaVersion: 1 }, serverTime: ['createdAt'] });

test('F09: both slots on one missing version → one request; ten unrelated updates add none; Retry recovers', async ({ browser }) => {
  await seedMealFixture();
  await commit(env.fsHost, env.projectId, [meal(D, 'lunch', MISSING), meal(D, 'dinner', MISSING)]);
  const { page, context } = await signedInContext(browser, ALEX);
  await openPlan(page, D);
  await expect(page.getByTestId('meal-lunch')).toContainText('could not be found');
  await expect(page.getByTestId('meal-dinner')).toContainText('could not be found');
  expect(await fetches(page, MISSING)).toBe(1);
  await bumpTimes(page, 10);
  // Idle window that includes both the unrelated updates and the first backoff interval.
  await page.waitForTimeout(5_000);
  expect(await fetches(page, MISSING)).toBe(1);
  // Shopping for that day is not presented as complete.
  await page.goto(`/shop?d=${D}`).catch(() => undefined);
  await openPlan(page, D);
  await expect(page.getByTestId('meal-lunch')).toContainText('could not be found');
  expect(await fetches(page, MISSING)).toBe(1);

  await commit(env.fsHost, env.projectId, [version(MISSING)]);
  await page.getByTestId('retry-lunch').click();
  await expect(page.getByTestId('meal-lunch')).toContainText('Recovered pasta');
  await expect(page.getByTestId('meal-dinner')).toContainText('Recovered pasta');
  expect(await fetches(page, MISSING)).toBe(2);
  await context.close();
});

test('F09: an uncached version while offline is bounded, then loads on reconnect', async ({ browser }) => {
  await seedMealFixture();
  const id = 'ver-f09-offline';
  await commit(env.fsHost, env.projectId, [version(id), meal(HD, 'lunch', id)]);
  const { page, context } = await signedInContext(browser, ALEX);
  await waitSynced(page);
  await openPlan(page, HD);
  await expect(page.getByTestId('meal-lunch')).toContainText('Recovered pasta');
  await context.setOffline(true);
  await expect(page.getByTestId('sync-badge').first()).toHaveAttribute('data-state', /offline/);
  const other = 'ver-f09-never-cached';
  await commit(env.fsHost, env.projectId, [version(other)]);
  await page.evaluate((v) => (window as unknown as { __mpDebug: { ensureVersion(x: string): Promise<unknown> } }).__mpDebug.ensureVersion(v), other);
  expect(await page.evaluate((v) => (window as unknown as { __mpDebug: { versionStatus: Map<string, string> } }).__mpDebug.versionStatus.get(v), other)).toBe('unavailable');
  await bumpTimes(page, 10);
  for (let i = 0; i < 10; i++) await page.evaluate((v) => (window as unknown as { __mpDebug: { ensureVersion(x: string): Promise<unknown> } }).__mpDebug.ensureVersion(v), other);
  expect(await fetches(page, other)).toBe(1);
  await context.setOffline(false);
  // Reconnect clears the backoff, so the next request (from any consumer) goes through.
  await page.evaluate((v) => (window as unknown as { __mpDebug: { ensureVersion(x: string): Promise<unknown> } }).__mpDebug.ensureVersion(v), other);
  await expect.poll(() => page.evaluate((v) => !!(window as unknown as { __mpDebug: { versions: Map<string, unknown> } }).__mpDebug.versions.get(v), other)).toBe(true);
  expect(await fetches(page, other)).toBe(2);
  await context.close();
});
