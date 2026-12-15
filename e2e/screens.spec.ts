/**
 * Visual capture at the five primary CSS viewports (+ alternate heights) and layout checks.
 * Screenshots go to screenshots/<browser>/ (git-ignored) for manual comparison with the
 * reference boards. Compare hierarchy, spacing, reflow, colours and control placement.
 */
import { expect, test, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { ALEX, goTab, reseed, signIn } from './helpers';

const SIZES = [
  { name: '16pro-portrait', width: 402, height: 874 },
  { name: '16pro-reduced', width: 402, height: 760 },
  { name: 'duo-folded-portrait', width: 382, height: 580 },
  { name: 'duo-folded-portrait-618', width: 382, height: 618 },
  { name: 'duo-folded-landscape', width: 594, height: 368 },
  { name: 'duo-folded-landscape-406', width: 594, height: 406 },
  { name: 'duo-unfolded-landscape', width: 951, height: 585 },
  { name: 'duo-unfolded-landscape-620', width: 951, height: 620 },
  { name: 'duo-unfolded-portrait', width: 669, height: 867 },
  { name: 'duo-unfolded-portrait-902', width: 669, height: 902 },
  { name: 'narrow-320', width: 320, height: 568 },
  { name: 'split-window', width: 385, height: 571 },
  { name: 'desktop', width: 1440, height: 900 },
];
const PRIMARY = new Set(['16pro-portrait', 'duo-folded-portrait', 'duo-folded-landscape', 'duo-unfolded-landscape', 'duo-unfolded-portrait']);

async function noHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(() => {
    const main = document.querySelector('main');
    const docW = document.documentElement.clientWidth;
    const wide = [...document.querySelectorAll<HTMLElement>('main *')].filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.right > docW + 1 && getComputedStyle(el).position !== 'fixed';
    });
    return { scroll: (main?.scrollWidth ?? 0) - (main?.clientWidth ?? 0), offenders: wide.slice(0, 3).map((e) => e.className || e.tagName) };
  });
  expect(overflow.scroll, `horizontal overflow: ${overflow.offenders.join(', ')}`).toBeLessThanOrEqual(1);
}

async function snap(page: Page, dir: string, size: string, screen: string) {
  await page.waitForTimeout(250);
  await noHorizontalOverflow(page);
  await page.screenshot({ path: `${dir}/${size}--${screen}.png` });
}

test.describe.configure({ mode: 'serial' });

test('capture all screens at every size', async ({ browser }, info) => {
  test.setTimeout(600_000);
  const dir = `screenshots/${info.project.name}`;
  mkdirSync(dir, { recursive: true });
  for (const size of SIZES) {
    const full = PRIMARY.has(size.name);
    await reseed('a');
    const context = await browser.newContext({ viewport: { width: size.width, height: size.height } });
    const page = await context.newPage();
    await signIn(page, ALEX);
    await expect(page.getByTestId('today')).toBeVisible();
    await expect(page.getByTestId('meal-dinner')).toContainText('Pesto rigatoni');
    await snap(page, dir, size.name, '1-today');
    await goTab(page, 'Shop');
    await expect(page.getByTestId('shop-row')).toHaveCount(6);
    await snap(page, dir, size.name, '2-shop');
    await goTab(page, 'Recipes');
    await expect(page.getByTestId('recipe-row')).toHaveCount(6);
    await snap(page, dir, size.name, '3-recipes');
    if (full) {
      await page.getByTestId('recipe-row').filter({ hasText: 'Lemon orzo' }).getByRole('link').click();
      await expect(page.getByTestId('recipe-detail')).toContainText('Baby spinach');
      await snap(page, dir, size.name, '4-detail');
      await page.goto('/recipes/rcp-lemon-orzo/edit');
      await expect(page.getByTestId('editor')).toBeVisible();
      await snap(page, dir, size.name, '5-editor-ingredients');
      const methodTab = page.getByRole('tab', { name: /Method/ });
      if (await methodTab.count()) await methodTab.click();
      await snap(page, dir, size.name, '6-editor-method');
      await page.getByRole('button', { name: 'Cancel' }).click();
      // Plan with an empty dinner (Fixture B state) and the picker.
      await reseed('b', { keepAuth: true });
      await page.goto('/plan');
      await expect(page.getByTestId('plan')).toBeVisible();
      await expect(page.getByTestId('meal-dinner')).toContainText('Choose recipe');
      await snap(page, dir, size.name, '7-plan');
      await page.getByTestId('meal-dinner').getByRole('button', { name: 'Choose recipe' }).click();
      await page.getByTestId('pick-row').filter({ hasText: 'Lemon orzo' }).click();
      await snap(page, dir, size.name, '8-picker');
      await page.getByTestId('add-to-slot').click();
      await expect(page.getByTestId('meal-dinner')).toContainText('Lemon orzo');
      await snap(page, dir, size.name, '9-plan-populated');
    }
    await context.close();
  }
});

test('live resizing keeps a dirty editor, tab and date', async ({ browser }) => {
  await reseed('a');
  const context = await browser.newContext({ viewport: { width: 402, height: 874 } });
  const page = await context.newPage();
  await signIn(page, ALEX);
  await page.getByRole('button', { name: 'Next day' }).click();
  await page.goto('/recipes/rcp-lemon-orzo/edit');
  await page.getByLabel('Recipe name').fill('Lemon orzo, resized');
  await page.getByRole('tab', { name: /Method/ }).click();
  await page.getByRole('textbox', { name: 'Step 3' }).fill('Finish with lemon juice, feta and pepper.');
  for (const vp of [
    { width: 951, height: 585 },
    { width: 594, height: 368 },
    { width: 382, height: 580 },
    { width: 669, height: 867 },
    { width: 402, height: 874 },
  ]) {
    await page.setViewportSize(vp);
    await expect(page.getByLabel('Recipe name').or(page.getByText('Lemon orzo, resized')).first()).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'Step 3' })).toHaveValue('Finish with lemon juice, feta and pepper.');
  }
  await expect(page.getByLabel('Recipe name')).toHaveValue('Lemon orzo, resized');
  // Selected date survives too.
  await page.getByRole('button', { name: 'Cancel' }).click();
  await page.getByRole('button', { name: 'Discard' }).click();
  await goTab(page, 'Today');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Tomorrow');
  await context.close();
});

test('touch targets are at least 44px and Save stays reachable with the keyboard up', async ({ browser }) => {
  await reseed('a');
  const context = await browser.newContext({ viewport: { width: 402, height: 874 } });
  const page = await context.newPage();
  await signIn(page, ALEX);
  for (const tab of ['Today', 'Recipes', 'Plan', 'Shop'] as const) {
    await goTab(page, tab);
    await page.waitForTimeout(200);
    const small = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>('main button, main a, nav a, main label.tick')]
        .filter((el) => el.offsetParent !== null && !el.classList.contains('text-btn') && !el.closest('.meta'))
        .map((el) => ({ el: el.getAttribute('aria-label') || el.textContent?.trim().slice(0, 30), r: el.getBoundingClientRect() }))
        .filter(({ r }) => r.width < 43.5 || r.height < 43.5)
        .map(({ el, r }) => `${el} ${Math.round(r.width)}x${Math.round(r.height)}`),
    );
    expect(small, `small targets on ${tab}`).toEqual([]);
  }
  await page.goto('/recipes/new');
  await page.setViewportSize({ width: 402, height: 520 }); // simulates the on-screen keyboard
  await page.getByLabel('Recipe name').focus();
  await expect(page.getByTestId('save-recipe')).toBeInViewport();
  await context.close();
});
