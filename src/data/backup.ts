/**
 * Manual backup and restore.
 *
 * Export: a resumable job (src/domain/exportJob.ts) that stores pages under a job ID with a
 * manifest, validates the assembled file before download and retires its checkpoint afterwards.
 *
 * Restore: preview reads the SERVER only; confirmed writes re-read and reclassify each bounded
 * chunk inside a transaction (all reads before writes, no side effects in the retried callback),
 * so records that appeared after the preview are kept, never overwritten. One job at a time;
 * cancellable between chunks; checkpoints bound to account, household, file and schema.
 */
import {
  doc,
  documentId,
  getDocsFromCache,
  getDocsFromServer,
  limit,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  startAfter,
  where,
  type CollectionReference,
  type FirestoreError,
  type QueryConstraint,
} from 'firebase/firestore';
import { BACKUP_SCHEMA, classifyRecord, fingerprint, flattenBackup, parseBackup, type BackupFile, type Collection, type ImportConflict } from '../domain/backup';
import { EXPORT_ORDER, assemblePages, buildAndValidate, retire, runExport, type ExportManifest } from '../domain/exportJob';
import { RESTORE_MAX_RECORDS, nextChunkEnd } from '../domain/restorePlan';
import { newId } from '../domain/recipe';
import { toExtra, toHead, toItem, toMeal, toVersion } from './convert';
import { getConfig } from '../firebase/app';
import { kv } from './idb';
import { HOUSEHOLD, paths } from './paths';
import type { HouseholdStore } from './store';

const SCAN_CHUNK = 300;
/** Conservative per-run budgets so a large restore can't use up a free day on its own. */
export const RUN_READ_BUDGET = 20_000;
export const RUN_WRITE_BUDGET = 8_000;

function collRef(store: HouseholdStore, c: Collection): CollectionReference {
  const db = store.db;
  switch (c) {
    case 'recipes':
      return paths.recipes(db);
    case 'recipeVersions':
      return paths.versions(db);
    case 'favourites':
      return paths.favourites(db);
    case 'meals':
      return paths.meals(db);
    case 'shopItems':
      return paths.shopItems(db);
    case 'shopExtras':
      return paths.shopExtras(db);
  }
}


export interface JobProgress {
  phase: string;
  done: number;
  total: number | null;
  message: string;
}

export class PausedError extends Error {}
export class JobBusyError extends Error {}

function isQuota(e: unknown) {
  return (e as FirestoreError)?.code === 'resource-exhausted';
}

/** Test-only fault injection (demo/test builds read it; release builds never set it). */
type Fault = {
  afterCommitBeforeCheckpoint?: boolean;
  holdChunkMs?: number;
  failNextCommit?: boolean;
  exportReadBudget?: number;
  /** Stop the preview scan (as a pause) once a checkpoint with at least this many records is persisted. */
  stopScanAt?: number;
  /** Stop writing (as a pause) once a checkpoint with at least this many written records is persisted. */
  stopWriteAt?: number;
};
const fault = (): Fault => (getConfig().mode === 'demo' ? ((globalThis as { __mpFault?: Fault }).__mpFault ?? {}) : {});

/** B5: structured restore progress for demo/test harnesses (never in release builds). */
export interface RestoreDebug {
  uid: string;
  fingerprint: string;
  total: number;
  /** The durable checkpoint this run started from, or null for a fresh start. */
  loaded: { phase: string; scanned: number; written: number } | null;
  /** The first record index this run processed in each phase. */
  firstScanStart: number | null;
  firstWriteStart: number | null;
  /** The last checkpoint confirmed written to storage. */
  persisted: { phase: string; scanned: number; written: number } | null;
}
function restoreDebug(): RestoreDebug | null {
  if (getConfig().mode !== 'demo') return null;
  const g = globalThis as { __mpRestoreDebug?: RestoreDebug };
  return g.__mpRestoreDebug ?? null;
}

// ---------- single running job (this tab and, where supported, other tabs) ----------
let running = false;
async function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  if (running) throw new JobBusyError('A backup or restore is already running.');
  running = true;
  try {
    const locks = (navigator as Navigator & { locks?: { request: (n: string, o: { ifAvailable: boolean }, cb: (l: unknown) => Promise<T>) => Promise<T> } }).locks;
    if (!locks) return await fn();
    return await locks.request('meal-planner-backup-job', { ifAvailable: true }, async (lock) => {
      if (!lock) throw new JobBusyError('A backup or restore is already running in another window.');
      return fn();
    });
  } finally {
    running = false;
  }
}

function convert(c: Collection, id: string, d: Record<string, unknown>): Record<string, unknown> | null {
  switch (c) {
    case 'recipes':
      return toHead(id, d) as unknown as Record<string, unknown> | null;
    case 'recipeVersions':
      return toVersion(id, d) as unknown as Record<string, unknown> | null;
    case 'favourites':
      return typeof d.favourite === 'boolean' ? { recipeId: id, favourite: d.favourite } : null;
    case 'meals':
      return toMeal(id, d) as unknown as Record<string, unknown> | null;
    case 'shopItems':
      return toItem(id, d) as unknown as Record<string, unknown> | null;
    case 'shopExtras': {
      const e = toExtra(id, d);
      return e ? { ...e, createdAtMs: e.createdAtMs === Number.MAX_SAFE_INTEGER ? null : e.createdAtMs } : null;
    }
  }
}

export interface ExportResult {
  file: BackupFile;
  /** Call after the download has been handed to the browser: retires and deletes the checkpoint. */
  finish(): Promise<void>;
}

/**
 * Exports every shared record. From the server it is a resumable job; a cache-only export
 * (offline) is clearly labelled partial and never checkpointed.
 */
export async function exportBackup(store: HouseholdStore, source: 'server' | 'cache', onProgress: (p: JobProgress) => void, opts: { restart?: boolean } = {}): Promise<ExportResult> {
  return exclusive(async () => {
    const timeZone = store.household?.timeZone ?? 'Europe/London';
    if (source === 'cache') {
      const data = Object.fromEntries(EXPORT_ORDER.map((c) => [c, [] as Record<string, unknown>[]])) as Record<Collection, Record<string, unknown>[]>;
      let total = 0;
      for (const c of EXPORT_ORDER) {
        const snap = await getDocsFromCache(collRef(store, c));
        snap.forEach((d) => {
          const r = convert(c, d.id, d.data({ serverTimestamps: 'estimate' }));
          if (r) data[c].push(r);
        });
        onProgress({ phase: 'Reading saved data', done: (total += snap.size), total: null, message: c });
      }
      return { file: buildAndValidate(data, { exportedAtMs: Date.now(), timeZone, complete: false }), finish: async () => {} };
    }
    const pages = kv(store.uid);
    let m: ExportManifest;
    try {
      m = await runExport(
        {
          pages,
          uid: store.uid,
          household: HOUSEHOLD,
          newJobId: newId,
          now: Date.now,
          readBudget: store.optionalPaused ? 0 : (fault().exportReadBudget ?? RUN_READ_BUDGET),
          readPage: async (c, afterId, lim) => {
            const cons: QueryConstraint[] = [orderBy(documentId()), limit(lim)];
            if (afterId) cons.splice(1, 0, startAfter(afterId));
            const snap = await getDocsFromServer(query(collRef(store, c), ...cons));
            return snap.docs.map((d) => ({ id: d.id, data: d.data() }));
          },
          convert,
          onProgress: (_p, records) => onProgress({ phase: 'Downloading', done: records, total: null, message: '' }),
        },
        opts,
      );
    } catch (e) {
      if (isQuota(e)) throw new PausedError('Paused: the daily read quota is used up. Resume after it resets (midnight Pacific time).', { cause: e });
      throw e;
    }
    onProgress({ phase: 'Checking the backup', done: 0, total: null, message: '' });
    const file = buildAndValidate(await assemblePages(m, pages), { exportedAtMs: Date.now(), timeZone, complete: true });
    return { file, finish: () => retire(m, pages) };
  });
}

export interface ImportPreview {
  fingerprint: string;
  total: number;
  add: number;
  skip: number;
  conflicts: ImportConflict[];
  counts: Record<Collection, { add: number; skip: number; conflict: number }>;
  complete: boolean;
}

export interface ImportReport {
  added: number;
  skipped: number;
  conflicts: ImportConflict[];
  cancelled: boolean;
}

interface ImportJob {
  v: 2;
  /** Binding: a checkpoint is only ever resumed for the same account, household, file and schema. */
  uid: string;
  household: string;
  fingerprint: string;
  schema: number;
  scanned: number;
  addIdx: number[];
  skip: number;
  conflicts: ImportConflict[];
  counts: ImportPreview['counts'];
  /** Index into addIdx of the next record to write (advances only after a confirmed commit). */
  written: number;
  added: number;
  writeSkipped: number;
  writeConflicts: ImportConflict[];
  blockedVersions: string[];
  phase: 'scan' | 'ready' | 'write' | 'done';
}

const emptyCounts = (): ImportPreview['counts'] => ({
  recipeVersions: { add: 0, skip: 0, conflict: 0 },
  recipes: { add: 0, skip: 0, conflict: 0 },
  favourites: { add: 0, skip: 0, conflict: 0 },
  meals: { add: 0, skip: 0, conflict: 0 },
  shopItems: { add: 0, skip: 0, conflict: 0 },
  shopExtras: { add: 0, skip: 0, conflict: 0 },
});

/** Converts a validated backup record into the Firestore document the rules accept. Paths come only from ids. */
function toWrite(c: Collection, r: Record<string, unknown>, uid: string): { data: Record<string, unknown>; stamp: string[] } {
  switch (c) {
    case 'recipeVersions': {
      const { createdAtMs: _c, ...rest } = r;
      return { data: { ...rest, createdBy: uid, schemaVersion: 1 }, stamp: ['createdAt'] };
    }
    case 'recipes': {
      const { deletedAtMs: _d, updatedAtMs: _u, ...rest } = r;
      return { data: { ...rest, baseChangeId: null, updatedBy: uid, deletedAt: null, schemaVersion: 1 }, stamp: r.deleted ? ['createdAt', 'updatedAt', 'deletedAt'] : ['createdAt', 'updatedAt'] };
    }
    case 'favourites':
      return { data: { recipeId: r.recipeId, favourite: r.favourite, updatedBy: uid }, stamp: ['updatedAt'] };
    case 'meals': {
      const { updatedAtMs: _u, ...rest } = r;
      return { data: { ...rest, baseChangeId: null, updatedBy: uid, schemaVersion: 1 }, stamp: ['updatedAt'] };
    }
    case 'shopItems':
      return { data: { ...r, updatedBy: uid }, stamp: ['updatedAt'] };
    case 'shopExtras': {
      const { createdAtMs: _c, ...rest } = r;
      return { data: { ...rest, createdBy: uid, updatedBy: uid }, stamp: ['createdAt', 'updatedAt'] };
    }
  }
}

const docPath = (c: Collection, id: string) => `households/${HOUSEHOLD}/${c}/${id}`;

/** Which version a dependent record needs (heads and meals pin a version). */
function versionDependency(c: Collection, r: Record<string, unknown>): string | null {
  if (c === 'recipes') return String(r.currentVersionId);
  if (c === 'meals') return typeof r.versionId === 'string' ? r.versionId : null;
  return null;
}

export class CheckpointError extends Error {}

export class ImportRunner {
  private readonly store: HouseholdStore;
  private readonly backup: BackupFile;
  private readonly records: ReturnType<typeof flattenBackup>;
  private readonly fp: string;
  private readonly jobs;
  private job: ImportJob | null = null;
  private cancelRequested = false;
  private active: Promise<unknown> | null = null;

  private constructor(store: HouseholdStore, backup: BackupFile, text: string) {
    this.store = store;
    this.backup = backup;
    this.records = flattenBackup(backup);
    this.fp = fingerprint(text);
    this.jobs = kv(store.uid);
  }

  /** Validates everything before any read or write. Throws BackupError on bad input. */
  static create(store: HouseholdStore, text: string): ImportRunner {
    return new ImportRunner(store, parseBackup(text), text);
  }

  get total() {
    return this.records.length;
  }
  get isCompleteBackup() {
    return this.backup.complete;
  }
  get busy() {
    return this.active !== null;
  }

  private matches(j: unknown): j is ImportJob {
    const x = j as ImportJob | undefined;
    return !!x && x.v === 2 && x.uid === this.store.uid && x.household === HOUSEHOLD && x.fingerprint === this.fp && x.schema === BACKUP_SCHEMA;
  }

  private fresh(): ImportJob {
    return { v: 2, uid: this.store.uid, household: HOUSEHOLD, fingerprint: this.fp, schema: BACKUP_SCHEMA, scanned: 0, addIdx: [], skip: 0, conflicts: [], counts: emptyCounts(), written: 0, added: 0, writeSkipped: 0, writeConflicts: [], blockedVersions: [], phase: 'scan' };
  }

  private async load(): Promise<ImportJob> {
    if (this.job) return this.job;
    const saved = await this.jobs.get<ImportJob>('import');
    // Resume only an interrupted scan or write of THIS file for THIS account/household/schema.
    // A finished preview is recomputed, because the household may have changed since.
    const resumed = this.matches(saved) && (saved.phase === 'write' || (saved.phase === 'scan' && saved.scanned > 0));
    this.job = resumed ? saved : this.fresh();
    if (getConfig().mode === 'demo') {
      (globalThis as { __mpRestoreDebug?: RestoreDebug }).__mpRestoreDebug = {
        uid: this.store.uid,
        fingerprint: this.fp,
        total: this.records.length,
        loaded: resumed ? { phase: saved.phase, scanned: saved.scanned, written: saved.written } : null,
        firstScanStart: null,
        firstWriteStart: null,
        persisted: null,
      };
    }
    return this.job;
  }

  private async save() {
    if (!this.job) return;
    try {
      await this.jobs.set('import', this.job);
      const d = restoreDebug();
      if (d) d.persisted = { phase: this.job.phase, scanned: this.job.scanned, written: this.job.written };
    } catch (e) {
      throw new CheckpointError('Couldn’t save restore progress on this device, so it stopped. Nothing after the last confirmed step was written.', { cause: e });
    }
  }

  async resumable(): Promise<boolean> {
    const saved = await this.jobs.get<ImportJob>('import');
    return this.matches(saved) && saved.phase === 'write';
  }

  private requireOnline() {
    if (this.store.isOffline() || !navigator.onLine) throw new PausedError('Restoring needs a connection. Nothing was changed.');
  }

  /** Phase 1 (server only): look up which records already exist. Checkpointed in chunks. */
  async scan(onProgress: (p: JobProgress) => void): Promise<ImportPreview> {
    return this.run(async () => {
      this.requireOnline();
      const job = await this.load();
      let reads = 0;
      while (job.phase === 'scan' && job.scanned < this.records.length) {
        if (this.cancelRequested) throw new PausedError('Preview cancelled.');
        if (this.store.optionalPaused || reads + SCAN_CHUNK > RUN_READ_BUDGET) {
          await this.save();
          throw new PausedError('Paused to leave the daily free quota for everyday use. Resume later; nothing was changed.');
        }
        const dbg = restoreDebug();
        if (dbg && dbg.firstScanStart === null) dbg.firstScanStart = job.scanned;
        const chunk = this.records.slice(job.scanned, job.scanned + SCAN_CHUNK);
        const byColl = new Map<Collection, string[]>();
        chunk.forEach((r) => byColl.set(r.collection, [...(byColl.get(r.collection) ?? []), r.id]));
        const existing = new Map<string, Record<string, unknown>>();
        try {
          for (const [c, ids] of byColl) {
            for (let i = 0; i < ids.length; i += 30) {
              const snap = await getDocsFromServer(query(collRef(this.store, c), where(documentId(), 'in', ids.slice(i, i + 30))));
              reads += Math.max(1, snap.size);
              snap.forEach((d) => existing.set(`${c}/${d.id}`, d.data()));
            }
          }
        } catch (e) {
          await this.save();
          if (isQuota(e)) throw new PausedError('Paused: the daily read quota is used up. Resume after it resets (midnight Pacific time).', { cause: e });
          throw e;
        }
        chunk.forEach((r, i) => {
          const kind = classifyRecord(r.collection, r.data, existing.get(`${r.collection}/${r.id}`));
          job.counts[r.collection][kind]++;
          if (kind === 'add') job.addIdx.push(job.scanned + i);
          else if (kind === 'skip') job.skip++;
          else job.conflicts.push({ collection: r.collection, id: r.id, reason: 'A different version already exists; the current one is kept.' });
        });
        job.scanned += chunk.length;
        await this.save();
        onProgress({ phase: 'Checking existing data', done: job.scanned, total: this.records.length, message: '' });
        const stopAt = fault().stopScanAt;
        if (stopAt !== undefined && job.scanned >= stopAt && job.scanned < this.records.length) {
          (globalThis as { __mpFault?: Fault }).__mpFault = { ...fault(), stopScanAt: undefined };
          throw new PausedError(`Test barrier: preview stopped at ${job.scanned}.`);
        }
      }
      if (job.phase === 'scan') {
        job.phase = 'ready';
        await this.save();
      }
      return { fingerprint: this.fp, total: this.records.length, add: job.addIdx.length, skip: job.skip, conflicts: job.conflicts, counts: job.counts, complete: this.backup.complete };
    });
  }

  /**
   * Phase 2 (after confirmation): for each bounded chunk, a transaction re-reads every target,
   * reclassifies against the CURRENT server state and adds only what is still absent. Progress
   * advances only after a confirmed commit; a crash between commit and checkpoint is harmless
   * because the next pass reclassifies those records as identical.
   */
  async write(onProgress: (p: JobProgress) => void): Promise<ImportReport> {
    return this.run(async () => {
      this.requireOnline();
      const job = await this.load();
      if (job.phase === 'scan') throw new Error('Preview the restore first.');
      job.phase = 'write';
      // Versions already known to conflict (from the preview) block the heads and meals that pin them.
      const blocked = new Set([...job.blockedVersions, ...job.conflicts.filter((c) => c.collection === 'recipeVersions').map((c) => c.id)]);
      let writes = 0;
      let reads = 0;
      while (job.written < job.addIdx.length) {
        if (this.cancelRequested) {
          await this.save();
          return { added: job.added, skipped: job.skip + job.writeSkipped, conflicts: [...job.conflicts, ...job.writeConflicts], cancelled: true };
        }
        this.requireOnline();
        if (this.store.optionalPaused || writes + RESTORE_MAX_RECORDS > RUN_WRITE_BUDGET || reads + RESTORE_MAX_RECORDS > RUN_READ_BUDGET) {
          await this.save();
          throw new PausedError('Paused to leave the daily free quota for everyday use. Resume later; nothing will be duplicated.');
        }
        // B3: chunk by collection within the rules' document-access budget (see restorePlan.ts).
        const dbgW = restoreDebug();
        if (dbgW && dbgW.firstWriteStart === null) dbgW.firstWriteStart = job.written;
        const window = job.addIdx.slice(job.written, job.written + RESTORE_MAX_RECORDS).map((i) => this.records[i]!);
        const slice = window.slice(0, nextChunkEnd(window, 0));
        const uid = this.store.uid;
        const db = this.store.db;
        let outcome: { added: number; skipped: number; conflicts: ImportConflict[]; newlyBlocked: string[] };
        try {
          if (fault().failNextCommit) {
            (globalThis as { __mpFault?: Fault }).__mpFault = { ...fault(), failNextCommit: false };
            throw new Error('Simulated commit failure');
          }
          outcome = await runTransaction(db, async (tx) => {
            // All reads first; the callback may be retried, so it has no side effects outside its return value.
            const current = await Promise.all(slice.map((r) => tx.get(doc(db, docPath(r.collection, r.id)))));
            const res = { added: 0, skipped: 0, conflicts: [] as ImportConflict[], newlyBlocked: [] as string[] };
            const blockedHere = new Set(blocked);
            slice.forEach((r, i) => {
              const snap = current[i]!;
              const dep = versionDependency(r.collection, r.data);
              if (dep && blockedHere.has(dep)) {
                res.conflicts.push({ collection: r.collection, id: r.id, reason: `Not restored: it uses recipe version ${dep}, which conflicts with a different version already here.` });
                return;
              }
              const kind = classifyRecord(r.collection, r.data, snap.exists() ? snap.data() : undefined);
              if (kind === 'skip') res.skipped++;
              else if (kind === 'conflict') {
                res.conflicts.push({ collection: r.collection, id: r.id, reason: 'Changed since the preview; the current one is kept.' });
                if (r.collection === 'recipeVersions') {
                  blockedHere.add(r.id);
                  res.newlyBlocked.push(r.id);
                }
              } else {
                const { data, stamp } = toWrite(r.collection, r.data, uid);
                for (const f of stamp) data[f] = serverTimestamp();
                tx.set(doc(db, docPath(r.collection, r.id)), data);
                res.added++;
              }
            });
            return res;
          });
        } catch (e) {
          await this.save();
          if (isQuota(e)) throw new PausedError('Paused: the daily write quota is used up. Resume after it resets; nothing will be duplicated.', { cause: e });
          const msg = String((e as Error).message ?? e);
          throw new Error(`Restore stopped: ${msg.length > 160 ? `${msg.slice(0, 160)}…` : msg}. Everything confirmed so far is kept; you can resume.`, { cause: e });
        }
        if (fault().holdChunkMs) await new Promise((r) => setTimeout(r, fault().holdChunkMs));
        if (fault().afterCommitBeforeCheckpoint) {
          (globalThis as { __mpFault?: Fault }).__mpFault = { ...fault(), afterCommitBeforeCheckpoint: false };
          throw new Error('Simulated crash after commit, before checkpoint');
        }
        writes += outcome.added;
        reads += slice.length; // the transaction re-read every target
        job.added += outcome.added;
        job.writeSkipped += outcome.skipped;
        job.writeConflicts.push(...outcome.conflicts);
        outcome.newlyBlocked.forEach((v) => blocked.add(v));
        job.blockedVersions = [...blocked];
        job.written += slice.length;
        await this.save();
        onProgress({ phase: 'Restoring', done: job.written, total: job.addIdx.length, message: '' });
        const stopW = fault().stopWriteAt;
        if (stopW !== undefined && job.written >= stopW && job.written < job.addIdx.length) {
          (globalThis as { __mpFault?: Fault }).__mpFault = { ...fault(), stopWriteAt: undefined };
          throw new PausedError(`Test barrier: restore stopped at ${job.written}.`);
        }
      }
      job.phase = 'done';
      const report = { added: job.added, skipped: job.skip + job.writeSkipped, conflicts: [...job.conflicts, ...job.writeConflicts], cancelled: false };
      await this.jobs.del('import');
      return report;
    });
  }

  /** Stops before the next chunk and waits for in-flight work; already-committed records stay. */
  async cancel(): Promise<void> {
    this.cancelRequested = true;
    if (this.active) await this.active.catch(() => undefined);
  }

  /** Forgets this file's checkpoint (only when no writer is running). */
  async discard(): Promise<void> {
    await this.cancel();
    await this.jobs.del('import');
    this.job = null;
  }

  private async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active) throw new JobBusyError('This restore is already running.');
    this.cancelRequested = false;
    const p = exclusive(fn);
    this.active = p;
    try {
      return await p;
    } finally {
      this.active = null;
    }
  }
}

export function downloadJson(filename: string, data: unknown) {
  const blob = new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
