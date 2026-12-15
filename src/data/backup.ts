/**
 * Manual backup and restore. Export pages through the server in checkpointed chunks;
 * import is a resumable two-phase job (scan → preview → confirmed write) that pauses
 * on quota exhaustion or critical usage and resumes later without duplicating data.
 */
import {
  documentId,
  getDocs,
  getDocsFromCache,
  getDocsFromServer,
  limit,
  orderBy,
  query,
  startAfter,
  where,
  writeBatch,
  doc,
  serverTimestamp,
  type CollectionReference,
  type FirestoreError,
  type QueryConstraint,
} from 'firebase/firestore';
import {
  BACKUP_FORMAT,
  BACKUP_SCHEMA,
  classifyRecord,
  fingerprint,
  flattenBackup,
  parseBackup,
  type BackupFile,
  type Collection,
  type ImportConflict,
} from '../domain/backup';
import { toExtra, toHead, toItem, toMeal, toVersion } from './convert';
import { kv } from './idb';
import { HOUSEHOLD, paths } from './paths';
import type { HouseholdStore } from './store';

const PAGE = 500;
const SCAN_CHUNK = 300;
const WRITE_BATCH = 400;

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

const EXPORT_ORDER: Collection[] = ['recipes', 'recipeVersions', 'favourites', 'meals', 'shopItems', 'shopExtras'];

export interface JobProgress {
  phase: string;
  done: number;
  total: number | null;
  message: string;
}

export class PausedError extends Error {}

function isQuota(e: unknown) {
  return (e as FirestoreError)?.code === 'resource-exhausted';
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

/**
 * Exports every shared record. From the server it is resumable across quota resets
 * (pages are checkpointed in IndexedDB). A cache-only export is clearly marked partial.
 */
export async function exportBackup(store: HouseholdStore, source: 'server' | 'cache', onProgress: (p: JobProgress) => void): Promise<BackupFile> {
  const jobs = kv(`${store.uid}`);
  const out: Record<Collection, Record<string, unknown>[]> = { recipes: [], recipeVersions: [], favourites: [], meals: [], shopItems: [], shopExtras: [] };
  let total = 0;
  if (source === 'cache') {
    for (const c of EXPORT_ORDER) {
      const snap = await getDocsFromCache(collRef(store, c));
      snap.forEach((d) => {
        const r = convert(c, d.id, d.data({ serverTimestamps: 'estimate' }));
        if (r) out[c].push(r);
      });
      onProgress({ phase: 'Reading saved data', done: (total += snap.size), total: null, message: c });
    }
  } else {
    const state = (await jobs.get<{ collection: number; lastId: string | null; pages: number }>('export')) ?? { collection: 0, lastId: null, pages: 0 };
    for (let ci = 0; ci < EXPORT_ORDER.length; ci++) {
      const c = EXPORT_ORDER[ci]!;
      if (ci < state.collection) continue;
      let lastId = ci === state.collection ? state.lastId : null;
      for (;;) {
        const cons: QueryConstraint[] = [orderBy(documentId()), limit(PAGE)];
        if (lastId) cons.splice(1, 0, startAfter(lastId));
        let snap;
        try {
          snap = await getDocsFromServer(query(collRef(store, c), ...cons));
        } catch (e) {
          if (isQuota(e)) throw new PausedError('Paused: the daily read quota is used up. Resume after it resets (midnight Pacific time).');
          throw e;
        }
        const page = snap.docs.map((d) => convert(c, d.id, d.data())).filter((r): r is Record<string, unknown> => !!r);
        await jobs.set(`export:${c}:${state.pages}`, page);
        state.pages++;
        lastId = snap.docs.at(-1)?.id ?? lastId;
        await jobs.set('export', { collection: ci, lastId, pages: state.pages });
        onProgress({ phase: 'Downloading', done: (total += snap.size), total: null, message: c });
        if (snap.size < PAGE) break;
      }
      await jobs.set('export', { collection: ci + 1, lastId: null, pages: state.pages });
    }
    // Reassemble pages.
    for (const c of EXPORT_ORDER) {
      for (let i = 0; i < state.pages; i++) {
        const page = await jobs.get<Record<string, unknown>[]>(`export:${c}:${i}`);
        if (page) out[c].push(...page);
      }
    }
    for (let i = 0; i < state.pages; i++) for (const c of EXPORT_ORDER) await jobs.del(`export:${c}:${i}`);
    await jobs.del('export');
  }
  return {
    format: BACKUP_FORMAT,
    schemaVersion: BACKUP_SCHEMA,
    exportedAtMs: Date.now(),
    complete: source === 'server',
    timeZone: store.household?.timeZone ?? 'Europe/London',
    recipes: out.recipes as unknown as BackupFile['recipes'],
    recipeVersions: out.recipeVersions as unknown as BackupFile['recipeVersions'],
    favourites: out.favourites as unknown as BackupFile['favourites'],
    meals: out.meals as unknown as BackupFile['meals'],
    shopItems: out.shopItems as unknown as BackupFile['shopItems'],
    shopExtras: out.shopExtras as unknown as BackupFile['shopExtras'],
  };
}

export async function clearExportCheckpoint(store: HouseholdStore) {
  await kv(store.uid).del('export');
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

interface ImportJob {
  fingerprint: string;
  scanned: number;
  addIdx: number[];
  skip: number;
  conflicts: ImportConflict[];
  counts: ImportPreview['counts'];
  written: number;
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

export class ImportRunner {
  private readonly store: HouseholdStore;
  private readonly backup: BackupFile;
  private readonly records: ReturnType<typeof flattenBackup>;
  private readonly fp: string;
  private readonly jobs;
  private job: ImportJob | null = null;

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

  private async load(): Promise<ImportJob> {
    if (this.job) return this.job;
    const saved = await this.jobs.get<ImportJob>('import');
    // Resume only an interrupted scan or write. A finished preview is recomputed, because the
    // household may have changed since it was taken.
    this.job =
      saved && saved.fingerprint === this.fp && (saved.phase === 'write' || (saved.phase === 'scan' && saved.scanned > 0))
        ? saved
        : { fingerprint: this.fp, scanned: 0, addIdx: [], skip: 0, conflicts: [], counts: emptyCounts(), written: 0, phase: 'scan' };
    return this.job;
  }

  private async save() {
    if (this.job) await this.jobs.set('import', this.job);
  }

  async resumable(): Promise<boolean> {
    const saved = await this.jobs.get<ImportJob>('import');
    return !!saved && saved.fingerprint === this.fp && saved.phase !== 'done';
  }

  /** Phase 1: look up which records already exist (chunked, checkpointed). */
  async scan(onProgress: (p: JobProgress) => void): Promise<ImportPreview> {
    const job = await this.load();
    while (job.phase === 'scan' && job.scanned < this.records.length) {
      if (this.store.optionalPaused) throw new PausedError('Paused: Firestore usage is near the daily limit. Resume later.');
      const chunk = this.records.slice(job.scanned, job.scanned + SCAN_CHUNK);
      const byColl = new Map<Collection, string[]>();
      chunk.forEach((r) => byColl.set(r.collection, [...(byColl.get(r.collection) ?? []), r.id]));
      const existing = new Map<string, Record<string, unknown>>();
      try {
        for (const [c, ids] of byColl) {
          for (let i = 0; i < ids.length; i += 30) {
            const snap = await getDocs(query(collRef(this.store, c), where(documentId(), 'in', ids.slice(i, i + 30))));
            snap.forEach((d) => existing.set(`${c}/${d.id}`, d.data()));
          }
        }
      } catch (e) {
        await this.save();
        if (isQuota(e)) throw new PausedError('Paused: the daily read quota is used up. Resume after it resets (midnight Pacific time).');
        throw e;
      }
      chunk.forEach((r, i) => {
        const kind = classifyRecord(r.collection, r.data, existing.get(`${r.collection}/${r.id}`));
        job.counts[r.collection][kind === 'add' ? 'add' : kind === 'skip' ? 'skip' : 'conflict']++;
        if (kind === 'add') job.addIdx.push(job.scanned + i);
        else if (kind === 'skip') job.skip++;
        else job.conflicts.push({ collection: r.collection, id: r.id, reason: 'A different version already exists; the current one is kept.' });
      });
      job.scanned += chunk.length;
      await this.save();
      onProgress({ phase: 'Checking existing data', done: job.scanned, total: this.records.length, message: '' });
    }
    if (job.phase === 'scan') {
      job.phase = 'ready';
      await this.save();
    }
    return {
      fingerprint: this.fp,
      total: this.records.length,
      add: job.addIdx.length,
      skip: job.skip,
      conflicts: job.conflicts,
      counts: job.counts,
      complete: this.backup.complete,
    };
  }

  /** Phase 2 (after confirmation): writes additions in batches, checkpointing each batch. */
  async write(onProgress: (p: JobProgress) => void): Promise<number> {
    const job = await this.load();
    if (job.phase === 'scan') throw new Error('Preview the import first.');
    job.phase = 'write';
    while (job.written < job.addIdx.length) {
      if (this.store.optionalPaused) {
        await this.save();
        throw new PausedError('Paused: Firestore usage is near the daily limit. Resume later; nothing will be duplicated.');
      }
      const slice = job.addIdx.slice(job.written, job.written + WRITE_BATCH);
      const batch = writeBatch(this.store.db);
      for (const idx of slice) {
        const r = this.records[idx]!;
        const { data, stamp } = toWrite(r.collection, r.data, this.store.uid);
        for (const f of stamp) data[f] = serverTimestamp();
        batch.set(doc(this.store.db, docPath(r.collection, r.id)), data);
      }
      try {
        await batch.commit();
      } catch (e) {
        await this.save();
        if (isQuota(e)) throw new PausedError('Paused: the daily write quota is used up. Resume after it resets; nothing will be duplicated.');
        throw new Error(`Import stopped: ${(e as FirestoreError).message}. Completed work is kept; you can resume.`, { cause: e });
      }
      job.written += slice.length;
      await this.save();
      onProgress({ phase: 'Importing', done: job.written, total: job.addIdx.length, message: '' });
    }
    job.phase = 'done';
    await this.jobs.del('import');
    return job.written;
  }

  async cancel() {
    await this.jobs.del('import');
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
