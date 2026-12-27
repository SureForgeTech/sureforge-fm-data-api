import {
  lockedStaffFields,
  validateStaffValues,
  type IntakeDefinition,
  type IntakeValidationError
} from './intake';
import type { StaffDashboardRow } from './staff-dashboard';
import {
  addDays,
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

/** The first day of the current month in UTC, for a caller that names no month. */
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

/** One move as the calendar asked for it: the days it showed, and the direction. */
export interface StaffCalendarMove {
  start: string;
  /** Inclusive last day as shown; equal to `start` when the record has no end date. */
  end: string;
  days: 1 | -1;
}

export type StaffCalendarMovePlan =
  | { status: 'ok'; fieldData: Record<string, string | number> }
  | { status: 'conflict' }
  | { status: 'invalid'; errors: Array<Pick<IntakeValidationError, 'message'> & { fieldId?: string }> };

/** Read a move out of an untrusted request. */
export function parseStaffCalendarMove(input: Readonly<Record<string, unknown>>): StaffCalendarMove | undefined {
  const { start, end, days } = input;
  if (typeof start !== 'string' || !isIsoDay(start) || typeof end !== 'string' || !isIsoDay(end)) return undefined;
  return days === 1 || days === -1 ? { start, end, days } : undefined;
}

/**
 * Decide what moving one event writes. The stored dates must still be the ones the calendar showed:
 * otherwise someone moved the event in the meantime and this move is a conflict. Only the start and
 * the end field come back, so no other value of the record can be changed or shortened by a move.
 */
export function planStaffCalendarMove(
  definition: IntakeDefinition,
  stored: Readonly<Record<string, unknown>>,
  move: StaffCalendarMove,
  now: Date | null = new Date()
): StaffCalendarMovePlan {
  const config = definition.staffCalendar;
  const start = config && definition.fields.find((field) => field.id === config.startFieldId);
  const end = config?.endFieldId ? definition.fields.find((field) => field.id === config.endFieldId) : undefined;
  if (!config || start?.kind !== 'date' || (config.endFieldId && (end?.kind !== 'date' || end.id === start.id))) {
    return { status: 'invalid', errors: [{ message: 'This form has no staff calendar.' }] };
  }
  const storedStart = String(stored[start.fmFieldName] ?? '');
  const storedEnd = end ? String(stored[end.fmFieldName] ?? '') : '';
  if (storedStart !== move.start || (storedEnd || storedStart) !== move.end) return { status: 'conflict' };
  const next: Record<string, string> = { [start.id]: addDays(storedStart, move.days) };
  if (end && storedEnd) next[end.id] = addDays(storedEnd, move.days);
  if (Object.values(next).some((day) => !isIsoDay(day))) {
    return { status: 'invalid', errors: [{ message: 'This event cannot be moved further.' }] };
  }
  const checked = validateStaffValues(definition, next, now);
  if (checked.errors.length) return { status: 'invalid', errors: checked.errors };
  const locked = lockedStaffFields(definition, stored, checked.fieldData);
  if (locked.length) {
    return {
      status: 'invalid',
      errors: locked.map((field) => ({ fieldId: field.id, message: `${field.label} is read-only for this record.` }))
    };
  }
  return { status: 'ok', fieldData: checked.fieldData };
}

/**
 * Build the month the calendar shows: the month of `monthAnchor`, or the current month without one.
 * The browser sends its own day, so the first month a person sees follows their clock.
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
      : currentMonthStart(options.today);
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
