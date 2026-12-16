import { describe, expect, it } from 'vitest';
import { classifyResume, parseProgress } from '../../scripts/scale/progress.mjs';

describe('B5 progress parsing', () => {
  it('parses done and total separately (the old digit-stripping read "300 of 84,384" as 3008438)', () => {
    expect(parseProgress('Checking existing data: 0 of 84,384')).toEqual({ phase: 'Checking existing data', done: 0, total: 84384 });
    expect(parseProgress('Checking existing data: 300 of 84,384').done).toBe(300);
    expect(parseProgress('Checking existing data: 600 of 84,384').done).toBe(600);
    expect(parseProgress('Restoring: 84,384 of 84,384').done).toBe(84384);
  });
  it('rejects malformed, missing and out-of-range labels', () => {
    for (const bad of ['', 'Checking existing data: 300', 'Checking: 3,00 of 10', 'Checking: 11 of 10', 'Checking: 1 of 0', 'x: 99999999999999999999 of 99999999999999999999']) {
      expect(() => parseProgress(bad)).toThrow();
    }
    expect(() => parseProgress(undefined as unknown as string)).toThrow();
  });
  it('a resume requires a loaded checkpoint and the first range starting at its cursor', () => {
    expect(classifyResume({ loaded: { scanned: 600, written: 0 }, firstScanStart: 600 })).toEqual({ resumed: true, start: 600 });
    expect(classifyResume({ loaded: null, firstScanStart: 0 })).toEqual({ resumed: false, start: 0 });
    expect(() => classifyResume({ loaded: { scanned: 600, written: 0 }, firstScanStart: 0 })).toThrow();
    expect(() => classifyResume(null)).toThrow(); // missing instrumentation
    expect(() => classifyResume({ loaded: null, firstScanStart: null })).toThrow();
  });
});
