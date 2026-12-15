#!/usr/bin/env node
// npm run test:local → fresh, isolated emulators (separate ports/project), then rules + browser tests.
// npm run test:scale → the same isolated emulators, then the ten-year workload (disposable data only).
import { spawn } from 'node:child_process';
import { checkJava, checkNode } from './preflight.mjs';

checkNode();
checkJava();
const scale = process.argv.includes('--scale');
const project = scale ? 'demo-meal-planner-scale' : 'demo-meal-planner-test';
const inner = scale
  ? `node scripts/scale/run.mjs --project ${project}`
  : 'npm run test:rules && npx playwright test';
const child = spawn('npx', ['firebase', 'emulators:exec', '--config', 'firebase.test.json', '--project', project, '--only', 'auth,firestore', inner], {
  stdio: 'inherit',
  env: { ...process.env, MP_TEST_PROJECT: project },
});
process.on('SIGINT', () => child.kill('SIGINT'));
child.on('exit', (code) => process.exit(code ?? 1));
