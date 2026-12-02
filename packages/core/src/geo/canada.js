// Shared geography helpers: Canadian IATA codes, Canada outline, point-in-outline.
import { CANADA_RINGS } from './canada-boundary.js';

export const CANADIAN_IATA = new Set([
  'YUL','YVR','YYZ','YOW','YYC','YEG','YHZ','YWG','YQB','YXE','YYT',
  // AC regional network — every Canadian airport in data/icao-iata.js, so a
  // stored flight always classifies as Canadian regardless of which station
  // it touched (residence + domestic-leg logic depend on this set).
  'YQM','YFC','YYG','YDF','YQR','YXU','YQT','YYJ','YLW','YXY','YZF',
]);

// Canadian sovereign territory (CRA basis: land + 12 nm territorial sea, plus
// the internal waters the owner counts) — generated from Natural Earth data,
// see canada-boundary.js and packages/core/scripts/canada-boundary/. Replaced
// the hand-drawn polygon (2026-12-02), which ran to 84°N (open Arctic Ocean and
// Beaufort Sea counted) and cut straight lines past Detroit and the Great Lakes.
export { CANADA_RINGS };

// Per-ring bounding boxes, so most rings are skipped without a scan.
const RING_BOXES = CANADA_RINGS.map((ring) => {
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  for (const [x, y] of ring) { if (x < w) w = x; if (x > e) e = x; if (y < s) s = y; if (y > n) n = y; }
  return [w, s, e, n];
});
const BOUNDS = RING_BOXES.reduce((a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])]);

// Ray casting, even-odd across every ring (holes and islands handled alike).
export function isInCanada(lat, lon) {
  if (lon < BOUNDS[0] || lon > BOUNDS[2] || lat < BOUNDS[1] || lat > BOUNDS[3]) return false;
  let inside = false;
  for (let r = 0; r < CANADA_RINGS.length; r++) {
    const [w, s, e, n] = RING_BOXES[r];
    if (lon < w || lon > e || lat < s || lat > n) continue;
    const ring = CANADA_RINGS[r];
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i];
      const [xj, yj] = ring[j];
      if ((yi > lat) !== (yj > lat) && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
    }
  }
  return inside;
}
