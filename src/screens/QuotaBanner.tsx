import { useState } from 'react';
import { useStore } from '../data/context';
import { local, userKey } from '../data/localStore';
import { levelFor, metricViews, worstLevel, type QuotaLevel } from '../domain/usage';
import { navigate } from '../ui/router';

const TEXT: Partial<Record<QuotaLevel, string>> = {
  info: 'Firestore usage today is above 70% of the free limit.',
  warning: 'Firestore usage is above 85% of the free daily limit. Large imports may pause.',
  critical: 'Firestore usage is above 95%. Prefetching and large imports are paused; everyday edits still work.',
  exhausted: 'A free Firestore quota is used up. Some changes could not be saved yet — they are kept on this phone.',
};

/** One calm banner per level per quota day; never blocks essential edits. */
export function QuotaBanner() {
  const store = useStore();
  const [, force] = useState(0);
  const exhaustedEntries = store.journal.all().filter((e) => e.status === 'exhausted');
  const views = metricViews(store.usage);
  const fresh = store.usage && Date.now() - store.usage.checkedAtMs < 6 * 3600_000;
  let level: QuotaLevel = fresh ? worstLevel(views.filter((v) => v.used != null).map((v) => levelFor(v.used!, v.limit))) : 'normal';
  if (exhaustedEntries.length) level = 'exhausted';
  if (level === 'normal') return null;
  const day = store.usage?.quotaDay ?? 'local';
  const dismissKey = userKey(store.uid, 'quotaDismissed');
  if (local.get(dismissKey) === `${day}:${level}` && level !== 'exhausted') return null;
  return (
    <div className={`quota-banner q-${level}`} role={level === 'exhausted' || level === 'critical' ? 'alert' : 'status'}>
      <p>{TEXT[level]}</p>
      <div className="quota-actions">
        {exhaustedEntries.length > 0 && (
          <button type="button" className="pill-btn small primary" onClick={() => exhaustedEntries.forEach((e) => store.retry(e.id))}>
            Retry {exhaustedEntries.length} change{exhaustedEntries.length > 1 ? 's' : ''}
          </button>
        )}
        <button type="button" className="text-btn small" onClick={() => navigate('/settings/usage')}>
          Details
        </button>
        {level !== 'exhausted' && (
          <button
            type="button"
            className="text-btn small"
            onClick={() => {
              local.set(dismissKey, `${day}:${level}`);
              force((n) => n + 1);
            }}
          >
            Dismiss
          </button>
        )}
      </div>
    </div>
  );
}
