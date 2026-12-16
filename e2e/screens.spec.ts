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

test.describe('F15 single status and toast placement', () => {
  test('folded portrait Shop shows one sync status (the rail control, which still opens Settings)', async ({ browser }) => {
    await reseed('a');
    const context = await browser.newContext({ viewport: { width: 382, height: 580 } });
    const page = await context.newPage();
    await signIn(page, ALEX);
    await goTab(page, 'Shop');
    await expect(page.getByTestId('shop')).toBeVisible();
    await expect(page.getByTestId('sync-badge')).toHaveCount(1);
    await expect(page.getByText('Synced', { exact: true })).toHaveCount(1);
    await page.getByTestId('sync-badge').click();
    await expect(page).toHaveURL(/\/settings/);
    await context.close();
  });

  for (const vp of [
    { name: 'folded landscape (left rail)', width: 594, height: 368 },
    { name: 'folded portrait (right rail)', width: 382, height: 580 },
    { name: 'expanded (right rail)', width: 951, height: 585 },
  ]) {
    test(`Undo toast clears the rail and both Shop and Undo take taps at their centres — ${vp.name}`, async ({ browser }) => {
      await reseed('a');
      const context = await browser.newContext({ viewport: { width: vp.width, height: vp.height } });
      const page = await context.newPage();
      await signIn(page, ALEX);
      await goTab(page, 'Plan');
      await page.getByTestId('meal-lunch').getByRole('button', { name: /options/ }).click();
      await page.getByRole('button', { name: /Remove from lunch/ }).click();
      const toast = page.getByTestId('toast');
      await expect(toast).toBeVisible();
      const nav = page.getByRole('navigation', { name: 'Primary' });
      const [t, n] = [(await toast.boundingBox())!, (await nav.boundingBox())!];
      const overlaps = t.x < n.x + n.width && n.x < t.x + t.width && t.y < n.y + n.height && n.y < t.y + t.height;
      expect(overlaps, 'toast overlaps the navigation rail').toBe(false);
      // Hit-testing at the actual centres: the element there must be the control itself.
      const hit = async (loc: ReturnType<Page['getByRole']>) => {
        const b = (await loc.boundingBox())!;
        return page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('a,button')?.textContent?.trim() ?? null, { x: b.x + b.width / 2, y: b.y + b.height / 2 });
      };
      expect(await hit(page.getByRole('button', { name: 'Undo' }))).toBe('Undo');
      expect(await hit(nav.getByRole('link', { name: 'Shop' }))).toContain('Shop');
      await page.getByRole('button', { name: 'Undo' }).click();
      await expect(page.getByTestId('meal-lunch')).toContainText('Burrata toast');
      await nav.getByRole('link', { name: 'Shop' }).click();
      await expect(page.getByTestId('shop')).toBeVisible();
      await context.close();
    });
  }
});

test('live resizing with an open meal dialog and on Shop keeps state, one status and no extra listeners', async ({ browser }) => {
  await reseed('a');
  const context = await browser.newContext({ viewport: { width: 402, height: 874 } });
  const page = await context.newPage();
  await signIn(page, ALEX);
  await goTab(page, 'Plan');
  const listeners = () => page.evaluate(() => (globalThis as unknown as { __mpDebug: { ranges: Map<string, unknown> } }).__mpDebug.ranges.size);
  await page.getByTestId('meal-lunch').getByRole('button', { name: /options/ }).click();
  await page.getByRole('button', { name: /Change servings/ }).click();
  await page.getByRole('button', { name: 'Increase servings' }).click();
  const value = await page.getByRole('dialog').getByText(/^\d+$/).first().textContent();
  const before = await listeners();
  for (const vp of [{ width: 951, height: 585 }, { width: 594, height: 368 }, { width: 382, height: 580 }, { width: 669, height: 867 }, { width: 402, height: 874 }]) {
    await page.setViewportSize(vp);
    await expect(page.getByRole('button', { name: 'Save servings' })).toBeVisible();
    await expect(page.getByRole('dialog').getByText(/^\d+$/).first()).toHaveText(value!);
  }
  // Layouts with a month calendar add one month range; listeners are keyed, so never duplicated.
  expect(await listeners()).toBeLessThanOrEqual(before + 2);
  await page.getByRole('button', { name: 'Back' }).click();
  await page.keyboard.press('Escape');
  await goTab(page, 'Shop');
  for (const vp of [{ width: 382, height: 580 }, { width: 594, height: 406 }, { width: 951, height: 620 }, { width: 385, height: 571 }, { width: 320, height: 568 }]) {
    await page.setViewportSize(vp);
    await expect(page.getByTestId('shop')).toBeVisible();
    await expect(page.getByTestId('sync-badge')).toHaveCount(1);
  }
  await context.close();
});

test('folding and unfolding leaves the app exactly window-sized, with nothing to scroll', async ({ browser }) => {
  await reseed('a');
  const context = await browser.newContext({ viewport: { width: 382, height: 580 } });
  const page = await context.newPage();
  await signIn(page, ALEX);
  await expect(page.getByTestId('today')).toBeVisible();
  const fit = () =>
    page.evaluate(() => {
      const doc = document.scrollingElement!;
      return {
        vh: getComputedStyle(document.documentElement).getPropertyValue('--vh').trim(),
        app: Math.round(document.querySelector('.app')!.getBoundingClientRect().height),
        inner: window.innerHeight,
        overflow: doc.scrollHeight - doc.clientHeight,
        scrollY: window.scrollY,
      };
    });
  // Folded → unfolded → folded → unfolded, as in the bug report.
  for (const vp of [{ width: 951, height: 585 }, { width: 382, height: 580 }, { width: 951, height: 585 }, { width: 382, height: 618 }]) {
    await page.setViewportSize(vp);
    await expect.poll(async () => (await fit()).vh).toBe(`${vp.height}px`);
    const f = await fit();
    expect(f.app).toBe(f.inner);
    expect(f.overflow).toBeLessThanOrEqual(0);
    expect(f.scrollY).toBe(0);
  }
  await context.close();
});

test('sliding along the glass tab bar selects the tab under the finger; a tap still selects one tab', async ({ browser }) => {
  for (const vp of [{ width: 382, height: 580 }, { width: 402, height: 874 }, { width: 951, height: 585 }]) {
    await reseed('a');
    const context = await browser.newContext({ viewport: vp });
    const page = await context.newPage();
    await signIn(page, ALEX);
    await expect(page.getByTestId('today')).toBeVisible();
    const nav = page.getByRole('navigation', { name: 'Primary' });
    const centre = async (name: string) => {
      const b = (await nav.getByRole('link', { name }).boundingBox())!;
      return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
    };
    const from = await centre('Today');
    const to = await centre('Plan');
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 8 });
    await expect(nav.locator('.nav-item.under')).toHaveText('Plan');
    await page.mouse.up();
    await expect(page.getByTestId('plan')).toBeVisible();
    await expect(nav.getByRole('link', { name: 'Plan' })).toHaveAttribute('aria-current', 'page');
    await expect(nav.locator('.nav-item.under')).toHaveCount(0);
    await nav.getByRole('link', { name: 'Shop' }).click();
    await expect(page.getByTestId('shop')).toBeVisible();
    await expect(nav.getByRole('link', { name: 'Shop' })).toHaveAttribute('aria-current', 'page');
    await context.close();
  }
});
