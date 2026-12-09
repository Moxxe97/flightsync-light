// A PDF boarding pass must be rasterized with pdfjs (like OFPModal), never
// handed to an <iframe>: Android's system WebView has no native PDF renderer,
// so an iframe pointed at a PDF blob URL shows a blank frame there (macOS/iOS
// WKWebView renders it, which hid the bug on those platforms).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, cleanup } from '@testing-library/react';

const destroySpy = vi.fn(async () => {});
const getPageSpy = vi.fn(async () => ({
  getViewport: ({ scale }) => ({ width: 612 * scale, height: 792 * scale }),
  render: () => ({ promise: Promise.resolve() }),
  cleanup: () => {},
}));
vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => ({
  GlobalWorkerOptions: {},
  getDocument: vi.fn(() => ({
    promise: Promise.resolve({ numPages: 2, getPage: getPageSpy }),
    destroy: destroySpy,
  })),
}));
vi.mock('@flightsync/core/idb', () => ({
  bpToObjectURL: vi.fn((bp) => (bp.data ? 'blob:bp-download' : null)),
}));

let ioInstances;
class MockIO {
  constructor(cb) { this.cb = cb; ioInstances.push(this); }
  observe(el) { this.el = el; }
  disconnect() { this.disconnected = true; }
  trigger() { this.cb([{ isIntersecting: true, target: this.el }]); }
}
beforeEach(() => {
  ioInstances = [];
  vi.stubGlobal('IntersectionObserver', MockIO);
  HTMLCanvasElement.prototype.getContext = vi.fn(() => ({}));
  HTMLCanvasElement.prototype.toBlob = function (cb) { cb(new Blob(['x'], { type: 'image/png' })); };
  globalThis.URL.createObjectURL = vi.fn(() => `blob:mock-${Math.random()}`);
  globalThis.URL.revokeObjectURL = vi.fn();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

import BoardingPassModal from '../BoardingPassModal';

const pdfPass = {
  id: 1,
  date: '2026-06-12',
  fileName: 'boarding-pass.pdf',
  fileType: 'application/pdf',
  data: new Uint8Array([0x25, 0x50, 0x44, 0x46]),
};

const imagePass = {
  id: 2,
  date: '2026-06-12',
  fileName: 'boarding-pass.png',
  fileType: 'image/png',
  data: new Uint8Array([0x89, 0x50]),
};

describe('BoardingPassModal PDF rendering (Android WebView has no PDF viewer)', () => {
  it('renders a PDF pass as pdfjs page placeholders, with no iframe', async () => {
    await act(async () => { render(<BoardingPassModal pass={pdfPass} onClose={() => {}} />); });
    expect(document.querySelector('iframe')).toBeNull();
    expect(screen.getAllByLabelText(/^Page \d/)).toHaveLength(2);
  });

  it('rasterizes a page to an object-URL image when it intersects', async () => {
    await act(async () => { render(<BoardingPassModal pass={pdfPass} onClose={() => {}} />); });
    await act(async () => { ioInstances[0].trigger(); });
    const imgs = document.querySelectorAll('img');
    expect(imgs.length).toBe(1);
    expect(imgs[0].src).toMatch(/^blob:/);
  });

  it('destroys the pdfjs loading task and revokes page URLs on unmount', async () => {
    let utils;
    await act(async () => { utils = render(<BoardingPassModal pass={pdfPass} onClose={() => {}} />); });
    await act(async () => { ioInstances[0].trigger(); });
    await act(async () => { utils.unmount(); });
    expect(destroySpy).toHaveBeenCalled();
    expect(globalThis.URL.revokeObjectURL).toHaveBeenCalled();
  });

  it('still renders an image pass with a plain <img>, no pdfjs involved', async () => {
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    await act(async () => { render(<BoardingPassModal pass={imagePass} onClose={() => {}} />); });
    const imgs = document.querySelectorAll('img');
    expect(imgs.length).toBe(1);
    expect(pdfjs.getDocument).not.toHaveBeenCalled();
  });
});
