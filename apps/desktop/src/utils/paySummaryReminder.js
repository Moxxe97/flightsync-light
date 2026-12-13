// Pay-summary reminder (owner's decision 2026-12-02). A flight's hours are the
// actual paid block from the monthly pay summary; until that summary is
// imported, the month's hours are the OFP's scheduled block (~2 % high).
// Summaries arrive 10–24 days after month end, so a month is due from the 15th
// of the following month. A month is done once any of its flights carries the
// paid block — derived from the flights, so it is the same on every device and
// survives a restore. Months of the current year are watched, plus last year's
// until the end of February (its December summary lands mid-January).
const DATE_RE = /^(\d{4})-(\d{2})-\d{2}$/;
const DUE_DAY = 15;

const monthKey = (y, m) => `${y}-${String(m).padStart(2, '0')}`;

export function pendingPaySummaryMonths(flights, today = new Date()) {
  const y = today.getFullYear();
  const m = today.getMonth() + 1;
  // Latest month whose summary is due: last month from the 15th, else the one before.
  let dy = y; let dm = m - (today.getDate() >= DUE_DAY ? 1 : 2);
  while (dm < 1) { dm += 12; dy -= 1; }
  const lastDue = monthKey(dy, dm);
  const firstWatched = monthKey(m <= 2 ? y - 1 : y, 1);

  const months = new Map(); // 'YYYY-MM' → done?
  for (const f of flights || []) {
    const d = DATE_RE.exec(f?.date || '');
    if (!d) continue;
    const key = `${d[1]}-${d[2]}`;
    months.set(key, months.get(key) || f.blockSource === 'summary');
  }
  return [...months]
    .filter(([key, done]) => !done && key >= firstWatched && key <= lastDue)
    .map(([key]) => key)
    .sort();
}

const NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const nameOf = (key) => NAMES[Number(key.slice(5, 7)) - 1];
const yearOf = (key) => key.slice(0, 4);
const label = (key) => `${nameOf(key)} ${yearOf(key)}`;

export function describePendingMonths(months) {
  if (!months?.length) return '';
  if (months.length === 1) return label(months[0]);
  const [a, b] = [months[0], months[months.length - 1]];
  if (months.length === 2) {
    return yearOf(a) === yearOf(b) ? `${nameOf(a)} and ${label(b)}` : `${label(a)} and ${label(b)}`;
  }
  const range = yearOf(a) === yearOf(b) ? `${nameOf(a)} to ${label(b)}` : `${label(a)} to ${label(b)}`;
  return `${months.length} months (${range})`;
}

// Per-device off switch (Data tab). Mirrors the year-globe switch: the key
// lives only in this device's localStorage, never in backups or exports, so
// a restore from another device can't flip the preference here.
export const REMINDER_KEY = 'fsl-pay-reminder';

export function reminderEnabled() {
  try { return localStorage.getItem(REMINDER_KEY) !== 'off'; } catch { return true; }
}

export function setReminderEnabled(on) {
  try {
    if (on) localStorage.removeItem(REMINDER_KEY);
    else localStorage.setItem(REMINDER_KEY, 'off');
  } catch { /* refused storage: the setting lasts until the app closes */ }
}
