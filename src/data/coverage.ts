/**
 * B2: offline completeness by document identity, not counts.
 *
 * A coverage baseline records, per date, exactly which documents the server confirmed:
 *  - meals: a two-bit slot mask (bit 0 lunch, bit 1 dinner) of confirmed meal documents,
 *    including cleared-slot tombstones; an unset bit is confirmed absence;
 *  - items / extras: the exact confirmed document IDs (an empty list is confirmed absence).
 * A baseline is (re)established only from a complete authoritative result: not from the cache,
 * and not from a snapshot that still contains unresolved local writes (the previous baseline is
 * kept until a clean server result replaces it, removals included). Offline, a day is complete
 * only if every confirmed ID is present in the listener's current hydrated result; unrelated
 * pending documents never stand in for missing ones. A missing baseline means "unknown".
 */
export type CoverageKind = 'meals' | 'items' | 'extras';
export type CoverageValue = number | string[];
export const COVERAGE_VERSION = 2;

export interface SnapDoc {
  id: string;
  dateKey: string;
}

const SLOT_BIT: Record<string, number> = { lunch: 1, dinner: 2 };

export function covKey(kind: CoverageKind, dateKey: string) {
  return `${kind}:${dateKey}`;
}

/** Inclusive list of date keys (bounded). */
export function datesIn(start: string, end: string, next: (d: string) => string, max = 62): string[] {
  const out: string[] = [];
  for (let d = start; d <= end && out.length < max; d = next(d)) out.push(d);
  return out;
}

/**
 * Baselines from one snapshot, or null when the snapshot cannot establish coverage.
 * `dates` are all dates the query covers (dates with no documents become confirmed-empty).
 */
export function baselineFrom(
  kind: CoverageKind,
  dates: readonly string[],
  docs: readonly SnapDoc[],
  meta: { fromCache: boolean; hasPendingWrites: boolean },
): Map<string, CoverageValue> | null {
  if (meta.fromCache || meta.hasPendingWrites) return null;
  const out = new Map<string, CoverageValue>();
  for (const d of dates) out.set(covKey(kind, d), kind === 'meals' ? 0 : []);
  for (const doc of docs) {
    const k = covKey(kind, doc.dateKey);
    const cur = out.get(k);
    if (cur === undefined) continue; // outside the query's dates
    if (kind === 'meals') {
      const slot = doc.id.slice(doc.id.lastIndexOf('_') + 1);
      out.set(k, (cur as number) | (SLOT_BIT[slot] ?? 0));
    } else (cur as string[]).push(doc.id);
  }
  for (const [k, v] of out) if (Array.isArray(v)) out.set(k, [...v].sort());
  return out;
}

/** The document IDs a baseline requires for one date. */
export function requiredIds(kind: CoverageKind, dateKey: string, value: CoverageValue): string[] {
  if (kind === 'meals') {
    const m = value as number;
    return [...(m & 1 ? [`${dateKey}_lunch`] : []), ...(m & 2 ? [`${dateKey}_dinner`] : [])];
  }
  return value as string[];
}

/** Complete offline only if every confirmed document is in the current hydrated membership. */
export function isCovered(kind: CoverageKind, dateKey: string, value: CoverageValue | undefined, members: ReadonlySet<string> | undefined): boolean {
  if (value === undefined || !members) return false;
  return requiredIds(kind, dateKey, value).every((id) => members.has(id));
}

export function sameValue(a: CoverageValue | undefined, b: CoverageValue | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  if (typeof a === 'number' || typeof b === 'number') return a === b;
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

/** Validates a persisted record conservatively: anything odd is dropped (treated as unknown). */
export function parseStored(raw: unknown): Map<string, CoverageValue> {
  const out = new Map<string, CoverageValue>();
  const o = raw as { v?: number; entries?: unknown } | null;
  if (!o || o.v !== COVERAGE_VERSION || !Array.isArray(o.entries)) return out;
  for (const e of o.entries) {
    if (!Array.isArray(e) || e.length !== 2 || typeof e[0] !== 'string') continue;
    const [k, v] = e as [string, unknown];
    const kind = k.split(':')[0];
    if (kind === 'meals' && typeof v === 'number' && v >= 0 && v <= 3) out.set(k, v);
    else if ((kind === 'items' || kind === 'extras') && Array.isArray(v) && v.every((x) => typeof x === 'string')) out.set(k, v as string[]);
  }
  return out;
}
