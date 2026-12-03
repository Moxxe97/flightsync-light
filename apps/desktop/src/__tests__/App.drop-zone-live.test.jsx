// In January and February last year's flights are still live (archived on
// March 1), but the default view shows the current year only. The PDF drop
// zone must still see every live flight: a December pay summary dropped on
// Jan 15 has to correct December's live rows (not offer them as "missing"),
// and a late December flight plan has to be filed under the live row's id.
// Real DataTab and PdfDropZone; only the PDF readers, idb and cloud are mocked.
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

const { saveOFPSpy } = vi.hoisted(() => ({ saveOFPSpy: vi.fn(async () => {}) }));
vi.mock('@flightsync/core/idb', () => ({
  getAllBoardingPassDates: async () => new Set(),
  getAllOFPFlightIds: async () => new Set(),
  getAllBoardingPassInfo: async () => [],
  getAllArchiveYears: async () => [],
  getArchiveYear: async () => null,
  saveArchiveYear: async () => {},
  getOFP: async () => null,
  saveOFP: saveOFPSpy,
}));
vi.mock('../utils/icsExport', () => ({ exportICS: vi.fn() }));

// First-page text decides summary vs flight plan.
const pdfText = vi.hoisted(() => ({ current: '' }));
vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => ({
  GlobalWorkerOptions: {},
  getDocument: vi.fn(() => ({
    promise: Promise.resolve({
      numPages: 1,
      getPage: async () => ({ getTextContent: async () => ({ items: [{ str: pdfText.current }] }) }),
    }),
  })),
}));
vi.mock('pdf-lib', () => ({
  PDFDocument: {
    load: async () => ({ getPageCount: () => 1 }),
    create: async () => ({ copyPages: async () => [{}], addPage: () => {}, save: async () => new Uint8Array([1, 2, 3]) }),
  },
}));
const SUMMARY_LEG = { date: '2026-12-28', flightNumber: 'AC0870', departure: 'YUL', arrival: 'LHR', flightType: 'flown', blockMinutes: 420 };
const LATE_OFP = {
  id: 'pdf-AC870-2026-12-28-0', date: '2026-12-28', flightNumber: 'AC870', departure: 'YUL', arrival: 'LHR',
  totalTime: 7.2, canadianTime: 2.1, distance: 3000, canadianDistance: 875, notes: 'PDF OFP', _confidence: 100,
};
vi.mock('@flightsync/core/parsing', async (importOriginal) => ({
  ...(await importOriginal()),
  parseFlightSummary: vi.fn(async () => ({ month: '2026-12', warnings: [], flights: [SUMMARY_LEG] })),
  processPdfFile: vi.fn(async () => ({ flights: [{ ...LATE_OFP }], cutPageIndex: 0, rawTextPreview: '' })),
}));

import App from '../App.jsx';
import { SUMMARY_HEADER, processPdfFile } from '@flightsync/core/parsing';

const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); });
// A December flight logged from the calendar/summary (its own id, scheduled block).
const dec = { id: 'f-2026-12-28-ac0870', date: '2026-12-28', flightNumber: 'AC0870', departure: 'YUL', arrival: 'LHR', totalTime: 7.5, canadianTime: 2.2, distance: 3000, canadianDistance: 880 };
const live = () => JSON.parse(window.localStorage.getItem('ac-flights-data'));

async function openDataTab(viewYear) {
  render(<App />);
  await screen.findByText('Flight Sync System');
  await flush();
  if (viewYear) {
    fireEvent.change(screen.getByTitle('View an archived year'), { target: { value: viewYear } });
    await flush();
  }
  fireEvent.click(screen.getByRole('button', { name: /^data/i }));
  await screen.findByText('Drag & drop flight plan PDFs');
}
async function dropPdf(name, text) {
  pdfText.current = text;
  const file = new File(['%PDF-1.4'], name, { type: 'application/pdf' });
  if (!file.arrayBuffer) file.arrayBuffer = async () => new ArrayBuffer(8);
  await act(async () => {
    fireEvent.change(document.querySelector('input[accept=".pdf"]'), { target: { files: [file] } });
  });
  await flush();
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(new Date(2027, 0, 15, 12));
  window.localStorage.clear();
  window.localStorage.setItem('ac-flights-data', JSON.stringify([dec]));
  saveOFPSpy.mockClear();
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('Data tab drop zone sees last year while it is still live', () => {
  it('a December pay summary dropped on Jan 15 corrects the live December flight', async () => {
    await openDataTab();
    await dropPdf('summary-dec.pdf', SUMMARY_HEADER);
    expect(await screen.findByText(/No missing flights/)).toBeTruthy();
    expect(screen.queryByText(/to add/)).toBeNull();
    await waitFor(() => expect(live()[0]).toMatchObject({ id: dec.id, totalTime: 7, blockSource: 'summary', scheduledBlock: 7.5 }));
    expect(live()).toHaveLength(1);
  });

  it('a late December flight plan dropped on Jan 15 is filed under the live id', async () => {
    await openDataTab();
    await dropPdf('AC870.pdf', 'AIR CANADA FLIGHT PLAN');
    await act(async () => { fireEvent.click(await screen.findByText(/Import 1 flight/)); });
    await flush();
    expect(saveOFPSpy).toHaveBeenCalledTimes(1);
    expect(saveOFPSpy.mock.calls[0][0]).toBe(dec.id);
    expect(live().map((f) => f.id)).toEqual([dec.id]);
  });

  it('the 2026 view sees live January 2027 flights too', async () => {
    const jan = { id: 'f-2027-01-03-ac0100', date: '2027-01-03', flightNumber: 'AC0100', departure: 'YUL', arrival: 'YYZ', totalTime: 1.5, canadianTime: 1.5 };
    window.localStorage.setItem('ac-flights-data', JSON.stringify([dec, jan]));
    processPdfFile.mockResolvedValueOnce({
      flights: [{ id: 'pdf-AC0100-2027-01-03-0', date: '2027-01-03', flightNumber: 'AC0100', departure: 'YUL', arrival: 'YYZ', totalTime: 1.4, canadianTime: 1.4, notes: 'PDF OFP', _confidence: 100 }],
      cutPageIndex: 0, rawTextPreview: '',
    });
    await openDataTab('2026');
    await dropPdf('AC100.pdf', 'AIR CANADA FLIGHT PLAN');
    await act(async () => { fireEvent.click(await screen.findByText(/Import 1 flight/)); });
    await flush();
    expect(saveOFPSpy.mock.calls.map((c) => c[0])).toEqual([jan.id]);
    expect(live().map((f) => f.id)).toEqual([dec.id, jan.id]);
  });
});
