#!/usr/bin/env node
// npm run test:local → fresh, isolated emulators (separate ports/project), then rules + browser tests.
// npm run test:scale → the same isolated emulators, then the ten-year workload (disposable data only).
import { checkJava, checkNode } from './preflight.mjs';
import { spawnTool } from './spawn-tool.mjs';

checkNode();
checkJava();
const scale = process.argv.includes('--scale');
const project = scale ? 'demo-meal-planner-scale' : 'demo-meal-planner-test';
// Forward only known, validated scale options (e.g. `npm run test:scale -- --years 1`).
const yi = process.argv.indexOf('--years');
const years = yi > 0 ? process.argv[yi + 1] : '10';
if (!/^(1|5|10)$/.test(years)) throw new Error('--years must be 1, 5 or 10.');
const ri = process.argv.indexOf('--restore-only');
const restoreOnly = ri > 0 ? process.argv[ri + 1] : null;
if (restoreOnly && !/^\.local\/[\w.-]+\.json$/.test(restoreOnly)) throw new Error('--restore-only must name a file in .local/');
const inner = scale
  ? `node scripts/scale/run.mjs --project ${project} --years ${years}${restoreOnly ? ` --restore-only ${restoreOnly}` : ''}`
  : 'npm run test:rules && npx playwright test';
const child = spawnTool('firebase-tools', 'firebase', ['emulators:exec', '--config', 'firebase.test.json', '--project', project, '--only', 'auth,firestore', inner], {
  stdio: 'inherit',
  env: { ...process.env, MP_TEST_PROJECT: project },
});
process.on('SIGINT', () => child.kill('SIGINT'));
child.on('error', () => process.exit(1));
child.on('exit', (code, signal) => {
  if (signal) console.error(`Stopped by ${signal}.`);
  process.exit(code ?? 1);
});
