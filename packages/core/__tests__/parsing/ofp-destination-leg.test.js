import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseOfp } from '../../src/parsing/ofp.js';

// Review 2026-12-03, on 55 real AC flight plans: the destination row of the
// flight log has no leg after it, yet the number printed after its longitude
// (the tropopause height: 380 at VIDP, 515-570 at GRU and PUJ) was read as a
// leg distance. That added 300-570 nm of phantom route to every flight and
// under-counted the Canadian share by about a tenth (8.6 h over 459 block h).
// The same review found the misread guard shortening real arrival legs flown
// along their procedure (T O D -> VIDP: 143 nm printed, 97 nm direct), although
// the plan's own total ("DIS" in the planning summary) confirmed them.
const read = (f) => readFileSync(new URL(`./fixtures/${f}`, import.meta.url), 'utf8');
const clean = read('ofp-yul-lhr-clean.txt');
const LAST_ROW = 'W00027.0   0   296   387   023.5';
const ARRIVAL_ROW = 'W01000.0   363   296   387   023.5'; // F10 -> LHR, 363 nm, outside Canada

describe('parseOfp — the destination row carries no leg', () => {
  const base = parseOfp(clean).flights[0];
  const withTrp = parseOfp(clean.replace(LAST_ROW, 'W00027.0   380   007.9')).flights[0];

  it('does not count the number on the destination row as distance', () => {
    expect(withTrp.distance).toBe(base.distance);
    expect(withTrp.distance).toBe(2822);
  });

  it('keeps the Canadian share and time of the clean flight', () => {
    expect(withTrp.canadianDistance).toBe(base.canadianDistance);
    expect(withTrp.canadianTime).toBe(base.canadianTime);
  });
});

describe('parseOfp — printed legs confirmed by the plan total are kept', () => {
  it('keeps a long arrival leg when the legs add up to the planned DIS', () => {
    // 520 nm printed for a 363 nm straight line: longer than the misread band,
    // but the planning summary total (2822 - 363 + 520 = 2979) confirms it.
    const text = clean
      .replace('G/C 2816   EET 0615', 'G/C 2816   EET 0615   DIS 2979')
      .replace(ARRIVAL_ROW, 'W01000.0   520   296   387   023.5');
    const f = parseOfp(text).flights[0];
    expect(f.notes).not.toContain('dist-corrected');
    expect(f.distance).toBe(2979);
    expect(f.canadianDistance).toBe(839);
    expect(f.canadianTime).toBeCloseTo((6.25 * 839) / 2979, 2);
  });

  it('still corrects a misread leg when the legs do not add up to the planned DIS', () => {
    // FL380 captured instead of the real 190 nm on a Canadian leg: the printed
    // legs total 3012, not the planned 2822, so the guard replaces it.
    const misread = read('ofp-yul-lhr-fl-before-dis.txt')
      .replace('G/C 2816   EET 0615', 'G/C 2816   EET 0615   DIS 2822');
    const f = parseOfp(misread).flights[0];
    expect(f.notes).toContain('dist-corrected');
    expect(f.canadianDistance).toBe(parseOfp(clean).flights[0].canadianDistance);
    expect(f.distance).toBe(2822);
  });
});
