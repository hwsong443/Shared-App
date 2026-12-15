import { useEffect } from 'react';
import { useStore, useToday, useUi } from '../data/context';
import { useDay } from '../data/hooks';
import { addDays, formatLong, formatWeekday } from '../domain/dates';
import { PageTitle, RoundButton, Unavailable } from '../ui/components';
import { IconChevronLeft, IconChevronRight } from '../ui/icons';
import { useLayout } from '../ui/layout';
import { DayMeals, ShoppingPreview } from './DayParts';

export function dayHeading(date: string, today: string): string {
  if (date === today) return 'Today';
  if (date === addDays(today, 1)) return 'Tomorrow';
  if (date === addDays(today, -1)) return 'Yesterday';
  return formatWeekday(date);
}

export function Today() {
  const store = useStore();
  const today = useToday();
  const layout = useLayout();
  const { selectedDate, setSelectedDate } = useUi();
  const view = useDay(selectedDate);
  const unavailable = view.availability === 'unavailable';
  useEffect(() => {
    store.setViewUnavailable(unavailable);
    return () => store.setViewUnavailable(false);
  }, [store, unavailable]);

  const split = layout === 'split';
  return (
    <div className={`page today${split ? ' two-pane' : ''}`} data-testid="today">
      <div className="pane">
        <header className="page-head">
          <div>
            <PageTitle>{dayHeading(selectedDate, today)}</PageTitle>
            <p className="page-sub" data-testid="day-label">
              {formatLong(selectedDate)}
            </p>
          </div>
          <div className="head-actions">
            <RoundButton label="Previous day" onClick={() => setSelectedDate(addDays(selectedDate, -1))}>
              <IconChevronLeft />
            </RoundButton>
            <RoundButton label="Next day" onClick={() => setSelectedDate(addDays(selectedDate, 1))}>
              <IconChevronRight />
            </RoundButton>
          </div>
        </header>
        {selectedDate !== today && (
          <button type="button" className="pill-btn soft back-today" onClick={() => setSelectedDate(today)}>
            Back to today
          </button>
        )}
        {unavailable ? <Unavailable /> : <DayMeals view={view} cornerOpens={layout === 'phone'} />}
        {!split && !unavailable && (
          <ShoppingPreview
            view={view}
            maxRows={layout === 'phone' ? 3 : layout === 'folded' ? 2 : undefined}
            showRows={layout !== 'landscape'}
            twoColumn={layout === 'tablet'}
          />
        )}
      </div>
      {split && !unavailable && (
        <div className="pane">
          <ShoppingPreview view={view} twoColumn={false} />
        </div>
      )}
    </div>
  );
}
