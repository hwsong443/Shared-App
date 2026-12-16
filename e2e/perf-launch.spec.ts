/**
 * P1/P2 launch and date-switch timings (opt-in: MP_PERF=1). Ends at the `mp:day-usable:<date>`
 * performance mark: the selected day's meals, pinned versions and shopping list are usable (not a
 * skeleton). Raw samples go to .local/perf-launch-<label>.json (ignored).
 */
import fs from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { ALEX, D, seedMealFixture } from './helpers';

// No fake clock here (it would distort performance timings); dates are reached via /plan?d=.

test.skip(!process.env.MP_PERF, 'performance harness is opt-in (MP_PERF=1)');
test.describe.configure({ timeout: 600_000 });

const markTime = (page: Page, name: string) =>
  page.waitForFunction((n) => performance.getEntriesByName(n)[0]?.startTime ?? null, name, { timeout: 60_000, polling: 20 }).then((h) => h.jsonValue() as Promise<number>);
const stats = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return { n: s.length, median: +s[Math.floor(s.length / 2)]!.toFixed(1), min: +s[0]!.toFixed(1), max: +s.at(-1)!.toFixed(1), samples: xs.map((x) => +x.toFixed(1)) };
};

test('launches and cached date switching', async ({ browser }) => {
  await seedMealFixture();
  const result: Record<string, unknown> = { label: process.env.PERF_LABEL ?? 'run', fixture: 'e2e seedMealFixture', viewport: '402x874' };
  const fresh: number[] = [];
  const returning: number[] = [];
  const reload: number[] = [];
  for (let run = 0; run < 5; run++) {
    const context = await browser.newContext({ viewport: { width: 402, height: 874 } });
    let page = await context.newPage();
    await page.goto(`/plan?d=${D}`);
    await page.getByLabel('Email').fill(ALEX.email);
    await page.getByLabel('Password').fill(ALEX.password);
    const t0 = await page.evaluate(() => performance.now());
    await page.getByRole('button', { name: 'Sign in' }).click();
    fresh.push((await markTime(page, `mp:day-usable:${D}`)) - t0);
    await expect(page.getByTestId('sync-badge').first()).toHaveAttribute('data-state', 'synced', { timeout: 30_000 });
    await page.waitForFunction(async () => (await navigator.serviceWorker?.getRegistration())?.active?.state === 'activated');
    // Returning signed-in cold launch: a new document in the same profile (auth, SW, cache warm).
    await page.close();
    page = await context.newPage();
    await page.goto(`/plan?d=${D}`);
    returning.push(await markTime(page, `mp:day-usable:${D}`));
    await expect(page.getByTestId('sync-badge').first()).toHaveAttribute('data-state', 'synced', { timeout: 30_000 });
    await page.reload();
    reload.push(await markTime(page, `mp:day-usable:${D}`));
    await context.close();
  }
  result.freshProfileSignInToUsableMs = stats(fresh);
  result.returningColdLaunchToUsableMs = stats(returning);
  result.warmReloadToUsableMs = stats(reload);

  // Cached date switching: 30 taps on "Next day" after warm-up, tap → that date usable.
  const context = await browser.newContext({ viewport: { width: 402, height: 874 } });
  const page = await context.newPage();
  await page.goto(`/plan?d=${D}`);
  await page.getByLabel('Email').fill(ALEX.email);
  await page.getByLabel('Password').fill(ALEX.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await markTime(page, `mp:day-usable:${D}`);
  await page.getByRole('link', { name: 'Today' }).click(); // Today keeps the selected date D
  // Visit the next 30 days once (warm), return to D (a fresh document), then measure cached switches.
  for (let i = 1; i <= 30; i++) {
    await page.getByRole('button', { name: 'Next day' }).click();
    await markTime(page, `mp:day-usable:${new Date(Date.UTC(2026, 11, 15 + i)).toISOString().slice(0, 10)}`);
  }
  await page.goto(`/plan?d=${D}`);
  await markTime(page, `mp:day-usable:${D}`);
  await page.getByRole('link', { name: 'Today' }).click();
  const sw: number[] = [];
  for (let i = 1; i <= 30; i++) {
    const day = new Date(Date.UTC(2026, 11, 15 + i)).toISOString().slice(0, 10);
    const t0 = await page.evaluate(() => {
      const t = performance.now();
      (document.querySelector('button[aria-label="Next day"]') as HTMLButtonElement).click();
      return t;
    });
    sw.push((await markTime(page, `mp:day-usable:${day}`)) - t0);
  }
  result.cachedDateSwitchTapToUsableMs = stats(sw);
  await context.close();
  fs.mkdirSync('.local', { recursive: true });
  fs.writeFileSync(`.local/perf-launch-${result.label}.json`, JSON.stringify(result, null, 2));
  console.info(JSON.stringify(result));
});
