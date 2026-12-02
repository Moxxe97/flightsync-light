// Paid block (owner's decision 2026-12-02): a flight's hours are the actual
// paid block from the pay summary. The OFP's BLOCK TIME is the scheduled
// column (+1.9 % over 37 real flights); the OFP still decides which share of
// the flight was over Canada, so Canadian time is re-scaled to the paid block.
//
//   applyPaidBlock(flight, blockMinutes) → flight with
//     totalTime = paid block (h), canadianTime re-scaled, blockSource 'summary',
//     scheduledBlock = the hours it had before the first correction.
//   paidBlockUpdates(summaryFlights, storedFlights) → { updates, deltaHours }
import { keyFor } from './reconcile.js';

const round2 = (x) => parseFloat(x.toFixed(2));
const MAX_BLOCK_MINUTES = 24 * 60; // same plausibility bound as the summary parser

// Share of the flight over Canada: from the times when there are any, else
// from the distances.
export function canadianShare(f) {
  if (f.totalTime > 0 && Number.isFinite(f.canadianTime)) return f.canadianTime / f.totalTime;
  if (f.distance > 0 && Number.isFinite(f.canadianDistance)) return f.canadianDistance / f.distance;
  return null;
}

export function rescaleTo(f, totalTime) {
  const share = canadianShare(f);
  const canadianTime = share != null ? round2(totalTime * share) : (f.canadianTime || 0);
  return Math.min(canadianTime, totalTime);
}

export function applyPaidBlock(flight, blockMinutes) {
  if (!Number.isFinite(blockMinutes) || blockMinutes <= 0 || blockMinutes > MAX_BLOCK_MINUTES) return flight;
  const totalTime = round2(blockMinutes / 60);
  const scheduledBlock = flight.blockSource === 'summary' ? flight.scheduledBlock : flight.totalTime;
  return {
    ...flight,
    totalTime,
    canadianTime: rescaleTo(flight, totalTime),
    blockSource: 'summary',
    ...(Number.isFinite(scheduledBlock) ? { scheduledBlock } : {}),
  };
}

export function paidBlockUpdates(summaryFlights, storedFlights) {
  const byKey = new Map();
  for (const s of summaryFlights || []) {
    if (s.flightType && s.flightType !== 'flown') continue;
    if (!byKey.has(keyFor(s))) byKey.set(keyFor(s), s);
  }
  const updates = [];
  let delta = 0;
  for (const f of storedFlights || []) {
    const s = byKey.get(keyFor(f));
    if (!s) continue;
    const next = applyPaidBlock(f, s.blockMinutes);
    if (next === f || (f.blockSource === 'summary' && f.totalTime === next.totalTime)) continue;
    delta += next.totalTime - (f.totalTime || 0);
    updates.push(next);
  }
  return { updates, deltaHours: round2(delta) };
}
