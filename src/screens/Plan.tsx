import { useEffect, useMemo, useState } from 'react';
import { useStore, useToday, useUi } from '../data/context';
import { useDay, useMealsRange } from '../data/hooks';
import { mealId } from '../data/paths';
import {
  addMonths,
  formatAccessible,
  formatLong,
  formatLongWithYear,
  formatMonth,
  formatWeekday,
  formatWeekdayShort,
  isValidDateKey,
  keyToUtc,
  monthGrid,
  monthOf,
  shiftMonthKeepDay,
  weekKeys,
} from '../domain/dates';
import { Dialog, PageTitle, RoundButton, Unavailable } from '../ui/components';
import { IconCalendar, IconChevronDown, IconChevronLeft, IconChevronRight } from '../ui/icons';
import { useLayout } from '../ui/layout';
import { navigate, useLocation } from '../ui/router';
import { DayMeals, ShoppingLink } from './DayParts';

export function Plan() {
  const store = useStore();
  const layout = useLayout();
  const today = useToday();
  const { selectedDate, setSelectedDate } = useUi();
  const { query } = useLocation();
  // Deep links such as /plan?d=2026-12-16 (e.g. "Review" after a refused Undo) select that date.
  const linked = query.get('d');
  useEffect(() => {
    if (linked && isValidDateKey(linked) && linked !== selectedDate) setSelectedDate(linked);
    if (linked) navigate('/plan', { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linked]);
  const view = useDay(selectedDate);
  const [chooser, setChooser] = useState(false);
  const unavailable = view.availability === 'unavailable';
  useEffect(() => {
    store.setViewUnavailable(unavailable);
    return () => store.setViewUnavailable(false);
  }, [store, unavailable]);
  const { year, month } = monthOf(selectedDate);

  const day = (
    <>
      {unavailable ? <Unavailable /> : <DayMeals view={view} />}
      {!unavailable && <ShoppingLink view={view} />}
    </>
  );

  if (layout === 'split') {
    return (
      <div className="page two-pane plan-split" data-testid="plan">
        <div className="pane">
          <header className="page-head">
            <PageTitle>Plan</PageTitle>
            <button type="button" className="pill-btn outline" onClick={() => setSelectedDate(today)} disabled={selectedDate === today}>
              Today
            </button>
          </header>
          <MonthCalendar selected={selectedDate} onSelect={setSelectedDate} today={today} />
          <p className="caption">Select a day to plan your meals</p>
        </div>
        <div className="pane">
          <header className="day-head">
            <h2 className="page-title as-h1">{formatWeekday(selectedDate)}</h2>
            <p className="page-sub">{formatLongWithYear(selectedDate)}</p>
          </header>
          {day}
        </div>
      </div>
    );
  }

  if (layout === 'tablet') {
    return (
      <div className="page plan-tablet" data-testid="plan">
        <header className="page-head">
          <PageTitle>Plan</PageTitle>
          <button type="button" className="pill-btn outline" onClick={() => setSelectedDate(today)} disabled={selectedDate === today}>
            Today
          </button>
        </header>
        <MonthCalendar selected={selectedDate} onSelect={setSelectedDate} today={today} />
        <h2 className="section-title day-title">{formatLong(selectedDate)}</h2>
        {day}
      </div>
    );
  }

  return (
    <div className="page plan-compact" data-testid="plan">
      <header className="page-head">
        <PageTitle>Plan</PageTitle>
        {layout === 'landscape' ? (
          <div className="month-nav pill-outline">
            <button type="button" aria-label="Previous month" onClick={() => setSelectedDate(shiftMonthKeepDay(selectedDate, -1))}>
              <IconChevronLeft size={20} />
            </button>
            <button type="button" className="month-label" onClick={() => setChooser(true)} aria-label={`Choose date, ${formatMonth(year, month)}`}>
              {formatMonth(year, month)}
            </button>
            <button type="button" aria-label="Next month" onClick={() => setSelectedDate(shiftMonthKeepDay(selectedDate, 1))}>
              <IconChevronRight size={20} />
            </button>
          </div>
        ) : (
          <button type="button" className="pill-btn outline month-chooser" onClick={() => setChooser(true)} aria-haspopup="dialog">
            <IconCalendar size={18} /> {formatMonth(year, month)} <IconChevronDown size={16} />
          </button>
        )}
      </header>
      <WeekStrip selected={selectedDate} onSelect={setSelectedDate} today={today} />
      {selectedDate !== today && (
        <button type="button" className="pill-btn soft back-today" onClick={() => setSelectedDate(today)}>
          Back to today
        </button>
      )}
      {layout === 'phone' && <h2 className="section-title day-title">{formatLong(selectedDate)}</h2>}
      {day}
      <Dialog open={chooser} onClose={() => setChooser(false)} title="Choose a date" className="sheet">
        <MonthCalendar
          selected={selectedDate}
          today={today}
          onSelect={(d) => {
            setSelectedDate(d);
            setChooser(false);
          }}
        />
        <div className="dialog-actions">
          <button type="button" className="text-btn" onClick={() => (setSelectedDate(today), setChooser(false))}>
            Today
          </button>
          <button type="button" className="pill-btn soft" onClick={() => setChooser(false)}>
            Close
          </button>
        </div>
      </Dialog>
    </div>
  );
}

function WeekStrip({ selected, onSelect, today }: { selected: string; onSelect: (d: string) => void; today: string }) {
  const store = useStore();
  const keys = weekKeys(selected);
  return (
    <div className="week-strip-wrap">
      <ul className="week-strip" aria-label="Week">
        {keys.map((k) => {
          const planned = (['lunch', 'dinner'] as const).filter((s) => store.meals.get(mealId(k, s))?.recipeId);
          return (
            <li key={k}>
              <button
                type="button"
                className={`day-btn${k === selected ? ' selected' : ''}${k === today ? ' today' : ''}`}
                aria-pressed={k === selected}
                aria-current={k === today ? 'date' : undefined}
                aria-label={`${formatAccessible(k)}${planned.length ? `, ${planned.join(' and ')} planned` : ''}`}
                onClick={() => onSelect(k)}
              >
                <span className="dow">{formatWeekdayShort(k)}</span>
                <span className="dom">{keyToUtc(k).getUTCDate()}</span>
                <span className="dots" aria-hidden="true">
                  {planned.map((s) => (
                    <i key={s} className={s} />
                  ))}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function MonthCalendar({ selected, onSelect, today }: { selected: string; onSelect: (d: string) => void; today: string }) {
  const store = useStore();
  const [view, setView] = useState(() => monthOf(selected));
  useEffect(() => setView(monthOf(selected)), [selected]);
  // 8c: the grid and base accessible labels depend only on the displayed month.
  const weeks = useMemo(() => monthGrid(view.year, view.month), [view.year, view.month]);
  const labels = useMemo(() => new Map(weeks.flat().map((d) => [d.key, formatAccessible(d.key)])), [weeks]);
  useMealsRange(weeks[0]![0]!.key, weeks.at(-1)![6]!.key);
  const go = (delta: number) => setView(addMonths(view.year, view.month, delta));
  return (
    <section className="calendar" aria-label={formatMonth(view.year, view.month)} data-testid="month-calendar">
      <div className="calendar-head">
        <h2 className="section-title">{formatMonth(view.year, view.month)}</h2>
        <div className="head-actions">
          <RoundButton label="Previous month" className="small" onClick={() => go(-1)}>
            <IconChevronLeft size={18} />
          </RoundButton>
          <RoundButton label="Next month" className="small" onClick={() => go(1)}>
            <IconChevronRight size={18} />
          </RoundButton>
        </div>
      </div>
      <table className="calendar-grid" role="grid">
        <thead>
          <tr>
            {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => (
              <th key={d} scope="col" abbr={d}>
                {d}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {weeks.map((w) => (
            <tr key={w[0]!.key}>
              {w.map((d) => {
                const planned = (['lunch', 'dinner'] as const).filter((s) => store.meals.get(mealId(d.key, s))?.recipeId);
                return (
                  <td key={d.key}>
                    <button
                      type="button"
                      className={`cal-day${d.inMonth ? '' : ' out'}${d.key === selected ? ' selected' : ''}${d.key === today ? ' today' : ''}`}
                      aria-pressed={d.key === selected}
                      aria-current={d.key === today ? 'date' : undefined}
                      aria-label={`${labels.get(d.key)}${planned.length ? `, ${planned.join(' and ')} planned` : ''}`}
                      onClick={() => onSelect(d.key)}
                    >
                      {d.day}
                      <span className="dots" aria-hidden="true">
                        {planned.map((s) => (
                          <i key={s} className={s} />
                        ))}
                      </span>
                    </button>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
