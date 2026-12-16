import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { saveRecipe } from '../data/actions';
import { useStore, useUi } from '../data/context';
import { local, userKey } from '../data/localStore';
import { draftFromVersion, draftsEqual, emptyDraft, hasErrors, moveItem, newId, validateDraft, type DraftErrors, type RecipeDraft } from '../domain/recipe';
import type { IngredientRow, RecipeHead } from '../domain/types';
import { EDITOR_UNITS, unitLabel } from '../domain/units';
import { NeutralLines } from '../ui/Art';
import { Dialog, Meta, PageTitle, Stepper } from '../ui/components';
import { markDirty } from '../ui/dirty';
import { IconCheck, IconChevronDown, IconChevronUp, IconGrip, IconMinusCircle, IconPencil, IconPlus } from '../ui/icons';
import { useLayout } from '../ui/layout';
import { addNavigationGuard, addPopObserver, navigate, useLocation } from '../ui/router';

interface StoredDraft {
  draft: RecipeDraft;
  baseChangeId: string | null;
  savedAtMs: number;
}

const TEXT_UNIT = '__text__';

export function RecipeEditor({ recipeId }: { recipeId: string | null }) {
  const store = useStore();
  const layout = useLayout();
  const { query } = useLocation();
  const recoverId = query.get('recover');
  const head: RecipeHead | undefined = recipeId ? store.heads.get(recipeId) : undefined;
  const draftKey = userKey(store.uid, `draft:${recipeId ?? 'new'}`);
  const currentVersion = head ? store.versions.get(head.currentVersionId) : undefined;

  useEffect(() => {
    if (head) void store.ensureVersion(head.currentVersionId);
  }, [store, head]);

  // Source of truth for "clean": the saved version (or an empty draft).
  const source = useMemo<RecipeDraft | null>(() => (recipeId ? (currentVersion ? draftFromVersion(currentVersion) : null) : emptyDraft()), [recipeId, currentVersion]);

  const [state, setState] = useState<{ draft: RecipeDraft; base: string | null; restored: boolean } | null>(null);

  // Initialise once the source is available: recovery entry > stored draft > saved version.
  useEffect(() => {
    if (state || !source) return;
    if (recoverId) {
      const entry = store.journal.get(recoverId);
      const rec = entry?.recovery as { draft?: RecipeDraft } | undefined;
      if (rec?.draft) {
        setState({ draft: rec.draft, base: head?.changeId ?? null, restored: true });
        return;
      }
    }
    const stored = local.getJSON<StoredDraft | null>(draftKey, null);
    if (stored && !draftsEqual(stored.draft, source)) setState({ draft: stored.draft, base: stored.baseChangeId, restored: true });
    else setState({ draft: source, base: head?.changeId ?? null, restored: false });
  }, [source, state, draftKey, head, recoverId, store.journal]);

  if (!state || !source) {
    return (
      <div className="page">
        <p className="muted-text" role="status">
          {recipeId && !head && store.libraryReady ? 'Recipe not found.' : 'Loading…'}
        </p>
      </div>
    );
  }
  return <EditorForm key={recipeId ?? 'new'} initial={state} source={source} head={head} draftKey={draftKey} layout={layout} recoverId={recoverId} />;
}

function EditorForm({
  initial,
  source,
  head,
  draftKey,
  layout,
  recoverId,
}: {
  initial: { draft: RecipeDraft; base: string | null; restored: boolean };
  source: RecipeDraft;
  head: RecipeHead | undefined;
  draftKey: string;
  layout: ReturnType<typeof useLayout>;
  recoverId: string | null;
}) {
  const store = useStore();
  const [draft, setDraft] = useState<RecipeDraft>(initial.draft);
  const [base] = useState<string | null>(initial.base);
  const [restored, setRestored] = useState(initial.restored);
  const [errors, setErrors] = useState<DraftErrors>({});
  const [tab, setTab] = useState<'ingredients' | 'method'>(() => (sessionStorage.getItem('mp:editorTab') as 'method' | null) ?? 'ingredients');
  const [fieldsOpen, setFieldsOpen] = useState(false);
  const [confirmLeave, setConfirmLeave] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [reorderIng, setReorderIng] = useState(false);
  const saving = useRef(false);
  const formId = useId();
  const dirty = !draftsEqual(draft, source);
  const isNew = !head;

  useEffect(() => {
    try {
      sessionStorage.setItem('mp:editorTab', tab);
    } catch {
      /* ignore */
    }
  }, [tab]);

  // Durable recovery draft: survives reloads, rotation, app switching and browser Back.
  // `latest` always holds the newest values, so a flush never writes a stale closure; `finished`
  // is set by save/discard so a delayed or unmount flush can't resurrect a draft afterwards.
  const latest = useRef({ draft, dirty, base });
  latest.current = { draft, dirty, base };
  const finished = useRef(false);
  const flush = useCallback(() => {
    if (finished.current) return;
    const { draft: d, dirty: isDirty, base: b } = latest.current;
    try {
      if (isDirty) local.setJSON(draftKey, { draft: d, baseChangeId: b, savedAtMs: Date.now() } satisfies StoredDraft);
      else local.remove(draftKey);
    } catch {
      /* storage unavailable: the in-memory draft and the leave prompt still protect it */
    }
  }, [draftKey]);
  useEffect(() => {
    markDirty(draftKey, dirty);
    const t = setTimeout(flush, 300);
    return () => clearTimeout(t);
  }, [draft, dirty, draftKey, base, flush]);
  useEffect(
    () => () => {
      flush(); // leaving within the 300 ms delay (Back, swipe-back, route change) keeps the latest text
      markDirty(draftKey, false);
    },
    [draftKey, flush],
  );

  // Warn before leaving with unsaved changes (in-app navigation + tab close). Browser Back/Forward
  // and iOS swipe-back can't be vetoed reliably, so those keep a recoverable draft and offer a way back.
  const { showToast } = useUi();
  const editorPath = useRef(location.pathname + location.search);
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  useEffect(() => {
    const off = addNavigationGuard((to) => {
      if (!dirtyRef.current || saving.current) return true;
      setConfirmLeave(to);
      return false;
    });
    const onUnload = (e: BeforeUnloadEvent) => {
      flush();
      if (dirtyRef.current && !saving.current) e.preventDefault();
    };
    const onHide = () => {
      if (document.visibilityState === 'hidden') flush();
    };
    const onPop = () => {
      if (!dirtyRef.current || saving.current || finished.current) return;
      flush();
      const back = editorPath.current;
      showToast('Your unsaved recipe changes were kept as a draft.', undefined, { label: 'Return to draft', run: () => navigate(back) });
    };
    window.addEventListener('beforeunload', onUnload);
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', onHide);
    const offPop = addPopObserver(onPop); // runs before the router re-renders and unmounts the editor
    return () => {
      off();
      window.removeEventListener('beforeunload', onUnload);
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', onHide);
      offPop();
    };
  }, [flush, showToast]);

  const update = useCallback((fn: (d: RecipeDraft) => RecipeDraft) => setDraft((d) => fn(d)), []);
  const setRow = (id: string, patch: Partial<IngredientRow>) => update((d) => ({ ...d, ingredients: d.ingredients.map((r) => (r.id === id ? { ...r, ...patch } : r)) }));

  const discard = (to: string) => {
    finished.current = true;
    local.remove(draftKey);
    markDirty(draftKey, false);
    saving.current = true;
    navigate(to, { force: true });
  };

  const doSave = (mode: 'normal' | 'copy' | 'overwrite') => {
    if (saving.current) return; // no double submit
    const e = validateDraft(draft);
    setErrors(e);
    if (hasErrors(e)) {
      if (e.ingredients || e.rows) setTab('ingredients');
      else if (e.steps || e.stepRows) setTab('method');
      setFieldsOpen(true);
      requestAnimationFrame(() => document.querySelector<HTMLElement>('[aria-invalid="true"], .form-error')?.focus());
      return;
    }
    const current = head ? store.heads.get(head.id) : undefined;
    if (mode === 'normal' && current && current.changeId !== base) {
      setConflict(true);
      return;
    }
    saving.current = true;
    finished.current = true;
    const baseHead = mode === 'copy' || !current ? null : current;
    const res = saveRecipe(store, draft, baseHead, { asCopy: mode === 'copy' });
    if (recoverId) store.discard(recoverId);
    local.remove(draftKey);
    markDirty(draftKey, false);
    navigate(`/recipes/${res.recipeId}`, { replace: true, force: true });
  };

  const cancel = () => {
    const to = head ? `/recipes/${head.id}` : '/recipes';
    if (dirty) setConfirmLeave(to);
    else discard(to);
  };

  const expanded = layout === 'tablet' || layout === 'split';
  const sideBySide = layout === 'landscape';
  const compactSummary = layout === 'folded' && tab === 'method' && !fieldsOpen;
  const saveOnTop = layout === 'landscape' || layout === 'tablet' || layout === 'split';
  const usedIngredients = draft.ingredients.filter((r) => r.name.trim()).length;
  const usedSteps = draft.steps.filter((s) => s.text.trim()).length;

  const saveButton = (
    <button type="submit" form={formId} className="pill-btn primary save-btn" data-testid="save-recipe">
      <IconCheck size={20} /> Save recipe
    </button>
  );

  const basics = compactSummary ? (
    <div className="editor-summary">
      <NeutralLines />
      <div>
        <p className="editor-summary-name">{draft.name || 'Untitled recipe'}</p>
        <Meta minutes={Number(draft.minutes) || 0} servings={draft.servings} />
      </div>
      <button type="button" className="round-btn ghost" aria-label="Edit name, servings and time" onClick={() => setFieldsOpen(true)}>
        <IconPencil size={18} />
      </button>
    </div>
  ) : (
    <div className={`editor-basics${expanded ? ' inline' : ''}`}>
      <label className="field">
        <span>Recipe name</span>
        <input
          value={draft.name}
          onChange={(e) => update((d) => ({ ...d, name: e.target.value }))}
          aria-invalid={!!errors.name}
          aria-describedby={errors.name ? 'err-name' : undefined}
          maxLength={400}
          autoComplete="off"
        />
        {errors.name && (
          <span className="form-error" id="err-name" tabIndex={-1}>
            {errors.name}
          </span>
        )}
      </label>
      <div className="field-row">
        <div className="field">
          <span id="servings-label">Servings</span>
          <Stepper value={draft.servings} onChange={(v) => update((d) => ({ ...d, servings: v }))} label="Servings" />
          {errors.servings && <span className="form-error">{errors.servings}</span>}
        </div>
        <label className="field">
          <span>Total time</span>
          <span className="suffix-input">
            <input inputMode="numeric" pattern="[0-9]*" value={draft.minutes} onChange={(e) => update((d) => ({ ...d, minutes: e.target.value.replace(/[^\d]/g, '') }))} aria-invalid={!!errors.minutes} aria-describedby="min-suffix" />
            <span id="min-suffix" aria-label="minutes">
              min
            </span>
          </span>
          {errors.minutes && <span className="form-error">{errors.minutes}</span>}
        </label>
      </div>
    </div>
  );

  const ingredients = (
    <section className="editor-section" aria-labelledby={`${formId}-ing`} data-testid="editor-ingredients">
      {expanded && (
        <div className="section-head">
          <h2 className="section-title" id={`${formId}-ing`}>
            Ingredients <span className="count-badge">{usedIngredients}</span>
          </h2>
          {layout === 'tablet' && <AddButton label="Add ingredient" onClick={() => addIngredient()} />}
        </div>
      )}
      {!expanded && (
        <h2 className="visually-hidden" id={`${formId}-ing`}>
          Ingredients
        </h2>
      )}
      <div className="ing-toolbar">
        {!reorderIng && (
          <div className="ing-head" aria-hidden="true">
            <span>Ingredient</span>
            <span>Qty</span>
            <span>Unit</span>
          </div>
        )}
      </div>
      {errors.ingredients && (
        <p className="form-error" tabIndex={-1}>
          {errors.ingredients}
        </p>
      )}
      <ReorderList
        items={draft.ingredients}
        reorderMode={reorderIng}
        onMove={(from, to) => update((d) => ({ ...d, ingredients: moveItem(d.ingredients, from, to) }))}
        itemLabel={(r, i) => r.name || `ingredient ${i + 1}`}
        render={(r, i) => (
          <div className="ing-row" data-testid="ing-row">
            <input className="ing-name" aria-label={`Ingredient ${i + 1} name`} value={r.name} onChange={(e) => setRow(r.id, { name: e.target.value })} aria-invalid={!!errors.rows?.[r.id]} />
            {r.text !== null ? (
              <input className="ing-text" aria-label={`Ingredient ${i + 1} amount description`} placeholder="to taste" value={r.text} onChange={(e) => setRow(r.id, { text: e.target.value })} />
            ) : (
              <input className="ing-qty" aria-label={`Ingredient ${i + 1} quantity`} inputMode="decimal" value={r.qty ?? ''} onChange={(e) => setRow(r.id, { qty: e.target.value })} aria-invalid={!!errors.rows?.[r.id]} />
            )}
            <span className="select-wrap">
              <select
                aria-label={`Ingredient ${i + 1} unit`}
                value={r.text !== null ? TEXT_UNIT : r.unit}
                onChange={(e) => {
                  const v = e.target.value;
                  if (v === TEXT_UNIT) setRow(r.id, { text: r.text ?? 'to taste', qty: null, unit: '' });
                  else setRow(r.id, { unit: v, text: null, qty: r.qty ?? '' });
                }}
              >
                {EDITOR_UNITS.map((u) => (
                  <option key={u} value={u}>
                    {u === '' ? '(none)' : u === 'l' ? 'L' : unitLabel(u, null)}
                  </option>
                ))}
                <option value={TEXT_UNIT}>other…</option>
              </select>
              <IconChevronDown size={16} />
            </span>
            <button type="button" className="remove-btn" aria-label={`Remove ${r.name || `ingredient ${i + 1}`}`} onClick={() => update((d) => ({ ...d, ingredients: d.ingredients.filter((x) => x.id !== r.id) }))}>
              <IconMinusCircle size={22} />
            </button>
            {errors.rows?.[r.id] && <span className="form-error row-error">{errors.rows[r.id]}</span>}
          </div>
        )}
      />
      <div className="ing-actions">
        {layout !== 'tablet' && !reorderIng && <AddButton label="Add ingredient" onClick={() => addIngredient()} wide />}
        {draft.ingredients.length > 1 && (
          <button type="button" className="text-btn small" aria-pressed={reorderIng} onClick={() => setReorderIng(!reorderIng)}>
            {reorderIng ? 'Done reordering' : 'Reorder ingredients'}
          </button>
        )}
      </div>
    </section>
  );

  function addIngredient() {
    const id = newId();
    update((d) => ({ ...d, ingredients: [...d.ingredients, { id, name: '', qty: '', unit: 'g', text: null }] }));
    requestAnimationFrame(() => document.querySelector<HTMLInputElement>(`[data-row-id="${id}"] input`)?.focus());
  }
  function addStep() {
    const id = newId();
    update((d) => ({ ...d, steps: [...d.steps, { id, text: '' }] }));
    requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>(`[data-row-id="${id}"] textarea`)?.focus());
  }

  const method = (
    <section className="editor-section" aria-labelledby={`${formId}-method`} data-testid="editor-method">
      {expanded && (
        <div className="section-head">
          <h2 className="section-title" id={`${formId}-method`}>
            Method <span className="count-badge">{usedSteps}</span>
          </h2>
          {layout === 'tablet' && <AddButton label="Add step" onClick={addStep} />}
        </div>
      )}
      {!expanded && (
        <h2 className="visually-hidden" id={`${formId}-method`}>
          Method
        </h2>
      )}
      {errors.steps && (
        <p className="form-error" tabIndex={-1}>
          {errors.steps}
        </p>
      )}
      <ReorderList
        items={draft.steps}
        onMove={(from, to) => update((d) => ({ ...d, steps: moveItem(d.steps, from, to) }))}
        itemLabel={(_s, i) => `step ${i + 1}`}
        render={(s, i, handle) => (
          <div className="step-row">
            <span className="step-num" aria-hidden="true">
              {i + 1}
            </span>
            <AutoTextarea label={`Step ${i + 1}`} value={s.text} onChange={(text) => update((d) => ({ ...d, steps: d.steps.map((x) => (x.id === s.id ? { ...x, text } : x)) }))} invalid={!!errors.stepRows?.[s.id]} />
            <button type="button" className="remove-btn" aria-label={`Remove step ${i + 1}`} onClick={() => update((d) => ({ ...d, steps: d.steps.filter((x) => x.id !== s.id) }))}>
              <IconMinusCircle size={22} />
            </button>
            {handle}
            {errors.stepRows?.[s.id] && <span className="form-error row-error">{errors.stepRows[s.id]}</span>}
          </div>
        )}
      />
      {layout !== 'tablet' && <AddButton label="Add step" onClick={addStep} wide />}
    </section>
  );

  const tabs = (
    <div className="tabs" role="tablist" aria-label="Recipe sections">
      {(['ingredients', 'method'] as const).map((t) => (
        <button key={t} type="button" role="tab" id={`${formId}-tab-${t}`} aria-selected={tab === t} aria-controls={`${formId}-panel`} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>
          {t === 'ingredients' ? 'Ingredients' : 'Method'} <span className="count-badge">{t === 'ingredients' ? usedIngredients : usedSteps}</span>
          {(t === 'ingredients' ? errors.ingredients || errors.rows : errors.steps || errors.stepRows) && <span className="visually-hidden"> (has errors)</span>}
        </button>
      ))}
    </div>
  );
  const tabPanel = (
    <div role="tabpanel" id={`${formId}-panel`} aria-labelledby={`${formId}-tab-${tab}`}>
      {tab === 'ingredients' ? ingredients : method}
    </div>
  );

  return (
    <div className={`page editor editor-${layout}`} data-testid="editor">
      <form
        id={formId}
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          doSave('normal');
        }}
      >
        <header className="page-head editor-head">
          <PageTitle>{isNew ? 'New recipe' : 'Edit recipe'}</PageTitle>
          <div className="head-actions">
            <button type="button" className="text-btn" onClick={cancel}>
              Cancel
            </button>
            {saveOnTop && saveButton}
          </div>
        </header>
        {restored && (
          <div className="notice" role="status">
            Restored your unsaved changes.{' '}
            <button
              type="button"
              className="text-btn inline"
              onClick={() => {
                setDraft(source);
                setRestored(false);
                local.remove(draftKey);
              }}
            >
              Discard them
            </button>
          </div>
        )}
        {layout === 'split' ? (
          <div className="editor-panes">
            <div className="pane">
              {basics}
              {ingredients}
            </div>
            <div className="pane">{method}</div>
          </div>
        ) : sideBySide ? (
          <div className="editor-side">
            <div className="editor-left">{basics}</div>
            <div className="editor-right">
              {tabs}
              {tabPanel}
            </div>
          </div>
        ) : expanded ? (
          <>
            {basics}
            {ingredients}
            {method}
          </>
        ) : (
          <>
            {basics}
            {tabs}
            {tabPanel}
          </>
        )}
        {!saveOnTop && <div className="sticky-save">{saveButton}</div>}
      </form>
      <Dialog
        open={!!confirmLeave}
        onClose={() => setConfirmLeave(null)}
        title="Discard changes?"
        actions={
          <>
            <button type="button" className="text-btn" onClick={() => setConfirmLeave(null)}>
              Keep editing
            </button>
            <button type="button" className="pill-btn danger" onClick={() => confirmLeave && discard(confirmLeave)}>
              Discard
            </button>
          </>
        }
      >
        <p>Your edits to this recipe haven’t been saved.</p>
      </Dialog>
      <Dialog
        open={conflict}
        onClose={() => setConflict(false)}
        title="Changed on the other phone"
        actions={
          <>
            <button type="button" className="text-btn" onClick={() => setConflict(false)}>
              Review first
            </button>
            <button type="button" className="pill-btn soft" onClick={() => (setConflict(false), doSave('copy'))}>
              Save as a copy
            </button>
            <button type="button" className="pill-btn primary" onClick={() => (setConflict(false), doSave('overwrite'))}>
              Replace with mine
            </button>
          </>
        }
      >
        <p>This recipe was edited on the other phone after you started. Nothing has been overwritten. You can save your version as a separate copy, or replace theirs with yours.</p>
      </Dialog>
    </div>
  );
}

function AddButton({ label, onClick, wide }: { label: string; onClick: () => void; wide?: boolean }) {
  return (
    <button type="button" className={`pill-btn soft${wide ? ' wide' : ''}`} onClick={onClick}>
      <IconPlus size={20} /> {label}
    </button>
  );
}

function AutoTextarea({ value, onChange, label, invalid }: { value: string; onChange: (v: string) => void; label: string; invalid: boolean }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [value]);
  return <textarea ref={ref} aria-label={label} value={value} rows={1} onChange={(e) => onChange(e.target.value)} aria-invalid={invalid} />;
}

/**
 * Reorderable list. The grip supports pointer dragging, arrow keys, and a tap that reveals
 * visible Move up / Move down buttons (the non-gesture alternative).
 */
function ReorderList<T extends { id: string }>({
  items,
  onMove,
  render,
  itemLabel,
  reorderMode = false,
}: {
  items: T[];
  onMove: (from: number, to: number) => void;
  render: (item: T, index: number, handle: React.ReactNode) => React.ReactNode;
  itemLabel: (item: T, index: number) => string;
  /** Explicit reorder mode: rows show the label with visible Move up / Move down buttons. */
  reorderMode?: boolean;
}) {
  const [open, setOpen] = useState<string | null>(null);
  const listRef = useRef<HTMLOListElement>(null);
  const drag = useRef<{ id: string; from: number; startY: number; moved: boolean } | null>(null);
  const [announce, setAnnounce] = useState('');

  const move = (from: number, to: number, label: string) => {
    if (to < 0 || to >= items.length) return;
    onMove(from, to);
    setAnnounce(`Moved ${label} to position ${to + 1} of ${items.length}`);
  };

  return (
    <>
      <ol className="reorder-list" ref={listRef}>
        {items.map((item, i) => {
          const label = itemLabel(item, i);
          const handle = (
            <span className="reorder">
              <button
                type="button"
                className="grip"
                aria-label={`Reorder ${label}`}
                aria-expanded={open === item.id}
                onClick={() => {
                  if (drag.current?.moved) return;
                  setOpen(open === item.id ? null : item.id);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                    e.preventDefault();
                    move(i, e.key === 'ArrowUp' ? i - 1 : i + 1, label);
                    requestAnimationFrame(() => listRef.current?.querySelector<HTMLButtonElement>(`[data-row-id="${item.id}"] .grip`)?.focus());
                  }
                }}
                onPointerDown={(e) => {
                  if (e.pointerType === 'mouse' && e.button !== 0) return;
                  drag.current = { id: item.id, from: i, startY: e.clientY, moved: false };
                  (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
                }}
                onPointerMove={(e) => {
                  const d = drag.current;
                  if (!d || !listRef.current) return;
                  if (Math.abs(e.clientY - d.startY) > 8) d.moved = true;
                  const rows = [...listRef.current.children] as HTMLElement[];
                  const idx = rows.findIndex((r) => {
                    const b = r.getBoundingClientRect();
                    return e.clientY >= b.top && e.clientY <= b.bottom;
                  });
                  const curIdx = items.findIndex((x) => x.id === d.id);
                  if (idx >= 0 && idx !== curIdx) move(curIdx, idx, label);
                }}
                onPointerUp={() => {
                  setTimeout(() => (drag.current = null), 0);
                }}
                onPointerCancel={() => (drag.current = null)}
              >
                <IconGrip size={20} />
              </button>
              {open === item.id && (
                <span className="reorder-buttons">
                  <button type="button" aria-label={`Move ${label} up`} disabled={i === 0} onClick={() => move(i, i - 1, label)}>
                    <IconChevronUp size={18} />
                  </button>
                  <button type="button" aria-label={`Move ${label} down`} disabled={i === items.length - 1} onClick={() => move(i, i + 1, label)}>
                    <IconChevronDown size={18} />
                  </button>
                </span>
              )}
            </span>
          );
          return (
            <li key={item.id} data-row-id={item.id}>
              {reorderMode ? (
                <div className="reorder-row">
                  <span className="reorder-label">{label}</span>
                  <button type="button" className="round-btn small" aria-label={`Move ${label} up`} disabled={i === 0} onClick={() => move(i, i - 1, label)}>
                    <IconChevronUp size={18} />
                  </button>
                  <button type="button" className="round-btn small" aria-label={`Move ${label} down`} disabled={i === items.length - 1} onClick={() => move(i, i + 1, label)}>
                    <IconChevronDown size={18} />
                  </button>
                </div>
              ) : (
                render(item, i, handle)
              )}
            </li>
          );
        })}
      </ol>
      <span className="visually-hidden" aria-live="polite">
        {announce}
      </span>
    </>
  );
}
