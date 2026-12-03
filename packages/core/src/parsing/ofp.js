import { pdfToText } from './pdf-text.js';
import { CANADIAN_IATA, greatCircleCanadianFraction, haversineDistance } from '../geo/index.js';
import { ICAO_TO_IATA, toIata } from '../data/icao-iata.js';

// ─── Constants ────────────────────────────────────────────────
const MONTHS = { JAN:1,FEB:2,MAR:3,APR:4,MAY:5,JUN:6,JUL:7,AUG:8,SEP:9,OCT:10,NOV:11,DEC:12 };

// ─── Cut Page Detection ───────────────────────────────────────
// Returns the 0-based index of the last page containing waypoint lat/lon
// coordinates. This is the last routing page (destination airport).
// Falls back to last page if no waypoints found.
function findCutPageIndex(pageTexts) {
  const latRe = /[NS]\s*\d{2}\s*\d{2}\.\d+/;
  let lastIdx = pageTexts.length - 1;
  for (let i = pageTexts.length - 1; i >= 0; i--) {
    if (latRe.test(pageTexts[i])) {
      lastIdx = i;
      break;
    }
  }
  return lastIdx;
}

// ─── Date Helpers ─────────────────────────────────────────────
function parseDate(str) {
  if (!str) return null;
  const s = str.trim().toUpperCase();

  // "11 MAR 2026" or "11MAR2026" or "11.MAR.2026"
  const m1 = s.match(/(\d{1,2})[\s.]*(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)[\s.]*(\d{4})/);
  if (m1) {
    const y = m1[3], mo = String(MONTHS[m1[2]]).padStart(2,'0'), d = m1[1].padStart(2,'0');
    return `${y}-${mo}-${d}`;
  }
  // ISO "2026-03-11"
  const m2 = s.match(/(\d{4})-(\d{2})-(\d{2})/);
  if (m2) return m2[0];

  return null;
}

// ─── Time Helpers ─────────────────────────────────────────────
function hhmm(str) {
  if (!str) return 0;
  const s = str.trim().replace(/[Hh:]/, ':');
  const m = s.match(/^(\d{1,2}):?(\d{2})$/);
  if (m) return parseInt(m[1]) + parseInt(m[2]) / 60;
  const f = parseFloat(s);
  return isNaN(f) ? 0 : f;
}

// ─── Airport Helper ───────────────────────────────────────────
const resolve = toIata;

// A booby-trapped OFP can produce tens of thousands of fabricated "waypoints"
// in the FLIGHT LOG section — hard caps (audit M4). A real flight log has
// ~50-150 fixes; these ceilings have no effect on a genuine OFP.
const MAX_WAYPOINTS = 500;
const MAX_LOG_CHARS = 300_000;

// ─── Waypoint Parser ──────────────────────────────────────────
// AC OFP (Smart4Aviation) flight log format, each waypoint has:
//   LAT line: "N 4528.2  0000 .....  34  207  M030  ....."
//   LON line: "W07344.5   45   296   387   023.5"
//             lon^^^^^^^^  ^^dist to next waypoint
// Lat format: N/S + DDMM.M  (2-digit deg + 2-digit min + decimal)
// Lon format: E/W + DDDMM.M (3-digit deg + 2-digit min + decimal)
// pdfjs joins items with spaces, so "N" and "4528.2" may be separate tokens
export function parseWaypointsFromOFP(text) {
  const T = text.toUpperCase();
  const flightLogIdx = T.indexOf('FLIGHT LOG');
  if (flightLogIdx === -1) return [];
  // Bound how much text is scanned at all — a crafted "flight log" section
  // could otherwise be arbitrarily large. A real flight-log section is well
  // under this (audit M4).
  const logText = T.slice(flightLogIdx, flightLogIdx + MAX_LOG_CHARS);
  let truncated = false;

  // Find all latitudes: N/S + optional space + 2-digit deg + 2-digit min + decimal
  const latRe = /([NS])\s*(\d{2})\s*(\d{2}\.\d+)/g;
  const latMatches = [];
  let m;
  while ((m = latRe.exec(logText)) !== null) {
    // Bound match-collection itself, independent of the eventual pairing cap
    // below — a generous multiple of MAX_WAYPOINTS so real OFPs (which pair
    // 1:1) are never affected.
    if (latMatches.length >= MAX_WAYPOINTS * 4) { truncated = true; break; }
    const lat = (parseInt(m[2]) + parseFloat(m[3]) / 60) * (m[1] === 'S' ? -1 : 1);
    // Sanity check: valid latitude range
    if (lat < -90 || lat > 90) continue;
    latMatches.push({ lat, endPos: m.index + m[0].length });
  }

  // Find all longitudes: E/W + optional space + 3-digit deg + 2-digit min + decimal + space + distance
  const lonRe = /([EW])\s*(\d{3})\s*(\d{2}\.\d+)\s+(\d+)/g;
  const lonMatches = [];
  while ((m = lonRe.exec(logText)) !== null) {
    if (lonMatches.length >= MAX_WAYPOINTS * 4) { truncated = true; break; }
    const lon = (parseInt(m[2]) + parseFloat(m[3]) / 60) * (m[1] === 'W' ? -1 : 1);
    const dist = parseInt(m[4]);
    // Sanity check: valid longitude range
    if (lon < -180 || lon > 180) continue;
    lonMatches.push({ lon, dist, pos: m.index });
  }

  // Match each lat to the nearest following lon (within 500 chars = one waypoint row)
  const waypoints = [];
  let lonIdx = 0;
  for (const latEntry of latMatches) {
    if (waypoints.length >= MAX_WAYPOINTS) { truncated = true; break; }
    // Advance to next lon that comes after this lat
    while (lonIdx < lonMatches.length && lonMatches[lonIdx].pos < latEntry.endPos) lonIdx++;
    if (lonIdx >= lonMatches.length) break;
    const lonEntry = lonMatches[lonIdx];
    if (lonEntry.pos - latEntry.endPos < 500) {
      waypoints.push({ lat: latEntry.lat, lon: lonEntry.lon, dist: lonEntry.dist });
      lonIdx++;
    }
  }

  // The destination is the last fix: no leg leaves it. The number printed after
  // its longitude is the tropopause height (380 at VIDP, 515-570 at GRU/PUJ),
  // not a distance — counting it added 300-570 nm of phantom route to every
  // flight and under-counted the Canadian share (review 2026-12-03, 55 real
  // flight plans: 8.6 h missing over 459 block h).
  if (waypoints.length) waypoints[waypoints.length - 1].dist = 0;

  // Self-heal mis-captured segment distances. The DIS column is parsed as the
  // first integer after the longitude; if pdfjs emits FL/temp/wind before it,
  // that integer is wrong and silently inflates the Canadian distance. Adjacent
  // plotting points are ~straight, so a leg's true length ≈ the great-circle
  // distance between consecutive fixes — replace any dist that falls outside a
  // generous band around it (heal at the source so both the per-leg scoring and
  // the waypoint-sum denominator use the corrected value).
  // Skipped when the plan's own total confirms the printed legs: the planning
  // summary's "DIS" is the sum of the flight log's legs, and a real arrival leg
  // flown along its procedure is longer than the straight line (T O D -> VIDP:
  // 143 nm printed, 97 nm direct) — the heal would shorten it.
  const planned = Number((T.match(/\bDIS\s+(\d{4,5})\b/) || [])[1] || 0);
  const printed = waypoints.reduce((s, w) => s + w.dist, 0);
  const confirmed = planned > 0 && Math.abs(printed - planned) <= Math.max(2, planned * 0.002);
  let distCorrected = 0;
  for (let i = 0; !confirmed && i + 1 < waypoints.length; i++) {
    const gc = haversineDistance(
      waypoints[i].lat, waypoints[i].lon, waypoints[i + 1].lat, waypoints[i + 1].lon,
    );
    if (gc > 0 && (waypoints[i].dist > gc * 1.3 + 10 || waypoints[i].dist < gc * 0.6)) {
      waypoints[i].dist = Math.round(gc);
      distCorrected++;
    }
  }
  waypoints.distCorrected = distCorrected;
  if (truncated) waypoints.truncated = true;

  return waypoints;
}

// ─── Canadian Distance from Waypoints ─────────────────────────
// For each leg A→B, adds the portion flown over Canada. The whole great circle
// of EVERY leg is sampled (not just its two endpoints), so a leg that leaves
// Canada via the US and re-enters over the Maritimes, or one whose endpoints
// are both Canadian but whose path bows into the US, is measured correctly
// instead of being scored all-or-nothing.
export function calcCanadianFromWaypoints(waypoints) {
  let canadianDist = 0;
  for (let i = 0; i + 1 < waypoints.length; i++) {
    const a = waypoints[i];
    const b = waypoints[i + 1];
    if (a.dist === 0) continue;
    canadianDist += a.dist * greatCircleCanadianFraction(a.lat, a.lon, b.lat, b.lon);
  }
  return Math.round(canadianDist);
}

// ─── AC OFP Parser ────────────────────────────────────────────
// Based on actual Smart4Aviation / Jeppesen AC dispatch format:
//   Header: "AC0050 / ACA50  11 MAR 2026   CYUL/YUL - VIDP/DEL"
//   Planning summary: "G/C 6088   EET 1246"
//   Actuals (p4):     "BLOCK TIME   1317   1400"
//   Flight log (p4+): waypoints with lat/lon and segment distances

export function parseOfp(text) {
  const T = text.toUpperCase();

  // ── 1. Flight numbers ─────────────────────────────────────
  // Read from the header window only. The release header ("AC0328 / ACA328
  // 04 APR 2026") sits in the first few hundred chars of every AC OFP; the
  // rest of the document repeats that number (footers, NOTAMs, ICAO FPL) but
  // weather pages also carry METAR remarks such as "RMK AC8" (altocumulus,
  // 8 oktas) that match the same pattern and, scanned across the whole text,
  // became phantom flights sharing the real flight's date, route and hours.
  // When the release-header pair form ("AC0328 / ACA328") is present, only
  // its number(s) count; otherwise any AC<n> token in the window; the
  // whole-text scan remains only as a last resort when the window has none.
  const HEADER = T.slice(0, 2000);
  const fnPairRe = /\bAC[A]?\s*0*(\d{1,4})\s*\/\s*ACA\s*0*\d{1,4}\b/g;
  const fnRe = /\bAC[A]?\s*0*(\d{1,4})\b/g;
  let fnRaw = [...HEADER.matchAll(fnPairRe)];
  if (fnRaw.length === 0) fnRaw = [...HEADER.matchAll(fnRe)];
  if (fnRaw.length === 0) fnRaw = [...T.matchAll(fnRe)];
  let flightNums = [...new Set(fnRaw.map(m => m[1].padStart(4,'0')))];

  if (flightNums.length === 0) {
    return { flights: [], error: 'No AC flight number found in this document.' };
  }

  // A booby-trapped PDF can produce thousands of "flights" — hard cap (audit #25/G4).
  const MAX_LEGS = 8;
  let warning;
  if (flightNums.length > MAX_LEGS) {
    warning = `${flightNums.length} flight numbers detected — import limited to the first ${MAX_LEGS}.`;
    flightNums = flightNums.slice(0, MAX_LEGS);
  }

  // ── 2. Dates ──────────────────────────────────────────────
  // The flight date is the one on the release header line, anchored to the
  // flight number: "AC0051 / ACA51 01 MAR 2026". Page 1 also ends with a
  // running footer carrying the UTC scheduled departure ("ACA 0051 VIDP/CYUL
  // 28.FEB.2026/1855Z"), which for an overnight eastbound departure is the
  // PREVIOUS day; whether it fell inside the window below depended only on the
  // length of the dispatcher remarks, and "earliest date wins" then mis-dated
  // the flight (breaking the pay-summary match, or the fiscal year at New
  // Year). The window scan remains as a fallback for texts without that line.
  const headerDateRe = /\bAC[A]?\s*0*\d{1,4}\s*\/\s*ACA\s*0*\d{1,4}\s+(\d{1,2}[\s.]*(?:JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)[\s.]*\d{4})\b/;
  const headerDate = parseDate(HEADER.match(headerDateRe)?.[1]);
  const dateRe = /(\d{1,2})[\s.]*(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)[\s.]*(\d{4})/g;
  const isoRe  = /(\d{4})-(\d{2})-(\d{2})/g;
  const rawDates = headerDate ? [headerDate] : [
    ...[...HEADER.matchAll(dateRe)].map(m => parseDate(m[0])),
    ...[...HEADER.matchAll(isoRe)].map(m => m[0]),
  ].filter(Boolean);
  const dates = [...new Set(rawDates)]
    .filter(d => d >= '2020-01-01' && d <= '2035-12-31')
    .sort();

  // ── 3. Route — AC OFP header format: "CYUL/YUL - VIDP/DEL" ──
  // The header prints BOTH forms; take the IATA half directly instead of
  // resolving the ICAO through a lookup table. Airports absent from the table
  // (LIRN, EGPH, EIDW, …) used to be stored as raw 4-letter ICAO, which then
  // never matched the 3-letter codes in monthly summaries or route history.
  const headerRoute = T.match(/([A-Z]{4})\/([A-Z]{3})\s*-\s*([A-Z]{4})\/([A-Z]{3})/);
  let dep = '', arr = '';
  if (headerRoute) {
    dep = headerRoute[2];
    arr = headerRoute[4];
  } else {
    const generic = [...T.matchAll(/([A-Z]{3,4})\s*\/\s*([A-Z]{3,4})/g)];
    const known = new Set([...Object.keys(ICAO_TO_IATA), ...Object.values(ICAO_TO_IATA)]);
    for (const m of generic) {
      const a = resolve(m[1]);
      if ((known.has(a) || CANADIAN_IATA.has(a)) && a.length === 3) { dep = a; break; }
    }
    for (const m of [...generic].reverse()) {
      const b = resolve(m[2]);
      if (b !== dep && b.length === 3) { arr = b; break; }
    }
  }

  // ── 4. Block time ─────────────────────────────────────────
  let blockTime = 0;
  const btMatch = T.match(/BLOCK\s+TIME\s+(\d{4})\s+(\d{4})/);
  if (btMatch) blockTime = hhmm(btMatch[2]);

  // ── 5. EET ────────────────────────────────────────────────
  let eet = 0;
  const eetMatch = T.match(/\bEET\s+(\d{4})\b/);
  if (eetMatch) eet = hhmm(eetMatch[1]);

  const totalTime = parseFloat((blockTime || eet).toFixed(2));

  // ── 6. Great circle distance ──────────────────────────────
  let gcDist = 0;
  const gcMatch = T.match(/G\/C\s+(\d{4,5})\b/);
  if (gcMatch) gcDist = parseInt(gcMatch[1]);
  if (!gcDist) {
    const disMatch = T.match(/\bDIS\s+(\d{4,5})\b/);
    if (disMatch) gcDist = parseInt(disMatch[1]);
  }

  // ── 7. Canadian distance from waypoints ───────────────────
  const waypoints = parseWaypointsFromOFP(text);

  let canadianDistance, canadianTime, calcMethod;
  let trackDist = 0; // flown track (Σ flight-log legs); 0 when there is no flight log
  const bothCanadian = CANADIAN_IATA.has(dep) && CANADIAN_IATA.has(arr);
  if (waypoints.length >= 2) {
    // Waypoints are authoritative for any route direction (south/east/west/domestic).
    // The 880nm cap below is an eastbound-transatlantic approximation and is wrong
    // for southbound routes (e.g. YUL-PUJ ≈ 40nm over Canada, not 880nm).
    // Share = Canadian part of the flown track ÷ the whole flown track, both
    // from the flight log's leg distances (2026-12-02). Dividing by the shorter
    // G/C header overstated it (20.05 % vs 19.21 % over 45 real flights).
    const rawCanDist = calcCanadianFromWaypoints(waypoints);
    const wpTotal = waypoints.reduce((s, w) => s + w.dist, 0);
    const denom = wpTotal > 0 ? wpTotal : gcDist;
    canadianDistance = denom > 0 ? Math.min(rawCanDist, denom) : rawCanDist;
    canadianTime = denom > 0
      ? parseFloat(Math.min(totalTime, totalTime * canadianDistance / denom).toFixed(2))
      : totalTime;
    trackDist = wpTotal;
    calcMethod = `waypoints (${waypoints.length} fixes)`;
    if (waypoints.distCorrected > 0) {
      calcMethod += `, ${waypoints.distCorrected} dist-corrected`;
    }
    if (waypoints.truncated) {
      calcMethod += ', truncated';
      const wpWarning = `Abnormally long flight log — waypoints limited to the first ${MAX_WAYPOINTS}.`;
      warning = warning ? `${warning} ${wpWarning}` : wpWarning;
    }
  } else if (bothCanadian) {
    canadianDistance = gcDist || 880;
    canadianTime = totalTime;
    calcMethod = 'domestic (full distance)';
  } else {
    canadianDistance = Math.min(880, gcDist || 880);
    canadianTime = gcDist > 0
      ? parseFloat((totalTime * canadianDistance / gcDist).toFixed(2))
      : parseFloat((totalTime * 0.145).toFixed(2));
    calcMethod = 'international (880nm cap, fallback)';
  }

  // ── 8. Confidence ─────────────────────────────────────────
  const conf = (dates.length ? 25 : 0) + (dep && arr ? 35 : 0) + (totalTime ? 25 : 0) + (gcDist ? 15 : 0);

  // ── 8b. What the import review must look at ───────────────
  // Nothing is invented (review of 2026-11-26): a missing date, route or block
  // stays empty, and a flight log that could not be read (Canadian time from
  // the 880 nm fallback) is flagged. Any of these drops confidence to Low.
  const review = [];
  if (!dates.length) review.push('no-date');
  if (!dep || !arr) review.push('no-route');
  if (!totalTime) review.push('no-block');
  if (calcMethod.startsWith('international (880nm')) review.push('no-flight-log');
  const confidence = review.length ? Math.min(conf, 45) : conf;

  // ── 9. Build flight objects ───────────────────────────────
  const date = dates[0] ?? ''; // never "today": the review asks for it

  // id is a pure function of the OFP content (flight number + date + index) —
  // NOT Date.now() — so re-importing the same OFP yields the same id and updates
  // the existing flight row in place instead of orphaning it and
  // resurrecting a duplicate (which would double-count CRA hours).
  const flights = flightNums.map((num, i) => ({
    id: `pdf-AC${num}-${date}-${i}`,
    date,
    flightNumber: `AC${num}`,
    departure: dep || '',
    arrival: arr || '',
    totalTime,
    canadianTime,
    // Stored distance = the flown track when the flight log was read, so every
    // canadianDistance / distance ratio (displays, route estimates) is the share.
    distance: trackDist || gcDist,
    canadianDistance,
    notes: `PDF OFP — ${canadianDistance}/${trackDist || gcDist || '?'} nm (${(trackDist || gcDist) > 0 ? ((canadianDistance / (trackDist || gcDist)) * 100).toFixed(1) : '?'}% Canadian${trackDist ? `, track; G/C ${gcDist || '?'}` : ''}) [${calcMethod}]`,
    _confidence: confidence,
    _review: review,
  }));

  return warning ? { flights, warning } : { flights };
}

// ─── Entry point ──────────────────────────────────────────────
export async function processPdfFile(file) {
  try {
    const { fullText, pageTexts } = await pdfToText(file);
    const result = parseOfp(fullText);
    const cutPageIndex = findCutPageIndex(pageTexts);
    return { ...result, fileName: file.name, rawTextPreview: fullText, cutPageIndex };
  } catch (err) {
    throw err;
  }
}
