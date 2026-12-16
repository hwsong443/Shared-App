import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { ALEX, OUTSIDER, SAM, ensureOfflineReady, env, goTab, offlineReload, reseed, signIn, signedInContext, waitSynced } from './helpers';
import { commit } from '../scripts/emulator-rest.mjs';

const row = (page: Page, name: string) => page.getByTestId('shop-row').filter({ hasText: name });

test.describe('daily shopping fixtures', () => {
  test('Fixture A: six combined items, 300 g cherry tomatoes, basil and sourdough bought', async ({ browser }) => {
    await reseed('a');
    const { page, context } = await signedInContext(browser, ALEX);
    await expect(page.getByTestId('meal-lunch')).toContainText('Burrata toast');
    await expect(page.getByTestId('meal-dinner')).toContainText('Pesto rigatoni');
    await expect(page.getByTestId('bought-count').first()).toHaveText('2 of 6 bought');
    await goTab(page, 'Shop');
    await expect(page.getByTestId('shop-row')).toHaveCount(6);
    await expect(row(page, 'Cherry tomatoes')).toContainText('300 g');
    await expect(row(page, 'Basil').getByRole('checkbox')).toBeChecked();
    await expect(row(page, 'Sourdough').getByRole('checkbox')).toBeChecked();
    await context.close();
  });

  test('Fixture B: choosing Lemon orzo for dinner gives eight distinct items', async ({ browser }) => {
    await reseed('b');
    const { page, context } = await signedInContext(browser, ALEX);
    await page.getByTestId('meal-dinner').getByRole('button', { name: 'Choose recipe' }).click();
    await expect(page.getByTestId('picker')).toContainText('Dinner');
    await page.getByTestId('pick-row').filter({ hasText: 'Lemon orzo' }).click();
    await expect(page.getByLabel('2 servings')).toBeVisible();
    await page.getByTestId('add-to-slot').click();
    await expect(page.getByTestId('meal-dinner')).toContainText('Lemon orzo');
    await expect(page.getByTestId('bought-count').first()).toHaveText('0 of 8 bought');
    await context.close();
  });

  test('cancel in the picker changes nothing', async ({ browser }) => {
    await reseed('b');
    const { page, context } = await signedInContext(browser, ALEX);
    await page.getByTestId('meal-dinner').getByRole('button', { name: 'Choose recipe' }).click();
    await page.getByTestId('pick-row').filter({ hasText: 'Tomato soup' }).click();
    await page.getByRole('button', { name: 'Cancel and close' }).click();
    await expect(page.getByTestId('meal-dinner')).toContainText('Choose recipe');
    await context.close();
  });
});

test.describe('two phones', () => {
  test('live sync without refreshing', async ({ browser }) => {
    await reseed('a');
    const a = await signedInContext(browser, ALEX);
    const b = await signedInContext(browser, SAM);
    await goTab(a.page, 'Shop');
    await goTab(b.page, 'Shop');
    await row(a.page, 'Cherry tomatoes').getByRole('checkbox').check();
    await expect(row(b.page, 'Cherry tomatoes').getByRole('checkbox')).toBeChecked();
    await expect(b.page.getByTestId('bought-count')).toHaveText('3 of 6 bought');
    await a.context.close();
    await b.context.close();
  });

  test('offline edits on one phone converge with the other without duplicates', async ({ browser, openPersistent }) => {
    await reseed('a');
    const a = await signedInContext(browser, ALEX);
    const b = await openPersistent(SAM); // the phone that goes offline and restarts
    // Warm Sam's phone online: Today, Plan and Shop for the day.
    await goTab(b.page, 'Plan');
    await goTab(b.page, 'Shop');
    await expect(b.page.getByTestId('shop-row')).toHaveCount(6);
    await waitSynced(b.page);
    await ensureOfflineReady(b.page);
    await expect(b.page.getByTestId('shop-row')).toHaveCount(6);

    await b.context.setOffline(true);
    await row(b.page, 'Burrata').getByRole('checkbox').check();
    await goTab(b.page, 'Plan');
    await b.page.getByTestId('meal-dinner').getByRole('button', { name: /options/ }).click();
    await b.page.getByRole('button', { name: /Change servings/ }).click();
    await b.page.getByRole('button', { name: 'Increase servings' }).click();
    await b.page.getByRole('button', { name: 'Save servings' }).click();
    await expect(b.page.getByTestId('meal-dinner')).toContainText('3 servings');

    // Reload while offline: app shell from the service worker, data from the user's cache.
    await offlineReload(b.page);
    await expect(b.page.getByTestId('plan')).toBeVisible();
    await expect(b.page.getByTestId('meal-dinner')).toContainText('3 servings');
    await expect(b.page.getByTestId('sync-badge').first()).toHaveAttribute('data-state', /offline/);

    // Meanwhile Alex changes a different row.
    await goTab(a.page, 'Shop');
    await row(a.page, 'Rigatoni').getByRole('checkbox').check();

    await b.context.setOffline(false);
    await waitSynced(b.page);
    for (const p of [a.page, b.page]) {
      await goTab(p, 'Shop');
      await expect(p.getByTestId('shop-row')).toHaveCount(6);
      await expect(row(p, 'Burrata').getByRole('checkbox')).toBeChecked();
      // Alex bought 200 g for 2 servings; Sam's offline change to 3 servings raised the need to 300 g,
      // so the row correctly becomes incomplete with the shortfall shown.
      await expect(row(p, 'Rigatoni')).toContainText('300 g');
      await expect(row(p, 'Rigatoni')).toContainText('100 g remaining');
      await expect(row(p, 'Rigatoni').getByRole('checkbox')).not.toBeChecked();
    }
    await goTab(a.page, 'Plan');
    await expect(a.page.getByTestId('meal-dinner')).toContainText('3 servings');
    await a.context.close();
    await b.context.close();
  });

  test('a change made in the instant before the app closes is not lost', async ({ browser }) => {
    await reseed('a');
    const a = await signedInContext(browser, ALEX);
    const b = await signedInContext(browser, SAM);
    await goTab(b.page, 'Shop');
    await expect(b.page.getByTestId('shop-row')).toHaveCount(6);
    await waitSynced(b.page);
    // Tick and reload in the same task: the SDK has no time to persist the write itself.
    await b.page.evaluate(() => {
      const row = [...document.querySelectorAll('[data-testid="shop-row"]')].find((r) => r.textContent?.includes('Pesto'));
      row?.querySelector<HTMLInputElement>('input[type="checkbox"]')?.click();
      location.reload();
    });
    await expect(row(b.page, 'Pesto').getByRole('checkbox')).toBeChecked({ timeout: 20_000 });
    await waitSynced(b.page);
    await goTab(a.page, 'Shop');
    await expect(row(a.page, 'Pesto').getByRole('checkbox')).toBeChecked();
    await expect(b.page.getByTestId('sync-badge').first()).toHaveAttribute('data-state', 'synced');
    await a.context.close();
    await b.context.close();
  });

  test('a stale offline slot edit is rejected and offered for review', async ({ browser }) => {
    await reseed('a');
    const a = await signedInContext(browser, ALEX);
    const b = await signedInContext(browser, SAM);
    await goTab(b.page, 'Plan');
    await expect(b.page.getByTestId('meal-dinner')).toContainText('Pesto rigatoni');
    await waitSynced(b.page);
    await b.context.setOffline(true);
    // Sam (offline) removes dinner…
    await b.page.getByTestId('meal-dinner').getByRole('button', { name: /options/ }).click();
    await b.page.getByRole('button', { name: /Remove from dinner/ }).click();
    // …while Alex (online) changes dinner servings.
    await goTab(a.page, 'Plan');
    await a.page.getByTestId('meal-dinner').getByRole('button', { name: /options/ }).click();
    await a.page.getByRole('button', { name: /Change servings/ }).click();
    await a.page.getByRole('button', { name: 'Increase servings' }).click();
    await a.page.getByRole('button', { name: 'Save servings' }).click();
    await waitSynced(a.page);

    await b.context.setOffline(false);
    await expect(b.page.getByTestId('sync-badge').first()).toHaveAttribute('data-state', 'conflict', { timeout: 20_000 });
    // Never automatically overwritten: Alex's newer change stands.
    await expect(b.page.getByTestId('meal-dinner')).toContainText('Pesto rigatoni');
    await b.page.getByTestId('sync-badge').first().click();
    await b.page.getByRole('button', { name: /Changes needing review/ }).click();
    await expect(b.page.getByTestId('change-entry')).toContainText('Conflict');
    await b.page.getByRole('button', { name: 'Keep current' }).click();
    await expect(b.page.getByTestId('change-entry')).toHaveCount(0);
    await a.context.close();
    await b.context.close();
  });

  test('a stale offline recipe edit can be saved as a copy', async ({ browser }) => {
    await reseed('a');
    const a = await signedInContext(browser, ALEX);
    const b = await signedInContext(browser, SAM);
    await b.page.goto('/recipes/rcp-lemon-orzo/edit');
    await expect(b.page.getByTestId('editor')).toBeVisible();
    await b.context.setOffline(true);
    await b.page.getByLabel('Recipe name').fill('Lemon orzo with peas');
    await b.page.getByTestId('save-recipe').click();
    await expect(b.page.getByTestId('recipe-detail')).toContainText('Lemon orzo with peas');

    await a.page.goto('/recipes/rcp-lemon-orzo/edit');
    await a.page.getByLabel('Recipe name').fill('Lemony orzo');
    await a.page.getByTestId('save-recipe').click();
    await waitSynced(a.page);

    await b.context.setOffline(false);
    await expect(b.page.getByTestId('sync-badge').first()).toHaveAttribute('data-state', 'conflict', { timeout: 20_000 });
    await b.page.goto('/settings/changes');
    await b.page.getByRole('button', { name: 'Save as a copy' }).click();
    await expect(b.page.getByTestId('recipe-detail')).toContainText('Lemon orzo with peas (copy)');
    await goTab(a.page, 'Recipes');
    await expect(a.page.getByTestId('recipe-row').filter({ hasText: 'Lemony orzo' })).toHaveCount(1);
    await expect(a.page.getByTestId('recipe-row').filter({ hasText: 'with peas (copy)' })).toHaveCount(1);
    await a.context.close();
    await b.context.close();
  });

  test('losing access shows a clear failure instead of pretending to sync', async ({ browser }) => {
    await reseed('a');
    const b = await signedInContext(browser, SAM);
    await goTab(b.page, 'Shop');
    await expect(b.page.getByTestId('shop-row')).toHaveCount(6);
    await waitSynced(b.page);
    // Owner replaces Sam in the allowlist (emulator-only owner write).
    await commit(env.fsHost, env.projectId, [{ path: 'private/household', data: { members: [ALEX.uid, OUTSIDER.uid] } }]);
    await row(b.page, 'Pesto').getByRole('checkbox').check();
    await expect(b.page.getByTestId('sync-badge').first()).toHaveAttribute('data-state', 'failed', { timeout: 20_000 });
    await b.context.close();
  });
});

test.describe('recipes', () => {
  test('create, edit, delete with undo, and restore from Recently Deleted', async ({ browser }) => {
    await reseed('a');
    const { page, context } = await signedInContext(browser, ALEX);
    await goTab(page, 'Recipes');
    await expect(page.getByRole('heading', { name: /Recipes/ })).toContainText('6');
    await page.getByRole('button', { name: 'Add recipe' }).click();
    await page.getByTestId('save-recipe').click();
    await expect(page.getByText('Enter a recipe name.')).toBeVisible();
    await page.getByLabel('Recipe name').fill('Herb omelette');
    await page.getByLabel('Total time').fill('10');
    await page.getByLabel('Ingredient 1 name').fill('Eggs');
    await page.getByLabel('Ingredient 1 quantity').fill('3');
    await page.getByLabel('Ingredient 1 unit').selectOption('whole');
    await page.getByRole('tab', { name: /Method/ }).click();
    await page.getByRole('textbox', { name: 'Step 1' }).fill('Whisk and cook gently.');
    await page.getByTestId('save-recipe').click();
    await expect(page.getByTestId('recipe-detail')).toContainText('Herb omelette');
    await expect(page.getByTestId('recipe-detail')).toContainText('3 whole');

    await page.getByRole('button', { name: 'Delete recipe' }).click();
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    await page.getByRole('button', { name: 'Undo' }).click();
    await expect(page.getByTestId('recipe-row').filter({ hasText: 'Herb omelette' })).toHaveCount(1);

    await page.getByTestId('recipe-row').filter({ hasText: 'Herb omelette' }).getByRole('link').click();
    await page.getByRole('button', { name: 'Delete recipe' }).click();
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(page.getByTestId('recipe-row').filter({ hasText: 'Herb omelette' })).toHaveCount(0);
    await page.goto('/settings/deleted');
    await page.getByTestId('deleted-row').filter({ hasText: 'Herb omelette' }).getByRole('button', { name: 'Restore' }).click();
    await goTab(page, 'Recipes');
    await expect(page.getByTestId('recipe-row').filter({ hasText: 'Herb omelette' })).toHaveCount(1);
    await context.close();
  });

  test('heart toggles without opening the row; search filters by ingredient', async ({ browser }) => {
    await reseed('a');
    const { page, context } = await signedInContext(browser, ALEX);
    await goTab(page, 'Recipes');
    const heart = page.getByRole('button', { name: 'Favourite Chicken tacos' });
    await expect(heart).toHaveAttribute('aria-pressed', 'false');
    await heart.click();
    await expect(heart).toHaveAttribute('aria-pressed', 'true');
    await expect(page).toHaveURL(/\/recipes$/);
    await page.getByPlaceholder('Search by name or ingredient').fill('spinach');
    await expect(page.getByTestId('recipe-row')).toHaveCount(1);
    await page.getByPlaceholder('Search by name or ingredient').fill('zzz');
    await expect(page.getByText('No recipes match')).toBeVisible();
    await context.close();
  });

  test('editing a library recipe does not change planned meals; latest version is explicit', async ({ browser }) => {
    await reseed('a');
    const { page, context } = await signedInContext(browser, ALEX);
    await page.goto('/recipes/rcp-pesto-rigatoni/edit');
    await page.getByLabel('Ingredient 2 quantity').fill('120');
    await page.getByTestId('save-recipe').click();
    await waitSynced(page);
    await goTab(page, 'Shop');
    await expect(row(page, 'Pesto')).toContainText('90 g');
    await goTab(page, 'Plan');
    await page.getByTestId('meal-dinner').getByRole('button', { name: /options/ }).click();
    await page.getByRole('button', { name: 'Use latest recipe version' }).click();
    await expect(page.getByText('Pesto: 90 g → 120 g')).toBeVisible();
    await page.getByRole('button', { name: 'Use latest' }).click();
    await goTab(page, 'Shop');
    await expect(row(page, 'Pesto')).toContainText('120 g');
    await context.close();
  });
});

test.describe('privacy', () => {
  test('signed-out visitors see only the sign-in screen', async ({ page }) => {
    await reseed('a');
    await page.goto('/recipes');
    await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
    await expect(page.getByText('Burrata toast')).toHaveCount(0);
  });

  test('an unrelated signed-in account is denied', async ({ page }) => {
    await reseed('a');
    await signIn(page, OUTSIDER);
    await expect(page.getByRole('heading', { name: 'No access' })).toBeVisible();
    await expect(page.getByText('Burrata toast')).toHaveCount(0);
  });

  test('sign-out clears the offline cache and private local state', async ({ browser }) => {
    await reseed('a');
    const { page, context } = await signedInContext(browser, ALEX);
    await waitSynced(page);
    await page.goto('/settings');
    await page.getByTestId('sign-out').click();
    await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
    const dbs = await page.evaluate(async () => (await indexedDB.databases()).map((d) => d.name ?? ''));
    expect(dbs.filter((n) => n.startsWith('firestore/'))).toEqual([]);
    const keys = await page.evaluate(() => Object.keys(localStorage).filter((k) => k.includes(':u:')));
    expect(keys).toEqual([]);
    await page.reload();
    await expect(page.getByText('Pesto rigatoni')).toHaveCount(0);
    await context.close();
  });

  test('an uncached day offline is shown as not available, not as empty', async ({ browser }) => {
    await reseed('a');
    const { page, context } = await signedInContext(browser, ALEX);
    await waitSynced(page);
    await context.setOffline(true);
    for (let i = 0; i < 45; i++) await page.getByRole('button', { name: 'Next day' }).click();
    await expect(page.getByText('Not available offline').first()).toBeVisible({ timeout: 15_000 });
    await context.close();
  });
});

test.describe('recovery', () => {
  test('removing a meal can be undone', async ({ browser }) => {
    await reseed('a');
    const { page, context } = await signedInContext(browser, ALEX);
    await goTab(page, 'Plan');
    await page.getByTestId('meal-lunch').getByRole('button', { name: /options/ }).click();
    await page.getByRole('button', { name: /Remove from lunch/ }).click();
    await expect(page.getByTestId('meal-lunch')).toContainText('Choose recipe');
    await page.getByRole('button', { name: 'Undo' }).click();
    await expect(page.getByTestId('meal-lunch')).toContainText('Burrata toast');
    await context.close();
  });

  test('shopping extras: add, remove with undo; generated rows exclude and restore', async ({ browser }) => {
    await reseed('a');
    const { page, context } = await signedInContext(browser, ALEX);
    await goTab(page, 'Shop');
    await page.getByTestId('add-item').click();
    await page.getByRole('textbox', { name: 'Item', exact: true }).fill('Washing-up liquid');
    await page.getByRole('button', { name: 'Add item' }).last().click();
    await expect(page.getByTestId('bought-count')).toHaveText('2 of 7 bought');
    await page.getByRole('button', { name: 'Edit Washing-up liquid' }).click();
    await page.getByRole('button', { name: 'Remove' }).click();
    await expect(page.getByTestId('bought-count')).toHaveText('2 of 6 bought');
    await page.getByRole('button', { name: 'Undo' }).click();
    await expect(page.getByTestId('bought-count')).toHaveText('2 of 7 bought');
    await page.getByRole('button', { name: 'Edit Rigatoni' }).click();
    await page.getByRole('button', { name: 'Remove for this day' }).click();
    await expect(page.getByTestId('bought-count')).toHaveText('2 of 6 bought');
    await page.getByRole('button', { name: /Removed for this day/ }).click();
    await page.getByRole('button', { name: 'Restore' }).click();
    await expect(page.getByTestId('bought-count')).toHaveText('2 of 7 bought');
    await context.close();
  });

  test('backup round trip: export, reimport is idempotent, malformed input is rejected', async ({ browser }) => {
    await reseed('a');
    const { page, context } = await signedInContext(browser, ALEX);
    await page.goto('/settings/backup');
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('export').click()]);
    const path = await download.path();
    const fs = await import('node:fs');
    const backup = JSON.parse(fs.readFileSync(path!, 'utf8'));
    expect(backup.complete).toBe(true);
    expect(backup.recipes).toHaveLength(6);
    expect(backup.recipeVersions).toHaveLength(6);
    expect(backup.meals).toHaveLength(2);
    expect(JSON.stringify(backup)).not.toContain('password');

    // Reimporting into the same data adds nothing and overwrites nothing.
    await page.getByTestId('import-file').setInputFiles(path!);
    await expect(page.getByTestId('import-preview')).toContainText('0 to add');

    // Restore into a household that has the library but no plans or shopping state.
    await reseed('none', { keepAuth: true });
    await page.reload();
    await page.getByTestId('import-file').setInputFiles(path!);
    await expect(page.getByTestId('import-preview')).toContainText('already present');
    await page.getByTestId('confirm-import').click();
    await expect(page.getByTestId('backup-message')).toContainText('Restore finished');

    // Malformed input.
    await page.getByTestId('import-file').setInputFiles({ name: 'bad.json', mimeType: 'application/json', buffer: Buffer.from('{"format":"meal-planner-backup","schemaVersion":1,"recipes":[{"id":"../../x"}]}') });
    await expect(page.getByTestId('backup-message')).toContainText('can’t be used');
    await context.close();
  });

  test('an update is offered but never applied over a dirty draft', async ({ browser }) => {
    await reseed('a');
    const fs = await import('node:fs');
    const { serveDir } = await import('./static-server');
    const server = await serveDir('dist-test', 4176);
    const swPath = 'dist-test/sw.js';
    const original = fs.readFileSync(swPath, 'utf8');
    try {
      const context = await browser.newContext({ viewport: { width: 402, height: 874 }, baseURL: 'http://127.0.0.1:4176' });
      const page = await context.newPage();
      await signIn(page, ALEX);
      await expect(page.getByTestId('today')).toBeVisible();
      await page.waitForFunction(async () => !!(await navigator.serviceWorker?.getRegistration())?.active, null, { timeout: 20_000 });
      await goTab(page, 'Recipes');
      await page.getByTestId('recipe-row').filter({ hasText: 'Lemon orzo' }).getByRole('link').click();
      await page.getByRole('button', { name: 'Edit recipe' }).click();
      await page.getByLabel('Recipe name').fill('Lemon orzo (draft)');
      // Publish a "new build": a byte-different service worker, then let the app find it.
      fs.writeFileSync(swPath, `${original}\n// test-update ${Date.now()}\n`);
      // Returning to the foreground triggers the app's own update check.
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      await expect(page.getByTestId('update-banner')).toBeVisible({ timeout: 20_000 });
      await page.getByTestId('update-banner').getByRole('button', { name: 'Update' }).click();
      await expect(page.getByTestId('update-banner')).toContainText('Save or cancel your recipe edit first');
      await expect(page.getByLabel('Recipe name')).toHaveValue('Lemon orzo (draft)');
      await context.close();
    } finally {
      fs.writeFileSync(swPath, original);
      server.close();
    }
  });

});
