/**
 * B3: restores into an EMPTY household must stay within Firestore's rule document-access limits
 * (20 per transaction/batch, 10 per operation). Heads and meals each look up a distinct version.
 */
import fs from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { ALEX, FIXTURE_DATE, reseed, serverDoc, signedInContext } from './helpers';

test.describe.configure({ timeout: 300_000 });

type Rec = Record<string, unknown>;
async function exportFile(page: Page, out: string): Promise<Rec> {
  await page.goto('/settings/backup');
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('export').click()]);
  await download.saveAs(out);
  return JSON.parse(fs.readFileSync(out, 'utf8'));
}

/** n synthetic recipes (head + its own distinct version) and n meals pinned to distinct versions. */
function synth(b: Rec, n: number, meals: number): Rec {
  const v0 = (b.recipeVersions as Rec[])[0]!;
  const h0 = (b.recipes as Rec[]).find((h) => h.id === v0.recipeId)!;
  const versions: Rec[] = [];
  const heads: Rec[] = [];
  for (let i = 0; i < n; i++) {
    const id = `rcp-b3-${String(i).padStart(4, '0')}`;
    const vid = `ver-b3-${String(i).padStart(4, '0')}`;
    versions.push({ ...v0, id: vid, recipeId: id, name: `Synthetic ${i}` });
    heads.push({ ...h0, id, name: `Synthetic ${i}`, nameKey: `synthetic ${i}`, search: `synthetic ${i}`, currentVersionId: vid, changeId: `b3-${i}`, deleted: false, deletedAtMs: null });
  }
  const mealRecs: Rec[] = [];
  for (let i = 0; i < meals; i++) {
    const d = new Date(Date.UTC(2027, 0, 1) + Math.floor(i / 2) * 86_400_000).toISOString().slice(0, 10);
    const slot = i % 2 ? 'dinner' : 'lunch';
    mealRecs.push({ id: `${d}_${slot}`, dateKey: d, slot, recipeId: heads[i % n]!.id, versionId: versions[i % n]!.id, servings: 2, changeId: `b3m-${i}`, updatedBy: ALEX.uid, updatedAtMs: 1 });
  }
  return { ...b, recipes: heads, recipeVersions: versions, favourites: [], meals: mealRecs, shopItems: [], shopExtras: [] };
}

for (const [n, m] of [[25, 0], [120, 60]] as const) {
  test(`restore ${n} distinct heads${m ? ` and ${m} meals pinned to distinct versions` : ''} into an empty household`, async ({ browser }, info) => {
    await reseed('a');
    const p1 = await signedInContext(browser, ALEX);
    const src = await exportFile(p1.page, info.outputPath('src.json'));
    await p1.context.close();
    const file = info.outputPath(`b3-${n}.json`);
    fs.writeFileSync(file, JSON.stringify(synth(src, n, m)));
    await reseed('empty');
    const p = await signedInContext(browser, ALEX);
    await p.page.goto('/settings/backup');
    await p.page.getByTestId('import-file').setInputFiles(file);
    await expect(p.page.getByTestId('import-preview')).toContainText(`${2 * n + m} to add`, { timeout: 60_000 });
    await p.page.getByTestId('confirm-import').click();
    await expect(p.page.getByTestId('backup-message')).toContainText(`Restore finished: ${2 * n + m} added`, { timeout: 180_000 });
    expect((await serverDoc(`recipes/rcp-b3-${String(n - 1).padStart(4, '0')}`))?.currentVersionId).toBe(`ver-b3-${String(n - 1).padStart(4, '0')}`);
    // Re-import adds nothing.
    await p.page.getByTestId('import-file').setInputFiles(file);
    await expect(p.page.getByTestId('import-preview')).toContainText('0 to add', { timeout: 60_000 });
    void FIXTURE_DATE;
    await p.context.close();
  });
}
