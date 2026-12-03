import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';

// Two dateless flight plans of one flight number come out of the parser with
// the same id (pdf-AC0904--0). Once their dates are typed in, each row must get
// its own id, or one stored PDF overwrites the other. Port of FlightSync 5b9213b.
const { saveOFPSpy } = vi.hoisted(() => ({ saveOFPSpy: vi.fn(async () => {}) }));
vi.mock('@flightsync/core/idb', () => ({ saveOFP: saveOFPSpy }));
vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => ({
  GlobalWorkerOptions: {},
  getDocument: vi.fn(() => ({
    promise: Promise.resolve({
      numPages: 8,
      getPage: async () => ({ getTextContent: async () => ({ items: [{ str: 'AIR CANADA FLIGHT PLAN' }] }) }),
    }),
  })),
}));
vi.mock('pdf-lib', () => ({
  PDFDocument: {
    load: async () => ({ getPageCount: () => 8 }),
    create: async () => ({ copyPages: async () => [{}], addPage: () => {}, save: async () => new Uint8Array([1, 2, 3]) }),
  },
}));
const PARSED = vi.hoisted(() => ({
  id: 'pdf-AC0904--0', date: '', flightNumber: 'AC0904', departure: '', arrival: '',
  totalTime: 8, canadianTime: 1.16, distance: 3558, canadianDistance: 516, notes: 'PDF OFP',
  _confidence: 45, _review: ['no-date', 'no-route', 'no-flight-log'],
}));
vi.mock('@flightsync/core/parsing', async (importOriginal) => ({
  ...(await importOriginal()),
  processPdfFile: vi.fn(async (file) => ({ flights: [{ ...PARSED }], cutPageIndex: 7, rawTextPreview: '', fileName: file.name })),
}));

import PdfDropZone from '../PdfDropZone';

afterEach(cleanup);

describe('PdfDropZone — two dateless flight plans of one flight number', () => {
  it('get two distinct ids once their dates are typed in', async () => {
    const onImport = vi.fn();
    const { container } = render(<PdfDropZone onImport={onImport} notify={vi.fn()} storedFlights={[]} deviceId="DEV-TEST" />);
    const mk = (n) => { const f = new File(['%PDF-1.4'], n, { type: 'application/pdf' }); if (!f.arrayBuffer) f.arrayBuffer = async () => new ArrayBuffer(8); return f; };
    fireEvent.change(container.querySelector('input[type="file"]'), { target: { files: [mk('a.pdf'), mk('b.pdf')] } });
    await screen.findByText(/Import 2 flights/);
    for (const d of ['2026-06-28', '2026-07-05']) {
      const cell = screen.getAllByText('YYYY-MM-DD').find((el) => el.getAttribute('title') === 'Click to edit');
      fireEvent.click(cell);
      const input = screen.getByPlaceholderText('YYYY-MM-DD');
      fireEvent.change(input, { target: { value: d } });
      fireEvent.keyDown(input, { key: 'Enter' });
    }
    fireEvent.click(screen.getByText(/Import 2 flights/).closest('button'));
    await waitFor(() => expect(onImport).toHaveBeenCalled());
    const rows = onImport.mock.calls[0][0];
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.id)).toEqual(['pdf-AC0904-2026-06-28-0', 'pdf-AC0904-2026-07-05-0']);
    expect(rows.every((r) => r._rowKey === undefined && r._review === undefined)).toBe(true);
    expect(saveOFPSpy.mock.calls.map((c) => c[0]).sort()).toEqual(['pdf-AC0904-2026-06-28-0', 'pdf-AC0904-2026-07-05-0']);
  });
});
