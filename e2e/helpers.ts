import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { DEMO_USERS, FIXTURE_DATE, OUTSIDER } from '../fixtures/demo-data.mjs';
import { seed } from '../scripts/seed.mjs';

export const env = {
  projectId: process.env.MP_TEST_PROJECT ?? 'demo-meal-planner-test',
  authHost: process.env.FIREBASE_AUTH_EMULATOR_HOST ?? '127.0.0.1:9199',
  fsHost: process.env.FIRESTORE_EMULATOR_HOST ?? '127.0.0.1:8180',
};

export const [ALEX, SAM] = DEMO_USERS;
export { OUTSIDER, FIXTURE_DATE };

/** Fresh, deterministic data for each test. */
export async function reseed(fixture: 'a' | 'b' | 'none' = 'a', opts: { keepAuth?: boolean } = {}) {
  await seed({ ...env, fixture, reset: true, resetAuth: !opts.keepAuth, dates: [FIXTURE_DATE] });
}

/** Freezes wall-clock time at noon on Tuesday 15 December 2026 (Europe/London), leaving timers real. */
export async function freezeDate(page: Page) {
  await page.clock.setFixedTime(new Date('2026-12-15T12:00:00Z'));
}

export async function signIn(page: Page, user: { email: string; password: string }, opts: { freeze?: boolean } = {}) {
  if (opts.freeze !== false) await freezeDate(page);
  await page.goto('/');
  await page.getByLabel('Email').fill(user.email);
  await page.getByLabel('Password').fill(user.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

export async function signedInContext(browser: Browser, user: { email: string; password: string }, viewport = { width: 402, height: 874 }): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  await signIn(page, user);
  await expect(page.getByTestId('today')).toBeVisible();
  return { context, page };
}

export async function waitSynced(page: Page) {
  await expect(page.getByTestId('sync-badge').first()).toHaveAttribute('data-state', 'synced', { timeout: 20_000 });
}

export async function goTab(page: Page, name: 'Today' | 'Recipes' | 'Plan' | 'Shop') {
  await page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name }).click();
}
