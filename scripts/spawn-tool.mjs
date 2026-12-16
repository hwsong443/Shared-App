// Cross-platform process helpers: run locked local tools with the current Node binary
// (process.execPath + the package's own bin script) instead of `npx`, which needs a shell on Windows.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';

export function binPath(pkg, bin = pkg) {
  const dir = path.join(process.cwd(), 'node_modules', pkg);
  const meta = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'));
  const rel = typeof meta.bin === 'string' ? meta.bin : meta.bin?.[bin];
  if (!rel) throw new Error(`${pkg} has no “${bin}” command. Run npm ci first.`);
  return path.join(dir, rel);
}

/** Spawns a locally installed tool; reports spawn failures instead of hanging. */
export function spawnTool(pkg, bin, args, opts = {}) {
  const child = spawn(process.execPath, [binPath(pkg, bin), ...args], opts);
  child.on('error', (e) => console.error(`Couldn’t start ${bin}: ${e.message}`));
  return child;
}

/** Resolves when the tool exits with 0; rejects with its exit code or signal otherwise. */
export function runTool(pkg, bin, args, opts = {}) {
  return new Promise((resolve, reject) => {
    const child = spawnTool(pkg, bin, args, opts);
    child.on('error', reject);
    child.on('exit', (code, signal) => (code === 0 ? resolve() : reject(new Error(`${bin} ${args[0] ?? ''} failed (${signal ?? `exit ${code}`})`))));
  });
}
