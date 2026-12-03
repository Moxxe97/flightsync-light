import { describe, it, expect } from 'vitest';
import { parseArchiveKey, buildManifest, mergeYearData, mergeRows, flightRowKey, lastModifiedMs, ARCHIVE_SCHEMA } from '../archiveStore';

describe('parseArchiveKey', () => {
  it('parses flights and residence archive keys', () => {
    expect(parseArchiveKey('ac-flights-archive-2025')).toEqual({ kind: 'flights', year: '2025' });
    expect(parseArchiveKey('ac-residence-archive-2024')).toEqual({ kind: 'residence', year: '2024' });
  });
  it('returns null for non-archive keys', () => {
    expect(parseArchiveKey('ac-flights-data')).toBeNull();
    expect(parseArchiveKey('ac-flights-archive-20')).toBeNull();
    expect(parseArchiveKey(null)).toBeNull();
    expect(parseArchiveKey(42)).toBeNull();
  });
});

describe('buildManifest', () => {
  it('summarizes a year and keeps only that year/owned ids', () => {
    const flights = [
      { id: 'f1', date: '2025-03-02' },
      { id: 'f2', date: '2025-11-20' },
    ];
    const residence = [{ date: '2025-03-02' }, { date: '2025-03-03' }];
    const m = buildManifest({
      year: '2025', flights, residence,
      ofpFlightIds: ['f1', 'fX'],
      bpDates: ['2025-03-02', '2024-12-31'],
    });
    expect(m.schema).toBe(ARCHIVE_SCHEMA);
    expect(m.flightCount).toBe(2);
    expect(m.residenceDays).toBe(2);
    expect(m.dateRange).toEqual({ from: '2025-03-02', to: '2025-11-20' });
    expect(m.ofpFlightIds).toEqual(['f1']);
    expect(m.bpDates).toEqual(['2025-03-02']);
  });
  it('handles an empty year', () => {
    const m = buildManifest({ year: '2025', flights: [], residence: [] });
    expect(m.flightCount).toBe(0);
    expect(m.dateRange).toBeNull();
    expect(m.ofpFlightIds).toEqual([]);
    expect(m.bpDates).toEqual([]);
  });
});

describe('mergeYearData', () => {
  it('dedupes flights by id and residence by date, existing wins', () => {
    const existing = { flights: [{ id: 'f1', date: '2025-01-01', v: 'old' }], residence: [{ date: '2025-01-01', location: 'canada' }] };
    const incoming = { flights: [{ id: 'f1', date: '2025-01-01', v: 'new' }, { id: 'f2', date: '2025-02-02' }], residence: [{ date: '2025-01-01', location: 'mexico' }, { date: '2025-02-02', location: 'transit' }] };
    const out = mergeYearData(existing, incoming);
    expect(out.flights).toEqual([{ id: 'f1', date: '2025-01-01', v: 'old' }, { id: 'f2', date: '2025-02-02' }]);
    expect(out.residence).toEqual([{ date: '2025-01-01', location: 'canada' }, { date: '2025-02-02', location: 'transit' }]);
  });
  it('works with no existing record', () => {
    const out = mergeYearData(undefined, { flights: [{ id: 'f1' }], residence: [] });
    expect(out.flights).toEqual([{ id: 'f1' }]);
    expect(out.residence).toEqual([]);
  });
});

describe('lastModifiedMs', () => {
  it('reads an ISO string, a number, and a missing or invalid value', () => {
    expect(lastModifiedMs({ _lastModified: '2027-01-02T00:00:00Z' })).toBe(Date.parse('2027-01-02T00:00:00Z'));
    expect(lastModifiedMs({ _lastModified: 1800000000000 })).toBe(1800000000000);
    expect(lastModifiedMs({})).toBe(0);
    expect(lastModifiedMs(undefined)).toBe(0);
    expect(lastModifiedMs({ _lastModified: 'garbage' })).toBe(0);
  });
});

describe('flightRowKey', () => {
  it('treats AC50 and AC0050 on one date as the same flight', () => {
    expect(flightRowKey({ id: 'a', date: '2026-05-01', flightNumber: 'AC50' }))
      .toBe(flightRowKey({ id: 'b', date: '2026-05-01', flightNumber: 'AC0050' }));
  });
  it('falls back to the id when date or flight number is missing', () => {
    expect(flightRowKey({ id: 'a', date: '2026-05-01' })).toBe('id:a');
    expect(flightRowKey({ id: 'b', flightNumber: 'AC1' })).toBe('id:b');
  });
});

describe('mergeRows', () => {
  const byDate = (r) => r.date;
  it('keeps first-seen order and the stored id; ties go to the stored copy', () => {
    const out = mergeRows([{ id: 1, date: 'd1', v: 'a' }], [{ id: 2, date: 'd1', v: 'b' }, { id: 3, date: 'd2' }], byDate);
    expect(out).toEqual([{ id: 1, date: 'd1', v: 'a' }, { id: 3, date: 'd2' }]);
  });
  it('compares numeric and ISO timestamps together', () => {
    const out = mergeRows([{ id: 1, date: 'd', v: 'a', _lastModified: '2027-01-01T00:00:00Z' }],
      [{ id: 2, date: 'd', v: 'b', _lastModified: Date.parse('2027-02-01T00:00:00Z') }], byDate);
    expect(out).toEqual([{ id: 1, date: 'd', v: 'b', _lastModified: Date.parse('2027-02-01T00:00:00Z') }]);
  });
  it('keeps rows with no key apart', () => {
    expect(mergeRows([{ id: 1 }], [{ id: 2 }], byDate)).toHaveLength(2);
  });
  it("{ tie: 'incoming' } lets the incoming copy win a tie, never an older one", () => {
    const a = [{ id: 1, date: 'd', v: 'a', _lastModified: '2027-01-01T00:00:00Z' }];
    const tied = mergeRows(a, [{ id: 2, date: 'd', v: 'b', _lastModified: '2027-01-01T00:00:00Z' }], byDate, { tie: 'incoming' });
    expect(tied).toEqual([{ id: 1, date: 'd', v: 'b', _lastModified: '2027-01-01T00:00:00Z' }]);
    const untimestamped = mergeRows([{ id: 1, date: 'd', v: 'a' }], [{ id: 2, date: 'd', v: 'b' }], byDate, { tie: 'incoming' });
    expect(untimestamped[0].v).toBe('b');
    const older = mergeRows(a, [{ id: 2, date: 'd', v: 'b', _lastModified: '2026-01-01T00:00:00Z' }], byDate, { tie: 'incoming' });
    expect(older[0].v).toBe('a');
  });
});

describe('mergeYearData — one row per flight, newest wins', () => {
  it('a late copy with another id joins the archived flight (AC870 = AC0870)', () => {
    const existing = { flights: [{ id: 'f-1', date: '2026-12-28', flightNumber: 'AC0870', totalTime: 6.87, blockSource: 'summary', _lastModified: '2027-01-20T00:00:00Z' }] };
    const incoming = { flights: [{ id: 'pdf-AC870-2026-12-28-0', date: '2026-12-28', flightNumber: 'AC870', totalTime: 7.1, canadianTime: 2.0, _lastModified: '2027-03-05T00:00:00Z' }] };
    const { flights } = mergeYearData(existing, incoming);
    expect(flights).toHaveLength(1);
    expect(flights[0]).toMatchObject({ id: 'f-1', flightNumber: 'AC870', totalTime: 6.87, canadianTime: 1.94, blockSource: 'summary', scheduledBlock: 7.1 });
  });
  it('a correction made after archiving wins', () => {
    const existing = { residence: [{ date: '2026-12-30', location: 'canada', _lastModified: '2027-01-02T00:00:00Z' }] };
    const incoming = { residence: [{ date: '2026-12-30', location: 'international', _lastModified: '2027-02-10T00:00:00Z' }] };
    expect(mergeYearData(existing, incoming).residence[0].location).toBe('international');
  });
  it('an older copy never replaces a newer one', () => {
    const existing = { residence: [{ date: '2026-12-30', location: 'international', _lastModified: '2027-02-10T00:00:00Z' }] };
    const incoming = { residence: [{ date: '2026-12-30', location: 'canada', _lastModified: '2027-01-02T00:00:00Z' }] };
    expect(mergeYearData(existing, incoming).residence).toEqual(existing.residence);
  });
  it('untimestamped rows never replace stored ones', () => {
    const existing = { residence: [{ date: '2026-12-30', location: 'canada', _lastModified: '2027-01-02T00:00:00Z' }] };
    const incoming = { residence: [{ date: '2026-12-30', location: 'international' }] };
    expect(mergeYearData(existing, incoming).residence).toEqual(existing.residence);
  });
  it('flights without a flight number or date are kept apart by id', () => {
    const { flights } = mergeYearData(undefined, { flights: [{ id: 'a', date: '2026-05-01' }, { id: 'b', date: '2026-05-01' }] });
    expect(flights).toHaveLength(2);
  });
  it('hand-entered flights with no id and no flight number are never collapsed', () => {
    // Reachable through a JSON import: isValidFlight accepts flightNumber '' and no id.
    const a = { date: '2026-05-01', flightNumber: '', totalTime: 1 };
    const b = { date: '2026-05-02', flightNumber: '', totalTime: 2 };
    expect(mergeYearData(undefined, { flights: [a, b] }).flights).toEqual([a, b]);
    expect(mergeYearData({ flights: [a] }, { flights: [b] }).flights).toEqual([a, b]);
    expect(mergeRows([a], [b], flightRowKey, { tie: 'incoming' })).toEqual([a, b]);
  });
  it('existing duplicates collapse to the newest', () => {
    const existing = { flights: [
      { id: 'x1', date: '2026-05-01', flightNumber: 'AC50', totalTime: 5, _lastModified: '2026-06-01T00:00:00Z' },
      { id: 'x2', date: '2026-05-01', flightNumber: 'AC0050', totalTime: 6, _lastModified: '2026-07-01T00:00:00Z' },
    ] };
    const { flights } = mergeYearData(existing, { flights: [] });
    expect(flights).toEqual([{ id: 'x1', date: '2026-05-01', flightNumber: 'AC0050', totalTime: 6, _lastModified: '2026-07-01T00:00:00Z' }]);
  });
  it('a newer stored summary row keeps its paid block against an older copy without it', () => {
    const existing = { flights: [{ id: 'f', date: '2026-05-01', flightNumber: 'AC1', totalTime: 4, canadianTime: 1, blockSource: 'summary', scheduledBlock: 4.2, _lastModified: '2027-01-01T00:00:00Z' }] };
    const incoming = { flights: [{ id: 'g', date: '2026-05-01', flightNumber: 'AC1', totalTime: 4.2, canadianTime: 1, _lastModified: '2026-06-01T00:00:00Z' }] };
    expect(mergeYearData(existing, incoming).flights).toEqual(existing.flights);
  });
});
