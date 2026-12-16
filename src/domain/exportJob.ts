/**
 * Export job manifest and assembly (pure: no Firebase, no IndexedDB). Pages are stored under
 * keys that include the job ID; the manifest lists every page with its record count. Assembly
 * reads only the listed pages and fails explicitly on anything missing or inconsistent, so an
 * incomplete checkpoint can never become a "complete" backup.
 */
import { BACKUP_FORMAT, BACKUP_SCHEMA, parseBackup, type BackupFile, type Collection } from './backup';

export const EXPORT_ORDER: Collection[] = ['recipes', 'recipeVersions', 'favourites', 'meals', 'shopItems', 'shopExtras'];
export const MANIFEST_KEY = 'export:manifest';
/** Pre-manifest checkpoint key: not enough evidence to assemble from; must be restarted. */
export const LEGACY_KEY = 'export';

export interface PageRef {
  key: string;
  count: number;
}
export interface CollectionProgress {
  name: Collection;
  done: boolean;
  lastId: string | null;
  pages: PageRef[];
}
export interface ExportManifest {
  v: 2;
  jobId: string;
  uid: string;
  household: string;
  startedAtMs: number;
  /** running → complete (all pages stored) → retired (download prepared; pages may be deleted). */
  state: 'running' | 'complete' | 'retired';
  collections: CollectionProgress[];
  readsUsed: number;
}

export interface PageStore {
  get<T>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
  del(key: string): Promise<void>;
}

export class ExportIncompleteError extends Error {}
export class ExportInconsistentError extends Error {}

export const pageKey = (jobId: string, c: Collection, n: number) => `export:${jobId}:${c}:${n}`;

export function newManifest(jobId: string, uid: string, household: string, now: number): ExportManifest {
  return { v: 2, jobId, uid, household, startedAtMs: now, state: 'running', collections: EXPORT_ORDER.map((name) => ({ name, done: false, lastId: null, pages: [] })), readsUsed: 0 };
}

export function isManifest(x: unknown): x is ExportManifest {
  const m = x as ExportManifest | undefined;
  return !!m && m.v === 2 && typeof m.jobId === 'string' && Array.isArray(m.collections) && m.collections.length === EXPORT_ORDER.length;
}

/** Reads exactly the manifest's pages. Throws ExportIncompleteError if anything is missing or wrong. */
export async function assemblePages(m: ExportManifest, pages: PageStore): Promise<Record<Collection, Record<string, unknown>[]>> {
  if (m.state === 'running') throw new ExportIncompleteError('The export has not finished reading every collection.');
  const out = Object.fromEntries(EXPORT_ORDER.map((c) => [c, [] as Record<string, unknown>[]])) as Record<Collection, Record<string, unknown>[]>;
  for (const c of m.collections) {
    if (!c.done) throw new ExportIncompleteError(`The ${c.name} collection was not finished.`);
    for (const ref of c.pages) {
      if (!ref.key.startsWith(`export:${m.jobId}:${c.name}:`)) throw new ExportIncompleteError(`A page belongs to a different export job (${ref.key}).`);
      const page = await pages.get<Record<string, unknown>[]>(ref.key);
      if (!Array.isArray(page)) throw new ExportIncompleteError(`A saved page is missing (${c.name}). Start the export again.`);
      if (page.length !== ref.count) throw new ExportIncompleteError(`A saved page has the wrong number of records (${c.name}).`);
      out[c.name].push(...page);
    }
  }
  return out;
}

/** Builds the file and checks it against the import validation before it can be downloaded. */
export function buildAndValidate(data: Record<Collection, Record<string, unknown>[]>, meta: { exportedAtMs: number; timeZone: string; complete: boolean }): BackupFile {
  const file = {
    format: BACKUP_FORMAT,
    schemaVersion: BACKUP_SCHEMA,
    exportedAtMs: meta.exportedAtMs,
    complete: meta.complete,
    timeZone: meta.timeZone,
    recipes: data.recipes,
    recipeVersions: data.recipeVersions,
    favourites: data.favourites,
    meals: data.meals,
    shopItems: data.shopItems,
    shopExtras: data.shopExtras,
  } as unknown as BackupFile;
  if (meta.complete) {
    try {
      return parseBackup(JSON.stringify(file));
    } catch (e) {
      // Separately paginated reads aren't a point-in-time snapshot: edits during the export can
      // leave a reference pointing at a record read before it existed.
      throw new ExportInconsistentError(`The data changed while exporting (${(e as Error).message}). Start the export again.`);
    }
  }
  return file;
}

/**
 * Retires a finished job: first mark it retired in one write (so nothing can assemble from it),
 * then delete its pages, then the manifest. Safe to call again after an interruption.
 */
export async function retire(m: ExportManifest, pages: PageStore): Promise<void> {
  if (m.state !== 'retired') await pages.set(MANIFEST_KEY, { ...m, state: 'retired' });
  for (const c of m.collections) for (const ref of c.pages) await pages.del(ref.key);
  await pages.del(MANIFEST_KEY);
}

export class ExportPausedError extends Error {}
export class LegacyCheckpointError extends Error {}
export class ExportConversionError extends Error {}

export const EXPORT_PAGE = 500;

export interface ExportDeps {
  pages: PageStore;
  uid: string;
  household: string;
  newJobId(): string;
  now(): number;
  /** Server-only page read, ordered by document ID, strictly after `afterId`. */
  readPage(c: Collection, afterId: string | null, limit: number): Promise<{ id: string; data: Record<string, unknown> }[]>;
  convert(c: Collection, id: string, data: Record<string, unknown>): Record<string, unknown> | null;
  /** Conservative per-run read budget (documents). Pauses with a checkpoint when reached. */
  readBudget: number;
  onProgress?(pagesStored: number, recordsStored: number): void;
  /** Test-only fault injection points. */
  fault?(point: 'afterPageStored' | 'afterManifest'): void;
  isCancelled?(): boolean;
}

/**
 * Reads every collection page by page into job-scoped storage, recording each page in the
 * manifest only after it is stored. Resumes from the manifest; never assembles old pages
 * into a new job; refuses legacy checkpoints unless explicitly restarted.
 */
export async function runExport(deps: ExportDeps, opts: { restart?: boolean } = {}): Promise<ExportManifest> {
  const { pages } = deps;
  const legacy = await pages.get<{ pages?: number }>(LEGACY_KEY);
  if (legacy !== undefined) {
    if (!opts.restart) throw new LegacyCheckpointError('An older, unfinished export was found. It can’t be completed safely; start a new export.');
    const n = typeof legacy?.pages === 'number' ? legacy.pages : 0;
    for (let i = 0; i < n; i++) for (const c of EXPORT_ORDER) await pages.del(`export:${c}:${i}`);
    await pages.del(LEGACY_KEY);
  }
  let m = await pages.get<unknown>(MANIFEST_KEY);
  if (m !== undefined && (!isManifest(m) || m.uid !== deps.uid || m.household !== deps.household || opts.restart)) {
    if (isManifest(m)) await retire(m, pages);
    else await pages.del(MANIFEST_KEY);
    m = undefined;
  }
  if (isManifest(m) && m.state === 'retired') {
    await retire(m, pages); // finish an interrupted clean-up
    m = undefined;
  }
  let man: ExportManifest = isManifest(m) ? m : newManifest(deps.newJobId(), deps.uid, deps.household, deps.now());
  if (!isManifest(m)) await pages.set(MANIFEST_KEY, man);
  let readsThisRun = 0;
  let stored = man.collections.reduce((s, c) => s + c.pages.reduce((t, p) => t + p.count, 0), 0);
  for (const c of man.collections) {
    while (!c.done) {
      if (deps.isCancelled?.()) throw new ExportPausedError('Export paused. You can resume it later.');
      if (readsThisRun + EXPORT_PAGE > deps.readBudget) throw new ExportPausedError('Paused to leave the daily free quota for everyday use. Resume later; finished pages are kept.');
      const docs = await deps.readPage(c.name, c.lastId, EXPORT_PAGE);
      readsThisRun += Math.max(1, docs.length);
      const converted = docs.map((d) => {
        const r = deps.convert(c.name, d.id, d.data);
        if (!r) throw new ExportConversionError(`A ${c.name} record (${d.id}) couldn’t be read, so the backup would be incomplete.`);
        return r;
      });
      if (docs.length) {
        const key = pageKey(man.jobId, c.name, c.pages.length);
        await pages.set(key, converted);
        deps.fault?.('afterPageStored');
        c.pages.push({ key, count: converted.length });
        c.lastId = docs[docs.length - 1]!.id;
        stored += converted.length;
      }
      if (docs.length < EXPORT_PAGE) c.done = true;
      man.readsUsed += Math.max(1, docs.length);
      await pages.set(MANIFEST_KEY, man);
      deps.fault?.('afterManifest');
      deps.onProgress?.(man.collections.reduce((s, x) => s + x.pages.length, 0), stored);
    }
  }
  man = { ...man, state: 'complete' };
  await pages.set(MANIFEST_KEY, man);
  return man;
}
