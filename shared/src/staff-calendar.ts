import type { StaffDashboardRow } from './staff-dashboard';
import {
  compareRecordIds,
  daysFromCivil,
  isIsoDay,
  monthRange,
  type StaffTimelineRange
} from './staff-timeline';

/**
 * Staff month calendar over FileMaker Date fields (ISO YYYY-MM-DD). Every calculation uses integer
 * civil-day arithmetic, so an all-day event never shifts with the browser's or host's time zone.
 */

export interface StaffCalendarQuery {
  labelField: string;
  startField: string;
  /** Optional second Date field for multi-day events; omitted or blank means a one-day event. */
  endField?: string;
}

export interface StaffCalendarEvent {
  recordId: string;
  label: string;
  start: string;
  /** Inclusive last day of the event; equal to `start` for a one-day event. */
  end: string;
  /** True when the event began before the first day of the visible month. */
  clippedStart: boolean;
  /** True when the event ends after the last day of the visible month. */
  clippedEnd: boolean;
}

/**
 * The first day of the month the calendar is read in, in UTC. A calendar that is opened without a
 * month anchor and without a dated record opens on the current month, not on January 1970.
 */
function currentMonthStart(today?: string): string {
  if (today && isIsoDay(today)) return `${today.slice(0, 7)}-01`;
  return `${new Date().toISOString().slice(0, 7)}-01`;
}

export interface StaffCalendarResult {
  /** First through last civil day of the visible month. */
  month: StaffTimelineRange;
  /** Events overlapping the visible month, ordered by start, end and numeric record ID. */
  events: StaffCalendarEvent[];
  /** Records excluded for a missing, invalid or inverted date. */
  skipped: number;
  /** Valid events that do not overlap the visible month. */
  outsideRange: number;
}

/**
 * Build the month the calendar shows. `monthAnchor` is the day the caller asked for; without one
 * the month of the earliest dated record is shown, and without a dated record the month the
 * calendar is read in. `today` is that day and defaults to the current one (UTC).
 */
export function buildStaffCalendar(
  rows: readonly StaffDashboardRow[],
  query: StaffCalendarQuery,
  options: { monthAnchor?: string; today?: string } = {}
): StaffCalendarResult {
  const valid: Array<{
    recordId: string;
    label: string;
    start: string;
    end: string;
    startDay: number;
    endDay: number;
  }> = [];
  let skipped = 0;
  for (const row of rows) {
    const start = row.values[query.startField] ?? '';
    if (!isIsoDay(start)) {
      skipped += 1;
      continue;
    }
    let end = start;
    if (query.endField) {
      const rawEnd = row.values[query.endField] ?? '';
      if (rawEnd !== '') {
        if (!isIsoDay(rawEnd)) {
          skipped += 1;
          continue;
        }
        end = rawEnd;
      }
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
    options.monthAnchor && isIsoDay(options.monthAnchor)
      ? options.monthAnchor
      : (valid[0]?.start ?? currentMonthStart(options.today));
  const month = monthRange(anchor);
  const monthStart = daysFromCivil(month.start);
  const monthEnd = daysFromCivil(month.end);

  let outsideRange = 0;
  const events: StaffCalendarEvent[] = [];
  for (const item of valid) {
    if (item.startDay <= monthEnd && item.endDay >= monthStart) {
      events.push({
        recordId: item.recordId,
        label: item.label,
        start: item.start,
        end: item.end,
        clippedStart: item.startDay < monthStart,
        clippedEnd: item.endDay > monthEnd
      });
    } else {
      outsideRange += 1;
    }
  }
  return { month, events, skipped, outsideRange };
}
