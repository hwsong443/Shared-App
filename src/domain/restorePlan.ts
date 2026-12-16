/**
 * B3: restore chunk planning within Firestore Security Rules document-access limits.
 *
 * Limits (firebase.google.com/docs/firestore/quotas#security_rules): at most 20 exists()/get()/
 * getAfter() calls per transaction or batch, and 10 per operation. Some calls may be cached, but
 * that is not guaranteed, so every call is counted as if uncached.
 *
 * Per write, from firestore.rules:
 *   every collection  isMember() → get(/private/household)                         1
 *   recipes           validHead → existsAfter(version) + getAfter(version)          +2
 *   meals (planned)   validMeal → getAfter(version)                                  +1
 *   meals (cleared), recipeVersions, favourites, shopItems, shopExtras               +0
 */
import type { Collection } from './backup';

export const RULE_ACCESS_LIMIT_PER_COMMIT = 20;
export const RULE_ACCESS_LIMIT_PER_OPERATION = 10;
/** Headroom below the documented limit. */
export const RESTORE_ACCESS_BUDGET = 18;
/** Also bounded by record count (request size, retry cost). */
export const RESTORE_MAX_RECORDS = 100;

export function ruleAccessCost(collection: Collection, data: Record<string, unknown>): number {
  if (collection === 'recipes') return 3;
  if (collection === 'meals') return data.recipeId == null ? 1 : 2;
  return 1;
}

/**
 * Returns the end index (exclusive) of the next chunk starting at `start`: never crosses a
 * collection boundary, never exceeds the access budget, always advances by at least one record.
 */
export function nextChunkEnd(
  records: readonly { collection: Collection; data: Record<string, unknown> }[],
  start: number,
  budget = RESTORE_ACCESS_BUDGET,
  maxRecords = RESTORE_MAX_RECORDS,
): number {
  if (start >= records.length) return start;
  const coll = records[start]!.collection;
  let used = 0;
  let end = start;
  while (end < records.length && end - start < maxRecords) {
    const r = records[end]!;
    if (r.collection !== coll) break;
    const c = ruleAccessCost(r.collection, r.data);
    if (end > start && used + c > budget) break;
    used += c;
    end++;
  }
  return end;
}
