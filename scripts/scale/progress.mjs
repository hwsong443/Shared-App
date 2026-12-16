// B5: strict parsing of a progress label such as "Checking existing data: 300 of 84,384".
// Prefer structured demo instrumentation (window.__mpRestoreDebug); this is only a fallback.
const LABEL = /^([A-Za-z][A-Za-z ]*): (\d{1,3}(?:,\d{3})*|\d+) of (\d{1,3}(?:,\d{3})*|\d+)$/;

/** @returns {{ phase: string, done: number, total: number }} */
export function parseProgress(text) {
  if (typeof text !== 'string') throw new Error('Progress label missing.');
  const m = LABEL.exec(text.trim());
  if (!m) throw new Error(`Unrecognised progress label: ${JSON.stringify(text)}`);
  const num = (s) => {
    const n = Number(s.replace(/,/g, ''));
    if (!Number.isSafeInteger(n)) throw new Error(`Invalid number in progress label: ${s}`);
    return n;
  };
  const done = num(m[2]);
  const total = num(m[3]);
  if (total <= 0 || done < 0 || done > total) throw new Error(`Out-of-range progress: ${done} of ${total}`);
  return { phase: m[1], done, total };
}

/**
 * Classifies a run from structured instrumentation: a resume only if a checkpoint was loaded
 * and the first processed range began exactly at its cursor.
 */
export function classifyResume(dbg, phase = 'scan') {
  if (!dbg) throw new Error('Restore instrumentation missing (demo/test build expected).');
  const start = phase === 'scan' ? dbg.firstScanStart : dbg.firstWriteStart;
  const cursor = phase === 'scan' ? dbg.loaded?.scanned : dbg.loaded?.written;
  if (start === null || start === undefined) throw new Error('No work was processed after loading.');
  if (!dbg.loaded) return { resumed: false, start };
  if (start !== cursor) throw new Error(`Resumed at ${start}, but the loaded checkpoint was at ${cursor}.`);
  return { resumed: cursor > 0, start };
}
