/* global __dirname */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  yearFlights, yearTotals, densifyRoute, trackFromText, routePoints,
  readTracks, saveTrack, introEnabled, setIntroEnabled, TRACKS_KEY, INTRO_KEY,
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
  it('counts flights, block hours and distinct airports', () => {
    const list = yearFlights([
      f('2026-02-25', 'AC0050', 'YUL', 'DEL', 13.67),
      f('2026-03-01', 'AC0051', 'DEL', 'YUL', 16.25),
      f('2026-07-14', 'AC0900', 'YUL', 'AMS', 6.75),
    ], today);
    expect(yearTotals(list)).toEqual({ flights: 3, hours: 37, airports: 3 });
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
