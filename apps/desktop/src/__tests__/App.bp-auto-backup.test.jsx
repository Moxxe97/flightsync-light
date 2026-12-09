// Adding or deleting a boarding pass must arm the debounced Drive auto-backup,
// exactly like a flights/residence change: passes live only in IndexedDB and
// reach other devices through the Drive backup's boarding-passes mirror, so a
// pass-only session (upload after a flight, no other edit) that never backs up
// strands the pass on this device. Harness copied from App.auto-backup.test.jsx;
// the pass change is driven through the real DayPanel rendered by App.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react';

(() => {
  const store = new Map();
  const mock = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: (k) => { store.delete(k); },
    clear: () => { store.clear(); },
  };
  Object.defineProperty(window, 'localStorage', { configurable: true, value: mock });
})();

let authProfile = { uid: 'test-user' };
vi.mock('../utils/cloudAuth', () => ({
  onAuthChanged: (cb) => { cb(authProfile); return () => {}; },
  signInWithGoogle: vi.fn(),
  signOut: vi.fn(),
}));

const runBackupMock = vi.fn(async () => {});
vi.mock('../utils/driveBackup', () => ({
  runBackup: (...args) => runBackupMock(...args),
  listBackups: vi.fn(async () => []),
  downloadBackup: vi.fn(async () => ''),
  restoreBlobs: vi.fn(async () => ({ ofps: 0, boardingPasses: 0 })),
}));

// idb seam: DayPanel reads/writes passes through these; a mutable list stands
// in for the store so the delete test can start with one pass present.
let storedPasses = [];
const saveBoardingPassMock = vi.fn(async () => { storedPasses.push({ id: storedPasses.length + 1, fileName: 'new.pdf' }); });
const deleteBoardingPassMock = vi.fn(async (id) => { storedPasses = storedPasses.filter((p) => p.id !== id); });
vi.mock('@flightsync/core/idb', () => ({
  getAllBoardingPassDates: async () => new Set(),
  getAllOFPFlightIds: async () => [],
  getAllBoardingPassInfo: async () => [],
  getAllArchiveYears: async () => [],
  getArchiveYear: async () => null,
  saveArchiveYear: async () => {},
  getBoardingPassesForDate: async () => storedPasses,
  saveBoardingPass: (...args) => saveBoardingPassMock(...args),
  deleteBoardingPass: (...args) => deleteBoardingPassMock(...args),
  bpToObjectURL: () => null,
}));
vi.mock('../utils/icsExport', () => ({
  exportICS: vi.fn(),
}));

vi.mock('../components/tabs/DashboardTab', () => ({ default: () => <div data-testid="tab-dashboard" /> }));
// The calendar stub exposes the day-panel opener App passes it, so the test can
// mount the REAL DayPanel and add/delete a pass through its UI.
vi.mock('../components/tabs/CalendarTab', () => ({
  default: ({ setDayPanelDate }) => (
    <button data-testid="open-day" onClick={() => setDayPanelDate('2026-06-12')}>open day</button>
  ),
}));
vi.mock('../components/tabs/BackupTab', () => ({ default: () => <div data-testid="tab-backup" /> }));
vi.mock('../components/tabs/DataTab', () => ({ default: () => <div data-testid="tab-data" /> }));
vi.mock('../components/tabs/ArchiveTab', () => ({ default: () => <div data-testid="tab-archive" /> }));
vi.mock('../components/tabs/HistoryTab', () => ({ default: () => <div data-testid="tab-history" /> }));

import App from '../App.jsx';

const AUTO_BACKUP_DELAY_MS = 3 * 60 * 1000;

const BACKUP_JSON = JSON.stringify({
  version: '2.0.0',
  data: {
    flights: [{
      id: 'imp-1', date: '2026-06-12', flightNumber: 'AC871',
      departure: 'YUL', arrival: 'DEL', totalTime: 13.3, canadianTime: 4,
      distance: 3402, canadianDistance: 612,
    }],
    residence: [],
    settings: {},
  },
});

async function renderApp() {
  const utils = render(<App />);
  await screen.findByText('Flight Sync System');
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
  return utils;
}

async function importBackup(text) {
  const input = document.querySelector('input[accept=".json,.csv,.tsv"]');
  expect(input).not.toBeNull();
  const file = new File([text], 'backup.json', { type: 'application/json' });
  await act(async () => {
    fireEvent.change(input, { target: { files: [file] } });
    await vi.advanceTimersByTimeAsync(0);
    await Promise.resolve();
    await Promise.resolve();
  });
  const replaceBtn = await screen.findByText('Restore (keep newer)');
  await act(async () => {
    fireEvent.click(replaceBtn);
    await Promise.resolve();
    await Promise.resolve();
  });
}

// Seed data (the backup runner refuses to write an empty snapshot), let the
// import's own backup fire, and clear the mock — the pass change under test
// must arm the timer on its own.
async function seedAndSettle() {
  await renderApp();
  await importBackup(BACKUP_JSON);
  await act(async () => { await vi.advanceTimersByTimeAsync(AUTO_BACKUP_DELAY_MS); });
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
  runBackupMock.mockClear();
}

async function openDayPanel() {
  await act(async () => { fireEvent.click(screen.getByText('Calendar')); });
  await act(async () => { fireEvent.click(screen.getByTestId('open-day')); });
  const bpInput = document.querySelector('input[accept="application/pdf,image/*"]');
  expect(bpInput).not.toBeNull();
  return bpInput;
}

describe('boarding-pass changes arm the Drive auto-backup', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    authProfile = { uid: 'test-user' };
    runBackupMock.mockClear();
    saveBoardingPassMock.mockClear();
    deleteBoardingPassMock.mockClear();
    storedPasses = [];
    window.localStorage.clear();
  });
  afterEach(() => {
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
    cleanup();
  });

  it('adding a pass in the DayPanel schedules one backup (includeBlobs) after 3 min', async () => {
    await seedAndSettle();
    const bpInput = await openDayPanel();

    const file = new File(['%PDF-1.4'], 'pass.pdf', { type: 'application/pdf' });
    await act(async () => {
      fireEvent.change(bpInput, { target: { files: [file] } });
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(saveBoardingPassMock).toHaveBeenCalledTimes(1);

    expect(runBackupMock).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(AUTO_BACKUP_DELAY_MS); });
    expect(runBackupMock).toHaveBeenCalledTimes(1);
    expect(runBackupMock).toHaveBeenCalledWith(expect.objectContaining({ includeBlobs: true }));
  });

  it('deleting a pass in the DayPanel also schedules a backup', async () => {
    storedPasses = [{ id: 5, fileName: 'old.pdf' }];
    await seedAndSettle();
    await openDayPanel();

    const deleteBtn = await screen.findByTitle('Delete');
    await act(async () => {
      fireEvent.click(deleteBtn);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(deleteBoardingPassMock).toHaveBeenCalledTimes(1);

    await act(async () => { await vi.advanceTimersByTimeAsync(AUTO_BACKUP_DELAY_MS); });
    expect(runBackupMock).toHaveBeenCalledTimes(1);
  });
});
