import { describe, it, expect } from 'vitest';
import { selectDisplayData, yearList, adjacentYear, flightsIncludingArchived, adoptArchivedIds } from '../archiveView';

const archiveYears = [
  { year: '2025', flights: [{ id: 'a' }], residence: [{ date: '2025-01-01', location: 'canada' }] },
  { year: '2024', flights: [{ id: 'b' }], residence: [] },
];

const jan5 = new Date(2027, 0, 5, 12);
const mar2 = new Date(2027, 2, 2, 12);

describe('selectDisplayData', () => {
  it('shows the current year and is editable when viewYear is null', () => {
    const live = {
      viewYear: null, today: jan5, archiveYears,
      flights: [{ id: 'live', date: '2027-01-03' }],
      residence: [{ date: '2027-01-01' }],
    };
    const r = selectDisplayData(live);
    expect(r.flights).toEqual([{ id: 'live', date: '2027-01-03' }]);
    expect(r.residence).toEqual([{ date: '2027-01-01' }]);
    expect(r.readOnly).toBe(false);
    expect(r.year).toBe('2027');
  });

  it("the current-year view leaves out last year's live rows", () => {
    const r = selectDisplayData({
      viewYear: null, today: jan5, archiveYears: [],
      flights: [{ id: 'old', date: '2026-12-28' }, { id: 'new', date: '2027-01-03' }],
      residence: [{ date: '2026-12-30' }, { date: '2027-01-02' }],
    });
    expect(r.flights.map((f) => f.id)).toEqual(['new']);
    expect(r.residence.map((d) => d.date)).toEqual(['2027-01-02']);
  });

  it('shows every hand-entered flight that has no id and no flight number', () => {
    const flights = [{ date: '2027-01-03', flightNumber: '', totalTime: 1 }, { date: '2027-01-04', flightNumber: '', totalTime: 2 }];
    expect(selectDisplayData({ viewYear: null, today: jan5, flights, residence: [], archiveYears: [] }).flights).toEqual(flights);
  });

  it('undated live flights appear only in the current-year view', () => {
    const flights = [{ id: 'x' }];
    expect(selectDisplayData({ viewYear: null, today: jan5, flights, residence: [], archiveYears: [] }).flights).toHaveLength(1);
    expect(selectDisplayData({ viewYear: '2026', today: jan5, flights, residence: [], archiveYears: [] }).flights).toHaveLength(0);
  });

  it('last year is editable until March', () => {
    const args = {
      viewYear: '2026', archiveYears: [],
      flights: [{ id: 'old', date: '2026-12-28' }, { id: 'new', date: '2027-01-03' }],
      residence: [],
    };
    const jan = selectDisplayData({ ...args, today: jan5 });
    expect(jan.flights.map((f) => f.id)).toEqual(['old']);
    expect(jan.readOnly).toBe(false);
    expect(selectDisplayData({ ...args, today: mar2 }).readOnly).toBe(true);
  });

  it('returns the archived year data and readOnly=true for a closed year', () => {
    const r = selectDisplayData({ viewYear: '2025', flights: [{ id: 'live', date: '2027-01-01' }], residence: [], archiveYears, today: jan5 });
    expect(r.flights).toEqual([{ id: 'a' }]);
    expect(r.residence).toEqual([{ date: '2025-01-01', location: 'canada' }]);
    expect(r.readOnly).toBe(true);
    expect(r.year).toBe('2025');
  });

  it('returns empty arrays (still read-only) when the year is missing', () => {
    const r = selectDisplayData({ viewYear: '2020', flights: [{ id: 'live' }], residence: [], archiveYears, today: jan5 });
    expect(r.flights).toEqual([]);
    expect(r.residence).toEqual([]);
    expect(r.readOnly).toBe(true);
  });

  it('a closed year shows archive and late live rows once', () => {
    const r = selectDisplayData({
      viewYear: '2026', today: mar2,
      archiveYears: [{ year: '2026', flights: [{ id: 'a1', date: '2026-12-28', flightNumber: 'AC0870', totalTime: 5, _lastModified: '2027-01-01T00:00:00.000Z' }], residence: [] }],
      flights: [{ id: 'l1', date: '2026-12-28', flightNumber: 'AC870', totalTime: 9, _lastModified: '2027-02-01T00:00:00.000Z' }],
      residence: [],
    });
    expect(r.flights).toHaveLength(1);
    expect(r.flights[0].totalTime).toBe(9);
  });
});

describe('yearList', () => {
  it('returns archive years newest-first as strings, dropping falsy', () => {
    const today = jan5;
    expect(yearList({ archiveYears, today })).toEqual(['2025', '2024']);
    expect(yearList({ archiveYears: [{ year: '2023' }, { year: null }, { year: '2024' }], today })).toEqual(['2024', '2023']);
    expect(yearList({ archiveYears: undefined, today })).toEqual([]);
  });

  it('offers last year while it is still live', () => {
    expect(yearList({
      archiveYears: [], today: jan5,
      flights: [{ id: 'a', date: '2026-12-28' }, { id: 'b', date: '2027-01-03' }],
      residence: [{ date: '2027-01-02' }],
    })).toEqual(['2026']);
  });
});

describe('adjacentYear', () => {
  const years = ['2025', '2024', '2023'];
  it('returns the older year for dir -1', () => {
    expect(adjacentYear(years, '2024', -1)).toBe('2023');
  });
  it('returns the newer year for dir +1', () => {
    expect(adjacentYear(years, '2024', +1)).toBe('2025');
  });
  it('returns null at the ends', () => {
    expect(adjacentYear(years, '2023', -1)).toBeNull();
    expect(adjacentYear(years, '2025', +1)).toBeNull();
  });
  it('returns null when current is not in the list', () => {
    expect(adjacentYear(years, '2099', -1)).toBeNull();
  });
});

describe('flightsIncludingArchived', () => {
  it("returns the live flights followed by every archived year's flights", () => {
    expect(flightsIncludingArchived([{ id: 'live' }], archiveYears)).toEqual([{ id: 'live' }, { id: 'a' }, { id: 'b' }]);
  });

  it('tolerates a missing archive list and years without flights', () => {
    expect(flightsIncludingArchived([{ id: 'live' }], undefined)).toEqual([{ id: 'live' }]);
    expect(flightsIncludingArchived([], [{ year: '2024' }])).toEqual([]);
  });
});

describe('adoptArchivedIds', () => {
  const archived = [{ year: '2026', flights: [{ id: 'f-2026-12-28-ac0870', date: '2026-12-28', flightNumber: 'AC0870' }], residence: [] }];
  const parsed = { id: 'pdf-AC870-2026-12-28-0', date: '2026-12-28', flightNumber: 'AC870', totalTime: 7.1 };

  it("a late flight plan takes the archived flight's id", () => {
    const out = adoptArchivedIds([parsed], [], archived);
    expect(out[0]).toEqual({ ...parsed, id: 'f-2026-12-28-ac0870' });
  });

  it('leaves the row untouched when a live match exists', () => {
    const live = [{ id: 'live-1', date: '2026-12-28', flightNumber: 'AC0870' }];
    expect(adoptArchivedIds([parsed], live, archived)).toEqual([parsed]);
  });

  it('leaves rows without an archived match, a date or a flight number alone', () => {
    const noNumber = { id: 'x1', date: '2026-12-28', flightNumber: '' };
    const other = { id: 'x2', date: '2026-12-29', flightNumber: 'AC0870' };
    const arch = [{ year: '2026', flights: [{ id: 'a1', date: '2026-12-28', flightNumber: '' }], residence: [] }];
    expect(adoptArchivedIds([noNumber, other], [], arch)).toEqual([noNumber, other]);
  });
});
