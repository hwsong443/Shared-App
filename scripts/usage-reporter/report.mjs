#!/usr/bin/env node
// Trusted usage reporter, run by an OWNER-ENABLED scheduled GitHub Action on the default branch.
// Auth: a short-lived access token from Workload Identity Federation (GOOGLE_OAUTH_ACCESS_TOKEN).
// Least privilege: roles/monitoring.viewer + permission to write one document (roles/datastore.user).
// It never scans documents: it reads Cloud Monitoring metrics and writes ONE sanitised summary.
import { pacificDayStart, summarise } from './summarise.mjs';

const project = process.env.FIREBASE_PROJECT_ID;
const token = process.env.GOOGLE_OAUTH_ACCESS_TOKEN;
const dryRun = process.argv.includes('--dry-run');
if (!project || !token) {
  console.error('FIREBASE_PROJECT_ID and GOOGLE_OAUTH_ACCESS_TOKEN are required (see README “Usage reporter”).');
  process.exit(1);
}
if (project.startsWith('demo-')) {
  console.error('Refusing to report for a demo project.');
  process.exit(1);
}

const now = new Date();
const { start } = pacificDayStart(now);
const auth = { Authorization: `Bearer ${token}` };

async function series(metric, startTime) {
  const qs = new URLSearchParams({
    filter: `metric.type = "${metric}"`,
    'interval.startTime': startTime.toISOString(),
    'interval.endTime': now.toISOString(),
    view: 'FULL',
  });
  const res = await fetch(`https://monitoring.googleapis.com/v3/projects/${project}/timeSeries?${qs}`, { headers: auth });
  if (!res.ok) {
    console.warn(`Metric ${metric} unavailable (${res.status}).`);
    return null;
  }
  return res.json();
}

const summary = summarise({
  reads: await series('firestore.googleapis.com/document/read_ops_count', start),
  writes: await series('firestore.googleapis.com/document/write_ops_count', start),
  deletes: await series('firestore.googleapis.com/document/delete_ops_count', start),
  stored: await series('firestore.googleapis.com/storage/data_and_index_storage_bytes', new Date(now.getTime() - 3 * 86_400_000)),
}, now);

console.info(JSON.stringify({ ...summary, notes: summary.notes.length }, null, 1));
if (dryRun) process.exit(0);

const enc = (v) => (v === null ? { nullValue: null } : typeof v === 'number' ? { integerValue: String(Math.round(v)) } : typeof v === 'string' ? { stringValue: v } : Array.isArray(v) ? { arrayValue: { values: v.map(enc) } } : { nullValue: null });
const fields = Object.fromEntries(Object.entries(summary).filter(([k]) => k !== 'checkedAtMs').map(([k, v]) => [k, enc(v)]));
fields.checkedAt = { timestampValue: now.toISOString() };
const url = `https://firestore.googleapis.com/v1/projects/${project}/databases/(default)/documents/households/shared/status/usage`;
const res = await fetch(url, { method: 'PATCH', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ fields }) });
if (!res.ok) {
  console.error(`Could not write the summary (${res.status}).`);
  process.exit(1);
}
console.info('Usage summary published.');
