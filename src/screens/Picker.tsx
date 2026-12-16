import { useEffect, useState } from 'react';
import { setMeal } from '../data/actions';
import { useStore, useUi } from '../data/context';
import { useDay, useLibrary } from '../data/hooks';
import { formatShort } from '../domain/dates';
import { filterHeads } from '../domain/recipe';
import { mealId } from '../data/paths';
import type { Slot } from '../domain/types';
import { Dialog, Meta, PageTitle, Stepper } from '../ui/components';
import { IconCalendar, IconCheck, IconClose, IconPlus, IconSearch } from '../ui/icons';
import { useLayout } from '../ui/layout';
import { back, navigate } from '../ui/router';

export function Picker({ slot }: { slot: Slot }) {
  const store = useStore();
  const layout = useLayout();
  const { selectedDate, showToast } = useUi();
  const { heads } = useLibrary();
  const view = useDay(selectedDate, { shopping: false });
  const [q, setQ] = useState('');
  /** The chosen recipe AND the exact version it was chosen at. */
  const [selected, setSelectedState] = useState<{ id: string; versionId: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [servings, setServings] = useState(2);
  /** Revision of the occupied slot as shown in the confirmation; null = none shown. */
  const [confirm, setConfirm] = useState<{ shownChangeId: string } | null>(null);
  const shown = filterHeads(heads, q);
  const selectedHead = selected ? store.heads.get(selected.id) : undefined;

  // The other phone may delete or edit the chosen recipe while the picker is open.
  useEffect(() => {
    if (!selected) return;
    if (!selectedHead || selectedHead.deleted) {
      setSelectedState(null);
      setNotice('That recipe was just deleted on the other phone, so it’s no longer selected.');
    } else if (selectedHead.currentVersionId !== selected.versionId) {
      setSelectedState(null);
      setNotice(`“${selectedHead.name}” was just edited on the other phone. Check it and select it again.`);
    }
  }, [selected, selectedHead]);
  const slotLabel = slot === 'lunch' ? 'Lunch' : 'Dinner';
  const existing = view.slots[slot];
  const grid = layout !== 'phone' && layout !== 'folded';

  const close = () => back('/plan');
  const valid = () => !!selected && !!selectedHead && !selectedHead.deleted && selectedHead.currentVersionId === selected.versionId;
  const add = (expected?: string | null) => {
    if (!valid() || !selected || !selectedHead) return;
    const head = selectedHead;
    const undo = setMeal(store, selectedDate, slot, { recipeId: head.id, versionId: selected.versionId, servings }, `Add ${head.name} to ${slot}`, expected);
    void store.ensureVersion(head.currentVersionId);
    showToast(`Added ${head.name} to ${slot}`, undo);
    close();
  };
  const submit = () => {
    if (!valid()) return;
    if (existing.meal) setConfirm({ shownChangeId: existing.meal.changeId });
    else add();
  };
  // If the occupied slot changes while the confirmation is visible, require a fresh review.
  const currentChange = store.meals.get(mealId(selectedDate, slot))?.changeId;
  useEffect(() => {
    if (confirm && currentChange !== confirm.shownChangeId) {
      setConfirm(null);
      setNotice('That slot was just changed on the other phone. Check it before adding.');
    }
  }, [confirm, currentChange]);

  return (
    <div className={`page picker picker-${layout}`} data-testid="picker">
      <header className="page-head picker-head">
        <div>
          <PageTitle>Choose recipe</PageTitle>
          <p className="picker-target">
            <IconCalendar size={18} /> {formatShort(selectedDate)} <span aria-hidden="true">•</span> <strong>{slotLabel}</strong>
          </p>
        </div>
        <button type="button" className="round-btn" aria-label="Cancel and close" onClick={close}>
          <IconClose />
        </button>
      </header>
      {notice && (
        <p className="notice notice-warn" role="alert" data-testid="picker-notice">
          {notice}
        </p>
      )}
      <label className="search">
        <IconSearch size={20} />
        <span className="visually-hidden">Search recipes</span>
        <input type="search" placeholder="Search by name or ingredient" value={q} onChange={(e) => setQ(e.target.value)} autoComplete="off" />
      </label>
      {heads.length === 0 ? (
        <div className="empty">
          <p>There are no recipes yet.</p>
          <button type="button" className="pill-btn primary" onClick={() => navigate('/recipes/new')}>
            <IconPlus size={20} /> Add recipe
          </button>
        </div>
      ) : shown.length === 0 ? (
        <p className="muted-text" role="status">
          No recipes match “{q}”.
        </p>
      ) : (
        <fieldset className={`pick-list${grid ? ' grid' : ''}`}>
          <legend className="visually-hidden">Recipe for {slotLabel.toLowerCase()} on {formatShort(selectedDate)}</legend>
          {shown.map((h) => (
            <label key={h.id} className={`pick-row${selected?.id === h.id ? ' selected' : ''}`} data-testid="pick-row">
              <input
                type="radio"
                name="recipe"
                value={h.id}
                checked={selected?.id === h.id}
                onChange={() => {
                  setSelectedState({ id: h.id, versionId: h.currentVersionId });
                  setNotice(null);
                  setServings(h.servings);
                }}
              />
              <span className="pick-text">
                <span className={grid ? 'recipe-name' : 'pick-name'}>{h.name}</span>
                {grid ? <Meta minutes={h.minutes} ingredients={h.ingredientCount} /> : null}
              </span>
              {!grid && <span className="pick-min">{h.minutes} min</span>}
              <span className="tick-circle" aria-hidden="true">
                <IconCheck size={16} />
              </span>
            </label>
          ))}
        </fieldset>
      )}
      <div className="picker-foot">
        <div className="servings-inline">
          <span>Servings</span>
          <Stepper value={servings} onChange={setServings} label="Servings" />
        </div>
        <button type="button" className="pill-btn primary" disabled={!valid()} onClick={submit} data-testid="add-to-slot">
          <IconPlus size={20} /> Add to {slot}
        </button>
      </div>
      <Dialog
        open={!!confirm}
        onClose={() => setConfirm(null)}
        title={`Replace ${existing.version?.name ?? 'this meal'}?`}
        actions={
          <>
            <button type="button" className="text-btn" onClick={() => setConfirm(null)}>
              Cancel
            </button>
            <button
              type="button"
              className="pill-btn primary"
              onClick={() => {
                const shownId = confirm?.shownChangeId;
                setConfirm(null);
                add(shownId);
              }}
            >
              Replace
            </button>
          </>
        }
      >
        <p>
          {slotLabel} on {formatShort(selectedDate)} already has {existing.version?.name ?? 'a meal'}. You can undo straight after.
        </p>
      </Dialog>
    </div>
  );
}
