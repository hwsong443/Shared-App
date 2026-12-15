// Checks local prerequisites without installing anything system-wide.
import { spawnSync } from 'node:child_process';

export function checkNode() {
  const [maj, min] = process.versions.node.split('.').map(Number);
  if (maj !== 22 || min < 12) {
    console.error(`Node ${process.versions.node} found; this project needs Node 22 LTS (22.12 or newer). See README “Prerequisites”.`);
    process.exit(1);
  }
}

export function checkJava() {
  const r = spawnSync('java', ['-version'], { encoding: 'utf8' });
  if (r.error || r.status !== 0) {
    console.error('Java was not found. The Firestore emulator needs a JDK (21 recommended). See README “Prerequisites” — nothing was installed for you.');
    process.exit(1);
  }
  const m = /version "(\d+)/.exec(`${r.stderr}${r.stdout}`);
  const v = m ? Number(m[1]) : 0;
  if (v && v < 21) {
    console.error(`Java ${v} found; the Firestore emulator needs JDK 21 or newer. See README “Prerequisites”.`);
    process.exit(1);
  }
}
