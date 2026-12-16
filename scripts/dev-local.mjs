#!/usr/bin/env node
// npm run dev:local      → emulators + demo seed + Vite dev server (live reload) on :5173
// npm run preview:local  → emulators + demo seed + built, installable PWA on :4173 (offline test target)
// npm run demo:reset     → deletes the saved demo emulator data (demo only, asks first)
import { spawnTool } from './spawn-tool.mjs';
import { existsSync, rmSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { DEMO_USERS, FIXTURE_DATE } from '../fixtures/demo-data.mjs';
import { checkJava, checkNode } from './preflight.mjs';
import { seed } from './seed.mjs';
import { waitFor } from './emulator-rest.mjs';

const PROJECT = 'demo-meal-planner';
const DATA_DIR = '.local/emulator-data';
const preview = process.argv.includes('--preview');

checkNode();

if (process.argv.includes('--reset-demo')) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question(`This deletes the saved DEMO data in ${DATA_DIR} (never real data). Stop dev:local first. Type RESET to continue: `);
  rl.close();
  if (answer.trim() === 'RESET') {
    rmSync(DATA_DIR, { recursive: true, force: true });
    console.info('Demo data removed. The next “npm run dev:local” seeds fresh demo data. Also clear the site data for 127.0.0.1 in your browser.');
  } else console.info('Cancelled.');
  process.exit(0);
}

checkJava();

const children = [];
const TOOLS = { firebase: ['firebase-tools', 'firebase'], vite: ['vite', 'vite'] };
const run = (tool, args, opts = {}) => {
  const [pkg, bin] = TOOLS[tool];
  const c = spawnTool(pkg, bin, args, { stdio: 'inherit', ...opts });
  c.on('error', () => void stop(1));
  children.push(c);
  return c;
};

let stopping = false;
async function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  console.info('\nStopping… (emulator data is saved for next time)');
  for (const c of [...children].reverse()) if (c.exitCode === null) c.kill('SIGINT');
  await Promise.all(children.map((c) => (c.exitCode !== null ? null : new Promise((r) => c.on('exit', r)))));
  process.exit(code);
}
process.on('SIGINT', () => void stop(0));
process.on('SIGTERM', () => void stop(0));

const emuArgs = ['emulators:start', '--project', PROJECT, '--only', 'auth,firestore', '--export-on-exit', DATA_DIR];
if (existsSync(DATA_DIR)) emuArgs.push('--import', DATA_DIR);
const emu = run('firebase', emuArgs);
emu.on('exit', (code) => {
  if (!stopping) {
    console.error(`The emulators stopped unexpectedly (exit ${code}). Check Java and that ports 9099/8080/4000 are free.`);
    void stop(1);
  }
});

const ready = (await waitFor('http://127.0.0.1:9099/')) && (await waitFor('http://127.0.0.1:8080/'));
if (!ready) {
  console.error('Emulators did not become ready within 90 s.');
  await stop(1);
}

const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const res = await seed({ projectId: PROJECT, authHost: '127.0.0.1:9099', fsHost: '127.0.0.1:8080', ifEmpty: true, dates: [...new Set([FIXTURE_DATE, today])] });
console.info(res.seeded ? 'Seeded synthetic demo data.' : 'Using your existing demo data.');

if (preview) {
  const build = run('vite', ['build', '--mode', 'demo', '--outDir', 'dist-demo']);
  const code = await new Promise((r) => build.on('exit', r));
  if (code !== 0) await stop(1);
  run('vite', ['preview', '--mode', 'demo', '--outDir', 'dist-demo', '--port', '4173', '--strictPort']);
} else {
  run('vite', ['--mode', 'demo', '--port', '5173', '--strictPort']);
}

const url = preview ? 'http://localhost:4173' : 'http://localhost:5173';
setTimeout(() => {
  console.info(`
────────────────────────────────────────────────────────
 Meal Planner (${preview ? 'installable PWA preview' : 'dev, live reload'}): ${url}
 Emulator UI: http://127.0.0.1:4000

 Demo logins (synthetic):
   ${DEMO_USERS[0].email}  /  ${DEMO_USERS[0].password}
   ${DEMO_USERS[1].email}  /  ${DEMO_USERS[1].password}
 Use two browser profiles (or one normal + one private window) to see live sync.
 Press Ctrl+C to stop.
────────────────────────────────────────────────────────`);
}, 2500);
