import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react';
import YearGlobe from '../YearGlobe.jsx';
import IntroBoundary from '../IntroBoundary.jsx';

// The year globe intro: this year's flights draw in date order, then the
// year's totals show and the app opens by itself 3 s later (or at once on
// "Open FlightSync", "Skip" or Escape).
const today = new Date('2026-12-03T08:00:00');
const flights = [
  { id: 'a', date: '2026-02-25', flightNumber: 'AC0050', departure: 'YUL', arrival: 'DEL', totalTime: 13.67 },
  { id: 'b', date: '2026-03-01', flightNumber: 'AC0051', departure: 'DEL', arrival: 'YUL', totalTime: 16.25 },
  { id: 'c', date: '2026-07-14', flightNumber: 'AC0900', departure: 'YUL', arrival: 'AMS', totalTime: 6.75 },
  { id: 'd', date: '2025-12-30', flightNumber: 'AC0051', departure: 'DEL', arrival: 'YUL', totalTime: 14 },
];

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

const renderGlobe = (onDone = vi.fn()) => { render(<YearGlobe flights={flights} today={today} tracks={{}} onDone={onDone} />); return onDone; };

describe('YearGlobe', () => {
  it("names the year and walks through this year's flights", () => {
    renderGlobe();
    expect(screen.getByText('2026')).toBeTruthy();
    expect(screen.getByText('your year so far')).toBeTruthy();
    // Flights start 0.9 s in, 90 ms apart, oldest first.
    act(() => { vi.advanceTimersByTime(1000); });
    expect(screen.getByText(/Flight 2 of 3/).textContent).toContain('AC 51 DEL → YUL');
    expect(screen.getByText('March')).toBeTruthy();
    act(() => { vi.advanceTimersByTime(200); });
    expect(screen.getByText(/Flight 3 of 3/).textContent).toContain('AC 900 YUL → AMS');
    expect(screen.getByText('July')).toBeTruthy();
  });

  it("shows the year's totals at the end, then opens the app 3 s later", () => {
    const onDone = renderGlobe();
    act(() => { vi.advanceTimersByTime(4000); });
    expect(screen.getByTestId('globe-flights').textContent).toBe('3');
    expect(screen.getByTestId('globe-hours').textContent).toBe('37');
    expect(screen.getByTestId('globe-airports').textContent).toBe('3');
    expect(onDone).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(3100); });
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it('opens the app at once from Skip, Open FlightSync or Escape', () => {
    const skip = renderGlobe();
    fireEvent.click(screen.getByRole('button', { name: 'Skip' }));
    expect(skip).toHaveBeenCalledTimes(1);
    cleanup();

    const open = renderGlobe();
    act(() => { vi.advanceTimersByTime(4000); });
    fireEvent.click(screen.getByRole('button', { name: 'Open FlightSync' }));
    expect(open).toHaveBeenCalledTimes(1);
    act(() => { vi.advanceTimersByTime(5000); });
    expect(open).toHaveBeenCalledTimes(1);
    cleanup();

    const esc = renderGlobe();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(esc).toHaveBeenCalledTimes(1);
  });

  it('goes straight to the totals when the device asks for reduced motion', () => {
    const original = window.matchMedia;
    window.matchMedia = (q) => ({ matches: q.includes('reduce'), media: q, addEventListener() {}, removeEventListener() {} });
    try {
      renderGlobe();
      expect(screen.getByTestId('globe-flights').textContent).toBe('3');
    } finally {
      window.matchMedia = original;
    }
  });
});

describe('IntroBoundary', () => {
  it('opens the app instead of showing an error when the intro breaks', () => {
    const onError = vi.fn();
    const Broken = () => { throw new Error('bad flight data'); };
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { container } = render(<IntroBoundary onError={onError}><Broken /></IntroBoundary>);
    quiet.mockRestore();
    expect(onError).toHaveBeenCalledTimes(1);
    expect(container.textContent).toBe('');
  });
});
