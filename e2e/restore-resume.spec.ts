/**
 * B5: a restore resumes from its durable checkpoint, verified from structured demo
 * instrumentation (not UI text or timing): the loaded checkpoint equals the last persisted one
 * and the first processed range starts exactly there. Negative controls: a cleared checkpoint,
 * another file and another account all start fresh and are not reported as resumes.
 */
import fs from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { ALEX, D, SAM, reseed, serverDoc, signedInContext } from './helpers';

test.describe.configure({ timeout: 300_000 });
type Dbg = { uid: string; fingerprint: string; total: number; loaded: { phase: string; scanned: number; written: number } | null; firstScanStart: number | null; firstWriteStart: number | null; persisted: { phase: string; scanned: number; written: number } | null };
const dbg = (page: Page) => page.evaluate(() => (globalThis as unknown as { __mpRestoreDebug?: unknown }).__mpRestoreDebug ?? null) as Promise<Dbg | null>;
const fault = (page: Page, f: Record<string, unknown>) => page.evaluate((x) => ((globalThis as unknown as { __mpFault: unknown }).__mpFault = x), f);

async function makeFile(page: Page, out: string, extras: number) {
  await page.goto('/settings/backup');
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('export').click()]);
  await download.saveAs(out);
  const b = JSON.parse(fs.readFileSync(out, 'utf8'));
  for (let i = 0; i < extras; i++) b.shopExtras.push({ id: `xr-${String(i).padStart(4, '0')}`, dateKey: D, name: `Synthetic ${i}`, qty: '1', unit: '', text: null, purchased: false, deleted: false, createdAtMs: 1 });
  fs.writeFileSync(out, JSON.stringify(b));
  return b;
}
async function choose(page: Page, file: string, f?: Record<string, unknown>) {
  await page.goto('/settings/backup');
  if (f) await fault(page, f);
  await page.getByTestId('import-file').setInputFiles(file);
}

test('preview and write resume exactly at the persisted checkpoint; restarts are never reported as resumes', async ({ browser }, info) => {
  await reseed('a');
  const p1 = await signedInContext(browser, ALEX);
  const file = info.outputPath('resume.json');
  await makeFile(p1.page, file, 400);

  // Preview: stop deterministically after a checkpoint ≥ 300 is persisted, then reload.
  await choose(p1.page, file, { stopScanAt: 300 });
  await expect(p1.page.getByTestId('backup-message')).toContainText('Test barrier: preview stopped at', { timeout: 90_000 });
  const persisted = (await dbg(p1.page))!.persisted!;
  expect(persisted.phase).toBe('scan');
  expect(persisted.scanned).toBeGreaterThanOrEqual(300);
  await p1.page.reload();
  await choose(p1.page, file);
  await expect(p1.page.getByTestId('import-preview')).toBeVisible({ timeout: 60_000 });
  const resumed = (await dbg(p1.page))!;
  expect(resumed.loaded).toEqual(persisted); // the same durable checkpoint, loaded before any work
  expect(resumed.firstScanStart).toBe(persisted.scanned); // first processed range starts at the saved cursor

  // Write: stop after a persisted write checkpoint, reload, resume the same file.
  await fault(p1.page, { stopWriteAt: 18 });
  await p1.page.getByTestId('confirm-import').click();
  await expect(p1.page.getByTestId('backup-message')).toContainText('Test barrier: restore stopped at', { timeout: 90_000 });
  const wp = (await dbg(p1.page))!.persisted!;
  expect(wp.phase).toBe('write');
  await p1.page.reload();
  await choose(p1.page, file);
  await expect(p1.page.getByTestId('import-preview')).toBeVisible({ timeout: 60_000 });
  expect((await dbg(p1.page))!.loaded).toEqual(wp);
  await p1.page.getByTestId('confirm-import').click();
  await expect(p1.page.getByTestId('backup-message')).toContainText('Restore finished: 400 added', { timeout: 170_000 });
  expect((await dbg(p1.page))!.firstWriteStart).toBe(wp.written);
  expect((await serverDoc('shopExtras/xr-0399'))?.name).toBe('Synthetic 399');
  await p1.context.close();
});

test('negative controls: cleared checkpoint, another file and another account start fresh', async ({ browser }, info) => {
  await reseed('a');
  const p1 = await signedInContext(browser, ALEX);
  const file = info.outputPath('neg.json');
  await makeFile(p1.page, file, 400);
  await choose(p1.page, file, { stopScanAt: 300 });
  await expect(p1.page.getByTestId('backup-message')).toContainText('Test barrier', { timeout: 90_000 });

  // Another file: not resumed.
  const other = info.outputPath('other.json');
  const b = JSON.parse(fs.readFileSync(file, 'utf8'));
  b.shopExtras.pop();
  fs.writeFileSync(other, JSON.stringify(b));
  await choose(p1.page, other, { stopScanAt: 300 });
  await expect(p1.page.getByTestId('backup-message')).toContainText('Test barrier', { timeout: 90_000 });
  let d = (await dbg(p1.page))!;
  expect(d.loaded).toBeNull();
  expect(d.firstScanStart).toBe(0);

  // Cleared checkpoint: a full restart, not a resume.
  await p1.page.evaluate(async (uid) => {
    await new Promise<void>((res) => {
      const q = indexedDB.deleteDatabase(`meal-planner-jobs-${uid}`);
      q.onsuccess = q.onerror = q.onblocked = () => res();
    });
  }, ALEX.uid);
  await p1.page.reload();
  await choose(p1.page, file);
  await expect(p1.page.getByTestId('import-preview')).toBeVisible({ timeout: 60_000 });
  d = (await dbg(p1.page))!;
  expect(d.loaded).toBeNull();
  expect(d.firstScanStart).toBe(0);
  await p1.context.close();

  // Another account on a fresh profile can't see or reuse ALEX's checkpoint.
  const p2 = await signedInContext(browser, SAM);
  await choose(p2.page, file);
  await expect(p2.page.getByTestId('import-preview')).toBeVisible({ timeout: 60_000 });
  d = (await dbg(p2.page))!;
  expect(d.uid).toBe(SAM.uid);
  expect(d.loaded).toBeNull();
  expect(d.firstScanStart).toBe(0);
  await p2.context.close();
});
