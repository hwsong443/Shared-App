import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { isValidDateKey, todayKey } from '../domain/dates';
import type { HouseholdStore } from './store';

const StoreCtx = createContext<HouseholdStore | null>(null);

export function StoreProvider({ store, children }: { store: HouseholdStore; children: ReactNode }) {
  return <StoreCtx.Provider value={store}>{children}</StoreCtx.Provider>;
}

/** Returns the store and re-renders on any change. */
export function useStore(): HouseholdStore {
  const store = useContext(StoreCtx);
  if (!store) throw new Error('No store');
  useSyncExternalStore(store.subscribe, store.getRev, store.getRev);
  return store;
}

/** The store for dispatching actions only: does NOT re-render on store updates (8d). */
export function useStoreHandle(): HouseholdStore {
  const store = useContext(StoreCtx);
  if (!store) throw new Error('No store');
  return store;
}

export function useTimeZone(): string {
  const store = useStore();
  return store.household?.timeZone ?? 'Europe/London';
}

/** The household's current calendar day; updates at midnight and on foreground. */
export function useToday(): string {
  const tz = useTimeZone();
  const [today, setToday] = useState(() => todayKey(tz));
  useEffect(() => {
    const update = () => setToday(todayKey(tz));
    update();
    const t = setInterval(update, 30_000);
    document.addEventListener('visibilitychange', update);
    return () => {
      clearInterval(t);
      document.removeEventListener('visibilitychange', update);
    };
  }, [tz]);
  return today;
}

// ---------- UI state shared across screens (survives resize/reorientation and reload) ----------

export interface Toast {
  id: number;
  message: string;
  /** Undo returns a result for meal operations (refused/already); other undos return nothing. */
  undo?: () => unknown;
  /** A non-undo follow-up action, e.g. "Review" after a refused Undo. */
  action?: { label: string; run: () => void };
}

interface UiState {
  selectedDate: string;
  setSelectedDate: (d: string) => void;
  recipeQuery: string;
  setRecipeQuery: (q: string) => void;
  toast: Toast | null;
  showToast: (message: string, undo?: () => unknown, action?: Toast['action']) => void;
  dismissToast: () => void;
  /** The open meal menu, hosted above the layout so rotation/fold changes don't close it. */
  slotMenu: { dateKey: string; slot: 'lunch' | 'dinner' } | null;
  setSlotMenu: (m: { dateKey: string; slot: 'lunch' | 'dinner' } | null) => void;
}

const UiCtx = createContext<UiState | null>(null);

function readSession<T>(key: string, fallback: T): T {
  try {
    const raw = sessionStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}
function writeSession(key: string, v: unknown) {
  try {
    sessionStorage.setItem(key, JSON.stringify(v));
  } catch {
    /* ignore */
  }
}

export function UiProvider({ children, initialToday }: { children: ReactNode; initialToday: string }) {
  const [selectedDate, setSel] = useState<string>(() => {
    const q = new URLSearchParams(location.search).get('d');
    if (q && isValidDateKey(q)) {
      // A deep-linked date is remembered like any other selection (survives reload).
      writeSession('mp:sel', { date: q, today: initialToday });
      return q;
    }
    const s = readSession<{ date: string; today: string } | null>('mp:sel', null);
    // Launching the app starts on today; a reload within the same day keeps the selection.
    return s && s.today === initialToday && isValidDateKey(s.date) ? s.date : initialToday;
  });
  const [recipeQuery, setQ] = useState<string>(() => readSession('mp:q', ''));
  const [toast, setToast] = useState<Toast | null>(null);
  const [slotMenu, setSlotMenu] = useState<UiState['slotMenu']>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const setSelectedDate = useCallback(
    (d: string) => {
      setSel(d);
      writeSession('mp:sel', { date: d, today: initialToday });
    },
    [initialToday],
  );
  const setRecipeQuery = useCallback((q: string) => {
    setQ(q);
    writeSession('mp:q', q);
  }, []);
  const dismissToast = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    setToast(null);
  }, []);
  const showToast = useCallback((message: string, undo?: () => unknown, action?: Toast['action']) => {
    if (timer.current) clearTimeout(timer.current);
    const t = { id: Date.now(), message, undo, action };
    setToast(t);
    // Undo stays long enough to reach comfortably (and for screen-reader users).
    timer.current = setTimeout(() => setToast((cur) => (cur?.id === t.id ? null : cur)), undo || action ? 9000 : 4000);
  }, []);

  const value = useMemo(
    () => ({ selectedDate, setSelectedDate, recipeQuery, setRecipeQuery, toast, showToast, dismissToast, slotMenu, setSlotMenu }),
    [selectedDate, setSelectedDate, recipeQuery, setRecipeQuery, toast, showToast, dismissToast, slotMenu],
  );
  return <UiCtx.Provider value={value}>{children}</UiCtx.Provider>;
}

export function useUi(): UiState {
  const v = useContext(UiCtx);
  if (!v) throw new Error('No UI state');
  return v;
}
