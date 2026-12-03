import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';

vi.mock('../../../utils/useIsMobile', () => ({ useIsMobile: () => false }));

import ArchiveTab from '../ArchiveTab';

afterEach(cleanup);

// The archive tiles must use the same day counter as the Dashboard and the
// Calendar (tallyResidence): distinct dates, no-location rows untracked.
describe('ArchiveTab day counts', () => {
  it('counts distinct dates and ignores location-less rows', () => {
    const residence = [
      { date: '2025-06-01', location: 'mexico' },
      { date: '2025-06-01', location: 'mexico' }, // duplicate date
      { date: '2025-06-02', location: 'canada' },
      { date: '2025-06-03' },                    // no location: untracked
    ];
    const { container } = render(
      <ArchiveTab
        archiveYears={[{ year: '2025', flights: [], residence }]}
        expandedArchiveYear="2025"
        setExpandedArchiveYear={() => {}}
        onOpenYear={() => {}}
        onBackupToDrive={() => {}}
        onRestoreFromDrive={() => {}}
      />,
    );
    const text = container.textContent;
    const outside = text.match(/(\d+)OUTSIDE CA/);
    const canada = text.match(/(\d+)CA DAYS/);
    expect(outside && Number(outside[1])).toBe(1);
    expect(canada && Number(canada[1])).toBe(1);
  });
});

describe('ArchiveTab Canada %', () => {
  it('archive card shows the time-based Canada %', () => {
    const flights = [
      { id: 'a', date: '2025-06-01', totalTime: 10, canadianTime: 1.69, distance: 1000, canadianDistance: 150 },
      { id: 'b', date: '2025-06-02', totalTime: 0, canadianTime: 0, distance: 0 },
    ];
    const { container } = render(
      <ArchiveTab archiveYears={[{ year: '2025', flights, residence: [] }]} expandedArchiveYear="2025" setExpandedArchiveYear={() => {}} />,
    );
    expect(container.textContent).toContain('16.9%CA TIME %');
    expect(container.textContent).not.toMatch(/\b15%CA TIME/);
  });
});
