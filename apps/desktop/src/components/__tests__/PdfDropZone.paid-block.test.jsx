import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';

// Owner's decision (2026-12-02): dropping a pay summary sets every matching
// flight's hours to the actual paid block — live flights and flights the
// January auto-archive already filed away (the December summary arrives then).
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
const LEGS = [
  { date: '2026-11-21', flightNumber: 'AC0051', departure: 'DEL', arrival: 'YUL', flightType: 'flown', blockMinutes: 412 },
  { date: '2026-12-07', flightNumber: 'AC0900', departure: 'YUL', arrival: 'AMS', flightType: 'flown', blockMinutes: 398 },
];
vi.mock('@flightsync/core/parsing', async (importOriginal) => ({
  ...(await importOriginal()),
  parseFlightSummary: vi.fn(async () => ({ month: '2026-11', warnings: [], flights: LEGS })),
}));

import PdfDropZone from '../PdfDropZone';

afterEach(cleanup);

function dropSummary(container) {
  const file = new File(['%PDF-1.4'], 'summary.pdf', { type: 'application/pdf' });
  if (!file.arrayBuffer) file.arrayBuffer = async () => new ArrayBuffer(8);
  fireEvent.change(container.querySelector('input[type="file"]'), { target: { files: [file] } });
}

describe('PdfDropZone — pay summary sets the paid block', () => {
  it('corrects live and archived flights to the paid block and says so', async () => {
    const onPaidBlocks = vi.fn();
    const notify = vi.fn();
    const live = { id: 'pdf-AC0051-2026-11-21-0', date: '2026-11-21', flightNumber: 'AC0051', totalTime: 7.58, canadianTime: 1.68 };
    const archived = { id: 'pdf-AC0900-2026-12-07-0', date: '2026-12-07', flightNumber: 'AC0900', totalTime: 6.9, canadianTime: 1.0 };
    const { container } = render(
      <PdfDropZone
        onImport={vi.fn()} onPaidBlocks={onPaidBlocks} notify={notify}
        storedFlights={[live]}
        archiveYears={[{ year: '2026', flights: [archived], residence: [] }]}
        deviceId="DEV-TEST"
      />,
    );
    dropSummary(container);
    await waitFor(() => expect(onPaidBlocks).toHaveBeenCalled());
    const updated = onPaidBlocks.mock.calls[0][0];
    expect(updated).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: live.id, totalTime: 6.87, blockSource: 'summary', scheduledBlock: 7.58 }),
      expect.objectContaining({ id: archived.id, totalTime: 6.63, blockSource: 'summary' }),
    ]));
    expect(notify).toHaveBeenCalledWith(expect.stringMatching(/2 flight\(s\) now use the paid block/), 'success');
    expect(await screen.findByText(/No missing flights/)).toBeTruthy();
  });
});
