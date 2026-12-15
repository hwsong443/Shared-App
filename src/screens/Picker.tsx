import { useState } from 'react';
import { setMeal } from '../data/actions';
import { useStore, useUi } from '../data/context';
import { useDay, useLibrary } from '../data/hooks';
import { formatShort } from '../domain/dates';
import { matchesSearch } from '../domain/recipe';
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
  const [selected, setSelected] = useState<string | null>(null);
  const [servings, setServings] = useState(2);
  const [confirm, setConfirm] = useState(false);
  const shown = heads.filter((h) => matchesSearch(h, q));
  const slotLabel = slot === 'lunch' ? 'Lunch' : 'Dinner';
  const existing = view.slots[slot];
  const grid = layout !== 'phone' && layout !== 'folded';

  const close = () => back('/plan');
  const add = () => {
    const head = selected ? store.heads.get(selected) : undefined;
    if (!head) return;
    const undo = setMeal(store, selectedDate, slot, { recipeId: head.id, versionId: head.currentVersionId, servings }, `Add ${head.name} to ${slot}`);
    void store.ensureVersion(head.currentVersionId);
    showToast(`Added ${head.name} to ${slot}`, undo);
    close();
  };
  const submit = () => {
    if (!selected) return;
    if (existing.meal) setConfirm(true);
    else add();
  };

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
            <label key={h.id} className={`pick-row${selected === h.id ? ' selected' : ''}`} data-testid="pick-row">
              <input
                type="radio"
                name="recipe"
                value={h.id}
                checked={selected === h.id}
                onChange={() => {
                  setSelected(h.id);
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
        <button type="button" className="pill-btn primary" disabled={!selected} onClick={submit} data-testid="add-to-slot">
          <IconPlus size={20} /> Add to {slot}
        </button>
      </div>
      <Dialog
        open={confirm}
        onClose={() => setConfirm(false)}
        title={`Replace ${existing.version?.name ?? 'this meal'}?`}
        actions={
          <>
            <button type="button" className="text-btn" onClick={() => setConfirm(false)}>
              Cancel
            </button>
            <button type="button" className="pill-btn primary" onClick={() => (setConfirm(false), add())}>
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
