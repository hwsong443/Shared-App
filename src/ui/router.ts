/** Tiny History-API router: enough for four destinations and a few sub-pages. */
import { useSyncExternalStore } from 'react';

const listeners = new Set<() => void>();
let snapshot = typeof location === 'undefined' ? '/' : location.pathname + location.search;

function emit() {
  snapshot = location.pathname + location.search;
  listeners.forEach((l) => l());
}

/**
 * Browser Back/Forward (and iOS swipe-back) can't be vetoed reliably, so screens with unsaved work
 * get told BEFORE the route changes (and the screen unmounts) to keep a recoverable draft.
 */
const popObservers = new Set<() => void>();
export function addPopObserver(o: () => void): () => void {
  popObservers.add(o);
  return () => popObservers.delete(o);
}

if (typeof window !== 'undefined')
  window.addEventListener('popstate', () => {
    [...popObservers].forEach((o) => o());
    emit();
  });

/** Guards (e.g. a dirty editor) can veto navigation. */
type Guard = (to: string) => boolean;
const guards = new Set<Guard>();
export function addNavigationGuard(g: Guard): () => void {
  guards.add(g);
  return () => guards.delete(g);
}

export function navigate(to: string, opts: { replace?: boolean; force?: boolean } = {}): boolean {
  if (to === location.pathname + location.search) return true;
  if (!opts.force) for (const g of guards) if (!g(to)) return false;
  if (opts.replace) history.replaceState(history.state, '', to);
  else history.pushState({ inApp: true }, '', to);
  emit();
  return true;
}

/** Goes back within the app, or to `fallback` when the page was opened directly. */
export function back(fallback: string) {
  if ((history.state as { inApp?: boolean } | null)?.inApp) history.back();
  else navigate(fallback, { replace: true });
}

export function useLocation(): { path: string; query: URLSearchParams; href: string } {
  const href = useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => snapshot,
    () => '/',
  );
  const [path, search = ''] = href.split('?');
  return { path: path || '/', query: new URLSearchParams(search), href };
}

export function match(path: string, pattern: string): Record<string, string> | null {
  const a = path.replace(/\/+$/, '').split('/');
  const b = pattern.split('/');
  if (a.length !== b.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < b.length; i++) {
    const seg = b[i]!;
    if (seg.startsWith(':')) params[seg.slice(1)] = decodeURIComponent(a[i]!);
    else if (seg !== a[i]) return null;
  }
  return params;
}
