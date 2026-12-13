// The pay-summary reminder can be waived per device (Data-tab switch, like
// the year-globe one). When waived, the Dashboard banner never renders;
// read-only (archive) views still never show it either way.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';

vi.mock('../../../utils/useIsMobile', () => ({ useIsMobile: () => false }));
vi.mock('../../PdfImportCard', () => ({ default: () => null }));

import DashboardTab from '../DashboardTab';
import DataTab from '../DataTab';

afterEach(cleanup);

const flight = { id: 'f1', date: '2026-11-12', flightNumber: 'AC871', departure: 'YUL', arrival: 'DEL', totalTime: 13.3, canadianTime: 4.0, distance: 3402 };
const dashProps = {
  flights: [flight], residence: [], totalHours: 13.3, canadianHours: 4.0, canadianTimePct: 30,
  daysOutside: 0, backupOverdue: false, settings: {}, authUser: null,
  saveToGDrive: () => {}, notify: () => {},
  syncToCloud: () => {}, exportToJSON: () => {}, exportToCSV: () => {}, handleImportClick: () => {},
  fiscalYear: { year: 2026, canadianTimePct: 30, canadianHours: 4.0, totalHours: 13.3, canadianPct: 18, canadianDistance: 612, totalDistance: 3402, flights: [flight] },
  pendingSummaryMonths: ['2026-11'],
  onImportSummary: () => {},
};

const dataProps = {
  flights: [flight], residence: [], ofpFlightIds: new Set(),
  setOfpModalFlightId: () => {}, setDeleteConfirm: () => {},
  handlePdfImport: () => {}, handlePaidBlocks: () => {}, notify: () => {},
  deviceId: 'test-device',
};

describe('Dashboard banner gate', () => {
  it('hides the reminder when payReminderOn is false', () => {
    render(<DashboardTab {...dashProps} payReminderOn={false} />);
    expect(screen.queryByText(/Pay summary not imported/)).toBeNull();
  });

  it('shows the reminder when payReminderOn is true', () => {
    render(<DashboardTab {...dashProps} payReminderOn={true} />);
    expect(screen.getByText(/Pay summary not imported/)).toBeTruthy();
  });

  it('readOnly still wins over payReminderOn', () => {
    render(<DashboardTab {...dashProps} payReminderOn={true} readOnly={true} />);
    expect(screen.queryByText(/Pay summary not imported/)).toBeNull();
  });
});

describe('Data-tab switch', () => {
  it('renders on-state and fires the callback', () => {
    const onToggle = vi.fn();
    render(<DataTab {...dataProps} payReminderOn={true} onTogglePayReminder={onToggle} />);
    const btn = screen.getByRole('button', { name: 'Pay-summary reminder: on' });
    expect(btn.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(btn);
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  it('renders off-state label', () => {
    render(<DataTab {...dataProps} payReminderOn={false} onTogglePayReminder={() => {}} />);
    const btn = screen.getByRole('button', { name: 'Pay-summary reminder: off' });
    expect(btn.getAttribute('aria-pressed')).toBe('false');
  });

  it('is absent without onTogglePayReminder', () => {
    render(<DataTab {...dataProps} />);
    expect(screen.queryByRole('button', { name: /Pay-summary reminder/ })).toBeNull();
  });
});
