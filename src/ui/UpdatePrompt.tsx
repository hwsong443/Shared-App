import { useRegisterSW } from 'virtual:pwa-register/react';
import { useState } from 'react';
import { useStore } from '../data/context';
import { hasDirtyWork } from './dirty';

/** Offers a new build when ready; never reloads over a dirty draft or unsent changes. */
export function UpdatePrompt() {
  const store = useStore();
  const [blocked, setBlocked] = useState<string | null>(null);
  const {
    needRefresh: [needRefresh, setNeedRefresh],
    updateServiceWorker,
  } = useRegisterSW({
    // Home Screen apps rarely restart, so check for a new build on foreground and hourly.
    onRegisteredSW(_url, registration) {
      if (!registration) return;
      const check = () => {
        if (navigator.onLine) registration.update().catch(() => undefined);
      };
      setInterval(check, 60 * 60 * 1000);
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') check();
      });
    },
    onRegisterError(e) {
      console.warn('Service worker registration failed', e);
    },
  });
  if (!needRefresh) return null;
  const update = () => {
    const pending = store.journal.pending().length;
    if (hasDirtyWork()) return setBlocked('Save or cancel your recipe edit first.');
    if (pending > 0) return setBlocked(`Waiting for ${pending} change${pending > 1 ? 's' : ''} to sync first.`);
    void updateServiceWorker(true);
  };
  return (
    <div className="update-banner" role="status" data-testid="update-banner">
      <span>{blocked ?? 'A new version is ready.'}</span>
      <button type="button" className="pill-btn primary small" onClick={update}>
        Update
      </button>
      <button type="button" className="text-btn small" onClick={() => setNeedRefresh(false)}>
        Later
      </button>
    </div>
  );
}
