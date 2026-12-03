// Year-end at App level: last year stays live until March 1 (local time), then archives.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, act, waitFor } from '@testing-library/react';

(() => {
  const store = new Map();
  const mock = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: (k) => { store.delete(k); },
    clear: () => { store.clear(); },
    key: (i) => [...store.keys()][i] ?? null,
    get length() { return store.size; },
  };
  Object.defineProperty(window, 'localStorage', { configurable: true, value: mock });
})();

vi.mock('../utils/cloudAuth', () => ({
  onAuthChanged: (cb) => { cb(null); return () => {}; },
  signInWithGoogle: vi.fn(),
  signOut: vi.fn(),
}));

let archiveRecords = [];
const saveArchiveYearMock = vi.fn(async (rec) => {
  archiveRecords = [...archiveRecords.filter((r) => r.year !== rec.year), rec];
});
vi.mock('@flightsync/core/idb', () => ({
  getAllBoardingPassDates: async () => new Set(),
  getAllOFPFlightIds: async () => new Set(),
  getAllBoardingPassInfo: async () => [],
  getAllArchiveYears: async () => archiveRecords,
  getArchiveYear: async (y) => archiveRecords.find((r) => r.year === y) || null,
  saveArchiveYear: (...a) => saveArchiveYearMock(...a),
  getOFP: async () => null,
}));
vi.mock('../utils/icsExport', () => ({ exportICS: vi.fn() }));
vi.mock('../components/tabs/DashboardTab', () => ({ default: () => <div data-testid="tab-dashboard" /> }));
vi.mock('../components/tabs/DataTab', () => ({ default: () => <div data-testid="tab-data" /> }));
vi.mock('../components/tabs/CalendarTab', () => ({ default: () => <div data-testid="tab-calendar" /> }));
vi.mock('../components/tabs/BackupTab', () => ({ default: () => <div data-testid="tab-backup" /> }));
vi.mock('../components/tabs/ArchiveTab', () => ({ default: () => <div data-testid="tab-archive" /> }));
vi.mock('../components/tabs/HistoryTab', () => ({ default: () => <div data-testid="tab-history" /> }));

import App from '../App.jsx';

const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); });
const flight = { id: 'pdf-AC0870-2026-12-28-0', date: '2026-12-28', flightNumber: 'AC0870', totalTime: 9, canadianTime: 3 };
const day = { date: '2026-12-30', country: 'CA' };

async function renderApp() {
  render(<App />);
  await screen.findByText('Flight Sync System');
  await flush();
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  window.localStorage.clear();
  archiveRecords = [];
  saveArchiveYearMock.mockClear();
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('year-end archive window', () => {
  it('keeps 2026 live in January', async () => {
    vi.setSystemTime(new Date(2027, 0, 15, 12));
    window.localStorage.setItem('ac-flights-data', JSON.stringify([flight]));
    window.localStorage.setItem('ac-residence-data', JSON.stringify([day]));
    await renderApp();
    expect(saveArchiveYearMock).not.toHaveBeenCalled();
    expect(JSON.parse(window.localStorage.getItem('ac-flights-data'))).toEqual([flight]);
    expect(JSON.parse(window.localStorage.getItem('ac-residence-data'))).toEqual([day]);
  });

  it('archives 2026 at the first launch from March 1', async () => {
    vi.setSystemTime(new Date(2027, 2, 1, 9));
    window.localStorage.setItem('ac-flights-data', JSON.stringify([flight]));
    window.localStorage.setItem('ac-residence-data', JSON.stringify([day]));
    await renderApp();
    await waitFor(() => expect(saveArchiveYearMock).toHaveBeenCalled());
    const saved = saveArchiveYearMock.mock.calls[0][0];
    expect(saved.year).toBe('2026');
    expect(saved.flights).toEqual([expect.objectContaining({ id: flight.id })]);
    expect(saved.residence).toEqual([expect.objectContaining({ date: day.date })]);
    await waitFor(() => expect(JSON.parse(window.localStorage.getItem('ac-flights-data'))).toEqual([]));
    expect(JSON.parse(window.localStorage.getItem('ac-residence-data'))).toEqual([]);
  });

  it('archives a past year that only has residence days', async () => {
    vi.setSystemTime(new Date(2027, 2, 1, 9));
    window.localStorage.setItem('ac-residence-data', JSON.stringify([day]));
    await renderApp();
    await waitFor(() => expect(saveArchiveYearMock).toHaveBeenCalled());
    expect(saveArchiveYearMock.mock.calls[0][0].year).toBe('2026');
  });
});
