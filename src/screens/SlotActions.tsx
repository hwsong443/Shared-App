import { useState } from 'react';
import { moveMeal, setMeal } from '../data/actions';
import { useStore, useUi } from '../data/context';
import type { SlotView } from '../data/hooks';
import { mealId } from '../data/paths';
import { formatShort, isValidDateKey } from '../domain/dates';
import { computeRequirements } from '../domain/shopping';
import type { RecipeVersion, Slot } from '../domain/types';
import { formatAmount } from '../domain/units';
import { Dialog, Stepper } from '../ui/components';
import { navigate } from '../ui/router';

const slotName = (s: Slot) => (s === 'lunch' ? 'lunch' : 'dinner');

export function openPinned(view: SlotView) {
  if (!view.meal?.recipeId || !view.meal.versionId) return;
  navigate(`/recipes/${view.meal.recipeId}?v=${view.meal.versionId}&s=${view.meal.servings ?? ''}`);
}

/** Requirement differences between two versions at the planned servings. */
function requirementDiff(oldV: RecipeVersion, newV: RecipeVersion, servings: number): string[] {
  const req = (v: RecipeVersion) =>
    new Map(computeRequirements([{ slot: 'lunch', recipeId: v.recipeId, recipeName: v.name, plannedServings: servings, baseServings: v.servings, ingredients: v.ingredients }]).map((a) => [a.key, a]));
  const a = req(oldV);
  const b = req(newV);
  const out: string[] = [];
  for (const [k, nb] of b) {
    const na = a.get(k);
    if (!na) out.push(`Add ${nb.label}${nb.total ? ` (${formatAmount(nb.total, nb.dimKey, { hideWhole: true })})` : ''}`);
    else if (na.total && nb.total && !na.total.eq(nb.total)) out.push(`${nb.label}: ${formatAmount(na.total, na.dimKey, { hideWhole: true })} → ${formatAmount(nb.total, nb.dimKey, { hideWhole: true })}`);
  }
  for (const [k, na] of a) if (!b.has(k)) out.push(`Remove ${na.label}`);
  if (oldV.name !== newV.name) out.unshift(`Renamed to “${newV.name}”`);
  return out;
}

export function SlotMenu({ view, dateKey, open, onClose }: { view: SlotView; dateKey: string; open: boolean; onClose: () => void }) {
  const store = useStore();
  const { showToast } = useUi();
  const [mode, setMode] = useState<'menu' | 'servings' | 'move' | 'latest' | 'confirmMove'>('menu');
  const [servings, setServings] = useState(view.meal?.servings ?? 2);
  const [moveDate, setMoveDate] = useState(dateKey);
  const [moveSlot, setMoveSlot] = useState<Slot>(view.slot === 'lunch' ? 'dinner' : 'lunch');
  const [latest, setLatest] = useState<{ version: RecipeVersion; diff: string[] } | null>(null);
  const meal = view.meal;
  const title = view.version?.name ?? 'Meal';

  const close = () => {
    setMode('menu');
    onClose();
  };
  if (!meal || !meal.recipeId || !meal.versionId) return null;
  const head = store.heads.get(meal.recipeId);
  const outdated = !!head && !head.deleted && head.currentVersionId !== meal.versionId;

  const doMove = () => {
    const undo = moveMeal(store, meal, moveDate, moveSlot);
    showToast(`Moved ${title} to ${formatShort(moveDate)} ${slotName(moveSlot)}`, undo);
    close();
  };

  return (
    <Dialog open={open} onClose={close} title={mode === 'menu' ? `${title} · ${slotName(view.slot)}` : mode === 'servings' ? 'Servings' : mode === 'latest' ? 'Use latest recipe' : 'Move meal'} className="sheet">
      {mode === 'menu' && (
        <ul className="menu-list">
          <li>
            <button type="button" onClick={() => (close(), openPinned(view))}>
              View recipe
            </button>
          </li>
          <li>
            <button type="button" onClick={() => setMode('servings')}>
              Change servings ({meal.servings})
            </button>
          </li>
          <li>
            <button type="button" onClick={() => (close(), navigate(`/plan/choose/${view.slot}`))}>
              Replace recipe
            </button>
          </li>
          <li>
            <button type="button" onClick={() => setMode('move')}>
              Move to another day or slot
            </button>
          </li>
          {outdated && (
            <li>
              <button
                type="button"
                onClick={async () => {
                  const nv = await store.ensureVersion(head.currentVersionId);
                  if (nv && view.version) {
                    setLatest({ version: nv, diff: requirementDiff(view.version, nv, meal.servings ?? nv.servings) });
                    setMode('latest');
                  } else showToast('The latest version isn’t available offline.');
                }}
              >
                Use latest recipe version
              </button>
            </li>
          )}
          <li>
            <button
              type="button"
              className="danger"
              onClick={() => {
                const undo = setMeal(store, dateKey, view.slot, null, `Remove ${title}`);
                showToast(`Removed ${title} from ${slotName(view.slot)}`, undo);
                close();
              }}
            >
              Remove from {slotName(view.slot)}
            </button>
          </li>
          <li>
            <button type="button" className="muted" onClick={close}>
              Cancel
            </button>
          </li>
        </ul>
      )}
      {mode === 'servings' && (
        <div className="dialog-form">
          <p>Changes this meal only. The library recipe stays the same.</p>
          <Stepper value={servings} onChange={setServings} label="Servings" />
          <div className="dialog-actions">
            <button type="button" className="text-btn" onClick={() => setMode('menu')}>
              Back
            </button>
            <button
              type="button"
              className="pill-btn primary"
              onClick={() => {
                setMeal(store, dateKey, view.slot, { recipeId: meal.recipeId!, versionId: meal.versionId!, servings }, `Servings for ${title}`);
                close();
              }}
            >
              Save servings
            </button>
          </div>
        </div>
      )}
      {mode === 'move' && (
        <div className="dialog-form">
          <label className="field">
            <span>Date</span>
            <input type="date" value={moveDate} onChange={(e) => setMoveDate(e.target.value)} />
          </label>
          <fieldset className="seg">
            <legend>Slot</legend>
            {(['lunch', 'dinner'] as Slot[]).map((s) => (
              <label key={s} className={moveSlot === s ? 'on' : ''}>
                <input type="radio" name="slot" value={s} checked={moveSlot === s} onChange={() => setMoveSlot(s)} />
                {s === 'lunch' ? 'Lunch' : 'Dinner'}
              </label>
            ))}
          </fieldset>
          <div className="dialog-actions">
            <button type="button" className="text-btn" onClick={() => setMode('menu')}>
              Back
            </button>
            <button
              type="button"
              className="pill-btn primary"
              disabled={!isValidDateKey(moveDate) || (moveDate === dateKey && moveSlot === view.slot)}
              onClick={() => {
                const target = store.meals.get(mealId(moveDate, moveSlot));
                if (target?.recipeId) setMode('confirmMove');
                else doMove();
              }}
            >
              Move
            </button>
          </div>
        </div>
      )}
      {mode === 'confirmMove' && (
        <div className="dialog-form">
          <p>
            {formatShort(moveDate)} {slotName(moveSlot)} already has a meal. Replace it with {title}?
          </p>
          <div className="dialog-actions">
            <button type="button" className="text-btn" onClick={() => setMode('move')}>
              Back
            </button>
            <button type="button" className="pill-btn primary" onClick={doMove}>
              Replace
            </button>
          </div>
        </div>
      )}
      {mode === 'latest' && latest && (
        <div className="dialog-form">
          <p>This meal uses an earlier saved version. Updating changes the day’s shopping:</p>
          {latest.diff.length ? (
            <ul className="diff-list">
              {latest.diff.map((d) => (
                <li key={d}>{d}</li>
              ))}
            </ul>
          ) : (
            <p>No change to the shopping list.</p>
          )}
          <div className="dialog-actions">
            <button type="button" className="text-btn" onClick={() => setMode('menu')}>
              Keep this version
            </button>
            <button
              type="button"
              className="pill-btn primary"
              onClick={() => {
                const undo = setMeal(store, dateKey, view.slot, { recipeId: meal.recipeId!, versionId: latest.version.id, servings: meal.servings ?? latest.version.servings }, `Update ${title}`);
                showToast('Updated to the latest recipe', undo);
                close();
              }}
            >
              Use latest
            </button>
          </div>
        </div>
      )}
    </Dialog>
  );
}
