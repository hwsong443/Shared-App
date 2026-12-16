/**
 * Listener/document retention and timing probes (local Chromium; not iPhone performance).
 * Writes measurements to .local/perf-<label>.json. Asserts only bounded scope, never timings.
 */
import { expect, test, type Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { ALEX, D, SAM, goTab, reseed, signedInContext, waitSynced } from './helpers';

type Counts = { listeners: number; metas: number; meals: number; items: number; extras: number; versions: number; reads: number } | null;
const counts = (page: Page): Promise<Counts> =>
  page.evaluate(() => {
    const s = (globalThis as unknown as { __mpDebug?: Record<string, unknown> & { localUsage(): { reads: number } } }).__mpDebug;
    if (!s) return null;
    const size = (k: string) => ((s[k] as Map<unknown, unknown> | undefined)?.size ?? -1);
    return { listeners: size('ranges'), metas: size('meta'), meals: size('meals'), items: size('items'), extras: size('extras'), versions: size('versions'), reads: s.localUsage().reads };
  });

test('date hopping: 100 days, return, grace interval, remote edit appears once', async ({ browser }) => {
  test.setTimeout(180_000);
  await reseed('a');
  // P1/P2: no fake clock for the measured client (it would distort performance marks).
  const aCtx = await browser.newContext({ viewport: { width: 402, height: 874 } });
  const a = { context: aCtx, page: await aCtx.newPage() };
  await a.page.goto(`/plan?d=${D}`);
  await a.page.getByLabel('Email').fill(ALEX.email);
  await a.page.getByLabel('Password').fill(ALEX.password);
  await a.page.getByRole('button', { name: 'Sign in' }).click();
  await goTab(a.page, 'Today'); // keeps the selected date D
  const b = await signedInContext(browser, SAM);
  await waitSynced(a.page);
  const initial = await counts(a.page);
  expect(initial, 'debug data missing').not.toBeNull();
  let peak = initial!;
  const usable = (d: string) => a.page.waitForFunction((n) => performance.getEntriesByName(n).length > 0, `mp:day-usable:${d}`, { timeout: 30_000, polling: 10 });
  // 100 genuine taps on "Next day" (dispatched in the page, so no automation actionability waits),
  // each until that date's meals, versions and list are usable; these are uncached days.
  const perSwitch: number[] = [];
  const t0 = Date.now();
  for (let i = 1; i <= 100; i++) {
    const d = new Date(Date.UTC(2026, 11, 15 + i)).toISOString().slice(0, 10);
    const s0 = await a.page.evaluate(() => {
      const t = performance.now();
      (document.querySelector('button[aria-label="Next day"]') as HTMLButtonElement).click();
      return t;
    });
    await usable(d);
    perSwitch.push((await a.page.evaluate((n) => performance.getEntriesByName(n)[0]!.startTime, `mp:day-usable:${d}`)) - s0);
    if (i % 10 === 0) {
      const c = (await counts(a.page))!;
      peak = Object.fromEntries(Object.entries(c).map(([k, v]) => [k, Math.max(v, (peak as Record<string, number>)[k]!)])) as NonNullable<Counts>;
    }
  }
  const hopMs = Date.now() - t0;
  const sorted = [...perSwitch].sort((x, y) => x - y);
  const switchStats = { n: sorted.length, median: +sorted[50]!.toFixed(1), p95: +sorted[94]!.toFixed(1), max: +sorted[99]!.toFixed(1) };
  // Rapid reversal: back 100 days in the app to the starting date (all cached now).
  await a.page.goto(`/plan?d=${D}`);
  await goTab(a.page, 'Today');
  await expect(a.page.getByTestId('meal-dinner')).toContainText('Pesto rigatoni');
  await a.page.waitForTimeout(22_000); // beyond the 20 s listener grace interval
  const settled = (await counts(a.page))!;
  // Remote edit by the other phone on the starting day appears exactly once.
  await goTab(b.page, 'Shop');
  await b.page.getByTestId('add-item').click();
  await b.page.getByRole('textbox', { name: 'Item', exact: true }).fill('Remote probe item');
  await b.page.getByRole('button', { name: 'Add item' }).last().click();
  await goTab(a.page, 'Shop');
  await expect(a.page.getByTestId('shop-row').filter({ hasText: 'Remote probe item' })).toHaveCount(1);
  const report = { label: process.env.PERF_LABEL ?? 'run', hopMs100: hopMs, switchTapToUsableMs: switchStats, initial, peak, settled };
  mkdirSync('.local', { recursive: true });
  writeFileSync(`.local/perf-${report.label}.json`, JSON.stringify(report, null, 1));
  console.info(JSON.stringify(report));
  // Bounded scope: settled listeners return close to the initial set.
  expect(settled.listeners).toBeLessThanOrEqual(initial!.listeners + 2);
  await a.context.close();
  await b.context.close();
});
