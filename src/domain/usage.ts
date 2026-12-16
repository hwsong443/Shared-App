/** Quota levels and usage-summary interpretation. Pure. */

export type QuotaLevel = 'normal' | 'info' | 'warning' | 'critical' | 'exhausted';

/** Spark plan reference limits — verify against current Firebase pricing before release. */
export const SPARK_LIMITS = {
  storedBytes: 1024 ** 3,
  readsPerDay: 50_000,
  writesPerDay: 20_000,
  deletesPerDay: 20_000,
  egressBytesPerMonth: 10 * 1024 ** 3,
} as const;

export function levelFor(used: number, limit: number): QuotaLevel {
  if (!(limit > 0) || !(used >= 0)) return 'normal';
  const pct = used / limit;
  if (pct >= 1) return 'exhausted';
  if (pct >= 0.95) return 'critical';
  if (pct >= 0.85) return 'warning';
  if (pct >= 0.7) return 'info';
  return 'normal';
}

const ORDER: QuotaLevel[] = ['normal', 'info', 'warning', 'critical', 'exhausted'];
export function worstLevel(levels: QuotaLevel[]): QuotaLevel {
  return levels.reduce<QuotaLevel>((w, l) => (ORDER.indexOf(l) > ORDER.indexOf(w) ? l : w), 'normal');
}

/** True when optional work (prefetch, large imports) should pause. */
export function shouldPauseOptional(level: QuotaLevel): boolean {
  return level === 'critical' || level === 'exhausted';
}

/** Sanitised summary published by the trusted reporter (status/usage). */
export interface UsageSummary {
  schemaVersion: 1;
  source: string;
  checkedAtMs: number;
  /** The Firestore quota day (Pacific time) the operation counts belong to. */
  quotaDay: string;
  reads: number | null;
  writes: number | null;
  deletes: number | null;
  storedBytes: number | null;
  egressBytesMonth: number | null;
  notes: string[];
}

export interface MetricView {
  label: string;
  used: number | null;
  limit: number;
  level: QuotaLevel | 'unavailable';
}

export function metricViews(s: UsageSummary | null): MetricView[] {
  const mk = (label: string, used: number | null | undefined, limit: number): MetricView => ({
    label,
    used: used ?? null,
    limit,
    level: used == null ? 'unavailable' : levelFor(used, limit),
  });
  return [
    mk('Reads today', s?.reads, SPARK_LIMITS.readsPerDay),
    mk('Writes today', s?.writes, SPARK_LIMITS.writesPerDay),
    mk('Deletes today', s?.deletes, SPARK_LIMITS.deletesPerDay),
    mk('Stored data (incl. indexes)', s?.storedBytes, SPARK_LIMITS.storedBytes),
    mk('Outbound transfer this month', s?.egressBytesMonth, SPARK_LIMITS.egressBytesPerMonth),
  ];
}

/** Summary is stale when older than this; stale data never blocks essential edits. */
export const STALE_AFTER_MS = 3 * 60 * 60 * 1000;

export function isStale(s: UsageSummary | null, nowMs: number): boolean {
  return !s || nowMs - s.checkedAtMs > STALE_AFTER_MS;
}

export function validateUsageSummary(x: unknown): UsageSummary | null {
  if (!x || typeof x !== 'object') return null;
  const o = x as Record<string, unknown>;
  const num = (v: unknown) => (v === null || v === undefined ? null : typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined);
  const fields = ['reads', 'writes', 'deletes', 'storedBytes', 'egressBytesMonth'] as const;
  const out: Partial<UsageSummary> = {};
  for (const f of fields) {
    const v = num(o[f]);
    if (v === undefined) return null;
    out[f] = v;
  }
  if (typeof o.checkedAtMs !== 'number' || typeof o.source !== 'string' || typeof o.quotaDay !== 'string') return null;
  return {
    schemaVersion: 1,
    source: o.source.slice(0, 80),
    checkedAtMs: o.checkedAtMs,
    quotaDay: o.quotaDay.slice(0, 10),
    reads: out.reads ?? null,
    writes: out.writes ?? null,
    deletes: out.deletes ?? null,
    storedBytes: out.storedBytes ?? null,
    egressBytesMonth: out.egressBytesMonth ?? null,
    notes: Array.isArray(o.notes) ? o.notes.filter((n): n is string => typeof n === 'string').slice(0, 5) : [],
  };
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ['KiB', 'MiB', 'GiB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v < 10 ? 1 : 0)} ${units[i]}`;
}
