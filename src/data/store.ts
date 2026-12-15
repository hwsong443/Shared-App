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
}

export interface LocalUsage {
  quotaDay: string;
  reads: number;
  writes: number;
  checkedAtMs: number;
}

const SNAP = { serverTimestamps: 'estimate' } as const;
const KNOWN_MAX = 800;

export class HouseholdStore {
  readonly uid: string;
  readonly db: Firestore;
  readonly journal: Journal;

  rev = 0;
  household: HouseholdMeta | null = null;
  heads = new Map<string, RecipeHead>();
  favourites = new Map<string, boolean>();
  versions = new Map<string, RecipeVersion>();
  versionStatus = new Map<string, 'loading' | 'unavailable' | 'missing'>();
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

  private subs = new Set<() => void>();
  private meta = new Map<string, ListenerMeta>();
  private ranges = new Map<string, RangeSub>();
  private globalUnsubs: Unsubscribe[] = [];
  private known: Set<string>;
  private startedAt = Date.now();
  private versionLoads = new Map<string, Promise<RecipeVersion | null>>();
  private localOverlay = new Map<string, RecipeHead>();
  private disposed = false;
  private tickTimer: ReturnType<typeof setInterval> | null = null;

  constructor(db: Firestore, uid: string) {
    this.db = db;
    this.uid = uid;
    this.journal = new Journal(uid);
    this.known = new Set(local.getJSON<string[]>(userKey(uid, 'knownDays'), []));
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

  private acquire(key: string, start: () => Unsubscribe[]): () => void {
    let r = this.ranges.get(key);
    if (!r) {
      this.expect(key, ...(key.startsWith('day:') ? [`${key}:x`] : []));
      r = { refs: 0, unsubs: [], disposeTimer: null, serverSeen: false };
      this.ranges.set(key, r);
      r.unsubs = start();
    }
    if (r.disposeTimer) {
      clearTimeout(r.disposeTimer);
      r.disposeTimer = null;
    }
    r.refs++;
    const sub = r;
    return () => {
      sub.refs--;
      if (sub.refs <= 0) {
        // Short grace period avoids churn when switching tabs; then the listener is disposed.
        sub.disposeTimer = setTimeout(() => {
          sub.unsubs.forEach((u) => u());
          this.ranges.delete(key);
          this.meta.delete(key);
          this.meta.delete(`${key}:x`);
        }, 20_000);
      }
    };
  }

  /** Listens to meals for a bounded inclusive date range. */
  watchMeals(start: string, end: string): () => void {
    const key = `meals:${start}:${end}`;
    return this.acquire(key, () => [
      onSnapshot(
        query(paths.meals(this.db), where('dateKey', '>=', start), where('dateKey', '<=', end)),
        { includeMetadataChanges: true },
        (snap) => {
          const changes = snap.docChanges();
          for (const ch of changes) {
            if (ch.type === 'removed') this.meals.delete(ch.doc.id);
            else {
              const m = toMeal(ch.doc.id, ch.doc.data(SNAP));
              if (m) this.meals.set(m.id, m);
            }
          }
          this.track(key, snap.metadata.fromCache, snap.metadata.hasPendingWrites, snap.metadata.fromCache ? 0 : Math.max(1, changes.length));
          if (!snap.metadata.fromCache) {
            const r = this.ranges.get(key);
            if (r) r.serverSeen = true;
            this.markKnownRange('meals', start, end);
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
    const onSnap = (kind: 'items' | 'extras', metaKey: string) => (snap: QuerySnapshot) => {
      const changes = snap.docChanges();
      for (const ch of changes) {
        const target = kind === 'items' ? this.items : this.extras;
        if (ch.type === 'removed') target.delete(ch.doc.id);
        else {
          const v = kind === 'items' ? toItem(ch.doc.id, ch.doc.data(SNAP)) : toExtra(ch.doc.id, ch.doc.data(SNAP));
          if (v) (target as Map<string, unknown>).set(ch.doc.id, v);
        }
      }
      this.track(metaKey, snap.metadata.fromCache, snap.metadata.hasPendingWrites, snap.metadata.fromCache ? 0 : Math.max(1, changes.length));
      if (!snap.metadata.fromCache) this.markKnown(`${kind}:${dateKey}`);
      this.bump();
    };
    return this.acquire(key, () => [
      onSnapshot(query(paths.shopItems(this.db), where('dateKey', '==', dateKey)), { includeMetadataChanges: true }, onSnap('items', key), (e) => this.onListenError(key, e)),
      onSnapshot(query(paths.shopExtras(this.db), where('dateKey', '==', dateKey)), { includeMetadataChanges: true }, onSnap('extras', `${key}:x`), (e) => this.onListenError(`${key}:x`, e)),
    ]);
  }

  private markKnownRange(kind: string, start: string, end: string) {
    let d = start;
    let guard = 0;
    while (d <= end && guard++ < 62) {
      this.known.add(`${kind}:${d}`);
      d = addDays(d, 1);
    }
    this.persistKnown();
  }
  private markKnown(k: string) {
    if (this.known.has(k)) return;
    this.known.add(k);
    this.persistKnown();
  }
  private persistKnown() {
    let arr = [...this.known];
    if (arr.length > KNOWN_MAX) arr = arr.slice(arr.length - KNOWN_MAX);
    this.known = new Set(arr);
    local.setJSON(userKey(this.uid, 'knownDays'), arr);
  }

  /** Never show an uncached day as a known empty day. */
  mealsAvailability(dateKey: string): Availability {
    if (this.known.has(`meals:${dateKey}`)) return 'ready';
    for (const [k, r] of this.ranges) {
      if (!k.startsWith('meals:') || !r.serverSeen) continue;
      const [, a, b] = k.split(':');
      if (a! <= dateKey && dateKey <= b!) return 'ready';
    }
    return this.isOffline() ? 'unavailable' : 'loading';
  }

  dayAvailability(dateKey: string): Availability {
    const meals = this.mealsAvailability(dateKey);
    if (meals !== 'ready') return meals;
    if (this.known.has(`items:${dateKey}`) && this.known.has(`extras:${dateKey}`)) return 'ready';
    return this.isOffline() ? 'unavailable' : 'loading';
  }

  // ---------- recipe versions (immutable: cache-first is always correct) ----------
  ensureVersion(id: string): Promise<RecipeVersion | null> {
    const have = this.versions.get(id);
    if (have) return Promise.resolve(have);
    const inflight = this.versionLoads.get(id);
    if (inflight) return inflight;
    this.versionStatus.set(id, 'loading');
    const p = (async () => {
      const ref = paths.version(this.db, id);
      let snap = await getDocFromCache(ref).catch(() => null);
      if (!snap?.exists()) {
        try {
          snap = await getDoc(ref);
          this.countUsage('reads', 1);
        } catch {
          snap = null;
        }
      }
      const v = snap?.exists() ? toVersion(id, snap.data(SNAP)) : null;
      if (v) {
        this.versions.set(id, v);
        this.versionStatus.delete(id);
      } else {
        this.versionStatus.set(id, snap ? 'missing' : 'unavailable');
      }
      this.versionLoads.delete(id);
      this.bump();
      return v;
    })();
    this.versionLoads.set(id, p);
    return p;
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
      this.markKnownRange('meals', start, end);
      let d = addDays(today, -1);
      while (d <= addDays(today, 7)) {
        this.markKnown(`items:${d}`);
        this.markKnown(`extras:${d}`);
        d = addDays(d, 1);
      }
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
  commit(entry: Pick<JournalEntry, 'kind' | 'label' | 'ops' | 'target' | 'recovery'>): string {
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
      this.commit({ kind: e.kind, label: e.label, ops: e.ops, target: e.target, recovery: e.recovery });
    }
  }

  /** Optimistic overlay for heads so the library reflects local writes even before snapshots. */
  overlayHead(h: RecipeHead) {
    this.localOverlay.set(h.id, h);
    this.heads.set(h.id, h);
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
      this.bump();
      return;
    }
    this.journal.update(id, { status: 'failed', error: err.message || err.code });
    this.bump();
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
    if (entry.target) {
      try {
        const cur = await getDocFromServer(doc(this.db, entry.target.path));
        const curChange = cur.exists() ? (cur.get('changeId') as string | undefined) ?? null : null;
        if (curChange !== entry.target.baseChangeId) {
          return { status: 'conflict', error: 'It was changed on the other phone before your change arrived.' };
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
          this.journal.remove(e.id);
          continue;
        }
        if (e.kind === 'recipe' && typeof e.recovery?.versionId === 'string') {
          const v = await getDocFromServer(paths.version(this.db, e.recovery.versionId)).catch(() => null);
          if (v === null) continue; // couldn't check — try again later
          if (v.exists()) this.journal.remove(e.id);
          else this.journal.update(e.id, { status: 'conflict', error: 'Your offline recipe edit was not saved because the recipe changed on the other phone.' });
          continue;
        }
        const cur = await getDocFromServer(doc(this.db, e.target.path)).catch(() => null);
        if (cur === null) continue;
        const c = cur.get('changeId');
        const b = cur.get('baseChangeId');
        if (c === e.target.changeId || b === e.target.changeId) this.journal.remove(e.id);
        else this.journal.update(e.id, { status: 'conflict', error: 'Your offline change was not applied because the other phone changed this slot.' });
      }
    } finally {
      this.reconciling = false;
      this.bump();
    }
  }

  /** Manual retry for failed/exhausted writes (never automatic — avoids retry storms). */
  retry(id: string): void {
    const e = this.journal.get(id);
    if (!e) return;
    this.journal.remove(id);
    this.commit({ kind: e.kind, label: e.label, ops: e.ops, target: e.target, recovery: e.recovery });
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
    const conflicts = entries.filter((e) => e.status === 'conflict');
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
