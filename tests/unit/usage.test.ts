import { describe, expect, it } from 'vitest';
import { isStale, levelFor, metricViews, shouldPauseOptional, validateUsageSummary, worstLevel } from '../../src/domain/usage';

describe('quota levels', () => {
  it('uses the agreed thresholds', () => {
    expect(levelFor(34_999, 50_000)).toBe('normal');
    expect(levelFor(35_000, 50_000)).toBe('info');
    expect(levelFor(42_500, 50_000)).toBe('warning');
    expect(levelFor(47_499, 50_000)).toBe('warning');
    expect(levelFor(47_500, 50_000)).toBe('critical');
    expect(levelFor(50_000, 50_000)).toBe('exhausted');
    expect(shouldPauseOptional('critical')).toBe(true);
    expect(shouldPauseOptional('warning')).toBe(false);
    expect(worstLevel(['normal', 'warning', 'info'])).toBe('warning');
  });
  it('shows missing metrics as unavailable, never zero', () => {
    const views = metricViews(null);
    expect(views.every((v) => v.level === 'unavailable' && v.used === null)).toBe(true);
  });
  it('validates reporter summaries', () => {
    const ok = validateUsageSummary({ source: 'gh', checkedAtMs: 1, quotaDay: '2026-12-15', reads: 10, writes: null, deletes: 0, storedBytes: 5, egressBytesMonth: null });
    expect(ok?.writes).toBeNull();
    expect(validateUsageSummary({ source: 'gh', checkedAtMs: 1, quotaDay: 'x', reads: -1 })).toBeNull();
    expect(isStale(ok, 1 + 4 * 3600_000)).toBe(true);
  });
});
