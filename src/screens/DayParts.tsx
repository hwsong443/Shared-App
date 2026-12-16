import { useState } from 'react';
import { tickRow, updateExtra } from '../data/actions';
import { useStore } from '../data/context';
import type { DayView, SlotView } from '../data/hooks';
import type { ShoppingRow } from '../domain/shopping';
import type { Slot } from '../domain/types';
import { MealCard, Progress, Unavailable } from '../ui/components';
import { IconBag, IconCheck, IconChevronRight, IconMoon, IconSun } from '../ui/icons';
import { navigate } from '../ui/router';
import { SlotMenu, openPinned } from './SlotActions';

export function DayMeals({ view, cornerOpens = false }: { view: DayView; cornerOpens?: boolean }) {
  const store = useStore();
  const [menu, setMenu] = useState<Slot | null>(null);
  const card = (s: SlotView) => (
    <MealCard
      key={s.slot}
      slot={s.slot}
      title={s.version?.name}
      minutes={s.version?.minutes}
      servings={s.meal?.servings ?? undefined}
      status={s.status}
      onRetry={s.meal?.versionId ? () => store.retryVersions([s.meal!.versionId!]) : undefined}
      onOpen={() => openPinned(s)}
      onChoose={() => navigate(`/plan/choose/${s.slot}`)}
      onMenu={s.meal ? () => (cornerOpens ? openPinned(s) : setMenu(s.slot)) : undefined}
      menuStyle={cornerOpens ? 'chevron' : 'dots'}
    />
  );
  return (
    <div className="meal-grid">
      {card(view.slots.lunch)}
      {card(view.slots.dinner)}
      {menu && <SlotMenu view={view.slots[menu]} dateKey={view.dateKey} open onClose={() => setMenu(null)} />}
    </div>
  );
}

export function SourceTags({ slots }: { slots: Slot[] }) {
  return (
    <span className="sources">
      {slots.includes('lunch') && (
        <span className="src lunch">
          <IconSun size={16} /> Lunch
        </span>
      )}
      {slots.includes('dinner') && (
        <span className="src dinner">
          <IconMoon size={14} /> Dinner
        </span>
      )}
    </span>
  );
}

/** One checklist row with an accessible circular checkbox. */
export function ShopRow({ row, dateKey, onDetails, sourceStyle = 'tags' }: { row: ShoppingRow; dateKey: string; onDetails?: (row: ShoppingRow) => void; sourceStyle?: 'tags' | 'names' | 'none' }) {
  const store = useStore();
  const toggle = () => {
    if (row.kind === 'generated') tickRow(store, dateKey, row, !row.complete);
    else {
      const extra = store.extras.get(row.id);
      if (extra) updateExtra(store, extra, { purchased: !row.complete }, row.complete ? `Unticked ${row.label}` : `Bought ${row.label}`);
    }
  };
  const amount = row.kind === 'generated' ? row.needLabel : row.amountLabel;
  const srcNames = row.kind === 'generated' ? [...new Set(row.sources.map((s) => s.recipeName))].join(', ') : 'Added item';
  return (
    <li className={`shop-row${row.complete ? ' done' : ''}${row.kind === 'generated' && row.partial ? ' partial' : ''}`} data-testid="shop-row" data-key={row.key}>
      <label className="tick">
        <input type="checkbox" checked={row.complete} onChange={toggle} aria-describedby={`amt-${row.key}`} />
        <span className="tick-circle" aria-hidden="true">
          <IconCheck size={18} />
        </span>
        <span className="shop-text">
          <span className="shop-name">{row.label}</span>
          {sourceStyle === 'tags' && row.kind === 'generated' && <SourceTags slots={row.sources.map((s) => s.slot)} />}
          {sourceStyle === 'tags' && row.kind === 'extra' && <span className="sources src-extra">Added item</span>}
          {sourceStyle === 'names' && <span className="shop-src">{srcNames}</span>}
        </span>
      </label>
      {(() => {
        const content = (
          <>
            <span className="amt-main">{amount}</span>
            {row.kind === 'generated' && row.remainingLabel && <span className="remaining">{row.remainingLabel}</span>}
            {row.kind === 'generated' && row.adjusted && <span className="remaining">adjusted</span>}
          </>
        );
        // The amount doubles as the (visible, labelled) button for editing this row.
        return onDetails ? (
          <button type="button" className="shop-amount as-button" id={`amt-${row.key}`} aria-label={`Edit ${row.label}, ${amount}`} onClick={() => onDetails(row)}>
            <span className="amt-stack">{content}</span>
            <IconChevronRight size={16} />
          </button>
        ) : (
          <span className="shop-amount" id={`amt-${row.key}`}>
            {content}
          </span>
        );
      })()}
    </li>
  );
}

/** Today's shopping preview: count, progress and tickable rows. */
export function ShoppingPreview({ view, maxRows, showRows = true, twoColumn = false }: { view: DayView; maxRows?: number; showRows?: boolean; twoColumn?: boolean }) {
  const s = view.shopping;
  const open = () => navigate('/shop');
  if (view.shoppingAvailability === 'unavailable') return <Unavailable what="This day’s shopping" />;
  const rows = s ? (maxRows ? s.rows.filter((r) => !r.complete).slice(0, maxRows) : s.rows) : [];
  return (
    <section className={`shop-preview${twoColumn ? ' two-col' : ''}`} aria-labelledby="shop-preview-title" data-testid="shop-preview">
      <div className="shop-preview-head">
        <h2 id="shop-preview-title" className="section-title">
          <a
            href="/shop"
            onClick={(e) => {
              e.preventDefault();
              open();
            }}
          >
            Shopping
          </a>
        </h2>
        {s && (
          <span className="bought-count" data-testid="bought-count">
            {s.boughtCount} of {s.includedCount} bought
          </span>
        )}
        {s && twoColumn && <Progress done={s.boughtCount} total={s.includedCount} />}
        <button type="button" className={twoColumn ? 'round-btn' : 'icon-link'} aria-label="Open full shopping list" onClick={open}>
          <IconChevronRight size={22} />
        </button>
      </div>
      {!s && <p className="muted-text">Loading…</p>}
      {s && !twoColumn && <Progress done={s.boughtCount} total={s.includedCount} />}
      {s && showRows && rows.length > 0 && (
        <ul className="shop-list">
          {rows.map((r) => (
            <ShopRow key={r.key} row={r} dateKey={view.dateKey} sourceStyle={twoColumn ? 'names' : 'none'} />
          ))}
        </ul>
      )}
      {s && s.includedCount === 0 && <p className="muted-text">Nothing to buy for this day yet.</p>}
      {s && showRows && s.includedCount > 0 && rows.length === 0 && <p className="muted-text">Everything’s bought.</p>}
    </section>
  );
}

export function ShoppingLink({ view }: { view: DayView }) {
  const s = view.shopping;
  return (
    <button type="button" className="shop-link" onClick={() => navigate('/shop')} data-testid="shop-link">
      <span className="shop-link-icon" aria-hidden="true">
        <IconBag size={20} />
      </span>
      <span className="shop-link-label">Shopping</span>
      <span className="shop-link-count">{view.shoppingAvailability === 'unavailable' ? 'Not available offline' : s ? `${s.includedCount} item${s.includedCount === 1 ? '' : 's'}` : '…'}</span>
      <IconChevronRight size={20} />
    </button>
  );
}
