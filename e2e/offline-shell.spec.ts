/**
 * B1 regression: the first document of a fresh profile registers the service worker but is never
 * controlled by it (registerType 'prompt', no clients.claim()). Before any offline restart the
 * harness must obtain a controlled document while online; then an offline reload boots a fresh,
 * worker-served document. Deterministic in every engine: no timing assumptions.
 */
import { expect, test } from '@playwright/test';
import { ALEX, ensureOfflineReady, offlineReload, reseed, signedInContext, waitForOfflineShell, waitSynced } from './helpers';

test('an uncontrolled first document is made controlled online, then restarts offline from the worker', async ({ browser }) => {
  await reseed('a');
  const { page, context } = await signedInContext(browser, ALEX);
  await waitSynced(page);
  await waitForOfflineShell(page);
  // The page that registered the worker is not controlled by it.
  expect(await page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(false);
  await ensureOfflineReady(page);
  expect(await page.evaluate(() => navigator.serviceWorker.controller?.scriptURL)).toMatch(/\/sw\.js$/);
  await expect(page.getByTestId('meal-lunch')).toBeVisible();
  await context.setOffline(true);
  await offlineReload(page);
  await expect(page.getByTestId('meal-lunch')).toBeVisible({ timeout: 20_000 });
  await context.close();
});
