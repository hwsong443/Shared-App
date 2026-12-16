import { useEffect, useState } from 'react';
import { moveMeal, setMealReviewed, snapshotCell, stillReviewed, type CellSnapshot, type MealChoice, type Undo } from '../data/actions';
import { useCellResolution, type CellResolution } from '../data/cell';
import { useStore, useUi } from '../data/context';
import { useDay, type SlotView } from '../data/hooks';
import { mealId } from '../data/paths';
import { formatShort, isValidDateKey } from '../domain/dates';
import { requirementDiff, type Requirement } from '../domain/shopping';
import type { RecipeVersion, Slot } from '../domain/types';
import { formatAmount } from '../domain/units';
import { Dialog, Stepper } from '../ui/components';
import { navigate, useLocation } from '../ui/router';

const slotName = (s: Slot) => (s === 'lunch' ? 'lunch' : 'dinner');

export function openPinned(view: SlotView) {
  if (!view.meal?.recipeId || !view.meal.versionId) return;
  navigate(`/recipes/${view.meal.recipeId}?v=${view.meal.versionId}&s=${view.meal.servings ?? ''}`);
}

/** Requirement differences between two versions at the planned servings, as readable lines. */
function describeDiff(oldV: RecipeVersion, newV: RecipeVersion, servings: number): string[] {
  const amount = (r: Requirement) => (r.total ? formatAmount(r.total, r.dimKey, { hideWhole: true }) : r.texts.join(', ') || 'as needed');
  return requirementDiff(oldV, newV, servings).map((c) =>
    c.kind === 'renamed' ? `Renamed to “${c.to}”` : c.kind === 'add' ? `Add ${c.label} (${amount(c.to)})` : c.kind === 'remove' ? `Remove ${c.label}` : `${c.label}: ${amount(c.from)} → ${amount(c.to)}`,
  );
}

export function SlotMenu({ view, dateKey, open, onClose }: { view: SlotView; dateKey: string; open: boolean; onClose: () => void }) {
  const store = useStore();
  const { showToast } = useUi();
  const [mode, setMode] = useState<'menu' | 'servings' | 'move' | 'latest' | 'confirmMove'>('menu');
  const [servings, setServings] = useState(view.meal?.servings ?? 2);
  const [moveDate, setMoveDate] = useState(dateKey);
  const [moveSlot, setMoveSlot] = useState<Slot>(view.slot === 'lunch' ? 'dinner' : 'lunch');
  const [latest, setLatest] = useState<{ version: RecipeVersion; diff: string[]; headChange: string } | null>(null);
  // B4: the exact revision the user is acting on, captured when the menu opened. Every action is
  // conditional on it; if the meal changes (even away and back), this dialog stops acting.
  const [reviewed] = useState<CellSnapshot>(() => snapshotCell(store, { dateKey, slot: view.slot }));
  const currentChange = store.meals.get(mealId(dateKey, view.slot))?.changeId ?? null;
  const sourceChanged = currentChange !== reviewed.changeId;
  const latestHead = view.meal?.recipeId ? store.heads.get(view.meal.recipeId) : undefined;
  const headChanged = !!latest && (latestHead?.changeId !== latest.headChange || latestHead?.currentVersionId !== latest.version.id);
  /** The destination revision the user confirmed against; a change re-opens review. */
  const [shownDest, setShownDest] = useState<string | null | undefined>(undefined);
  const [destNotice, setDestNotice] = useState<string | null>(null);
  const meal = view.meal;
  const title = (reviewed.choice && store.versions.get(reviewed.choice.versionId)?.name) ?? view.version?.name ?? 'Meal';
  const moving = mode === 'move' || mode === 'confirmMove';
  const dest = useCellResolution(moving && isValidDateKey(moveDate) ? moveDate : null, moveSlot);
  const destChange = dest.kind === 'occupied' || dest.kind === 'cleared' ? dest.changeId : dest.kind === 'absent' ? null : undefined;

  // If the destination changes while the confirmation is visible, require a fresh review.
  useEffect(() => {
    if (mode === 'confirmMove' && shownDest !== undefined && destChange !== shownDest) {
      setMode('move');
      setShownDest(undefined);
      setDestNotice('That slot was just changed on the other phone. Check it again before moving.');
    }
  }, [mode, shownDest, destChange]);

  const close = () => {
    setMode('menu');
    onClose();
  };
  if (sourceChanged || headChanged) {
    return (
      <Dialog open={open} onClose={close} title={`${title} · ${slotName(view.slot)}`} className="sheet">
        <div className="dialog-form" data-testid="slot-stale">
          <p className="notice notice-warn" role="alert">
            {sourceChanged ? 'This meal was just changed on the other phone, so nothing was changed here. Review it again.' : 'The recipe was just edited on the other phone. Review the latest version again.'}
          </p>
          <div className="dialog-actions">
            <button type="button" className="pill-btn primary" onClick={close}>
              Close
            </button>
          </div>
        </div>
      </Dialog>
    );
  }
  if (!meal || !meal.recipeId || !meal.versionId || !reviewed.choice) return null;
  const rc = reviewed.choice;
  /** Applies a reviewed decision; tells the user instead of acting if the meal changed meanwhile. */
  const applyReviewed = (choice: MealChoice | null, label: string): Undo | null => {
    const undo = setMealReviewed(store, reviewed, choice, label);
    if (!undo) showToast('This meal was just changed on the other phone. Review it again.');
    return undo;
  };
  const head = store.heads.get(meal.recipeId);
  const outdated = !!head && !head.deleted && head.currentVersionId !== meal.versionId;

  const doMove = (resolved: CellResolution) => {
    if (resolved.kind !== 'absent' && resolved.kind !== 'cleared' && resolved.kind !== 'occupied') return;
    if (!stillReviewed(store, reviewed)) return;
    const undo: Undo = moveMeal(store, reviewed, {
      dateKey: moveDate,
      slot: moveSlot,
      changeId: resolved.changeId,
      choice: resolved.kind === 'occupied' ? resolved.choice : null,
    });
    showToast(`Moved ${title} to ${formatShort(moveDate)} ${slotName(moveSlot)}`, undo);
    close();
  };
  const destName = dest.kind === 'occupied' ? (store.versions.get(dest.choice.versionId)?.name ?? store.heads.get(dest.choice.recipeId)?.name ?? 'a meal') : '';
  const destStatus =
    dest.kind === 'loading'
      ? 'Checking that slot…'
      : dest.kind === 'unknown-offline'
        ? 'That day isn’t saved on this phone, so it can’t be checked offline. Reconnect to move there.'
        : dest.kind === 'error'
          ? dest.message
          : dest.kind === 'occupied'
            ? `Has ${destName}${dest.cached ? ' (saved copy)' : ''}.`
            : 'Empty.';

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
                  const target = head.currentVersionId;
                  const headChange = head.changeId;
                  const nv = await store.ensureVersion(target);
                  const pinned = store.versions.get(rc.versionId);
                  const nowHead = store.heads.get(rc.recipeId);
                  // Ignore a late result if the meal or the recipe changed while it loaded.
                  if (!stillReviewed(store, reviewed) || nowHead?.changeId !== headChange || nowHead.currentVersionId !== target) return;
                  if (nv && pinned) {
                    setLatest({ version: nv, diff: describeDiff(pinned, nv, rc.servings), headChange });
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
                const undo = applyReviewed(null, `Remove ${title}`);
                if (undo) showToast(`Removed ${title} from ${slotName(view.slot)}`, undo);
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
                applyReviewed({ recipeId: rc.recipeId, versionId: rc.versionId, servings }, `Servings for ${title}`);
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
                <input type="radio" name="slot" value={s} checked={moveSlot === s} onChange={() => (setMoveSlot(s), setDestNotice(null))} />
                {s === 'lunch' ? 'Lunch' : 'Dinner'}
              </label>
            ))}
          </fieldset>
          {destNotice && (
            <p className="notice notice-warn" role="alert">
              {destNotice}
            </p>
          )}
          {isValidDateKey(moveDate) && !(moveDate === dateKey && moveSlot === view.slot) && (
            <p className="muted-text" role="status" data-testid="move-dest-status" data-kind={dest.kind}>
              {formatShort(moveDate)} {slotName(moveSlot)}: {destStatus}
            </p>
          )}
          <div className="dialog-actions">
            <button type="button" className="text-btn" onClick={() => setMode('menu')}>
              Back
            </button>
            <button
              type="button"
              className="pill-btn primary"
              disabled={!isValidDateKey(moveDate) || (moveDate === dateKey && moveSlot === view.slot) || !(dest.kind === 'absent' || dest.kind === 'cleared' || dest.kind === 'occupied')}
              onClick={() => {
                setDestNotice(null);
                if (dest.kind === 'occupied') {
                  setShownDest(dest.changeId);
                  setMode('confirmMove');
                } else doMove(dest);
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
            {formatShort(moveDate)} {slotName(moveSlot)} already has {destName}. Replace it with {title}?
          </p>
          <div className="dialog-actions">
            <button type="button" className="text-btn" onClick={() => (setMode('move'), setShownDest(undefined))}>
              Back
            </button>
            <button type="button" className="pill-btn primary" disabled={destChange !== shownDest} onClick={() => doMove(dest)}>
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
                const h = store.heads.get(rc.recipeId);
                if (h?.changeId !== latest.headChange || h.currentVersionId !== latest.version.id) return;
                const undo = applyReviewed({ recipeId: rc.recipeId, versionId: latest.version.id, servings: rc.servings }, `Update ${title}`);
                if (undo) showToast('Updated to the latest recipe', undo);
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

/** Hosts the open meal menu above the screen layout, so rotating or folding doesn't close it. */
export function SlotMenuHost() {
  const { slotMenu, setSlotMenu } = useUi();
  const { path } = useLocation();
  useEffect(() => {
    if (slotMenu && !/^\/(plan|today)?$/.test(path) && path !== '/') setSlotMenu(null);
  }, [path, slotMenu, setSlotMenu]);
  if (!slotMenu) return null;
  return <SlotMenuFor key={`${slotMenu.dateKey}_${slotMenu.slot}`} dateKey={slotMenu.dateKey} slot={slotMenu.slot} onClose={() => setSlotMenu(null)} />;
}

function SlotMenuFor({ dateKey, slot, onClose }: { dateKey: string; slot: Slot; onClose: () => void }) {
  const view = useDay(dateKey, { shopping: false });
  return <SlotMenu view={view.slots[slot]} dateKey={dateKey} open onClose={onClose} />;
}
