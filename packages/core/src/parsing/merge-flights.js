// Merge freshly-imported (parsed) flights into the existing flight list, keyed
// by date+flightNumber. On a match the EXISTING flight's id is preserved so the
// stored row is overwritten in place — never orphaned and then resurrected as a
// duplicate (which double-counts CRA hours). Pure; does not mutate its inputs.
//
//   mergeImportedFlights(existing, incoming, { timestamp, deviceId })
//     → { flights, added, updated, changed }
//
// `changed` is the subset of rows that were added or updated — push only these
// to the cloud, not the whole `flights` array, so an import never re-uploads an
// untouched flight another device deleted (resurrecting it).
import { rescaleTo } from './paid-block.js';
import { keyFor } from './reconcile.js';

// Same key as the reconcile: date + normalized flight number, so "AC50" and
// "AC0050" on the same day are one flight (review 2026-11-26 / Sept OFP-6).
const keyOf = keyFor;

// The stored flight an import will merge INTO (same date + flightNumber), or
// undefined. Exported so the OFP drop zone can save the PDF bytes under the id
// that row will keep — saving under the freshly parsed id when the row keeps
// its own (summary/GCal) id orphans the PDF: viewer "introuvable", re-score
// skips it, backups/archives omit it.
export function findExistingFlight(existing, f) {
  const key = keyOf(f);
  return (existing || []).find((e) => keyOf(e) === key);
}

export function mergeImportedFlights(existing, incoming, { timestamp, deviceId } = {}) {
  const flights = existing.map((f) => ({ ...f }));
  const changed = [];
  let added = 0;
  let updated = 0;
  for (const f of incoming) {
    const key = keyOf(f);
    const idx = flights.findIndex((e) => keyOf(e) === key);
    const entry = { ...f, _lastModified: timestamp, _deviceId: deviceId };
    if (idx === -1) {
      flights.push(entry);
      changed.push(entry);
      added++;
    } else {
      // Keep the existing id; overlay the parsed fields + fresh sync metadata.
      const prev = flights[idx];
      // An unreadable date/route comes in as '' (nothing is invented): it must
      // never wipe a real value already stored (pay summary, calendar).
      const kept = { ...entry };
      for (const k of ['date', 'departure', 'arrival']) if (kept[k] === '') delete kept[k];
      let overlay = kept;
      // A paid block from the pay summary outranks an OFP's scheduled block: keep
      // the paid hours, take the incoming row's Canadian share (owner's decision
      // 2026-12-02), and remember the OFP's scheduled block.
      if (prev.blockSource === 'summary' && entry.blockSource !== 'summary' && prev.totalTime > 0) {
        overlay = {
          ...kept,
          totalTime: prev.totalTime,
          canadianTime: rescaleTo(entry, prev.totalTime),
          blockSource: 'summary',
          scheduledBlock: entry.totalTime > 0 ? entry.totalTime : prev.scheduledBlock,
        };
      }
      const merged = { ...prev, ...overlay, id: prev.id };
      flights[idx] = merged;
      changed.push(merged);
      updated++;
    }
  }
  return { flights, added, updated, changed };
}
