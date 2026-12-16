/**
 * Calendar-date keys (YYYY-MM-DD) in the household time zone.
 * Calendar arithmetic is done on UTC-midnight dates, which have no DST,
 * so adding days or months never drifts. The household zone is only used to
 * decide which calendar day "now" is.
 */

const KEY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isValidDateKey(key: string): boolean {
  const m = KEY_RE.exec(key);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (y < 2000 || y > 2200 || mo < 1 || mo > 12 || d < 1) return false;
  return d <= daysInMonth(y, mo);
}

export function daysInMonth(year: number, month1: number): number {
  return new Date(Date.UTC(year, month1, 0)).getUTCDate();
}

export function keyToUtc(key: string): Date {
  const m = KEY_RE.exec(key);
  if (!m) throw new RangeError(`Invalid date key: ${key}`);
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
}

export function utcToKey(d: Date): string {
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

const zoneFormatters = new Map<string, Intl.DateTimeFormat>();

/** The calendar day it currently is in `timeZone` (never sliced from a UTC ISO string). */
export function todayKey(timeZone: string, now: Date = new Date()): string {
  let f = zoneFormatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
    zoneFormatters.set(timeZone, f);
  }
  const parts = f.formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

export function addDays(key: string, n: number): string {
  const d = keyToUtc(key);
  d.setUTCDate(d.getUTCDate() + n);
  return utcToKey(d);
}

export function compareKeys(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function daysBetween(a: string, b: string): number {
  return Math.round((keyToUtc(b).getTime() - keyToUtc(a).getTime()) / 86_400_000);
}

/** 0 = Monday … 6 = Sunday. */
export function weekdayMondayFirst(key: string): number {
  return (keyToUtc(key).getUTCDay() + 6) % 7;
}

export function startOfWeek(key: string): string {
  return addDays(key, -weekdayMondayFirst(key));
}

export function weekKeys(key: string): string[] {
  const start = startOfWeek(key);
  return Array.from({ length: 7 }, (_, i) => addDays(start, i));
}

export function monthOf(key: string): { year: number; month: number } {
  const d = keyToUtc(key);
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1 };
}

export function monthStartKey(year: number, month: number): string {
  return utcToKey(new Date(Date.UTC(year, month - 1, 1)));
}

export function addMonths(year: number, month: number, delta: number): { year: number; month: number } {
  const idx = year * 12 + (month - 1) + delta;
  return { year: Math.floor(idx / 12), month: (idx % 12) + 1 };
}

/** Moves a date by whole months, clamping the day (31 Jan + 1 month = 28/29 Feb). */
export function shiftMonthKeepDay(key: string, delta: number): string {
  const { year, month } = monthOf(key);
  const day = keyToUtc(key).getUTCDate();
  const t = addMonths(year, month, delta);
  const clamped = Math.min(day, daysInMonth(t.year, t.month));
  return utcToKey(new Date(Date.UTC(t.year, t.month - 1, clamped)));
}

export interface GridDay {
  key: string;
  inMonth: boolean;
  day: number;
}

/** Monday-first month grid with only as many weeks as the month needs (4–6). */
export function monthGrid(year: number, month: number): GridDay[][] {
  const first = monthStartKey(year, month);
  const last = utcToKey(new Date(Date.UTC(year, month, 0)));
  let cursor = startOfWeek(first);
  const weeks: GridDay[][] = [];
  while (compareKeys(cursor, last) <= 0) {
    const week: GridDay[] = [];
    for (let i = 0; i < 7; i++) {
      const d = keyToUtc(cursor);
      week.push({ key: cursor, inMonth: d.getUTCMonth() + 1 === month, day: d.getUTCDate() });
      cursor = addDays(cursor, 1);
    }
    weeks.push(week);
  }
  return weeks;
}

const fmt = (opts: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-GB', { ...opts, timeZone: 'UTC' });
const longYearFmt = fmt({ day: 'numeric', month: 'long', year: 'numeric' });
const monthFmt = fmt({ month: 'long', year: 'numeric' });
const weekdayLong = fmt({ weekday: 'long' });
const weekdayShort = fmt({ weekday: 'short' });
const monthLong = fmt({ month: 'long' });
const monthShort = fmt({ month: 'short' });

/** "Tuesday, 15 December" */
export function formatLong(key: string): string {
  const d = keyToUtc(key);
  return `${weekdayLong.format(d)}, ${d.getUTCDate()} ${monthLong.format(d)}`;
}
/** "15 December 2026" */
export function formatLongWithYear(key: string): string {
  return longYearFmt.format(keyToUtc(key));
}
/** "Tue, 15 Dec" */
export function formatShort(key: string): string {
  const d = keyToUtc(key);
  return `${weekdayShort.format(d)}, ${d.getUTCDate()} ${monthShort.format(d)}`;
}
export function formatWeekday(key: string): string {
  return weekdayLong.format(keyToUtc(key));
}
export function formatWeekdayShort(key: string): string {
  return weekdayShort.format(keyToUtc(key));
}
/** "December 2026" */
export function formatMonth(year: number, month: number): string {
  return monthFmt.format(new Date(Date.UTC(year, month - 1, 1)));
}
/** Full accessible label, e.g. "Tuesday 15 December 2026". */
export function formatAccessible(key: string): string {
  return `${formatWeekday(key)} ${formatLongWithYear(key)}`;
}
