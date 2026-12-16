import { onSnapshot } from 'firebase/firestore';
import { useEffect, useRef, useState } from 'react';
import type { Slot } from '../domain/types';
import { choiceOf, type MealChoice } from './actions';
import { useStore } from './context';
import { toMeal } from './convert';
import { mealId, paths } from './paths';

/** What we know about one meal cell. Missing local data is never treated as proof of absence. */
export type CellResolution =
  | { kind: 'loading' }
  | { kind: 'absent'; changeId: null }
  | { kind: 'cleared'; changeId: string; cached: boolean }
  | { kind: 'occupied'; changeId: string; choice: MealChoice; cached: boolean }
  | { kind: 'error'; message: string }
  | { kind: 'unknown-offline' };

/**
 * Resolves a cell with a temporary listener (released on change/close). Late results for a
 * previous target are ignored. A cached document counts (known offline); a cached *absence* does
 * not — only the server can confirm that a cell is empty.
 */
export function useCellResolution(dateKey: string | null, slot: Slot): CellResolution {
  const store = useStore();
  const [res, setRes] = useState<{ key: string; value: CellResolution } | null>(null);
  /** Absence the server confirmed for this key during this review; survives going offline. */
  const confirmedAbsent = useRef<string | null>(null);
  const key = dateKey ? mealId(dateKey, slot) : '';
  useEffect(() => {
    if (!dateKey) return;
    let active = true;
    if (confirmedAbsent.current !== key) confirmedAbsent.current = null;
    const set = (value: CellResolution) => active && setRes({ key, value });
    const unsub = onSnapshot(
      paths.meal(store.db, key),
      { includeMetadataChanges: true },
      (snap) => {
        const cached = snap.metadata.fromCache;
        if (snap.exists()) {
          const m = toMeal(snap.id, snap.data({ serverTimestamps: 'estimate' }));
          const choice = choiceOf(m ?? undefined);
          if (!m) set({ kind: 'error', message: 'This slot has unreadable data.' });
          else if (choice) set({ kind: 'occupied', changeId: m.changeId, choice, cached });
          else set({ kind: 'cleared', changeId: m.changeId, cached });
        } else if (!cached) {
          confirmedAbsent.current = key;
          set({ kind: 'absent', changeId: null });
        } else if (confirmedAbsent.current === key) set({ kind: 'absent', changeId: null });
        else set(store.isOffline() ? { kind: 'unknown-offline' } : { kind: 'loading' });
      },
      (e) => set({ kind: 'error', message: e.code === 'permission-denied' ? 'No access to this slot.' : 'Couldn’t check this slot.' }),
    );
    // Offline with no cached copy: Firestore may never call back, so say so rather than spin.
    const t = setTimeout(() => {
      if (active && store.isOffline() && confirmedAbsent.current !== key) setRes((cur) => (cur?.key === key ? cur : { key, value: { kind: 'unknown-offline' } }));
    }, 1500);
    return () => {
      active = false;
      clearTimeout(t);
      unsub();
    };
  }, [store, key, dateKey]);
  return res && res.key === key ? res.value : { kind: 'loading' };
}
