// src/components/PdfPages.jsx — rasterized PDF viewer shared by modals.
// Android's system WebView has no native PDF renderer: an <iframe> pointed at
// a PDF blob URL shows a blank frame there (macOS/iOS WKWebView renders it,
// which hid the bug on those platforms). Pages are drawn with pdfjs instead,
// using OFPModal's lazy pattern (audit #27): a fixed-aspect placeholder per
// page that rasterizes itself (canvas → blob → object URL) only when it
// approaches the viewport, and revokes its URL on unmount.
import { useState, useEffect, useRef } from 'react';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';

pdfjsLib.GlobalWorkerOptions.workerSrc = '/pdf.worker.min.mjs';

const RENDER_SCALE = 1.8;

function PdfPage({ pdf, pageNumber, aspectRatio }) {
  const [src, setSrc] = useState(null);
  const [failed, setFailed] = useState(false);
  const hostRef = useRef(null);

  useEffect(() => {
    const el = hostRef.current;
    if (!el || !pdf) return undefined;
    let cancelled = false;
    let objectUrl = null;
    const observer = new IntersectionObserver(async (entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      observer.disconnect();
      try {
        const page = await pdf.getPage(pageNumber);
        if (cancelled) return;
        const viewport = page.getViewport({ scale: RENDER_SCALE });
        const canvas = document.createElement('canvas');
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
        if (cancelled) return;
        const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
        page.cleanup();
        if (cancelled || !blob) return;
        objectUrl = URL.createObjectURL(blob);
        setSrc(objectUrl);
      } catch (err) {
        console.error(`[PdfPages] page ${pageNumber} render failed:`, err);
        if (!cancelled) setFailed(true);
      }
    }, { rootMargin: '600px 0px' });
    observer.observe(el);
    return () => {
      cancelled = true;
      observer.disconnect();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [pdf, pageNumber]);

  return (
    <div
      ref={hostRef}
      aria-label={`Page ${pageNumber}`}
      style={{ width: '100%', maxWidth: 860, aspectRatio: `1 / ${aspectRatio}`, background: '#0b1322', borderRadius: 4 }}
    >
      {src && (
        <img src={src} alt={`Page ${pageNumber}`} style={{ width: '100%', display: 'block', borderRadius: 4 }} />
      )}
      {failed && (
        <p style={{ fontSize: 12, color: '#475569', textAlign: 'center', paddingTop: 24 }}>Page {pageNumber} could not be rendered.</p>
      )}
    </div>
  );
}

// bytes: ArrayBuffer | Uint8Array (an IDB record's `data`). The component is
// its own scroll column (alignSelf: stretch) so a flex parent that centers its
// children — fine for an <img> — can't clip the top of a document taller than
// the viewport.
export default function PdfPages({ bytes, errorText = 'Document could not be rendered.' }) {
  const [pdf, setPdf] = useState(null);
  const [aspectRatio, setAspectRatio] = useState(792 / 612);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let loadingTask = null;
    (async () => {
      try {
        if (!bytes) { setError(true); return; }
        const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
        // isEvalSupported: false neutralizes CVE-2024-4367 — defense-in-depth
        // on top of the no-'unsafe-eval' CSP. u8.slice(): pdfjs 4 transfers
        // (detaches) the buffer it's given; keep the caller's record usable.
        loadingTask = pdfjsLib.getDocument({ data: u8.slice(), isEvalSupported: false });
        const doc = await loadingTask.promise;
        if (cancelled) return;
        const first = await doc.getPage(1);
        const vp = first.getViewport({ scale: 1 });
        first.cleanup();
        if (cancelled) return;
        setAspectRatio(vp.height / vp.width);
        setPdf(doc);
      } catch (err) {
        console.error('[PdfPages] render failed:', err);
        if (!cancelled) setError(true);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
      // destroys the worker AND the document — frees the decoded PDF (audit #27)
      if (loadingTask) loadingTask.destroy().catch(() => {});
    };
  }, [bytes]);

  if (loading) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', flex: 1, alignSelf: 'stretch' }}>
        <div style={{
          width: 32, height: 32, border: '3px solid rgba(99,179,237,0.2)',
          borderTop: '3px solid #63b3ed', borderRadius: '50%',
          animation: 'spin 1s linear infinite',
        }} />
      </div>
    );
  }
  if (error || !pdf) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', flex: 1, alignSelf: 'stretch' }}>
        <p style={{ fontSize: 12, color: '#475569' }}>{errorText}</p>
      </div>
    );
  }
  return (
    <div style={{
      flex: 1, alignSelf: 'stretch', overflowY: 'auto',
      display: 'flex', flexDirection: 'column', alignItems: 'center',
      padding: '16px 0', gap: 12,
    }}>
      {Array.from({ length: pdf.numPages }, (_, i) => (
        <PdfPage key={i + 1} pdf={pdf} pageNumber={i + 1} aspectRatio={aspectRatio} />
      ))}
    </div>
  );
}
