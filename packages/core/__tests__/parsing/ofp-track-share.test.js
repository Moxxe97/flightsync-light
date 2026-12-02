import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseOfp } from '../../src/parsing/ofp.js';

// The Canadian share is the Canadian part of the flown track divided by the
// whole flown track (both from the flight log's leg distances). It used to be
// divided by the shorter great-circle distance (G/C header), which overstated
// the share — 20.05 % instead of 19.21 % over 45 real flights (Sept review).
const clean = readFileSync(new URL('./fixtures/ofp-yul-lhr-clean.txt', import.meta.url), 'utf8');

describe('parseOfp Canadian share = Canadian track ÷ whole track', () => {
  const f = parseOfp(clean).flights[0];
  const legs = [...clean.matchAll(/^\s+W\d{5}\.\d\s+(\d+)\s/gm)].map((m) => Number(m[1]));
  const track = legs.reduce((a, b) => a + b, 0);

  it('stores the flown track distance, not the great-circle figure', () => {
    expect(track).toBeGreaterThan(2816); // the G/C header
    expect(f.distance).toBe(track);
  });

  it('takes Canadian time from the track share', () => {
    expect(f.canadianDistance).toBeGreaterThan(0);
    expect(f.canadianTime).toBeCloseTo(f.totalTime * f.canadianDistance / track, 2);
  });
});
