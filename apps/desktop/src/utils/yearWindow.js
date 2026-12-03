// Year-end window. Last year stays editable until March 1 (local device time),
// then it is closed and archived. Month is 0-based: 2 = March.
export const ARCHIVE_MONTH = 2;

export function firstOpenYear(today) {
  return today.getMonth() < ARCHIVE_MONTH ? today.getFullYear() - 1 : today.getFullYear();
}

export function isClosedYear(year, today) {
  return Number(year) < firstOpenYear(today);
}
