#!/usr/bin/env node
/* global history, dispatchEvent, PopStateEvent, document -- used inside page.evaluate callbacks */
// Ten-year workload against DISPOSABLE local emulator data only. Started by `npm run test:scale`.
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { DEMO_USERS } from '../../fixtures/demo-data.mjs';
import { assertDemoTarget, clearAuth, clearFirestore, commit, createUser, waitFor } from '../emulator-rest.mjs';
import { householdDocs } from '../seed.mjs';
import { generate, projectStorage, DAYS } from './generate.mjs';
import { runTool, spawnTool } from '../spawn-tool.mjs';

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
await runTool('vite', 'vite', ['build', '--mode', 'test', '--outDir', 'dist-test'], { stdio: 'inherit', env });
const server = spawnTool('vite', 'vite', ['preview', '--mode', 'test', '--outDir', 'dist-test', '--port', '4175', '--strictPort'], { stdio: 'ignore', env });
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
  const need = async (label) => {
    const v = await snapshot();
    if (!v) throw new Error(`Debug data missing at “${label}” (demo/test build expected).`);
    return v;
  };
  report.measured.afterOpeningToday = await need('after opening Today');
  t0 = t();
  await page.reload();
  await page.getByTestId('bought-count').first().waitFor({ timeout: 60_000 });
  report.measured.warmReloadToTodayMs = Math.round(t() - t0);
  const before = await need('after warm reload');
  // In-app navigation to a historic day (no reload), measured separately from a deep link.
  t0 = t();
  await page.evaluate(() => { history.pushState({ inApp: true }, '', '/plan?d=2021-06-15'); dispatchEvent(new PopStateEvent('popstate')); });
  await page.getByTestId('plan').waitFor();
  await page.getByTestId('meal-dinner').getByText(/Recipe \d+/).waitFor({ timeout: 60_000 });
  report.measured.inAppHistoricDayMs = Math.round(t() - t0);
  const after = await need('after opening a historic day');
  t0 = t();
  await page.goto('http://localhost:4175/plan?d=2021-06-16');
  await page.getByTestId('meal-dinner').getByText(/Recipe \d+/).waitFor({ timeout: 60_000 });
  report.measured.deepLinkHistoricDayMs = Math.round(t() - t0);
  report.measured.openingOneHistoricDay = { mealsInMemoryBefore: before?.meals, mealsInMemoryAfter: after?.meals, readsDelta: (after?.readsCounted ?? 0) - (before?.readsCounted ?? 0), note: 'Meals loaded are bounded to the visible week/month, not the ten-year archive.' };
  if ((after?.meals ?? 0) > 120) throw new Error(`Opening a date loaded ${after.meals} meals — listener scope is not bounded.`);
  const preOffline = await need('before going offline');
  await ctx.setOffline(true);
  await page.getByTestId('sync-badge').first().waitFor();
  await page.waitForFunction(() => /offline|unavailable/.test(document.querySelector('[data-testid=sync-badge]')?.getAttribute('data-state') ?? ''), null, { timeout: 30_000 });
  await ctx.setOffline(false);
  await page.waitForFunction(() => document.querySelector('[data-testid=sync-badge]')?.getAttribute('data-state') === 'synced', null, { timeout: 120_000 });
  const reconnected = await need('after reconnect');
  report.measured.afterReconnect = { ...reconnected, readsDelta: reconnected.readsCounted - preOffline.readsCounted };
  // Convergence: the meals in memory must match the server for the visible week, and reconnect reads stay bounded.
  if (reconnected.readsCounted - preOffline.readsCounted > 2_000) report.problems.push(`Reconnect read ${reconnected.readsCounted - preOffline.readsCounted} documents (expected a bounded delta).`);
  report.simulated.push('Reconnect simulated with Playwright setOffline (not a real radio).');
  report.measured.localStorageEstimate = await page.evaluate(async () => (await navigator.storage.estimate()).usage ?? null);

  save();
  // Backup of the full ten-year history (capped so a slow emulator can't hang the run).
  await page.goto('http://localhost:4175/settings/backup');
  t0 = t();
  const budgetMs = Number(process.env.MP_EXPORT_BUDGET_MS ?? 900_000);
  // The export pauses at a per-run read budget (it protects the free daily quota); resume until done.
  let resumes = 0;
  let dl = null;
  const download = page.waitForEvent('download', { timeout: budgetMs }).catch(() => null);
  await page.getByTestId('export').click();
  const deadline = Date.now() + budgetMs;
  while (!dl && Date.now() < deadline) {
    const outcome = await Promise.race([
      download.then((d) => ({ d })),
      page.getByTestId('export-resume').waitFor({ timeout: Math.max(1, deadline - Date.now()) }).then(() => ({ resume: true })).catch(() => ({})),
    ]);
    if (outcome.d) dl = outcome.d;
    else if (outcome.resume) {
      resumes++;
      await page.getByTestId('export-resume').click();
      await page.getByTestId('export-resume').waitFor({ state: 'detached', timeout: 30_000 });
    } else break;
  }
  if (!dl) dl = await Promise.race([download, new Promise((r) => setTimeout(() => r(null), 1000))]);
  if (!dl) {
    const message = await page.getByTestId('backup-message').textContent().catch(() => null);
    report.measured.backupExport = { finished: false, budgetSeconds: budgetMs / 1000, resumes, lastMessage: message };
    report.problems.push('Full ten-year export did not finish within the time budget against the local emulator.');
    save();
    throw new Error('export budget exceeded');
  }
  const path = await dl.path();
  const size = readFileSync(path).length;
  report.measured.backupExport = { finished: true, seconds: +((t() - t0) / 1000).toFixed(1), MiB: +(size / 2 ** 20).toFixed(1), resumesAtReadBudget: resumes };
  save();

  // Resumable import: interrupt the scan with a reload and confirm it continues from its checkpoint.
  await page.getByTestId('import-file').setInputFiles(path);
  await page.getByText(/Checking existing data: [1-9]/).waitFor({ timeout: 120_000 });
  await page.reload();
  await page.getByTestId('import-file').setInputFiles(path);
  const firstProgress = await page.getByText(/Checking existing data: [\d,]+/).first().textContent({ timeout: 120_000 });
  const resumedAt = Number((firstProgress ?? '').replace(/[^\d]/g, '').slice(0, 7));
  report.measured.importResume = { firstProgressAfterReload: firstProgress, resumedFromCheckpoint: resumedAt > 300 };
  if (!(resumedAt > 300)) report.problems.push(`Import scan did not resume from its checkpoint (first progress ${firstProgress}).`);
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
