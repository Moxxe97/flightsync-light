// Year globe intro, App level (owner's request 2026-12-03): shown once when
// the app opens if this year has flights and this device has not turned it
// off; Skip opens the app; the Data tab switch turns it off on this device.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react';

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
vi.mock('@flightsync/core/idb', () => ({
  getAllBoardingPassDates: async () => new Set(),
  getAllOFPFlightIds: async () => new Set(),
  getAllBoardingPassInfo: async () => [],
  getAllArchiveYears: async () => [],
  getArchiveYear: async () => null,
  saveArchiveYear: async () => {},
  getOFP: async () => null,
}));
vi.mock('../utils/icsExport', () => ({ exportICS: vi.fn() }));
vi.mock('../components/tabs/DashboardTab', () => ({ default: () => <div data-testid="tab-dashboard" /> }));
vi.mock('../components/tabs/DataTab', () => ({
  default: ({ introOn, onToggleIntro }) => (
    <div data-testid="tab-data"><button onClick={onToggleIntro}>{introOn ? 'globe on' : 'globe off'}</button></div>
  ),
}));
vi.mock('../components/tabs/CalendarTab', () => ({ default: () => <div data-testid="tab-calendar" /> }));
vi.mock('../components/tabs/BackupTab', () => ({ default: () => <div data-testid="tab-backup" /> }));
vi.mock('../components/tabs/ArchiveTab', () => ({ default: () => <div data-testid="tab-archive" /> }));
vi.mock('../components/tabs/HistoryTab', () => ({ default: () => <div data-testid="tab-history" /> }));

import App from '../App.jsx';
import { INTRO_KEY } from '../utils/yearGlobe';

const flush = () => act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); });
const ac50 = { id: 'pdf-AC0050-2026-03-11-0', date: '2026-03-11', flightNumber: 'AC0050', departure: 'YUL', arrival: 'DEL', totalTime: 13.67, canadianTime: 1.72 };
const lastYear = { ...ac50, id: 'pdf-AC0050-2025-11-11-0', date: '2025-11-11' };

async function renderApp() {
  render(<App />);
  await screen.findByText('Flight Sync System');
  await flush();
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(new Date('2026-12-02T12:00:00'));
  window.localStorage.clear();
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('year globe intro', () => {
  it("opens on this year's flights and Skip goes to the app", async () => {
    window.localStorage.setItem('ac-flights-data', JSON.stringify([ac50]));
    await renderApp();
    expect(await screen.findByText('your year so far')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Skip' }));
    expect(screen.queryByText('your year so far')).toBeNull();
  });

  it('does not open when this year has no flights', async () => {
    window.localStorage.setItem('ac-flights-data', JSON.stringify([lastYear]));
    await renderApp();
    expect(screen.queryByText('your year so far')).toBeNull();
  });

  it('does not open when this device turned it off', async () => {
    window.localStorage.setItem('ac-flights-data', JSON.stringify([ac50]));
    window.localStorage.setItem(INTRO_KEY, 'off');
    await renderApp();
    expect(screen.queryByText('your year so far')).toBeNull();
  });

  it('the Data tab switch turns it off on this device', async () => {
    window.localStorage.setItem('ac-flights-data', JSON.stringify([ac50]));
    await renderApp();
    fireEvent.click(await screen.findByRole('button', { name: 'Skip' }));
    fireEvent.click(screen.getAllByText(/^Data$/)[0]);
    fireEvent.click(await screen.findByText('globe on'));
    expect(window.localStorage.getItem(INTRO_KEY)).toBe('off');
    expect(await screen.findByText('globe off')).toBeTruthy();
  });
});
