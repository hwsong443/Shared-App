import { describe, expect, it } from 'vitest';
import {
  addDays, daysBetween, formatLong, formatMonth, formatShort, isValidDateKey, monthGrid,
  shiftMonthKeepDay, startOfWeek, todayKey, weekKeys,
} from '../../src/domain/dates';
import { itemDocId } from '../../src/domain/shopping';

describe('household calendar dates', () => {
  it('uses the household zone, not the UTC date', () => {
    // 23:30 UTC on 15 Dec is already 16 Dec in Auckland, still 15 Dec in London.
    const t = new Date('2026-12-15T23:30:00Z');
    expect(todayKey('Europe/London', t)).toBe('2026-12-15');
    expect(todayKey('Pacific/Auckland', t)).toBe('2026-12-16');
    expect(todayKey('America/Los_Angeles', t)).toBe('2026-12-15');
  });

  it('handles midnight in the zone', () => {
    expect(todayKey('Europe/London', new Date('2026-07-01T22:59:59Z'))).toBe('2026-07-01');
    expect(todayKey('Europe/London', new Date('2026-07-01T23:00:00Z'))).toBe('2026-07-02'); // BST midnight
  });

  it('day arithmetic is stable across DST changes', () => {
    expect(addDays('2026-03-28', 1)).toBe('2026-03-29'); // UK clocks go forward 29 Mar 2026
    expect(addDays('2026-03-29', 1)).toBe('2026-03-30');
    expect(addDays('2026-10-24', 1)).toBe('2026-10-25'); // clocks go back 25 Oct 2026
    expect(addDays('2026-10-25', 1)).toBe('2026-10-26');
    expect(daysBetween('2026-03-01', '2026-04-01')).toBe(31);
  });

  it('handles year boundaries and leap days', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(addDays('2028-02-29', 1)).toBe('2028-03-01');
    expect(isValidDateKey('2028-02-29')).toBe(true);
    expect(isValidDateKey('2027-02-29')).toBe(false);
    expect(isValidDateKey('2026-13-01')).toBe(false);
    expect(isValidDateKey('2026-12-15T00:00')).toBe(false);
  });

  it('clamps month changes', () => {
    expect(shiftMonthKeepDay('2026-01-31', 1)).toBe('2026-02-28');
    expect(shiftMonthKeepDay('2028-01-31', 1)).toBe('2028-02-29');
    expect(shiftMonthKeepDay('2026-12-15', 1)).toBe('2027-01-15');
    expect(shiftMonthKeepDay('2026-01-15', -1)).toBe('2025-12-15');
  });

  it('weeks start on Monday', () => {
    expect(startOfWeek('2026-12-15')).toBe('2026-12-14');
    expect(startOfWeek('2026-12-20')).toBe('2026-12-14');
    expect(weekKeys('2026-12-15')).toEqual(['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19', '2026-12-20']);
  });

  it('December 2026 grid matches the reference: 30 Nov to 3 Jan, five weeks', () => {
    const g = monthGrid(2026, 12);
    expect(g).toHaveLength(5);
    expect(g[0]![0]).toEqual({ key: '2026-11-30', inMonth: false, day: 30 });
    expect(g[4]![6]).toEqual({ key: '2027-01-03', inMonth: false, day: 3 });
  });

  it('formats in UK English', () => {
    expect(formatLong('2026-12-15')).toBe('Tuesday, 15 December');
    expect(formatShort('2026-12-15')).toBe('Tue, 15 Dec');
    expect(formatMonth(2026, 12)).toBe('December 2026');
  });

  it('shopping keys are date-scoped so tomorrow starts independent', () => {
    expect(itemDocId('2026-12-15', 'basil|u:bunch')).not.toBe(itemDocId('2026-12-16', 'basil|u:bunch'));
  });
});
