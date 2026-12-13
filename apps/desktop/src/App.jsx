import { useState, useEffect, useCallback, useMemo, useRef, lazy, Suspense } from "react";
import './App.css';
import { exportICS } from './utils/icsExport';
import { runBackup, listBackups, downloadBackup, restoreBlobs, persistRestoreData } from './utils/driveBackup';
import { describeBackup, describeSkipped } from './utils/backupLabel';
import {
  runFolderBackup, restoreFolderBlobs, ensureFolderAccess, readFolderBackupText,
  pickBackupFolder, forgetBackupFolder, isFolderNotConfirmed,
} from './utils/folderBackup';
import { isMobilePlatform, getPlatform } from './utils/platform';
import { mobileBackupRoot } from './utils/mobileBackupRoot';
import { tallyResidence } from './utils/residence';
import { selectDisplayData, yearList, adjacentYear, flightsIncludingArchived, adoptArchivedIds } from './utils/archiveView';
import { firstOpenYear, isClosedYear } from './utils/yearWindow';
import { yearFlights, readTracks, fillRouteTracks, introEnabled, setIntroEnabled } from './utils/yearGlobe';
import { pdfToText } from '@flightsync/core/parsing';
import IntroBoundary from './components/IntroBoundary';
import { pendingPaySummaryMonths, reminderEnabled, setReminderEnabled } from './utils/paySummaryReminder';
import { getAllBoardingPassDates } from '@flightsync/core/idb';
import { onAuthChanged, signOut, signInWithGoogle } from './utils/cloudAuth';
import ConfirmModal from './components/ConfirmModal';
import BoardingPassModal from './components/BoardingPassModal';
const OFPModal = lazy(() => import('./components/OFPModal'));
// The year globe (map data, drawing code) loads only when the intro shows.
const YearGlobe = lazy(() => import('./components/YearGlobe'));
import DayPanel from './components/DayPanel';
import { getAllOFPFlightIds, getAllBoardingPassInfo, getArchiveYear, getOFP } from '@flightsync/core/idb';
import { listArchiveYears, flightRowKey, mergeRows, saveYearToArchive, migrateLocalStorageArchives, restoreArchiveYears, updateArchivedFlights } from './utils/archiveStore';
import { backupYearToDrive, backupAllYears, restoreAllFromDrive } from './utils/driveArchive';
import { parseBackupJson, sanitizeStoredRows, isValidFlight } from './utils/importValidation';
import { wipeLocalData } from './utils/wipeDevice';
import { decodeIpcText } from './utils/decodeIpcText';
import { importKind } from './utils/importKind';
import { buildFlightsCsv, looksLikeFlightRow } from './utils/exportCsv';
import { saveExportFile } from './utils/saveExportFile';
import { exportFileName } from './utils/exportFileName';
import Icons from './components/Icons';
import { SECTIONS } from './navigation/sections';
import { useIsMobile } from './utils/useIsMobile';
import { useMobileNav } from './utils/useMobileNav';
import MobileHomeMenu from './components/MobileHomeMenu';
import MobileSectionHeader from './components/MobileSectionHeader';
import { now, formatDate, timeSince } from '@flightsync/core/util';
import { mergeImportedFlights } from '@flightsync/core/parsing/merge-flights';
import { processPdfFile, normalizeFlightAirports } from '@flightsync/core/parsing';
import { rescoreAllFromOfps } from './utils/rescoreOfps';
import HistoryTab from './components/tabs/HistoryTab';
import ArchiveTab from './components/tabs/ArchiveTab';
import DataTab from './components/tabs/DataTab';
import BackupTab from './components/tabs/BackupTab';
import DashboardTab from './components/tabs/DashboardTab';
import CalendarTab from './components/tabs/CalendarTab';
import { computeAllTimeSummary, computeFiscalYear } from '@flightsync/core/tax';

// ─────────────────────────────────────────────────────────
// AIR CANADA FLIGHT TRACKER — COMPLETE SYNC SYSTEM
// Local-first · Google Drive backup · Calendar
// ─────────────────────────────────────────────────────────

const STORAGE_KEYS = {
  FLIGHTS: "ac-flights-data",
  RESIDENCE: "ac-residence-data",
  SETTINGS: "ac-sync-settings",
  SYNC_LOG: "ac-sync-log",
  DEVICE_ID: "ac-device-id",
  // M7a: pre-restore snapshot of whatever was on disk right before a Drive
  // restore overwrote it — recovery net for a mistaken restore. Not surfaced
  // in any UI yet (no one-click-undo); it's a safety net a pilot/dev can pull
  // out of localStorage by hand until that follow-up ships.
  RESTORE_UNDO: "ac-restore-undo",
};

const SYNC_VERSION = "2.0.0";

// Debounced auto-backup: fire 3 minutes after the last data change.
const AUTO_BACKUP_DELAY_MS = 3 * 60 * 1000;

// ─── localStorage adapter (replaces window.storage) ───
const storage = {
  get: async (key) => ({ value: localStorage.getItem(key) }),
  set: async (key, value) => { localStorage.setItem(key, value); },
  delete: async (key) => { localStorage.removeItem(key); },
};


// Generate unique device ID
const generateDeviceId = () => {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
  let id = "DEV-";
  for (let i = 0; i < 8; i++) id += chars[Math.floor(Math.random() * chars.length)];
  return id;
};

export default function FlightSyncSystem() {
  const [activeTab, setActiveTab] = useState("dashboard");
  const isMobile = useIsMobile();
  const mobileNav = useMobileNav();
  // Single source of truth for the visible section: the mobile shell drives it
  // through history-backed `mobileNav.section`; desktop drives it through `activeTab`.
  // Deriving (rather than mirroring into `activeTab`) keeps `activeTab`-dependent
  // effects firing correctly when back-nav resets `mobileNav.section` to null.
  const activeSection = isMobile ? mobileNav.section : activeTab;
  const openSection = (id) => { mobileNav.open(id); };
  const [deviceId, setDeviceId] = useState("");
  const [authUser, setAuthUser] = useState(null); // null = signed out, profile object = signed in
  const [backupState, setBackupState] = useState(() => ({
    status: 'idle', // idle | syncing | success | error
    // Single source of truth for lastBackup — an ISO string (matches now()),
    // persisted to localStorage('fsl-last-backup') so it lives OUTSIDE React
    // `settings` state. Keeping it out of settings is load-bearing: the
    // auto-backup scheduler effect has `settings` in its deps, so a backup
    // runner that wrote setSettings(...) would re-arm the timer → infinite loop.
    lastBackup: (typeof localStorage !== 'undefined' && localStorage.getItem('fsl-last-backup')) || null,
    log: [],
  }));
  const [flights, setFlights] = useState([]);
  const [residence, setResidence] = useState([]);
  const [settings, setSettings] = useState({
    autoSync: true,
    syncInterval: 5, // minutes
    mergeStrategy: "newest", // newest | manual | device-priority
    backupReminder: 7, // days
    backupFolder: '', // local folder destination for folder auto-backup
  });
  const [isLoading, setIsLoading] = useState(true);
  // Distinct from `isMobile` above (viewport width) — this is the Tauri
  // platform (Android/iOS vs desktop), computed once at mount since it can't
  // change at runtime. Drives platform-aware local-backup copy in BackupTab.
  const [isMobilePlatformDevice, setIsMobilePlatformDevice] = useState(false);
  const [platformName, setPlatformName] = useState('unknown'); // 'desktop' | 'ios' | 'android' — labels this device's Drive backup
  useEffect(() => {
    // Falls back to `false` (desktop copy) outside a real Tauri webview —
    // e.g. tests/jsdom, where window.__TAURI_INTERNALS__ is undefined and
    // the underlying invoke() throws instead of rejecting cleanly.
    getPlatform().then((p) => {
      setPlatformName(p);
      setIsMobilePlatformDevice(p === 'android' || p === 'ios');
    }).catch(() => setIsMobilePlatformDevice(false));
  }, []);
  const backupTimerRef = useRef(null);
  const backupStatusResetRef = useRef(null);
  const folderBackupTimerRef = useRef(null);
  const [folderBackupStatus, setFolderBackupStatus] = useState(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [notification, setNotification] = useState(null);
  const [importPreview, setImportPreview] = useState(null);
  const restoreOfferDismissedRef = useRef(false);
  const [boardingPassDates, setBoardingPassDates] = useState(new Set());
  const [dayPanelDate, setDayPanelDate] = useState(null); // date string or null
  const [viewingPass, setViewingPass] = useState(null);
  const [ofpFlightIds, setOfpFlightIds] = useState(new Set());
  const [rescoreConfirm, setRescoreConfirm] = useState(false);
  const [rescoreBusy, setRescoreBusy] = useState(null); // null | { done, total }
  // Year globe intro: decided once, when the stored flights load (loadAllData).
  // null until then, else { status: 'show' | 'off' | 'done', today, tracks,
  // flights } — flights is that load's snapshot, so later syncs don't restart it.
  const [intro, setIntro] = useState(null);
  const trackFill = useRef({ started: false, stopped: false });
  const [introOn, setIntroOn] = useState(introEnabled);
  const [payReminderOn, setPayReminderOn] = useState(reminderEnabled);
  const [ofpModalFlightId, setOfpModalFlightId] = useState(null);
  const [archiveYears, setArchiveYears] = useState([]); // [{ year, flights, residence }] newest first
  const [migrationDone, setMigrationDone] = useState(false); // gate auto-archive until the ls→idb migration completes
  const [viewYear, setViewYear] = useState(null); // null = live current year; "2025" = frozen archived year
  const [expandedArchiveYear, setExpandedArchiveYear] = useState(null);
  const [deleteConfirm, setDeleteConfirm] = useState(null); // { id, flightNumber, date }
  const [signOutConfirm, setSignOutConfirm] = useState(false);
  const [restoreOffer, setRestoreOffer] = useState(null); // { backups: listBackups() rows } | null
  const [restoreChoice, setRestoreChoice] = useState(null); // fileId picked in the restore dialog
  const [restoreReport, setRestoreReport] = useState(null); // rows a restore left out, shown until dismissed
  const [clearAllConfirm, setClearAllConfirm] = useState(false);
  const fileInputRef = useRef(null);

  // ─── BOARDING PASS DATES ─────────────────────────────
  const refreshBoardingPassDates = useCallback(async () => {
    const dates = await getAllBoardingPassDates();
    setBoardingPassDates(dates);
  }, []);

  useEffect(() => { refreshBoardingPassDates(); }, []);

  // Local pass edits (DayPanel add/delete) must also reach Drive: passes live
  // only in IndexedDB and travel through the backup's boarding-passes mirror,
  // but the auto-backup schedulers watch flights/residence/settings — not the
  // IDB store. A revision counter bumped on each local pass change joins the
  // schedulers' deps so a pass-only session still backs up. Restores don't
  // bump it: what they add just came FROM a backup.
  const [passesRev, setPassesRev] = useState(0);
  const handlePassesChanged = useCallback(() => {
    setPassesRev((r) => r + 1);
    return refreshBoardingPassDates();
  }, [refreshBoardingPassDates]);

  // ─── OFP FLIGHT IDS ──────────────────────────────────
  const refreshOFPIds = useCallback(async () => {
    const ids = await getAllOFPFlightIds();
    setOfpFlightIds(ids);
  }, []);

  useEffect(() => { refreshOFPIds(); }, []);

  // ─── ARCHIVE ──────────────────────────────────────────
  const loadArchives = useCallback(async () => {
    setArchiveYears(await listArchiveYears());
  }, []);

  // Archived years carried by a backup → the archive store (additive). Run
  // after the PDFs were restored, so the manifests list the restored OFPs.
  const restoreArchives = useCallback(async (archives) => {
    if (!archives?.length) return 0;
    const ofpIds = [...await getAllOFPFlightIds()];
    const bpDates = (await getAllBoardingPassInfo()).map((b) => b.date);
    const years = await restoreArchiveYears(archives, { ofpFlightIds: ofpIds, bpDates });
    await loadArchives();
    return years;
  }, [loadArchives]);

  const offerRestore = useCallback((backups) => {
    setRestoreChoice(backups[0]?.fileId ?? null); // newest first
    setRestoreOffer({ backups });
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const ofpFlightIds = [...await getAllOFPFlightIds()];
        const bpDates = (await getAllBoardingPassInfo()).map((b) => b.date);
        await migrateLocalStorageArchives({ ofpFlightIds, bpDates });
      } catch (err) {
        console.warn('[archive] migration skipped:', err.message);
      }
      await loadArchives();
      setMigrationDone(true);
    })();
  }, [loadArchives]);

  // ─── AUTO-ARCHIVE PREVIOUS-YEAR FLIGHTS ────────────────
  const archiveFiredRef = useRef(false);
  useEffect(() => {
    if (isLoading || !migrationDone) return;   // data not loaded yet
    if (archiveFiredRef.current) return;       // already ran this session
    archiveFiredRef.current = true;            // set immediately to prevent re-runs

    // Last year stays live (editable) until March 1, local time. Rows with no
    // date stay live.
    const openFrom = firstOpenYear(new Date());
    const isPast = (r) => r.date && Number(r.date.slice(0, 4)) < openFrom;
    const toArchive = flights.filter(isPast);
    const toArchiveRes = residence.filter(isPast);

    // Group flights by year
    const byYear = {};
    for (const f of toArchive) {
      const yr = f.date.slice(0, 4);
      if (!byYear[yr]) byYear[yr] = [];
      byYear[yr].push(f);
    }
    // Build the year set from BOTH flights and residence so a past year that
    // has residence days but no flights is still archived.
    const pastYears = new Set([...Object.keys(byYear), ...toArchiveRes.map((r) => r.date.slice(0, 4))]);
    if (pastYears.size === 0) return;          // nothing to archive

    (async () => {
      const ofpFlightIds = [...await getAllOFPFlightIds()];
      const bpDates = (await getAllBoardingPassInfo()).map((b) => b.date);

      // Archive flights + residence per past year into the IndexedDB store.
      for (const yr of pastYears) {
        const yrFlights = byYear[yr] || [];
        const yrResidence = residence.filter((r) => r.date && r.date.slice(0, 4) === yr);
        await saveYearToArchive(yr, { flights: yrFlights, residence: yrResidence, ofpFlightIds, bpDates });
      }

      // Remove archived entries from the active store (unchanged behaviour).
      const toKeep = flights.filter((f) => !isPast(f));
      const toKeepRes = residence.filter((r) => !isPast(r));
      await storage.set(STORAGE_KEYS.FLIGHTS, JSON.stringify(toKeep));
      await storage.set(STORAGE_KEYS.RESIDENCE, JSON.stringify(toKeepRes));
      setFlights(toKeep);
      setResidence(toKeepRes);

      loadArchives();

      // Best-effort: back up the freshly archived years to Drive. Never let a
      // Drive failure affect the (already-durable) local archive.
      if (authUser) {
        for (const yr of pastYears) {
          try {
            // saveYearToArchive just wrote this year, so getArchiveYear returns it.
            const rec = await getArchiveYear(yr);
            if (rec) await backupYearToDrive(rec);
          } catch (err) {
            console.warn(`[archive] Drive backup of ${yr} failed:`, err.message);
          }
        }
      }
    })();
  }, [flights, residence, loadArchives, migrationDone, isLoading]);

  // ─── FULLSCREEN ───────────────────────────────────────
  const toggleFullscreen = useCallback(() => {
    setIsFullscreen((prev) => !prev);
  }, []);

  // Keyboard shortcut: Escape to exit
  useEffect(() => {
    const handler = (e) => {
      if (e.key === "Escape" && isFullscreen) setIsFullscreen(false);
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [isFullscreen]);

  // ─── NOTIFICATION SYSTEM ─────────────────────────────
  const notify = useCallback((message, type = "info") => {
    setNotification({ message, type, id: Date.now() });
    setTimeout(() => setNotification(null), 4000);
  }, []);

  const backupArchivesToDrive = useCallback(async () => {
    if (!authUser) { notify("Connect Google Drive first (Backup tab)", "error"); return; }
    const years = await listArchiveYears();
    if (years.length === 0) { notify("No archives to back up", "info"); return; }
    notify(`Backing up ${years.length} year(s) to Drive…`, "info");
    const results = await backupAllYears(years);
    const ok = results.filter((r) => r.status === 'backed-up').length;
    const skipped = results.filter((r) => r.status === 'skipped').length;
    const failed = results.filter((r) => r.status === 'error').length;
    notify(`Drive: ${ok} backed up, ${skipped} up to date${failed ? `, ${failed} failed` : ''}`, failed ? 'error' : 'success');
  }, [notify]);

  const restoringRef = useRef(false);
  const restoreArchivesFromDrive = useCallback(async () => {
    if (!authUser) { notify("Connect Google Drive first (Backup tab)", "error"); return; }
    if (restoringRef.current) return; // guard: no concurrent/double-click restores
    restoringRef.current = true;
    try {
      notify("Looking for archives on Drive…", "info");
      const results = await restoreAllFromDrive();
      if (results.length === 0) { notify("No archives found on Drive", "info"); return; }
      const restored = results.filter((r) => r.status === 'restored').length;
      const failed = results.filter((r) => r.status === 'error').length;
      const skippedItems = results.reduce((n, r) => n + (r.skipped || 0), 0);
      try {
        await loadArchives();
        await refreshBoardingPassDates();
        refreshOFPIds();
      } catch (err) {
        console.error('[restore] post-restore refresh failed:', err);
      }
      notify(`Drive: ${restored} year(s) restored${failed ? `, ${failed} failed` : ''}${skippedItems ? ` — ${skippedItems} unreadable row(s) or file(s) left out` : ''}`, failed ? 'error' : 'success');
    } catch (err) {
      notify(`Restore error: ${err.message}`, 'error');
    } finally {
      restoringRef.current = false;
    }
  }, [notify, loadArchives, refreshBoardingPassDates, refreshOFPIds]);

  // ─── AUTH STATE SUBSCRIPTION ─────────────────────────
  useEffect(() => {
    const unsubscribe = onAuthChanged((user) => {
      setAuthUser(user);
    });
    return unsubscribe;
  }, []);

  // ─── INITIALIZE ──────────────────────────────────────
  useEffect(() => {
    const init = async () => {
      setIsLoading(true);
      try {
        // Remove legacy flag that could diverge from real auth state after sign-out.
        localStorage.removeItem('ac-gdrive-connected');

        // Get or create device ID
        let devId;
        try {
          const stored = await storage.get("ac-device-id");
          devId = stored?.value || generateDeviceId();
        } catch {
          devId = generateDeviceId();
        }
        setDeviceId(devId);
        try { await storage.set("ac-device-id", devId); } catch { /* ok */ }

        // Load data from storage
        await loadAllData();
      } catch (err) {
        console.error("Init error:", err);
        notify("Storage initialization error", "error");
      }
      setIsLoading(false);
    };
    init();
  }, []);

  // ─── AUTO-SYNC ────────────────────────────────────────
  // There is intentionally NO periodic full-array push. Every mutation
  // (import, residence save/clear, delete, archive) syncs its own
  // change at edit time, and flushQueue retries on failure, so a timer that
  // re-uploads the ENTIRE flights/residence dataset every few minutes adds no
  // durability — it only amplifies writes and, because it re-creates docs via
  // set/merge, resurrects flights another device deleted. The manual "Sync"
  // button still triggers an explicit full push (syncToCloud) on demand.

  // ─── STORAGE OPERATIONS ──────────────────────────────
  const loadAllData = async () => {
    try {
      const safeGet = async (key) => {
        try {
          const res = await storage.get(key);
          return res?.value ? JSON.parse(res.value) : null;
        } catch {
          return null;
        }
      };

      let flightsData = sanitizeStoredRows(await safeGet(STORAGE_KEYS.FLIGHTS));
      const residenceData = sanitizeStoredRows(await safeGet(STORAGE_KEYS.RESIDENCE));
      const settingsData = (await safeGet(STORAGE_KEYS.SETTINGS)) || {};
      const logData = (await safeGet(STORAGE_KEYS.SYNC_LOG)) || [];

      // Repair flights stored with raw ICAO codes (LIRN, EGPH, …) by
      // pre-0.1.4 OFP imports. Idempotent; the corrected codes are persisted
      // so summaries, route history and Canada classification all speak IATA
      // again. The next Drive auto-backup picks them up.
      const { flights: normalizedFlights, changed: normChanged } =
        normalizeFlightAirports(flightsData);
      if (normChanged.length) {
        flightsData = normalizedFlights;
        await storage.set(STORAGE_KEYS.FLIGHTS, JSON.stringify(flightsData));
        console.info(`[migrate] ${normChanged.length} flight(s) normalized ICAO→IATA`);
      }

      setFlights(flightsData);
      // Year globe intro: shown once per launch when this year has flights and
      // this device has not turned it off (Data tab).
      const introToday = new Date();
      setIntro((prev) => prev ?? (introEnabled() && yearFlights(flightsData, introToday).length > 0
        ? { status: 'show', today: introToday, tracks: readTracks(), flights: flightsData }
        : { status: 'off', flights: flightsData }));
      // Fiscal-calendar residency comes from the day panel, not local flights.
      setResidence(residenceData);
      setSettings((prev) => ({ ...prev, ...settingsData }));
      setBackupState((prev) => ({
        ...prev,
        log: logData.slice(0, 50),
      }));
    } catch (err) {
      console.error("Load error:", err);
    }
  };

  // ─── DRIVE BACKUP RUNNER ─────────────────────────────
  // The single Drive-backup path shared by the auto-scheduler, the manual
  // header/Dashboard "Back up" action, and saveToGDrive (overdue banner /
  // BackupTab). Always includeBlobs:true — driveBackup skips already-uploaded
  // PDFs by name, so the steady-state cost is one cheap JSON PATCH.
  const runDriveBackup = useCallback(async ({ manual = false } = {}) => {
    if (!authUser || !deviceId) return; // the device id names this device's own Drive file
    const fail = (detail) => {
      setBackupState((s) => ({
        ...s,
        status: 'error',
        log: [{ at: now(), action: 'backup_error', detail }, ...s.log].slice(0, 50),
      }));
      if (manual) notify(`Backup failed: ${detail}`, 'error');
      // Auto-backup failures stay quiet; the next data change reschedules a retry.
    };
    // Archived years go into every backup — read from the store itself, never a
    // possibly stale React copy. If they cannot be read, do not write a
    // snapshot that silently lacks them.
    let archives;
    try {
      archives = await listArchiveYears();
    } catch (err) {
      fail(`archived years unreadable (${err.message})`);
      return;
    }
    // Never write an empty snapshot (fresh install / declined restore). Manual
    // and auto paths both route through here, so this is the single source of
    // truth for the empty guard. Archived years count: in January the live
    // lists are empty and the whole past year is in the archive.
    const archivedRows = archives.reduce((n, a) => n + a.flights.length + a.residence.length, 0);
    if (flights.length === 0 && residence.length === 0 && archivedRows === 0) {
      if (manual) notify('No data to back up', 'info');
      return;
    }
    setBackupState((s) => ({ ...s, status: 'syncing' }));
    try {
      await runBackup({
        flights, residence, settings, archives,
        device: { id: deviceId, platform: platformName },
        includeBlobs: true,
      });
      const at = now();
      setBackupState((s) => ({
        status: 'success',
        lastBackup: at,
        log: [{ at, action: 'backup', detail: manual ? 'Manual backup' : 'Automatic backup' }, ...s.log].slice(0, 50),
      }));
      // Persist lastBackup directly (NOT via setSettings — that would re-arm the
      // auto-backup timer through the scheduler effect's `settings` dep → loop).
      try { localStorage.setItem('fsl-last-backup', String(at)); } catch { /* ok */ }
      // Reset the transient 'success' indicator back to 'idle' after 3s, unless
      // a newer backup is already in flight (don't clobber a 'syncing' status).
      clearTimeout(backupStatusResetRef.current);
      backupStatusResetRef.current = setTimeout(() => {
        setBackupState((p) => (p.status === 'success' ? { ...p, status: 'idle' } : p));
      }, 3000);
    } catch (err) {
      fail(err.message);
    }
  }, [authUser, deviceId, platformName, flights, residence, settings, notify]);

  // ─── DRIVE RESTORE ───────────────────────────────────
  // Restore REPLACES local data with the Drive snapshot. parseBackupJson throws
  // (returns { error }) on corrupt/foreign JSON BEFORE we touch local state, so
  // a bad download can't wipe the user's data. Mirrors executeImport's replace
  // persistence flow, plus settings.
  //
  // M6/M7/M8 hardening:
  //  - M6a: persist FIRST, then setState. If a storage.set throws partway
  //    (e.g. QuotaExceededError), in-memory state must never race ahead of
  //    disk — that silent mismatch would revert on the next launch. All
  //    writes go through persistRestoreData() (driveBackup.js) before any
  //    setFlights/setResidence/setSettings call; on failure we notify and
  //    bail out without touching React state.
  //  - M7a: snapshot whatever is CURRENTLY on disk under
  //    STORAGE_KEYS.RESTORE_UNDO before it gets overwritten, so a mistaken
  //    restore is recoverable. (Best-effort — a snapshot hiccup must not
  //    block a restore the pilot explicitly asked for. No one-click-undo UI
  //    yet; that's a follow-up.)
  //  - M8: restoreBlobs() now sniffs magic numbers before saving downloaded
  //    OFP/boarding-pass bytes, so a tampered Drive folder can't overwrite a
  //    real file with arbitrary bytes; skipped counts are surfaced here.
  const restoreFromDrive = useCallback(async (fileId) => {
    const text = await downloadBackup(fileId);
    const { preview, error } = parseBackupJson(text);
    if (error) throw new Error(error);
    const incoming = preview.data.data; // { flights, residence, settings?, archives }
    const archives = incoming.archives || [];
    // A backup made before 0.1.4 can carry raw ICAO codes — normalize on the
    // way in so a restore never reinstates un-normalized rows for the session.
    const restoredFlights = normalizeFlightAirports(
      Array.isArray(incoming.flights) ? incoming.flights : []
    ).flights;
    const restoredResidence = Array.isArray(incoming.residence) ? incoming.residence : [];
    const nextSettings = (incoming.settings && typeof incoming.settings === 'object')
      ? { ...settings, ...incoming.settings }
      : null;

    // What is on this device right now; the restore is merged into it (one row
    // per flight/day, newest edit wins, a tie goes to the backup) so entries
    // added since the backup survive.
    let liveFlights = flights;
    let liveResidence = residence;
    try {
      const safeParse = (raw) => { try { return raw ? JSON.parse(raw) : []; } catch { return []; } };
      const currentFlights = await storage.get(STORAGE_KEYS.FLIGHTS);
      const currentResidence = await storage.get(STORAGE_KEYS.RESIDENCE);
      liveFlights = safeParse(currentFlights?.value);
      liveResidence = safeParse(currentResidence?.value);
      await storage.set(STORAGE_KEYS.RESTORE_UNDO, JSON.stringify({
        savedAt: now(),
        flights: liveFlights,
        residence: liveResidence,
      }));
    } catch { /* undo snapshot is best-effort; never blocks the restore itself */ }
    const nextFlights = mergeRows(liveFlights, restoredFlights, flightRowKey, { tie: 'incoming' });
    const nextResidence = mergeRows(liveResidence, restoredResidence, (r) => r.date, { tie: 'incoming' });

    // A flight on both sides keeps the live id: map the backup's id to it, so
    // the backup's flight plan is filed under the row that carries the flight.
    const idByKey = new Map(nextFlights.map((f) => [flightRowKey(f), f.id]));
    const backupIdMap = new Map();
    for (const f of restoredFlights) {
      const target = idByKey.get(flightRowKey(f));
      if (target != null && target !== f.id) backupIdMap.set(f.id, target);
    }

    try {
      await persistRestoreData(storage, STORAGE_KEYS, {
        flights: nextFlights, residence: nextResidence, settings: nextSettings,
      });
    } catch (err) {
      notify(`Restore cancelled: not enough storage (${err.message})`, 'error');
      return;
    }

    setFlights(nextFlights);
    setResidence(nextResidence);
    if (nextSettings) setSettings(nextSettings);
    notify('Data restored from Google Drive', 'success');

    // Re-download the PDF mirror (OFPs / boarding passes). A blob failure here
    // doesn't undo the JSON restore — the flights/residence are already in place.
    try {
      // Flight plans of archived flights too: restoreBlobs only restores an OFP
      // whose flight is in the list it is given.
      const { ofps, boardingPasses, skipped } = await restoreBlobs(
        [...nextFlights, ...restoredFlights, ...archives.flatMap((a) => a.flights)],
        { idMap: backupIdMap, localOfpIds: await getAllOFPFlightIds() },
      );
      const skippedNote = skipped ? ` · ${skipped} skipped (invalid format)` : '';
      if (ofps || boardingPasses || skipped) {
        // 'error' when everything that came off Drive was rejected by the M8
        // content check (nothing actually recovered) — otherwise a partial
        // or full success, even if some files were skipped along the way.
        notify(`${ofps} OFPs and ${boardingPasses} passes recovered${skippedNote}`, (ofps || boardingPasses) ? 'success' : 'error');
      }
      await refreshOFPIds();
      await refreshBoardingPassDates();
    } catch (err) {
      notify(`Data restored, but PDFs incomplete: ${err.message}`, 'error');
    }

    try {
      const years = await restoreArchives(archives);
      if (years) notify(`${years} archived year(s) restored`, 'success');
    } catch (err) {
      notify(`Data restored, but archived years were not: ${err.message}`, 'error');
    }

    // Rows the parser left out stay on screen until dismissed (the backup on
    // Drive itself is unchanged).
    if (preview.skipped.length) setRestoreReport(preview.skipped);
  }, [settings, flights, residence, notify, refreshOFPIds, refreshBoardingPassDates, restoreArchives]);

  // Proactive restore offer (new-Mac scenario): signed in with an empty local
  // store + a backup found on the account → offer to restore once per session.
  // "Empty" includes the archive (read once the ls→idb migration has loaded
  // it): in January the live lists are empty but last year is archived, and
  // that device must not be offered a snapshot over its data.
  useEffect(() => {
    if (!authUser || isLoading || !migrationDone) return undefined;
    if (restoreOfferDismissedRef.current) return undefined;
    if (flights.length !== 0 || residence.length !== 0 || archiveYears.length !== 0) return undefined;
    let cancelled = false;
    listBackups()
      .then((backups) => { if (!cancelled && backups.length) offerRestore(backups); })
      .catch(() => { /* offline / not found — stay silent */ });
    return () => { cancelled = true; };
  }, [authUser, isLoading, migrationDone, flights.length, residence.length, archiveYears.length, offerRestore]);

  // Manual "Back up" (header + Dashboard quick action): persist the local
  // snapshot, then push to Drive through the shared runner.
  const syncToCloud = async () => {
    if (!authUser) {
      notify("Connect a Google account (Backup tab) to back up", "error");
      return;
    }
    // The empty-state guard lives in runDriveBackup (single source of truth) —
    // it notifies "No data to back up" and bails before any Drive PATCH.
    // A missing _lastModified stays missing: stamping an untouched legacy row
    // with "now" would make it outrank a real correction from another device
    // at the next restore (newest edit wins).
    const flightPayload = JSON.stringify(
      flights.map((f) => ({ ...f, _deviceId: f._deviceId || deviceId }))
    );
    const residencePayload = JSON.stringify(
      residence.map((r) => ({ ...r, _deviceId: r._deviceId || deviceId }))
    );
    await storage.set(STORAGE_KEYS.FLIGHTS, flightPayload);
    await storage.set(STORAGE_KEYS.RESIDENCE, residencePayload);
    await storage.set(STORAGE_KEYS.SETTINGS, JSON.stringify(settings));

    await runDriveBackup({ manual: true });
  };

  // ─── DEBOUNCED DRIVE AUTO-BACKUP ─────────────────────
  // Fire 3 min after the last data change, while signed in. includeBlobs is
  // cheap in steady state: already-uploaded PDFs are skipped by name. Declared
  // after runDriveBackup so it's initialized when this effect's deps evaluate.
  useEffect(() => {
    if (isLoading || !authUser) return undefined;
    clearTimeout(backupTimerRef.current);
    backupTimerRef.current = setTimeout(() => { runDriveBackup({}); }, AUTO_BACKUP_DELAY_MS);
    return () => clearTimeout(backupTimerRef.current);
  }, [flights, residence, settings, archiveYears, passesRev, authUser, isLoading, runDriveBackup]);

  // Clear the pending status-reset timeout on unmount (App never unmounts in
  // practice, but this keeps the timer from firing into a torn-down tree).
  useEffect(() => () => clearTimeout(backupStatusResetRef.current), []);

  // ─── FOLDER BACKUP RUNNER ────────────────────────────
  const folderConfirmNoticeRef = useRef(false); // "choose it again" shown once per session
  const runFolderBackupNow = useCallback(async () => {
    if (!settings.backupFolder) return;
    try {
      const archives = await listArchiveYears(); // archived years travel with every backup
      await runFolderBackup({ folder: settings.backupFolder, flights, residence, settings, archives });
      setFolderBackupStatus({ at: now(), error: null });
    } catch (err) {
      console.warn('[folder-backup] failed:', err);
      if (isFolderNotConfirmed(err)) {
        // A folder chosen before 0.2.16 (or not via the native picker): Rust
        // won't grant it until the pilot picks it once more.
        const msg = 'Folder backup paused: choose the backup folder again (Change folder). A security update needs you to confirm it once.';
        setFolderBackupStatus({ at: now(), error: msg });
        if (!folderConfirmNoticeRef.current) { folderConfirmNoticeRef.current = true; notify(msg, 'error'); }
      } else {
        setFolderBackupStatus({ at: now(), error: err.message });
      }
    }
  }, [settings, flights, residence, notify]);

  // ─── DEBOUNCED FOLDER AUTO-BACKUP ────────────────────
  // Independent of Drive: Drive needs sign-in, the folder needs only a path.
  useEffect(() => {
    if (isLoading || !settings.backupFolder) return undefined;
    clearTimeout(folderBackupTimerRef.current);
    folderBackupTimerRef.current = setTimeout(() => { runFolderBackupNow(); }, AUTO_BACKUP_DELAY_MS);
    return () => clearTimeout(folderBackupTimerRef.current);
  }, [flights, residence, settings, archiveYears, passesRev, isLoading, runFolderBackupNow]);

  // ─── FOLDER PICKER ───────────────────────────────────
  const chooseBackupFolder = async () => {
    // Mobile (Android + iOS): the Tauri dialog plugin's folder picker isn't
    // implemented on mobile (verified on-device — it rejects with "Folder
    // picker is not implemented on mobile"). Local backup instead targets a
    // fixed subfolder of the app's Documents dir; no picker UI needed.
    if (await isMobilePlatform()) {
      try {
        const folder = await mobileBackupRoot();
        await ensureFolderAccess(folder);
        const newSettings = { ...settings, backupFolder: folder };
        setSettings(newSettings);
        await storage.set(STORAGE_KEYS.SETTINGS, JSON.stringify(newSettings));
        notify('Local backup enabled (app Documents folder)', 'success');
      } catch (err) {
        notify(`Could not enable local backup: ${err.message}`, 'error');
      }
      return;
    }
    // Rust shows the picker, records the folder and grants access to exactly
    // that folder (review of 2026-11-26: the page can no longer name one). If
    // that fails, nothing is saved.
    try {
      const folder = await pickBackupFolder();
      if (!folder) return; // cancelled
      const newSettings = { ...settings, backupFolder: folder };
      setSettings(newSettings);
      await storage.set(STORAGE_KEYS.SETTINGS, JSON.stringify(newSettings));
      folderConfirmNoticeRef.current = false;
      setFolderBackupStatus(null);
      notify('Backup folder configured', 'success');
    } catch (err) {
      notify(`Could not grant access to the folder: ${err?.message || err}`, 'error');
    }
  };

  const disableFolderBackup = async () => {
    const newSettings = { ...settings, backupFolder: '' };
    setSettings(newSettings);
    await storage.set(STORAGE_KEYS.SETTINGS, JSON.stringify(newSettings));
    await forgetBackupFolder();
  };

  // ─── RESTORE FROM FOLDER ─────────────────────────────
  const restoreFromFolder = async () => {
    if (!settings.backupFolder) return;
    try {
      // Symlink guard + size cap, like the Drive restore.
      const text = await readFolderBackupText(settings.backupFolder);
      const { preview, error } = parseBackupJson(text);
      if (error) { notify(error, 'error'); return; }
      // Same merge-or-replace preview as a file import; the tag makes the
      // confirm step also restore the folder's PDF mirrors.
      setImportPreview({ ...preview, device: 'local folder', _folderBlobs: settings.backupFolder });
    } catch (err) {
      notify(`Could not read the folder: ${err.message}`, 'error');
    }
  };

  // ─── IMPORT / EXPORT ─────────────────────────────────
  const exportToJSON = async () => {
    // backupFolder is a machine-specific absolute path — never serialize it into an export file.
    const { backupFolder: _machineLocal, ...safeSettings } = settings;
    let archives;
    try {
      archives = (await listArchiveYears()).map((a) => ({ year: a.year, flights: a.flights, residence: a.residence }));
    } catch (err) {
      notify("JSON export failed: archived years unreadable (" + (err?.message || err) + ")", "error");
      return;
    }
    const exportData = {
      version: SYNC_VERSION,
      exportDate: now(),
      deviceId,
      data: {
        flights,
        residence,
        settings: { ...safeSettings, lastBackup: now() },
        archives,
      },
      metadata: {
        totalFlights: flights.length,
        totalResidenceDays: residence.length,
        archivedYears: archives.map((a) => a.year),
        dateRange: flights.length > 0 ? {
          from: flights.reduce((min, f) => f.date < min ? f.date : min, flights[0]?.date),
          to: flights.reduce((max, f) => f.date > max ? f.date : max, flights[0]?.date),
        } : null,
      },
    };

    let savedTo;
    try {
      ({ location: savedTo } = await saveExportFile(
        `FlightSync-Light-Export-${new Date().toISOString().split("T")[0]}.json`,
        JSON.stringify(exportData, null, 2),
        "application/json",
      ));
    } catch (err) {
      notify("JSON export failed: " + (err?.message || err), "error");
      return;
    }

    const newSettings = { ...settings, lastBackup: now() };
    setSettings(newSettings);
    storage.set(STORAGE_KEYS.SETTINGS, JSON.stringify(newSettings));
    notify(savedTo === "downloads" ? "JSON backup saved to Downloads"
      : savedTo === "documents" ? "JSON backup saved — see the Files app"
      : "JSON backup exported successfully", "success");
  };

  // ─── GOOGLE DRIVE AUTO-BACKUP ──────────────────────────
  const saveToGDrive = useCallback(async () => {
    if (!authUser) {
      notify("Connect a Google account (Backup tab) to back up", "error");
      return false;
    }
    try {
      // Route the upload through the single runner: it owns status + log + blobs
      // AND stamps lastBackup (localStorage 'fsl-last-backup', outside settings),
      // which is what clears the overdue banner. No setSettings here — that would
      // re-arm the auto-backup scheduler (settings is in its deps) → loop.
      await runDriveBackup({ manual: true });
      return true;
    } catch (err) {
      console.error("Google Drive backup error:", err);
      return false;
    }
  }, [authUser, runDriveBackup, notify]);

  // Tauri WKWebView doesn't reliably open native file pickers from <input type="file">,
  // so in Tauri we open the file via the Tauri dialog + fs plugins and feed the text
  // into the same processImportText pipeline.
  const handleImportClick = async () => {
    if (window.__TAURI_INTERNALS__) {
      try {
        const invoke = window.__TAURI_INTERNALS__.invoke;
        const filePath = await invoke('plugin:dialog|open', {
          options: {
            multiple: false,
            directory: false,
            filters: [{ name: 'Backup', extensions: ['json', 'csv', 'tsv'] }],
          },
        });
        if (!filePath) return;
        // Raw IPC returns bytes (ArrayBuffer on Tauri 2.x), never a string —
        // decodeIpcText mirrors the @tauri-apps/plugin-fs wrapper's decode.
        const text = decodeIpcText(await invoke('plugin:fs|read_text_file', { path: filePath }));
        const filename = String(filePath).split('/').pop();
        processImportText(text, filename);
      } catch (err) {
        notify(`Error opening file: ${err.message || err}`, 'error');
      }
    } else {
      fileInputRef.current?.click();
    }
  };

  const handleFileImport = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (event) => processImportText(event.target.result, file.name);
    reader.readAsText(file);
    e.target.value = "";
  };

  const processImportText = (text, filename) => {
    // Android's file picker hands back a content:// URI with no extension —
    // importKind falls back to sniffing the content (every mobile import
    // used to bounce with "format not supported").
    const ext = importKind(filename, text);

    // ─── JSON Import ───
    {
      if (ext === "json") {
        const { preview, error } = parseBackupJson(text);
        if (error) {
          notify(error, "error");
          return;
        }
        setImportPreview(preview.type === "flights" ? { ...preview, date: now(), device: "import" } : preview);
      }
      // ─── CSV Import ───
      else if (ext === "csv" || ext === "tsv") {
        try {
          const sep = ext === "tsv" ? "\t" : ",";
          const lines = text.split("\n").filter((l) => l.trim());
          if (lines.length < 2) {
            notify("Empty or invalid CSV", "error");
            return;
          }
          const headers = lines[0].split(sep).map((h) => h.trim().replace(/^"|"$/g, "").toLowerCase());

          const dateCol = headers.findIndex((h) => h.includes("date"));
          const flightCol = headers.findIndex((h) => h.includes("vol") || h.includes("flight") || h.includes("numéro"));
          const depCol = headers.findIndex((h) => h.includes("départ") || h.includes("departure") || h.includes("dep"));
          const arrCol = headers.findIndex((h) => h.includes("arrivée") || h.includes("arrival") || h.includes("arr"));
          const totalTimeCol = headers.findIndex((h) => h.includes("total") && h.includes("h") || h.includes("temps total") || h.includes("total time"));
          const canTimeCol = headers.findIndex((h) => h.includes("canada") && h.includes("h") || h.includes("temps canada") || h.includes("canadian time"));
          const distCol = headers.findIndex((h) => h.includes("distance") && !h.includes("canada"));
          const canDistCol = headers.findIndex((h) => h.includes("distance") && h.includes("canada"));
          const notesCol = headers.findIndex((h) => h.includes("note"));

          if (dateCol === -1) {
            notify("'Date' column not found in the CSV", "error");
            return;
          }

          const parsedFlights = [];
          for (let i = 1; i < lines.length; i++) {
            const vals = lines[i].split(sep).map((v) => v.trim().replace(/^"|"$/g, ""));
            // Skip the export's TOTAL line and text footers (any real date has a digit).
            if (!looksLikeFlightRow(vals[dateCol])) continue;

            parsedFlights.push({
              id: `csv-import-${i}-${Date.now()}`,
              date: vals[dateCol] || "",
              flightNumber: flightCol >= 0 ? vals[flightCol] : "",
              departure: depCol >= 0 ? vals[depCol] : "",
              arrival: arrCol >= 0 ? vals[arrCol] : "",
              totalTime: totalTimeCol >= 0 ? parseFloat(vals[totalTimeCol]) || 0 : 0,
              canadianTime: canTimeCol >= 0 ? parseFloat(vals[canTimeCol]) || 0 : 0,
              distance: distCol >= 0 ? parseFloat(vals[distCol]) || 0 : 0,
              canadianDistance: canDistCol >= 0 ? parseFloat(vals[canDistCol]) || 0 : 0,
              notes: notesCol >= 0 ? vals[notesCol] : "Import CSV",
              _lastModified: now(),
              _deviceId: deviceId,
            });
          }

          if (parsedFlights.length === 0) {
            notify("No flights found in the CSV", "error");
            return;
          }

          // M9: this branch used to build flight objects and preview them
          // without ever running them through isValidFlight, so a Date cell
          // carrying control characters (the same shape that enabled the
          // fixed ICS-injection vuln) sailed straight into state. Mirror the
          // JSON import path (parseBackupJson) and reject the whole import
          // rather than silently dropping or accepting malformed rows.
          if (!parsedFlights.every(isValidFlight)) {
            notify("Invalid import — some flights are malformed", "error");
            return;
          }

          setImportPreview({
            type: "csv",
            data: { data: { flights: parsedFlights, residence: [] } },
            flights: parsedFlights.length,
            residence: 0,
            date: now(),
            device: "CSV Import",
          });
        } catch (err) {
          notify("CSV read error: " + err.message, "error");
        }
      }
      // ─── Unsupported ───
      else {
        notify("Unrecognized file — use a JSON backup or a CSV/TSV export.", "error");
      }
    }
  };

  const executeImport = async (strategy) => {
    if (!importPreview) return;
    const incoming = importPreview.data.data;
    const archives = incoming.archives || [];
    const timestamp = now();

    // A backup taken before 0.1.4 can carry raw ICAO codes — normalize on the
    // way in so a restore never reinstates un-normalized rows.
    const incomingFlights = normalizeFlightAirports(incoming.flights || []).flights;

    let finalFlights, finalResidence;
    if (strategy === "replace") {
      // Not a wipe: one row per flight/day, the newest edit wins, so entries
      // newer on this device survive (a tie goes to the file).
      finalFlights = mergeRows(flights, incomingFlights, flightRowKey, { tie: 'incoming' });
      finalResidence = mergeRows(residence, incoming.residence || [], (r) => r.date, { tie: 'incoming' });
    } else {
      // Same flight key as the reconcile and the OFP merge: "AC50" = "AC0050".
      // Archived rows count too: a closed year can't be edited, so a second
      // copy of one of its flights would double-count and could not be deleted.
      const archivedFlights = flightsIncludingArchived([], archiveYears);
      // A row with no key (no id, no date or flight number) matches nothing.
      const existingKeys = new Set([...flights, ...archivedFlights].map(flightRowKey));
      const newFlights = incomingFlights
        .filter((f) => { const k = flightRowKey(f); return k == null || !existingKeys.has(k); })
        .map((f) => ({ ...f, _lastModified: timestamp, _deviceId: deviceId }));
      finalFlights = [...flights, ...newFlights];

      const existingDays = new Set([...residence, ...archiveYears.flatMap((a) => a?.residence || [])].map((r) => r.date));
      const newDays = (incoming.residence || [])
        .filter((r) => !existingDays.has(r.date))
        .map((r) => ({ ...r, _lastModified: timestamp, _deviceId: deviceId }));
      finalResidence = [...residence, ...newDays];
    }

    setFlights(finalFlights);
    setResidence(finalResidence);
    await storage.set(STORAGE_KEYS.FLIGHTS, JSON.stringify(finalFlights));
    await storage.set(STORAGE_KEYS.RESIDENCE, JSON.stringify(finalResidence));

    setImportPreview(null);
    notify(`${strategy === "replace" ? "Full" : "Merged"} import complete`, "success");

    // If this restore came from a local folder, re-import the PDF mirror.
    if (importPreview._folderBlobs) {
      try {
        const { ofps, boardingPasses, skipped } = await restoreFolderBlobs(
          importPreview._folderBlobs, [...finalFlights, ...archives.flatMap((a) => a.flights)]);
        if (ofps || boardingPasses || skipped) {
          await refreshBoardingPassDates();
          refreshOFPIds();
          notify(`${ofps} OFPs + ${boardingPasses} boarding passes restored from the folder${skipped ? ` — ${skipped} file(s) left out (not a PDF or image, or too large)` : ''}`, skipped ? 'error' : 'success');
        }
      } catch (err) {
        console.warn('[folder-restore-blobs] failed:', err);
      }
    }

    // Archived years are always ADDED (merge or replace alike): a restore never
    // deletes an archived year.
    if (archives.length) {
      try {
        const years = await restoreArchives(archives);
        notify(`${years} archived year(s) restored`, 'success');
      } catch (err) {
        notify(`Import complete, but archived years were not restored: ${err.message}`, 'error');
      }
    }
  };

  // ─── DAY PANEL SAVE ─────────────────────────────────
  // Single writer for a day's manual state. location: 'canada'|'mexico'|
  // 'international'|'transit'|null. A null location with a non-empty note is a
  // valid "note-only" untracked day; null location AND empty note removes the
  // entry entirely (the day reverts to untracked, uncolored).
  const handleDayPanelSave = useCallback((date, { location = null, notes = '' }) => {
    const trimmed = (notes || '').trim();
    setResidence(prev => {
      const map = new Map(prev.map(r => [r.date, r]));
      if (location == null && !trimmed) {
        map.delete(date);
      } else {
        const entry = { date, location: location ?? null, _source: 'manual', _lastModified: now(), _deviceId: deviceId };
        if (trimmed) entry.notes = trimmed;
        map.set(date, entry);
      }
      const next = Array.from(map.values()).sort((a, b) => a.date.localeCompare(b.date));
      storage.set(STORAGE_KEYS.RESIDENCE, JSON.stringify(next));
      return next;
    });
  }, [deviceId]);

  // Everything on this device goes: live data, archived years, OFP PDFs,
  // boarding passes, the pre-restore snapshot. Sign-out and the backup folder
  // go FIRST: otherwise the next flight typed in would be auto-backed up over
  // this device's Drive file / folder copy, replacing a full backup with an
  // almost empty one. The backups themselves are never touched.
  const performClearAllData = async () => {
    const failed = [];
    try { await signOut(); } catch { failed.push('Google sign-out'); }
    const nextSettings = { ...settings, backupFolder: '' };
    setSettings(nextSettings);
    try { await storage.set(STORAGE_KEYS.SETTINGS, JSON.stringify(nextSettings)); } catch { failed.push('backup folder setting'); }
    await forgetBackupFolder();
    let wiped = { failed: [] };
    try { wiped = await wipeLocalData(); } catch { wiped = { failed: ['data'] }; }
    failed.push(...wiped.failed);
    setFlights([]);
    setResidence([]);
    setBackupState((prev) => ({ ...prev, log: [], lastBackup: null }));
    await Promise.allSettled([loadArchives(), refreshOFPIds(), refreshBoardingPassDates()]);
    if (failed.length) notify(`Some data could not be deleted: ${failed.join(', ')}. Try again.`, "error");
    else notify("All data on this device has been deleted", "info");
  };

  // ─── DELETE FLIGHT ───────────────────────────────────
  const deleteFlight = useCallback((id) => {
    setFlights(prev => {
      const next = prev.filter(f => f.id !== id);
      storage.set(STORAGE_KEYS.FLIGHTS, JSON.stringify(next));
      return next;
    });
  }, []);

  // ─── PDF IMPORT ──────────────────────────────────────
  const handlePdfImport = useCallback((pdfFlights) => {
    const timestamp = now();
    // mergeImportedFlights preserves each matched flight's existing id so a
    // re-import overwrites the row in place instead of orphaning it
    // (which would resurrect a duplicate and double-count CRA hours).
    const { flights: allFlights, added, updated, changed } =
      mergeImportedFlights(flights, adoptArchivedIds(pdfFlights, flights, archiveYears), { timestamp, deviceId });
    // Save flights directly — avoid stale closure bug in syncToCloud
    storage.set(STORAGE_KEYS.FLIGHTS, JSON.stringify(allFlights));
    setFlights(allFlights);
    // A flight that lands outside the viewed year has no visible row here:
    // name its year(s) in the notice. Added rows are appended after the old list.
    const viewed = viewYear ?? String(new Date().getFullYear());
    const addedRows = allFlights.slice(flights.length);
    const updatedRows = changed.filter((f) => !addedRows.includes(f));
    const yearsNote = (rows) => {
      const years = [...new Set(rows.map((f) => String(f.date || '').slice(0, 4)).filter(Boolean))].sort();
      return years.some((y) => y !== viewed) ? ` (${years.join(', ')})` : '';
    };
    const parts = [];
    if (added) parts.push(`${added} flight(s) imported${yearsNote(addedRows)}`);
    if (updated) parts.push(`${updated} flight(s) updated${yearsNote(updatedRows)}`);
    notify(parts.join(', '), 'success');
    refreshOFPIds();
  }, [flights, archiveYears, deviceId, notify, refreshOFPIds, viewYear]);

  // ─── PAID BLOCK FROM A PAY SUMMARY ───────────────────
  // Owner's decision (2026-12-02): the summary's actual paid block replaces the
  // OFP's scheduled block as a flight's hours (Canadian share kept). Live rows
  // are updated in place; rows the auto-archive already filed away (December's
  // summary arrives in January) are updated in the archive store.
  const handlePaidBlocks = useCallback(async (updates) => {
    if (!updates?.length) return;
    const timestamp = now();
    const byId = new Map(updates.map((u) => [u.id, { ...u, _lastModified: timestamp, _deviceId: deviceId }]));
    const liveIds = new Set(flights.map((f) => f.id));
    setFlights((prev) => {
      const next = prev.map((f) => byId.get(f.id) || f);
      storage.set(STORAGE_KEYS.FLIGHTS, JSON.stringify(next));
      return next;
    });
    const archived = [...byId.values()].filter((u) => !liveIds.has(u.id));
    if (archived.length) {
      try {
        await updateArchivedFlights(archived);
        await loadArchives();
      } catch (err) {
        notify(`Could not update the archived flights: ${err?.message || err}`, 'error');
      }
    }
  }, [flights, deviceId, notify, loadArchives]);

  // Months whose pay summary is due but not imported (their hours are still the
  // scheduled block) — the Dashboard reminder.
  const pendingSummaryMonths = useMemo(
    () => pendingPaySummaryMonths(flightsIncludingArchived(flights, archiveYears), new Date()),
    [flights, archiveYears],
  );
  const openPaySummaryImport = () => { if (isMobile) openSection('data'); else setActiveTab('data'); };

  // ─── RE-SCORE FROM STORED OFPs ───────────────────────
  // Re-parse every flight's stored OFP and refresh its geo-derived tax fields
  // (canadianDistance/canadianTime) — used after a geo-model change (e.g. the
  // per-leg scoring fix) so existing flights are corrected without re-dropping
  // each PDF. Local-only: no cloud fallback, no sync.
  const handleRescoreOfps = useCallback(async () => {
    setRescoreConfirm(false);
    setRescoreBusy({ done: 0, total: 0 });
    try {
      const getRecord = (id) => getOFP(id);
      const parsePdf = (bytes) => processPdfFile(new Blob([bytes], { type: 'application/pdf' }));
      const { updates, stats } = await rescoreAllFromOfps({
        flights, ofpFlightIds, getRecord, parsePdf,
        onProgress: (done, total) => setRescoreBusy({ done, total }),
      });
      if (updates.length > 0) {
        const { flights: allFlights } = mergeImportedFlights(flights, updates, { timestamp: now(), deviceId });
        await storage.set(STORAGE_KEYS.FLIGHTS, JSON.stringify(allFlights));
        setFlights(allFlights);
      }
      const parts = [`${stats.updated} flight(s) recomputed`, `${stats.unchanged} unchanged`];
      if (stats.noOfp) parts.push(`${stats.noOfp} without a stored OFP`);
      if (stats.failed) parts.push(`${stats.failed} failed`);
      notify('Recompute complete: ' + parts.join(', '), stats.failed ? 'info' : 'success');
    } catch (err) {
      notify('Recompute failed: ' + (err?.message || 'unknown error'), 'error');
    } finally {
      setRescoreBusy(null);
    }
  }, [flights, ofpFlightIds, deviceId, notify]);

  // ─── YEAR GLOBE INTRO ────────────────────────────────
  // After the intro, once per launch, keep one planned track per route on
  // this device (read from a stored OFP) so the next intro draws real routes.
  // Skipped when the intro is turned off here.
  useEffect(() => {
    const fill = trackFill.current;
    fill.stopped = false;
    return () => { fill.stopped = true; };
  }, []);
  useEffect(() => {
    const ofpIds = new Set(ofpFlightIds);
    if (!intro || intro.status === 'show' || trackFill.current.started || ofpIds.size === 0 || !introEnabled()) return;
    trackFill.current.started = true;
    const readText = async (bytes) => (await pdfToText(new Blob([bytes], { type: 'application/pdf' }))).fullText;
    fillRouteTracks({ flights: intro.flights, ofpIds, getRecord: getOFP, readText, shouldStop: () => trackFill.current.stopped })
      .catch((err) => console.warn('[year globe] route tracks:', err));
  }, [intro, ofpFlightIds]);

  const toggleIntro = () => {
    const on = !introOn;
    setIntroEnabled(on);
    setIntroOn(on);
    notify(on ? 'The year globe will show when the app opens' : 'Year globe turned off on this device', 'success');
  };

  const togglePayReminder = () => {
    const on = !payReminderOn;
    setReminderEnabled(on);
    setPayReminderOn(on);
    notify(on ? 'Pay-summary reminder turned back on' : 'Pay-summary reminder turned off on this device', 'success');
  };

  // ─── COMPUTED VALUES ─────────────────────────────────
  // Every view shows exactly one year. Live storage holds last year's rows
  // until March 1, so rows are picked by date; a closed year is read-only.
  const today = new Date();
  const currentYear = today.getFullYear();
  const { flights: displayFlights, residence: displayResidence, year: displayYear } = useMemo(
    () => selectDisplayData({ viewYear, flights, residence, archiveYears, today: new Date() }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- currentYear re-runs it when the clock crosses New Year
    [viewYear, flights, residence, archiveYears, currentYear],
  );
  // Not inside the memo: the clock moving past Mar 1 must close the year on the next render.
  const isArchiveView = isClosedYear(displayYear, today);
  const hasAnyData = flights.length > 0 || residence.length > 0 || archiveYears.length > 0;
  const viewedYear = Number(displayYear);
  const { totalHours, canadianHours, canadianTimePct } = useMemo(
    () => computeAllTimeSummary(displayFlights), [displayFlights]);
  const fiscalYear = useMemo(
    () => computeFiscalYear(displayFlights, viewedYear), [displayFlights, viewedYear]);
  const daysOutside = useMemo(
    () => tallyResidence(displayResidence).outside, [displayResidence]);
  const backupOverdue = backupState.lastBackup
    ? (Date.now() - new Date(backupState.lastBackup).getTime()) / 86400000 > settings.backupReminder
    : true;

  // ─── TABS / SECTIONS (single source of truth in ./navigation/sections) ───
  const tabs = SECTIONS;
  const yearOptions = yearList({ archiveYears, flights, residence, today });
  const visibleTabs = isArchiveView ? tabs.filter((t) => !['sync', 'backup'].includes(t.id)) : tabs;
  const enterYear = (y) => {
    setViewYear(y);
    if (y && (activeSection === 'sync' || activeSection === 'backup')) {
      if (isMobile) openSection('dashboard');
      else setActiveTab('dashboard');
    }
  };

  // If the viewed year is no longer on offer (archive or live rows), drop back to live.
  const yearOptionsKey = yearOptions.join(',');
  useEffect(() => {
    if (viewYear && archiveYears.length > 0 && !yearOptionsKey.split(',').includes(viewYear)) {
      setViewYear(null);
    }
  }, [viewYear, archiveYears, yearOptionsKey]);

  const exportToCSV = async () => {
    if (displayFlights.length === 0) {
      notify("No flights to export", "error");
      return;
    }
    const csv = buildFlightsCsv(displayFlights, ["Date", "Flight", "Departure", "Arrival", "Canada Time (h)", "Total Time (h)", "% Canada"]);
    try {
      const { location } = await saveExportFile(
        exportFileName(displayYear, "csv"),
        "\ufeff" + csv,
        "text/csv;charset=utf-8",
      );
      notify(location === "downloads" ? "CSV saved to Downloads"
        : location === "documents" ? "CSV saved — see the Files app"
        : "CSV export complete", "success");
    } catch (err) {
      notify("CSV export failed: " + (err?.message || err), "error");
    }
  };

  // ─── CALENDAR SYNC ───────────────────────────────────
  const handleExportICS = async () => {
    if (displayFlights.length === 0) { notify("No flights to export", "info"); return; }
    try {
      const { location } = await exportICS(displayFlights, exportFileName(displayYear, 'ics'));
      notify(location === "downloads" ? `.ics saved to Downloads (${displayFlights.length} flights)`
        : location === "documents" ? `.ics saved — see the Files app (${displayFlights.length} flights)`
        : `${displayFlights.length} flight(s) exported to .ics`, "success");
    } catch (err) {
      notify(".ics export failed: " + (err?.message || err), "error");
    }
  };

  // ─── SECTION CONTENT (shared between desktop tabs and mobile shell) ───
  const sectionContent = (
    <>
      {/* ═══ DASHBOARD ═══════════════════════════════ */}
      {activeSection === "dashboard" && (
        <DashboardTab
          flights={displayFlights}
          residence={displayResidence}
          totalHours={totalHours}
          canadianHours={canadianHours}
          canadianTimePct={canadianTimePct}
          fiscalYear={fiscalYear}
          daysOutside={daysOutside}
          backupOverdue={backupOverdue}
          lastBackup={backupState.lastBackup}
          settings={settings}
          authUser={authUser}
          saveToGDrive={saveToGDrive}
          notify={notify}
          syncToCloud={syncToCloud}
          exportToJSON={exportToJSON}
          exportToCSV={exportToCSV}
          handleImportClick={handleImportClick}
          readOnly={isArchiveView}
          hasAnyData={hasAnyData}
          pendingSummaryMonths={isArchiveView ? [] : pendingSummaryMonths}
          onImportSummary={openPaySummaryImport}
          payReminderOn={payReminderOn}
        />
      )}

      {/* ═══ CALENDAR ═══════════════════════════════ */}
      {activeSection === "calendar" && (
        <CalendarTab
          residence={displayResidence}
          flights={displayFlights}
          boardingPassDates={boardingPassDates}
          setDayPanelDate={setDayPanelDate}
          year={viewedYear}
        />
      )}

      {/* ═══ BACKUP & RESTORE ═══════════════════════ */}
      {activeSection === "backup" && !isArchiveView && (
        <BackupTab
          flights={flights}
          exportFlightCount={displayFlights.length}
          authUser={authUser}
          backupState={backupState}
          lastBackup={backupState.lastBackup}
          onSignIn={() => signInWithGoogle().then(() => notify('Signed in', 'success')).catch((e) => notify(e.message, 'error'))}
          onSignOutRequest={() => setSignOutConfirm(true)}
          onBackupNow={() => runDriveBackup({ manual: true })}
          onRestoreRequest={async () => {
            try {
              const backups = await listBackups();
              if (backups.length) offerRestore(backups);
              else notify('No backup found on this account', 'error');
            } catch (err) {
              notify(err.message, 'error');
            }
          }}
          exportToJSON={exportToJSON}
          handleImportClick={handleImportClick}
          exportToCSV={exportToCSV}
          handleExportICS={handleExportICS}
          clearAllData={() => setClearAllConfirm(true)}
          backupFolder={settings.backupFolder}
          folderBackupStatus={folderBackupStatus}
          chooseBackupFolder={chooseBackupFolder}
          disableFolderBackup={disableFolderBackup}
          runFolderBackupNow={runFolderBackupNow}
          restoreFromFolder={restoreFromFolder}
          isMobile={isMobilePlatformDevice}
        />
      )}

      {/* ═══ DATA VIEW ═══════════════════════════════ */}
      {activeSection === "data" && (
        <DataTab
          flights={displayFlights}
          allFlights={flights}
          residence={displayResidence}
          ofpFlightIds={ofpFlightIds}
          setOfpModalFlightId={setOfpModalFlightId}
          setDeleteConfirm={setDeleteConfirm}
          handlePdfImport={handlePdfImport}
          handlePaidBlocks={handlePaidBlocks}
          notify={notify}
          deviceId={deviceId}
          archiveYears={archiveYears}
          readOnly={isArchiveView}
          onRescoreOfps={() => setRescoreConfirm(true)}
          rescoreBusy={rescoreBusy}
          introOn={introOn}
          onToggleIntro={toggleIntro}
          payReminderOn={payReminderOn}
          onTogglePayReminder={togglePayReminder}
          exportToCSV={exportToCSV}
          handleExportICS={handleExportICS}
        />
      )}

      {/* ═══ ARCHIVES ════════════════════════════════ */}
      {activeSection === "archive" && (
        <ArchiveTab
          archiveYears={archiveYears}
          expandedArchiveYear={expandedArchiveYear}
          setExpandedArchiveYear={setExpandedArchiveYear}
          onOpenYear={enterYear}
          onBackupToDrive={backupArchivesToDrive}
          onRestoreFromDrive={restoreArchivesFromDrive}
        />
      )}

      {/* ═══ SYNC HISTORY ═══════════════════════════ */}
      {activeSection === "history" && <HistoryTab log={backupState.log} />}
    </>
  );

  if (isLoading) {
    return (
      <div style={{ minHeight: "100vh", background: "#0a0f1e", display: "flex", alignItems: "center", justifyContent: "center", fontFamily: "'DM Sans', system-ui, sans-serif" }}>
        <div style={{ textAlign: "center" }}>
          <div style={{ width: 48, height: 48, border: "3px solid rgba(99,179,237,0.2)", borderTop: "3px solid #63b3ed", borderRadius: "50%", animation: "spin 1s linear infinite", margin: "0 auto 20px" }} />
          <p style={{ color: "#a0aec0", fontSize: 14, letterSpacing: "0.05em" }}>LOADING DATA...</p>
        </div>
      </div>
    );
  }

  return (
    <div style={{
      minHeight: "100vh", background: "#0a0f1e", fontFamily: "'DM Sans', system-ui, sans-serif", color: "#e2e8f0",
      // Android/iOS are permanently full-bleed (the old ⤢ toggle's overlay,
      // which removes the visible edges around the WebView); desktop keeps
      // the opt-in toggle.
      ...(isFullscreen || isMobilePlatformDevice ? { position: "fixed", inset: 0, zIndex: 99999, overflowY: "auto", width: "100vw", height: "100vh" } : {}),
    }}>
      {intro?.status === 'show' && (
        <IntroBoundary onError={() => setIntro((prev) => ({ ...prev, status: 'done' }))}>
          <Suspense fallback={<div style={{ position: 'fixed', inset: 0, zIndex: 100000, background: '#060a14' }} />}>
            <YearGlobe flights={intro.flights} today={intro.today} tracks={intro.tracks} onDone={() => setIntro((prev) => ({ ...prev, status: 'done' }))} />
          </Suspense>
        </IntroBoundary>
      )}
      {/* ─── NOTIFICATION TOAST ───────────────────────── */}
      {notification && (
        <div className="notification-toast" style={{
          background: notification.type === "success" ? "#064e3b" : notification.type === "error" ? "#7f1d1d" : "#1e2a45",
          color: notification.type === "success" ? "#6ee7b7" : notification.type === "error" ? "#fca5a5" : "#a0aec0",
          border: `1px solid ${notification.type === "success" ? "#065f46" : notification.type === "error" ? "#991b1b" : "#2d3748"}`,
          animation: "slideIn 0.3s ease",
          fontSize: 13, fontWeight: 500, boxShadow: "0 8px 32px rgba(0,0,0,0.4)",
        }}>
          {notification.message}
        </div>
      )}

      {/* ─── IMPORT MODAL ─────────────────────────────── */}
      {importPreview && (
        <div style={{
          position: "fixed", inset: 0, zIndex: 999, background: "rgba(0,0,0,0.7)", backdropFilter: "blur(8px)",
          display: "flex", alignItems: "center", justifyContent: "center", padding: 20,
        }}>
          <div className="card" style={{ maxWidth: 500, width: "100%", animation: "slideIn 0.3s ease" }}>
            <h3 style={{ fontSize: 18, fontWeight: 600, marginBottom: 20, color: "#63b3ed" }}>Import Preview</h3>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12, marginBottom: 20 }}>
              <div style={{ padding: 14, background: "#0a0f1e", borderRadius: 10, textAlign: "center" }}>
                <div className="mono" style={{ fontSize: 24, color: "#63b3ed" }}>{importPreview.flights}</div>
                <div style={{ fontSize: 11, color: "#64748b", marginTop: 4 }}>FLIGHTS</div>
              </div>
              <div style={{ padding: 14, background: "#0a0f1e", borderRadius: 10, textAlign: "center" }}>
                <div className="mono" style={{ fontSize: 24, color: "#63b3ed" }}>{importPreview.residence}</div>
                <div style={{ fontSize: 11, color: "#64748b", marginTop: 4 }}>RESIDENCE DAYS</div>
              </div>
            </div>
            <div style={{ fontSize: 12, color: "#64748b", marginBottom: 6 }}>
              <span className="mono">{formatDate(importPreview.date)}</span> · Device: <span className="mono">{importPreview.device}</span>
            </div>
            {importPreview.archivedYears > 0 && (
              <div style={{ fontSize: 12, color: "#a0aec0", marginTop: 8 }}>
                {`+ ${importPreview.archivedYears} archived year${importPreview.archivedYears === 1 ? '' : 's'} (${importPreview.archivedFlights} flight${importPreview.archivedFlights === 1 ? '' : 's'}) — added to this device's archive, never replaced.`}
              </div>
            )}
            {importPreview.skipped?.length > 0 && (
              <div style={{ fontSize: 12, color: "#f59e0b", marginTop: 8, overflowWrap: "anywhere" }}>
                {describeSkipped(importPreview.skipped)}
              </div>
            )}
            {importPreview.repaired > 0 && (
              <div style={{ fontSize: 12, color: "#64748b", marginTop: 8 }}>
                {`${importPreview.repaired} row(s) repaired on the way in (date format, note length or hours stored as text).`}
              </div>
            )}

            <div style={{ marginTop: 20, paddingTop: 20, borderTop: "1px solid #1e2a45" }}>
              <p style={{ fontSize: 13, color: "#a0aec0", marginBottom: 16 }}>Import strategy:</p>
              <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
                <button className="btn btn-primary" onClick={() => executeImport("merge")}>
                  <Icons.Merge /> Merge
                </button>
                <button className="btn btn-secondary" onClick={() => executeImport("replace")}>
                  Restore (keep newer)
                </button>
                <button className="btn btn-secondary" onClick={() => setImportPreview(null)}>
                  Cancel
                </button>
              </div>
              <p style={{ fontSize: 11, color: "#475569", marginTop: 12 }}>
                Merge = adds new flights without touching existing ones. Restore = restores the file's flights and days, but entries newer on this device are kept. Archived years are always added, never replaced.
              </p>
            </div>
          </div>
        </div>
      )}

      {/* ─── TITLE BAR (macOS drag strip) ─────────────── */}
      <div
        data-tauri-drag-region
        onMouseDown={(e) => {
          if (e.button !== 0) return;
          const inv = window.__TAURI_INTERNALS__?.invoke;
          if (inv) inv('plugin:window|start_dragging').catch(() => {});
        }}
        onDoubleClick={() => {
          const inv = window.__TAURI_INTERNALS__?.invoke;
          if (inv) inv('plugin:window|toggle_maximize').catch(() => {});
        }}
        style={{
          height: 52,
          background: "#1a2440",
          borderBottom: "1px solid #2a3a5c",
          flexShrink: 0,
        }}
      />

      {/* ─── HEADER ───────────────────────────────────── */}
      <header style={{ padding: "18px 28px", borderBottom: "1px solid #1e2a45", display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 12 }}>
        <div
          onClick={() => { if (isMobile && mobileNav.section !== null) mobileNav.back(); }}
          style={{ display: "flex", alignItems: "center", gap: 14, cursor: isMobile && mobileNav.section !== null ? 'pointer' : 'default' }}
        >
          <div style={{
            width: 42, height: 42, borderRadius: 12, display: "flex", alignItems: "center", justifyContent: "center",
            background: "linear-gradient(135deg, #1e3a5f 0%, #0f2340 100%)", border: "1px solid #2a4a6f",
          }}>
            <Icons.Plane />
          </div>
          <div>
            <h1 style={{ fontSize: 17, fontWeight: 700, letterSpacing: "-0.02em", color: "#f1f5f9" }}>
              Flight Sync System
            </h1>
          </div>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          {yearOptions.length > 0 && (
            <select
              value={viewYear ?? ''}
              onChange={(e) => enterYear(e.target.value || null)}
              title="View an archived year"
              style={{
                background: viewYear ? "#3b1d05" : "#0f1525",
                color: viewYear ? "#fbbf24" : "#a0aec0",
                border: `1px solid ${viewYear ? "#78350f" : "#1e2a45"}`,
                borderRadius: 10, padding: "8px 12px", fontSize: 12,
                fontFamily: "inherit", cursor: "pointer",
              }}
            >
              <option value="">Current year ({currentYear})</option>
              {yearOptions.map((y) => (
                <option key={y} value={y}>{isClosedYear(y, today) ? `${y} (archive)` : `${y} (open until Feb 28)`}</option>
              ))}
            </select>
          )}
          {/* Backup status indicator */}
          <div style={{
            display: "flex", alignItems: "center", gap: 8, padding: "8px 16px",
            background: "#0f1525", borderRadius: 10, border: "1px solid #1e2a45",
          }}>
            <div style={{
              width: 8, height: 8, borderRadius: "50%",
              background: backupState.status === "syncing" ? "#f59e0b" : backupState.status === "success" ? "#10b981" : backupState.status === "error" ? "#ef4444" : "#64748b",
              animation: backupState.status === "syncing" ? "syncPulse 1.5s infinite" : "none",
            }} />
            <span style={{ fontSize: 12, color: "#a0aec0" }}>
              {backupState.status === "syncing" ? "Backing up..." : backupState.status === "success" ? "Backed up" : backupState.status === "error" ? "Error" : timeSince(backupState.lastBackup)}
            </span>
          </div>

          <button className="btn btn-primary" onClick={syncToCloud} disabled={backupState.status === "syncing"} style={{ padding: "8px 16px" }}>
            <span style={{ display: "flex", animation: backupState.status === "syncing" ? "spin 1s linear infinite" : "none" }}><Icons.Sync /></span>
            Back up
          </button>

          {!isMobilePlatformDevice && (
            <button
              className="btn btn-secondary"
              onClick={toggleFullscreen}
              style={{ padding: "8px 12px" }}
              title={isFullscreen ? "Exit full screen" : "Full screen"}
            >
              {isFullscreen ? <Icons.ExitFullscreen /> : <Icons.Fullscreen />}
            </button>
          )}
        </div>
      </header>

      {viewYear && (
        <div style={{
          display: "flex", alignItems: "center", justifyContent: "center", gap: 14,
          padding: "8px 16px", background: "#3b1d05", borderBottom: "1px solid #78350f",
          color: "#fbbf24", fontSize: 13, flexWrap: "wrap",
        }}>
          <button
            className="btn btn-secondary"
            style={{ padding: "4px 10px", fontSize: 12 }}
            onClick={() => enterYear(adjacentYear(yearOptions, viewYear, -1))}
            disabled={!adjacentYear(yearOptions, viewYear, -1)}
            title="Older year"
          >‹</button>
          <span style={{ fontWeight: 600 }}>
            {isArchiveView
              ? `📅 Viewing ${viewYear} — read-only`
              : `📅 Viewing ${viewYear} — open until the end of February, then archived`}
          </span>
          <button
            className="btn btn-secondary"
            style={{ padding: "4px 10px", fontSize: 12 }}
            onClick={() => enterYear(adjacentYear(yearOptions, viewYear, +1))}
            disabled={!adjacentYear(yearOptions, viewYear, +1)}
            title="Newer year"
          >›</button>
          <button
            className="btn btn-primary"
            style={{ padding: "4px 12px", fontSize: 12 }}
            onClick={() => setViewYear(null)}
          >Exit — back to {currentYear}</button>
        </div>
      )}
      {isMobile ? (
        mobileNav.section === null ? (
          <MobileHomeMenu sections={visibleTabs} onSelect={openSection} />
        ) : (
          <>
            <MobileSectionHeader
              title={tabs.find((s) => s.id === mobileNav.section)?.label ?? ''}
              onBack={mobileNav.back}
            />
            <main style={{ padding: 16 }}>{sectionContent}</main>
          </>
        )
      ) : (
        <>
          {/* ─── TAB NAVIGATION (desktop, unchanged) ─── */}
          <nav style={{ display: "flex", gap: 0, padding: "0 28px", borderBottom: "1px solid #1e2a45", overflowX: "auto" }}>
            {visibleTabs.map((tab) => (
              <button key={tab.id} className={`tab-btn ${activeTab === tab.id ? "active" : ""}`} onClick={() => setActiveTab(tab.id)}>
                <tab.icon /> {tab.label}
              </button>
            ))}
          </nav>
          {/* ─── CONTENT (desktop, unchanged) ─── */}
          <main style={{ padding: 28, maxWidth: isFullscreen ? "100%" : 1200, margin: "0 auto" }}>
            {sectionContent}
          </main>
        </>
      )}

      {/* Hidden file input */}
      <input ref={fileInputRef} type="file" accept=".json,.csv,.tsv" onChange={handleFileImport} style={{ display: "none" }} />

      {/* Day Panel — classification, boarding passes, notes */}
      {dayPanelDate && (
        <DayPanel
          key={dayPanelDate}
          date={dayPanelDate}
          entry={displayResidence.find((r) => r.date === dayPanelDate) || null}
          readOnly={isArchiveView}
          onSaveDay={handleDayPanelSave}
          onOpenPass={(bp) => setViewingPass(bp)}
          onPassesChanged={handlePassesChanged}
          onClose={() => setDayPanelDate(null)}
        />
      )}
      {viewingPass && (
        <BoardingPassModal pass={viewingPass} onClose={() => setViewingPass(null)} />
      )}

      {/* OFP Modal */}
      {ofpModalFlightId && (
        <Suspense fallback={null}>
          <OFPModal
            flightId={ofpModalFlightId}
            onClose={() => setOfpModalFlightId(null)}
          />
        </Suspense>
      )}

      {/* Delete Confirmation Modal */}
      {deleteConfirm && (
        <div
          onClick={() => setDeleteConfirm(null)}
          style={{
            position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.6)',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            zIndex: 1100,
          }}
        >
          <div
            onClick={e => e.stopPropagation()}
            style={{
              background: '#0f1525', border: '1px solid #1e2a45', borderRadius: 14,
              padding: 28, maxWidth: 380, width: '90%', textAlign: 'center',
            }}
          >
            <div style={{ fontSize: 15, fontWeight: 600, color: '#f1f5f9', marginBottom: 10 }}>
              Delete this flight?
            </div>
            <div style={{ fontSize: 13, color: '#94a3b8', marginBottom: 24 }}>
              {deleteConfirm.flightNumber} — {deleteConfirm.date}
            </div>
            <div style={{ display: 'flex', gap: 10, justifyContent: 'center' }}>
              <button
                className="btn btn-secondary"
                style={{ padding: '8px 20px', fontSize: 13 }}
                onClick={() => setDeleteConfirm(null)}
              >
                Cancel
              </button>
              <button
                style={{
                  padding: '8px 20px', fontSize: 13, fontWeight: 600,
                  background: '#dc2626', border: 'none', borderRadius: 8,
                  color: '#fff', cursor: 'pointer',
                }}
                onClick={() => { deleteFlight(deleteConfirm.id); setDeleteConfirm(null); }}
              >
                Delete
              </button>
            </div>
          </div>
        </div>
      )}

      <ConfirmModal
        open={signOutConfirm}
        title="Sign out?"
        message="Your data stays on this device; the Drive backup stays on your Google account."
        confirmLabel="Sign out"
        cancelLabel="Cancel"
        onConfirm={() => { setSignOutConfirm(false); signOut().catch((e) => notify(e?.message || "Sign-out failed", "error")); }}
        onCancel={() => setSignOutConfirm(false)}
      />

      <ConfirmModal
        open={!!restoreOffer}
        title="Backup found on Google Drive"
        message={restoreOffer && (
          <>
            <div style={{ marginBottom: 12 }}>
              Restoring will MERGE the chosen backup into this device&apos;s flights and residence days (the newest edit of each wins, entries newer on this device are kept); archived years in it are added, never replaced. A snapshot of the current data is kept locally before the restore, but there is no one-click undo button yet.
            </div>
            {/* One backup per device: pick which one to bring back (newest first). */}
            <div role="radiogroup" aria-label="Backups on Google Drive" style={{ display: 'grid', gap: 8, textAlign: 'left' }}>
              {restoreOffer.backups.map((b) => (
                <label key={b.fileId} style={{ display: 'flex', gap: 8, alignItems: 'flex-start', cursor: 'pointer', color: '#e2e8f0' }}>
                  <input
                    type="radio"
                    name="restore-choice"
                    checked={restoreChoice === b.fileId}
                    onChange={() => setRestoreChoice(b.fileId)}
                    style={{ marginTop: 3 }}
                  />
                  <span>{describeBackup(b, deviceId)}</span>
                </label>
              ))}
            </div>
          </>
        )}
        confirmLabel="Restore"
        cancelLabel="Later"
        onConfirm={() => {
          const fileId = restoreChoice;
          setRestoreOffer(null);
          if (fileId) restoreFromDrive(fileId).catch((err) => notify(`Restore failed: ${err.message}`, 'error'));
        }}
        onCancel={() => { restoreOfferDismissedRef.current = true; setRestoreOffer(null); }}
      />

      <ConfirmModal
        open={!!restoreReport}
        title="Some rows could not be restored"
        message={restoreReport && `${describeSkipped(restoreReport)} The backup on Google Drive is unchanged.`}
        confirmLabel="OK"
        cancelLabel={null}
        onConfirm={() => setRestoreReport(null)}
        onCancel={() => setRestoreReport(null)}
      />

      <ConfirmModal
        open={clearAllConfirm}
        title="Delete ALL data?"
        message="Deletes everything on this device: flights, residence days, archived years, flight plans (OFP PDFs) and boarding passes. It also signs you out of Google and disconnects the backup folder, so the next backup cannot replace your backups with an empty app. Your backups on Google Drive and in your backup folder are kept — you can restore from them later. This cannot be undone."
        confirmLabel="Delete"
        cancelLabel="Cancel"
        danger
        onConfirm={() => { setClearAllConfirm(false); performClearAllData(); }}
        onCancel={() => setClearAllConfirm(false)}
      />

      <ConfirmModal
        open={rescoreConfirm}
        title="Recompute from stored OFPs?"
        message="Canadian hours and distances for every flight with a stored OFP will be recomputed with the corrected boundary. Hand-edited flights keep their total hours and notes."
        confirmLabel="Recompute"
        cancelLabel="Cancel"
        onConfirm={handleRescoreOfps}
        onCancel={() => setRescoreConfirm(false)}
      />
    </div>
  );
}
