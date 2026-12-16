/**
 * F13: recipe drafts survive browser Back (incl. iOS swipe-back, which is a popstate), reload and
 * backgrounding inside the 300 ms draft delay; save and discard can't be resurrected later.
 */
import { expect, test, type Page } from '@playwright/test';
import { ALEX, reseed, signedInContext } from './helpers';

test.describe.configure({ timeout: 120_000 });
const name = (page: Page) => page.getByLabel('Recipe name');
const storedDraft = (page: Page) =>
  page.evaluate(() => {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)!;
      if (k.includes(':draft:rcp-lemon-orzo')) return localStorage.getItem(k);
    }
    return null;
  });

/** In-app navigation (same document), so browser Back is a popstate like iOS swipe-back. */
async function openEditor(page: Page, expected = 'Lemon orzo') {
  await page.goto('/recipes/rcp-lemon-orzo');
  await page.getByRole('button', { name: 'Edit recipe' }).first().click();
  await expect(page).toHaveURL(/\/edit$/);
  await expect(name(page)).toHaveValue(expected);
}

test.beforeEach(async () => {
  await reseed('a');
});

test('Back within the draft delay keeps the latest text and offers a way back (no Back loop)', async ({ browser }) => {
  const { page, context } = await signedInContext(browser, ALEX);
  await openEditor(page);
  await name(page).fill('Lemon orzo zq81');
  await page.goBack(); // immediately, well inside 300 ms
  await expect(page).not.toHaveURL(/\/edit$/);
  await expect(page.getByTestId('toast')).toContainText('kept as a draft');
  expect(await storedDraft(page)).toContain('Lemon orzo zq81');
  await page.getByRole('button', { name: 'Return to draft' }).click();
  await expect(page).toHaveURL(/\/edit$/);
  await expect(name(page)).toHaveValue('Lemon orzo zq81');
  await expect(page.getByText('Restored your unsaved changes.')).toBeVisible();
  // Back again from the restored editor leaves it (no loop back into the editor).
  await page.goBack();
  await expect(page).not.toHaveURL(/\/edit$/);
  await context.close();
});

test('reload and backgrounding inside the delay flush the newest value', async ({ browser }) => {
  const { page, context } = await signedInContext(browser, ALEX);
  await openEditor(page);
  await name(page).fill('Lemon orzo bg42');
  const atHide = await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)!;
      if (k.includes(':draft:rcp-lemon-orzo')) return localStorage.getItem(k);
    }
    return null;
  });
  expect(atHide).toContain('Lemon orzo bg42');
  await name(page).fill('Lemon orzo rl77');
  await page.reload();
  await expect(name(page)).toHaveValue('Lemon orzo rl77');
  await expect(page.getByText('Restored your unsaved changes.')).toBeVisible();
  await context.close();
});

test('explicit discard and a successful save cannot be resurrected by a delayed write', async ({ browser }) => {
  const { page, context } = await signedInContext(browser, ALEX);
  await openEditor(page);
  await name(page).fill('Lemon orzo dd10');
  await page.getByRole('button', { name: 'Cancel' }).click();
  await page.getByRole('button', { name: 'Discard', exact: true }).click();
  await expect(page).not.toHaveURL(/\/edit$/);
  await page.waitForTimeout(400); // negative check: outlast the 300 ms draft timer
  expect(await storedDraft(page)).toBeNull();
  await openEditor(page);

  await name(page).fill('Lemon orzo saved');
  await page.getByTestId('save-recipe').click();
  await expect(page).toHaveURL(/\/recipes\/rcp-lemon-orzo$/);
  expect(await storedDraft(page)).toBeNull();
  await page.getByRole('button', { name: 'Edit recipe' }).first().click();
  await expect(name(page)).toHaveValue('Lemon orzo saved');
  await expect(page.getByText('Restored your unsaved changes.')).toHaveCount(0);
  await context.close();
});
