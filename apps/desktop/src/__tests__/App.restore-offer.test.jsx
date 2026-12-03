// Integration test for the proactive Drive restore offer in App.jsx (Task 10).
// Behaviour under test:
//   - signed in + empty local store + listBackups resolves [{ fileId, … }]
//     -> the "Backup found on Google Drive" ConfirmModal appears
//   - confirming "Restore" -> restoreFromDrive runs: downloadBackup(fileId)
//     is called, the parsed snapshot replaces local state.
//
// Mirrors App.auto-backup.test.jsx's mock set + render harness. The driveBackup
// module is the seam we assert on.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react';

// jsdom localStorage polyfill (installed before App import).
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

let authProfile = { uid: 'test-user', email: 'pilote@example.com' };
vi.mock('../utils/cloudAuth', () => ({
  onAuthChanged: (cb) => { cb(authProfile); return () => {}; },
  signInWithGoogle: vi.fn(),
  signOut: vi.fn(),
}));

// ─── The Drive seam we assert on ───
const listBackupsMock = vi.fn(async () => [{ fileId: 'BACKUP_FILE_ID', deviceId: 'DEV-OTHER', platform: 'desktop', flights: 1, days: 0, archivedFlights: 0, exportedAt: '2026-06-11T00:00:00.000Z', legacy: false }]);
const BACKUP_SNAPSHOT = JSON.stringify({
  schemaVersion: 1,
  exportedAt: '2026-06-11T00:00:00.000Z',
  flights: [{ id: 'r1', date: '2026-05-01', flightNumber: 'AC123', departure: 'YUL', arrival: 'YYZ' }],
  residence: [],
  settings: {},
});
const downloadBackupMock = vi.fn(async () => BACKUP_SNAPSHOT);
const restoreBlobsMock = vi.fn(async () => ({ ofps: 0, boardingPasses: 0, skipped: 0 }));
vi.mock('../utils/driveBackup', async () => {
  // persistRestoreData (M6a) is kept REAL (not stubbed): it's a small pure
  // function over the `storage` adapter App.jsx passes in, and this file's
  // test harness is exactly where we want to exercise its persist-then-set
  // ordering against the real (polyfilled) localStorage below.
  const actual = await vi.importActual('../utils/driveBackup');
  return {
    ...actual,
    runBackup: vi.fn(async () => {}),
    listBackups: (...a) => listBackupsMock(...a),
    downloadBackup: (...a) => downloadBackupMock(...a),
    restoreBlobs: (...a) => restoreBlobsMock(...a),
  };
});

vi.mock('@flightsync/core/idb', () => ({
  getAllBoardingPassDates: async () => new Set(),
  getAllOFPFlightIds: async () => new Set(),
  getAllBoardingPassInfo: async () => [],
  getAllArchiveYears: async () => [],
  getArchiveYear: async () => null,
  saveArchiveYear: async () => {},
}));
vi.mock('../utils/icsExport', () => ({
  exportICS: vi.fn(),
}));

vi.mock('../components/tabs/DashboardTab', () => ({ default: () => <div data-testid="tab-dashboard" /> }));
vi.mock('../components/tabs/CalendarTab', () => ({ default: () => <div data-testid="tab-calendar" /> }));
vi.mock('../components/tabs/BackupTab', () => ({ default: () => <div data-testid="tab-backup" /> }));
vi.mock('../components/tabs/DataTab', () => ({ default: () => <div data-testid="tab-data" /> }));
vi.mock('../components/tabs/ArchiveTab', () => ({ default: () => <div data-testid="tab-archive" /> }));
vi.mock('../components/tabs/HistoryTab', () => ({ default: () => <div data-testid="tab-history" /> }));

import App from '../App.jsx';

async function renderApp() {
  const utils = render(<App />);
  await screen.findByText('Flight Sync System');
  // Flush init effect (device id + loadAllData) so isLoading becomes false; the
  // restore-offer effect bails while isLoading is true.
  await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });
  return utils;
}

describe('App proactive Drive restore offer', () => {
  beforeEach(() => {
    authProfile = { uid: 'test-user', email: 'pilote@example.com' };
    listBackupsMock.mockClear();
    downloadBackupMock.mockClear();
    restoreBlobsMock.mockClear();
    window.localStorage.clear();
  });
  afterEach(cleanup);

  it('signed in + empty + backup found: offers, and confirming restores via downloadBackup(fileId)', async () => {
    await renderApp();

    // The offer modal appears (listBackups found a backup).
    const modalTitle = await screen.findByText('Backup found on Google Drive');
    expect(modalTitle).toBeTruthy();
    expect(listBackupsMock).toHaveBeenCalled();

    // Confirm "Restore" → restoreFromDrive path.
    await act(async () => {
      fireEvent.click(screen.getByText('Restore'));
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(downloadBackupMock).toHaveBeenCalledWith('BACKUP_FILE_ID');
    expect(restoreBlobsMock).toHaveBeenCalled();
  });

  it('a storage.set failure during persist leaves React state untouched and never reaches blob restore (M6a)', async () => {
    await renderApp();
    await screen.findByText('Backup found on Google Drive');

    // Simulate a QuotaExceededError on the very FIRST persisted key, so the
    // restore never writes anything to disk and there's no partial state.
    const realSetItem = window.localStorage.setItem;
    window.localStorage.setItem = (key, value) => {
      if (key === 'ac-flights-data') throw new Error('QuotaExceededError: test');
      return realSetItem(key, value);
    };

    try {
      await act(async () => {
        fireEvent.click(screen.getByText('Restore'));
        await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
      });

      // The download succeeded, but the failed persist must short-circuit
      // BEFORE setFlights/setResidence — restoreBlobs only ever runs after
      // those, so it never being called is our proxy for "state untouched".
      expect(downloadBackupMock).toHaveBeenCalledWith('BACKUP_FILE_ID');
      expect(restoreBlobsMock).not.toHaveBeenCalled();

      // A clear French error is surfaced instead of a silent state/disk mismatch.
      expect(await screen.findByText(/Restore cancelled: not enough storage/)).toBeTruthy();

      // Disk was never overwritten for the key that failed.
      expect(window.localStorage.getItem('ac-flights-data')).toBeNull();
    } finally {
      window.localStorage.setItem = realSetItem;
    }
  });

  it('signed out: no restore offer', async () => {
    authProfile = null;
    await renderApp();
    expect(screen.queryByText('Backup found on Google Drive')).toBeNull();
    expect(listBackupsMock).not.toHaveBeenCalled();
  });
});
