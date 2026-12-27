import type { StaffDashboardRow } from './staff-dashboard';

/**
 * Read-only staff timeline over FileMaker Date fields (ISO YYYY-MM-DD). Every calculation uses
 * integer civil-day arithmetic, so a date never shifts with the browser's or host's time zone.
 */

export interface StaffTimelineQuery {
  labelField: string;
  startField: string;
  endField: string;
}

export interface StaffTimelineRange {
  start: string;
  end: string;
  days: number;
}

export interface StaffTimelineItem {
  recordId: string;
  label: string;
  start: string;
  end: string;
  inRange: boolean;
  /** Inclusive bar geometry within [range.start, range.end], in percent (0..100). */
  leftPercent: number;
  widthPercent: number;
  clippedStart: boolean;
  clippedEnd: boolean;
}

export interface StaffTimelineResult {
  scale: 'week' | 'month';
  range: StaffTimelineRange;
  items: StaffTimelineItem[];
  /** Records with a missing, invalid, or inverted start/end date. */
  skipped: number;
  /** Valid ranges that do not overlap the visible week or month. */
  outsideRange: number;
}

const ISO_DAY = /^(?!0000)\d{4}-\d{2}-\d{2}$/;

function pad(value: number, width: number): string {
  return String(value).padStart(width, '0');
}

function parts(iso: string): [number, number, number] {
  return [Number(iso.slice(0, 4)), Number(iso.slice(5, 7)), Number(iso.slice(8, 10))];
}

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function daysInMonth(year: number, month: number): number {
  const lengths = [31, isLeapYear(year) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return lengths[month - 1] ?? 0;
}

/** Whether a value is a real YYYY-MM-DD calendar day (matching the form's date rule). */
export function isIsoDay(value: string): boolean {
  if (!ISO_DAY.test(value)) return false;
  const [year, month, day] = parts(value);
  return month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth(year, month);
}

/** Days since 1970-01-01 by integer civil arithmetic (Howard Hinnant's algorithm). */
export function daysFromCivil(iso: string): number {
  const [year, month, day] = parts(iso);
  const y = month <= 2 ? year - 1 : year;
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const doy = Math.floor((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5) + day - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

/** The YYYY-MM-DD calendar day `days` after 1970-01-01 (negative values allowed). */
export function civilFromDays(days: number): string {
  const z = days + 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor(
    (doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365
  );
  const y = yoe + era * 400;
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const day = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const month = mp + (mp < 10 ? 3 : -9);
  const year = y + (month <= 2 ? 1 : 0);
  return `${pad(year, 4)}-${pad(month, 2)}-${pad(day, 2)}`;
}

export function addDays(iso: string, delta: number): string {
  return civilFromDays(daysFromCivil(iso) + delta);
}

/** FileMaker record IDs are decimal integers: order them numerically without float rounding. */
export function compareRecordIds(left: string, right: string): number {
  if (/^\d+$/.test(left) && /^\d+$/.test(right)) {
    const a = left.replace(/^0+(?=\d)/, '');
    const b = right.replace(/^0+(?=\d)/, '');
    return a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);
  }
  return left < right ? -1 : left > right ? 1 : 0;
}

/** Monday-start 7-day week containing `anchorIso`. */
export function weekRange(anchorIso: string): StaffTimelineRange {
  const day = daysFromCivil(anchorIso);
  // 1970-01-01 was a Thursday (index 3 with Monday = 0); normalize the modulo for pre-1970 days.
  const monday = day - (((day + 3) % 7) + 7) % 7;
  return { start: civilFromDays(monday), end: civilFromDays(monday + 6), days: 7 };
}

/** Calendar month containing `anchorIso`. */
export function monthRange(anchorIso: string): StaffTimelineRange {
  const [year, month] = parts(anchorIso);
  const days = daysInMonth(year, month);
  return {
    start: `${pad(year, 4)}-${pad(month, 2)}-01`,
    end: `${pad(year, 4)}-${pad(month, 2)}-${pad(days, 2)}`,
    days
  };
}

/**
 * Order valid spans by start, then end, then stable record ID, clip them to the visible week or
 * month, and count skipped (missing/invalid/inverted) and out-of-range records separately.
 */
export function buildStaffTimeline(
  rows: readonly StaffDashboardRow[],
  query: StaffTimelineQuery,
  options: { scale: 'week' | 'month'; anchorDay?: string }
): StaffTimelineResult {
  const valid: Array<{ recordId: string; label: string; start: string; end: string; startDay: number; endDay: number }> = [];
  let skipped = 0;
  for (const row of rows) {
    const start = row.values[query.startField] ?? '';
    const end = row.values[query.endField] ?? '';
    if (!isIsoDay(start) || !isIsoDay(end)) {
      skipped += 1;
      continue;
    }
    const startDay = daysFromCivil(start);
    const endDay = daysFromCivil(end);
    if (endDay < startDay) {
      skipped += 1;
      continue;
    }
    valid.push({
      recordId: row.recordId,
      label: row.values[query.labelField] ?? '',
      start,
      end,
      startDay,
      endDay
    });
  }
  valid.sort(
    (left, right) =>
      left.startDay - right.startDay ||
      left.endDay - right.endDay ||
      compareRecordIds(left.recordId, right.recordId)
  );

  const anchor =
    options.anchorDay && isIsoDay(options.anchorDay)
      ? options.anchorDay
      : (valid[0]?.start ?? '1970-01-01');
  const range = options.scale === 'week' ? weekRange(anchor) : monthRange(anchor);
  const rangeStart = daysFromCivil(range.start);
  const rangeEnd = daysFromCivil(range.end);

  let outsideRange = 0;
  const items: StaffTimelineItem[] = valid.map((item) => {
    const inRange = item.startDay <= rangeEnd && item.endDay >= rangeStart;
    if (!inRange) {
      outsideRange += 1;
      return {
        recordId: item.recordId,
        label: item.label,
        start: item.start,
        end: item.end,
        inRange: false,
        leftPercent: 0,
        widthPercent: 0,
        clippedStart: false,
        clippedEnd: false
      };
    }
    const visibleStart = Math.max(item.startDay, rangeStart);
    const visibleEnd = Math.min(item.endDay, rangeEnd);
    return {
      recordId: item.recordId,
      label: item.label,
      start: item.start,
      end: item.end,
      inRange: true,
      leftPercent: ((visibleStart - rangeStart) / range.days) * 100,
      widthPercent: ((visibleEnd - visibleStart + 1) / range.days) * 100,
      clippedStart: item.startDay < rangeStart,
      clippedEnd: item.endDay > rangeEnd
    };
  });

  return { scale: options.scale, range, items, skipped, outsideRange };
}
