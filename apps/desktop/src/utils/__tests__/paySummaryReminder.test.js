import { describe, it, expect, vi } from 'vitest';
import {
  pendingPaySummaryMonths, describePendingMonths,
  REMINDER_KEY, reminderEnabled, setReminderEnabled,
} from '../paySummaryReminder';

// A month's pay summary is due from the 15th of the following month (summaries
// arrive 10–24 days after month end). A month is done once any of its flights
// carries the paid block (blockSource 'summary').
const f = (date, paid = false) => ({ id: date, date, flightNumber: 'AC0871', ...(paid ? { blockSource: 'summary' } : {}) });
const day = (s) => new Date(`${s}T12:00:00`);

describe('pendingPaySummaryMonths', () => {
  it('asks for a month from the 15th of the next month', () => {
    const flights = [f('2026-10-04'), f('2026-11-20')];
    expect(pendingPaySummaryMonths(flights, day('2026-12-02'))).toEqual(['2026-10']);
    expect(pendingPaySummaryMonths(flights, day('2026-12-15'))).toEqual(['2026-10', '2026-11']);
  });

  it('is done with a month once any of its flights has the paid block', () => {
    const flights = [f('2026-10-04', true), f('2026-10-18'), f('2026-09-02')];
    expect(pendingPaySummaryMonths(flights, day('2026-12-02'))).toEqual(['2026-09']);
  });

  it('never asks for a month without flights', () => {
    expect(pendingPaySummaryMonths([], day('2026-12-02'))).toEqual([]);
  });

  it('keeps asking for last year in January and February, then lets it go', () => {
    const flights = [f('2026-11-03'), f('2026-12-20'), f('2027-01-05')];
    expect(pendingPaySummaryMonths(flights, day('2027-01-10'))).toEqual(['2026-11']);
    expect(pendingPaySummaryMonths(flights, day('2027-02-20'))).toEqual(['2026-11', '2026-12', '2027-01']);
    expect(pendingPaySummaryMonths(flights, day('2027-03-20'))).toEqual(['2027-01']);
  });

  it('ignores rows without a usable date', () => {
    expect(pendingPaySummaryMonths([{ id: 'x' }, f('nonsense')], day('2026-12-02'))).toEqual([]);
  });
});

describe('describePendingMonths', () => {
  it('names one, two, or a range of months', () => {
    expect(describePendingMonths(['2026-10'])).toBe('October 2026');
    expect(describePendingMonths(['2026-09', '2026-10'])).toBe('September and October 2026');
    expect(describePendingMonths(['2026-01', '2026-02', '2026-03', '2026-05'])).toBe('4 months (January to May 2026)');
    expect(describePendingMonths(['2025-12', '2026-01'])).toBe('December 2025 and January 2026');
  });
});

// The off switch is a per-device preference (like the year-globe one): it
// must never reach backups, and refused storage must leave the reminder on.
describe('reminder off switch', () => {
  it('is on by default', () => {
    localStorage.removeItem(REMINDER_KEY);
    expect(reminderEnabled()).toBe(true);
  });

  it('is off after setReminderEnabled(false) and the key holds "off"', () => {
    setReminderEnabled(false);
    expect(reminderEnabled()).toBe(false);
    expect(localStorage.getItem(REMINDER_KEY)).toBe('off');
  });

  it('setReminderEnabled(true) removes the key', () => {
    setReminderEnabled(false);
    setReminderEnabled(true);
    expect(localStorage.getItem(REMINDER_KEY)).toBeNull();
    expect(reminderEnabled()).toBe(true);
  });

  it('defaults to on and does not throw when storage is refused', () => {
    const g = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('denied'); });
    const s = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('denied'); });
    expect(reminderEnabled()).toBe(true);
    expect(() => setReminderEnabled(false)).not.toThrow();
    g.mockRestore(); s.mockRestore();
  });
});
