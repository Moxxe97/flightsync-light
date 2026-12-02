import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';

// Review of 2026-11-26: a flight plan the parser could not fully read used to
// import silently with invented values (today's date, YUL, the 880 nm guess) at
// 100 % confidence. The parser now flags what's missing; the review says so and
// won't import a flight without a date.
vi.mock('../../utils/useIsMobile', () => ({ useIsMobile: () => false }));
vi.mock('@flightsync/core/idb', () => ({ saveOFP: vi.fn(async () => {}) }));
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

async function openReview(onImport = vi.fn()) {
  const { container } = render(<PdfDropZone onImport={onImport} notify={vi.fn()} storedFlights={[]} deviceId="DEV-TEST" />);
  const file = new File(['%PDF-1.4'], 'AC0904.pdf', { type: 'application/pdf' });
  if (!file.arrayBuffer) file.arrayBuffer = async () => new ArrayBuffer(8);
  fireEvent.change(container.querySelector('input[type="file"]'), { target: { files: [file] } });
  await screen.findByText(/Import 1 flight/);
}
const importButton = () => screen.getByText(/Import 1 flight/).closest('button');

describe('PdfDropZone — flight plans that were not fully read', () => {
  it('says what is missing and will not import without a date', async () => {
    await openReview();
    expect(screen.getByText(/No date found/)).toBeTruthy();
    expect(screen.getByText(/Route not found/)).toBeTruthy();
    expect(screen.getByText(/Flight log not readable/)).toBeTruthy();
    expect(importButton().disabled).toBe(true);
  });

  it('imports once the date is typed in, without the review markers', async () => {
    const onImport = vi.fn();
    await openReview(onImport);
    fireEvent.click(screen.getAllByText('YYYY-MM-DD').find((el) => el.getAttribute('title') === 'Click to edit'));
    const input = screen.getByPlaceholderText('YYYY-MM-DD');
    fireEvent.change(input, { target: { value: '2026-06-28' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(screen.queryByText(/No date found/)).toBeNull();
    expect(screen.getByText(/Flight log not readable/)).toBeTruthy(); // still worth a look, not blocking
    expect(importButton().disabled).toBe(false);
    fireEvent.click(importButton());
    await waitFor(() => expect(onImport).toHaveBeenCalled());
    const imported = onImport.mock.calls[0][0][0];
    expect(imported.date).toBe('2026-06-28');
    expect(imported._review).toBeUndefined();
  });
});
