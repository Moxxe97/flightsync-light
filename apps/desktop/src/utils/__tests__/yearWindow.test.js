import { describe, it, expect } from 'vitest';
import { firstOpenYear, isClosedYear } from '../yearWindow';

const local = (y, m, d, h = 12) => new Date(y, m - 1, d, h, 0);

describe('yearWindow', () => {
  it('last year stays open through February (local time)', () => {
    expect(firstOpenYear(local(2026, 12, 31, 23))).toBe(2026);
    expect(firstOpenYear(local(2027, 1, 1, 0))).toBe(2026);
    expect(firstOpenYear(local(2027, 2, 28, 23))).toBe(2026); // already Mar 1 in UTC
    expect(firstOpenYear(local(2027, 3, 1, 0))).toBe(2027);
  });

  it('a year is closed once it is older than the first open year', () => {
    expect(isClosedYear('2025', local(2027, 1, 15))).toBe(true);
    expect(isClosedYear('2026', local(2027, 1, 15))).toBe(false);
    expect(isClosedYear(2026, local(2027, 3, 1))).toBe(true);
    expect(isClosedYear('2027', local(2027, 3, 1))).toBe(false);
  });
});
