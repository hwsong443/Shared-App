import { describe, expect, it } from 'vitest';
import { BackupError } from '../../src/domain/backup';
import {
  EXPORT_PAGE, ExportIncompleteError, ExportInconsistentError, LegacyCheckpointError, MANIFEST_KEY, assemblePages, buildAndValidate,
  pageKey, retire, runExport, type ExportDeps, type ExportManifest, type PageStore,
} from '../../src/domain/exportJob';

class MemStore implements PageStore {
  m = new Map<string, unknown>();
  ops = 0;
  async get<T>(k: string) {
    this.ops++;
    return structuredClone(this.m.get(k)) as T | undefined;
  }
  async set(k: string, v: unknown) {
    this.ops++;
    this.m.set(k, structuredClone(v));
  }
  async del(k: string) {
    this.ops++;
    this.m.delete(k);
  }
}

const version = (id: string, recipeId: string) => ({ id, recipeId, name: 'R', servings: 2, minutes: 5, ingredients: [{ id: 'i', name: 'Rice', qty: '1', unit: 'g', text: null }], steps: ['Cook.'], createdBy: 'u', createdAtMs: 1, schemaVersion: 1 });
const head = (id: string, v: string) => ({ id, name: 'R', nameKey: 'r', search: 'r', minutes: 5, servings: 2, ingredientCount: 1, currentVersionId: v, changeId: 'c', deleted: false, deletedAtMs: null, updatedBy: 'u', updatedAtMs: 1, schemaVersion: 1 });

/** A server with `n` recipes (+versions) and some items; deterministic ids. */
function server(nRecipes: number, items = 3) {
  const data: Record<string, { id: string; data: Record<string, unknown> }[]> = {
    recipes: [], recipeVersions: [], favourites: [], meals: [], shopItems: [], shopExtras: [],
  };
  for (let i = 0; i < nRecipes; i++) {
    const id = `r${String(i).padStart(5, '0')}`;
    data.recipes!.push({ id, data: head(id, `v${id}`) });
    data.recipeVersions!.push({ id: `v${id}`, data: version(`v${id}`, id) });
  }
  for (let i = 0; i < items; i++) data.shopExtras!.push({ id: `e${i}`, data: { id: `e${i}`, dateKey: '2026-12-15', name: 'X', qty: null, unit: '', text: null, purchased: false, deleted: false, createdAtMs: 1 } });
  let reads = 0;
  const readPage: ExportDeps['readPage'] = async (c, after, limit) => {
    const all = data[c]!;
    const start = after ? all.findIndex((d) => d.id === after) + 1 : 0;
    const page = all.slice(start, start + limit);
    reads += Math.max(1, page.length);
    return page;
  };
  return { data, readPage, reads: () => reads };
}

function deps(pages: PageStore, s: ReturnType<typeof server>, extra: Partial<ExportDeps> = {}): ExportDeps {
  let n = 0;
  return { pages, uid: 'u1', household: 'shared', newJobId: () => `job${++n}`, now: () => 1, readPage: s.readPage, convert: (_c, _id, d) => d, readBudget: 1_000_000, ...extra };
}

async function exportAll(pages: MemStore, s: ReturnType<typeof server>, extra: Partial<ExportDeps> = {}) {
  const m = await runExport(deps(pages, s, extra));
  const data = await assemblePages(m, pages);
  return { m, file: buildAndValidate(data, { exportedAtMs: 1, timeZone: 'Europe/London', complete: true }) };
}

describe('F08 export manifest and assembly', () => {
  it('round-trips a complete multi-page export and cleans up only after retiring', async () => {
    const pages = new MemStore();
    const s = server(700);
    const { m, file } = await exportAll(pages, s);
    expect(file.recipes).toHaveLength(700);
    expect(file.recipeVersions).toHaveLength(700);
    expect(file.complete).toBe(true);
    expect(m.collections.find((c) => c.name === 'recipes')!.pages.map((p) => p.count)).toEqual([500, 200]);
    await retire(m, pages);
    expect([...pages.m.keys()]).toEqual([]);
  });

  it('a completed six-page checkpoint with five missing pages fails explicitly — never complete:true', async () => {
    const pages = new MemStore();
    const { m } = await exportAll(pages, server(1100, 1)); // recipes 3 pages, versions 3 pages
    const keys = m.collections.flatMap((c) => c.pages.map((p) => p.key));
    expect(keys.length).toBeGreaterThanOrEqual(6);
    for (const k of keys.slice(0, 5)) await pages.del(k);
    await expect(assemblePages(m, pages)).rejects.toBeInstanceOf(ExportIncompleteError);
  });

  it('rejects a wrong job id, an incorrect count, and an unfinished collection', async () => {
    const pages = new MemStore();
    const { m } = await exportAll(pages, server(10));
    const wrongJob: ExportManifest = structuredClone(m);
    wrongJob.collections[0]!.pages[0]!.key = pageKey('otherjob', 'recipes', 0);
    await pages.set(wrongJob.collections[0]!.pages[0]!.key, []);
    await expect(assemblePages(wrongJob, pages)).rejects.toThrow(/different export job/);
    const wrongCount: ExportManifest = structuredClone(m);
    wrongCount.collections[0]!.pages[0]!.count = 9;
    await expect(assemblePages(wrongCount, pages)).rejects.toThrow(/wrong number/);
    const unfinished: ExportManifest = { ...structuredClone(m), state: 'complete' };
    unfinished.collections[2]!.done = false;
    await expect(assemblePages(unfinished, pages)).rejects.toBeInstanceOf(ExportIncompleteError);
  });

  it('an orphaned version reference (data changed during export) is caught before download', async () => {
    const pages = new MemStore();
    const s = server(3);
    s.data.recipeVersions!.splice(1, 1); // head r00001 points at a version the export never saw
    const m = await runExport(deps(pages, s));
    const data = await assemblePages(m, pages);
    expect(() => buildAndValidate(data, { exportedAtMs: 1, timeZone: 'Europe/London', complete: true })).toThrow(ExportInconsistentError);
  });

  it('valid empty collections assemble fine', async () => {
    const pages = new MemStore();
    const { file } = await exportAll(pages, server(0, 0));
    expect(file.recipes).toEqual([]);
    expect(() => buildAndValidate({ recipes: [], recipeVersions: [], favourites: [], meals: [], shopItems: [], shopExtras: [] }, { exportedAtMs: 1, timeZone: 'Europe/London', complete: true })).not.toThrow(BackupError);
  });

  it('interruption after a page is stored but before the manifest update re-reads that page; no duplicates', async () => {
    const pages = new MemStore();
    const s = server(1200);
    let fired = false;
    await expect(runExport(deps(pages, s, { fault: (p) => { if (p === 'afterPageStored' && !fired) { fired = true; throw new Error('crash'); } } }))).rejects.toThrow('crash');
    const m = await runExport(deps(pages, s));
    const file = buildAndValidate(await assemblePages(m, pages), { exportedAtMs: 1, timeZone: 'Europe/London', complete: true });
    expect(file.recipes).toHaveLength(1200);
    expect(new Set(file.recipes.map((r) => r.id)).size).toBe(1200);
  });

  it('interruption during clean-up (after retiring) is finished on the next run; a new job never assembles old pages', async () => {
    const pages = new MemStore();
    const s = server(600);
    const { m } = await exportAll(pages, s);
    // Simulate crash right after the retire marker: pages still present.
    await pages.set(MANIFEST_KEY, { ...m, state: 'retired' });
    const m2 = await runExport(deps(pages, s, { newJobId: () => 'job-new' }));
    expect(m2.jobId).toBe('job-new');
    for (const c of m.collections) for (const p of c.pages) expect(pages.m.has(p.key)).toBe(false);
    for (const c of m2.collections) for (const p of c.pages) expect(p.key.startsWith('export:job-new:')).toBe(true);
  });

  it('a legacy checkpoint is never guessed into a complete file: it requires a restart', async () => {
    const pages = new MemStore();
    await pages.set('export', { collection: 6, lastId: null, pages: 6 });
    await pages.set('export:recipes:0', [head('r1', 'v1')]);
    await expect(runExport(deps(pages, server(1)))).rejects.toBeInstanceOf(LegacyCheckpointError);
    const m = await runExport(deps(pages, server(1)), { restart: true });
    expect(m.state).toBe('complete');
    expect(pages.m.has('export:recipes:0')).toBe(false);
  });

  it('pauses within a conservative per-run read budget and resumes where it stopped', async () => {
    const pages = new MemStore();
    const s = server(1600);
    await expect(runExport(deps(pages, s, { readBudget: 1500 }))).rejects.toThrow(/Paused/);
    const partial = (await pages.get<ExportManifest>(MANIFEST_KEY))!;
    expect(partial.state).toBe('running');
    const m = await runExport(deps(pages, s, { readBudget: 1_000_000 }));
    const file = buildAndValidate(await assemblePages(m, pages), { exportedAtMs: 1, timeZone: 'Europe/London', complete: true });
    expect(file.recipes).toHaveLength(1600);
  });

  it('a failed conversion stops the export instead of silently skipping a record', async () => {
    const pages = new MemStore();
    await expect(runExport(deps(pages, server(3), { convert: (c, id, d) => (c === 'recipes' && id === 'r00001' ? null : d) }))).rejects.toThrow(/couldn’t be read/);
  });

  it('assembly addresses only manifest pages (operation count scales with pages, not pages × collections)', async () => {
    const pages = new MemStore();
    const { m } = await exportAll(pages, server(2000, 0));
    pages.ops = 0;
    await assemblePages(m, pages);
    const listed = m.collections.reduce((s, c) => s + c.pages.length, 0);
    expect(pages.ops).toBe(listed);
    expect(EXPORT_PAGE).toBe(500);
  });
});
