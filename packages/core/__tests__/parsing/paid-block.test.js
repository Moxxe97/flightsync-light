import { describe, it, expect } from 'vitest';
import { applyPaidBlock, paidBlockUpdates } from '../../src/parsing/paid-block.js';
import { mergeImportedFlights } from '../../src/parsing/merge-flights.js';

// Owner's decision (2026-12-02): a flight's hours are the actual paid block from
// the pay summary; the OFP keeps deciding which share of them was over Canada.
// The OFP's BLOCK TIME is the scheduled column (+1.9 % on 37 real flights).

// Real case from the September review: scheduled 7.58 h, paid 6.87 h (412 min).
const ofpFlight = {
  id: 'pdf-AC0051-2026-03-21-0', date: '2026-03-21', flightNumber: 'AC0051',
  departure: 'DEL', arrival: 'YUL', totalTime: 7.58, canadianTime: 1.68,
  distance: 6100, canadianDistance: 1350,
};

describe('applyPaidBlock', () => {
  it('sets the paid block and keeps the Canadian share', () => {
    const f = applyPaidBlock(ofpFlight, 412);
    expect(f.totalTime).toBe(6.87);
    expect(f.canadianTime).toBe(1.52); // 6.87 × 1.68 / 7.58
    expect(f.blockSource).toBe('summary');
    expect(f.scheduledBlock).toBe(7.58);
    expect(f.distance).toBe(6100); // distances are not times: untouched
  });

  it('remembers the original scheduled block when applied again', () => {
    const twice = applyPaidBlock(applyPaidBlock(ofpFlight, 412), 415);
    expect(twice.totalTime).toBe(6.92);
    expect(twice.scheduledBlock).toBe(7.58);
  });

  it('leaves the flight alone without a usable block', () => {
    for (const m of [0, -5, NaN, null, undefined, 24 * 60 + 1]) {
      expect(applyPaidBlock(ofpFlight, m)).toBe(ofpFlight);
    }
  });

  it('never makes Canadian time larger than the flight', () => {
    const f = applyPaidBlock({ ...ofpFlight, canadianTime: 9 }, 412);
    expect(f.canadianTime).toBeLessThanOrEqual(f.totalTime);
  });

  it('does not mutate its input', () => {
    const copy = { ...ofpFlight };
    applyPaidBlock(ofpFlight, 412);
    expect(ofpFlight).toEqual(copy);
  });
});

describe('paidBlockUpdates', () => {
  const summary = [
    { date: '2026-03-21', flightNumber: 'AC0051', flightType: 'flown', blockMinutes: 412 },
    { date: '2026-03-11', flightNumber: 'AC0050', flightType: 'flown', blockMinutes: 840 },
  ];

  it('returns the stored flights the summary corrects, matched like the reconcile (AC51 = AC0051)', () => {
    const stored = [{ ...ofpFlight, flightNumber: 'AC51' }];
    const { updates, deltaHours } = paidBlockUpdates(summary, stored);
    expect(updates).toHaveLength(1);
    expect(updates[0]).toMatchObject({ id: 'pdf-AC0051-2026-03-21-0', totalTime: 6.87, blockSource: 'summary' });
    expect(deltaHours).toBe(-0.71);
  });

  it('skips flights that already carry this paid block', () => {
    const stored = [applyPaidBlock(ofpFlight, 412)];
    expect(paidBlockUpdates(summary, stored).updates).toEqual([]);
  });

  it('ignores summary rows that are not stored (those are offered as missing)', () => {
    expect(paidBlockUpdates(summary, []).updates).toEqual([]);
  });
});

describe('mergeImportedFlights keeps a paid block', () => {
  it('an OFP imported after the pay summary keeps the paid hours and brings its Canadian share', () => {
    const paid = applyPaidBlock(ofpFlight, 412);
    const reparsed = { ...ofpFlight, totalTime: 7.6, canadianTime: 2.0 }; // e.g. a corrected OFP
    const { flights } = mergeImportedFlights([paid], [reparsed], { timestamp: 1, deviceId: 'D' });
    expect(flights[0].totalTime).toBe(6.87);
    expect(flights[0].canadianTime).toBe(1.81); // 6.87 × 2.0 / 7.6
    expect(flights[0].blockSource).toBe('summary');
    expect(flights[0].scheduledBlock).toBe(7.6);
  });

  it('a flight added from the summary keeps its paid hours when its OFP arrives', () => {
    const fromSummary = { id: 'f-2026-03-21-ac0051', date: '2026-03-21', flightNumber: 'AC0051', totalTime: 6.87, canadianTime: 1.2, distance: 6100, canadianDistance: 1200, blockSource: 'summary' };
    const { flights } = mergeImportedFlights([fromSummary], [ofpFlight], { timestamp: 1, deviceId: 'D' });
    expect(flights[0]).toMatchObject({ id: 'f-2026-03-21-ac0051', totalTime: 6.87, canadianTime: 1.52, canadianDistance: 1350 });
  });

  it('without a paid block, the OFP still overwrites as before', () => {
    const { flights } = mergeImportedFlights([{ ...ofpFlight, totalTime: 5 }], [ofpFlight], { timestamp: 1, deviceId: 'D' });
    expect(flights[0].totalTime).toBe(7.58);
    expect(flights[0].blockSource).toBeUndefined();
  });
});
