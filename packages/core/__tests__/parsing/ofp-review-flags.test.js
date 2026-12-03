import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseOfp } from '../../src/parsing/ofp.js';
import { mergeImportedFlights, findExistingFlight } from '../../src/parsing/merge-flights.js';

// Review of 2026-11-26: a flight plan whose flight log was not read still scored
// 100 % confidence, with Canadian time from the 880 nm fallback, departure
// defaulted to YUL and the date to today — wrong numbers that looked certain.
// Now nothing is invented: what's missing is flagged for the import review
// (`_review` codes) and confidence drops to Low.
const clean = readFileSync(new URL('./fixtures/ofp-yul-lhr-clean.txt', import.meta.url), 'utf8');
const header = 'AC0871 / ACA871  15 JUN 2026   CYUL/YUL - EGLL/LHR\nG/C 2816   EET 0615\nBLOCK TIME   0001   0615\n';

describe('parseOfp flags what it could not read', () => {
  it('a complete flight plan needs no review and keeps full confidence', () => {
    const f = parseOfp(clean).flights[0];
    expect(f._review).toEqual([]);
    expect(f._confidence).toBe(100);
  });

  it('flags an unread flight log and drops confidence to Low', () => {
    const f = parseOfp(header).flights[0];
    expect(f._review).toContain('no-flight-log');
    expect(f._confidence).toBeLessThan(50);
  });

  it('leaves the date empty instead of using today', () => {
    const f = parseOfp('AC0871 / ACA871   CYUL/YUL - EGLL/LHR\nG/C 2816   EET 0615\nBLOCK TIME   0001   0615\n' + clean.slice(clean.indexOf('FLIGHT LOG'))).flights[0];
    expect(f.date).toBe('');
    expect(f._review).toContain('no-date');
  });

  it('leaves the route empty instead of assuming YUL', () => {
    const f = parseOfp('AC0871 / ACA871  15 JUN 2026\nG/C 2816   EET 0615\nBLOCK TIME   0001   0615\n').flights[0];
    expect(f.departure).toBe('');
    expect(f.arrival).toBe('');
    expect(f._review).toContain('no-route');
  });
});

// Review of 2026-11-26 (Sept OFP-6): the import merge keyed on the raw flight
// number, so a stored "AC50" and an imported "AC0050" on the same day became two
// rows — the flight's hours counted twice. The reconcile already treated them as
// the same flight.
describe('mergeImportedFlights matches flight numbers like the reconcile', () => {
  const stored = { id: 'f-2026-03-11-ac50', date: '2026-03-11', flightNumber: 'AC50', totalTime: 13.9, canadianTime: 3 };
  const parsed = { id: 'pdf-AC0050-2026-03-11-0', date: '2026-03-11', flightNumber: 'AC0050', totalTime: 13.85, canadianTime: 2.9 };

  it('updates the stored flight instead of adding a second one', () => {
    const { flights, added, updated } = mergeImportedFlights([stored], [parsed], { timestamp: 1, deviceId: 'D' });
    expect(flights).toHaveLength(1);
    expect(added).toBe(0);
    expect(updated).toBe(1);
    expect(flights[0].id).toBe('f-2026-03-11-ac50');
  });

  it('finds the stored flight for the OFP file the same way', () => {
    expect(findExistingFlight([stored], parsed)?.id).toBe('f-2026-03-11-ac50');
  });

  it('still keeps different flights apart', () => {
    const other = { ...parsed, flightNumber: 'AC0051', id: 'pdf-AC0051-2026-03-11-0' };
    expect(mergeImportedFlights([stored], [other], { timestamp: 1, deviceId: 'D' }).flights).toHaveLength(2);
  });
});

// An OFP whose route could not be read must not wipe the route already stored
// from the pay summary or the calendar.
describe('mergeImportedFlights keeps stored values over unread ones', () => {
  it('keeps the stored route and date when the OFP route is empty, still updating the rest', () => {
    const stored = { id: 'f-1', date: '2026-03-11', flightNumber: 'AC0050', departure: 'YUL', arrival: 'LHR', totalTime: 6, canadianTime: 1 };
    const parsed = { id: 'pdf-AC0050-2026-03-11-0', date: '2026-03-11', flightNumber: 'AC0050', departure: '', arrival: '', totalTime: 6.4, canadianTime: 1.2 };
    const { flights, updated, added } = mergeImportedFlights([stored], [parsed], { timestamp: 5, deviceId: 'D' });
    expect(updated).toBe(1);
    expect(added).toBe(0);
    expect(flights[0]).toMatchObject({ id: 'f-1', departure: 'YUL', arrival: 'LHR', totalTime: 6.4, canadianTime: 1.2, _lastModified: 5 });
  });

  it('also keeps the route of a flight that holds a paid block', () => {
    const stored = { id: 'f-2', date: '2026-03-12', flightNumber: 'AC0051', departure: 'LHR', arrival: 'YUL', totalTime: 7, canadianTime: 2, blockSource: 'summary' };
    const parsed = { id: 'pdf-AC0051-2026-03-12-0', date: '2026-03-12', flightNumber: 'AC0051', departure: '', arrival: '', totalTime: 7.2, canadianTime: 2.4 };
    const { flights } = mergeImportedFlights([stored], [parsed], { timestamp: 5, deviceId: 'D' });
    expect(flights[0]).toMatchObject({ id: 'f-2', departure: 'LHR', arrival: 'YUL', totalTime: 7, blockSource: 'summary' });
  });
});
