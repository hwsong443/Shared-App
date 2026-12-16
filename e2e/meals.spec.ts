/**
 * F01-F04, F12: moves, Undo and recovery with two independent signed-in browsers
 * (P1 = Alex, P2 = Sam; separate contexts and caches). A, B, C are meals, not users.
 * Synchronises on observable conditions; asserts server documents, both displays and reload.
 */
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import {
  A, ALEX, B, C, D, D1, HD, SAM, chooseRecipe, ensureOfflineReady, env, goTab, offlineReload, openPlan, seedMealFixture, serverCell, serverDoc, signedInContext, startMove, waitSynced,
} from './helpers';
import { commit } from '../scripts/emulator-rest.mjs';

test.describe.configure({ timeout: 150_000 });

const cell = (page: Page, slot: 'lunch' | 'dinner') => page.getByTestId(`meal-${slot}`);
const undo = (page: Page) => page.getByTestId('toast').getByRole('button', { name: 'Undo' });

async function expectServer(dateKey: string, slot: string, recipeId: string | null, versionId?: string | null, servings?: number | null) {
  await expect.poll(async () => (await serverCell(dateKey, slot))?.recipeId ?? null, { timeout: 15_000 }).toBe(recipeId);
  const c = await serverCell(dateKey, slot);
  if (versionId !== undefined) expect(c?.versionId ?? null).toBe(versionId);
  if (servings !== undefined) expect(c?.servings ?? null).toBe(servings);
}

async function shopAmounts(page: Page) {
  await goTab(page, 'Shop');
  await expect(page.getByTestId('shop-list').or(page.getByText('Nothing to buy'))).toBeVisible();
  return page.getByTestId('shop-row').evaluateAll((rows) => rows.map((r) => r.textContent?.replace(/\s+/g, ' ').trim()).sort());
}

test.describe('F01 move and undo restore both cells by value', () => {
  test('A / B → move → empty / A → Undo → A / B with v1, both servings and the original shopping', async ({ browser }) => {
    await seedMealFixture();
    const p1 = await signedInContext(browser, ALEX);
    const before = await shopAmounts(p1.page);
    expect(before.join('|')).toContain('Rigatoni');
    await openPlan(p1.page, D);
    await expect(cell(p1.page, 'dinner')).toContainText('4 servings');
    await startMove(p1.page, 'lunch', D, 'dinner', 'occupied');
    await p1.page.getByRole('button', { name: 'Move', exact: true }).click();
    await expect(p1.page.getByText(/already has Chicken tacos/)).toBeVisible();
    await p1.page.getByRole('button', { name: 'Replace', exact: true }).click();
    await expect(cell(p1.page, 'lunch')).toContainText('Choose recipe');
    await expect(cell(p1.page, 'dinner')).toContainText('Pesto rigatoni');
    await expectServer(D, 'dinner', A.recipeId, A.v1, 2);
    await expectServer(D, 'lunch', null);
    await undo(p1.page).click();
    await expect(cell(p1.page, 'lunch')).toContainText('Pesto rigatoni');
    await expect(cell(p1.page, 'dinner')).toContainText('Chicken tacos');
    await expectServer(D, 'lunch', A.recipeId, A.v1, 2);
    await expectServer(D, 'dinner', B.recipeId, B.v1, 4);
    await waitSynced(p1.page);
    expect(await shopAmounts(p1.page)).toEqual(before);
    await p1.page.reload();
    await openPlan(p1.page, D);
    await expect(cell(p1.page, 'lunch')).toContainText('2 servings');
    await expect(cell(p1.page, 'dinner')).toContainText('4 servings');
    await p1.context.close();
  });

  for (const v of [
    { name: 'absent', to: D1, kind: 'absent', cleared: [] as string[] },
    { name: 'previously cleared', to: D1, kind: 'cleared', cleared: [`${D1}_lunch`] },
    { name: 'outside watched/warmed range (H)', to: HD, kind: 'absent', cleared: [] as string[] },
  ]) {
    test(`A / empty → move → Undo → A / empty (${v.name})`, async ({ browser }) => {
      await seedMealFixture({ cleared: v.cleared });
      const p1 = await signedInContext(browser, ALEX);
      await openPlan(p1.page, D);
      await startMove(p1.page, 'lunch', v.to, 'lunch', v.kind);
      await p1.page.getByRole('button', { name: 'Move', exact: true }).click();
      await expectServer(v.to, 'lunch', A.recipeId, A.v1, 2);
      await expectServer(D, 'lunch', null);
      await undo(p1.page).click();
      await expectServer(D, 'lunch', A.recipeId, A.v1, 2);
      await expectServer(v.to, 'lunch', null); // logical emptiness via the cleared-slot tombstone
      await expect(cell(p1.page, 'lunch')).toContainText('Pesto rigatoni');
      await expectServer(D, 'dinner', B.recipeId, B.v1, 4); // untouched
      await p1.context.close();
    });
  }

  test('same-cell move is not offered', async ({ browser }) => {
    await seedMealFixture();
    const p1 = await signedInContext(browser, ALEX);
    await openPlan(p1.page, D);
    await cell(p1.page, 'lunch').getByRole('button', { name: /options/ }).click();
    await p1.page.getByRole('button', { name: 'Move to another day or slot' }).click();
    await p1.page.getByRole('radio', { name: 'Lunch' }).check();
    await expect(p1.page.getByRole('button', { name: 'Move', exact: true })).toBeDisabled();
    await p1.context.close();
  });
});

test.describe('F02 stale Undo is refused, never overwriting a newer edit', () => {
  test('after the move P2 changes the destination to C → P1 Undo → empty / C, refused', async ({ browser }) => {
    await seedMealFixture();
    const p1 = await signedInContext(browser, ALEX);
    const p2 = await signedInContext(browser, SAM);
    await openPlan(p1.page, D);
    await startMove(p1.page, 'lunch', D1, 'lunch', 'absent');
    await p1.page.getByRole('button', { name: 'Move', exact: true }).click();
    await expectServer(D1, 'lunch', A.recipeId);
    await chooseRecipe(p2.page, D1, 'lunch', C.name);
    await expectServer(D1, 'lunch', C.recipeId);
    await expect(p1.page.getByRole('button', { name: /Wednesday 16 December 2026/ })).toHaveAccessibleName(/lunch planned/);
    await undo(p1.page).click();
    await expect(p1.page.getByTestId('toast')).toContainText('Not undone');
    await expectServer(D, 'lunch', null);
    await expectServer(D1, 'lunch', C.recipeId);
    await p1.context.close();
    await p2.context.close();
  });

  test('after the move P2 changes the source to C → P1 Undo → C / A, refused', async ({ browser }) => {
    await seedMealFixture();
    const p1 = await signedInContext(browser, ALEX);
    const p2 = await signedInContext(browser, SAM);
    await openPlan(p1.page, D);
    await startMove(p1.page, 'lunch', D1, 'lunch', 'absent');
    await p1.page.getByRole('button', { name: 'Move', exact: true }).click();
    await expectServer(D, 'lunch', null);
    await chooseRecipe(p2.page, D, 'lunch', C.name);
    await expect(cell(p1.page, 'lunch')).toContainText(C.name);
    await undo(p1.page).click();
    await expect(p1.page.getByTestId('toast')).toContainText('Not undone');
    await expectServer(D, 'lunch', C.recipeId);
    await expectServer(D1, 'lunch', A.recipeId);
    await p1.context.close();
    await p2.context.close();
  });

  test('P1 removes A, P2 adds C there, P1 Undo → C / B; changing away and back still refuses', async ({ browser }) => {
    await seedMealFixture();
    const p1 = await signedInContext(browser, ALEX);
    const p2 = await signedInContext(browser, SAM);
    await openPlan(p1.page, D);
    await waitSynced(p1.page);
    await ensureOfflineReady(p1.page);
    await cell(p1.page, 'lunch').getByRole('button', { name: /options/ }).click();
    await p1.page.getByRole('button', { name: /Remove from lunch/ }).click();
    await expectServer(D, 'lunch', null);
    await chooseRecipe(p2.page, D, 'lunch', C.name);
    await expect(cell(p1.page, 'lunch')).toContainText(C.name);
    await undo(p1.page).click();
    await expect(p1.page.getByTestId('toast')).toContainText('Not undone');
    await expectServer(D, 'lunch', C.recipeId);
    await expectServer(D, 'dinner', B.recipeId, B.v1, 4);

    // Same visible value, new revision: P1 removes C; P2 adds and removes again; P1's Undo must fail.
    await cell(p1.page, 'lunch').getByRole('button', { name: /options/ }).click();
    await p1.page.getByRole('button', { name: /Remove from lunch/ }).click();
    await expectServer(D, 'lunch', null);
    const removed = await serverCell(D, 'lunch');
    await chooseRecipe(p2.page, D, 'lunch', A.name);
    await cell(p2.page, 'lunch').getByRole('button', { name: /options/ }).click();
    await p2.page.getByRole('button', { name: /Remove from lunch/ }).click();
    await expect.poll(async () => (await serverCell(D, 'lunch'))?.changeId).not.toBe(removed?.changeId);
    await expect(cell(p1.page, 'lunch')).toContainText('Choose recipe');
    await undo(p1.page).click();
    await expect(p1.page.getByTestId('toast')).toContainText('Not undone');
    await expectServer(D, 'lunch', null);
    await p1.context.close();
    await p2.context.close();
  });

  test('double-tapping Undo writes once', async ({ browser }) => {
    await seedMealFixture();
    const p1 = await signedInContext(browser, ALEX);
    await openPlan(p1.page, D);
    await cell(p1.page, 'lunch').getByRole('button', { name: /options/ }).click();
    await p1.page.getByRole('button', { name: /Remove from lunch/ }).click();
    await undo(p1.page).dblclick({ force: true }).catch(() => undefined);
    await expectServer(D, 'lunch', A.recipeId);
    await waitSynced(p1.page);
    const journal = await p1.page.evaluate(() => (globalThis as unknown as { __mpDebug: { journal: { all(): unknown[] } } }).__mpDebug.journal.all().length);
    expect(journal).toBe(0);
    await p1.context.close();
  });
});

test.describe('F02/F04 offline: rejection after reload, reconciliation and review', () => {
  test('offline move to a slot P2 then fills is rejected whole; review explains; nothing duplicated', async ({ browser, openPersistent }) => {
    await seedMealFixture();
    const p1 = await openPersistent(ALEX);
    const p2 = await signedInContext(browser, SAM);
    await openPlan(p1.page, D);
    await expect(cell(p1.page, 'lunch')).toContainText(A.name);
    await waitSynced(p1.page);
    await ensureOfflineReady(p1.page);
    await startMove(p1.page, 'lunch', D1, 'lunch', 'absent');
    await p1.context.setOffline(true);
    await expect(p1.page.getByTestId('sync-badge').first()).toHaveAttribute('data-state', /offline/);
    await expect(p1.page.getByTestId('move-dest-status')).toHaveAttribute('data-kind', 'absent'); // confirmed earlier, still known
    await p1.page.getByRole('button', { name: 'Move', exact: true }).click();
    await expect(cell(p1.page, 'lunch')).toContainText('Choose recipe'); // optimistic only
    await chooseRecipe(p2.page, D1, 'lunch', C.name);
    await offlineReload(p1.page);
    await expect(p1.page.getByTestId('plan')).toBeVisible();
    await p1.context.setOffline(false);
    await expect(p1.page.getByTestId('sync-badge').first()).toHaveAttribute('data-state', 'conflict', { timeout: 20_000 });
    await expectServer(D, 'lunch', A.recipeId, A.v1, 2);
    await expectServer(D1, 'lunch', C.recipeId);
    await expectServer(D, 'dinner', B.recipeId, B.v1, 4);
    await expect(cell(p1.page, 'lunch')).toContainText(A.name); // reconciled, not left empty
    await p1.page.goto('/settings/changes');
    await p1.page.getByRole('button', { name: 'Review' }).click();
    await expect(p1.page.getByTestId('change-entry')).toContainText('wasn’t moved');
    await expect(p1.page.getByRole('button', { name: 'Move again' })).toHaveCount(0);
    await p1.context.close();
    await p2.context.close();
  });

  test('offline Undo of a removal is rejected after reload when P2 refilled the slot', async ({ browser, openPersistent }) => {
    await seedMealFixture();
    const p1 = await openPersistent(ALEX);
    const p2 = await signedInContext(browser, SAM);
    await openPlan(p1.page, D);
    await cell(p1.page, 'lunch').getByRole('button', { name: /options/ }).click();
    await p1.page.getByRole('button', { name: /Remove from lunch/ }).click();
    await expectServer(D, 'lunch', null);
    await waitSynced(p1.page);
    await p1.context.setOffline(true);
    await expect(p1.page.getByTestId('sync-badge').first()).toHaveAttribute('data-state', /offline/);
    await undo(p1.page).click();
    await expect(cell(p1.page, 'lunch')).toContainText(A.name); // optimistic only
    await chooseRecipe(p2.page, D, 'lunch', C.name);
    await offlineReload(p1.page);
    await p1.context.setOffline(false);
    await expect(p1.page.getByTestId('sync-badge').first()).toHaveAttribute('data-state', 'conflict', { timeout: 20_000 });
    await expectServer(D, 'lunch', C.recipeId);
    await expect(cell(p1.page, 'lunch')).toContainText(C.name);
    await p1.context.close();
    await p2.context.close();
  });

  test('a move whose destination changed revision (even back to empty) is not reapplied', async ({ browser }) => {
    await seedMealFixture();
    const p1 = await signedInContext(browser, ALEX);
    const p2 = await signedInContext(browser, SAM);
    await openPlan(p1.page, D);
    await waitSynced(p1.page);
    await startMove(p1.page, 'lunch', D1, 'lunch', 'absent');
    await p1.context.setOffline(true);
    await expect(p1.page.getByTestId('sync-badge').first()).toHaveAttribute('data-state', /offline/);
    await expect(p1.page.getByTestId('move-dest-status')).toHaveAttribute('data-kind', 'absent'); // confirmed earlier, still known
    await p1.page.getByRole('button', { name: 'Move', exact: true }).click();
    // P2 fills then clears the destination: visibly empty again, but a new revision.
    await chooseRecipe(p2.page, D1, 'lunch', C.name);
    await p2.page.getByTestId('meal-lunch').getByRole('button', { name: /options/ }).click();
    await p2.page.getByRole('button', { name: /Remove from lunch/ }).click();
    await expectServer(D1, 'lunch', null);
    await p1.context.setOffline(false);
    await expect(p1.page.getByTestId('sync-badge').first()).toHaveAttribute('data-state', 'conflict', { timeout: 20_000 });
    await p1.page.goto('/settings/changes');
    await p1.page.getByRole('button', { name: 'Review' }).click();
    await expect(p1.page.getByTestId('change-entry')).toContainText('wasn’t moved'); // destination revision changed
    await p1.context.close();
    await p2.context.close();
  });
});

test.describe('F04 move recovery records', () => {
  test('a reviewed, still-valid move is reapplied once as one move; an older record is not guessed', async ({ browser }) => {
    await seedMealFixture();
    const p1 = await signedInContext(browser, ALEX);
    await openPlan(p1.page, D);
    await waitSynced(p1.page);
    const src = await serverCell(D, 'lunch');
    // Fault injection: conflict records as a rejected write would leave them (one current, one legacy).
    await p1.page.evaluate(
      ({ src, D, D1, A }) => {
        const s = (globalThis as unknown as { __mpDebug: { journal: { add(e: unknown): boolean }; bump(): void } }).__mpDebug;
        const base = { kind: 'meal', createdAtMs: Date.now(), session: 'older', status: 'conflict', ops: [], error: 'Changed on the other phone.' };
        s.journal.add({ ...base, id: 'move1', label: 'Move meal', recovery: { type: 'move', source: { dateKey: D, slot: 'lunch', choice: { recipeId: A.recipeId, versionId: A.v1, servings: 2 }, changeId: src.changeId }, dest: { dateKey: D1, slot: 'dinner', choice: null, changeId: null }, choice: { recipeId: A.recipeId, versionId: A.v1, servings: 2 } } });
        s.journal.add({ ...base, id: 'legacy1', label: 'Move meal', recovery: { dateKey: D1, slot: 'lunch', choice: { recipeId: A.recipeId, versionId: A.v1, servings: 2 } } });
        s.bump();
      },
      { src: src!, D, D1, A },
    );
    await p1.page.goto('/settings/changes');
    const entries = p1.page.getByTestId('change-entry');
    await expect(entries).toHaveCount(2);
    await entries.nth(1).getByRole('button', { name: 'Review' }).click();
    await expect(entries.nth(1)).toContainText('can’t be safely reapplied');
    await entries.nth(0).getByRole('button', { name: 'Review' }).click();
    await entries.nth(0).getByRole('button', { name: 'Move again' }).click();
    await expectServer(D1, 'dinner', A.recipeId, A.v1, 2);
    await expectServer(D, 'lunch', null);
    await expect(p1.page.getByTestId('change-entry')).toHaveCount(1); // the legacy record is kept for the user to dismiss
    expect(await serverCell(D1, 'lunch')).toBeNull(); // the legacy record was never applied
    await p1.context.close();
  });
});

test.describe('F12 picker selection stays valid', () => {
  test('P2 deletes the selected recipe, then edits another selected one: selection cleared, Add blocked', async ({ browser }) => {
    await seedMealFixture();
    const p1 = await signedInContext(browser, ALEX);
    const p2 = await signedInContext(browser, SAM);
    await openPlan(p1.page, D1);
    await cell(p1.page, 'lunch').getByRole('button', { name: 'Choose recipe' }).click();
    await p1.page.getByTestId('pick-row').filter({ hasText: 'Sesame noodles' }).click();
    await expect(p1.page.getByTestId('add-to-slot')).toBeEnabled();
    await p2.page.goto('/recipes/rcp-sesame-noodles');
    await p2.page.getByRole('button', { name: 'Delete recipe' }).click();
    await p2.page.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(p1.page.getByTestId('picker-notice')).toContainText('deleted on the other phone');
    await expect(p1.page.getByTestId('add-to-slot')).toBeDisabled();
    await p1.page.keyboard.press('Enter');
    await expectServer(D1, 'lunch', null).catch(() => undefined);
    expect(await serverCell(D1, 'lunch')).toBeNull();

    await p1.page.getByTestId('pick-row').filter({ hasText: 'Lemon orzo' }).click();
    await p2.page.goto('/recipes/rcp-lemon-orzo/edit');
    await p2.page.getByLabel('Ingredient 1 quantity').fill('180');
    await p2.page.getByTestId('save-recipe').click();
    await expect(p1.page.getByTestId('picker-notice')).toContainText('just edited on the other phone');
    await expect(p1.page.getByTestId('add-to-slot')).toBeDisabled();
    // Existing pinned meals are never silently upgraded.
    expect((await serverCell(D, 'lunch'))?.versionId).toBe(A.v1);
    await p1.context.close();
    await p2.context.close();
  });
});

test.describe('F14 latest-version preview', () => {
  test('a descriptive amount change (to taste → one pinch) is shown before confirming; Keep leaves the pinned meal unchanged', async ({ browser }) => {
    await seedMealFixture();
    const H = 'households/shared';
    const base = { recipeId: A.recipeId, name: 'Pesto rigatoni', servings: 2, minutes: 20, steps: ['Cook.'], createdBy: ALEX.uid, schemaVersion: 1 };
    const pasta = [{ id: 'i1', name: 'Rigatoni', qty: '200', unit: 'g', text: null }];
    await commit(env.fsHost, env.projectId, [
      { path: `${H}/recipeVersions/ver-f14-a`, data: { ...base, id: 'ver-f14-a', ingredients: [...pasta, { id: 'i2', name: 'Salt', qty: null, unit: '', text: 'to taste' }] }, serverTime: ['createdAt'] },
      { path: `${H}/recipeVersions/ver-f14-b`, data: { ...base, id: 'ver-f14-b', ingredients: [...pasta, { id: 'i2', name: 'Salt', qty: null, unit: '', text: 'one pinch' }] }, serverTime: ['createdAt'] },
      { path: `${H}/meals/${D1}_lunch`, data: { id: `${D1}_lunch`, dateKey: D1, slot: 'lunch', recipeId: A.recipeId, versionId: 'ver-f14-a', servings: 2, changeId: 'f14', baseChangeId: null, updatedBy: ALEX.uid, schemaVersion: 1 }, serverTime: ['updatedAt'] },
    ]);
    const head = await serverDoc(`recipes/${A.recipeId}`);
    await commit(env.fsHost, env.projectId, [{ path: `${H}/recipes/${A.recipeId}`, data: { ...head, currentVersionId: 'ver-f14-b', changeId: 'f14-head' }, serverTime: ['updatedAt'] }]);
    const { page, context } = await signedInContext(browser, ALEX);
    await openPlan(page, D1);
    await expect(page.getByTestId('meal-lunch')).toContainText('Pesto rigatoni');
    await page.getByTestId('meal-lunch').getByRole('button', { name: /options/ }).click();
    await page.getByRole('button', { name: 'Use latest recipe version' }).click();
    await expect(page.locator('.diff-list')).toContainText('Salt: to taste → one pinch');
    await page.getByRole('button', { name: 'Keep this version' }).click();
    expect((await serverCell(D1, 'lunch'))?.versionId).toBe('ver-f14-a');
    await context.close();
  });
});

test.describe('B4 every open meal action is bound to the reviewed source revision', () => {
  const openMenu = async (page: Page, slot: 'lunch' | 'dinner') => {
    await cell(page, slot).getByRole('button', { name: /options/ }).click();
  };
  const servingsTo5 = async (page: Page) => {
    await page.getByRole('button', { name: /Change servings/ }).click();
    for (let i = 0; i < 3; i++) await page.getByRole('button', { name: 'Increase servings' }).click();
  };
  const p2Servings = async (page: Page, slot: 'lunch' | 'dinner') => {
    await openPlan(page, D);
    await openMenu(page, slot);
    await page.getByRole('button', { name: /Change servings/ }).click();
    await page.getByRole('button', { name: 'Increase servings' }).click();
    await page.getByRole('button', { name: 'Save servings' }).click();
  };
  const p2Remove = async (page: Page) => {
    await openPlan(page, D);
    await openMenu(page, 'lunch');
    await page.getByRole('button', { name: /Remove from lunch/ }).click();
    await expect(cell(page, 'lunch')).toContainText('Choose recipe');
  };

  const cases: [string, (p2: Page) => Promise<void>][] = [
    ['P2 replaces A with C', (p2) => chooseRecipe(p2, D, 'lunch', C.name)],
    ['P2 changes A’s servings', (p2) => p2Servings(p2, 'lunch')],
    ['P2 clears the slot', (p2) => p2Remove(p2)],
    ['P2 changes away and back to the same A', async (p2) => {
      await chooseRecipe(p2, D, 'lunch', C.name);
      await expect.poll(async () => (await serverCell(D, 'lunch'))?.recipeId).toBe(C.recipeId);
      await p2.goto(`/plan?d=${D}`);
      await openMenu(p2, 'lunch');
      await p2.getByRole('button', { name: 'Replace recipe' }).click();
      await p2.getByTestId('pick-row').filter({ hasText: A.name }).click();
      await p2.getByTestId('add-to-slot').click();
      const replace = p2.getByRole('button', { name: 'Replace', exact: true });
      if (await replace.isVisible().catch(() => false)) await replace.click();
      await expect.poll(async () => (await serverCell(D, 'lunch'))?.recipeId, { timeout: 15_000 }).toBe(A.recipeId);
    }],
  ];
  for (const [name, act] of cases) {
    test(`servings decision on A is not applied after: ${name}`, async ({ browser }) => {
      await seedMealFixture();
      const p1 = await signedInContext(browser, ALEX);
      const p2 = await signedInContext(browser, SAM);
      await openPlan(p1.page, D);
      await waitSynced(p1.page);
      const before = (await serverCell(D, 'lunch'))!.changeId;
      await openMenu(p1.page, 'lunch');
      await servingsTo5(p1.page);
      await act(p2.page);
      await expect.poll(async () => (await serverCell(D, 'lunch'))?.changeId, { timeout: 15_000 }).not.toBe(before);
      const after = await serverCell(D, 'lunch');
      // P1 receives the change: the dialog stops acting and says why; Save is gone.
      await expect(p1.page.getByTestId('slot-stale')).toContainText('changed on the other phone', { timeout: 15_000 });
      await expect(p1.page.getByRole('button', { name: 'Save servings' })).toHaveCount(0);
      await p1.page.getByTestId('slot-stale').getByRole('button', { name: 'Close' }).click();
      expect(await serverCell(D, 'lunch')).toEqual(after);
      expect(after?.servings ?? null).not.toBe(5);
      await p1.context.close();
      await p2.context.close();
    });
  }

  test('move: the source changes while the destination confirmation is visible → neither cell changes', async ({ browser }) => {
    await seedMealFixture();
    const p1 = await signedInContext(browser, ALEX);
    const p2 = await signedInContext(browser, SAM);
    await openPlan(p1.page, D);
    await waitSynced(p1.page);
    await startMove(p1.page, 'lunch', D, 'dinner', 'occupied');
    await p1.page.getByRole('button', { name: 'Move', exact: true }).click();
    await expect(p1.page.getByRole('button', { name: 'Replace', exact: true })).toBeVisible();
    const dinner = await serverCell(D, 'dinner');
    await p2Servings(p2.page, 'lunch');
    await expect(p1.page.getByTestId('slot-stale')).toBeVisible({ timeout: 15_000 });
    await expect(p1.page.getByRole('button', { name: 'Replace', exact: true })).toHaveCount(0);
    expect(await serverCell(D, 'dinner')).toEqual(dinner);
    expect((await serverCell(D, 'lunch'))?.recipeId).toBe(A.recipeId);
    await p1.context.close();
    await p2.context.close();
  });

  test('latest version: the recipe head changes after the preview → fresh review, nothing written', async ({ browser }) => {
    await seedMealFixture(); // D lunch pinned to A v1; head at v2
    const p1 = await signedInContext(browser, ALEX);
    await openPlan(p1.page, D);
    await waitSynced(p1.page);
    const before = await serverCell(D, 'lunch');
    await openMenu(p1.page, 'lunch');
    await p1.page.getByRole('button', { name: 'Use latest recipe version' }).click();
    await expect(p1.page.locator('.diff-list')).toContainText('Pine nuts');
    // P2 edits the library recipe (new head revision) while the preview is visible.
    const head = await serverDoc(`recipes/${A.recipeId}`);
    await commit(env.fsHost, env.projectId, [{ path: `households/shared/recipes/${A.recipeId}`, data: { ...head, currentVersionId: A.v1, changeId: 'b4-head', baseChangeId: head!.changeId, updatedBy: SAM.uid }, serverTime: ['updatedAt'] }]);
    await expect(p1.page.getByTestId('slot-stale')).toContainText('recipe was just edited', { timeout: 15_000 });
    expect(await serverCell(D, 'lunch')).toEqual(before);
    await p1.context.close();
  });

  test('race: P1 decided before seeing P2’s replacement (offline); the replayed write is rejected and C is untouched', async ({ browser }) => {
    await seedMealFixture();
    const p1 = await signedInContext(browser, ALEX);
    const p2 = await signedInContext(browser, SAM);
    await openPlan(p1.page, D);
    await waitSynced(p1.page);
    await p1.context.setOffline(true);
    await openMenu(p1.page, 'lunch');
    await servingsTo5(p1.page);
    await chooseRecipe(p2.page, D, 'lunch', C.name);
    await expect.poll(async () => (await serverCell(D, 'lunch'))?.recipeId).toBe(C.recipeId);
    const c = await serverCell(D, 'lunch');
    // P1's local check passes (it hasn't seen C); the server must refuse the stale write.
    await p1.page.getByRole('button', { name: 'Save servings' }).click();
    await p1.context.setOffline(false);
    await expect(p1.page.getByTestId('sync-badge').first()).toHaveAttribute('data-state', 'conflict', { timeout: 30_000 });
    expect(await serverCell(D, 'lunch')).toEqual(c);
    await expect(cell(p1.page, 'lunch')).toContainText(C.name);
    await p1.context.close();
    await p2.context.close();
  });
});
