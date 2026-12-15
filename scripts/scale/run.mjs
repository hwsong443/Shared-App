#!/usr/bin/env node
// Ten-year workload against DISPOSABLE local emulator data only. Started by `npm run test:scale`.
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { DEMO_USERS } from '../../fixtures/demo-data.mjs';
import { assertDemoTarget, clearAuth, clearFirestore, commit, createUser, waitFor } from '../emulator-rest.mjs';
import { householdDocs } from '../seed.mjs';
import { generate, projectStorage, DAYS } from './generate.mjs';

const arg = (n, d) => (process.argv.includes(`--${n}`) ? process.argv[process.argv.indexOf(`--${n}`) + 1] : d);
const projectId = arg('project', 'demo-meal-planner-scale');
const fsHost = process.env.FIRESTORE_EMULATOR_HOST ?? '127.0.0.1:8180';
const authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST ?? '127.0.0.1:9199';
// Guard: never against a live target.
assertDemoTarget(projectId, fsHost, authHost);
if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('Run via “npm run test:scale” so isolated emulators are started.');

const report = { generatedAt: new Date().toISOString(), measured: {}, projected: {}, simulated: [], problems: [] };
const save = () => {
  mkdirSync('.local', { recursive: true });
  writeFileSync('.local/scale-report.json', JSON.stringify(report, null, 2));
};
const t = () => performance.now();

await clearFirestore(fsHost, projectId);
await clearAuth(authHost, projectId);
for (const u of DEMO_USERS) await createUser(authHost, projectId, u);
const { recipes, versions, meals, items } = generate(DEMO_USERS[0].uid);
let t0 = t();
await commit(fsHost, projectId, [...householdDocs(), ...versions, ...recipes, ...meals, ...items]);
report.measured.seed = { days: DAYS, recipeVersions: versions.length, recipes: recipes.length, meals: meals.length, itemStates: items.length, seconds: +((t() - t0) / 1000).toFixed(1) };
const proj = projectStorage([...versions, ...recipes, ...meals, ...items]);
report.projected.storage = { documentsMiB: +(proj.docBytes / 2 ** 20).toFixed(1), indexesMiB: +(proj.indexBytes / 2 ** 20).toFixed(1), note: 'Approximation from Firestore’s documented size formula; real storage and billing differ.' };
console.info('Seeded:', report.measured.seed);

// Build and serve the app against the scale emulators.
const env = { ...process.env, VITE_FIREBASE_PROJECT_ID: projectId };
await new Promise((res, rej) => spawn('npx', ['vite', 'build', '--mode', 'test', '--outDir', 'dist-test'], { stdio: 'inherit', env }).on('exit', (c) => (c === 0 ? res() : rej(new Error('build failed')))));
const server = spawn('npx', ['vite', 'preview', '--mode', 'test', '--outDir', 'dist-test', '--port', '4175', '--strictPort'], { stdio: 'ignore', env });
await waitFor('http://localhost:4175/');

const { chromium } = await import('@playwright/test');
const browser = await chromium.launch(process.env.PW_CHROME_CHANNEL ? { channel: process.env.PW_CHROME_CHANNEL } : {});
try {
  const ctx = await browser.newContext({ viewport: { width: 402, height: 874 }, locale: 'en-GB', timezoneId: 'Europe/London' });
  const page = await ctx.newPage();
  await page.clock.setFixedTime(new Date('2026-12-15T12:00:00Z'));
  await page.goto('http://localhost:4175/');
  await page.getByLabel('Email').fill(DEMO_USERS[0].email);
  await page.getByLabel('Password').fill(DEMO_USERS[0].password);
  t0 = t();
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByTestId('bought-count').first().waitFor({ timeout: 120_000 });
  report.measured.coldLoadToTodayMs = Math.round(t() - t0);
  const snapshot = () => page.evaluate(() => {
    const s = globalThis.__mpDebug;
    return s ? { meals: s.meals.size, items: s.items.size, versionsLoaded: s.versions.size, heads: s.heads.size, readsCounted: s.localUsage().reads } : null;
  });
  report.measured.afterOpeningToday = await snapshot();
  t0 = t();
  await page.reload();
  await page.getByTestId('bought-count').first().waitFor({ timeout: 60_000 });
  report.measured.warmReloadToTodayMs = Math.round(t() - t0);
  const before = await snapshot();
  await page.goto('http://localhost:4175/plan?d=2021-06-15');
  await page.getByTestId('plan').waitFor();
  await page.getByTestId('meal-dinner').getByText(/Recipe \d+/).waitFor({ timeout: 60_000 });
  const after = await snapshot();
  report.measured.openingOneHistoricDay = { mealsInMemoryBefore: before?.meals, mealsInMemoryAfter: after?.meals, readsDelta: (after?.readsCounted ?? 0) - (before?.readsCounted ?? 0), note: 'Meals loaded are bounded to the visible week/month, not the ten-year archive.' };
  if ((after?.meals ?? 0) > 120) throw new Error(`Opening a date loaded ${after.meals} meals — listener scope is not bounded.`);
  await ctx.setOffline(true);
  await page.waitForTimeout(1000);
  await ctx.setOffline(false);
  await page.waitForTimeout(3000);
  report.measured.afterReconnect = await snapshot();
  report.simulated.push('Reconnect simulated with Playwright setOffline (not a real radio).');
  report.measured.localStorageEstimate = await page.evaluate(async () => (await navigator.storage.estimate()).usage ?? null);

  save();
  // Backup of the full ten-year history (capped so a slow emulator can't hang the run).
  await page.goto('http://localhost:4175/settings/backup');
  t0 = t();
  const budgetMs = Number(process.env.MP_EXPORT_BUDGET_MS ?? 480_000);
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: budgetMs }).catch(() => null), page.getByTestId('export').click()]);
  if (!dl) {
    const progress = await page.getByRole('status').filter({ hasText: 'Downloading' }).first().textContent().catch(() => null);
    report.measured.backupExport = { finished: false, budgetSeconds: budgetMs / 1000, lastProgress: progress };
    report.problems.push('Full ten-year export did not finish within the time budget against the local emulator; see lastProgress.');
    save();
    throw new Error('export budget exceeded');
  }
  const path = await dl.path();
  const size = readFileSync(path).length;
  report.measured.backupExport = { finished: true, seconds: +((t() - t0) / 1000).toFixed(1), MiB: +(size / 2 ** 20).toFixed(1) };
  save();

  // Resumable import: interrupt the scan with a reload and confirm it continues from its checkpoint.
  await page.getByTestId('import-file').setInputFiles(path);
  await page.getByText(/Checking existing data: [1-9]/).waitFor({ timeout: 120_000 });
  await page.reload();
  await page.getByTestId('import-file').setInputFiles(path);
  const firstProgress = await page.getByText(/Checking existing data: [\d,]+/).first().textContent({ timeout: 120_000 });
  report.measured.importResume = { firstProgressAfterReload: firstProgress, note: 'A value above 300 shows the scan resumed from its IndexedDB checkpoint rather than restarting.' };
  report.simulated.push('Interruption simulated by reloading the page mid-scan.');
} catch (e) {
  report.problems.push(String(e.message ?? e));
} finally {
  save();
  await browser.close();
  server.kill('SIGINT');
}

console.info('\nScale report (.local/scale-report.json):\n', JSON.stringify(report, null, 2));
if (report.problems.length) process.exit(1);
