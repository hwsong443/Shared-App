import { useEffect, useState } from 'react';
import { addExtra, deleteExtra, excludeRow, setItemState, updateExtra } from '../data/actions';
import { useStore, useToday, useUi } from '../data/context';
import { useDay } from '../data/hooks';
import { addDays, formatAccessible, formatShort } from '../domain/dates';
import { parseQuantity } from '../domain/rational';
import { adjustPatch, parseRowAmount, purchasePatch, rowInputUnit, type GeneratedRow, type ShoppingRow } from '../domain/shopping';
import { EDITOR_UNITS, formatAmount, unitLabel } from '../domain/units';
import { Dialog, PageTitle, Progress, SyncBadge, Unavailable } from '../ui/components';
import { IconCalendar, IconChevronLeft, IconChevronRight, IconPlus } from '../ui/icons';
import { navPlacement, useLayout } from '../ui/layout';
import { navigate } from '../ui/router';
import { ShopRow } from './DayParts';
import { MonthCalendar } from './Plan';

export function Shop() {
  const store = useStore();
  const layout = useLayout();
  const today = useToday();
  const { selectedDate, setSelectedDate, showToast } = useUi();
  const view = useDay(selectedDate);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<ShoppingRow | null>(null);
  const [chooser, setChooser] = useState(false);
  const [showExcluded, setShowExcluded] = useState(false);
  const unavailable = view.shoppingAvailability === 'unavailable';
  useEffect(() => {
    store.setViewUnavailable(unavailable);
    return () => store.setViewUnavailable(false);
  }, [store, unavailable]);
  const s = view.shopping;
  const wide = layout !== 'phone' && layout !== 'folded';
  const inlineHeader = layout === 'landscape' || layout === 'split';

  const dateSelector = (
    <div className="date-selector" role="group" aria-label="Shopping date">
      <button type="button" aria-label="Previous day" onClick={() => setSelectedDate(addDays(selectedDate, -1))}>
        <IconChevronLeft size={22} />
      </button>
      <button type="button" className="date-label" onClick={() => setChooser(true)} aria-label={`${formatAccessible(selectedDate)}. Choose date`} data-testid="shop-date">
        {!inlineHeader && <IconCalendar size={22} />} {formatShort(selectedDate)}
      </button>
      <button type="button" aria-label="Next day" onClick={() => setSelectedDate(addDays(selectedDate, 1))}>
        <IconChevronRight size={22} />
      </button>
    </div>
  );
  const addButton = (
    <button type="button" className={`pill-btn primary${inlineHeader ? '' : ' wide add-item'}`} onClick={() => setAdding(true)} data-testid="add-item">
      <IconPlus size={22} /> Add item
    </button>
  );

  return (
    <div className={`page shop shop-${layout}`} data-testid="shop">
      <header className={`page-head${inlineHeader ? ' shop-inline-head' : ''}`}>
        <PageTitle>Shopping</PageTitle>
        {inlineHeader ? (
          <>
            {dateSelector}
            {addButton}
          </>
        ) : navPlacement(layout) === 'bottom' ? (
          // With a rail, the rail's status control is the single sync status (and the way to Settings).
          <SyncBadge />
        ) : null}
      </header>
      {!inlineHeader && dateSelector}
      {selectedDate !== today && (
        <button type="button" className="text-btn back-today" onClick={() => setSelectedDate(today)}>
          Back to today
        </button>
      )}
      {unavailable && <Unavailable what="This day’s shopping list" />}
      {!unavailable && !s && <p className="muted-text">Loading…</p>}
      {s && (
        <>
          <div className="progress-row">
            <span className="bought-count" data-testid="bought-count">
              {s.boughtCount} of {s.includedCount} bought
            </span>
            <Progress done={s.boughtCount} total={s.includedCount} />
          </div>
          {s.includedCount === 0 ? (
            <div className="empty">
              <p>Nothing to buy for {formatShort(selectedDate)} yet.</p>
              <button type="button" className="pill-btn soft" onClick={() => navigate('/plan')}>
                Plan meals
              </button>
            </div>
          ) : (
            <ul className={`shop-list full${wide ? ' cards two-col' : ''}`} data-testid="shop-list">
              {s.rows.map((r) => (
                <ShopRow key={r.key} row={r} dateKey={selectedDate} sourceStyle={wide ? 'names' : 'tags'} onDetails={setEditing} />
              ))}
            </ul>
          )}
          {s.excludedRows.length > 0 && (
            <div className="excluded">
              <button type="button" className="text-btn" aria-expanded={showExcluded} onClick={() => setShowExcluded(!showExcluded)}>
                Removed for this day ({s.excludedRows.length})
              </button>
              {showExcluded && (
                <ul className="excluded-list">
                  {s.excludedRows.map((r) => (
                    <li key={r.key}>
                      <span>
                        {r.label} <span className="muted-text">{r.needLabel}</span>
                      </span>
                      <button type="button" className="pill-btn soft small" onClick={() => setItemState(store, selectedDate, r.key, { excluded: false }, `Restored ${r.label}`)}>
                        Restore
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </>
      )}
      {!inlineHeader && !unavailable && <div className="sticky-save">{addButton}</div>}
      {adding && <AddItemDialog dateKey={selectedDate} onClose={() => setAdding(false)} />}
      {editing && (
        <RowDialog
          row={editing}
          dateKey={selectedDate}
          onClose={() => setEditing(null)}
          onRemoved={(label, undo) => showToast(`Removed ${label} from ${formatShort(selectedDate)}`, undo)}
        />
      )}
      <Dialog open={chooser} onClose={() => setChooser(false)} title="Shopping date" className="sheet">
        <MonthCalendar
          selected={selectedDate}
          today={today}
          onSelect={(d) => {
            setSelectedDate(d);
            setChooser(false);
          }}
        />
        <div className="dialog-actions">
          <button type="button" className="pill-btn soft" onClick={() => setChooser(false)}>
            Close
          </button>
        </div>
      </Dialog>
    </div>
  );
}

function AmountFields({ qty, unit, text, onChange }: { qty: string; unit: string; text: string | null; onChange: (v: { qty: string; unit: string; text: string | null }) => void }) {
  return (
    <div className="field-row">
      {text === null ? (
        <label className="field">
          <span>Quantity (optional)</span>
          <input inputMode="decimal" value={qty} onChange={(e) => onChange({ qty: e.target.value, unit, text })} />
        </label>
      ) : (
        <label className="field">
          <span>Amount</span>
          <input value={text} onChange={(e) => onChange({ qty: '', unit: '', text: e.target.value })} placeholder="e.g. a few" />
        </label>
      )}
      <label className="field">
        <span>Unit</span>
        <select
          value={text !== null ? '__text__' : unit}
          onChange={(e) => (e.target.value === '__text__' ? onChange({ qty: '', unit: '', text: text ?? '' }) : onChange({ qty, unit: e.target.value, text: null }))}
        >
          {EDITOR_UNITS.map((u) => (
            <option key={u} value={u}>
              {u === '' ? '(none)' : u === 'l' ? 'L' : unitLabel(u, null)}
            </option>
          ))}
          <option value="__text__">other…</option>
        </select>
      </label>
    </div>
  );
}

function AddItemDialog({ dateKey, onClose }: { dateKey: string; onClose: () => void }) {
  const store = useStore();
  const [name, setName] = useState('');
  const [amt, setAmt] = useState<{ qty: string; unit: string; text: string | null }>({ qty: '', unit: '', text: null });
  const [error, setError] = useState<string | null>(null);
  const submit = () => {
    const n = name.trim();
    if (!n) return setError('Enter an item name.');
    if (amt.qty.trim() && !parseQuantity(amt.qty)?.isPositive()) return setError('Enter a quantity like 2, 0.5 or 1/2, or leave it blank.');
    addExtra(store, dateKey, { name: n.slice(0, 200), qty: amt.qty.trim() || null, unit: amt.qty.trim() ? amt.unit : '', text: amt.text?.trim() ? amt.text.trim().slice(0, 60) : null });
    onClose();
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title={`Add item for ${formatShort(dateKey)}`}
      actions={
        <>
          <button type="button" className="text-btn" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="pill-btn primary" onClick={submit}>
            Add item
          </button>
        </>
      }
    >
      <form
        className="dialog-form"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <label className="field">
          <span>Item</span>
          <input value={name} onChange={(e) => setName(e.target.value)} autoFocus autoComplete="off" />
        </label>
        <AmountFields {...amt} onChange={setAmt} />
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
      </form>
    </Dialog>
  );
}

function RowDialog({ row, dateKey, onClose, onRemoved }: { row: ShoppingRow; dateKey: string; onClose: () => void; onRemoved: (label: string, undo: () => void) => void }) {
  if (row.kind === 'extra') return <ExtraDialog row={row} onClose={onClose} onRemoved={onRemoved} />;
  return <GeneratedDialog row={row} dateKey={dateKey} onClose={onClose} onRemoved={onRemoved} />;
}

function GeneratedDialog({ row, dateKey, onClose, onRemoved }: { row: GeneratedRow; dateKey: string; onClose: () => void; onRemoved: (label: string, undo: () => void) => void }) {
  const store = useStore();
  const unit = rowInputUnit(row.dimKey);
  const quantified = row.need !== null;
  const [bought, setBought] = useState(row.purchased.isPositive() ? row.purchased.toDecimalString(2) : '');
  const [need, setNeed] = useState(row.need ? row.need.toDecimalString(2) : '');
  const [error, setError] = useState<string | null>(null);
  const save = () => {
    if (!quantified) return onClose();
    const b = bought.trim() ? parseRowAmount(bought, row.dimKey) : null;
    const n = need.trim() ? parseRowAmount(need, row.dimKey) : null;
    if (bought.trim() && !b) return setError(`Enter the amount bought in ${unit || 'units'}.`);
    if (!n) return setError(`Enter the amount needed in ${unit || 'units'}.`);
    const patch: Record<string, unknown> = {};
    const newBought = b ? purchasePatch(b).purchased : null;
    if (newBought !== (row.purchased.isPositive() ? row.purchased.toCanonical() : null)) patch.purchased = newBought;
    if (row.need && !n.eq(row.need)) Object.assign(patch, adjustPatch(row, n));
    if (Object.keys(patch).length) setItemState(store, dateKey, row.key, patch, `Updated ${row.label}`);
    onClose();
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title={row.label}
      actions={
        <>
          <button
            type="button"
            className="text-btn danger"
            onClick={() => {
              const undo = excludeRow(store, dateKey, row);
              onRemoved(row.label, undo);
              onClose();
            }}
          >
            Remove for this day
          </button>
          <button type="button" className="pill-btn primary" onClick={save}>
            Done
          </button>
        </>
      }
    >
      <div className="dialog-form">
        <p className="muted-text">
          For {row.sources.map((s) => `${s.recipeName} (${s.slot})`).join(', ')}. Changes here affect only {formatShort(dateKey)} — the recipes stay the same.
        </p>
        {quantified ? (
          <>
            <p>
              Recipes need <strong>{row.baseNeed ? formatAmount(row.baseNeed, row.dimKey, { hideWhole: true }) : ''}</strong>
              {row.adjusted && <> · adjusted to <strong>{row.needLabel}</strong></>}
            </p>
            <label className="field">
              <span>Need for this day{unit ? ` (${unit})` : ''}</span>
              <input inputMode="decimal" value={need} onChange={(e) => setNeed(e.target.value)} />
            </label>
            <label className="field">
              <span>Bought so far{unit ? ` (${unit})` : ''}</span>
              <input inputMode="decimal" value={bought} onChange={(e) => setBought(e.target.value)} placeholder="0" />
            </label>
            {row.adjusted && (
              <button type="button" className="text-btn" onClick={() => (setItemState(store, dateKey, row.key, { adjust: null }, `Reset ${row.label}`), onClose())}>
                Reset to recipe amount
              </button>
            )}
          </>
        ) : (
          <p>Amount: {row.needLabel}</p>
        )}
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
      </div>
    </Dialog>
  );
}

function ExtraDialog({ row, onClose, onRemoved }: { row: Extract<ShoppingRow, { kind: 'extra' }>; onClose: () => void; onRemoved: (label: string, undo: () => void) => void }) {
  const store = useStore();
  const extra = store.extras.get(row.id);
  const [name, setName] = useState(extra?.name ?? row.label);
  const [amt, setAmt] = useState<{ qty: string; unit: string; text: string | null }>({ qty: extra?.qty ?? '', unit: extra?.unit ?? '', text: extra?.text ?? null });
  const [error, setError] = useState<string | null>(null);
  if (!extra) return null;
  const save = () => {
    if (!name.trim()) return setError('Enter an item name.');
    if (amt.qty.trim() && !parseQuantity(amt.qty)?.isPositive()) return setError('Enter a valid quantity or leave it blank.');
    updateExtra(store, extra, { name: name.trim().slice(0, 200), qty: amt.qty.trim() || null, unit: amt.qty.trim() ? amt.unit : '', text: amt.text?.trim() ? amt.text.trim().slice(0, 60) : null }, `Edited ${name}`);
    onClose();
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title="Edit item"
      actions={
        <>
          <button
            type="button"
            className="text-btn danger"
            onClick={() => {
              const undo = deleteExtra(store, extra);
              onRemoved(extra.name, undo);
              onClose();
            }}
          >
            Remove
          </button>
          <button type="button" className="pill-btn primary" onClick={save}>
            Save
          </button>
        </>
      }
    >
      <div className="dialog-form">
        <label className="field">
          <span>Item</span>
          <input value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <AmountFields {...amt} onChange={setAmt} />
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
      </div>
    </Dialog>
  );
}
