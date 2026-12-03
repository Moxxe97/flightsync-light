import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';

// A pay summary dropped in January covers a month whose flights the boot-time
// auto-archive has already moved out of the live list. Reconciling against the
// live list alone reported every one of them as "missing" and offered to add
// the whole month again (double-counting the archived year). The drop zone
// must reconcile against the archived flights too.
vi.mock('../../utils/useIsMobile', () => ({ useIsMobile: () => false }));
vi.mock('../../utils/tauriFs', () => ({ ensureFileRead: vi.fn(async () => {}) }));
vi.mock('@flightsync/core/idb', () => ({ saveOFP: vi.fn(async () => {}) }));
vi.mock('pdfjs-dist/legacy/build/pdf.mjs', async () => {
  const { SUMMARY_HEADER } = await vi.importActual('@flightsync/core/parsing');
  return {
    GlobalWorkerOptions: {},
    getDocument: vi.fn(() => ({
      promise: Promise.resolve({
        numPages: 1,
        getPage: async () => ({ getTextContent: async () => ({ items: [{ str: SUMMARY_HEADER }] }) }),
      }),
    })),
  };
});
vi.mock('pdf-lib', () => ({
  PDFDocument: {
    load: async () => ({ getPageCount: () => 1 }),
    create: async () => ({ copyPages: async () => [{}], addPage: () => {}, save: async () => new Uint8Array([1, 2, 3]) }),
  },
}));
const ARCHIVED_LEG = { date: '2026-12-07', flightNumber: 'AC0900', departure: 'YUL', arrival: 'AMS', flightType: 'flown', blockMinutes: 398 };
vi.mock('@flightsync/core/parsing', async (importOriginal) => ({
  ...(await importOriginal()),
  processPdfFile: vi.fn(),
  parseFlightSummary: vi.fn(async () => ({ month: '2026-12', warnings: [], flights: [ARCHIVED_LEG] })),
}));

import PdfDropZone from '../PdfDropZone';

afterEach(cleanup);

function dropSummary(container) {
  const file = new File(['%PDF-1.4'], 'summary-dec.pdf', { type: 'application/pdf' });
  if (!file.arrayBuffer) file.arrayBuffer = async () => new ArrayBuffer(8);
  const input = container.querySelector('input[type="file"]');
  fireEvent.change(input, { target: { files: [file] } });
}

describe('PdfDropZone — pay summary vs archived flights', () => {
  it('treats a flight that only exists in an archived year as already logged', async () => {
    const { container } = render(
      <PdfDropZone
        onImport={vi.fn()}
        notify={vi.fn()}
        storedFlights={[]}
        archiveYears={[{ year: '2026', flights: [{ id: 'pdf-AC0900-2026-12-07-0', date: '2026-12-07', flightNumber: 'AC0900' }], residence: [] }]}
        deviceId="DEV-TEST"
      />,
    );
    dropSummary(container);
    expect(await screen.findByText(/No missing flights/)).toBeTruthy();
    expect(screen.queryByText(/to add/)).toBeNull();
  });
});

// A flight plan dropped after the year was archived: the PDF must be saved under
// the archived flight's id, the one the import will keep.
describe('PdfDropZone — OFP for an archived flight', () => {
  it("saves a late flight plan under the archived flight's id", async () => {
    const { processPdfFile } = await import('@flightsync/core/parsing');
    const { saveOFP } = await import('@flightsync/core/idb');
    const { GlobalWorkerOptions, getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
    getDocument.mockImplementationOnce(() => ({
      promise: Promise.resolve({ numPages: 1, getPage: async () => ({ getTextContent: async () => ({ items: [{ str: 'AIR CANADA FLIGHT PLAN' }] }) }) }),
    }));
    processPdfFile.mockResolvedValueOnce({
      flights: [{ id: 'pdf-AC870-2026-12-28-0', date: '2026-12-28', flightNumber: 'AC870', departure: 'YUL', arrival: 'LHR', totalTime: 7.1, canadianTime: 2, notes: 'PDF OFP', _confidence: 100 }],
      cutPageIndex: 0, rawTextPreview: '',
    });
    void GlobalWorkerOptions;
    const onImport = vi.fn();
    const { container } = render(
      <PdfDropZone
        onImport={onImport}
        notify={vi.fn()}
        storedFlights={[]}
        archiveYears={[{ year: '2026', flights: [{ id: 'f-2026-12-28-ac0870', date: '2026-12-28', flightNumber: 'AC0870' }], residence: [] }]}
        deviceId="DEV-TEST"
      />,
    );
    const file = new File(['%PDF-1.4'], 'AC870.pdf', { type: 'application/pdf' });
    if (!file.arrayBuffer) file.arrayBuffer = async () => new ArrayBuffer(8);
    fireEvent.change(container.querySelector('input[type="file"]'), { target: { files: [file] } });
    fireEvent.click(await screen.findByText(/Import 1 flight/));
    await waitFor(() => expect(onImport).toHaveBeenCalled());
    expect(saveOFP.mock.calls.at(-1)[0]).toBe('f-2026-12-28-ac0870');
  });
});
