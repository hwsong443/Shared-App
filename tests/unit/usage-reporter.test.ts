import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { pacificDayStart, summarise } from '../../scripts/usage-reporter/summarise.mjs';
import { levelFor, validateUsageSummary } from '../../src/domain/usage';

const fx = (n: string) => JSON.parse(readFileSync(`tests/fixtures/${n}.json`, 'utf8'));
const now = new Date('2026-12-15T20:00:00Z'); // 12:00 in Los Angeles (PST, UTC-8)

describe('usage reporter (fixtures, no network)', () => {
  it('uses the Pacific quota day, including across DST', () => {
    expect(pacificDayStart(now).start.toISOString()).toBe('2026-12-15T08:00:00.000Z');
    expect(pacificDayStart(now).quotaDay).toBe('2026-12-15');
    expect(pacificDayStart(new Date('2026-07-01T20:00:00Z')).start.toISOString()).toBe('2026-07-01T07:00:00.000Z');
  });
  it('sums only today’s deltas, takes the latest storage gauge, and never reports missing data as zero', () => {
    const s = summarise({ reads: fx('monitoring-reads'), writes: null, deletes: { timeSeries: [] }, stored: fx('monitoring-storage') }, now);
    expect(s.reads).toBe(150);
    expect(s.writes).toBeNull();
    expect(s.deletes).toBeNull();
    expect(s.storedBytes).toBe(5242880);
    expect(s.egressBytesMonth).toBeNull();
    expect(validateUsageSummary(s)).not.toBeNull();
  });
  it('simulated threshold crossings map to the agreed levels', () => {
    const at = (reads: number) => levelFor(summarise({ reads: { timeSeries: [{ points: [{ interval: { endTime: now.toISOString() }, value: { int64Value: String(reads) } }] }] }, writes: null, deletes: null, stored: null }, now).reads!, 50_000);
    expect([at(34_000), at(36_000), at(43_000), at(48_000), at(50_000)]).toEqual(['normal', 'info', 'warning', 'critical', 'exhausted']);
  });
});
