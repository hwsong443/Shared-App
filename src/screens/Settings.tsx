import { useEffect, useRef, useState, type ReactNode } from 'react';
import { choiceOf, moveMeal, restoreRecipe, setMeal, setTimeZone, saveRecipe, type MealChoice } from '../data/actions';
import { getDocFromServer } from 'firebase/firestore';
import { toMeal } from '../data/convert';
import { mealId, paths } from '../data/paths';
import { CheckpointError, downloadJson, exportBackup, ImportRunner, JobBusyError, PausedError, type ImportPreview, type ImportReport, type JobProgress } from '../data/backup';
import { ExportIncompleteError, ExportInconsistentError, ExportPausedError, LegacyCheckpointError } from '../domain/exportJob';
import { useStore, useUi } from '../data/context';
import { useLibrary } from '../data/hooks';
import type { JournalEntry } from '../data/journal';
import { BackupError } from '../domain/backup';
import { isValidTimeZone } from '../domain/dates';
import type { RecipeDraft } from '../domain/recipe';
import type { Slot } from '../domain/types';
import { formatBytes, isStale, metricViews, SPARK_LIMITS } from '../domain/usage';
import { getAuthInstance, getConfig, persistenceMode } from '../firebase/app';
import { Dialog, PageTitle, syncLabel } from '../ui/components';
import { IconChevronLeft, IconChevronRight, IconDownload, IconUpload } from '../ui/icons';
import { navigate } from '../ui/router';
import { signOutSafely } from './signOut';

export function Settings({ section }: { section: string | null }) {
  switch (section) {
    case 'usage':
      return <UsagePage />;
    case 'deleted':
      return <DeletedPage />;
    case 'backup':
      return <BackupPage />;
    case 'changes':
      return <ChangesPage />;
    default:
      return <SettingsHome />;
  }
}

function SubPage({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="page settings">
      <header className="page-head">
        <div className="title-with-back">
          <button type="button" className="round-btn small" aria-label="Back to settings" onClick={() => navigate('/settings')}>
            <IconChevronLeft size={20} />
          </button>
          <PageTitle>{title}</PageTitle>
        </div>
      </header>
      {children}
    </div>
  );
}

function LinkRow({ label, detail, to }: { label: string; detail?: string; to: string }) {
  return (
    <li>
      <button type="button" className="link-row" onClick={() => navigate(to)}>
        <span>{label}</span>
        {detail && <span className="muted-text">{detail}</span>}
        <IconChevronRight size={20} />
      </button>
    </li>
  );
}

function SettingsHome() {
  const store = useStore();
  const config = getConfig();
  const { deleted } = useLibrary();
  const sync = store.syncState();
  const attention = store.journal.all().filter((e) => e.status !== 'pending');
  const [confirmOut, setConfirmOut] = useState(false);
  const [tz, setTz] = useState(store.household?.timeZone ?? 'Europe/London');
  const email = getAuthInstance().currentUser?.email ?? '';
  const pending = store.journal.pending().length;
  const zones = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : ['Europe/London'];

  const signOut = () => {
    if (pending || attention.length) setConfirmOut(true);
    else void signOutSafely(store);
  };

  return (
    <div className="page settings" data-testid="settings">
      <header className="page-head">
        <PageTitle>Settings</PageTitle>
      </header>
      <section className="card" aria-labelledby="sync-h">
        <h2 id="sync-h" className="section-title">
          Sync
        </h2>
        <p data-testid="sync-state">
          <strong>{syncLabel(sync.state, sync.pending)}</strong> — {sync.detail}
        </p>
        <p className="muted-text small">
          Offline storage on this phone: {persistenceMode() === 'persistent' ? 'on (trusted device)' : persistenceMode() === 'unavailable' ? 'unavailable in this browser' : 'off'}. The offline copy is not a backup.
        </p>
      </section>
      <ul className="link-list">
        {attention.length > 0 && <LinkRow label="Changes needing review" detail={`${attention.length}`} to="/settings/changes" />}
        <LinkRow label="Storage & Usage" to="/settings/usage" />
        <LinkRow label="Recently Deleted" detail={deleted.length ? `${deleted.length}` : undefined} to="/settings/deleted" />
        <LinkRow label="Backup & Restore" to="/settings/backup" />
      </ul>
      <section className="card" aria-labelledby="hh-h">
        <h2 id="hh-h" className="section-title">
          Household
        </h2>
        <label className="field">
          <span>Time zone for dates</span>
          <select value={tz} onChange={(e) => setTz(e.target.value)}>
            {zones.map((z) => (
              <option key={z}>{z}</option>
            ))}
          </select>
        </label>
        {tz !== store.household?.timeZone && (
          <button type="button" className="pill-btn primary small" disabled={!isValidTimeZone(tz)} onClick={() => setTimeZone(store, tz)}>
            Use {tz} for both phones
          </button>
        )}
      </section>
      <section className="card" aria-labelledby="acct-h">
        <h2 id="acct-h" className="section-title">
          Account
        </h2>
        <p>
          Signed in as <strong>{email}</strong>
        </p>
        <button type="button" className="pill-btn outline" onClick={signOut} data-testid="sign-out">
          Sign out
        </button>
      </section>
      <p className="muted-text small">
        {config.appName} · {config.mode === 'demo' ? 'Demo (local emulators)' : 'Private household'} · build {__BUILD_ID__}
      </p>
      <Dialog
        open={confirmOut}
        onClose={() => setConfirmOut(false)}
        title="Sign out with unsynced changes?"
        actions={
          <>
            <button type="button" className="pill-btn primary" onClick={() => setConfirmOut(false)}>
              Stay signed in
            </button>
            <button type="button" className="text-btn danger" onClick={() => void signOutSafely(store)}>
              Sign out and discard
            </button>
          </>
        }
      >
        <p>
          {pending > 0 && `${pending} change${pending > 1 ? 's haven’t' : ' hasn’t'} reached the server yet. `}
          {attention.length > 0 && `${attention.length} change${attention.length > 1 ? 's need' : ' needs'} review. `}
          Signing out clears this phone’s offline data, so they would be lost. Reconnect and wait for “Synced” first.
        </p>
      </Dialog>
    </div>
  );
}

function ChangesPage() {
  const store = useStore();
  const { showToast } = useUi();
  const entries = store.journal.all().filter((e) => e.status !== 'pending');
  const pending = store.journal.pending();
  const copyRecipe = (e: JournalEntry) => {
    const r = e.recovery as { draft?: RecipeDraft } | undefined;
    if (!r?.draft) return;
    const res = saveRecipe(store, { ...r.draft, name: `${r.draft.name} (copy)` }, null);
    store.discard(e.id);
    navigate(`/recipes/${res.recipeId}`);
  };
  return (
    <SubPage title="Changes needing review">
      {entries.length === 0 && <p>Nothing needs your attention.</p>}
      <ul className="change-list">
        {entries.map((e) => (
          <li key={e.id} className="card" data-testid="change-entry">
            <p>
              <strong>{e.label}</strong> — {e.status === 'conflict' ? 'Conflict' : e.status === 'uncertain' ? 'Couldn’t confirm' : e.status === 'exhausted' ? 'Waiting for quota' : 'Sync failed'}
            </p>
            {e.error && <p className="muted-text">{e.error}</p>}
            <div className="button-row">
              <button type="button" className="pill-btn outline small" onClick={() => store.discard(e.id)}>
                {e.status === 'conflict' || e.status === 'uncertain' ? 'Keep current' : 'Discard'}
              </button>
              {e.status === 'conflict' && e.kind === 'meal' && <MealConflictReview entry={e} onDone={(msg) => showToast(msg)} />}
              {e.status === 'conflict' && e.kind === 'recipe' && (e.recovery as { draft?: unknown } | undefined)?.draft !== undefined && (
                <>
                  <button
                    type="button"
                    className="pill-btn soft small"
                    onClick={() => navigate(`/recipes/${String((e.recovery as { recipeId: string }).recipeId)}/edit?recover=${e.id}`)}
                  >
                    Review and reapply
                  </button>
                  <button type="button" className="pill-btn soft small" onClick={() => copyRecipe(e)}>
                    Save as a copy
                  </button>
                </>
              )}
              {(e.status === 'failed' || e.status === 'exhausted') && (
                <button type="button" className="pill-btn primary small" onClick={() => store.retry(e.id)}>
                  Retry
                </button>
              )}
              {e.status === 'uncertain' && (
                <button type="button" className="pill-btn soft small" onClick={() => store.retry(e.id)} data-testid="apply-again">
                  Apply mine again
                </button>
              )}
            </div>
          </li>
        ))}
      </ul>
      {pending.length > 0 && (
        <section className="card">
          <h2 className="section-title">Waiting to sync ({pending.length})</h2>
          <ul className="plain-list">
            {pending.map((e) => (
              <li key={e.id}>{e.label}</li>
            ))}
          </ul>
        </section>
      )}
    </SubPage>
  );
}

type CellSnap = { dateKey: string; slot: Slot; choice: MealChoice | null; changeId: string | null };
type MealRecovery =
  | { type: 'set'; dateKey: string; slot: Slot; choice: MealChoice | null }
  | { type: 'move'; source: CellSnap; dest: CellSnap; choice: MealChoice; produced?: Record<string, string> }
  | { type: 'undo' }
  | { type?: undefined; dateKey?: string; slot?: Slot; choice?: MealChoice | null };

const sameChoice = (a: MealChoice | null, b: MealChoice | null) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Explicit review of a rejected meal change. Fetches the current cells from the server; reapplies
 * only a still-valid change, and a move only as one atomic move (never a lone destination write).
 */
function MealConflictReview({ entry, onDone }: { entry: JournalEntry; onDone: (msg: string) => void }) {
  const store = useStore();
  const r = (entry.recovery ?? {}) as MealRecovery;
  const [state, setState] = useState<{ kind: 'idle' } | { kind: 'checking' } | { kind: 'valid'; apply: () => void; text: string } | { kind: 'invalid'; text: string }>({ kind: 'idle' });
  const fetchCell = async (c: { dateKey: string; slot: Slot }) => {
    const snap = await getDocFromServer(paths.meal(store.db, mealId(c.dateKey, c.slot)));
    const m = snap.exists() ? toMeal(snap.id, snap.data()) : null;
    return { changeId: m?.changeId ?? null, choice: choiceOf(m ?? undefined) };
  };
  const review = async () => {
    setState({ kind: 'checking' });
    try {
      if (r.type === 'move') {
        const [src, dst] = await Promise.all([fetchCell(r.source), fetchCell(r.dest)]);
        if (src.changeId === r.source.changeId && sameChoice(src.choice, r.choice) && dst.changeId === r.dest.changeId) {
          setState({
            kind: 'valid',
            text: 'Both slots are unchanged since you tried. You can move the meal now.',
            apply: () => {
              moveMeal(store, { id: mealId(r.source.dateKey, r.source.slot), dateKey: r.source.dateKey, slot: r.source.slot, recipeId: r.choice.recipeId, versionId: r.choice.versionId, servings: r.choice.servings, changeId: src.changeId!, updatedBy: '', updatedAtMs: null }, { dateKey: r.dest.dateKey, slot: r.dest.slot, changeId: dst.changeId, choice: dst.choice });
              store.discard(entry.id);
              onDone('Moved the meal.');
            },
          });
        } else {
          setState({ kind: 'invalid', text: `The meal wasn’t moved: ${src.changeId !== r.source.changeId ? `${r.source.dateKey} ${r.source.slot}` : `${r.dest.dateKey} ${r.dest.slot}`} has changed since. Plan it again if you still want to.` });
        }
      } else if (r.type === 'set' || (r.type === undefined && r.dateKey && r.slot && r.choice !== undefined && !entry.label.startsWith('Move'))) {
        const cell = { dateKey: r.dateKey!, slot: r.slot! };
        const cur = await fetchCell(cell);
        setState({
          kind: 'valid',
          text: `Currently: ${cur.choice ? (store.heads.get(cur.choice.recipeId)?.name ?? 'a meal') + `, ${cur.choice.servings} servings` : 'empty'}. Reapplying replaces that.`,
          apply: () => {
            setMeal(store, cell.dateKey, cell.slot, r.choice ?? null, 'Reapply change', cur.changeId);
            store.discard(entry.id);
            onDone('Reapplied your change on top of the latest version.');
          },
        });
      } else {
        setState({ kind: 'invalid', text: 'This change can’t be safely reapplied (it was an Undo, or an older record without enough detail). Nothing was changed.' });
      }
    } catch {
      setState({ kind: 'invalid', text: 'Couldn’t check the current plan. Reconnect and try again.' });
    }
  };
  if (state.kind === 'idle' || state.kind === 'checking')
    return (
      <button type="button" className="pill-btn primary small" disabled={state.kind === 'checking' || store.isOffline()} onClick={() => void review()}>
        {state.kind === 'checking' ? 'Checking…' : 'Review'}
      </button>
    );
  return (
    <div className="review-box">
      <p className="muted-text" role="status">
        {state.text}
      </p>
      {state.kind === 'valid' && (
        <button type="button" className="pill-btn primary small" onClick={state.apply}>
          {r.type === 'move' ? 'Move again' : 'Reapply mine'}
        </button>
      )}
    </div>
  );
}

function DeletedPage() {
  const store = useStore();
  const { deleted } = useLibrary();
  const { showToast } = useUi();
  return (
    <SubPage title="Recently Deleted">
      <p className="muted-text">Deleted recipes stay here until you restore them. Meals already planned keep working.</p>
      {deleted.length === 0 ? (
        <p>No deleted recipes.</p>
      ) : (
        <ul className="recipe-list">
          {deleted.map((h) => (
            <li key={h.id} className="recipe-row" data-testid="deleted-row">
              <span className="recipe-row-link">
                <span className="recipe-name">{h.name}</span>
                <span className="meta">Deleted {h.deletedAtMs ? new Date(h.deletedAtMs).toLocaleDateString('en-GB') : ''}</span>
              </span>
              <button
                type="button"
                className="pill-btn soft small"
                onClick={() => {
                  const undo = restoreRecipe(store, h);
                  showToast(`Restored ${h.name}`, undo);
                }}
              >
                Restore
              </button>
            </li>
          ))}
        </ul>
      )}
    </SubPage>
  );
}

function UsagePage() {
  const store = useStore();
  const [estimate, setEstimate] = useState<{ usage?: number; quota?: number } | null>(null);
  useEffect(() => {
    navigator.storage?.estimate?.().then(setEstimate, () => setEstimate(null));
  }, []);
  const s = store.usage;
  const views = metricViews(s);
  const lu = store.localUsage();
  const stale = isStale(s, Date.now());
  return (
    <SubPage title="Storage & Usage">
      <section className="card" aria-labelledby="proj-h" data-testid="project-usage">
        <h2 id="proj-h" className="section-title">
          Whole project (both phones)
        </h2>
        {store.usageStatus === 'missing' && (
          <p>
            <strong>Not configured.</strong> The optional usage reporter hasn’t published a summary. See the README section “Usage reporter”. Meanwhile, check Firebase console › Usage and set budget alerts.
          </p>
        )}
        {store.usageStatus === 'unavailable' && <p><strong>Unavailable.</strong> The usage summary couldn’t be read.</p>}
        {store.usageStatus === 'loading' && <p>Checking…</p>}
        {s && (
          <>
            <p className="muted-text small">
              Last checked {new Date(s.checkedAtMs).toLocaleString('en-GB')} via {s.source}
              {stale && ' — this may be out of date'}. Quota day {s.quotaDay} (resets midnight Pacific time). Metrics can lag and may differ from billing.
            </p>
            <table className="usage-table">
              <tbody>
                {views.map((v) => (
                  <tr key={v.label} className={`lvl-${v.level}`}>
                    <th scope="row">{v.label}</th>
                    <td>
                      {v.used == null ? (
                        'Unavailable'
                      ) : (
                        <>
                          {v.label.includes('data') || v.label.includes('transfer') ? formatBytes(v.used) : v.used.toLocaleString('en-GB')} of{' '}
                          {v.label.includes('data') || v.label.includes('transfer') ? formatBytes(v.limit) : v.limit.toLocaleString('en-GB')}
                        </>
                      )}
                    </td>
                    <td>{v.level === 'unavailable' ? '' : v.level === 'normal' ? 'OK' : v.level === 'info' ? 'Over 70%' : v.level === 'warning' ? 'Over 85%' : v.level === 'critical' ? 'Over 95%' : 'Used up'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {s.notes.map((n) => (
              <p key={n} className="muted-text small">
                {n}
              </p>
            ))}
          </>
        )}
        <p className="muted-text small">
          Spark reference limits to verify before release: {SPARK_LIMITS.readsPerDay.toLocaleString('en-GB')} reads, {SPARK_LIMITS.writesPerDay.toLocaleString('en-GB')} writes and{' '}
          {SPARK_LIMITS.deletesPerDay.toLocaleString('en-GB')} deletes a day; 1 GiB stored; 10 GiB outbound a month. Hosting has separate limits. Not every quota is observable here.
        </p>
      </section>
      <section className="card" aria-labelledby="local-h" data-testid="local-usage">
        <h2 id="local-h" className="section-title">
          This phone only (estimates)
        </h2>
        <dl className="kv">
          <dt>Documents read from the server today</dt>
          <dd>≈ {lu.reads.toLocaleString('en-GB')}</dd>
          <dt>Documents written today</dt>
          <dd>≈ {lu.writes.toLocaleString('en-GB')}</dd>
          <dt>Changes waiting to sync</dt>
          <dd>{store.journal.pending().length}</dd>
          <dt>Browser storage used by this site</dt>
          <dd>{estimate?.usage != null ? `${formatBytes(estimate.usage)}${estimate.quota ? ` of ${formatBytes(estimate.quota)} available` : ''}` : 'Not reported by this browser'}</dd>
          <dt>Offline cache target</dt>
          <dd>About 128 MiB (a soft limit, not reserved)</dd>
        </dl>
        <p className="muted-text small">These count only this phone’s activity and don’t include rule lookups or the other phone, so they understate project totals.</p>
      </section>
    </SubPage>
  );
}

function BackupPage() {
  const store = useStore();
  const [progress, setProgress] = useState<JobProgress | null>(null);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error' | 'paused'; text: string } | null>(null);
  const [runner, setRunner] = useState<ImportRunner | null>(null);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const offline = store.isOffline();

  const [legacy, setLegacy] = useState(false);
  const [report, setReport] = useState<ImportReport | null>(null);
  const [writing, setWriting] = useState(false);
  const kindOf = (e: unknown): 'paused' | 'error' => (e instanceof PausedError || e instanceof ExportPausedError ? 'paused' : 'error');

  const doExport = async (source: 'server' | 'cache', restart = false) => {
    setBusy(true);
    setMessage(null);
    setLegacy(false);
    try {
      const { file, finish } = await exportBackup(store, source, setProgress, { restart });
      const stamp = new Date().toISOString().slice(0, 10);
      // The file passed the import validation before we get here; hand it to the browser, then retire the job.
      downloadJson(`meal-planner-backup-${stamp}${source === 'cache' ? '-partial' : ''}.json`, file);
      await finish();
      setMessage({ kind: 'ok', text: source === 'cache' ? 'Downloaded a PARTIAL backup of the data saved on this phone. It may be missing records.' : 'Backup downloaded. Keep it somewhere private — it contains your household’s plans.' });
    } catch (e) {
      if (e instanceof LegacyCheckpointError) setLegacy(true);
      const restartable = e instanceof ExportIncompleteError || e instanceof ExportInconsistentError;
      if (restartable) setLegacy(true);
      setMessage({ kind: e instanceof JobBusyError ? 'error' : kindOf(e), text: (e as Error).message });
    } finally {
      setBusy(false);
      setProgress(null);
    }
  };

  const onFile = async (file: File) => {
    setMessage(null);
    setReport(null);
    setPreview(null);
    try {
      if (file.size > 200 * 1024 * 1024) throw new BackupError('This file is too large.');
      const text = await file.text();
      const r = ImportRunner.create(store, text);
      setRunner(r);
      await scan(r);
    } catch (e) {
      setRunner(null);
      setMessage({ kind: 'error', text: e instanceof BackupError ? `This backup can’t be used: ${e.message}` : (e as Error).message });
    }
  };

  const scan = async (r: ImportRunner) => {
    setBusy(true);
    setMessage(null);
    try {
      setPreview(await r.scan(setProgress));
    } catch (e) {
      setMessage({ kind: e instanceof PausedError ? 'paused' : 'error', text: (e as Error).message });
    } finally {
      setBusy(false);
      setProgress(null);
    }
  };

  const write = async () => {
    if (!runner || runner.busy) return;
    setBusy(true);
    setMessage(null);
    setWriting(true);
    try {
      const r = await runner.write(setProgress);
      setReport(r);
      setMessage({
        kind: r.cancelled ? 'paused' : 'ok',
        text: r.cancelled
          ? `Restore stopped. ${r.added} record${r.added === 1 ? ' was' : 's were'} added before stopping; you can resume.`
          : `Restore finished: ${r.added} added, ${r.skipped} already present, ${r.conflicts.length} kept as they are.`,
      });
      if (!r.cancelled) {
        setPreview(null);
        setRunner(null);
      }
    } catch (e) {
      setMessage({ kind: e instanceof CheckpointError ? 'error' : kindOf(e), text: (e as Error).message });
    } finally {
      setBusy(false);
      setWriting(false);
      setProgress(null);
    }
  };

  return (
    <SubPage title="Backup & Restore">
      <section className="card">
        <h2 className="section-title">Download a backup</h2>
        <p>A portable JSON file with every shared recipe version, favourite, deleted recipe, plan, manual item, purchase, adjustment and exclusion. It never includes logins, passwords or this phone’s settings.</p>
        <div className="button-row">
          <button type="button" className="pill-btn primary" disabled={busy || offline} onClick={() => void doExport('server')} data-testid="export">
            <IconDownload size={20} /> Download backup
          </button>
          {offline && (
            <button type="button" className="pill-btn soft" disabled={busy} onClick={() => void doExport('cache')}>
              Download partial (offline) copy
            </button>
          )}
        </div>
        {offline && <p className="muted-text small">A complete backup needs a connection.</p>}
        {message?.kind === 'paused' && !runner && !legacy && (
          <button type="button" className="pill-btn soft" disabled={busy || offline} onClick={() => void doExport('server')} data-testid="export-resume">
            Resume download
          </button>
        )}
        {(legacy || (message?.kind === 'paused' && !runner)) && (
          <button type="button" className="text-btn" disabled={busy || offline} onClick={() => void doExport('server', true)} data-testid="export-restart">
            Start the download again from the beginning
          </button>
        )}
      </section>
      <section className="card">
        <h2 className="section-title">Restore from a backup</h2>
        <p>Restoring only adds what’s missing. Existing records are never overwritten, and importing the same file twice won’t create duplicates.</p>
        <input
          ref={fileRef}
          type="file"
          accept="application/json,.json"
          className="visually-hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void onFile(f);
            e.target.value = '';
          }}
          data-testid="import-file"
        />
        <button type="button" className="pill-btn outline" disabled={busy || offline} onClick={() => fileRef.current?.click()}>
          <IconUpload size={20} /> Choose backup file
        </button>
        {offline && <p className="muted-text small">Restoring needs a connection.</p>}
        {preview && (
          <div className="import-preview" data-testid="import-preview">
            <h3>Preview</h3>
            {!preview.complete && <p className="notice notice-warn">This file is marked as a partial backup.</p>}
            <p>
              <strong>{preview.add}</strong> to add · <strong>{preview.skip}</strong> already present · <strong>{preview.conflicts.length}</strong> conflicts (kept as they are)
            </p>
            {preview.conflicts.length > 0 && (
              <details>
                <summary>Show conflicts</summary>
                <ul className="plain-list">
                  {preview.conflicts.slice(0, 50).map((c) => (
                    <li key={`${c.collection}/${c.id}`}>
                      {c.collection} {c.id}: {c.reason}
                    </li>
                  ))}
                </ul>
              </details>
            )}
            <div className="button-row">
              {writing ? (
                <button type="button" className="text-btn" onClick={() => void runner?.cancel()} data-testid="cancel-import">
                  Stop after this step
                </button>
              ) : (
                <button type="button" className="text-btn" disabled={busy} onClick={() => (void runner?.discard(), setPreview(null), setRunner(null))}>
                  Cancel
                </button>
              )}
              <button type="button" className="pill-btn primary" disabled={busy || offline || preview.add === 0} onClick={() => void write()} data-testid="confirm-import">
                Import {preview.add} record{preview.add === 1 ? '' : 's'}
              </button>
            </div>
          </div>
        )}
        {message && message.kind !== 'ok' && runner && (
          <button type="button" className="pill-btn soft" disabled={busy || offline} onClick={() => void (preview ? write() : scan(runner))} data-testid="import-resume">
            Resume
          </button>
        )}
        {report && report.conflicts.length > 0 && (
          <details data-testid="import-report">
            <summary>{report.conflicts.length} record{report.conflicts.length === 1 ? '' : 's'} kept as they are</summary>
            <ul className="plain-list">
              {report.conflicts.slice(0, 100).map((c) => (
                <li key={`${c.collection}/${c.id}`}>
                  {c.collection} {c.id}: {c.reason}
                </li>
              ))}
            </ul>
          </details>
        )}
      </section>
      {progress && (
        <p role="status" className="notice">
          {progress.phase}: {progress.done.toLocaleString('en-GB')}
          {progress.total ? ` of ${progress.total.toLocaleString('en-GB')}` : ''}
        </p>
      )}
      {message && (
        <p role={message.kind === 'error' ? 'alert' : 'status'} className={`notice${message.kind === 'error' ? ' notice-warn' : ''}`} data-testid="backup-message">
          {message.text}
        </p>
      )}
    </SubPage>
  );
}

