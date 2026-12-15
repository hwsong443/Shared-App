import { useEffect, useRef, useState, type ReactNode } from 'react';
import { restoreRecipe, setMeal, setTimeZone, saveRecipe, type MealChoice } from '../data/actions';
import { clearExportCheckpoint, downloadJson, exportBackup, ImportRunner, PausedError, type ImportPreview, type JobProgress } from '../data/backup';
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
  const reapplyMeal = (e: JournalEntry) => {
    const r = e.recovery as { dateKey: string; slot: Slot; choice: MealChoice | null } | undefined;
    if (!r) return;
    store.discard(e.id);
    setMeal(store, r.dateKey, r.slot, r.choice, 'Reapply change');
    showToast('Reapplied your change on top of the latest version');
  };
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
              <strong>{e.label}</strong> — {e.status === 'conflict' ? 'Conflict' : e.status === 'exhausted' ? 'Waiting for quota' : 'Sync failed'}
            </p>
            {e.error && <p className="muted-text">{e.error}</p>}
            <div className="button-row">
              <button type="button" className="pill-btn outline small" onClick={() => store.discard(e.id)}>
                {e.status === 'conflict' ? 'Keep current' : 'Discard'}
              </button>
              {e.status === 'conflict' && e.kind === 'meal' && (
                <button type="button" className="pill-btn primary small" onClick={() => reapplyMeal(e)}>
                  Reapply mine
                </button>
              )}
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

  const doExport = async (source: 'server' | 'cache') => {
    setBusy(true);
    setMessage(null);
    try {
      const data = await exportBackup(store, source, setProgress);
      const stamp = new Date().toISOString().slice(0, 10);
      downloadJson(`meal-planner-backup-${stamp}${source === 'cache' ? '-partial' : ''}.json`, data);
      setMessage({ kind: 'ok', text: source === 'cache' ? 'Downloaded a PARTIAL backup of the data saved on this phone. It may be missing records.' : 'Backup downloaded. Keep it somewhere private — it contains your household’s plans.' });
    } catch (e) {
      setMessage({ kind: e instanceof PausedError ? 'paused' : 'error', text: (e as Error).message });
    } finally {
      setBusy(false);
      setProgress(null);
    }
  };

  const onFile = async (file: File) => {
    setMessage(null);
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
    if (!runner) return;
    setBusy(true);
    try {
      const n = await runner.write(setProgress);
      setMessage({ kind: 'ok', text: `Imported ${n} record${n === 1 ? '' : 's'}.` });
      setPreview(null);
      setRunner(null);
    } catch (e) {
      setMessage({ kind: e instanceof PausedError ? 'paused' : 'error', text: (e as Error).message });
    } finally {
      setBusy(false);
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
        {message?.kind === 'paused' && !runner && (
          <button type="button" className="text-btn" onClick={() => void clearExportCheckpoint(store).then(() => setMessage(null))}>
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
              <button type="button" className="text-btn" onClick={() => (void runner?.cancel(), setPreview(null), setRunner(null))}>
                Cancel
              </button>
              <button type="button" className="pill-btn primary" disabled={busy || preview.add === 0} onClick={() => void write()} data-testid="confirm-import">
                Import {preview.add} record{preview.add === 1 ? '' : 's'}
              </button>
            </div>
          </div>
        )}
        {message?.kind === 'paused' && runner && (
          <button type="button" className="pill-btn soft" onClick={() => void (preview ? write() : scan(runner))}>
            Resume
          </button>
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

