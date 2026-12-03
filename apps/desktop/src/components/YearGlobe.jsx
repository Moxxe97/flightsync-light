// Year globe intro (owner's request 2026-12-03). When the app opens, a night
// globe draws this year's flights in date order — the part over Canada in
// amber — then shows the year's totals and opens the app 3 s later. "Skip",
// "Open FlightSync" and Escape open it at once; the globe can be dragged.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { geoOrthographic, geoPath, geoGraticule10, geoDistance } from 'd3-geo';
import { feature } from 'topojson-client';
import world from 'world-atlas/countries-110m.json';
import { yearFlights, yearTotals, routePoints } from '../utils/yearGlobe';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const LAND = feature(world, world.objects.land);
const CANADA = feature(world, world.objects.countries).features.find((f) => f.id === '124');
const GRATICULE = geoGraticule10();
const START = 900;   // globe settles
const DRAW = 950;    // one flight's line draws in
const HOLD = 3000;   // totals stay up before the app opens
const AMBER = '#f59e0b', ROUTE = '#7cc4f5', INK = '#e2e8f0', MUTED = '#8a97b3', NIGHT = '#060a14';

const ease = (k) => (k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2);
const prefersReducedMotion = () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
// jsdom has no canvas: the intro still runs its timeline and text there.
const canDraw = () => typeof navigator !== 'undefined' && !/jsdom/i.test(navigator.userAgent || '');
const flightLabel = (fn) => (fn || '').replace(/^AC0*/, 'AC ');

// Consecutive points sharing the over-Canada flag become one line to stroke.
function colourRuns(pts, upTo) {
  const out = []; let cur = null;
  for (let i = 0; i < upTo; i++) {
    const p = pts[i];
    if (!cur || cur.c !== p[2]) {
      const prev = cur ? cur.pts[cur.pts.length - 1] : null;
      cur = { c: p[2], pts: prev ? [prev] : [] };
      out.push(cur);
    }
    cur.pts.push([p[0], p[1]]);
  }
  return out;
}

export default function YearGlobe({ flights, today, tracks, onDone }) {
  const list = useMemo(() => yearFlights(flights, today), [flights, today]);
  const totals = useMemo(() => yearTotals(flights, today), [flights, today]);
  const routes = useMemo(() => {
    const out = {};
    for (const f of list) if (!out[f.route]) out[f.route] = routePoints(f.route, tracks);
    return out;
  }, [list, tracks]);
  const spacing = Math.min(90, 5200 / Math.max(1, list.length));
  const end = START + spacing * Math.max(0, list.length - 1) + DRAW;
  const [reduced] = useState(prefersReducedMotion);
  const [shown, setShown] = useState(reduced ? list.length : 0);
  const [summary, setSummary] = useState(reduced);
  const t0 = useRef(0);
  const finished = useRef(false);
  const canvasRef = useRef(null);

  // The timeline starts when the intro mounts (declared first, so it runs
  // before the ticker and the globe read it).
  useEffect(() => { t0.current = Date.now(); }, []);

  // App re-renders must not restart the 3 s timer: onDone is read through a ref.
  const onDoneRef = useRef(onDone);
  useEffect(() => { onDoneRef.current = onDone; }, [onDone]);
  const finish = useCallback(() => {
    if (finished.current) return;
    finished.current = true;
    onDoneRef.current?.();
  }, []);
  const skipRef = useRef(null);
  useEffect(() => { skipRef.current?.focus({ preventScroll: true }); }, []);

  // Ticker: which flight is drawing, then the totals.
  useEffect(() => {
    if (reduced) return undefined;
    const tick = setInterval(() => {
      const t = Date.now() - t0.current;
      let n = 0;
      while (n < list.length && t > START + spacing * n) n++;
      setShown(n);
      if (t >= end) { setSummary(true); clearInterval(tick); }
    }, 100);
    return () => clearInterval(tick);
  }, [reduced, list.length, spacing, end]);

  useEffect(() => {
    if (!summary) return undefined;
    const t = setTimeout(finish, HOLD);
    return () => clearTimeout(t);
  }, [summary, finish]);

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') finish(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [finish]);

  // The globe itself.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !canDraw()) return undefined;
    const ctx = canvas.getContext('2d');
    if (!ctx) return undefined;
    const proj = geoOrthographic().clipAngle(90).precision(0.4);
    const path = geoPath(proj, ctx);
    const rot = [75, -28, 0];
    let W = 0, H = 0, R = 0, frame = 0, dragging = false, turned = false, last = null;

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      W = canvas.clientWidth; H = canvas.clientHeight;
      canvas.width = W * dpr; canvas.height = H * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      R = Math.min(W * 0.46, H * 0.34);
      proj.translate([W / 2, H * 0.5]);
    };
    resize();
    window.addEventListener('resize', resize);

    // Each route's over-Canada / elsewhere runs, built once; only a flight
    // still drawing in rebuilds its partial runs.
    const fullRuns = {};
    for (const [route, pts] of Object.entries(routes)) fullRuns[route] = colourRuns(pts, pts.length);

    const draw = () => {
      // A drawing error must never hold the app: stop the globe, keep the timeline.
      try {
        const t = reduced ? end + 1000 : Date.now() - t0.current;
        if (!dragging && !turned) rot[0] = 75 - 85 * ease(Math.min(1, t / end)) - (t > end ? (t - end) * 0.004 : 0);
        else if (!dragging) rot[0] -= 0.06;
        proj.rotate(rot);
        const grow = reduced ? 1 : 1 - Math.pow(1 - Math.min(1, t / START), 3);
        proj.scale(R * (0.86 + 0.14 * grow));
        ctx.clearRect(0, 0, W, H);
        ctx.globalAlpha = 0.35 + 0.65 * grow;

        const [cx, cy] = proj.translate(), r = proj.scale();
        const sea = ctx.createRadialGradient(cx - r * 0.35, cy - r * 0.4, r * 0.1, cx, cy, r);
        sea.addColorStop(0, '#16233f'); sea.addColorStop(1, '#0a1122');
        ctx.beginPath(); path({ type: 'Sphere' }); ctx.fillStyle = sea; ctx.fill();
        ctx.beginPath(); path(GRATICULE); ctx.strokeStyle = 'rgba(138,151,179,0.10)'; ctx.lineWidth = 0.6; ctx.stroke();
        ctx.beginPath(); path(LAND); ctx.fillStyle = '#1f2b47'; ctx.fill(); ctx.strokeStyle = 'rgba(138,151,179,0.35)'; ctx.lineWidth = 0.5; ctx.stroke();
        if (CANADA) { ctx.beginPath(); path(CANADA); ctx.fillStyle = 'rgba(245,158,11,0.16)'; ctx.fill(); ctx.strokeStyle = 'rgba(245,158,11,0.55)'; ctx.lineWidth = 0.8; ctx.stroke(); }
        ctx.beginPath(); path({ type: 'Sphere' }); ctx.strokeStyle = 'rgba(124,196,245,0.25)'; ctx.lineWidth = 1; ctx.stroke();

        // Flights in date order; a route flown again glows brighter.
        ctx.globalCompositeOperation = 'lighter';
        const seen = new Set();
        const centre = [-rot[0], -rot[1]];
        list.forEach((f, i) => {
          const local = t - (START + spacing * i);
          if (local <= 0) return;
          const pts = routes[f.route];
          if (!pts || pts.length < 2) return;
          const p = Math.min(1, local / DRAW);
          const upTo = Math.max(2, Math.ceil(ease(p) * pts.length));
          for (const run of (p >= 1 ? fullRuns[f.route] : colourRuns(pts, upTo))) {
            ctx.beginPath(); path({ type: 'LineString', coordinates: run.pts });
            ctx.strokeStyle = run.c ? 'rgba(245,158,11,0.55)' : 'rgba(124,196,245,0.32)';
            ctx.lineWidth = run.c ? 1.8 : 1.2; ctx.stroke();
          }
          if (p < 1) {
            const head = pts[upTo - 1];
            if (geoDistance([head[0], head[1]], centre) < Math.PI / 2) {
              const [hx, hy] = proj([head[0], head[1]]);
              ctx.beginPath(); ctx.arc(hx, hy, 2.6, 0, Math.PI * 2); ctx.fillStyle = 'rgba(255,255,255,0.9)'; ctx.fill();
            }
          }
          seen.add(f.route.split('-')[0]); seen.add(f.route.split('-')[1]);
        });
        ctx.globalCompositeOperation = 'source-over';

        // Airports once reached, with their code on the visible side.
        ctx.font = "500 10px 'DM Mono', ui-monospace, monospace";
        for (const code of seen) {
          const f = list.find((x) => x.dep === code || x.arr === code);
          const pts = f && routes[f.route];
          if (!pts) continue;
          const ll = f.dep === code ? [pts[0][0], pts[0][1]] : [pts[pts.length - 1][0], pts[pts.length - 1][1]];
          if (geoDistance(ll, centre) > Math.PI / 2 - 0.05) continue;
          const [x, y] = proj(ll);
          ctx.beginPath(); ctx.arc(x, y, code === 'YUL' ? 3.4 : 2.2, 0, Math.PI * 2); ctx.fillStyle = INK; ctx.fill();
          ctx.fillStyle = MUTED; ctx.fillText(code, x + 5, y - 5);
        }
        ctx.globalAlpha = 1;
      } catch (err) {
        console.warn('[year globe] drawing stopped:', err);
        return;
      }
      frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);

    const down = (e) => { dragging = true; turned = true; last = [e.clientX, e.clientY]; canvas.setPointerCapture?.(e.pointerId); };
    const move = (e) => {
      if (!dragging) return;
      const k = 150 / proj.scale();
      rot[0] += (e.clientX - last[0]) * k;
      rot[1] = Math.max(-80, Math.min(80, rot[1] - (e.clientY - last[1]) * k));
      last = [e.clientX, e.clientY];
    };
    const up = () => { dragging = false; };
    canvas.addEventListener('pointerdown', down);
    canvas.addEventListener('pointermove', move);
    canvas.addEventListener('pointerup', up);
    canvas.addEventListener('pointercancel', up);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', resize);
      canvas.removeEventListener('pointerdown', down);
      canvas.removeEventListener('pointermove', move);
      canvas.removeEventListener('pointerup', up);
      canvas.removeEventListener('pointercancel', up);
    };
  }, [list, routes, spacing, end, reduced]);

  const current = shown > 0 ? list[shown - 1] : null;
  const edge = (side) => `max(16px, env(safe-area-inset-${side}, 0px))`;
  const button = { font: "500 13px/1 'DM Sans', system-ui, sans-serif", color: INK, background: '#0f1525', border: '1px solid #1e2a45', borderRadius: 999, padding: '12px 18px', minHeight: 44, cursor: 'pointer' };

  return (
    <div role="dialog" aria-modal="true" aria-label={`Your ${today.getFullYear()} flights`} style={{ position: 'fixed', inset: 0, zIndex: 100000, background: NIGHT, color: INK, fontFamily: "'DM Sans', system-ui, sans-serif", overflow: 'hidden' }}>
      <canvas ref={canvasRef} aria-hidden="true" style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', touchAction: 'none', cursor: 'grab' }} />
      <div style={{ position: 'absolute', top: 0, left: 0, right: 0, display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 16, paddingTop: 'calc(18px + env(safe-area-inset-top, 0px))', paddingLeft: edge('left'), paddingRight: edge('right'), pointerEvents: 'none' }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          <small style={{ fontSize: 12, letterSpacing: '0.18em', textTransform: 'uppercase', color: MUTED }}>FlightSync</small>
          <strong style={{ fontSize: 'clamp(40px, 9vw, 72px)', fontWeight: 700, lineHeight: 0.95, letterSpacing: '-0.02em' }}>{today.getFullYear()}</strong>
          <span style={{ fontSize: 14, color: MUTED }}>your year so far</span>
        </div>
        <button ref={skipRef} type="button" onClick={finish} style={{ ...button, pointerEvents: 'auto' }}>Skip</button>
      </div>
      <div style={{ position: 'absolute', left: 0, right: 0, bottom: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 14, textAlign: 'center', paddingBottom: 'calc(22px + env(safe-area-inset-bottom, 0px))', paddingLeft: edge('left'), paddingRight: edge('right'), pointerEvents: 'none' }}>
        {!summary && current && (
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4 }}>
            <div style={{ fontSize: 13, letterSpacing: '0.22em', textTransform: 'uppercase', color: AMBER, fontWeight: 500 }}>{MONTHS[Number(current.date.slice(5, 7)) - 1]}</div>
            <div className="mono" style={{ fontSize: 13, color: MUTED, fontVariantNumeric: 'tabular-nums' }}>{`Flight ${shown} of ${list.length} · ${flightLabel(current.flightNumber)} ${current.dep} → ${current.arr}`}</div>
          </div>
        )}
        {summary && (
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 14, pointerEvents: 'auto', animation: 'slideIn 0.5s ease' }}>
            <div style={{ display: 'flex', gap: 'clamp(18px, 6vw, 44px)', flexWrap: 'wrap', justifyContent: 'center' }}>
              {[['globe-flights', totals.flights, 'flights'], ['globe-hours', totals.hours, 'block hours'], ['globe-airports', totals.airports, 'airports']].map(([id, value, label]) => (
                <div key={id} style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                  <b className="mono" data-testid={id} style={{ fontSize: 'clamp(24px, 6vw, 34px)', fontWeight: 600, lineHeight: 1, fontVariantNumeric: 'tabular-nums' }}>{value.toLocaleString('en-CA')}</b>
                  <span style={{ fontSize: 12, letterSpacing: '0.08em', textTransform: 'uppercase', color: MUTED }}>{label}</span>
                </div>
              ))}
            </div>
            <div style={{ display: 'flex', gap: 16, fontSize: 12, color: MUTED, flexWrap: 'wrap', justifyContent: 'center' }}>
              <span><i style={{ display: 'inline-block', width: 18, height: 3, borderRadius: 2, background: AMBER, verticalAlign: 'middle', marginRight: 6 }} />over Canada</span>
              <span><i style={{ display: 'inline-block', width: 18, height: 3, borderRadius: 2, background: ROUTE, verticalAlign: 'middle', marginRight: 6 }} />elsewhere</span>
            </div>
            <button type="button" onClick={finish} style={{ ...button, background: AMBER, borderColor: AMBER, color: '#1a1206', fontWeight: 700, padding: '14px 24px', minHeight: 48 }}>Open FlightSync</button>
          </div>
        )}
      </div>
    </div>
  );
}
