/* global __dirname */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  yearFlights, yearTotals, densifyRoute, trackFromText, routePoints,
  readTracks, saveTrack, introEnabled, setIntroEnabled, fillRouteTracks, TRACKS_KEY, INTRO_KEY,
} from '../yearGlobe.js';

// The year globe (owner's request 2026-12-03): when the app opens, a globe
// draws this year's flights in date order, the part over Canada in amber.
const today = new Date('2026-12-03T08:00:00');
const f = (date, flightNumber, departure, arrival, totalTime = 7) => ({ id: `pdf-${flightNumber}-${date}-0`, date, flightNumber, departure, arrival, totalTime });

describe('yearFlights', () => {
  it("keeps this calendar year's flights with known airports, oldest first", () => {
    const list = yearFlights([
      f('2026-07-14', 'AC0900', 'YUL', 'AMS'),
      f('2025-12-30', 'AC0051', 'DEL', 'YUL'),
      f('2026-02-25', 'AC0050', 'YUL', 'DEL', 14),
      f('2026-09-19', 'AC0932', 'YUL', 'CTA'),
    ], today);
    expect(list.map((x) => x.route)).toEqual(['YUL-DEL', 'YUL-AMS', 'YUL-CTA']);
    expect(list[0]).toEqual({ date: '2026-02-25', flightNumber: 'AC0050', dep: 'YUL', arr: 'DEL', route: 'YUL-DEL', hours: 14 });
  });

  it('leaves out flights without a route or with an airport it cannot place', () => {
    const list = yearFlights([
      f('2026-03-01', 'AC0001', '', 'YUL'),
      f('2026-03-02', 'AC0002', 'YUL', 'XXX'),
      { id: 'x', date: '2026-03-03', flightNumber: 'AC0003' },
    ], today);
    expect(list).toEqual([]);
  });

  it('reads ICAO codes stored by old imports', () => {
    expect(yearFlights([f('2026-05-28', 'AC0876', 'CYUL', 'LFLL')], today).map((x) => x.route)).toEqual(['YUL-LYS']);
  });
});

describe('yearTotals', () => {
  it("counts every flight of the year, like the Dashboard, even ones the globe can't draw", () => {
    const totals = yearTotals([
      f('2026-02-25', 'AC0050', 'YUL', 'DEL', 13.67),
      f('2026-03-01', 'AC0051', 'DEL', 'YUL', 16.25),
      f('2026-07-14', 'AC0900', 'YUL', 'AMS', 6.75),
      f('2026-08-02', 'AC0123', 'YUL', 'XYZ', 2),   // airport the globe can't place
      f('2026-08-03', 'AC0124', 'YUL', 'YUL', 0.5), // air turn-back
      f('2025-12-30', 'AC0051', 'DEL', 'YUL', 14),  // last year
      { id: 'x', date: '2026-09-01', flightNumber: 'AC0999' }, // no route, no hours
    ], today);
    expect(totals).toEqual({ flights: 6, hours: 39, airports: 4 });
  });
});

describe('fillRouteTracks', () => {
  const clean = readFileSync(resolve(__dirname, '../../../../../packages/core/__tests__/parsing/fixtures/ofp-yul-lhr-clean.txt'), 'utf8');
  const lhr1 = f('2026-06-15', 'AC0871', 'YUL', 'LHR');
  const lhr2 = f('2026-06-22', 'AC0871', 'YUL', 'LHR');
  const pdf = (text) => ({ data: new TextEncoder().encode(text) });
  const readText = async (bytes) => new TextDecoder().decode(bytes);
  beforeEach(() => { localStorage.clear(); });

  it('keeps the track of the first readable flight plan for each route', async () => {
    const getRecord = vi.fn(async () => pdf(clean));
    const saved = await fillRouteTracks({ flights: [lhr1, lhr2], ofpIds: new Set([lhr1.id, lhr2.id]), getRecord, readText });
    expect(saved).toBe(1);
    expect(getRecord).toHaveBeenCalledTimes(1);
    expect(readTracks()['YUL-LHR']).toHaveLength(11);
  });

  it('tries the next flight on the route when a flight plan is not on this device', async () => {
    const getRecord = vi.fn(async (id) => (id === lhr1.id ? null : pdf(clean)));
    await fillRouteTracks({ flights: [lhr1, lhr2], ofpIds: new Set([lhr1.id, lhr2.id]), getRecord, readText });
    expect(getRecord.mock.calls.map((c) => c[0])).toEqual([lhr1.id, lhr2.id]);
    expect(readTracks()['YUL-LHR']).toHaveLength(11);
  });

  it('does not read again a flight plan whose track could not be read', async () => {
    const getRecord = vi.fn(async () => pdf('no flight log here'));
    await fillRouteTracks({ flights: [lhr1], ofpIds: new Set([lhr1.id]), getRecord, readText });
    await fillRouteTracks({ flights: [lhr1], ofpIds: new Set([lhr1.id]), getRecord, readText });
    expect(getRecord).toHaveBeenCalledTimes(1);
    expect(readTracks()['YUL-LHR']).toBeUndefined();
  });

  it('skips routes that already have a track, flights without a stored plan, and stops when asked', async () => {
    saveTrack('YUL-LHR', [[45.47, -73.74], [51.47, -0.45]]);
    const del = f('2026-03-11', 'AC0050', 'YUL', 'DEL');
    const getRecord = vi.fn(async () => pdf(clean));
    await fillRouteTracks({ flights: [lhr1, del], ofpIds: new Set([lhr1.id]), getRecord, readText });
    expect(getRecord).not.toHaveBeenCalled();
    const stop = await fillRouteTracks({ flights: [del], ofpIds: new Set([del.id]), getRecord, readText, shouldStop: () => true });
    expect(stop).toBe(0);
    expect(getRecord).not.toHaveBeenCalled();
  });
});

describe('densifyRoute', () => {
  const yulLhr = densifyRoute([[45.47, -73.74], [51.47, -0.45]]);

  it('samples the path as [lon, lat, overCanada] about every 25 nm', () => {
    expect(yulLhr.length).toBeGreaterThan(2816 / 25);
    expect(yulLhr[0]).toEqual([-73.74, 45.47, 1]);
    expect(yulLhr.at(-1)).toEqual([-0.45, 51.47, 0]);
  });

  it('marks the start over Canada and the end outside it', () => {
    const flags = yulLhr.map((p) => p[2]);
    expect(flags.indexOf(0)).toBeGreaterThan(0);
    expect(flags.slice(flags.indexOf(0)).every((x) => x === 0)).toBe(true);
  });
});

describe('trackFromText', () => {
  const clean = readFileSync(resolve(__dirname, '../../../../../packages/core/__tests__/parsing/fixtures/ofp-yul-lhr-clean.txt'), 'utf8');

  it("reads the flight log's waypoints as [lat, lon]", () => {
    const track = trackFromText(clean);
    expect(track).toHaveLength(11);
    expect(track[0]).toEqual([45.47, -73.74]);
    expect(track.at(-1)).toEqual([51.47, -0.45]);
  });

  it('returns nothing for a document without a flight log', () => {
    expect(trackFromText('AC0871 / ACA871 15 JUN 2026')).toEqual([]);
  });
});

describe('routePoints', () => {
  it('uses the stored track when there is one', () => {
    const pts = routePoints('YUL-LHR', { 'YUL-LHR': [[45.47, -73.74], [55, -30], [51.47, -0.45]] });
    expect(pts.some(([lon, lat]) => Math.abs(lat - 55) < 0.01 && Math.abs(lon + 30) < 0.01)).toBe(true);
  });

  it('draws a direct line between the airports otherwise', () => {
    const pts = routePoints('YUL-LHR', {});
    expect(pts[0]).toEqual([-73.74, 45.47, 1]);
    expect(pts.at(-1)).toEqual([-0.45, 51.47, 0]);
  });
});

describe('device storage', () => {
  beforeEach(() => { localStorage.clear(); });

  it('keeps tracks per route and survives junk or a refused storage', () => {
    saveTrack('YUL-DEL', [[45.47, -73.74], [28.57, 77.1]]);
    saveTrack('YUL-AMS', [[45.47, -73.74], [52.31, 4.76]]);
    expect(Object.keys(readTracks())).toEqual(['YUL-DEL', 'YUL-AMS']);
    localStorage.setItem(TRACKS_KEY, '{not json');
    expect(readTracks()).toEqual({});
    const spy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    expect(readTracks()).toEqual({});
    expect(introEnabled()).toBe(true);
    spy.mockRestore();
  });

  it('shows the intro unless it was turned off on this device', () => {
    expect(introEnabled()).toBe(true);
    setIntroEnabled(false);
    expect(localStorage.getItem(INTRO_KEY)).toBe('off');
    expect(introEnabled()).toBe(false);
    setIntroEnabled(true);
    expect(introEnabled()).toBe(true);
  });
});
