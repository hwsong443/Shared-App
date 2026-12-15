export function pacificDayStart(now?: Date): { quotaDay: string; start: Date };
export function sumDeltas(series: unknown, dayStart: Date): number | null;
export function latestGauge(series: unknown): number | null;
export function summarise(input: { reads: unknown; writes: unknown; deletes: unknown; stored: unknown }, now?: Date, source?: string): import('../../src/domain/usage').UsageSummary;
