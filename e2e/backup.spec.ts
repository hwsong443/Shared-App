/**
 * F06/F07: restore re-reads and reclassifies at write time, keeps records that appeared after
 * the preview, skips records that depend on a conflicting version, survives an interruption
 * between commit and checkpoint, and refuses to run offline.
 * Synthetic data only; downloaded/derived files live in Playwright's temporary output folder.
 */
import fs from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { itemDocId } from '../fixtures/demo-data.mjs';
import { commit } from '../scripts/emulator-rest.mjs';
import { ALEX, B, D, D1, SAM, env, seedMealFixture, serverCell, serverDoc, signedInContext } from './helpers';

test.describe.configure({ timeout: 150_000 });
const H = 'households/shared';
const CHICKEN = 'chicken thighs|mass';

async function exportFile(page: Page, out: string): Promise<Record<string, unknown[]> & Record<string, unknown>> {
  await page.goto('/settings/backup');
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('export').click()]);
  await download.saveAs(out);
  return JSON.parse(fs.readFileSync(out, 'utf8'));
}
const extra = (id: string) => ({ id, dateKey: D, name: `Synthetic ${id}`, qty: '2', unit: '', text: null, purchased: false, deleted: false, createdAtMs: 1 });

async function choose(page: Page, file: string) {
  await page.getByTestId('import-file').setInputFiles(file);
  await expect(page.getByTestId('import-preview')).toBeVisible({ timeout: 30_000 });
}

test('F06: records that appear after the preview are kept; dependants of a conflicting version are skipped and reported', async ({ browser }, info) => {
  await seedMealFixture();
  const p1 = await signedInContext(browser, ALEX);
  const p2 = await signedInContext(browser, SAM);
  const file = info.outputPath('restore-f06.json');
  const b = await exportFile(p1.page, file);
  // File edits: purchase 240 (absent on the server), favourite Tomato soup, a new extra (to add),
  // a changed copy of Chicken tacos v1 (conflict) and a new D1 dinner pinned to it (dependant).
  (b.shopItems as unknown[]).push({ id: itemDocId(D, CHICKEN), dateKey: D, key: CHICKEN, purchased: '240', checked: false, adjust: null, excluded: false });
  // A new synthetic recipe (head + version, both absent on the server) with a favourite.
  const F = 'rcp-synthetic-f06';
  const baseV = (b.recipeVersions as Record<string, unknown>[]).find((x) => x.id === B.v1)!;
  (b.recipeVersions as unknown[]).push({ ...baseV, id: 'ver-synthetic-f06', recipeId: F, name: 'Synthetic stew' });
  const baseH = (b.recipes as Record<string, unknown>[]).find((x) => x.id === B.recipeId)!;
  (b.recipes as unknown[]).push({ ...baseH, id: F, name: 'Synthetic stew', nameKey: 'synthetic stew', search: 'synthetic stew', currentVersionId: 'ver-synthetic-f06', changeId: 'file-f06' });
  (b.favourites as unknown[]).push({ recipeId: F, favourite: true });
  (b.shopExtras as unknown[]).push(extra('xtra-f06'));
  const v = (b.recipeVersions as { id: string; minutes: number }[]).find((x) => x.id === B.v1)!;
  v.minutes += 7;
  (b.meals as unknown[]).push({ id: `${D1}_dinner`, dateKey: D1, slot: 'dinner', recipeId: B.recipeId, versionId: B.v1, servings: 4, changeId: 'file-d1', updatedBy: ALEX.uid, updatedAtMs: 1 });
  fs.writeFileSync(file, JSON.stringify(b));

  await choose(p1.page, file);
  await expect(p1.page.getByTestId('import-preview')).toContainText('6 to add');
  await expect(p1.page.getByTestId('import-preview')).toContainText('1 conflicts');

  // P2 (its own signed-in context) records a purchase of 90 and sets the favourite off before P1 confirms.
  await p2.page.goto('/settings');
  await commit(env.fsHost, env.projectId, [
    { path: `${H}/shopItems/${itemDocId(D, CHICKEN)}`, data: { id: itemDocId(D, CHICKEN), dateKey: D, key: CHICKEN, purchased: '90', updatedBy: SAM.uid }, serverTime: ['updatedAt'] },
    { path: `${H}/favourites/${F}`, data: { recipeId: F, favourite: false, updatedBy: SAM.uid }, serverTime: ['updatedAt'] },
  ]);

  await p1.page.getByTestId('confirm-import').click();
  await expect(p1.page.getByTestId('backup-message')).toContainText('Restore finished: 3 added', { timeout: 30_000 });
  const report = p1.page.getByTestId('import-report');
  await report.locator('summary').click();
  await expect(report).toContainText(`shopItems ${itemDocId(D, CHICKEN)}: Changed since the preview`);
  await expect(report).toContainText(`favourites ${F}: Changed since the preview`);
  await expect(report).toContainText(`meals ${D1}_dinner: Not restored: it uses recipe version ${B.v1}`);

  expect((await serverDoc(`shopItems/${itemDocId(D, CHICKEN)}`))?.purchased).toBe('90');
  expect((await serverDoc(`favourites/${F}`))?.favourite).toBe(false);
  expect(await serverCell(D1, 'dinner')).toBeNull();
  expect((await serverDoc(`recipeVersions/${B.v1}`))?.minutes).not.toBe(v.minutes);
  expect((await serverDoc(`recipes/${F}`))?.currentVersionId).toBe('ver-synthetic-f06');
  expect((await serverDoc('shopExtras/xtra-f06'))?.name).toBe('Synthetic xtra-f06');
  await p1.context.close();
  await p2.context.close();
});

test('F06/F07: interruption after a commit but before the checkpoint resumes without duplicates; offline blocks confirm and resume', async ({ browser }, info) => {
  await seedMealFixture();
  const p1 = await signedInContext(browser, ALEX);
  const file = info.outputPath('restore-f07.json');
  const b = await exportFile(p1.page, file);
  (b.shopExtras as unknown[]).push(extra('xtra-a'), extra('xtra-b'));
  fs.writeFileSync(file, JSON.stringify(b));

  await choose(p1.page, file);
  await expect(p1.page.getByTestId('import-preview')).toContainText('2 to add');
  // Offline: confirming is disabled (nothing can be half-written from cached data).
  await p1.context.setOffline(true);
  await expect(p1.page.getByTestId('confirm-import')).toBeDisabled({ timeout: 15_000 });
  await p1.context.setOffline(false);
  await expect(p1.page.getByTestId('confirm-import')).toBeEnabled({ timeout: 30_000 });

  await p1.page.evaluate(() => ((window as unknown as { __mpFault: unknown }).__mpFault = { afterCommitBeforeCheckpoint: true }));
  await p1.page.getByTestId('confirm-import').click();
  await expect(p1.page.getByTestId('backup-message')).toContainText('Simulated crash after commit');
  // The commit landed; the checkpoint didn't.
  expect((await serverDoc('shopExtras/xtra-a'))?.name).toBe('Synthetic xtra-a');
  await p1.page.getByTestId('import-resume').click();
  await expect(p1.page.getByTestId('backup-message')).toContainText('Restore finished', { timeout: 30_000 });
  await expect(p1.page.getByTestId('backup-message')).toContainText('0 kept as they are');
  expect((await serverDoc('shopExtras/xtra-b'))?.name).toBe('Synthetic xtra-b');

  // Importing the same file again adds nothing.
  await choose(p1.page, file);
  await expect(p1.page.getByTestId('import-preview')).toContainText('0 to add');
  await p1.context.close();
});

test('F07: double confirm runs one job; cancel during a held chunk stops after it; a failed commit can be retried', async ({ browser }, info) => {
  await seedMealFixture();
  const p1 = await signedInContext(browser, ALEX);
  const file = info.outputPath('restore-f07b.json');
  const b = await exportFile(p1.page, file);
  const ids = Array.from({ length: 250 }, (_, i) => `xtra-c${String(i).padStart(3, '0')}`);
  (b.shopExtras as unknown[]).push(...ids.map(extra));
  fs.writeFileSync(file, JSON.stringify(b));
  await choose(p1.page, file);
  await expect(p1.page.getByTestId('import-preview')).toContainText('250 to add');

  // Hold each chunk so Cancel lands while a chunk is in flight; double-click confirm.
  await p1.page.evaluate(() => ((window as unknown as { __mpFault: unknown }).__mpFault = { holdChunkMs: 1500 }));
  await p1.page.getByTestId('confirm-import').dblclick();
  await expect(p1.page.getByTestId('cancel-import')).toBeVisible();
  await p1.page.getByTestId('cancel-import').click();
  await expect(p1.page.getByTestId('backup-message')).toContainText('Restore stopped. 18 records were added before stopping', { timeout: 30_000 });
  // One chunk = 18 extras (rule-access budget, see restorePlan.ts).
  expect((await serverDoc(`shopExtras/${ids[17]}`))?.name).toBeTruthy();
  expect(await serverDoc(`shopExtras/${ids[18]}`)).toBeNull();

  // A failed commit writes nothing from that chunk and is reported; Resume continues.
  await p1.page.evaluate(() => ((window as unknown as { __mpFault: unknown }).__mpFault = { failNextCommit: true }));
  await p1.page.getByTestId('import-resume').click();
  await expect(p1.page.getByTestId('backup-message')).toContainText('Restore stopped: Simulated commit failure');
  expect(await serverDoc(`shopExtras/${ids[18]}`)).toBeNull();
  await p1.page.getByTestId('import-resume').click();
  await expect(p1.page.getByTestId('backup-message')).toContainText('Restore finished: 250 added', { timeout: 30_000 });
  expect((await serverDoc(`shopExtras/${ids[249]}`))?.name).toBeTruthy();
  await p1.context.close();
});

test('F08: an export that pauses at its read budget resumes from the manifest and downloads one complete, valid file', async ({ browser }, info) => {
  await seedMealFixture();
  const p1 = await signedInContext(browser, ALEX);
  const reference = await exportFile(p1.page, info.outputPath('reference.json'));
  await p1.page.evaluate(() => ((window as unknown as { __mpFault: unknown }).__mpFault = { exportReadBudget: 505 }));
  const download = p1.page.waitForEvent('download');
  await p1.page.getByTestId('export').click();
  let resumes = 0;
  const resume = p1.page.getByTestId('export-resume');
  const got = await Promise.race([download.then(() => true), resume.waitFor().then(() => false)]);
  if (!got) {
    for (;;) {
      await expect(p1.page.getByTestId('backup-message')).toContainText('Paused');
      resumes++;
      await resume.click();
      const done = await Promise.race([download.then(() => true), resume.waitFor({ state: 'detached' }).then(() => resume.waitFor()).then(() => false)]);
      if (done) break;
    }
  }
  expect(resumes).toBeGreaterThan(0);
  const out = info.outputPath('resumed.json');
  await (await download).saveAs(out);
  const file = JSON.parse(fs.readFileSync(out, 'utf8'));
  expect(file.complete).toBe(true);
  for (const c of ['recipes', 'recipeVersions', 'favourites', 'meals', 'shopItems', 'shopExtras']) expect(file[c]).toEqual(reference[c]);
  await p1.context.close();
});
