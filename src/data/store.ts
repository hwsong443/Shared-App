/**
 * Household data store: live listeners with bounded scope, local-first writes,
 * sync status from snapshot metadata + real write acknowledgements, and
 * conflict/rejection detection for change-tokened records.
 */
import {
  Timestamp,
  doc,
  getDoc,
  getDocFromCache,
  getDocFromServer,
  getDocs,
  getDocsFromCache,
  onSnapshot,
  query,
  serverTimestamp,
  waitForPendingWrites,
  where,
  writeBatch,
  type CollectionReference,
  type DocumentData,
  type Firestore,
  type FirestoreError,
  type QuerySnapshot,
  type Unsubscribe,
} from 'firebase/firestore';
import { addDays, todayKey } from '../domain/dates';
import { newId } from '../domain/recipe';
import type { Extra, HouseholdMeta, ItemState, Meal, RecipeHead, RecipeVersion } from '../domain/types';
import { shouldPauseOptional, validateUsageSummary, worstLevel, levelFor, SPARK_LIMITS, type UsageSummary } from '../domain/usage';
import { toExtra, toHead, toItem, toMeal, toVersion } from './convert';
import { Journal, SESSION_ID, type JournalEntry, type WriteOp } from './journal';
import { local, userKey } from './localStore';
import { baselineFrom, covKey, COVERAGE_VERSION, datesIn, isCovered, parseStored, sameValue, type CoverageKind, type CoverageValue, type SnapDoc } from './coverage';
import { paths } from './paths';

export type SyncState = 'synced' | 'syncing' | 'offline' | 'offline-pending' | 'unavailable' | 'conflict' | 'failed';
export type Availability = 'ready' | 'loading' | 'unavailable';

interface ListenerMeta {
  fromCache: boolean;
  pending: boolean;
  error: string | null;
  serverSeen: boolean;
}

interface RangeSub {
  refs: number;
  unsubs: Unsubscribe[];
  disposeTimer: ReturnType<typeof setTimeout> | null;
  serverSeen: boolean;
  /** Listener keys (meals range, day items, day extras) that delivered any snapshot this session. */
  hydrated: Set<string>;
  /** Kinds whose listener delivered a server result this session (its membership is current). */
  serverKinds: Set<string>;
  /** Current query membership (document IDs) per listener kind, from its latest snapshot. */
  members: Map<string, Set<string>>;
}

export interface LocalUsage {
  quotaDay: string;
  reads: number;
  writes: number;
  checkedAtMs: number;
}

const SNAP = { serverTimestamps: 'estimate' } as const;

function targetsOf(e: Pick<JournalEntry, 'target' | 'targets'>) {
  return e.targets ?? (e.target ? [e.target] : []);
}
const COVERAGE_MAX = 1200;
const COVERAGE_STORE_KEY = 'coverage.v2:shared';
/** Idle (grace-period) range listeners kept at most; older ones are disposed early. */
const IDLE_LISTENERS_MAX = 12;

export type VersionStatus = 'loading' | 'unavailable' | 'missing' | 'failed';
/** Automatic retries back off 2 s, 4 s, 8 s, 16 s, 32 s, then stop until reconnect or Retry. */
export const VERSION_BACKOFF_MS = [2_000, 4_000, 8_000, 16_000, 32_000];

export class HouseholdStore {
  readonly uid: string;
  readonly db: Firestore;
  readonly journal: Journal;

  rev = 0;
  household: HouseholdMeta | null = null;
  heads = new Map<string, RecipeHead>();
  /** Bumped on every head mutation (snapshot, optimistic overlay, rollback) so derived sorts can be cached. */
  headsRev = 0;
  favourites = new Map<string, boolean>();
  versions = new Map<string, RecipeVersion>();
  /** loading | unavailable (offline, not cached) | missing (server says absent) | failed (server error). */
  versionStatus = new Map<string, VersionStatus>();
  /** F09: per-version attempt bookkeeping; `fetches` counts actual server/cache lookups (debug/tests). */
  versionAttempts = new Map<string, { failures: number; nextAt: number }>();
  versionFetches = new Map<string, number>();
  /** Bumped on reconnect and explicit retry so keyed loaders re-request failed versions. */
  versionEpoch = 0;
  now: () => number = () => Date.now();
  meals = new Map<string, Meal>();
  items = new Map<string, ItemState>();
  extras = new Map<string, Extra>();
  usage: UsageSummary | null = null;
  usageStatus: 'loading' | 'ok' | 'missing' | 'unavailable' = 'loading';
  libraryReady = false;
  online = typeof navigator === 'undefined' ? true : navigator.onLine;
  accessLost = false;
  viewUnavailable = false;
  /** Pause optional work (prefetch, large imports) when quota is critical. */
  optionalPaused = false;

  /** Per-date indexes kept in step with `items`/`extras` by every mutation path. */
  private itemsByDate = new Map<string, Map<string, ItemState>>();
  private extrasByDate = new Map<string, Map<string, Extra>>();

  private subs = new Set<() => void>();
  private meta = new Map<string, ListenerMeta>();
  private ranges = new Map<string, RangeSub>();
  private globalUnsubs: Unsubscribe[] = [];
  /** B2: per-day coverage by document identity (see coverage.ts), persisted per account. */
  private coverage: Map<string, CoverageValue>;
  private coverageDirty = false;
  private startedAt = Date.now();
  private versionLoads = new Map<string, Promise<RecipeVersion | null>>();
  /** Idle listener keys in release order, with their dispose functions. */
  private idle = new Map<string, () => void>();
  private localOverlay = new Map<string, RecipeHead>();
  private disposed = false;
  private tickTimer: ReturnType<typeof setInterval> | null = null;

  constructor(db: Firestore, uid: string) {
    this.db = db;
    this.uid = uid;
    this.journal = new Journal(uid);
    // The legacy 'knownDays' list carried no counts, so it can't prove completeness: it's ignored
    // (those days are shown as unavailable offline until the next server-confirmed visit).
    // Legacy count-only markers ('knownDays', v1 'coverage') are not proof of completeness.
    local.remove(userKey(uid, 'coverage'));
    local.remove(userKey(uid, 'knownDays'));
    this.coverage = parseStored(local.getJSON<unknown>(userKey(uid, COVERAGE_STORE_KEY), null));
  }

  // ---------- shopping state (single mutation path) ----------
  setItem(i: ItemState) {
    const prev = this.items.get(i.id);
    if (prev && prev.dateKey !== i.dateKey) this.itemsByDate.get(prev.dateKey)?.delete(i.id);
    this.items.set(i.id, i);
    let b = this.itemsByDate.get(i.dateKey);
    if (!b) this.itemsByDate.set(i.dateKey, (b = new Map()));
    b.set(i.id, i);
  }
  deleteItem(id: string) {
    const prev = this.items.get(id);
    if (prev) this.itemsByDate.get(prev.dateKey)?.delete(id);
    this.items.delete(id);
  }
  setExtra(e: Extra) {
    const prev = this.extras.get(e.id);
    if (prev && prev.dateKey !== e.dateKey) this.extrasByDate.get(prev.dateKey)?.delete(e.id);
    this.extras.set(e.id, e);
    let b = this.extrasByDate.get(e.dateKey);
    if (!b) this.extrasByDate.set(e.dateKey, (b = new Map()));
    b.set(e.id, e);
  }
  deleteExtra(id: string) {
    const prev = this.extras.get(id);
    if (prev) this.extrasByDate.get(prev.dateKey)?.delete(id);
    this.extras.delete(id);
  }
  itemsFor(dateKey: string): ItemState[] {
    return [...(this.itemsByDate.get(dateKey)?.values() ?? [])];
  }
  extrasFor(dateKey: string): Extra[] {
    return [...(this.extrasByDate.get(dateKey)?.values() ?? [])];
  }

  // ---------- subscription plumbing ----------
  subscribe = (fn: () => void) => {
    this.subs.add(fn);
    return () => this.subs.delete(fn);
  };
  getRev = () => this.rev;
  bump() {
    if (this.disposed) return;
    this.rev++;
    this.subs.forEach((fn) => fn());
  }

  start(): void {
    const onOnline = () => {
      this.online = true;
      // Reconnect is a meaningful moment to try versions that failed for connectivity reasons.
      for (const [id, st] of this.versionStatus) if (st === 'unavailable' || st === 'failed') this.versionAttempts.set(id, { failures: this.versionAttempts.get(id)?.failures ?? 0, nextAt: 0 });
      this.versionEpoch++;
      this.bump();
      void this.reconcileStale();
    };
    const onOffline = () => {
      this.online = false;
      this.bump();
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        this.bump();
        void this.reconcileStale();
      }
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    document.addEventListener('visibilitychange', onVisible);
    this.globalUnsubs.push(() => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      document.removeEventListener('visibilitychange', onVisible);
    });
    // Re-evaluate time-based state (offline detection, midnight) periodically.
    this.tickTimer = setInterval(() => this.bump(), 30_000);

    this.globalUnsubs.push(
      onSnapshot(
        paths.household(this.db),
        { includeMetadataChanges: true },
        (s) => {
          this.track('household', s.metadata.fromCache, s.metadata.hasPendingWrites, 1);
          const d = s.data();
          if (d) this.household = { name: String(d.name ?? 'Household'), timeZone: String(d.timeZone ?? 'Europe/London'), schemaVersion: Number(d.schemaVersion ?? 1) };
          this.bump();
        },
        (e) => this.onListenError('household', e),
      ),
    );
    this.expect('household', 'recipes', 'favourites');
    this.startDelta('recipes', paths.recipes(this.db), 'recipesCursor', (id, d) => {
      const h = toHead(id, d);
      if (h) {
        this.heads.set(id, h);
        this.headsRev++;
        this.localOverlay.delete(id);
      }
    });
    this.startDelta('favourites', paths.favourites(this.db), 'favouritesCursor', (id, d) => {
      if (typeof d.favourite === 'boolean') this.favourites.set(id, d.favourite);
    });
    this.globalUnsubs.push(
      onSnapshot(
        paths.usage(this.db),
        { includeMetadataChanges: true },
        (s) => {
          this.track('usage', s.metadata.fromCache, false, 1);
          this.usage = s.exists() ? validateUsageSummary({ ...s.data(), checkedAtMs: (s.data().checkedAt as Timestamp | undefined)?.toMillis?.() ?? s.data().checkedAtMs }) : null;
          this.usageStatus = s.exists() ? (this.usage ? 'ok' : 'unavailable') : 'missing';
          this.updateQuotaPause();
          this.bump();
        },
        () => {
          this.usageStatus = 'unavailable';
          this.bump();
        },
      ),
    );
    this.replayUnqueued();
    void this.reconcileStale();
  }

  dispose(): void {
    this.disposed = true;
    this.globalUnsubs.forEach((u) => u());
    this.globalUnsubs = [];
    for (const r of this.ranges.values()) {
      r.unsubs.forEach((u) => u());
      if (r.disposeTimer) clearTimeout(r.disposeTimer);
    }
    this.ranges.clear();
    if (this.tickTimer) clearInterval(this.tickTimer);
    this.subs.clear();
  }

  /**
   * Library-style collections: load everything already cached, then listen only for
   * documents changed since the last server-confirmed cursor (with a safety overlap).
   * `>=` plus overlap means equal timestamps are never skipped; soft deletes are updates,
   * so they are caught too.
   */
  private startDelta(name: string, coll: CollectionReference, cursorName: string, apply: (id: string, d: DocumentData) => void) {
    const cursorKey = userKey(this.uid, cursorName);
    const saved = local.getJSON<{ ms: number; count: number }>(cursorKey, { ms: 0, count: 0 });
    const begin = (cursorMs: number) => {
      const q = cursorMs > 0 ? query(coll, where('updatedAt', '>=', Timestamp.fromMillis(cursorMs - 5 * 60_000))) : query(coll);
      let maxMs = cursorMs;
      const unsub = onSnapshot(
        q,
        { includeMetadataChanges: true },
        (snap) => {
          const changes = snap.docChanges();
          for (const ch of changes) if (ch.type !== 'removed') apply(ch.doc.id, ch.doc.data(SNAP));
          this.track(name, snap.metadata.fromCache, snap.metadata.hasPendingWrites, snap.metadata.fromCache ? 0 : changes.length);
          if (!snap.metadata.fromCache && !snap.metadata.hasPendingWrites) {
            for (const d of snap.docs) {
              const t = d.get('updatedAt') as Timestamp | null;
              if (t && t.toMillis() > maxMs) maxMs = t.toMillis();
            }
            const count = name === 'recipes' ? this.heads.size : this.favourites.size;
            local.setJSON(cursorKey, { ms: maxMs, count });
            if (name === 'recipes') this.libraryReady = true;
          }
          this.bump();
        },
        (e) => this.onListenError(name, e),
      );
      this.globalUnsubs.push(unsub);
    };
    getDocsFromCache(coll)
      .then((snap) => {
        snap.forEach((d) => apply(d.id, d.data(SNAP)));
        if (name === 'recipes' && snap.size > 0) this.libraryReady = true;
        // If the cache lost documents (evicted or cleared), fall back to a full sync.
        begin(snap.size >= saved.count ? saved.ms : 0);
        this.bump();
      })
      .catch(() => begin(0));
  }

  private track(name: string, fromCache: boolean, pending: boolean, serverReads: number) {
    const prev = this.meta.get(name);
    if (!fromCache && (prev?.fromCache ?? true)) {
      // A listener just (re)gained the server: a meaningful moment to retry versions that failed
      // for connectivity reasons (bounded: once per reconnection of a listener, not per update).
      let retry = false;
      for (const [id, st] of this.versionStatus) {
        if (st !== 'unavailable' && st !== 'failed') continue;
        const a = this.versionAttempts.get(id);
        if (a && a.nextAt > 0 && a.failures <= VERSION_BACKOFF_MS.length) {
          this.versionAttempts.set(id, { ...a, nextAt: 0 });
          retry = true;
        }
      }
      if (retry) this.versionEpoch++;
    }
    this.meta.set(name, { fromCache, pending, error: null, serverSeen: (prev?.serverSeen ?? false) || !fromCache });
    if (serverReads > 0) this.countUsage('reads', serverReads);
    if (!fromCache) this.accessLost = false;
  }

  private onListenError(name: string, e: FirestoreError) {
    this.meta.set(name, { fromCache: true, pending: false, error: e.code, serverSeen: false });
    if (e.code === 'permission-denied') this.accessLost = true;
    if (e.code === 'resource-exhausted') this.markExhausted();
    this.bump();
  }

  // ---------- bounded range listeners ----------
  /** Registers a listener as "not yet heard from the server" so status can't claim Synced early. */
  private expect(...keys: string[]) {
    for (const k of keys) if (!this.meta.has(k)) this.meta.set(k, { fromCache: true, pending: false, error: null, serverSeen: false });
  }

  private acquire(key: string, start: (sub: RangeSub) => Unsubscribe[]): () => void {
    let r = this.ranges.get(key);
    if (!r) {
      this.expect(key, ...(key.startsWith('day:') ? [`${key}:x`] : []));
      r = { refs: 0, unsubs: [], disposeTimer: null, serverSeen: false, hydrated: new Set(), serverKinds: new Set(), members: new Map() };
      this.ranges.set(key, r);
      r.unsubs = start(r);
    }
    if (r.disposeTimer) {
      clearTimeout(r.disposeTimer);
      r.disposeTimer = null;
    }
    this.idle.delete(key);
    r.refs++;
    const sub = r;
    return () => {
      sub.refs--;
      if (sub.refs <= 0) {
        // Short grace period avoids churn when switching tabs; then the listener is disposed.
        const dispose = () => {
          if (sub.disposeTimer) clearTimeout(sub.disposeTimer);
          sub.disposeTimer = null;
          sub.unsubs.forEach((u) => u());
          this.ranges.delete(key);
          this.meta.delete(key);
          this.meta.delete(`${key}:x`);
          this.idle.delete(key);
        };
        sub.disposeTimer = setTimeout(dispose, 20_000);
        // Bound idle listeners while hopping through many dates: the oldest idle ones go first.
        // (Pending writes live in the SDK queue and are unaffected.)
        this.idle.set(key, dispose);
        while (this.idle.size > IDLE_LISTENERS_MAX) {
          const [, oldest] = this.idle.entries().next().value as [string, () => void];
          oldest();
        }
      }
    };
  }

  /** Listens to meals for a bounded inclusive date range. */
  watchMeals(start: string, end: string): () => void {
    const key = `meals:${start}:${end}`;
    return this.acquire(key, (sub) => [
      onSnapshot(
        query(paths.meals(this.db), where('dateKey', '>=', start), where('dateKey', '<=', end)),
        { includeMetadataChanges: true },
        (snap) => {
          // A late snapshot from a disposed subscription must not touch current state.
          if (this.disposed || this.ranges.get(key) !== sub) return;
          const changes = snap.docChanges();
          for (const ch of changes) {
            if (ch.type === 'removed') this.meals.delete(ch.doc.id);
            else {
              const m = toMeal(ch.doc.id, ch.doc.data(SNAP));
              if (m) this.meals.set(m.id, m);
            }
          }
          this.track(key, snap.metadata.fromCache, snap.metadata.hasPendingWrites, snap.metadata.fromCache ? 0 : Math.max(1, changes.length));
          sub.hydrated.add(key);
          sub.members.set(key, new Set(snap.docs.map((d) => d.id)));
          if (!snap.metadata.fromCache) {
            sub.serverSeen = true;
            sub.serverKinds.add(key);
            this.recordCoverage('meals', datesIn(start, end, (d) => addDays(d, 1)), snap);
          }
          for (const m of this.meals.values()) if (m.versionId && m.dateKey >= start && m.dateKey <= end) void this.ensureVersion(m.versionId);
          this.bump();
        },
        (e) => this.onListenError(key, e),
      ),
    ]);
  }

  /** Listens to one date's shopping state (items + extras). */
  watchDay(dateKey: string): () => void {
    const key = `day:${dateKey}`;
    const onSnap = (sub: RangeSub, kind: 'items' | 'extras', metaKey: string) => (snap: QuerySnapshot) => {
      if (this.disposed || this.ranges.get(key) !== sub) return;
      const changes = snap.docChanges();
      for (const ch of changes) {
        if (kind === 'items') {
          if (ch.type === 'removed') this.deleteItem(ch.doc.id);
          else {
            const v = toItem(ch.doc.id, ch.doc.data(SNAP));
            if (v) this.setItem(v);
          }
        } else if (ch.type === 'removed') this.deleteExtra(ch.doc.id);
        else {
          const v = toExtra(ch.doc.id, ch.doc.data(SNAP));
          if (v) this.setExtra(v);
        }
      }
      this.track(metaKey, snap.metadata.fromCache, snap.metadata.hasPendingWrites, snap.metadata.fromCache ? 0 : Math.max(1, changes.length));
      sub.hydrated.add(kind);
      sub.members.set(kind, new Set(snap.docs.map((d) => d.id)));
      if (!snap.metadata.fromCache) {
        sub.serverKinds.add(kind);
        this.recordCoverage(kind, [dateKey], snap);
      }
      this.bump();
    };
    return this.acquire(key, (sub) => [
      onSnapshot(query(paths.shopItems(this.db), where('dateKey', '==', dateKey)), { includeMetadataChanges: true }, onSnap(sub, 'items', key), (e) => this.onListenError(key, e)),
      onSnapshot(query(paths.shopExtras(this.db), where('dateKey', '==', dateKey)), { includeMetadataChanges: true }, onSnap(sub, 'extras', `${key}:x`), (e) => this.onListenError(`${key}:x`, e)),
    ]);
  }

  /**
   * Records which documents the server confirmed per date (B2). Only a complete authoritative
   * result counts: never the cache, and never a snapshot with unresolved local writes (the last
   * trustworthy baseline is kept until a clean result replaces it). Unchanged values aren't
   * rewritten to storage.
   */
  private recordCoverage(kind: CoverageKind, dates: string[], snap: QuerySnapshot) {
    const docs: SnapDoc[] = snap.docs.map((d) => ({ id: d.id, dateKey: String(d.get('dateKey')) }));
    const next = baselineFrom(kind, dates, docs, snap.metadata);
    if (!next) return;
    for (const [k, v] of next) {
      if (sameValue(this.coverage.get(k), v)) continue;
      this.coverage.delete(k); // re-insert to keep recency order for the cap
      this.coverage.set(k, v);
      this.coverageDirty = true;
    }
    this.persistCoverage();
  }
  private persistCoverage() {
    if (!this.coverageDirty) return;
    if (this.coverage.size > COVERAGE_MAX) this.coverage = new Map([...this.coverage].slice(this.coverage.size - COVERAGE_MAX));
    // If storage fails, the in-memory baseline still serves this session; after a restart the day
    // is simply treated as unknown (conservative).
    if (local.setJSON(userKey(this.uid, COVERAGE_STORE_KEY), { v: COVERAGE_VERSION, entries: [...this.coverage] })) this.coverageDirty = false;
  }
  /** Debug/tests: the persisted coverage entry for one day, if any. */
  coverageOf(kind: CoverageKind, dateKey: string): CoverageValue | undefined {
    return this.coverage.get(covKey(kind, dateKey));
  }

  /** Never show an uncached or partly evicted day as a known empty day. */
  mealsAvailability(dateKey: string): Availability {
    const need = this.coverage.get(covKey('meals', dateKey));
    for (const [k, r] of this.ranges) {
      if (!k.startsWith('meals:')) continue;
      const [, a, b] = k.split(':');
      if (!(a! <= dateKey && dateKey <= b!)) continue;
      if (r.serverSeen) return 'ready';
      if (r.hydrated.has(k) && isCovered('meals', dateKey, need, r.members.get(k))) return 'ready';
    }
    return this.isOffline() ? 'unavailable' : 'loading';
  }

  dayAvailability(dateKey: string): Availability {
    const meals = this.mealsAvailability(dateKey);
    if (meals !== 'ready') return meals;
    const r = this.ranges.get(`day:${dateKey}`);
    const ok = (kind: 'items' | 'extras') =>
      !!r && (r.serverKinds.has(kind) || (r.hydrated.has(kind) && isCovered(kind, dateKey, this.coverage.get(covKey(kind, dateKey)), r.members.get(kind))));
    if (ok('items') && ok('extras')) return 'ready';
    return this.isOffline() ? 'unavailable' : 'loading';
  }

  // ---------- recipe versions (immutable: cache-first is always correct) ----------
  /**
   * Loads an immutable version once. Concurrent callers share one request. After a failure the
   * same ID is not requested again until its backoff expires (bounded), the connection comes
   * back, or the user taps Retry; a server-confirmed missing version is never auto-retried.
   */
  ensureVersion(id: string, opts: { force?: boolean } = {}): Promise<RecipeVersion | null> {
    const have = this.versions.get(id);
    if (have) return Promise.resolve(have);
    const inflight = this.versionLoads.get(id);
    if (inflight) return inflight;
    const st = this.versionStatus.get(id);
    const att = this.versionAttempts.get(id);
    if (!opts.force && st && st !== 'loading') {
      if (st === 'missing') return Promise.resolve(null);
      if (!att || att.failures > VERSION_BACKOFF_MS.length || this.now() < att.nextAt) return Promise.resolve(null);
    }
    const uid = this.uid;
    this.versionStatus.set(id, 'loading');
    const p = (async () => {
      this.versionFetches.set(id, (this.versionFetches.get(id) ?? 0) + 1);
      const ref = paths.version(this.db, id);
      let snap = await getDocFromCache(ref).catch(() => null);
      let outcome: VersionStatus | null = null;
      if (!snap?.exists()) {
        try {
          snap = await getDoc(ref);
          this.countUsage('reads', 1);
          if (!snap.exists()) outcome = snap.metadata.fromCache ? 'unavailable' : 'missing';
        } catch {
          snap = null;
          outcome = this.isOffline() ? 'unavailable' : 'failed';
        }
      }
      // A store that was replaced (sign-out / another account) never takes a late result.
      if (this.disposed || this.uid !== uid) return null;
      const v = snap?.exists() ? toVersion(id, snap.data(SNAP)) : null;
      if (v) {
        this.versions.set(id, v);
        this.versionStatus.delete(id);
        this.versionAttempts.delete(id);
      } else {
        this.versionStatus.set(id, outcome ?? 'failed');
        const failures = (this.versionAttempts.get(id)?.failures ?? 0) + 1;
        const wait = VERSION_BACKOFF_MS[failures - 1];
        this.versionAttempts.set(id, { failures, nextAt: wait === undefined ? Number.POSITIVE_INFINITY : this.now() + wait });
      }
      this.versionLoads.delete(id);
      this.bump();
      return v;
    })();
    this.versionLoads.set(id, p);
    return p;
  }

  /** Explicit Retry: try every failed/missing/unavailable version now. */
  retryVersions(ids?: string[]): void {
    for (const id of ids ?? [...this.versionStatus.keys()]) {
      if (this.versionStatus.get(id) === 'loading') continue;
      this.versionAttempts.delete(id);
      void this.ensureVersion(id, { force: true });
    }
    this.versionEpoch++;
    this.bump();
  }

  /** Warms upcoming/recent dates for offline use (skipped when quota is critical). */
  async warm(today: string): Promise<void> {
    if (this.optionalPaused || this.isOffline()) return;
    const stampKey = userKey(this.uid, 'warmedFor');
    if (local.get(stampKey) === today) return;
    const start = addDays(today, -7);
    const end = addDays(today, 14);
    try {
      const [meals, items, extras] = await Promise.all([
        getDocs(query(paths.meals(this.db), where('dateKey', '>=', start), where('dateKey', '<=', end))),
        getDocs(query(paths.shopItems(this.db), where('dateKey', '>=', addDays(today, -1)), where('dateKey', '<=', addDays(today, 7)))),
        getDocs(query(paths.shopExtras(this.db), where('dateKey', '>=', addDays(today, -1)), where('dateKey', '<=', addDays(today, 7)))),
      ]);
      this.countUsage('reads', Math.max(1, meals.size) + Math.max(1, items.size) + Math.max(1, extras.size));
      // getDocs can silently fall back to the cache while nominally online: only a server result
      // establishes coverage, and an interrupted warm-up simply records nothing.
      if (meals.metadata.fromCache || items.metadata.fromCache || extras.metadata.fromCache) return;
      const next = (d: string) => addDays(d, 1);
      this.recordCoverage('meals', datesIn(start, end, next), meals);
      this.recordCoverage('items', datesIn(addDays(today, -1), addDays(today, 7), next), items);
      this.recordCoverage('extras', datesIn(addDays(today, -1), addDays(today, 7), next), extras);
      const versionIds = new Set<string>();
      meals.forEach((m) => {
        const v = m.get('versionId');
        if (typeof v === 'string') versionIds.add(v);
      });
      await Promise.all([...versionIds].map((id) => this.ensureVersion(id)));
      local.set(stampKey, today);
    } catch (e) {
      console.warn('Warm-up skipped', e);
    }
  }

  // ---------- writes ----------
  private applyOps(ops: WriteOp[]): Promise<void> {
    const batch = writeBatch(this.db);
    for (const op of ops) {
      const data: Record<string, unknown> = { ...op.data };
      for (const f of op.stamp) data[f] = serverTimestamp();
      if (op.merge) batch.set(doc(this.db, op.path), data, { merge: true });
      else batch.set(doc(this.db, op.path), data);
    }
    return batch.commit();
  }

  /**
   * Applies a write locally at once (latency compensation) and records it until the
   * server acknowledges it. Never awaited by the UI, so offline use is never blocked.
   */
  commit(entry: Pick<JournalEntry, 'kind' | 'label' | 'ops' | 'target' | 'targets' | 'recovery'>): string {
    const id = newId();
    const full: JournalEntry = { ...entry, id, createdAtMs: Date.now(), session: SESSION_ID, status: 'pending' };
    if (!this.journal.add(full)) console.warn('Could not persist the change record (storage full?)');
    this.countUsage('writes', entry.ops.length);
    let p: Promise<void>;
    try {
      p = this.applyOps(entry.ops);
    } catch (e) {
      p = Promise.reject(e);
    }
    p.then(
      () => {
        this.journal.remove(id);
        this.bump();
      },
      (err: FirestoreError) => void this.onWriteError(id, err),
    );
    // The SDK's queue is sequential: once this cache read resolves, the write above is durably in
    // the local offline store and will survive a reload. Until then the journal keeps the only copy.
    const first = entry.ops[0];
    if (first) {
      getDocFromCache(doc(this.db, first.path))
        .catch(() => null)
        .then(() => {
          if (this.journal.get(id)) this.journal.update(id, { local: true });
        });
    }
    this.bump();
    return id;
  }

  /** Re-applies changes that were recorded but never reached the SDK's local queue. */
  private replayUnqueued(): void {
    for (const e of this.journal.unqueued()) {
      this.journal.remove(e.id);
      // Same ops, including the original baseChangeId, so the rules still reject it if the
      // other phone changed the record meanwhile — nothing newer is ever overwritten.
      this.commit({ kind: e.kind, label: e.label, ops: e.ops, target: e.target, targets: e.targets, recovery: e.recovery });
    }
  }

  /** Optimistic overlay for heads so the library reflects local writes even before snapshots. */
  overlayHead(h: RecipeHead) {
    this.localOverlay.set(h.id, h);
    this.heads.set(h.id, h);
    this.headsRev++;
    this.bump();
  }

  private async onWriteError(id: string, err: FirestoreError) {
    const entry = this.journal.get(id);
    if (!entry) return;
    if (err.code === 'resource-exhausted') {
      this.journal.update(id, { status: 'exhausted', error: 'The free daily quota is used up. Your change is kept here; retry after the quota resets.' });
      this.markExhausted();
      this.bump();
      return;
    }
    if (err.code === 'permission-denied') {
      if (await this.alreadyApplied(entry)) {
        // A replayed change that had in fact already reached the server: nothing to do.
        this.journal.remove(id);
        this.bump();
        return;
      }
      const outcome = await this.classifyRejection(entry);
      this.journal.update(id, outcome);
      await this.refreshCells(entry);
      this.bump();
      return;
    }
    this.journal.update(id, { status: 'failed', error: err.message || err.code });
    this.bump();
  }

  /** Replaces optimistic meal cells with the server's current value after a rejection. */
  private async refreshCells(entry: JournalEntry) {
    if (entry.kind !== 'meal') return;
    for (const t of targetsOf(entry)) {
      const snap = await getDocFromServer(doc(this.db, t.path)).catch(() => null);
      if (!snap) continue;
      const id = t.path.split('/').pop()!;
      const m = snap.exists() ? toMeal(id, snap.data(SNAP)) : null;
      if (m) this.meals.set(id, m);
      else this.meals.delete(id);
    }
  }

  /** True when every document in the entry already holds exactly the values it wanted to write. */
  private async alreadyApplied(entry: JournalEntry): Promise<boolean> {
    try {
      for (const op of entry.ops) {
        const snap = await getDocFromServer(doc(this.db, op.path));
        if (!snap.exists()) return false;
        const cur = snap.data();
        for (const [k, v] of Object.entries(op.data)) {
          if (op.stamp.includes(k) || k === 'baseChangeId' || k === 'updatedBy') continue;
          if (JSON.stringify(cur[k] ?? null) !== JSON.stringify(v ?? null)) return false;
        }
      }
      return true;
    } catch {
      return false;
    }
  }

  /** Distinguishes a stale-edit conflict from lost access or an invalid write. */
  private async classifyRejection(entry: JournalEntry): Promise<Partial<JournalEntry>> {
    try {
      await getDocFromServer(paths.household(this.db));
    } catch (e) {
      const code = (e as FirestoreError).code;
      if (code === 'permission-denied') {
        this.accessLost = true;
        return { status: 'failed', error: 'This account no longer has access to the household.' };
      }
      return { status: 'failed', error: 'The change was rejected and the current state could not be checked.' };
    }
    for (const t of targetsOf(entry)) {
      try {
        const cur = await getDocFromServer(doc(this.db, t.path));
        const curChange = cur.exists() ? (cur.get('changeId') as string | undefined) ?? null : null;
        if (curChange !== t.baseChangeId) {
          return { status: 'conflict', error: 'It was changed on the other phone before your change arrived. Nothing was changed.' };
        }
      } catch {
        /* fall through */
      }
    }
    return { status: 'failed', error: 'The server rejected this change as invalid.' };
  }

  /** After a reload, decide the fate of writes from earlier sessions once the SDK queue drains. */
  private reconciling = false;
  async reconcileStale(): Promise<void> {
    if (this.reconciling || this.isOffline()) return;
    const stale = this.journal.stale();
    if (!stale.length) return;
    this.reconciling = true;
    try {
      await waitForPendingWrites(this.db);
      for (const e of stale) {
        if (e.kind === 'other' || !e.target) {
          // waitForPendingWrites finishing doesn't prove each write succeeded: compare every
          // written field with the server. Never replayed automatically (the SDK owns the queue).
          // Fields that a later change of ours overwrote can't be expected to match: skip documents
          // this device wrote again afterwards (tracked even after those writes were confirmed),
          // plus, for entries without a sequence number, fields written by later journal entries.
          const later = new Set<string>();
          const all = this.journal.all();
          for (const o of all.slice(all.findIndex((x) => x.id === e.id) + 1)) for (const op of o.ops) for (const k of Object.keys(op.data)) later.add(`${op.path}|${k}`);
          const ops = e.ops.filter((op) => !this.journal.supersededLocally(e, op.path));
          const verdict = await this.compareOps(ops, later);
          if (verdict === 'unknown') continue; // couldn't check — try again later
          if (verdict === 'applied') this.journal.remove(e.id);
          else this.journal.update(e.id, { status: 'uncertain', error: 'This offline change couldn’t be confirmed: it may have been rejected or replaced by a newer change from the other phone. Check the current value before applying it again.' });
          continue;
        }
        if (e.kind === 'recipe' && typeof e.recovery?.versionId === 'string') {
          const v = await getDocFromServer(paths.version(this.db, e.recovery.versionId)).catch(() => null);
          if (v === null) continue; // couldn't check — try again later
          if (v.exists()) this.journal.remove(e.id);
          else this.journal.update(e.id, { status: 'conflict', error: 'Your offline recipe edit was not saved because the recipe changed on the other phone.' });
          continue;
        }
        let unknown = false;
        let applied = true;
        for (const t of targetsOf(e)) {
          const cur = await getDocFromServer(doc(this.db, t.path)).catch(() => null);
          if (cur === null) {
            unknown = true;
            break;
          }
          const c = cur.get('changeId');
          const b = cur.get('baseChangeId');
          if (c !== t.changeId && b !== t.changeId) applied = false;
        }
        if (unknown) continue;
        if (applied) this.journal.remove(e.id);
        else this.journal.update(e.id, { status: 'conflict', error: 'Your offline change was not applied because the other phone changed this slot. Nothing was changed.' });
      }
    } finally {
      this.reconciling = false;
      this.bump();
    }
  }

  /** 'applied' when every written field (except server timestamps) matches the server now. */
  private async compareOps(ops: WriteOp[], skip: Set<string>): Promise<'applied' | 'differs' | 'unknown'> {
    for (const op of ops) {
      const cur = await getDocFromServer(doc(this.db, op.path)).catch(() => null);
      if (cur === null) return 'unknown';
      if (!cur.exists()) return 'differs';
      // The other phone wrote this document after us: a normal concurrent edit (its newer value is
      // what both phones now show), not a lost change — no review prompt.
      const by = cur.get('updatedBy');
      if (typeof by === 'string' && by !== this.uid) continue;
      for (const [k, v] of Object.entries(op.data)) {
        if (op.stamp.includes(k) || k === 'updatedBy' || skip.has(`${op.path}|${k}`)) continue;
        if (JSON.stringify(cur.get(k) ?? null) !== JSON.stringify(v ?? null)) return 'differs';
      }
    }
    return 'applied';
  }

  /** Manual retry for failed/exhausted writes (never automatic — avoids retry storms). */
  retry(id: string): void {
    const e = this.journal.get(id);
    if (!e) return;
    this.journal.remove(id);
    this.commit({ kind: e.kind, label: e.label, ops: e.ops, target: e.target, targets: e.targets, recovery: e.recovery });
  }

  discard(id: string): void {
    this.journal.remove(id);
    this.bump();
  }

  // ---------- status ----------
  isOffline(): boolean {
    if (!this.online) return true;
    const metas = [...this.meta.values()];
    if (!metas.length) return false;
    return Date.now() - this.startedAt > 6000 && metas.every((m) => m.fromCache);
  }

  syncState(): { state: SyncState; pending: number; detail: string } {
    const entries = this.journal.all();
    const pending = entries.filter((e) => e.status === 'pending').length;
    const failed = entries.filter((e) => e.status === 'failed' || e.status === 'exhausted');
    const conflicts = entries.filter((e) => e.status === 'conflict' || e.status === 'uncertain');
    const metaPending = [...this.meta.values()].some((m) => m.pending);
    const listenErr = [...this.meta.values()].find((m) => m.error && m.error !== 'unavailable');
    if (this.accessLost) return { state: 'failed', pending, detail: 'This account no longer has access.' };
    if (failed.length || listenErr) return { state: 'failed', pending, detail: failed[0]?.error ?? `Sync error (${listenErr?.error})` };
    if (conflicts.length) return { state: 'conflict', pending, detail: `${conflicts.length} change${conflicts.length > 1 ? 's' : ''} need${conflicts.length > 1 ? '' : 's'} review` };
    if (this.isOffline()) {
      if (this.viewUnavailable) return { state: 'unavailable', pending, detail: 'This view has not been saved for offline use.' };
      return pending || metaPending
        ? { state: 'offline-pending', pending: Math.max(pending, 1), detail: 'Changes will sync when you reconnect.' }
        : { state: 'offline', pending: 0, detail: 'Showing saved data.' };
    }
    if (pending || metaPending) return { state: 'syncing', pending, detail: 'Sending changes…' };
    if ([...this.meta.values()].some((m) => !m.serverSeen && !m.error)) return { state: 'syncing', pending, detail: 'Loading the latest changes…' };
    if ([...this.versionStatus.values()].some((v) => v === 'loading')) return { state: 'syncing', pending, detail: 'Loading planned recipes…' };
    return { state: 'synced', pending: 0, detail: 'Up to date.' };
  }

  setViewUnavailable(v: boolean) {
    if (this.viewUnavailable !== v) {
      this.viewUnavailable = v;
      queueMicrotask(() => this.bump());
    }
  }

  // ---------- usage (local, this device only) ----------
  localUsage(): LocalUsage {
    const quotaDay = todayKey('America/Los_Angeles');
    const u = local.getJSON<LocalUsage>(userKey(this.uid, 'usage'), { quotaDay, reads: 0, writes: 0, checkedAtMs: Date.now() });
    return u.quotaDay === quotaDay ? u : { quotaDay, reads: 0, writes: 0, checkedAtMs: Date.now() };
  }
  private countUsage(kind: 'reads' | 'writes', n: number) {
    const u = this.localUsage();
    u[kind] += n;
    u.checkedAtMs = Date.now();
    local.setJSON(userKey(this.uid, 'usage'), u);
  }
  private markExhausted() {
    this.optionalPaused = true;
  }
  private updateQuotaPause() {
    const s = this.usage;
    if (!s || Date.now() - s.checkedAtMs > 6 * 3600_000) {
      // Stale/unknown data never blocks essential edits; resume optional work.
      this.optionalPaused = false;
      return;
    }
    const lvl = worstLevel([
      s.reads != null ? levelFor(s.reads, SPARK_LIMITS.readsPerDay) : 'normal',
      s.writes != null ? levelFor(s.writes, SPARK_LIMITS.writesPerDay) : 'normal',
      s.storedBytes != null ? levelFor(s.storedBytes, SPARK_LIMITS.storedBytes) : 'normal',
    ]);
    this.optionalPaused = shouldPauseOptional(lvl);
  }
}
