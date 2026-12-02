// Paid block (owner's decision 2026-12-02), App level:
//  - a pay summary's corrections reach live flights (storage) and archived
//    flights (archive store);
//  - the Dashboard is told which months still lack their pay summary, and its
//    "Import pay summary" button opens the Data section.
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
vi.mock('../components/tabs/DashboardTab', () => ({
  default: ({ pendingSummaryMonths = [], onImportSummary }) => (
    <div data-testid="tab-dashboard">
      <span data-testid="pending">{pendingSummaryMonths.join(',')}</span>
      <button onClick={onImportSummary}>Import pay summary</button>
    </div>
  ),
}));
vi.mock('../components/tabs/DataTab', () => ({
  default: ({ handlePaidBlocks }) => (
    <div data-testid="tab-data">
      <button onClick={() => handlePaidBlocks(globalThis.__paidUpdates)}>apply paid blocks</button>
    </div>
  ),
}));
vi.mock('../components/tabs/CalendarTab', () => ({ default: () => <div data-testid="tab-calendar" /> }));
vi.mock('../components/tabs/BackupTab', () => ({ default: () => <div data-testid="tab-backup" /> }));
vi.mock('../components/tabs/ArchiveTab', () => ({ default: () => <div data-testid="tab-archive" /> }));
vi.mock('../components/tabs/HistoryTab', () => ({ default: () => <div data-testid="tab-history" /> }));

import App from '../App.jsx';

const flush = () => act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); });
const liveOct = { id: 'pdf-AC0871-2026-10-04-0', date: '2026-10-04', flightNumber: 'AC0871', totalTime: 13.3, canadianTime: 4 };
const archivedDec = { id: 'pdf-AC0051-2025-12-30-0', date: '2025-12-30', flightNumber: 'AC0051', totalTime: 14.5, canadianTime: 2 };

async function renderApp() {
  render(<App />);
  await screen.findByText('Flight Sync System');
  await flush();
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(new Date('2026-12-02T12:00:00'));
  window.localStorage.clear();
  window.localStorage.setItem('ac-flights-data', JSON.stringify([liveOct]));
  archiveRecords = [{ year: '2025', flights: [archivedDec], residence: [], manifest: null, archivedAt: null }];
  saveArchiveYearMock.mockClear();
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('pay summary reminder', () => {
  it('tells the Dashboard which months still lack their pay summary', async () => {
    await renderApp();
    expect(screen.getByTestId('pending').textContent).toBe('2026-10');
  });

  it("opens the Data section from the reminder's import button", async () => {
    await renderApp();
    fireEvent.click(screen.getByText('Import pay summary'));
    expect(await screen.findByTestId('tab-data')).toBeTruthy();
  });
});

describe('applying paid blocks', () => {
  it('updates live flights in storage and archived flights in the archive', async () => {
    globalThis.__paidUpdates = [
      { ...liveOct, totalTime: 13.1, canadianTime: 3.94, blockSource: 'summary', scheduledBlock: 13.3 },
      { ...archivedDec, totalTime: 14.2, canadianTime: 1.96, blockSource: 'summary', scheduledBlock: 14.5 },
    ];
    await renderApp();
    fireEvent.click(screen.getByText('Import pay summary'));
    await act(async () => { fireEvent.click(await screen.findByText('apply paid blocks')); });
    await flush();
    const stored = JSON.parse(window.localStorage.getItem('ac-flights-data'));
    expect(stored).toEqual([expect.objectContaining({ id: liveOct.id, totalTime: 13.1, blockSource: 'summary' })]);
    await waitFor(() => expect(saveArchiveYearMock).toHaveBeenCalled());
    const saved = saveArchiveYearMock.mock.calls[0][0];
    expect(saved.year).toBe('2025');
    expect(saved.flights).toEqual([expect.objectContaining({ id: archivedDec.id, totalTime: 14.2, blockSource: 'summary' })]);
  });
});
