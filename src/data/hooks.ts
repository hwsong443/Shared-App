import { useEffect, useMemo } from 'react';
import { addDays, startOfWeek } from '../domain/dates';
import { sortHeads } from '../domain/recipe';
import { buildDayShopping, type DayShopping, type PlannedMealInput } from '../domain/shopping';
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
  status: 'ready' | 'loading' | 'unavailable' | 'missing';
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
    if (active && !version) status = vs === 'missing' ? 'missing' : vs === 'unavailable' ? 'unavailable' : 'loading';
    return { slot, meal: active, version, head: active?.recipeId ? store.heads.get(active.recipeId) : undefined, status };
  };
  const slots = { lunch: slotView('lunch'), dinner: slotView('dinner') };

  useEffect(() => {
    for (const s of [slots.lunch, slots.dinner]) if (s.meal?.versionId && !s.version) void store.ensureVersion(s.meal.versionId);
  });

  const dayAvail = store.dayAvailability(dateKey);
  const versionsReady = [slots.lunch, slots.dinner].every((s) => !s.meal || s.version);
  const blocked = [slots.lunch, slots.dinner].some((s) => s.status === 'unavailable' || s.status === 'missing');
  const shoppingAvailability: Availability = !wantShopping ? 'loading' : dayAvail !== 'ready' ? dayAvail : versionsReady ? 'ready' : blocked ? 'unavailable' : 'loading';

  const items = [...store.items.values()].filter((i) => i.dateKey === dateKey);
  const extras = [...store.extras.values()].filter((e) => e.dateKey === dateKey);
  const rev = store.rev;
  const shopping = useMemo(() => {
    if (shoppingAvailability !== 'ready') return null;
    const planned: PlannedMealInput[] = [];
    for (const s of [slots.lunch, slots.dinner]) {
      if (!s.meal || !s.version || !s.meal.recipeId) continue;
      planned.push({
        slot: s.slot,
        recipeId: s.meal.recipeId,
        recipeName: s.version.name,
        plannedServings: s.meal.servings ?? s.version.servings,
        baseServings: s.version.servings,
        ingredients: s.version.ingredients,
      });
    }
    return buildDayShopping(planned, items, extras);
    // rev captures every store change; the arrays above are derived from it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rev, dateKey, shoppingAvailability]);

  return { dateKey, availability, slots, shopping, shoppingAvailability };
}

export function useLibrary(): { heads: RecipeHead[]; deleted: RecipeHead[] } {
  const store = useStore();
  const rev = store.rev;
  return useMemo(() => {
    const all = sortHeads([...store.heads.values()]);
    return { heads: all.filter((h) => !h.deleted), deleted: all.filter((h) => h.deleted) };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rev]);
}
