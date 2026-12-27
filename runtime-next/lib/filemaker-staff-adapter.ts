// fmweb-managed: runtime template v27. Preview session security; keep this file identical to the shipped template.
import { isIsoDay, type IntakeField, type IntakeRelatedRecords, type StaffCalendarMove, type StaffCalendarResult, type StaffDashboardSummary, type StaffTimelineResult } from '@fmweb/shared';

export interface StaffRecord {
  recordId: string;
  modId?: string;
  values: Record<string, string>;
  related?: IntakeRelatedRecords;
}

const MAX_REPLY_BYTES = 8 * 1024 * 1024;

/** The reply crossed the transport bound: the export is too large to hand over at once. */
class ReplyTooLargeError extends Error {
  constructor() {
    super('Reply too large.');
  }
}
/** The handoff carries whole lists up to the export ceiling; the byte bound above is the guard. */
const MAX_HANDOFF_RECORDS = 10000;

export type StaffHandoffResult =
  | { status: 'ok'; records: StaffRecord[]; truncated?: true; foundCount?: number }
  | { status: 'ok'; record: StaffRecord }
  | { status: 'ok'; summary: StaffDashboardSummary }
  | { status: 'ok'; timeline: StaffTimelineResult }
  | { status: 'ok'; calendar: StaffCalendarResult }
  | { status: 'ok'; unavailable: true; foundCount?: number }
  | { status: 'ok'; modId?: string }
  | { status: 'invalid'; errors: Array<{ fieldId?: string; message: string }> }
  | { status: 'conflict' }
  | { status: 'rejected' }
  | { status: 'too-large' }
  | { status: 'uncertain' };

/**
 * Server-only handoff for the staff review screens. The extension binds the approved
 * profile, layout and mapped fields, and answers with values shaped by those fields only;
 * the browser sees neither the bridge token nor any field the form does not map.
 */
async function handoff(
  route: 'staffList' | 'staffGetRecord' | 'staffEditRecord' | 'staffEditCell' | 'staffDashboard' | 'staffTimeline' | 'staffCalendar' | 'staffMoveEvent',
  payload: Record<string, unknown>,
  fetchFn: typeof fetch = fetch,
  environment: Readonly<Record<string, string | undefined>> = process.env
): Promise<StaffHandoffResult> {
  let endpoint: URL;
  try {
    endpoint = new URL(environment.FMWEB_BRIDGE_URL ?? '');
    if (endpoint.protocol !== 'http:' || endpoint.hostname !== '127.0.0.1' || !endpoint.port
      || endpoint.username || endpoint.password || endpoint.search || endpoint.hash || endpoint.pathname !== '/fm') {
      return { status: 'rejected' };
    }
    // The bridge route is a protocol constant shared with the extension's bridge server.
    endpoint.pathname += `/${route}`;
  } catch {
    return { status: 'rejected' };
  }
  const token = environment.FMWEB_BRIDGE_TOKEN;
  if (!token || token.length > 4096) return { status: 'rejected' };
  try {
    const response = await fetchFn(endpoint.toString(), {
      method: 'POST', cache: 'no-store', redirect: 'error',
      headers: { 'Content-Type': 'application/json', 'Origin': 'http://127.0.0.1:3000', 'X-FM-Bridge-Token': token },
      body: JSON.stringify(payload), signal: AbortSignal.timeout(30000)
    });
    // These bridge refusals precede dispatch. Never expose its body or retry an uncertain write.
    if ([400, 401, 403, 404, 413, 415, 429].includes(response.status)) return { status: 'rejected' };
    if (response.status !== 200) return { status: 'uncertain' };
    const body = await boundedReply(response);
    if (!body || typeof body !== 'object' || Array.isArray(body)) return { status: 'uncertain' };
    const result = body as Record<string, unknown>;
    if (result.status === 'invalid') {
      return { status: 'invalid', errors: Array.isArray(result.errors) ? result.errors as Array<{ fieldId?: string; message: string }> : [] };
    }
    if (result.status === 'conflict') return { status: 'conflict' };
    if (result.status === 'rejected') return { status: 'rejected' };
    if (result.status === 'uncertain') return { status: 'uncertain' };
    if (result.status === 'ok') {
      if (result.summary !== undefined) {
        // A summary that fails its bounds is not an empty ok: say the read is uncertain so the
        // dashboard reports unavailable rather than answering ok with no figures.
        const summary =
          result.summary && typeof result.summary === 'object' && !Array.isArray(result.summary)
            ? sanitizeSummary(result.summary as Record<string, unknown>)
            : undefined;
        return summary ? { status: 'ok', summary } : { status: 'uncertain' };
      }
      if (result.timeline !== undefined) {
        const timeline =
          result.timeline && typeof result.timeline === 'object' && !Array.isArray(result.timeline)
            ? sanitizeTimeline(result.timeline as Record<string, unknown>)
            : undefined;
        return timeline ? { status: 'ok', timeline } : { status: 'uncertain' };
      }
      if (result.calendar !== undefined) {
        const calendar =
          result.calendar && typeof result.calendar === 'object' && !Array.isArray(result.calendar)
            ? sanitizeCalendar(result.calendar as Record<string, unknown>)
            : undefined;
        return calendar ? { status: 'ok', calendar } : { status: 'uncertain' };
      }
      return { status: 'ok', ...pick(result) } as StaffHandoffResult;
    }
  } catch (error) {
    // A reply past the transport bound is its own outcome: the user must be told the export is
    // too large, not left guessing whether the submissions exist.
    if (error instanceof ReplyTooLargeError) return { status: 'too-large' };
    /* A timeout or malformed reply cannot establish whether FileMaker committed a write. */
  }
  return { status: 'uncertain' };
}

function pick(result: Record<string, unknown>): Record<string, unknown> {
  if (Array.isArray(result.records)) {
    return {
      records: sanitizeRecords(result.records),
      ...(result.truncated === true ? { truncated: true } : {}),
      ...(typeof result.foundCount === 'number' ? { foundCount: result.foundCount } : {})
    };
  }
  if (result.record && typeof result.record === 'object') return { record: sanitizeRecord(result.record) };
  if (result.summary && typeof result.summary === 'object' && !Array.isArray(result.summary)) {
    const summary = sanitizeSummary(result.summary as Record<string, unknown>);
    return summary ? { summary } : {};
  }
  if (result.unavailable === true) {
    return { unavailable: true, ...(typeof result.foundCount === 'number' ? { foundCount: result.foundCount } : {}) };
  }
  return typeof result.modId === 'string' ? { modId: result.modId } : {};
}

/** Aggregates only: finite counts and sums, bounded group list, no record rows. */
function sanitizeSummary(value: Record<string, unknown>): StaffDashboardSummary | undefined {
  const count = (item: unknown): item is number => typeof item === 'number' && Number.isSafeInteger(item) && item >= 0;
  const amount = (item: unknown): item is number => typeof item === 'number' && Number.isFinite(item);
  if (!count(value.matched) || !amount(value.total) || !count(value.missingAmounts)
    || !count(value.invalidAmounts) || !Array.isArray(value.groups) || value.groups.length > 1000) return undefined;
  const groups: StaffDashboardSummary['groups'] = [];
  for (const entry of value.groups) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return undefined;
    const group = entry as Record<string, unknown>;
    if (!(group.key === null || (typeof group.key === 'string' && group.key.length <= 1024))
      || typeof group.label !== 'string' || group.label.length > 1100
      || !count(group.count) || !amount(group.total)) return undefined;
    groups.push({ key: group.key, label: group.label, count: group.count, total: group.total });
  }
  return {
    matched: value.matched,
    total: value.total,
    missingAmounts: value.missingAmounts,
    invalidAmounts: value.invalidAmounts,
    groups
  };
}

/** Keep ids, the version and text values; the extension shapes the field names before this. */
function sanitizeRecords(records: unknown[]): StaffRecord[] {
  const out: StaffRecord[] = [];
  for (const entry of records.slice(0, MAX_HANDOFF_RECORDS)) {
    const record = sanitizeRecord(entry);
    if (record) out.push(record);
  }
  return out;
}

function sanitizeRecord(entry: unknown, includeRelated = true): StaffRecord | undefined {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return undefined;
  const value = entry as Record<string, unknown>;
  if (typeof value.recordId !== 'string' || !/^\d{1,80}$/.test(value.recordId)) return undefined;
  const values: Record<string, string> = {};
  const raw = value.values && typeof value.values === 'object' && !Array.isArray(value.values)
    ? value.values as Record<string, unknown> : {};
  for (const [name, item] of Object.entries(raw)) {
    if (typeof item === 'string' && item.length <= 10000) values[name] = item;
    else if (typeof item === 'number' && Number.isFinite(item)) values[name] = String(item);
  }
  return {
    recordId: value.recordId,
    ...(typeof value.modId === 'string' && /^\d{1,80}$/.test(value.modId) ? { modId: value.modId } : {}),
    values,
    ...(includeRelated && value.related && typeof value.related === 'object' && !Array.isArray(value.related) ? { related: Object.fromEntries(Object.entries(value.related).slice(0, 5).map(([id, rows]) => [id, (Array.isArray(rows) ? rows : []).slice(0, MAX_HANDOFF_RECORDS).map((row: unknown) => sanitizeRecord(row, false)).filter((row): row is StaffRecord => row !== undefined)])) } : {})
  };
}

async function boundedReply(response: Response): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error('No reply.');
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > MAX_REPLY_BYTES) throw new ReplyTooLargeError();
      chunks.push(value);
    }
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as unknown;
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

export function staffList(intakeId: string, full = false, fetchFn?: typeof fetch, environment?: Readonly<Record<string, string | undefined>>): Promise<StaffHandoffResult> {
  return handoff('staffList', full ? { intakeId, full: true } : { intakeId }, fetchFn, environment);
}

export function staffGetRecord(intakeId: string, recordId: string, fetchFn?: typeof fetch, environment?: Readonly<Record<string, string | undefined>>): Promise<StaffHandoffResult> {
  return handoff('staffGetRecord', { intakeId, recordId }, fetchFn, environment);
}

export function staffEditRecord(intakeId: string, recordId: string, modId: string, values: unknown,
  fetchFn?: typeof fetch, environment?: Readonly<Record<string, string | undefined>>): Promise<StaffHandoffResult> {
  return handoff('staffEditRecord', { intakeId, recordId, modId, values }, fetchFn, environment);
}

/** Bounded, aggregate-only timeline reply: ISO days, safe counts, and percentages within 0..100. */
function sanitizeTimeline(value: Record<string, unknown>): StaffTimelineResult | undefined {
  const count = (item: unknown): item is number => typeof item === 'number' && Number.isSafeInteger(item) && item >= 0;
  const percent = (item: unknown): item is number => typeof item === 'number' && Number.isFinite(item) && item >= 0 && item <= 100;
  const range = value.range && typeof value.range === 'object' && !Array.isArray(value.range)
    ? value.range as Record<string, unknown> : undefined;
  if ((value.scale !== 'week' && value.scale !== 'month') || !range
    || typeof range.start !== 'string' || !isIsoDay(range.start)
    || typeof range.end !== 'string' || !isIsoDay(range.end)
    || !count(range.days) || range.days < 1 || range.days > 31
    || !count(value.skipped) || !count(value.outsideRange)
    || !Array.isArray(value.items) || value.items.length > MAX_HANDOFF_RECORDS) return undefined;
  const items: StaffTimelineResult['items'] = [];
  for (const entry of value.items) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return undefined;
    const item = entry as Record<string, unknown>;
    if (typeof item.recordId !== 'string' || !/^\d{1,80}$/.test(item.recordId)
      || typeof item.label !== 'string' || item.label.length > 10000
      || typeof item.start !== 'string' || !isIsoDay(item.start)
      || typeof item.end !== 'string' || !isIsoDay(item.end)
      || typeof item.inRange !== 'boolean'
      || !percent(item.leftPercent) || !percent(item.widthPercent)
      || typeof item.clippedStart !== 'boolean' || typeof item.clippedEnd !== 'boolean') return undefined;
    items.push({
      recordId: item.recordId,
      label: item.label,
      start: item.start,
      end: item.end,
      inRange: item.inRange,
      leftPercent: item.leftPercent,
      widthPercent: item.widthPercent,
      clippedStart: item.clippedStart,
      clippedEnd: item.clippedEnd
    });
  }
  return {
    scale: value.scale,
    range: { start: range.start, end: range.end, days: range.days },
    items,
    skipped: value.skipped,
    outsideRange: value.outsideRange
  };
}

/** The staff timeline: range and scale travel alone; clipped spans come back. */
export function staffTimeline(intakeId: string, options?: { anchorDay?: string; scale?: 'week' | 'month' },
  fetchFn?: typeof fetch, environment?: Readonly<Record<string, string | undefined>>): Promise<StaffHandoffResult> {
  return handoff('staffTimeline', { intakeId, ...options }, fetchFn, environment);
}

/** Bounded calendar reply: ISO days and safe counts only, never raw rows. */
function sanitizeCalendar(value: Record<string, unknown>): StaffCalendarResult | undefined {
  const count = (item: unknown): item is number => typeof item === 'number' && Number.isSafeInteger(item) && item >= 0;
  const month = value.month && typeof value.month === 'object' && !Array.isArray(value.month)
    ? value.month as Record<string, unknown> : undefined;
  if (!month
    || typeof month.start !== 'string' || !isIsoDay(month.start)
    || typeof month.end !== 'string' || !isIsoDay(month.end)
    || !count(month.days) || month.days < 1 || month.days > 31
    || !count(value.skipped) || !count(value.outsideRange)
    || !Array.isArray(value.events) || value.events.length > MAX_HANDOFF_RECORDS) return undefined;
  const events: StaffCalendarResult['events'] = [];
  for (const entry of value.events) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return undefined;
    const event = entry as Record<string, unknown>;
    if (typeof event.recordId !== 'string' || !/^\d{1,80}$/.test(event.recordId)
      || typeof event.label !== 'string' || event.label.length > 10000
      || typeof event.start !== 'string' || !isIsoDay(event.start)
      || typeof event.end !== 'string' || !isIsoDay(event.end)
      || typeof event.clippedStart !== 'boolean' || typeof event.clippedEnd !== 'boolean') return undefined;
    events.push({
      recordId: event.recordId,
      label: event.label,
      start: event.start,
      end: event.end,
      clippedStart: event.clippedStart,
      clippedEnd: event.clippedEnd
    });
  }
  return {
    month: { start: month.start, end: month.end, days: month.days },
    events,
    skipped: value.skipped,
    outsideRange: value.outsideRange
  };
}

/** The staff calendar: the month anchor travels alone; month events and counts come back. */
export function staffCalendar(intakeId: string, options?: { monthAnchor?: string },
  fetchFn?: typeof fetch, environment?: Readonly<Record<string, string | undefined>>): Promise<StaffHandoffResult> {
  return handoff('staffCalendar', { intakeId, ...options }, fetchFn, environment);
}

/** One calendar move: the days the calendar showed and the direction; the extension writes only the dates. */
export function staffMoveEvent(intakeId: string, recordId: string, move: StaffCalendarMove,
  fetchFn?: typeof fetch, environment?: Readonly<Record<string, string | undefined>>): Promise<StaffHandoffResult> {
  return handoff('staffMoveEvent', { intakeId, recordId, ...move }, fetchFn, environment);
}

/** One grid cell: the field the cell names and its value, with the record's id and version. */
export function staffEditCell(intakeId: string, recordId: string, modId: string, fieldId: string, value: string,
  fetchFn?: typeof fetch, environment?: Readonly<Record<string, string | undefined>>): Promise<StaffHandoffResult> {
  return handoff('staffEditCell', { intakeId, recordId, modId, fieldId, value }, fetchFn, environment);
}

/** The staff dashboard: the optional exact-match filter travels alone; aggregates come back. */
export function staffDashboard(intakeId: string, filter?: string,
  fetchFn?: typeof fetch, environment?: Readonly<Record<string, string | undefined>>): Promise<StaffHandoffResult> {
  return handoff('staffDashboard', filter === undefined ? { intakeId } : { intakeId, filter }, fetchFn, environment);
}

/** The header row of a staff CSV: the form's own labels over its mapped fields. */
export function staffCsvHeader(fields: ReadonlyArray<Pick<IntakeField, 'label'>>): string {
  return ['Record ID', ...fields.map((field) => field.label)].map(csvCell).join(',');
}

/** One CSV row per record, in the form's field order. */
export function staffCsvRow(fields: ReadonlyArray<Pick<IntakeField, 'fmFieldName'>>, record: StaffRecord): string {
  return [record.recordId, ...fields.map((field) => record.values[field.fmFieldName] ?? '')].map(csvCell).join(',');
}

function csvCell(value: string): string {
  // A cell that a spreadsheet would read as a formula is defused before quoting: the export is
  // opened in Excel and LibreOffice, where =cmd|... would otherwise run as the staff member.
  const defused = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(defused) ? `"${defused.replace(/"/g, '""')}"` : defused;
}
