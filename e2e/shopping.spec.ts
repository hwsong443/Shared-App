/**
 * F05: concurrent first writes to a shopping row from two independent signed-in phones.
 * Recipe B (Chicken tacos, 4 servings) needs 600 g chicken thighs and 2 limes on D.
 */
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { itemDocId } from '../fixtures/demo-data.mjs';
import { commit } from '../scripts/emulator-rest.mjs';
import { ALEX, C, D, D1, SAM, ensureOfflineReady, env, goTab, offlineReload, openPlan, seedMealFixture, serverDoc, signedInContext, waitSynced } from './helpers';

test.describe.configure({ timeout: 150_000 });

const row = (page: Page, name: string) => page.getByTestId('shop-row').filter({ hasText: name });
const CHICKEN = 'chicken thighs|mass';
const LIME = 'lime|u:whole';

async function offline(page: Page, on: boolean) {
  await page.context().setOffline(on);
  if (on) await expect(page.getByTestId('sync-badge').first()).toHaveAttribute('data-state', /offline/);
}
async function setNeed(page: Page, name: string, value: string) {
  await page.getByRole('button', { name: `Edit ${name}` }).click();
  await page.getByLabel(/Need for this day/).fill(value);
  await page.getByRole('button', { name: 'Done' }).click();
}
async function exclude(page: Page, name: string) {
  await page.getByRole('button', { name: `Edit ${name}` }).click();
  await page.getByRole('button', { name: 'Remove for this day' }).click();
}
const item = (key: string, dateKey = D) => serverDoc(`shopItems/${itemDocId(dateKey, key)}`);

for (const order of ['P1 first', 'P2 first'] as const) {
  for (const established of [false, true]) {
    test(`buy on P1 + adjust on P2, exclude vs adjust — ${order}, ${established ? 'established row' : 'no item document yet'}`, async ({ browser }) => {
      await seedMealFixture();
      if (established) {
        // Full legacy-shaped documents must keep working.
        await commit(env.fsHost, env.projectId, [CHICKEN, LIME].map((key) => ({
          path: `households/shared/shopItems/${itemDocId(D, key)}`,
          data: { id: itemDocId(D, key), dateKey: D, key, purchased: null, checked: false, adjust: null, excluded: false, updatedBy: ALEX.uid },
          serverTime: ['updatedAt'],
        })));
      }
      const p1 = await signedInContext(browser, ALEX);
      const p2 = await signedInContext(browser, SAM);
      for (const p of [p1.page, p2.page]) {
        await goTab(p, 'Shop');
        await expect(row(p, 'Chicken thighs')).toContainText('600 g');
        await waitSynced(p);
      }
      await offline(p1.page, true);
      await offline(p2.page, true);
      await row(p1.page, 'Chicken thighs').getByRole('checkbox').check();
      await exclude(p1.page, 'Lime');
      await setNeed(p2.page, 'Chicken thighs', '700');
      await setNeed(p2.page, 'Lime', '3');
      const [first, second] = order === 'P1 first' ? [p1.page, p2.page] : [p2.page, p1.page];
      await offline(first, false);
      await waitSynced(first);
      await offline(second, false);
      await waitSynced(second);
      await expect.poll(async () => (await item(CHICKEN))?.purchased).toBe('600');
      expect((await item(CHICKEN))?.adjust).toBe('100');
      expect((await item(LIME))?.excluded).toBe(true);
      expect((await item(LIME))?.adjust).toBe('1');
      for (const p of [p1.page, p2.page]) {
        await expect(row(p, 'Chicken thighs')).toContainText('700 g');
        await expect(row(p, 'Chicken thighs')).toContainText('100 g remaining');
        await expect(row(p, 'Chicken thighs').getByRole('checkbox')).not.toBeChecked();
        await expect(row(p, 'Lime')).toHaveCount(0);
        await p.reload();
        await expect(row(p, 'Chicken thighs')).toContainText('100 g remaining');
      }
      await p1.context.close();
      await p2.context.close();
    });
  }
}

test('descriptive tick and simultaneous identical ticks never double; offline reload keeps the edit', async ({ browser, openPersistent }) => {
  await seedMealFixture();
  await commit(env.fsHost, env.projectId, [{
    path: `households/shared/meals/${D1}_dinner`,
    data: { id: `${D1}_dinner`, dateKey: D1, slot: 'dinner', recipeId: C.recipeId, versionId: C.v1, servings: 2, changeId: 'seed-c', baseChangeId: null, updatedBy: ALEX.uid, schemaVersion: 1 },
    serverTime: ['updatedAt'],
  }]);
  const p1 = await openPersistent(ALEX);
  const p2 = await signedInContext(browser, SAM);
  for (const p of [p1.page, p2.page]) {
    await openPlan(p, D1);
    await goTab(p, 'Shop');
    await expect(row(p, 'Salt')).toContainText('to taste');
    await waitSynced(p);
  }
  await ensureOfflineReady(p1.page);
  await expect(row(p1.page, 'Salt')).toContainText('to taste');
  await offline(p1.page, true);
  await offline(p2.page, true);
  await row(p1.page, 'Salt').getByRole('checkbox').check();
  await setNeed(p2.page, 'Tomatoes', '1 kg');
  await row(p1.page, 'Tomatoes').getByRole('checkbox').check();
  await row(p2.page, 'Tomatoes').getByRole('checkbox').check();
  await offlineReload(p1.page); // offline reload keeps the optimistic edits
  await expect(row(p1.page, 'Salt').getByRole('checkbox')).toBeChecked();
  await offline(p1.page, false);
  await offline(p2.page, false);
  await waitSynced(p1.page);
  await waitSynced(p2.page);
  await expect.poll(async () => (await item('salt|text', D1))?.checked).toBe(true);
  const tomatoes = await item('tomatoes|mass', D1);
  expect(tomatoes?.adjust).toBe('200');
  // Explicit desired values, not increments: never 1,800 g.
  expect(['800', '1000']).toContain(tomatoes?.purchased);
  await p1.context.close();
  await p2.context.close();
});

test('F11: offline purchase + reopen + reconnect: the accepted write clears, an unconfirmable one is kept for review; P2 never sees P1’s recovery data', async ({ openPersistent }) => {
  await seedMealFixture();
  const p1 = await openPersistent(ALEX);
  await openPlan(p1.page, D);
  await goTab(p1.page, 'Shop');
  await expect(row(p1.page, 'Lime')).toBeVisible();
  await waitSynced(p1.page);
  await ensureOfflineReady(p1.page);
  await expect(row(p1.page, 'Lime')).toBeVisible();
  await offline(p1.page, true);
  await row(p1.page, 'Lime').getByRole('checkbox').check();
  // Fault injection: an earlier session's queued write the server will never have accepted
  // (an invalid quantity), as a rule rejection after a reload would leave it.
  await p1.page.evaluate(({ D }) => {
    const s = (globalThis as unknown as { __mpDebug: { journal: { add(e: unknown): boolean }; bump(): void } }).__mpDebug;
    const path = `households/shared/shopItems/${D}~rejected%7Cmass`;
    s.journal.add({ id: 'rejected1', kind: 'other', label: 'Bought rejected thing', createdAtMs: Date.now(), session: 'older', status: 'pending', local: true, ops: [{ path, data: { id: `${D}~rejected%7Cmass`, dateKey: D, key: 'rejected|mass', purchased: 'not-a-number', updatedBy: 'x' }, merge: true, stamp: ['updatedAt'] }] });
    s.bump();
  }, { D });
  await offlineReload(p1.page); // close/reopen while offline: the purchase is still pending
  await expect(row(p1.page, 'Lime').getByRole('checkbox')).toBeChecked();
  await offline(p1.page, false);
  await expect.poll(async () => (await item(LIME))?.purchased ?? null, { timeout: 30_000 }).not.toBeNull();
  await p1.page.goto('/settings/changes');
  const entries = p1.page.getByTestId('change-entry');
  await expect(entries).toHaveCount(1, { timeout: 30_000 });
  await expect(entries).toContainText('Bought rejected thing');
  await expect(entries).toContainText('Couldn’t confirm');
  // Account scoping: after sign-out, P2 on the same browser sees none of it.
  await p1.page.goto('/settings');
  await p1.page.getByTestId('sign-out').click();
  // The unconfirmed change is named before signing out; the user chooses to discard it.
  await p1.page.getByRole('button', { name: 'Sign out and discard' }).click();
  await expect(p1.page.getByRole('button', { name: 'Sign in' })).toBeVisible();
  await p1.page.getByLabel('Email').fill(SAM.email);
  await p1.page.getByLabel('Password').fill(SAM.password);
  await p1.page.getByRole('button', { name: 'Sign in' }).click();
  await expect(p1.page.getByTestId('sync-badge').first()).toBeVisible({ timeout: 30_000 });
  await p1.page.goto('/settings/changes');
  await expect(p1.page.getByText('Nothing needs your attention.')).toBeVisible();
  await p1.context.close();
});

test('F11: successful offline edits (including one overwriting another) raise no review prompt after reopen and reconnect', async ({ openPersistent }) => {
  await seedMealFixture();
  const p1 = await openPersistent(ALEX);
  await openPlan(p1.page, D);
  await goTab(p1.page, 'Shop');
  await waitSynced(p1.page);
  await ensureOfflineReady(p1.page);
  await expect(row(p1.page, 'Lime')).toBeVisible();
  await offline(p1.page, true);
  await row(p1.page, 'Lime').getByRole('checkbox').check();
  await expect(row(p1.page, 'Lime').getByRole('checkbox')).toBeChecked();
  await row(p1.page, 'Lime').getByRole('checkbox').uncheck(); // a later change of ours overwrites the first
  await offlineReload(p1.page);
  await expect(row(p1.page, 'Lime').getByRole('checkbox')).not.toBeChecked();
  await offline(p1.page, false);
  await expect.poll(async () => { const d = await item(LIME); return d ? d.purchased ?? 'none' : 'absent'; }, { timeout: 30_000 }).toBe('none');
  await waitSynced(p1.page);
  await expect
    .poll(() => p1.page.evaluate(() => JSON.stringify((globalThis as unknown as { __mpDebug: { journal: { all(): unknown[] } } }).__mpDebug.journal.all())), { timeout: 20_000 })
    .toBe('[]');
  await p1.page.goto('/settings/changes');
  await expect(p1.page.getByText('Nothing needs your attention.')).toBeVisible();
  await p1.context.close();
});
