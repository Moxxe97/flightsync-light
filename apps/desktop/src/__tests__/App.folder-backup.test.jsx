// Integration tests for the debounced folder auto-backup and folder restore
// (Tasks C3 + C4).
//
// The harness is cloned from App.auto-backup.test.jsx:
//   - Same localStorage polyfill
//   - Same auth / idb / icsExport / tab stubs
//   - Fake timers to cross the 3-minute debounce window
//
// New seams:
//   - runFolderBackup / restoreFolderBlobs (folderBackup module)
//   - readTextFile (@tauri-apps/plugin-fs)

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react';

// jsdom ships without a usable localStorage — install a minimal polyfill
// before App is imported (App reads/writes it during startup).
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

// ─── Auth: always signed in (folder backup does NOT need authUser) ───
vi.mock('../utils/cloudAuth', () => ({
  onAuthChanged: (cb) => { cb({ uid: 'test-user' }); return () => {}; },
  signInWithGoogle: vi.fn(),
  signOut: vi.fn(),
}));

// ─── Drive backup seam (not under test here — just needs to be silent) ───
vi.mock('../utils/driveBackup', () => ({
  runBackup: vi.fn(async () => {}),
  listBackups: vi.fn(async () => []),
  downloadBackup: vi.fn(async () => ''),
  restoreBlobs: vi.fn(async () => ({ ofps: 0, boardingPasses: 0 })),
  BACKUP_FILENAME: 'flightsync-light-backup.json',
  buildBackupPayload: vi.fn(() => ({})),
}));

// ─── The folder backup seams we assert on ───
const runFolderBackupMock = vi.fn(async () => ({ ofps: 0, boardingPasses: 0 }));
const restoreFolderBlobsMock = vi.fn(async () => ({ ofps: 0, boardingPasses: 0 }));
// ensureFolderAccess (H1: runtime fs scope grant) — a no-op stub here; the
// real ACL grant is only meaningful against a live Tauri backend, and is
// covered by folderBackup.test.js + the controller's build smoke.
const ensureFolderAccessMock = vi.fn(async () => {});
const pickBackupFolderMock = vi.fn(async () => '/Users/x/NewFolder');
const forgetBackupFolderMock = vi.fn(async () => {});
vi.mock('../utils/folderBackup', () => ({
  runFolderBackup: (...args) => runFolderBackupMock(...args),
  restoreFolderBlobs: (...args) => restoreFolderBlobsMock(...args),
  ensureFolderAccess: (...args) => ensureFolderAccessMock(...args),
  readFolderBackupText: async (folder) => { await ensureFolderAccessMock(folder); return readTextFileMock(`${folder}/flightsync-light-backup.json`); },
  pickBackupFolder: (...args) => pickBackupFolderMock(...args),
  forgetBackupFolder: (...args) => forgetBackupFolderMock(...args),
  isFolderNotConfirmed: (err) => /BACKUP_FOLDER_NOT_CONFIRMED/.test(String(err?.message ?? err)),
}));

// ─── @tauri-apps/plugin-fs: provide readTextFile for the restore test ───
const readTextFileMock = vi.fn(async () => '');
vi.mock('@tauri-apps/plugin-fs', () => ({
  readTextFile: (...args) => readTextFileMock(...args),
  writeTextFile: vi.fn(async () => {}),
  writeFile: vi.fn(async () => {}),
  mkdir: vi.fn(async () => {}),
  exists: vi.fn(async () => false),
  readDir: vi.fn(async () => []),
  readFile: vi.fn(async () => new Uint8Array()),
}));

// ─── Side-effecting startup deps ───
vi.mock('@flightsync/core/idb', () => ({
  getAllBoardingPassDates: async () => [],
  getAllOFPFlightIds: async () => [],
  getAllBoardingPassInfo: async () => [],
  getAllArchiveYears: async () => [],
  getArchiveYear: async () => null,
  saveArchiveYear: async () => {},
}));
vi.mock('../utils/icsExport', () => ({
  exportICS: vi.fn(),
}));

// Stub the tab bodies cheaply; except BackupTab which we need for C4.
vi.mock('../components/tabs/DashboardTab', () => ({ default: () => <div data-testid="tab-dashboard" /> }));
vi.mock('../components/tabs/CalendarTab', () => ({ default: () => <div data-testid="tab-calendar" /> }));
vi.mock('../components/tabs/DataTab', () => ({ default: () => <div data-testid="tab-data" /> }));
vi.mock('../components/tabs/ArchiveTab', () => ({ default: () => <div data-testid="tab-archive" /> }));
vi.mock('../components/tabs/HistoryTab', () => ({ default: () => <div data-testid="tab-history" /> }));

import App from '../App.jsx';

const AUTO_BACKUP_DELAY_MS = 3 * 60 * 1000;

// A valid backup JSON in the Drive/folder shape that parseBackupJson accepts.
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

// A minimal Drive-shape backup JSON returned by readTextFile (for restore test).
const FOLDER_BACKUP_JSON = JSON.stringify({
  schemaVersion: 1,
  exportedAt: '2026-06-12T00:00:00Z',
  flights: [{ id: 'r-1', date: '2026-03-15', flightNumber: 'AC123' }],
  residence: [],
});

// Render App and wait for isLoading to become false.
async function renderApp() {
  const utils = render(<App />);
  await screen.findByText('Flight Sync System');
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
  return utils;
}

// Import a JSON backup through the real hidden file input → preview modal →
// "Restore (keep newer)" to trigger a real setFlights (which is what the scheduler watches).
async function importBackup(text) {
  const input = document.querySelector('input[type="file"]');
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

describe('App debounced folder auto-backup', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    runFolderBackupMock.mockClear();
    restoreFolderBlobsMock.mockClear();
    ensureFolderAccessMock.mockClear();
    readTextFileMock.mockClear();
    window.localStorage.clear();
  });
  afterEach(() => {
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
    cleanup();
  });

  it('debounced auto-backup fires the folder destination when configured', async () => {
    // Seed settings with a backupFolder before rendering — App reads them via loadAllData.
    window.localStorage.setItem('ac-sync-settings', JSON.stringify({ backupFolder: '/Users/x/FlightSync' }));
    // Seed one flight so the empty-state guard doesn't block the backup.
    window.localStorage.setItem('ac-flights-data', JSON.stringify([{
      id: 'seed-1', date: '2026-06-12', flightNumber: 'AC871',
      departure: 'YUL', arrival: 'DEL', totalTime: 13.3, canadianTime: 4,
      distance: 3402, canadianDistance: 612,
    }]));

    await renderApp();

    // Import triggers a data change so the debounce effect re-arms.
    await importBackup(BACKUP_JSON);

    // Debounce window not yet elapsed — nothing should have fired.
    expect(runFolderBackupMock).not.toHaveBeenCalled();

    await act(async () => { await vi.advanceTimersByTimeAsync(AUTO_BACKUP_DELAY_MS); });

    expect(runFolderBackupMock).toHaveBeenCalledTimes(1);
    expect(runFolderBackupMock).toHaveBeenCalledWith(
      expect.objectContaining({ folder: '/Users/x/FlightSync' }),
    );
  });

  it('no folder configured → folder backup never fires', async () => {
    // Settings without backupFolder (uses the default empty string).
    window.localStorage.setItem('ac-flights-data', JSON.stringify([{
      id: 'seed-2', date: '2026-06-12', flightNumber: 'AC872',
      departure: 'YUL', arrival: 'CDG', totalTime: 8.2, canadianTime: 2,
      distance: 3000, canadianDistance: 400,
    }]));

    await renderApp();
    await importBackup(BACKUP_JSON);

    await act(async () => { await vi.advanceTimersByTimeAsync(AUTO_BACKUP_DELAY_MS * 2); });

    expect(runFolderBackupMock).not.toHaveBeenCalled();
  });
});

describe('App restore from folder', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    runFolderBackupMock.mockClear();
    restoreFolderBlobsMock.mockClear();
    ensureFolderAccessMock.mockClear();
    readTextFileMock.mockClear();
    window.localStorage.clear();
  });
  afterEach(() => {
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
    cleanup();
  });

  it('restore from folder feeds the JSON through the existing import preview', async () => {
    // Seed a backupFolder in settings.
    window.localStorage.setItem('ac-sync-settings', JSON.stringify({ backupFolder: '/Users/x/FlightSync' }));
    // readTextFile will return a valid backup JSON when the restore path calls it.
    readTextFileMock.mockResolvedValue(FOLDER_BACKUP_JSON);

    await renderApp();

    // Navigate to the Backup tab.
    const backupTabBtn = screen.getByRole('button', { name: /Backup|Sauvegardes/i });
    await act(async () => { fireEvent.click(backupTabBtn); });

    // Click "Restore from folder".
    const restoreBtn = await screen.findByRole('button', { name: /Restore from folder/i });
    await act(async () => {
      fireEvent.click(restoreBtn);
      await Promise.resolve();
      await Promise.resolve();
    });

    // The import-preview modal should appear.
    await screen.findByText('Import Preview');

    // Check that the flight count and residence count appear (1 flight, 0 residence).
    const counts = screen.getAllByText(/\d+/);
    const flightCount = counts.find((el) => el.textContent === '1');
    expect(flightCount).toBeTruthy();

    // JOURS RÉSIDENCE label should show 0.
    expect(screen.getByText('0')).toBeTruthy();

    // H1 review gap: the runtime fs scope grant must actually be requested
    // for this folder, and requested BEFORE the gated fs read — otherwise
    // the read could run against a folder the plugin was never allowed to
    // touch.
    expect(ensureFolderAccessMock).toHaveBeenCalledWith('/Users/x/FlightSync');
    const grantOrder = ensureFolderAccessMock.mock.invocationCallOrder[0];
    const readOrder = readTextFileMock.mock.invocationCallOrder[0];
    expect(grantOrder).toBeLessThan(readOrder);
  });
});

describe('App choose backup folder', () => {
  // The picker runs in Rust (pick_backup_folder), which records the folder and
  // grants access to it; the page only gets the path back.
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    runFolderBackupMock.mockClear();
    restoreFolderBlobsMock.mockClear();
    ensureFolderAccessMock.mockClear();
    readTextFileMock.mockClear();
    pickBackupFolderMock.mockReset();
    pickBackupFolderMock.mockResolvedValue('/Users/x/NewFolder');
    forgetBackupFolderMock.mockClear();
    window.localStorage.clear();
    // isMobilePlatform() asks Rust for the platform through the Tauri bridge.
    window.__TAURI_INTERNALS__ = { invoke: async (cmd) => (cmd === 'platform_name' ? 'desktop' : null) };
  });
  afterEach(() => {
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
    cleanup();
    delete window.__TAURI_INTERNALS__;
  });

  async function openBackupTab() {
    await renderApp();
    const backupTabBtn = screen.getByRole('button', { name: /Backup|Sauvegardes/i });
    await act(async () => { fireEvent.click(backupTabBtn); });
  }
  async function clickPick() {
    const pickBtn = await screen.findByRole('button', { name: /Choose a folder/i });
    await act(async () => {
      fireEvent.click(pickBtn);
      await Promise.resolve();
      await Promise.resolve();
    });
  }

  it('picking a folder saves it to settings', async () => {
    await openBackupTab();
    await clickPick();
    expect(pickBackupFolderMock).toHaveBeenCalled();
    await screen.findByText('Backup folder configured');
    expect(JSON.parse(window.localStorage.getItem('ac-sync-settings')).backupFolder).toBe('/Users/x/NewFolder');
  });

  it('a failed pick surfaces an error and does not persist the folder', async () => {
    pickBackupFolderMock.mockRejectedValueOnce(new Error('Permission denied'));
    await openBackupTab();
    await clickPick();
    await screen.findByText('Could not grant access to the folder: Permission denied');
    const storedSettings = window.localStorage.getItem('ac-sync-settings');
    expect(storedSettings ? JSON.parse(storedSettings).backupFolder : undefined).toBeFalsy();
    expect(screen.getByRole('button', { name: /Choose a folder/i })).toBeTruthy();
  });

  it('cancelling the picker changes nothing', async () => {
    pickBackupFolderMock.mockResolvedValueOnce(null);
    await openBackupTab();
    await clickPick();
    const storedSettings = window.localStorage.getItem('ac-sync-settings');
    expect(storedSettings ? JSON.parse(storedSettings).backupFolder : undefined).toBeFalsy();
  });

  it('turning folder backup off makes the app forget the folder', async () => {
    window.localStorage.setItem('ac-sync-settings', JSON.stringify({ backupFolder: '/Users/x/FlightSync' }));
    await openBackupTab();
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: /Turn off/i })); });
    expect(forgetBackupFolderMock).toHaveBeenCalled();
    expect(JSON.parse(window.localStorage.getItem('ac-sync-settings')).backupFolder).toBe('');
  });
});

describe('a folder chosen before the security update', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    runFolderBackupMock.mockReset();
    window.localStorage.clear();
  });
  afterEach(() => {
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
    cleanup();
  });

  it('asks the pilot to choose it again', async () => {
    runFolderBackupMock.mockRejectedValue(new Error('BACKUP_FOLDER_NOT_CONFIRMED: choose the backup folder again'));
    window.localStorage.setItem('ac-sync-settings', JSON.stringify({ backupFolder: '/Users/x/FlightSync' }));
    window.localStorage.setItem('ac-flights-data', JSON.stringify([{ id: 'f1', date: '2026-03-15', flightNumber: 'AC123' }]));
    await renderApp();
    await act(async () => { await vi.advanceTimersByTimeAsync(3 * 60 * 1000); });
    expect(await screen.findByText(/choose the backup folder again/i)).toBeTruthy();
  });
});
