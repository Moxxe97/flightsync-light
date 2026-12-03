// FlightSync-Light-{year}-{YYYY-MM-DD}.{ext}; the date is the device's local
// date (not UTC) and the year is the one being viewed.
export function exportFileName(year, ext, now = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `FlightSync-Light-${year}-${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}.${ext}`;
}
