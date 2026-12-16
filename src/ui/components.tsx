import { useEffect, useId, useRef, type ReactNode } from 'react';
import { useStore, useUi } from '../data/context';
import type { SyncState } from '../data/store';
import { IconChevronRight, IconClock, IconDots, IconMinus, IconPlus, IconPencil, IconSettings } from './icons';
import { DinnerArt, LunchArt } from './Art';
import { navigate } from './router';
import type { Slot } from '../domain/types';

export function PageTitle({ children, count, id }: { children: ReactNode; count?: number; id?: string }) {
  return (
    <h1 className="page-title" tabIndex={-1} id={id} data-autofocus>
      {children}
      {count !== undefined && (
        <span className="count-badge" aria-label={`, ${count} total`}>
          {count}
        </span>
      )}
    </h1>
  );
}

const SYNC_LABEL: Record<SyncState, string> = {
  synced: 'Synced',
  syncing: 'Syncing',
  offline: 'Offline',
  'offline-pending': 'Offline',
  unavailable: 'Not available offline',
  conflict: 'Conflict',
  failed: 'Sync failed',
};

export function syncLabel(state: SyncState, pending: number) {
  return state === 'offline-pending' ? `Offline - ${pending} pending` : SYNC_LABEL[state];
}

/** Labelled status/settings control: shows sync state and opens Settings. */
export function SyncBadge({ compact = false }: { compact?: boolean }) {
  const store = useStore();
  const { state, pending, detail } = store.syncState();
  const label = syncLabel(state, pending);
  return (
    <button
      type="button"
      className={`sync-badge sync-${state}${compact ? ' compact' : ''}`}
      onClick={() => navigate('/settings')}
      aria-label={`${label}. ${detail} Open settings`}
      data-testid="sync-badge"
      data-state={state}
    >
      <span className="sync-dot" aria-hidden="true" />
      <span className="sync-text">{label}</span>
      {compact && <IconSettings size={16} />}
    </button>
  );
}

export function RoundButton({ label, onClick, children, className = '', disabled }: { label: string; onClick: () => void; children: ReactNode; className?: string; disabled?: boolean }) {
  return (
    <button type="button" className={`round-btn ${className}`} aria-label={label} onClick={onClick} disabled={disabled}>
      {children}
    </button>
  );
}

export function Stepper({ value, onChange, min = 1, max = 100, label, id }: { value: number; onChange: (v: number) => void; min?: number; max?: number; label: string; id?: string }) {
  return (
    <div className="stepper" role="group" aria-label={label}>
      <button type="button" aria-label={`Decrease ${label.toLowerCase()}`} onClick={() => onChange(Math.max(min, value - 1))} disabled={value <= min}>
        <IconMinus size={20} />
      </button>
      <output id={id} aria-live="polite" aria-label={`${value} ${label.toLowerCase()}`}>
        {value}
      </output>
      <button type="button" aria-label={`Increase ${label.toLowerCase()}`} onClick={() => onChange(Math.min(max, value + 1))} disabled={value >= max}>
        <IconPlus size={20} />
      </button>
    </div>
  );
}

/** Segmented progress; switches to a continuous bar when there are too many rows for segments. */
export function Progress({ done, total }: { done: number; total: number }) {
  // No items: an invisible placeholder (keeps the two-column header's spacing). Not `.empty`,
  // which is the padded empty-state block and made the Today shopping card tall.
  if (total <= 0) return <div className="progress progress-none" aria-hidden="true" />;
  const pct = Math.round((done / total) * 100);
  if (total > 14) {
    return (
      <div className="progress bar" role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={done} aria-label="Shopping progress">
        <span style={{ width: `${pct}%` }} />
      </div>
    );
  }
  return (
    <div className="progress" role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={done} aria-label="Shopping progress">
      {Array.from({ length: total }, (_, i) => (
        <span key={i} className={i < done ? 'on' : ''} />
      ))}
    </div>
  );
}

export function Meta({ minutes, servings, ingredients }: { minutes?: number; servings?: number; ingredients?: number }) {
  const parts: ReactNode[] = [];
  if (minutes !== undefined)
    parts.push(
      <span key="m" className="meta-item">
        <IconClock size={16} /> {minutes} min
      </span>,
    );
  if (ingredients !== undefined) parts.push(<span key="i" className="meta-item">{ingredients} ingredient{ingredients === 1 ? '' : 's'}</span>);
  if (servings !== undefined) parts.push(<span key="s" className="meta-item">{servings} serving{servings === 1 ? '' : 's'}</span>);
  return (
    <span className="meta">
      {parts.map((p, i) => (
        <span key={i} className="meta-part">
          {i > 0 && <span className="meta-sep" aria-hidden="true">•</span>}
          {p}
        </span>
      ))}
    </span>
  );
}

export interface MealCardProps {
  slot: Slot;
  title?: string;
  minutes?: number;
  servings?: number;
  status?: 'ready' | 'loading' | 'unavailable' | 'missing' | 'failed';
  onRetry?: () => void;
  onOpen?: () => void;
  onChoose?: () => void;
  onMenu?: () => void;
  menuStyle?: 'chevron' | 'dots';
  testId?: string;
}

export function MealCard({ slot, title, minutes, servings, status = 'ready', onRetry, onOpen, onChoose, onMenu, menuStyle = 'dots', testId }: MealCardProps) {
  const label = slot === 'lunch' ? 'Lunch' : 'Dinner';
  const headingId = useId();
  return (
    <section className={`meal-card ${slot}`} aria-labelledby={headingId} data-testid={testId ?? `meal-${slot}`}>
      {slot === 'lunch' ? <LunchArt /> : <DinnerArt />}
      <div className="meal-card-body">
        <h2 className="meal-label" id={headingId}>
          {label}
        </h2>
        {status === 'loading' && <p className="meal-note">Loading…</p>}
        {status === 'unavailable' && <p className="meal-note">Not available offline</p>}
        {status === 'missing' && <p className="meal-note">This saved recipe version could not be found.</p>}
        {status === 'failed' && <p className="meal-note">This recipe couldn’t be loaded.</p>}
        {(status === 'missing' || status === 'failed' || status === 'unavailable') && onRetry && (
          <button type="button" className="text-btn" onClick={onRetry} data-testid={`retry-${slot}`}>
            Retry
          </button>
        )}
        {status === 'ready' && title && (
          <>
            <button type="button" className="meal-title-btn" onClick={onOpen}>
              <span className="meal-title">{title}</span>
            </button>
            <Meta minutes={minutes} servings={servings} />
          </>
        )}
        {status === 'ready' && !title && onChoose && (
          <button type="button" className="choose-btn" onClick={onChoose}>
            <IconPlus size={18} /> Choose recipe
          </button>
        )}
      </div>
      {status === 'ready' && onMenu && (
        <button type="button" className="card-corner" aria-label={title ? `${label} options for ${title}` : `${label} options`} onClick={onMenu}>
          {menuStyle === 'chevron' ? <IconChevronRight size={20} /> : <IconDots size={20} />}
        </button>
      )}
    </section>
  );
}

/** Native modal dialog: traps focus, closes on Esc and restores focus to the opener. */
export function Dialog({ open, onClose, title, children, actions, className = '' }: { open: boolean; onClose: () => void; title: string; children?: ReactNode; actions?: ReactNode; className?: string }) {
  const ref = useRef<HTMLDialogElement>(null);
  const opener = useRef<Element | null>(null);
  const titleId = useId();
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      opener.current = document.activeElement;
      d.showModal();
    } else if (!open && d.open) {
      d.close();
    }
  }, [open]);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    const onClosed = () => {
      onClose();
      const o = opener.current as HTMLElement | null;
      if (o && document.contains(o)) o.focus();
    };
    d.addEventListener('close', onClosed);
    return () => d.removeEventListener('close', onClosed);
  }, [onClose]);
  return (
    <dialog ref={ref} className={`dialog ${className}`} aria-labelledby={titleId}>
      {open && (
        <div className="dialog-inner">
          <h2 id={titleId} className="dialog-title">
            {title}
          </h2>
          {children}
          {actions && <div className="dialog-actions">{actions}</div>}
        </div>
      )}
    </dialog>
  );
}

export function ToastRegion() {
  const { toast, dismissToast, showToast } = useUi();
  return (
    <div className="toast-region" aria-live="polite" role="status">
      {toast && (
        <div className="toast" key={toast.id} data-testid="toast">
          <span>{toast.message}</span>
          {toast.undo && (
            <button
              type="button"
              className="toast-undo"
              onClick={(e) => {
                // One tap only: disable before running so a double tap can't fire twice.
                e.currentTarget.disabled = true;
                const result = toast.undo?.() as { kind?: string; message?: string; dateKey?: string } | undefined;
                dismissToast();
                if (result?.kind === 'refused') {
                  const d = result.dateKey;
                  showToast(result.message ?? 'Not undone.', undefined, d ? { label: 'Review', run: () => navigate(`/plan?d=${d}`) } : undefined);
                }
              }}
            >
              Undo
            </button>
          )}
          {toast.action && (
            <button
              type="button"
              className="toast-undo"
              onClick={() => {
                toast.action?.run();
                dismissToast();
              }}
            >
              {toast.action.label}
            </button>
          )}
          <button type="button" className="toast-close" aria-label="Dismiss" onClick={dismissToast}>
            ×
          </button>
        </div>
      )}
    </div>
  );
}

export function Unavailable({ what = 'This day' }: { what?: string }) {
  return (
    <div className="notice notice-offline" role="status">
      <strong>Not available offline</strong>
      <p>{what} hasn’t been saved on this phone yet. Reconnect to load it.</p>
    </div>
  );
}

export function EditLink({ onClick, label = 'Edit recipe', variant = 'light' }: { onClick: () => void; label?: string; variant?: 'light' | 'primary' }) {
  return (
    <button type="button" className={variant === 'light' ? 'pill-btn light' : 'pill-btn primary'} onClick={onClick}>
      <IconPencil size={18} /> {label}
    </button>
  );
}
