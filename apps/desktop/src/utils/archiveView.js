// Pure helpers for the one-year-per-view display.
//   viewYear === null   → the current calendar year
//   viewYear === "2026" → that year; editable while it is still open (until
//                         March 1 of the next year), read-only once closed.
// Live storage can hold last year's rows until March 1, so every view picks
// the rows of exactly one year. `archiveYears` is App's loaded archive list:
// [{ year, flights, residence }].
import { isClosedYear } from './yearWindow';
import { mergeRows, flightRowKey } from './archiveStore';

const inYear = (row, year) => typeof row?.date === 'string' && row.date.startsWith(year + '-');

export function selectDisplayData({ viewYear, flights, residence, archiveYears, today }) {
  const year = viewYear ?? String(today.getFullYear());
  const isCurrent = year === String(today.getFullYear());
  const found = (archiveYears || []).find((a) => a.year === year);
  const liveFlights = (flights || []).filter((f) => inYear(f, year) || (isCurrent && !f.date));
  const liveResidence = (residence || []).filter((r) => inYear(r, year));
  return {
    flights: mergeRows(found?.flights ?? [], liveFlights, flightRowKey),
    residence: mergeRows(found?.residence ?? [], liveResidence, (r) => r.date),
    readOnly: isClosedYear(year, today),
    year,
  };
}

// Years for the switcher, newest first: every year in the archive or in the
// live rows except the current one.
export function yearList({ archiveYears, flights, residence, today }) {
  const years = new Set((archiveYears || []).map((a) => a.year).filter(Boolean));
  for (const row of [...(flights || []), ...(residence || [])]) {
    if (typeof row?.date === 'string' && /^\d{4}-/.test(row.date)) years.add(row.date.slice(0, 4));
  }
  years.delete(String(today.getFullYear()));
  return [...years].sort((a, b) => b.localeCompare(a));
}

// Adjacent year for the prev/next banner controls.
// dir = -1 → older, dir = +1 → newer. Returns a year string or null at the ends.
export function adjacentYear(years, current, dir) {
  const asc = [...(years || [])].sort((a, b) => a.localeCompare(b));
  const i = asc.indexOf(current);
  if (i === -1) return null;
  const j = i + dir;
  if (j < 0 || j >= asc.length) return null;
  return asc[j];
}

// Flights the pay-summary reconcile must know about: the live list plus every
// archived year. The boot-time auto-archive moves prior-year flights out of
// the live list, but a month's pay summary arrives ~2 weeks after month end —
// so the December summary lands in January, after the year was archived, and
// against the live list alone every one of its flights looked "missing" and
// was offered again (a second copy of the whole month in the archived year).
export function flightsIncludingArchived(liveFlights, archiveYears) {
  const archived = (archiveYears || []).flatMap((a) => a?.flights || []);
  return [...(liveFlights || []), ...archived];
}

// A flight plan (or other import) for a flight the auto-archive has already
// moved out of the live list would be stored as a second live copy, then merged
// into the archive as a duplicate row. Give such a row the archived id so it
// replaces that flight instead. Rows with a live match are left to the merge.
export function adoptArchivedIds(incoming, liveFlights, archiveYears) {
  const liveKeys = new Set((liveFlights || []).map(flightRowKey));
  const archivedById = new Map();
  for (const f of flightsIncludingArchived([], archiveYears)) {
    const k = flightRowKey(f);
    if (!archivedById.has(k)) archivedById.set(k, f.id);
  }
  return (incoming || []).map((f) => {
    const k = flightRowKey(f);
    return !liveKeys.has(k) && archivedById.has(k) ? { ...f, id: archivedById.get(k) } : f;
  });
}
