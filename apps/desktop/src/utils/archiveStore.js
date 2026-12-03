// Per-year archive storage. Pure helpers here are unit-tested; the idb-backed
// ops (added below) wrap the flight-sync-archive repo.

import { flightKey, rescaleTo } from '@flightsync/core/parsing';
import { getArchiveYear, saveArchiveYear, getAllArchiveYears } from '@flightsync/core/idb';

export const ARCHIVE_SCHEMA = 1;

const FLIGHTS_KEY_RE = /^ac-flights-archive-(\d{4})$/;
const RESIDENCE_KEY_RE = /^ac-residence-archive-(\d{4})$/;

// Classify a legacy localStorage archive key (used by the migration).
export function parseArchiveKey(key) {
  if (typeof key !== 'string') return null;
  let m = key.match(FLIGHTS_KEY_RE);
  if (m) return { kind: 'flights', year: m[1] };
  m = key.match(RESIDENCE_KEY_RE);
  if (m) return { kind: 'residence', year: m[1] };
  return null;
}

// Summarize a year's data. ofpFlightIds/bpDates are app-wide; we keep only the
// ones that belong to this year (flights owned by the year; bp dates in the year).
export function buildManifest({ year, flights = [], residence = [], ofpFlightIds = [], bpDates = [] }) {
  const flightDates = flights.map((f) => f.date).filter(Boolean).slice().sort();
  const ofpSet = new Set(ofpFlightIds);
  return {
    schema: ARCHIVE_SCHEMA,
    flightCount: flights.length,
    residenceDays: residence.length,
    dateRange: flightDates.length ? { from: flightDates[0], to: flightDates[flightDates.length - 1] } : null,
    ofpFlightIds: flights.map((f) => f.id).filter((id) => ofpSet.has(id)),
    bpDates: bpDates.filter((d) => typeof d === 'string' && d.startsWith(year)),
  };
}

// Edit time in epoch ms. Light stores ISO strings; the full app also stores
// epoch milliseconds. Missing or unparseable counts as 0 (oldest).
export function lastModifiedMs(row) {
  const v = row?._lastModified;
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  if (typeof v === 'string') {
    const t = Date.parse(v);
    return Number.isNaN(t) ? 0 : t;
  }
  return 0;
}

// Flight identity: date + normalised flight number (AC50 = AC0050); a row
// without either is identified by its id so hand-entered flights never merge.
// With no id either there is no identity at all: null, which mergeRows (and
// every other caller) never matches to another row.
export function flightRowKey(f) {
  return f.date && f.flightNumber ? flightKey(f) : (f.id != null ? 'id:' + f.id : null);
}

// One row per key. On a collision the newer _lastModified wins (a tie keeps the
// earlier row) and the result keeps the earlier row's id. A paid block from a
// pay summary survives: if the loser has blockSource 'summary' and the winner
// doesn't, the winner takes its totalTime and a rescaled canadianTime.
// A row whose key is null/undefined is never merged.
// { tie: 'incoming' } (a restore) lets the incoming copy win a tie, but never
// an older one; the default keeps the stored copy.
export function mergeRows(existingRows, incomingRows, keyFn, { tie = 'existing' } = {}) {
  const out = [];
  const index = new Map();
  for (const row of [...(existingRows || []), ...(incomingRows || [])]) {
    const k = keyFn(row);
    if (k == null) { out.push(row); continue; }
    if (!index.has(k)) { index.set(k, out.length); out.push(row); continue; }
    const i = index.get(k);
    const a = out[i];
    const rowMs = lastModifiedMs(row);
    const aMs = lastModifiedMs(a);
    const incomingWins = tie === 'incoming' ? rowMs >= aMs : rowMs > aMs;
    const [winner, loser] = incomingWins ? [row, a] : [a, row];
    let merged = { ...winner, id: a.id };
    if (loser.blockSource === 'summary' && winner.blockSource !== 'summary' && loser.totalTime > 0) {
      merged = {
        ...merged,
        totalTime: loser.totalTime,
        canadianTime: rescaleTo(winner, loser.totalTime),
        blockSource: 'summary',
        scheduledBlock: winner.totalTime > 0 ? winner.totalTime : loser.scheduledBlock,
      };
    }
    out[i] = merged;
  }
  return out;
}

// Merge an incoming year's data into an existing archive record: one row per
// flight (flightRowKey) and per residence day, the most recently edited copy
// wins, and a tie or an untimestamped copy keeps the stored one.
export function mergeYearData(existing, incoming) {
  const flights = mergeRows(existing?.flights, incoming?.flights, flightRowKey);
  const residence = mergeRows(existing?.residence, incoming?.residence, (r) => r.date);
  return { flights, residence };
}

// ─── idb-backed ops ──────────────────────────────────────────

// All archived years as [{year, flights, residence, manifest}], newest first.
// Shape stays compatible with Phase 1's selectDisplayData/yearList.
export async function listArchiveYears() {
  const recs = await getAllArchiveYears();
  return recs
    .map((r) => ({ year: r.year, flights: r.flights || [], residence: r.residence || [], manifest: r.manifest || null, archivedAt: r.archivedAt || null }))
    .sort((a, b) => b.year.localeCompare(a.year));
}

// Merge a year's data into the store (creating or updating the record) and
// rebuild its manifest. ofpFlightIds/bpDates are app-wide id/date lists.
export async function saveYearToArchive(year, { flights = [], residence = [], ofpFlightIds = [], bpDates = [] }) {
  const existing = await getArchiveYear(year);
  const m = mergeYearData(existing, { flights, residence });
  // Deterministic order, so two devices holding the same rows store (and
  // upload) the same bytes and the Drive content hash converges.
  const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  const s = (v) => String(v ?? '');
  const merged = {
    flights: [...m.flights].sort((a, b) => cmp(s(a.date), s(b.date)) || cmp(s(a.flightNumber), s(b.flightNumber)) || cmp(s(a.id), s(b.id))),
    residence: [...m.residence].sort((a, b) => cmp(s(a.date), s(b.date))),
  };
  const manifest = buildManifest({ year, flights: merged.flights, residence: merged.residence, ofpFlightIds, bpDates });
  await saveArchiveYear({ year, flights: merged.flights, residence: merged.residence, manifest, archivedAt: new Date().toISOString() });
}

// One-time migration: move legacy ac-*-archive-<year> localStorage entries into
// the IndexedDB store, then remove the localStorage keys. Idempotent — a second
// run finds no keys and does nothing. Returns the number of years migrated.
export async function migrateLocalStorageArchives({ ofpFlightIds = [], bpDates = [] } = {}) {
  const keys = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i));
  const years = new Set();
  for (const key of keys) {
    const parsed = parseArchiveKey(key);
    if (parsed) years.add(parsed.year);
  }
  if (years.size === 0) return 0;
  let migrated = 0;
  for (const year of years) {
    const flights = JSON.parse(localStorage.getItem(`ac-flights-archive-${year}`) || '[]');
    const residence = JSON.parse(localStorage.getItem(`ac-residence-archive-${year}`) || '[]');
    try {
      await saveYearToArchive(year, { flights, residence, ofpFlightIds, bpDates });
    } catch (err) {
      // NEVER delete the localStorage source before the IndexedDB write is
      // durable. On failure, keep the keys so a later run retries this year.
      console.warn(`[archive] migration of ${year} failed, keeping localStorage:`, err.message);
      continue;
    }
    localStorage.removeItem(`ac-flights-archive-${year}`);
    localStorage.removeItem(`ac-residence-archive-${year}`);
    migrated++;
  }
  return migrated;
}

// Merge archived years restored from a backup into the store and rebuild their
// manifests (ofpFlightIds/bpDates: app-wide lists, read AFTER the PDFs were
// restored so the manifests list them). Additive on purpose, like every archive
// write: the newest edit per flight/day wins (ties keep the stored copy) and a
// restore never deletes an archived year.
export async function restoreArchiveYears(archives, { ofpFlightIds = [], bpDates = [] } = {}) {
  let years = 0;
  for (const a of archives || []) {
    if (!a?.year) continue;
    await saveYearToArchive(a.year, { flights: a.flights || [], residence: a.residence || [], ofpFlightIds, bpDates });
    years++;
  }
  return years;
}

// Replace archived flight rows by id — the pay summary's paid block for flights
// the January auto-archive already filed away (owner's decision 2026-12-02).
// Unlike saveYearToArchive (additive, newest edit wins), matching rows are
// overwritten; nothing is added or removed, so manifests stay valid.
export async function updateArchivedFlights(rows) {
  const byId = new Map((rows || []).map((r) => [r.id, r]));
  if (!byId.size) return 0;
  let updated = 0;
  for (const rec of await getAllArchiveYears()) {
    let touched = false;
    const flights = (rec.flights || []).map((f) => {
      const u = byId.get(f.id);
      if (!u) return f;
      touched = true;
      updated++;
      return u;
    });
    if (touched) await saveArchiveYear({ ...rec, flights });
  }
  return updated;
}
