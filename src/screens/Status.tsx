import type { ReactNode } from 'react';
import { DinnerArt } from '../ui/Art';

export function Splash() {
  return (
    <div className="splash" role="status" aria-live="polite">
      <div className="splash-mark" aria-hidden="true">
        <DinnerArt />
      </div>
      <p>Opening your planner…</p>
    </div>
  );
}

export function StatusScreen({ title, children, action }: { title: string; children: ReactNode; action?: { label: string; onClick: () => void } }) {
  return (
    <div className="status-screen">
      <div className="status-card">
        <h1 className="page-title" tabIndex={-1}>
          {title}
        </h1>
        <div className="status-body">{children}</div>
        {action && (
          <button type="button" className="pill-btn primary wide" onClick={action.onClick}>
            {action.label}
          </button>
        )}
      </div>
    </div>
  );
}
