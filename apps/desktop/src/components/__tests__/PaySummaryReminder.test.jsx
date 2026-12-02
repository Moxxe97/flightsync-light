import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import PaySummaryReminder from '../PaySummaryReminder';

afterEach(cleanup);

describe('PaySummaryReminder', () => {
  it('names the months still on scheduled hours and opens the import', () => {
    const onImport = vi.fn();
    render(<PaySummaryReminder months={['2026-09', '2026-10']} onImport={onImport} />);
    expect(screen.getByText(/September and October 2026/)).toBeTruthy();
    expect(screen.getByText(/scheduled/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Import pay summary/ }));
    expect(onImport).toHaveBeenCalled();
  });

  it('shows nothing when every month is done', () => {
    const { container } = render(<PaySummaryReminder months={[]} onImport={() => {}} />);
    expect(container.textContent).toBe('');
  });
});
