import { useEffect, useMemo } from 'react';
import { addDays, startOfWeek } from '../domain/dates';
import { sortHeads } from '../domain/recipe';
import { applyDayState, computeRequirements, type DayShopping, type PlannedMealInput } from '../domain/shopping';
import type { Meal, RecipeHead, RecipeVersion, Slot } from '../domain/types';
import { useStore } from './context';
import { mealId } from './paths';
import type { Availability } from './store';

export function useMealsRange(start: string, end: string) {
  const store = useStore();
  useEffect(() => store.watchMeals(start, end), [store, start, end]);
}

export interface SlotView {
  slot: Slot;
  meal: Meal | undefined;
  version: RecipeVersion | undefined;
  head: RecipeHead | undefined;
  status: 'ready' | 'loading' | 'unavailable' | 'missing' | 'failed';
}

export interface DayView {
  dateKey: string;
  availability: Availability;
  slots: Record<Slot, SlotView>;
  shopping: DayShopping | null;
  shoppingAvailability: Availability;
}

/** Everything a dated screen needs: meals, pinned versions and the derived shopping list. */
export function useDay(dateKey: string, opts: { shopping?: boolean } = {}): DayView {
  const store = useStore();
  const weekStart = startOfWeek(dateKey);
  useMealsRange(weekStart, addDays(weekStart, 6));
  const wantShopping = opts.shopping !== false;
  useEffect(() => (wantShopping ? store.watchDay(dateKey) : undefined), [store, dateKey, wantShopping]);

  const availability = store.mealsAvailability(dateKey);
  const slotView = (slot: Slot): SlotView => {
    const meal = store.meals.get(mealId(dateKey, slot));
    const active = meal && meal.recipeId ? meal : undefined;
    const version = active?.versionId ? store.versions.get(active.versionId) : undefined;
    const vs = active?.versionId ? store.versionStatus.get(active.versionId) : undefined;
    let status: SlotView['status'] = availability === 'ready' ? 'ready' : availability;
    if (active && !version) status = vs === 'missing' || vs === 'unavailable' || vs === 'failed' ? vs : 'loading';
    return { slot, meal: active, version, head: active?.recipeId ? store.heads.get(active.recipeId) : undefined, status };
  };
  const slots = { lunch: slotView('lunch'), dinner: slotView('dinner') };

  // F09: keyed by the IDs actually needed (deduplicated) and the retry epoch, not by every store update.
  const neededIds = [...new Set([slots.lunch, slots.dinner].filter((s) => s.meal?.versionId && !s.version).map((s) => s.meal!.versionId!))].sort().join(',');
  const epoch = store.versionEpoch;
  useEffect(() => {
    if (!neededIds) return;
    const ids = neededIds.split(',');
    ids.forEach((id) => void store.ensureVersion(id));
    // Bounded backoff: schedule one wake-up for the earliest retry time, if any.
    const next = Math.min(...ids.map((id) => store.versionAttempts.get(id)?.nextAt ?? Number.POSITIVE_INFINITY));
    if (!Number.isFinite(next)) return;
    const t = window.setTimeout(() => ids.forEach((id) => void store.ensureVersion(id)), Math.max(0, next - store.now()) + 10);
    return () => window.clearTimeout(t);
  }, [store, neededIds, epoch]);

  const dayAvail = store.dayAvailability(dateKey);
  const versionsReady = [slots.lunch, slots.dinner].every((s) => !s.meal || s.version);
  const blocked = [slots.lunch, slots.dinner].some((s) => s.status === 'unavailable' || s.status === 'missing' || s.status === 'failed');
  const shoppingAvailability: Availability = !wantShopping ? 'loading' : dayAvail !== 'ready' ? dayAvail : versionsReady ? 'ready' : blocked ? 'unavailable' : 'loading';

  // 8b: requirements depend only on the planned meals (pinned versions and servings); cache them
  // for the active date and re-apply the day's state (ticks, extras) on every change.
  const lunchV = slots.lunch.version;
  const dinnerV = slots.dinner.version;
  const lunchS = slots.lunch.meal?.servings ?? null;
  const dinnerS = slots.dinner.meal?.servings ?? null;
  const lunchR = slots.lunch.meal?.recipeId ?? null;
  const dinnerR = slots.dinner.meal?.recipeId ?? null;
  const ready = shoppingAvailability === 'ready';
  const requirements = useMemo(() => {
    if (!ready) return null;
    const planned: PlannedMealInput[] = [];
    const add = (slot: Slot, recipeId: string | null, v: RecipeVersion | undefined, servings: number | null) => {
      if (!recipeId || !v) return;
      planned.push({ slot, recipeId, recipeName: v.name, plannedServings: servings ?? v.servings, baseServings: v.servings, ingredients: v.ingredients });
    };
    add('lunch', lunchR, lunchV, lunchS);
    add('dinner', dinnerR, dinnerV, dinnerS);
    return computeRequirements(planned);
  }, [ready, lunchR, lunchV, lunchS, dinnerR, dinnerV, dinnerS]);

  const items = store.itemsFor(dateKey);
  const extras = store.extrasFor(dateKey);
  const rev = store.rev;
  const shopping = useMemo(
    () => (requirements ? applyDayState(requirements, items, extras) : null),
    // rev captures every day-state change (the per-date arrays are rebuilt in place).
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [requirements, rev, dateKey],
  );

  // P1/P2 measurement: mark the first moment this date's meals, versions and list are usable.
  const usable = availability === 'ready' && (!wantShopping || shopping !== null) && [slots.lunch, slots.dinner].every((s) => s.status === 'ready');
  useEffect(() => {
    if (usable && !markedUsable.has(dateKey) && typeof performance !== 'undefined') {
      markedUsable.add(dateKey);
      performance.mark(`mp:day-usable:${dateKey}`);
    }
  }, [usable, dateKey]);

  return { dateKey, availability, slots, shopping, shoppingAvailability };
}

const markedUsable = new Set<string>();

export function useLibrary(): { heads: RecipeHead[]; deleted: RecipeHead[] } {
  const store = useStore();
  // 8a: re-sort only when a head actually changed (not on sync-only or shopping updates).
  const headsRev = store.headsRev;
  return useMemo(() => {
    const all = sortHeads([...store.heads.values()]);
    return { heads: all.filter((h) => !h.deleted), deleted: all.filter((h) => h.deleted) };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- headsRev is the invalidation key for the mutable Map
  }, [store, headsRev]);
}
