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
  getBoardingPassesForDate: async () => [],
  saveBoardingPass: async () => {},
  deleteBoardingPass: async () => {},
}));
const exportMocks = vi.hoisted(() => ({ save: null, ics: null }));
vi.mock('../utils/icsExport', () => { exportMocks.ics = vi.fn(async () => ({ location: 'browser' })); return { exportICS: exportMocks.ics }; });
vi.mock('../utils/saveExportFile', () => { exportMocks.save = vi.fn(async () => ({ location: 'browser' })); return { saveExportFile: exportMocks.save }; });
vi.mock('../components/tabs/DashboardTab', () => ({
  default: ({ flights, residence, hasAnyData, readOnly }) => (
    <div data-testid="tab-dashboard">
      <span data-testid="dash-flights">{flights.map((f) => f.date).join(',')}</span>
      <span data-testid="dash-residence">{residence.map((r) => r.date).join(',')}</span>
      <span data-testid="dash-readonly">{String(readOnly)}</span>
      <span data-testid="dash-has-any">{String(hasAnyData)}</span>
    </div>
  ),
}));
const dataTabProps = vi.hoisted(() => ({ current: null }));
vi.mock('../components/tabs/DataTab', () => ({
  default: (props) => { dataTabProps.current = props; return <div data-testid="tab-data">{String(props.readOnly)}</div>; },
}));
vi.mock('../components/tabs/CalendarTab', () => ({
  default: ({ setDayPanelDate }) => <button data-testid="tab-calendar" onClick={() => setDayPanelDate('2026-12-15')}>pick day</button>,
}));
const backupTabProps = vi.hoisted(() => ({ current: null }));
vi.mock('../components/tabs/BackupTab', () => ({
  default: (props) => { backupTabProps.current = props; return <div data-testid="tab-backup" />; },
}));
const driveBackupMocks = vi.hoisted(() => ({ backupText: '', blobCalls: [] }));
vi.mock('../utils/driveBackup', async () => {
  const actual = await vi.importActual('../utils/driveBackup');
  return {
    ...actual,
    listBackups: async () => [{ fileId: 'BK', deviceId: 'D', platform: 'desktop', flights: 1, days: 0, archivedFlights: 0, exportedAt: '2026-12-20T00:00:00.000Z', legacy: false }],
    downloadBackup: async () => driveBackupMocks.backupText,
    restoreBlobs: async (flights, opts) => { driveBackupMocks.blobCalls.push({ flights, opts }); return { ofps: 0, boardingPasses: 0, skipped: 0 }; },
  };
});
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

describe('one year per view', () => {
  const days = [
    ...['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05'].map((date) => ({ date, location: 'international' })),
    ...['2027-01-02', '2027-01-03'].map((date) => ({ date, location: 'international' })),
  ];
  const f26 = { id: 'f26', date: '2026-12-28', flightNumber: 'AC0870', totalTime: 9, canadianTime: 3 };

  it('2027 totals leave out 2026 in January', async () => {
    vi.setSystemTime(new Date(2027, 0, 5, 12));
    window.localStorage.setItem('ac-flights-data', JSON.stringify([f26]));
    window.localStorage.setItem('ac-residence-data', JSON.stringify(days));
    await renderApp();
    expect(screen.getByTestId('dash-residence').textContent).toBe('2027-01-02,2027-01-03');
    expect(screen.getByTestId('dash-flights').textContent).toBe('');
  });

  it('no Welcome card when only last year has data', async () => {
    vi.setSystemTime(new Date(2027, 0, 5, 12));
    window.localStorage.setItem('ac-flights-data', JSON.stringify([f26]));
    await renderApp();
    expect(screen.getByTestId('dash-has-any').textContent).toBe('true');
    expect(screen.getByTestId('dash-flights').textContent).toBe('');
  });

  it('opening 2026 in January is editable and keeps the view', async () => {
    vi.setSystemTime(new Date(2027, 0, 5, 12));
    window.localStorage.setItem('ac-flights-data', JSON.stringify([f26]));
    await renderApp();
    const select = screen.getByTitle('View an archived year');
    expect(screen.getByText('2026 (open until Feb 28)')).toBeTruthy();
    fireEvent.change(select, { target: { value: '2026' } });
    await flush();
    expect(screen.getByTestId('dash-flights').textContent).toBe('2026-12-28');
    expect(screen.getByText(/Viewing 2026 — open until the end of February, then archived/)).toBeTruthy();
  });

  it('the app left open over midnight keeps one year per view', async () => {
    vi.setSystemTime(new Date(2026, 11, 31, 23, 59));
    archiveRecords = [{ year: '2025', flights: [], residence: [] }];
    window.localStorage.setItem('ac-flights-data', JSON.stringify([f26]));
    window.localStorage.setItem('ac-residence-data', JSON.stringify(days));
    await renderApp();
    expect(screen.getByTestId('dash-residence').textContent).toBe('2026-12-01,2026-12-02,2026-12-03,2026-12-04,2026-12-05');
    vi.setSystemTime(new Date(2027, 0, 1, 0, 1));
    const select = screen.getByTitle('View an archived year');
    fireEvent.change(select, { target: { value: '2025' } });
    await flush();
    fireEvent.change(select, { target: { value: '' } });
    await flush();
    expect(screen.getByTestId('dash-residence').textContent).toBe('2027-01-02,2027-01-03');
    fireEvent.change(select, { target: { value: '2026' } });
    await flush();
    const rows = screen.getByTestId('dash-residence').textContent.split(',').filter(Boolean);
    expect(rows).toHaveLength(5);
    expect(new Set(rows.map((d) => d.slice(0, 4))).size).toBe(1);
  });

  it('readOnly follows the clock across Feb 28 to Mar 1 with no other state change', async () => {
    vi.setSystemTime(new Date(2027, 1, 28, 23, 59));
    window.localStorage.setItem('ac-flights-data', JSON.stringify([f26]));
    await renderApp();
    fireEvent.change(screen.getByTitle('View an archived year'), { target: { value: '2026' } });
    await flush();
    expect(screen.getByTestId('dash-readonly').textContent).toBe('false');
    vi.setSystemTime(new Date(2027, 2, 1, 0, 1));
    fireEvent.click(screen.getByRole('button', { name: /^data/i }));
    await flush();
    expect(screen.getByTestId('tab-data').textContent).toBe('true');
  });

  it('Dashboard and Data get readOnly false for 2026 on Jan 5 and true on Mar 2', async () => {
    vi.setSystemTime(new Date(2027, 0, 5, 12));
    window.localStorage.setItem('ac-flights-data', JSON.stringify([f26]));
    await renderApp();
    fireEvent.change(screen.getByTitle('View an archived year'), { target: { value: '2026' } });
    await flush();
    expect(screen.getByTestId('dash-readonly').textContent).toBe('false');
    fireEvent.click(screen.getByRole('button', { name: /^data/i }));
    await flush();
    expect(screen.getByTestId('tab-data').textContent).toBe('false');
    cleanup();
    window.localStorage.clear();
    vi.setSystemTime(new Date(2027, 2, 2, 12));
    archiveRecords = [{ year: '2026', flights: [f26], residence: [] }];
    await renderApp();
    fireEvent.change(screen.getByTitle('View an archived year'), { target: { value: '2026' } });
    await flush();
    expect(screen.getByTestId('dash-readonly').textContent).toBe('true');
  });

  it('saving a day in the 2026 view keeps the 2027 rows', async () => {
    vi.setSystemTime(new Date(2027, 0, 5, 12));
    window.localStorage.setItem('ac-residence-data', JSON.stringify([...days]));
    await renderApp();
    fireEvent.change(screen.getByTitle('View an archived year'), { target: { value: '2026' } });
    await flush();
    fireEvent.click(screen.getByRole('button', { name: /^calendar/i }));
    await flush();
    fireEvent.click(screen.getByTestId('tab-calendar'));
    await flush();
    const opt = await screen.findAllByRole('button');
    const canada = opt.find((b) => /canada/i.test(b.textContent) && !/calendar/i.test(b.textContent));
    fireEvent.click(canada);
    await flush();
    const saved = JSON.parse(window.localStorage.getItem('ac-residence-data'));
    expect(saved.map((r) => r.date)).toEqual([...saved.map((r) => r.date)].sort());
    expect(saved.find((r) => r.date === '2026-12-15')).toBeTruthy();
    expect(saved.filter((r) => r.date.startsWith('2027-')).length).toBe(2);
    expect(saved).toHaveLength(8);
  });
});

describe('late imports join the archived flight', () => {
  const archived = { id: 'f-2026-12-28-ac0870', date: '2026-12-28', flightNumber: 'AC0870', blockSource: 'summary', totalTime: 6.87, canadianTime: 2 };
  const lateOfp = { id: 'pdf-AC870-2026-12-28-0', date: '2026-12-28', flightNumber: 'AC870', totalTime: 7.1, canadianTime: 2.0 };

  it('a flight plan imported after March joins the archived flight', async () => {
    vi.setSystemTime(new Date(2027, 2, 10, 12));
    archiveRecords = [{ year: '2026', flights: [archived], residence: [] }];
    await renderApp();
    fireEvent.click(screen.getByRole('button', { name: /^data/i }));
    await flush();
    await act(async () => { dataTabProps.current.handlePdfImport([lateOfp]); });
    await flush();
    const live = JSON.parse(window.localStorage.getItem('ac-flights-data'));
    expect(live.map((f) => f.id)).toEqual(['f-2026-12-28-ac0870']);

    cleanup();
    await renderApp();
    await waitFor(() => expect(JSON.parse(window.localStorage.getItem('ac-flights-data'))).toEqual([]));
    const rec = archiveRecords.find((r) => r.year === '2026');
    const rows = rec.flights.filter((f) => /AC0*870/.test(f.flightNumber));
    expect(rows).toHaveLength(1);
    expect(rows[0].totalTime).toBe(6.87);
  });

  it('a merge import skips flights and days already archived', async () => {
    vi.setSystemTime(new Date(2027, 2, 10, 12));
    archiveRecords = [{ year: '2026', flights: [archived], residence: [{ date: '2026-12-30', country: 'CA' }] }];
    await renderApp();
    const text = JSON.stringify({
      version: '2.0.0', exportDate: '2027-03-01T00:00:00.000Z', deviceId: 'DEV-MAC',
      data: { flights: [{ ...lateOfp, id: 'other-id', flightNumber: 'AC0870' }], residence: [{ date: '2026-12-30', country: 'CA' }] },
    });
    const input = document.querySelector('input[type="file"]');
    await act(async () => {
      fireEvent.change(input, { target: { files: [new File([text], 'backup.json', { type: 'application/json' })] } });
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 300)); });
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: /Merge/ })); });
    await flush();
    expect(JSON.parse(window.localStorage.getItem('ac-flights-data'))).toEqual([]);
    expect(JSON.parse(window.localStorage.getItem('ac-residence-data'))).toEqual([]);
  });
});

describe('the import notice names a year other than the one in view', () => {
  const dec = { id: 'pdf-AC0870-2026-12-28-0', date: '2026-12-28', flightNumber: 'AC0870', departure: 'YUL', arrival: 'LHR', totalTime: 7, canadianTime: 2 };
  const jan = { id: 'pdf-AC0100-2027-01-03-0', date: '2027-01-03', flightNumber: 'AC0100', departure: 'YUL', arrival: 'YYZ', totalTime: 1.5, canadianTime: 1.5 };
  const toast = () => document.querySelector('.notification-toast')?.textContent;
  async function importInDataTab(rows) {
    fireEvent.click(screen.getByRole('button', { name: /^data/i }));
    await flush();
    await act(async () => { dataTabProps.current.handlePdfImport(rows); });
    await flush();
  }

  it('a late December flight plan imported in the 2027 view says 2026', async () => {
    vi.setSystemTime(new Date(2027, 0, 15, 12));
    await renderApp();
    await importInDataTab([dec]);
    expect(toast()).toBe('1 flight(s) imported (2026)');
  });

  it('an update to a 2026 flight from the 2027 view says 2026', async () => {
    vi.setSystemTime(new Date(2027, 0, 15, 12));
    window.localStorage.setItem('ac-flights-data', JSON.stringify([{ ...dec, id: 'f-dec' }]));
    await renderApp();
    await importInDataTab([dec]);
    expect(toast()).toBe('1 flight(s) updated (2026)');
  });

  it('names every year when the rows span the viewed one and another', async () => {
    vi.setSystemTime(new Date(2027, 0, 15, 12));
    window.localStorage.setItem('ac-residence-data', JSON.stringify([{ date: '2026-12-30', location: 'canada' }]));
    await renderApp();
    fireEvent.change(screen.getByTitle('View an archived year'), { target: { value: '2026' } });
    await flush();
    await importInDataTab([dec, jan]);
    expect(toast()).toBe('2 flight(s) imported (2026, 2027)');
  });

  it('no year when every row is in the viewed year', async () => {
    vi.setSystemTime(new Date(2027, 0, 15, 12));
    await renderApp();
    await importInDataTab([jan]);
    expect(toast()).toBe('1 flight(s) imported');
  });
});

describe('hand-entered flights with no id and no flight number', () => {
  // isValidFlight accepts flightNumber '' and no id, so a JSON import can bring
  // such rows in. With no usable key they must never be collapsed together.
  const mine = { date: '2027-01-03', flightNumber: '', departure: 'YUL', arrival: 'YYZ', totalTime: 1, canadianTime: 1 };
  const theirs = { date: '2027-01-04', flightNumber: '', departure: 'YYZ', arrival: 'YUL', totalTime: 2, canadianTime: 2 };
  async function importJson(rows, button) {
    const text = JSON.stringify({ version: '2.0.0', exportDate: '2027-01-05T00:00:00.000Z', deviceId: 'DEV', data: { flights: rows, residence: [] } });
    await act(async () => {
      fireEvent.change(document.querySelector('input[type="file"]'), { target: { files: [new File([text], 'backup.json', { type: 'application/json' })] } });
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 300)); });
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: button })); });
    await flush();
  }
  const liveTimes = () => JSON.parse(window.localStorage.getItem('ac-flights-data')).map((f) => f.totalTime).sort();

  it('a merge import adds one next to another already on the device', async () => {
    vi.setSystemTime(new Date(2027, 0, 5, 12));
    window.localStorage.setItem('ac-flights-data', JSON.stringify([mine]));
    await renderApp();
    await importJson([theirs], /Merge/);
    expect(liveTimes()).toEqual([1, 2]);
  });

  it('a restore keeps both', async () => {
    vi.setSystemTime(new Date(2027, 0, 5, 12));
    window.localStorage.setItem('ac-flights-data', JSON.stringify([mine]));
    await renderApp();
    await importJson([theirs], 'Restore (keep newer)');
    expect(liveTimes()).toEqual([1, 2]);
  });
});

describe('restores never lose newer data', () => {
  const f26 = { id: 'f26', date: '2026-12-28', flightNumber: 'AC0870', departure: 'YUL', arrival: 'YYZ', totalTime: 9, canadianTime: 3, _lastModified: '2026-12-29T00:00:00.000Z' };
  const f27 = { id: 'f27', date: '2027-01-03', flightNumber: 'AC0100', departure: 'YUL', arrival: 'YYZ', totalTime: 2, canadianTime: 2, _lastModified: '2027-01-04T00:00:00.000Z' };
  const d27 = { date: '2027-01-02', location: 'canada', _lastModified: '2027-01-02T10:00:00.000Z' };

  const snapshot = (flights, residence) => JSON.stringify({ schemaVersion: 1, exportedAt: '2026-12-31T00:00:00.000Z', flights, residence, settings: {} });
  async function restoreDrive(text) {
    driveBackupMocks.backupText = text;
    fireEvent.click(screen.getByRole('button', { name: /^backup/i }));
    await flush();
    await act(async () => { await backupTabProps.current.onRestoreRequest(); });
    await act(async () => { fireEvent.click(await screen.findByText('Restore')); });
    await act(async () => { await new Promise((r) => setTimeout(r, 200)); });
    await flush();
  }
  const liveFlights = () => JSON.parse(window.localStorage.getItem('ac-flights-data'));
  const liveDays = () => JSON.parse(window.localStorage.getItem('ac-residence-data'));

  it('restoring a December backup in January keeps what was added since', async () => {
    vi.setSystemTime(new Date(2027, 0, 5, 12));
    window.localStorage.setItem('ac-flights-data', JSON.stringify([f26, f27]));
    window.localStorage.setItem('ac-residence-data', JSON.stringify([d27]));
    await renderApp();
    await restoreDrive(snapshot([f26], [{ date: '2026-12-30', location: 'canada' }]));
    expect(liveFlights().map((f) => f.id).sort()).toEqual(['f26', 'f27']);
    expect(liveDays().map((r) => r.date).sort()).toEqual(['2026-12-30', '2027-01-02']);
  });

  it('restore keeps a newer local correction and brings back a deleted flight', async () => {
    vi.setSystemTime(new Date(2027, 0, 5, 12));
    const corrected = { ...f26, totalTime: 9.5, _lastModified: '2027-01-04T00:00:00.000Z' };
    window.localStorage.setItem('ac-flights-data', JSON.stringify([corrected]));
    await renderApp();
    await restoreDrive(snapshot([f26, f27], []));
    const rows = liveFlights();
    expect(rows.find((f) => f.id === 'f26').totalTime).toBe(9.5);
    expect(rows.find((f) => f.id === 'f27')).toBeTruthy();
  });

  it('restore maps the backup id of a merged flight to the live id for flight plans', async () => {
    vi.setSystemTime(new Date(2027, 0, 5, 12));
    window.localStorage.setItem('ac-flights-data', JSON.stringify([{ ...f26, id: 'live-id' }]));
    await renderApp();
    driveBackupMocks.blobCalls.length = 0;
    await restoreDrive(snapshot([{ ...f26, id: 'backup-id' }], []));
    const { flights, opts } = driveBackupMocks.blobCalls[0];
    expect(flights.map((f) => f.id)).toContain('backup-id');
    expect([...opts.idMap.entries()]).toEqual([['backup-id', 'live-id']]);
  });

  it('JSON "replace" import keeps entries newer on this device', async () => {
    vi.setSystemTime(new Date(2027, 0, 5, 12));
    window.localStorage.setItem('ac-flights-data', JSON.stringify([f26, f27]));
    window.localStorage.setItem('ac-residence-data', JSON.stringify([d27]));
    await renderApp();
    const text = JSON.stringify({ version: '2.0.0', exportDate: '2026-12-31T00:00:00.000Z', deviceId: 'DEV', data: { flights: [{ ...f26, totalTime: 1, _lastModified: '2026-01-01T00:00:00.000Z' }], residence: [] } });
    const input = document.querySelector('input[type="file"]');
    await act(async () => {
      fireEvent.change(input, { target: { files: [new File([text], 'backup.json', { type: 'application/json' })] } });
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 300)); });
    expect(screen.getByText(/newer on this device are kept/i)).toBeTruthy();
    // It no longer replaces anything: named for what it does, not styled as destructive.
    expect(screen.queryByRole('button', { name: /Replace all/ })).toBeNull();
    const restore = await screen.findByRole('button', { name: 'Restore (keep newer)' });
    expect(restore.className).not.toMatch(/danger/);
    await act(async () => { fireEvent.click(restore); });
    await flush();
    expect(liveFlights().map((f) => f.id).sort()).toEqual(['f26', 'f27']);
    expect(liveFlights().find((f) => f.id === 'f26').totalTime).toBe(9);
    expect(liveDays().map((r) => r.date)).toEqual(['2027-01-02']);
  });
});

describe('export the viewed year', () => {
  const f26 = { id: 'f26', date: '2026-12-28', flightNumber: 'AC0870', totalTime: 9, canadianTime: 3 };
  const f27 = { id: 'f27', date: '2027-01-03', flightNumber: 'AC0871', totalTime: 5, canadianTime: 1 };
  const stamp = '2027-01-05';

  beforeEach(() => {
    exportMocks.save.mockClear();
    exportMocks.ics.mockClear();
    vi.setSystemTime(new Date(2027, 0, 5, 12));
    window.localStorage.setItem('ac-flights-data', JSON.stringify([f26, f27]));
  });

  it('CSV export of the viewed year', async () => {
    await renderApp();
    fireEvent.change(screen.getByTitle('View an archived year'), { target: { value: '2026' } });
    await flush();
    fireEvent.click(screen.getByRole('button', { name: /backup/i }));
    await flush();
    await act(async () => { await backupTabProps.current.exportToCSV(); });
    const [name, body] = exportMocks.save.mock.calls[0];
    expect(name).toBe(`FlightSync-Light-2026-${stamp}.csv`);
    expect(body).toContain('2026-12-28');
    expect(body).not.toContain('2027-01-03');
  });

  it('.ics export of the viewed year', async () => {
    await renderApp();
    fireEvent.change(screen.getByTitle('View an archived year'), { target: { value: '2026' } });
    await flush();
    fireEvent.click(screen.getByRole('button', { name: /backup/i }));
    await flush();
    await act(async () => { await backupTabProps.current.handleExportICS(); });
    const [flights, name] = exportMocks.ics.mock.calls[0];
    expect(flights.map((f) => f.id)).toEqual(['f26']);
    expect(name).toBe(`FlightSync-Light-2026-${stamp}.ics`);
  });

  it('an archived year hands DataTab both exports', async () => {
    window.localStorage.clear();
    vi.setSystemTime(new Date(2027, 2, 2, 12));
    archiveRecords = [{ year: '2026', flights: [f26], residence: [] }];
    await renderApp();
    fireEvent.change(screen.getByTitle('View an archived year'), { target: { value: '2026' } });
    await flush();
    fireEvent.click(screen.getByRole('button', { name: /^data/i }));
    await flush();
    expect(dataTabProps.current.readOnly).toBe(true);
    await act(async () => { await dataTabProps.current.handleExportICS(); });
    expect(exportMocks.ics.mock.calls[0][1]).toBe('FlightSync-Light-2026-2027-03-02.ics');
  });
});
