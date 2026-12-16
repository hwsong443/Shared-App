// Fails a release build clearly when the public web configuration is missing or invalid.
// Reads .env.production.local / .env.production / process env. Never deploys anything.
import { existsSync, readFileSync } from 'node:fs';

const env = { ...process.env };
for (const f of ['.env.production', '.env.production.local']) {
  if (!existsSync(f)) continue;
  for (const line of readFileSync(f, 'utf8').split('\n')) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (m && !line.trim().startsWith('#')) env[m[1]] ??= m[2].replace(/^["']|["']$/g, '');
  }
}
const required = ['VITE_FIREBASE_API_KEY', 'VITE_FIREBASE_AUTH_DOMAIN', 'VITE_FIREBASE_PROJECT_ID', 'VITE_FIREBASE_APP_ID'];
const missing = required.filter((k) => !env[k]);
const problems = [];
if (missing.length) problems.push(`Missing: ${missing.join(', ')}`);
if (env.VITE_FIREBASE_MODE === 'demo') problems.push('VITE_FIREBASE_MODE=demo is not allowed in a release build.');
if (env.VITE_FIREBASE_PROJECT_ID?.startsWith('demo-')) problems.push('A "demo-" project ID is not allowed in a release build.');
if (env.VITE_FIREBASE_PROJECT_ID && !/^[a-z0-9-]{4,40}$/.test(env.VITE_FIREBASE_PROJECT_ID)) problems.push('VITE_FIREBASE_PROJECT_ID looks invalid.');
if (env.VITE_FIREBASE_AUTH_DOMAIN && !/^[a-z0-9.-]+$/.test(env.VITE_FIREBASE_AUTH_DOMAIN)) problems.push('VITE_FIREBASE_AUTH_DOMAIN looks invalid.');
if (problems.length) {
  console.error(`\nRelease configuration problem:\n  - ${problems.join('\n  - ')}\n\nCopy .env.example to .env.production.local and fill in your Firebase web app values (README “Release configuration”).\nFor a local demo build use “npm run preview:local” instead.\n`);
  process.exit(1);
}
console.info(`Release config OK for project ${env.VITE_FIREBASE_PROJECT_ID}.`);
