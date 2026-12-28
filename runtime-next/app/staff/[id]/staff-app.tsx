'use client';

// fmweb-managed: runtime template v27. Preview session security; keep this file identical to the shipped template.
import type { IntakeRelatedRecords, StaffCalendarResult, StaffDashboardSummary, StaffTimelineResult } from '@fmweb/shared';
import { useEffect, useRef, useState } from 'react';
import { addDays, checkboxSelection, daysFromCivil, fieldReadOnly, intakeValueMatches } from '@fmweb/shared';
import { staffGridIncomplete, staffGridPage, STAFF_GRID_PAGE_SIZE, type StaffGridSort } from '../../../lib/staff-grid';

export interface StaffField {
  id: string;
  fmFieldName: string;
  label: string;
  kind: 'text' | 'email' | 'number' | 'date' | 'textarea' | 'select' | 'file';
  /** A file that is a signature: shown as a picture. */
  signature?: true;
  display?: 'dropdown' | 'radio' | 'checkbox';
  showWhen?: { fieldId: string; equals: string };
  /** Locked in the staff editor: always, or while another field equals a value. */
  readOnly?: 'always' | { fieldId: string; equals: string };
  required: boolean;
  maxLength: number;
  options: string[];
}

interface StaffRecordView {
  recordId: string;
  modId?: string;
  values: Record<string, string>;
  related?: IntakeRelatedRecords;
}

interface StaffRelatedGroup { id: string; label: string; fields: Array<{ id: string; label: string }> }

/** What the grid is looking at: the sort, the phrase and the page it is on. */
interface GridControls {
  sort: StaffGridSort | null;
  filter: string;
  page: number;
}

const FRESH_GRID: GridControls = { sort: null, filter: '', page: 1 };

interface StaffDashboardConfig {
  sumFieldId: string;
  groupFieldId: string;
  filterFieldId?: string;
  sumLabel: string;
  groupLabel: string;
  filterLabel?: string;
  filterMaxLength?: number;
}

interface StaffTimelineConfig {
  labelFieldId: string;
  startFieldId: string;
  endFieldId: string;
  labelLabel: string;
  startLabel: string;
  endLabel: string;
}

interface StaffCalendarConfig {
  labelFieldId: string;
  startFieldId: string;
  endFieldId?: string;
  labelLabel: string;
  startLabel: string;
  endLabel?: string;
}

type View =
  | { kind: 'signIn'; error?: string; notice?: string; codeSent?: boolean; codeUsedUp?: boolean; busy?: boolean }
  | { kind: 'list'; records: StaffRecordView[]; truncated?: boolean; foundCount?: number; error?: string; busy?: boolean; notice?: string }
  | { kind: 'board'; records: StaffRecordView[]; by: string; truncated?: boolean; foundCount?: number; error?: string; busy?: boolean; notice?: string }
  | { kind: 'grid'; records: StaffRecordView[]; sort: StaffGridSort | null; filter: string; page: number; truncated?: boolean; foundCount?: number; error?: string; busy?: boolean; notice?: string }
  | { kind: 'dashboard'; filter: string; summary?: StaffDashboardSummary; unavailable?: boolean; foundCount?: number; error?: string; busy?: boolean; notice?: string }
  | { kind: 'timeline'; anchorDay?: string; scale: 'week' | 'month'; timeline?: StaffTimelineResult; unavailable?: boolean; foundCount?: number; error?: string; busy?: boolean; notice?: string }
  | { kind: 'calendar'; monthAnchor?: string; calendar?: StaffCalendarResult; unavailable?: boolean; foundCount?: number; error?: string; busy?: boolean; notice?: string; moving?: string }
  | { kind: 'detail'; record: StaffRecordView; records: StaffRecordView[]; values: Record<string, string>; error?: string; busy?: boolean; notice?: string; readFailed?: boolean };

async function staffCall(intakeId: string, payload: Record<string, unknown>): Promise<Response> {
  return fetch(`/api/staff/${encodeURIComponent(intakeId)}`, {
    method: 'POST', cache: 'no-store', credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
  });
}

/**
 * How long a code is good for and how many wrong tries it allows: the same limits the server
 * keeps. The screen needs them because the server cannot say that a code is used up - its
 * answer is the same for every address, and a different one would tell a stranger which
 * addresses are staff accounts.
 */
const CODE_LIFETIME_MS = 10 * 60 * 1000;
const CODE_TRIES_ALLOWED = 5;

/**
 * The sign-in screen, with the code field kept. A wrong code, a request that is still running
 * and a request that never reached the server all leave the screen as it was: the code field
 * stays, so the code can be corrected and tried again. `null` clears a message, `undefined`
 * leaves it as it was.
 */
function signInScreen(previous: View, change: {
  error?: string | null;
  notice?: string | null;
  codeSent?: boolean;
  codeUsedUp?: boolean;
  busy?: boolean;
}): View {
  const was = previous.kind === 'signIn' ? previous : undefined;
  return {
    kind: 'signIn',
    codeSent: change.codeSent ?? was?.codeSent ?? false,
    codeUsedUp: change.codeUsedUp ?? was?.codeUsedUp ?? false,
    error: change.error === null ? undefined : (change.error ?? was?.error),
    notice: change.notice === null ? undefined : (change.notice ?? was?.notice),
    busy: change.busy ?? false
  };
}

export function StaffApp({ intakeId, title, emailSignIn }: { intakeId: string; title: string; emailSignIn?: boolean }): React.JSX.Element {
  const [related, setRelated] = useState<StaffRelatedGroup[]>([]);
  const [fields, setFields] = useState<StaffField[]>([]);
  // The grid is opt-in: it appears for a form whose published config selected columns, and only
  // for an account the server said may write.
  const [grid, setGrid] = useState<{ columns: string[] } | undefined>();
  const [dashboard, setDashboard] = useState<StaffDashboardConfig | undefined>();
  const [timeline, setTimeline] = useState<StaffTimelineConfig | undefined>();
  const [calendar, setCalendar] = useState<StaffCalendarConfig | undefined>();
  const [canEdit, setCanEdit] = useState(false);
  const [view, setView] = useState<View>({ kind: 'signIn', busy: false });
  // The wrong tries of the code on the screen, and the time it was asked for. The screen
  // keeps them because the server cannot say that a code is used up.
  const [codeTries, setCodeTries] = useState(0);
  const [codeAskedAt, setCodeAskedAt] = useState<number | undefined>(undefined);
  // Which read is the newest, and which screen is up when an answer arrives.
  const reads = useRef(0);
  const shown = useRef<View['kind']>('signIn');
  useEffect(() => { shown.current = view.kind; }, [view.kind]);
  const list = (view.kind === 'list' || view.kind === 'board' || view.kind === 'detail' || view.kind === 'grid') ? view.records : [];

  const loadList = async (into: 'list' | 'board' | 'grid' = 'list', by = '', controls: GridControls = FRESH_GRID): Promise<void> => {
    // One shape builder for the three views: the read is the same list for all of them, and the
    // grid keeps whatever sort, phrase and page it was already showing across a reload.
    const shaped = (patch: { records?: StaffRecordView[]; busy?: boolean; error?: string; truncated?: boolean; foundCount?: number }): View =>
      into === 'board' ? { kind: 'board', records: [], by, ...patch }
        : into === 'grid' ? { kind: 'grid', records: [], ...controls, ...patch }
          : { kind: 'list', records: [], ...patch };
    setView(shaped({ busy: true }));
    const response = await staffCall(intakeId, { action: 'list' }).catch(() => undefined);
    if (!response || response.status === 401) {
      setFields([]); setGrid(undefined); setDashboard(undefined); setTimeline(undefined); setCalendar(undefined); setCanEdit(false);
      setView({ kind: 'signIn', error: 'Staff sign-in is required.' });
      return;
    }
    const body = await response.json().catch(() => undefined) as { records?: StaffRecordView[]; truncated?: boolean; foundCount?: number; error?: string } | undefined;
    if (!response.ok || !body || !Array.isArray(body.records)) {
      const tooLarge = (body as { status?: string } | undefined)?.status === 'too-large';
      const error = tooLarge ? 'The submissions are too large to list at once.' : response.status === 403 && body?.error ? body.error : 'The submissions are not available right now.';
      setView(shaped({ error }));
      return;
    }
    setView(shaped({ records: body.records, truncated: body.truncated === true, foundCount: body.foundCount, busy: false }));
  };

  /**
   * Answers can arrive late. Only the newest read may fill its screen, and only while that screen
   * is still the one shown: a record opened in the meantime keeps what was typed into it.
   */
  const latest = (kind: View['kind']): ((next: View) => void) => {
    const read = ++reads.current;
    return (next) => setView((current) => read === reads.current && current.kind === kind ? next : current);
  };

  const loadDashboard = async (filter = ''): Promise<void> => {
    const show = latest('dashboard');
    setView({ kind: 'dashboard', filter, busy: true });
    const response = await staffCall(intakeId, {
      action: 'dashboard', ...(filter !== '' ? { filter } : {})
    }).catch(() => undefined);
    // No answer at all is not a sign-out: it stays an error on the screen that asked.
    if (response?.status === 401) {
      setFields([]); setGrid(undefined); setDashboard(undefined); setTimeline(undefined); setCalendar(undefined); setCanEdit(false);
      setView({ kind: 'signIn', error: 'Staff sign-in is required.' });
      return;
    }
    const body = await response?.json().catch(() => undefined) as {
      status?: string;
      summary?: StaffDashboardSummary;
      unavailable?: boolean;
      foundCount?: number;
      errors?: Array<{ message: string }>;
    } | undefined;
    if (response?.ok && body?.status === 'ok' && body.summary) {
      show({ kind: 'dashboard', filter, summary: body.summary });
    } else if (response?.ok && (body?.status === 'unavailable' || body?.unavailable === true)) {
      show({ kind: 'dashboard', filter, unavailable: true, ...(body.foundCount !== undefined ? { foundCount: body.foundCount } : {}) });
    } else if (response?.status === 422 && body?.errors?.length) {
      show({ kind: 'dashboard', filter, error: body.errors.map((item) => item.message).join(' ') });
    } else {
      show({ kind: 'dashboard', filter, error: 'The dashboard is not available right now.' });
    }
  };

  const loadTimeline = async (options: { anchorDay?: string; scale?: 'week' | 'month' } = {}): Promise<void> => {
    const scale = options.scale ?? 'month';
    const show = latest('timeline');
    setView({ kind: 'timeline', ...(options.anchorDay ? { anchorDay: options.anchorDay } : {}), scale, busy: true });
    const response = await staffCall(intakeId, {
      action: 'timeline',
      ...(options.anchorDay ? { anchorDay: options.anchorDay } : {}),
      scale
    }).catch(() => undefined);
    // No answer at all is not a sign-out: it stays an error on the screen that asked.
    if (response?.status === 401) {
      setFields([]); setGrid(undefined); setDashboard(undefined); setTimeline(undefined); setCalendar(undefined); setCanEdit(false);
      setView({ kind: 'signIn', error: 'Staff sign-in is required.' });
      return;
    }
    const body = await response?.json().catch(() => undefined) as {
      status?: string;
      timeline?: StaffTimelineResult;
      unavailable?: boolean;
      foundCount?: number;
      errors?: Array<{ message: string }>;
    } | undefined;
    const anchor = options.anchorDay ?? body?.timeline?.range.start;
    if (response?.ok && body?.status === 'ok' && body.timeline) {
      show({ kind: 'timeline', ...(anchor ? { anchorDay: anchor } : {}), scale, timeline: body.timeline });
    } else if (response?.ok && (body?.status === 'unavailable' || body?.unavailable === true)) {
      show({ kind: 'timeline', ...(anchor ? { anchorDay: anchor } : {}), scale, unavailable: true, ...(body.foundCount !== undefined ? { foundCount: body.foundCount } : {}) });
    } else if (response?.status === 422 && body?.errors?.length) {
      show({ kind: 'timeline', ...(anchor ? { anchorDay: anchor } : {}), scale, error: body.errors.map((item) => item.message).join(' ') });
    } else {
      show({ kind: 'timeline', ...(anchor ? { anchorDay: anchor } : {}), scale, error: 'The timeline is not available right now.' });
    }
  };

  const loadCalendar = async (monthAnchor?: string, notice?: string): Promise<void> => {
    const show = latest('calendar');
    setView({ kind: 'calendar', ...(monthAnchor ? { monthAnchor } : {}), busy: true });
    const response = await staffCall(intakeId, {
      action: 'calendar',
      ...(monthAnchor ? { monthAnchor } : {})
    }).catch(() => undefined);
    // No answer at all is not a sign-out: it stays an error on the screen that asked.
    if (response?.status === 401) {
      setFields([]); setGrid(undefined); setDashboard(undefined); setTimeline(undefined); setCalendar(undefined); setCanEdit(false);
      setView({ kind: 'signIn', error: 'Staff sign-in is required.' });
      return;
    }
    const body = await response?.json().catch(() => undefined) as {
      status?: string;
      calendar?: StaffCalendarResult;
      unavailable?: boolean;
      foundCount?: number;
      error?: string;
      errors?: Array<{ message: string }>;
    } | undefined;
    const anchor = body?.calendar?.month.start ?? monthAnchor;
    if (response?.ok && body?.status === 'ok' && body.calendar) {
      show({ kind: 'calendar', ...(anchor ? { monthAnchor: anchor } : {}), calendar: body.calendar, ...(notice ? { notice } : {}) });
    } else if (response?.ok && (body?.status === 'unavailable' || body?.unavailable === true)) {
      show({ kind: 'calendar', ...(anchor ? { monthAnchor: anchor } : {}), unavailable: true, ...(body.foundCount !== undefined ? { foundCount: body.foundCount } : {}) });
    } else if (response?.status === 422 && body?.errors?.length) {
      show({ kind: 'calendar', ...(anchor ? { monthAnchor: anchor } : {}), error: body.errors.map((item) => item.message).join(' ') });
    } else {
      show({ kind: 'calendar', ...(anchor ? { monthAnchor: anchor } : {}), error: body?.error ?? 'The calendar is not available right now.' });
    }
  };

  /**
   * Move one event by a day. The server gets the dates this calendar shows: it refuses the move
   * when the record no longer has them, and otherwise writes the two date fields and nothing else.
   */
  const moveEvent = async (recordId: string, days: 1 | -1): Promise<void> => {
    if (view.kind !== 'calendar' || !calendar) return;
    const anchor = view.monthAnchor;
    const target = view.calendar?.events.find((event) => event.recordId === recordId);
    if (!target) return;
    const fail = (error: string): void => {
      setView((current) => current.kind === 'calendar'
        ? { ...current, moving: undefined, error, notice: undefined } : current);
    };
    setView((current) => current.kind === 'calendar'
      ? { ...current, moving: recordId, error: undefined, notice: undefined } : current);
    const response = await staffCall(intakeId, {
      action: 'moveEvent', recordId, start: target.start, end: target.end, days
    }).catch(() => undefined);
    const body = response ? await response.json().catch(() => undefined) as
      { status?: string; modId?: string; error?: string; errors?: Array<{ message: string }> } | undefined : undefined;
    if (!response || (response.status === 409 && body?.status === 'uncertain')) {
      fail('The move could not be confirmed; reload the calendar to see whether it was saved before trying again.');
      return;
    }
    if (response.status === 403) {
      fail(body?.error ?? 'This account can read the calendar but not move events.');
      return;
    }
    if (response.status === 409 && body?.status === 'conflict') {
      fail('Someone changed this record since the calendar was loaded. Nothing was moved. Reload the calendar to see their version before moving it again.');
      return;
    }
    if (response?.ok && body?.status === 'ok') {
      // Someone who went on to another screen stays there.
      if (shown.current === 'calendar') await loadCalendar(anchor, 'Moved.');
      return;
    }
    const server = (body as { error?: string } | undefined)?.error;
    fail(body?.status === 'invalid' && body.errors?.length
      ? body.errors.map((error) => error.message).join(' ')
      : server ?? 'The move did not complete; the event stays where it was. Reload the calendar before trying again.');
  };

  const openRecord = async (record: StaffRecordView, from: StaffRecordView[] = list): Promise<void> => {
    // The list stays beside the record: this is a list-detail view, not a replacement.
    setView({ kind: 'detail', record, records: from, values: { ...record.values }, busy: true });
    const response = await staffCall(intakeId, { action: 'get', recordId: record.recordId }).catch(() => undefined);
    const body = response && response.ok ? await response.json().catch(() => undefined) as { record?: StaffRecordView } | undefined : undefined;
    const fresh = body?.record;
    if (!fresh) {
      // The list is a summary: opening the form on it would save the summary over the record.
      setView({ kind: 'detail', record, records: from, values: { ...record.values },
        error: 'The record could not be read; try again before changing it.', busy: false, readFailed: true });
      return;
    }
    setView({
      kind: 'detail', record: fresh, records: from,
      values: Object.fromEntries(fields.map((field) => [field.fmFieldName, fresh.values[field.fmFieldName] ?? ''])),
      busy: false
    });
  };

  /** Ask for a sign-in code. The answer is the same for every address, so the screen says
   *  the same thing either way. The code field stays on the screen while the request runs and
   *  after it fails: the address the person typed must not be lost because the answer takes
   *  a moment or never comes. */
  const requestCode = async (email: string): Promise<void> => {
    setView((previous) => signInScreen(previous, { busy: true }));
    const response = await staffCall(intakeId, { action: 'requestCode', email }).catch(() => undefined);
    if (response?.status === 429) {
      setView((previous) => signInScreen(previous, { error: 'Too many sign-in codes were asked for. Try again shortly.', busy: false }));
      return;
    }
    if (!response || !response.ok) {
      setView((previous) => signInScreen(previous, { error: 'The sign-in code could not be asked for. Try again shortly.', busy: false }));
      return;
    }
    const body = await response.json().catch(() => undefined) as { message?: string } | undefined;
    // A new code: the wrong tries of the older one are forgotten, as the server forgets them.
    setCodeTries(0);
    setCodeAskedAt(Date.now());
    setView((previous) => signInScreen(previous, {
      codeSent: true,
      codeUsedUp: false,
      error: null,
      notice: body?.message ?? 'If that address belongs to a staff account, a sign-in code is on its way.',
      busy: false
    }));
  };

  /** Sign in with a password or with a code: the answer that follows is the same. */
  const signInWith = async (payload: Record<string, unknown>): Promise<void> => {
    // The code field stays while the request runs and after it fails: a mistyped code must
    // not take the field away, so the code can be corrected and tried again.
    setView((previous) => signInScreen(previous, { busy: true }));
    const response = await staffCall(intakeId, payload).catch(() => undefined);
    if (response?.status === 503) {
      setView((previous) => signInScreen(previous, { error: 'Staff review is not enabled for this preview.', busy: false }));
      return;
    }
    if (response?.status === 429) {
      setView((previous) => signInScreen(previous, { error: 'Too many sign-in attempts. Try again shortly.', busy: false }));
      return;
    }
    if (response?.status === 403) {
      const body = await response.json().catch(() => undefined) as { error?: string } | undefined;
      setView((previous) => signInScreen(previous, { error: body?.error ?? 'This account does not have access to this staff view.', busy: false }));
      return;
    }
    if (!response) {
      // The server never answered: the request did not reach it. The code field stays, so the
      // code can be tried again when the connection is back.
      setView((previous) => signInScreen(previous, {
        error: payload.action === 'signIn'
          ? 'The sign-in could not reach the server. Try again.'
          : 'The sign-in code could not be checked. Try again.',
        busy: false
      }));
      return;
    }
    if (!response.ok) {
      const refused = await response.json().catch(() => undefined) as { error?: string } | undefined;
      if (payload.action === 'signInWithCode') {
        // A refused code is a wrong try. The screen counts them itself, because the server's
        // answer is the same for every address and cannot say that a code is used up.
        const tries = codeTries + 1;
        setCodeTries(tries);
        setView((previous) => signInScreen(previous, {
          error: refused?.error ?? 'That sign-in code is not accepted.',
          codeUsedUp: tries >= CODE_TRIES_ALLOWED
            || (codeAskedAt !== undefined && Date.now() - codeAskedAt >= CODE_LIFETIME_MS),
          busy: false
        }));
        return;
      }
      setView((previous) => signInScreen(previous, {
        error: refused?.error ?? 'That staff password is not accepted.',
        busy: false
      }));
      return;
    }
    const body = await response.json().catch(() => undefined) as
      { fields?: StaffField[]; related?: StaffRelatedGroup[]; grid?: { columns?: unknown }; dashboard?: Partial<StaffDashboardConfig>; timeline?: Partial<StaffTimelineConfig>; calendar?: Partial<StaffCalendarConfig>; canEdit?: unknown } | undefined;
    if (!Array.isArray(body?.fields)) {
      setView({ kind: 'signIn', error: 'The staff form could not be loaded. Try signing in again.' });
      return;
    }
    setFields(body.fields);setRelated(body.related ?? []);
    // The grid arrives with the fields: the author's columns and whether this account may write.
    const rawColumns: unknown = body.grid?.columns;
    const columns = Array.isArray(rawColumns) ? rawColumns.filter((column): column is string => typeof column === 'string') : [];
    setGrid(columns.length ? { columns } : undefined);
    const rawDashboard = body.dashboard;
    setDashboard(rawDashboard && typeof rawDashboard.sumLabel === 'string' && typeof rawDashboard.groupLabel === 'string'
      ? {
          sumFieldId: String(rawDashboard.sumFieldId ?? ''),
          groupFieldId: String(rawDashboard.groupFieldId ?? ''),
          ...(typeof rawDashboard.filterFieldId === 'string' ? { filterFieldId: rawDashboard.filterFieldId } : {}),
          sumLabel: rawDashboard.sumLabel,
          groupLabel: rawDashboard.groupLabel,
          ...(typeof rawDashboard.filterLabel === 'string' ? { filterLabel: rawDashboard.filterLabel } : {}),
          ...(typeof rawDashboard.filterMaxLength === 'number' ? { filterMaxLength: rawDashboard.filterMaxLength } : {})
        }
      : undefined);
    const rawTimeline = body.timeline;
    setTimeline(rawTimeline && typeof rawTimeline.labelLabel === 'string' && typeof rawTimeline.startLabel === 'string' && typeof rawTimeline.endLabel === 'string'
      ? {
          labelFieldId: String(rawTimeline.labelFieldId ?? ''),
          startFieldId: String(rawTimeline.startFieldId ?? ''),
          endFieldId: String(rawTimeline.endFieldId ?? ''),
          labelLabel: rawTimeline.labelLabel,
          startLabel: rawTimeline.startLabel,
          endLabel: rawTimeline.endLabel
        }
      : undefined);
    const rawCalendar = body.calendar;
    setCalendar(rawCalendar && typeof rawCalendar.labelLabel === 'string' && typeof rawCalendar.startLabel === 'string'
      ? {
          labelFieldId: String(rawCalendar.labelFieldId ?? ''),
          startFieldId: String(rawCalendar.startFieldId ?? ''),
          ...(typeof rawCalendar.endFieldId === 'string' ? { endFieldId: rawCalendar.endFieldId } : {}),
          labelLabel: rawCalendar.labelLabel,
          startLabel: rawCalendar.startLabel,
          ...(typeof rawCalendar.endLabel === 'string' ? { endLabel: rawCalendar.endLabel } : {})
        }
      : undefined);
    setCanEdit(body.canEdit === true);
    await loadList();
  };

  const signOut = async (): Promise<void> => {
    const done = await staffCall(intakeId, { action: 'signOut' }).then((response) => response?.ok === true).catch(() => false);
    setFields([]);
    setGrid(undefined); setDashboard(undefined); setTimeline(undefined); setCalendar(undefined); setCanEdit(false);
    // On a shared machine, a sign-out that never reached the server leaves the session alive:
    // say so instead of pretending.
    setView(done ? { kind: 'signIn' } : {
      kind: 'signIn', error: 'Sign-out could not reach the server; the session may still be open. Sign out again when the connection returns.'
    });
  };

  const save = async (record: StaffRecordView, values: Record<string, string>, stay: 'board' | 'detail' = 'detail'): Promise<void> => {
    const keep = list;
    const boardBy = view.kind === 'board' ? view.by : '';
    const failed = (error: string): void => {
      setView(stay === 'board'
        ? { kind: 'board', records: keep, by: boardBy, error }
        : { kind: 'detail', record, records: keep, values, error });
    };
    if (!record.modId) {
      failed('This record carries no version; re-open it before saving.');
      return;
    }
    setView(stay === 'board'
      ? { kind: 'board', records: keep, by: boardBy, busy: true }
      : { kind: 'detail', record, records: keep, values, busy: true });
    const response = await staffCall(intakeId, {
      action: 'edit', recordId: record.recordId, modId: record.modId,
      // A file is edited by replacing it, not by re-sending its reference.
      values: Object.fromEntries(fields.filter((field) => field.kind !== 'file').map((field) => [field.id, values[field.fmFieldName] ?? '']))
    }).catch(() => undefined);
    const body = response ? await response.json().catch(() => undefined) as
      { status?: string; modId?: string; errors?: Array<{ message: string }> } | undefined : undefined;
    if (response?.status === 409 && body?.status === 'conflict') {
      // A record changed underneath is refused rather than overwritten, wherever the write came from.
      failed('Someone changed this record since it was opened. Re-open it to see their version before saving again.');
      return;
    }
    if (response?.ok && body?.status === 'ok') {
      const moved = { ...record, modId: body.modId ?? record.modId, values };
      setView(stay === 'board'
        ? { kind: 'board', records: keep.map((item) => item.recordId === moved.recordId ? moved : item), by: boardBy, notice: 'Moved.', busy: false }
        : { kind: 'detail', record: moved, records: keep, values, notice: 'Saved.', busy: false });
      return;
    }
    const server = (body as { error?: string } | undefined)?.error;
    failed(body?.status === 'invalid' && body.errors?.length
      ? body.errors.map((error) => error.message).join(' ')
      : server ?? 'The save did not complete; re-open the record before trying again.');
  };

  /**
   * One grid cell travels alone: the field the cell names, the record's id and the version it
   * was read at - never the rest of the row. A stale version refuses the write and keeps the
   * typing in the cell, so the reader can reload underneath it and save again.
   */
  const saveCell = async (record: StaffRecordView, fieldId: string, value: string): Promise<boolean> => {
    const field = fields.find((candidate) => candidate.id === fieldId);
    if (!field) return false;
    if (!record.modId) {
      setView((current) => current.kind === 'grid'
        ? { ...current, error: 'This record carries no version; reload the grid before saving the cell.' } : current);
      return false;
    }
    setView((current) => current.kind === 'grid' ? { ...current, busy: true, error: undefined, notice: undefined } : current);
    const response = await staffCall(intakeId, {
      action: 'editCell', recordId: record.recordId, modId: record.modId, fieldId, value
    }).catch(() => undefined);
    const body = response ? await response.json().catch(() => undefined) as
      { status?: string; modId?: string; error?: string; errors?: Array<{ message: string }> } | undefined : undefined;
    if (response?.status === 409 && body?.status === 'conflict') {
      // The record moved underneath: the draft stays where it was typed, and the message says
      // how to see the other version before saving over it.
      setView((current) => current.kind === 'grid' ? {
        ...current, busy: false,
        error: 'Someone changed this record since this grid was loaded. Use Reload to see their version; your change stays in this cell until you save it again.'
      } : current);
      return false;
    }
    if (response?.ok && body?.status === 'ok') {
      setView((current) => current.kind === 'grid' ? {
        ...current, busy: false, error: undefined, notice: 'Saved.',
        records: current.records.map((item) => item.recordId === record.recordId
          ? { ...item, modId: body.modId ?? item.modId, values: { ...item.values, [field.fmFieldName]: value } }
          : item)
      } : current);
      return true;
    }
    const server = body?.error;
    const message = body?.status === 'invalid' && body.errors?.length
      ? body.errors.map((error) => error.message).join(' ')
      : server ?? 'The save did not complete; reload the grid to see whether it landed.';
    setView((current) => current.kind === 'grid' ? { ...current, busy: false, notice: undefined, error: message } : current);
    return false;
  };

  // Moving a card writes the grouping field through the same guarded save: the record's modId
  // travels with it, so a record changed underneath is refused rather than overwritten. The
  // list holds a summary - values cut at the list bound - so the move reads the record first:
  // writing the summary would cut whatever lies beyond it.
  const move = async (record: StaffRecordView, by: string, value: string): Promise<void> => {
    setView({ kind: 'board', records: list, by, busy: true });
    const response = await staffCall(intakeId, { action: 'get', recordId: record.recordId }).catch(() => undefined);
    const body = response?.ok ? await response.json().catch(() => undefined) as { record?: StaffRecordView } | undefined : undefined;
    const fresh = body?.record;
    if (!fresh) {
      setView({ kind: 'board', records: list, by, error: 'The record could not be read before the move; open it and try again.' });
      return;
    }
    void save(fresh, { ...fresh.values, [by]: value }, 'board');
  };

  const listTable = (onOpen: (record: StaffRecordView) => void, openLabel: string): React.JSX.Element =>
    <div className="portal-panel staff-table"><table role="table" style={{ width: '100%', borderCollapse: 'collapse' }}>
      <thead role="rowgroup"><tr role="row">
        <th role="columnheader" align="left">Record</th>
        {fields.map((field) => <th role="columnheader" key={field.id} align="left">{field.label}</th>)}
        <th role="columnheader" /></tr></thead>
      <tbody role="rowgroup">{list.map((record) => <tr role="row" key={record.recordId}>
        <td role="cell">{record.recordId}</td>
        {fields.map((field) => <td role="cell" key={field.id} data-label={field.label} data-kind={field.kind}>{field.kind === 'select' && field.display === 'checkbox'
          ? (record.values[field.fmFieldName] ?? '').split(/\r\n|\r|\n/).join(', ') : field.signature ? record.values[field.fmFieldName] ? 'Signed' : 'Not signed' : record.values[field.fmFieldName] ?? ''}</td>)}
        <td role="cell"><button type="button" onClick={() => void onOpen(record)}>{openLabel}</button></td>
      </tr>)}</tbody>
    </table></div>;

  // A field with listed choices makes the clearest columns.
  const boardField = fields.find((field) => field.kind === 'select' && field.display !== 'checkbox') ?? fields[0];

  return <section aria-label="Staff review">
    <header className="portal-header"><h1>{title} — staff review</h1></header>
    {view.kind === 'signIn'
      ? <SignInForm busy={view.busy} error={view.error} notice={view.notice} codeSent={view.codeSent} codeUsedUp={view.codeUsedUp}
          emailSignIn={emailSignIn} onSignIn={(password) => void signInWith({ action: 'signIn', password })}
          onRequestCode={(email) => void requestCode(email)}
          onSignInWithCode={(email, code) => void signInWith({ action: 'signInWithCode', email, code })} />
      : <>
        <div className="portal-panel staff-toolbar">
          <a href={`/api/staff/${encodeURIComponent(intakeId)}`} download>Export CSV</a>
          {view.kind !== 'board' && view.kind !== 'grid' && view.kind !== 'dashboard' && view.kind !== 'timeline' && view.kind !== 'calendar' ? <button type="button" onClick={() => void loadList('board', boardField?.fmFieldName ?? '')}>Status board</button> : null}
          {view.kind === 'list' && grid ? <button type="button" onClick={() => void loadList('grid')}>Grid</button> : null}
          {view.kind !== 'dashboard' && dashboard ? <button type="button" onClick={() => void loadDashboard()}>Dashboard</button> : null}
          {view.kind !== 'timeline' && timeline ? <button type="button" onClick={() => void loadTimeline()}>Timeline</button> : null}
          {view.kind !== 'calendar' && calendar ? <button type="button" onClick={() => void loadCalendar(localDay())}>Calendar</button> : null}
          {view.kind === 'board' || view.kind === 'grid' || view.kind === 'dashboard' || view.kind === 'timeline' || view.kind === 'calendar' ? <button type="button" onClick={() => void loadList()}>List</button> : null}
          <button type="button" onClick={() => void signOut()}>Sign out</button>
        </div>
        {view.error ? <p role="alert">{view.error}</p> : undefined}
        {view.notice ? <p role="status">{view.notice}</p> : undefined}
        {view.kind === 'timeline'
          ? timeline ? <TimelineView config={timeline} view={view} onNavigate={(options) => void loadTimeline(options)} onOpen={(recordId) => {
              const record = list.find((candidate) => candidate.recordId === recordId) ?? { recordId, values: {} };
              void openRecord(record, list);
            }} /> : null
          : view.kind === 'calendar'
          ? calendar ? <CalendarView config={calendar} view={view} canEdit={canEdit} onNavigate={(monthAnchor) => void loadCalendar(monthAnchor)} onMove={(recordId, days) => void moveEvent(recordId, days)} onOpen={(recordId) => {
              const record = list.find((candidate) => candidate.recordId === recordId) ?? { recordId, values: {} };
              void openRecord(record, list);
            }} /> : null
          : view.kind === 'dashboard'
          ? dashboard ? <DashboardView config={dashboard} view={view} onApply={(filter) => void loadDashboard(filter)} /> : null
          : view.kind === 'board'
          ? <BoardView
            records={view.records}
            by={view.by}
            fields={fields}
            onChoose={(by) => void loadList('board', by)}
            onOpen={(record) => void openRecord(record, view.records)}
            onMove={move}
          />
          : view.kind === 'grid'
            ? <StaffGrid
              view={view}
              columns={grid?.columns ?? []}
              fields={fields}
              canEdit={canEdit}
              fallback={listTable((record) => void openRecord(record, view.records), 'Open')}
              onControls={(patch) => setView({ ...view, ...patch })}
              onSaveCell={saveCell}
              onReload={() => void loadList('grid', '', { sort: view.sort, filter: view.filter, page: view.page })}
            />
            : view.kind === 'list'
            ? <>
              {view.truncated ? <p role="status">This list shows the newest {view.records.length}{view.foundCount !== undefined ? ` of ${view.foundCount}` : ''} submissions. The CSV export says exactly what it carries.</p> : null}
              {view.records.length === 0 ? <p>No submissions yet.</p> : listTable((record) => void openRecord(record, view.records), 'Open')}
            </>
            : <div className="staff-beside">
              <div className="staff-beside-list">{listTable((record) => void openRecord(record, view.records), 'Open beside')}</div>
              <div className="staff-beside-record" key={view.record.recordId} ref={showRecord} role="region" aria-label={`Record ${view.record.recordId}`} tabIndex={-1}>
                {view.readFailed ? <div className="portal-actions">
                  <button type="button" onClick={() => void openRecord(view.record, view.records)}>Retry opening this record</button>
                  <button type="button" onClick={() => void loadList()}>Back to the list</button>
                </div>
                : <DetailForm
                  canEdit={canEdit}
                  signatureLink={(fieldId) => `/api/staff/${encodeURIComponent(intakeId)}/signature?record=${encodeURIComponent(view.record.recordId)}&field=${encodeURIComponent(fieldId)}`}
                  fields={fields}
                  values={view.values}
                  storedValues={view.record.values}
                  busy={view.busy}
                  onChange={(name, value) => setView({ ...view, values: { ...view.values, [name]: value } })}
                  onBack={() => void loadList()}
                  onSave={(values) => void save(view.record, values)}
                />}
                {related.length ? <p>Staff can view related rows but cannot edit them yet.</p> : null}
                {related.map((group) => <section key={group.id} aria-label={group.label}>
                  <h3>{group.label}</h3>
                  {(view.record.related?.[group.id] ?? []).map((row) => <div key={row.recordId}>
                    <p>Row {row.recordId}</p>
                    <dl>{group.fields.map((field) => <div key={field.id}><dt>{field.label}</dt><dd style={{ whiteSpace: 'pre-wrap' }}>{row.values[field.id] ?? ''}</dd></div>)}</dl>
                  </div>)}
                </section>)}
              </div>
            </div>}
      </>}
  </section>;
}

/** A record opened from far down the list appears in view, with the keyboard on it. */
function showRecord(record: HTMLElement | null): void {
  record?.focus({ preventScroll: true });
  record?.scrollIntoView?.({ block: 'nearest' });
}

/**
 * The staff timeline: read-only clipped spans on a week or month scale plus a chronological list
 * carrying the full dates. Horizontal scroll keeps bars usable on a phone; editing stays in the
 * existing record detail and there are no drag interactions.
 */
function TimelineView({ config, view, onNavigate, onOpen }: {
  config: StaffTimelineConfig;
  view: Extract<View, { kind: 'timeline' }>;
  onNavigate: (options: { anchorDay?: string; scale?: 'week' | 'month' }) => void;
  onOpen: (recordId: string) => void;
}): React.JSX.Element {
  const timeline = view.timeline;
  const range = timeline?.range;
  const visibleItems = timeline?.items.filter((item) => item.inRange) ?? [];
  return <section className="fmweb-staff-timeline" aria-label="Staff timeline" style={{ minWidth: 0 }}>
    <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 12 }}>
      <button type="button" aria-pressed={view.scale === 'week'} onClick={() => onNavigate({ ...(view.anchorDay ? { anchorDay: view.anchorDay } : {}), scale: 'week' })}>Week</button>
      <button type="button" aria-pressed={view.scale === 'month'} onClick={() => onNavigate({ ...(view.anchorDay ? { anchorDay: view.anchorDay } : {}), scale: 'month' })}>Month</button>
      {range ? <>
        <button type="button" disabled={view.busy} onClick={() => onNavigate({ anchorDay: addDays(range.start, -1), scale: view.scale })}>Previous range</button>
        <button type="button" disabled={view.busy} onClick={() => onNavigate({ anchorDay: addDays(range.end, 1), scale: view.scale })}>Next range</button>
        <span>{range.start} – {range.end}</span>
      </> : null}
    </div>
    {view.busy ? <p role="status">Loading timeline…</p> : null}
    {view.unavailable ? <p role="alert">
      This timeline is unavailable because the complete record set could not be read
      {view.foundCount !== undefined ? ` (${view.foundCount} records)` : ''}. Use Export CSV to review every record instead of a partial timeline.
    </p> : null}
    {timeline ? <>
      {timeline.skipped > 0 ? <p role="status">
        {timeline.skipped} {timeline.skipped === 1 ? 'record was' : 'records were'} skipped (missing, invalid or reversed dates).
      </p> : null}
      {timeline.outsideRange > 0 ? <p role="status">
        {timeline.outsideRange} {timeline.outsideRange === 1 ? 'record is' : 'records are'} outside this range.
      </p> : null}
      {visibleItems.length === 0 ? <p>No dated records overlap {range?.start} – {range?.end}.</p> : <>
        <div role="region" aria-label="Timeline chart" tabIndex={0} style={{ overflowX: 'auto', maxWidth: '100%', }} className="portal-panel staff-chart">
          <div style={{ minWidth: 560, position: 'relative' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, marginBottom: 6 }}>
              <span>{range!.start}</span><span>{range!.end}</span>
            </div>
            {visibleItems.map((item) => <div key={item.recordId} style={{ position: 'relative', height: 30, marginBottom: 4, background: 'rgba(33, 94, 166, 0.08)', borderRadius: 4 }}>
              <button
                type="button"
                data-timeline-bar=""
                aria-label={`${item.label || item.recordId}: ${item.start} to ${item.end}${item.clippedStart ? ' (starts before this range)' : ''}${item.clippedEnd ? ' (ends after this range)' : ''}`}
                onClick={() => onOpen(item.recordId)}
                style={{
                  position: 'absolute',
                  left: `${item.leftPercent}%`,
                  width: `${item.widthPercent}%`,
                  top: 3,
                  bottom: 3,
                  overflow: 'hidden',
                  whiteSpace: 'nowrap',
                  textOverflow: 'ellipsis',
                  background: 'var(--portal-action)',
                  color: '#fff',
                  border: 'none',
                  borderRadius: 4,
                  padding: '0 6px',
                  textAlign: 'left',
                  cursor: 'pointer'
                }}
              >
                {item.clippedStart ? '◀ ' : ''}{item.label || item.recordId}{item.clippedEnd ? ' ▶' : ''}
              </button>
            </div>)}
          </div>
        </div>
        <div className="portal-panel staff-table"><table>
          <thead><tr><th>{config.labelLabel}</th><th>{config.startLabel}</th><th>{config.endLabel}</th><th /></tr></thead>
          <tbody>{visibleItems.map((item) => <tr key={item.recordId}>
            <td>{item.label || item.recordId}{item.clippedStart ? ' (starts earlier)' : ''}{item.clippedEnd ? ' (ends later)' : ''}</td>
            <td>{item.start}</td>
            <td>{item.end}</td>
            <td><button type="button" onClick={() => onOpen(item.recordId)}>Open</button></td>
          </tr>)}</tbody>
        </table></div>
      </>}
    </> : null}
  </section>;
}

/** Today by the clock of the person looking at the screen, as YYYY-MM-DD. */
function localDay(): string {
  const now = new Date();
  return [String(now.getFullYear()).padStart(4, '0'), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')].join('-');
}

/** Monday-first weekday index (0..6) for an ISO civil day; 1970-01-01 was a Thursday. */
function weekdayMondayFirst(iso: string): number {
  return (((daysFromCivil(iso) + 3) % 7) + 7) % 7;
}

/**
 * The staff month calendar: a month grid and a linear list built from the same server-computed
 * events, plus a keyboard-accessible one-day move that the server checks and writes.
 * All placement uses civil-day arithmetic, so date-only events never shift with the time zone.
 */
function CalendarView({ config, view, canEdit, onNavigate, onMove, onOpen }: {
  config: StaffCalendarConfig;
  view: Extract<View, { kind: 'calendar' }>;
  canEdit: boolean;
  onNavigate: (monthAnchor: string) => void;
  onMove: (recordId: string, days: 1 | -1) => void;
  onOpen: (recordId: string) => void;
}): React.JSX.Element {
  const calendar = view.calendar;
  const month = calendar?.month;
  const range = month ? `${month.start} – ${month.end}` : '';
  const cells: Array<{ date: string; events: StaffCalendarResult['events'] }> = [];
  if (month && calendar) {
    const byDay = new Map<string, StaffCalendarResult['events']>();
    for (const event of calendar.events) {
      const start = event.clippedStart ? month.start : event.start;
      const end = event.clippedEnd ? month.end : event.end;
      const span = daysFromCivil(end) - daysFromCivil(start);
      for (let offset = 0; offset <= span; offset += 1) {
        const date = addDays(start, offset);
        const bucket = byDay.get(date);
        if (bucket) bucket.push(event);
        else byDay.set(date, [event]);
      }
    }
    for (let index = 0; index < month.days; index += 1) {
      const date = addDays(month.start, index);
      cells.push({ date, events: byDay.get(date) ?? [] });
    }
  }
  const weeks: Array<Array<{ date: string; events: StaffCalendarResult['events'] } | undefined>> = [];
  if (cells.length) {
    const leading = month ? weekdayMondayFirst(month.start) : 0;
    let week: Array<{ date: string; events: StaffCalendarResult['events'] } | undefined> =
      Array.from({ length: leading }, () => undefined);
    for (const cell of cells) {
      week.push(cell);
      if (week.length === 7) { weeks.push(week); week = []; }
    }
    if (week.length) {
      while (week.length < 7) week.push(undefined);
      weeks.push(week);
    }
  }
  return <section className="fmweb-staff-calendar" aria-label="Staff calendar" style={{ minWidth: 0 }}>
    <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 12 }}>
      <button type="button" disabled={view.busy || view.moving !== undefined} onClick={() => onNavigate(localDay())}>This month</button>
      <button type="button" disabled={view.busy || view.moving !== undefined} onClick={() => onNavigate(view.monthAnchor ?? localDay())}>Reload</button>
      {month ? <>
        <button type="button" disabled={view.busy || view.moving !== undefined} onClick={() => onNavigate(addDays(month.start, -1))}>Previous month</button>
        <button type="button" disabled={view.busy || view.moving !== undefined} onClick={() => onNavigate(addDays(month.end, 1))}>Next month</button>
        <span>{range}</span>
      </> : null}
    </div>
    {view.busy ? <p role="status">Loading calendar…</p> : null}
    {view.unavailable ? <p role="alert">
      This calendar is unavailable because the complete record set could not be read
      {view.foundCount !== undefined ? ` (${view.foundCount} records)` : ''}. Use Export CSV to review every record instead of a partial calendar.
    </p> : null}
    {calendar ? <>
      {calendar.skipped > 0 ? <p role="status">
        {calendar.skipped} {calendar.skipped === 1 ? 'record was' : 'records were'} skipped (missing, invalid or reversed dates).
      </p> : null}
      {calendar.outsideRange > 0 ? <p role="status">
        {calendar.outsideRange} {calendar.outsideRange === 1 ? 'event is' : 'events are'} outside this month.
      </p> : null}
      <div role="region" aria-label="Calendar month" tabIndex={0} style={{ overflowX: 'auto', maxWidth: '100%' }} className="portal-panel staff-chart">
        <table className="fmweb-staff-calendar-grid" aria-label={`Month calendar ${range}`} style={{ width: '100%', minWidth: 560, borderCollapse: 'collapse', tableLayout: 'fixed' }}>
          <thead><tr>{['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((day) => <th key={day} scope="col" align="left">{day}</th>)}</tr></thead>
          <tbody>{weeks.map((week, weekIndex) => <tr key={weekIndex}>
            {week.map((cell, dayIndex) => cell
              ? <td key={cell.date} data-calendar-day={cell.date} style={{ verticalAlign: 'top', border: '1px solid rgba(0,0,0,0.08)', padding: 4 }}>
                  <span>{Number(cell.date.slice(8, 10))}</span>
                  {cell.events.map((event) => <button
                    key={event.recordId}
                    type="button"
                    data-calendar-event={event.recordId}
                    disabled={view.moving !== undefined}
                    aria-label={`${event.label || event.recordId}: ${event.start} to ${event.end}`}
                    onClick={() => onOpen(event.recordId)}
                    style={{ display: 'block', width: '100%', textAlign: 'left', marginTop: 2, background: 'var(--portal-action)', color: '#fff', border: 'none', borderRadius: 3, padding: '2px 4px', overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}
                  >{event.label || event.recordId}</button>)}
                </td>
              : <td key={`blank-${weekIndex}-${dayIndex}`} aria-hidden="true" style={{ border: '1px solid rgba(0,0,0,0.04)' }} />)}
          </tr>)}</tbody>
        </table>
      </div>
      <div className="portal-panel staff-table">
        <table aria-label={`Calendar list ${range}`}>
          <thead><tr>
            <th align="left">{config.labelLabel}</th>
            <th align="left">{config.startLabel}</th>
            {config.endFieldId ? <th align="left">{config.endLabel ?? 'End'}</th> : null}
            <th />
          </tr></thead>
          <tbody>{calendar.events.length === 0
            ? <tr><td colSpan={config.endFieldId ? 4 : 3}>No dated records overlap {range}.</td></tr>
            : calendar.events.map((event) => <tr key={event.recordId}>
                <td>{event.label || event.recordId}{event.clippedStart ? ' (starts earlier)' : ''}{event.clippedEnd ? ' (ends later)' : ''}</td>
                <td>{event.start}</td>
                {config.endFieldId ? <td>{event.end}</td> : null}
                <td>
                  <button type="button" disabled={view.moving !== undefined} onClick={() => onOpen(event.recordId)}>Open</button>
                  {canEdit ? <>
                    {' '}<button type="button" disabled={view.busy || view.moving !== undefined} aria-label={`Move ${event.label || event.recordId} one day earlier`} onClick={() => onMove(event.recordId, -1)}>Move earlier</button>
                    {' '}<button type="button" disabled={view.busy || view.moving !== undefined} aria-label={`Move ${event.label || event.recordId} one day later`} onClick={() => onMove(event.recordId, 1)}>Move later</button>
                  </> : null}
                </td>
              </tr>)}
          </tbody>
        </table>
      </div>
      {!canEdit ? <p>This account can read the calendar but not move events.</p> : null}
      {view.moving ? <p role="status">Moving event…</p> : null}
    </> : null}
  </section>;
}

/**
 * The staff dashboard: server-computed count, sum and group bars with a table carrying the same
 * figures. No record rows reach the browser, and no chart dependency is needed.
 */
function DashboardView({ config, view, onApply }: {
  config: StaffDashboardConfig;
  view: Extract<View, { kind: 'dashboard' }>;
  onApply: (filter: string) => void;
}): React.JSX.Element {
  const [draft, setDraft] = useState(view.filter);
  const summary = view.summary;
  const maxCount = Math.max(1, ...(summary?.groups.map((group) => group.count) ?? [1]));
  return <section className="fmweb-staff-dashboard" aria-label="Staff dashboard" style={{ maxWidth: 760 }}>
    {config.filterFieldId && config.filterLabel ? <form
      style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 16, flexWrap: 'wrap' }}
      onSubmit={(event) => { event.preventDefault(); onApply(draft); }}
    >
      <label htmlFor="dashboard-filter">{config.filterLabel} equals</label>
      <input
        id="dashboard-filter"
        name="dashboard-filter"
        value={draft}
        maxLength={config.filterMaxLength}
        onChange={(event) => setDraft(event.target.value)}
      />
      <button type="submit" disabled={view.busy}>Apply filter</button>
      {view.filter !== '' ? <button type="button" disabled={view.busy} onClick={() => { setDraft(''); onApply(''); }}>Clear</button> : null}
    </form> : null}
    {view.busy ? <p role="status">Loading dashboard…</p> : null}
    {view.unavailable ? <p role="alert">
      This dashboard is unavailable because the complete record set could not be read
      {view.foundCount !== undefined ? ` (${view.foundCount} records)` : ''}. Refine the published layout or use Export CSV to review every record.
    </p> : null}
    {summary ? <>
      <p className="staff-total">
        <strong>{summary.matched}</strong> {summary.matched === 1 ? 'record' : 'records'} · Total {config.sumLabel}: <strong>{summary.total}</strong>
      </p>
      {summary.missingAmounts > 0 ? <p role="status">
        {summary.missingAmounts} {summary.missingAmounts === 1 ? 'record has' : 'records have'} a blank {config.sumLabel} (counted as missing, not zero).
      </p> : null}
      {summary.invalidAmounts > 0 ? <p role="alert">
        {summary.invalidAmounts} {summary.invalidAmounts === 1 ? 'record has' : 'records have'} a value in {config.sumLabel} that is not a finite number; {summary.invalidAmounts === 1 ? 'it is' : 'they are'} left out of the sum.
      </p> : null}
      {summary.groups.length === 0 ? <p>No records match this filter.</p> : <>
        <div aria-hidden="true" style={{ display: 'grid', gap: 6, margin: '12px 0 20px' }}>
          {summary.groups.map((group) => <div key={group.key ?? '\0blank'} style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <span style={{ flex: '0 0 160px', overflowWrap: 'anywhere' }}>{group.label}</span>
            <div style={{ flex: 1, background: 'rgba(33, 94, 166, 0.12)', borderRadius: 4 }}>
              <div data-bar="" style={{ width: `${(group.count / maxCount) * 100}%`, minWidth: 2, height: 18, background: 'var(--portal-action)', borderRadius: 4 }} />
            </div>
            <span style={{ flex: '0 0 48px', textAlign: 'right' }}>{group.count}</span>
          </div>)}
        </div>
        <div className="portal-panel staff-table"><table>
          <thead><tr><th>{config.groupLabel}</th><th>Records</th><th>Total {config.sumLabel}</th></tr></thead>
          <tbody>{summary.groups.map((group) => <tr key={group.key ?? '\0blank'}>
            <td>{group.label}</td><td>{group.count}</td><td>{group.total}</td>
          </tr>)}</tbody>
        </table></div>
      </>}
    </> : null}
  </section>;
}

/** The board: the same list, grouped by one field, with each card movable to another column. */
function BoardView({ records, by, fields, onChoose, onOpen, onMove }: {
  records: StaffRecordView[];
  by: string;
  fields: StaffField[];
  onChoose: (by: string) => void;
  onOpen: (record: StaffRecordView) => void;
  onMove: (record: StaffRecordView, by: string, value: string) => void;
}): React.JSX.Element {
  const grouped = fields.find((field) => field.fmFieldName === by);
  const listed = grouped?.kind === 'select' && grouped.display !== 'checkbox' ? grouped.options : [];
  // Listed choices keep their order and stay visible when empty, so a card can move into them.
  const columns = [...new Set([...listed, ...records.map((record) => String(record.values[by] ?? ''))])];
  return <>
    <label className="staff-choice">Group by
      <select value={by} onChange={(event) => onChoose(event.target.value)}>
        {fields.map((field) => <option key={field.id} value={field.fmFieldName}>{field.label}</option>)}
      </select>
    </label>
    <div className="staff-board">
      {columns.map((column) => <div key={column} className="staff-column">
        <h2>{column || '(empty)'}</h2>
        {records.filter((record) => String(record.values[by] ?? '') === column).map((record) => <div key={record.recordId}
          className="portal-panel staff-card">
          <p>{fields.filter((field) => field.fmFieldName !== by).slice(0, 2).map((field) => String(record.values[field.fmFieldName] ?? '')).filter(Boolean).join(' · ') || record.recordId}</p>
          <button type="button" onClick={() => onOpen(record)}>Open</button>{' '}
          <label className="staff-choice">Move to
            <select value={column} onChange={(event) => onMove(record, by, event.target.value)}>
              {columns.map((target) => <option key={target} value={target}>{target || '(empty)'}</option>)}
            </select>
          </label>
        </div>)}
      </div>)}
    </div>
  </>;
}

/**
 * The grid: the staff list as a spreadsheet, for the one published layout that opted in.
 * Sorting and filtering run over every record the read returned, and only then is one page
 * sliced out, so a row beyond the first page is still findable. A cell the form does not map as
 * an editable text or number input - a calculation the form never maps, a column outside the
 * author's selection, or a view-only account's screen - is text, never an input.
 */
function StaffGrid({ view, columns, fields, canEdit, fallback, onControls, onSaveCell, onReload }: {
  view: Extract<View, { kind: 'grid' }>;
  columns: string[];
  fields: StaffField[];
  canEdit: boolean;
  /** The list beside the grid: the narrow-screen fallback and the way into a record. */
  fallback: React.JSX.Element;
  onControls: (patch: Partial<GridControls>) => void;
  onSaveCell: (record: StaffRecordView, fieldId: string, value: string) => Promise<boolean>;
  onReload: () => void;
}): React.JSX.Element {
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const fieldFor = (column: string): StaffField | undefined => fields.find((field) => field.fmFieldName === column);
  const editable = (column: string): StaffField | undefined => {
    const field = fieldFor(column);
    return canEdit && field && (field.kind === 'text' || field.kind === 'number') ? field : undefined;
  };
  const numericColumns = columns.filter((column) => fieldFor(column)?.kind === 'number');
  const paged = staffGridPage(view.records, {
    columns, numericColumns, sort: view.sort, filter: view.filter, page: view.page, pageSize: STAFF_GRID_PAGE_SIZE
  });
  const incomplete = staffGridIncomplete(view.records.length, view.foundCount, view.truncated);
  const nextSort = (column: string): StaffGridSort | null =>
    !view.sort || view.sort.column !== column ? { column, direction: 'asc' }
      : view.sort.direction === 'asc' ? { column, direction: 'desc' } : null;
  const drop = (key: string): void => setDrafts((current) => {
    if (!(key in current)) return current;
    const next = { ...current };
    delete next[key];
    return next;
  });
  /** Enter saves the cell on its own; Escape puts the stored value back. */
  const commit = async (record: StaffRecordView, field: StaffField, key: string): Promise<void> => {
    if (view.busy) return;
    const stored = record.values[field.fmFieldName] ?? '';
    const draft = drafts[key];
    if (draft === undefined || draft === stored) return;
    const saved = await onSaveCell(record, field.id, draft);
    if (!saved) return;
    // A value typed while the write was in flight is not the one that was written: keep it.
    setDrafts((current) => {
      if (current[key] !== draft) return current;
      const next = { ...current };
      delete next[key];
      return next;
    });
  };

  return <>
    {/* The gap is stated first, so nothing below can read as "every record". */}
    {incomplete ? <p role="status">{view.foundCount !== undefined
      ? `This grid holds the newest ${view.records.length} of ${view.foundCount} records. Sorting and filtering cover the ${view.records.length} it holds.`
      : `This read stopped at ${view.records.length} records, so the grid may not hold them all. Sorting and filtering cover the ${view.records.length} it holds.`}</p> : null}
    <div style={{ display: 'flex', gap: 12, alignItems: 'center', marginBottom: 12, flexWrap: 'wrap' }}>
      <label>Filter rows
        <input value={view.filter} onChange={(event) => onControls({ filter: event.target.value, page: 1 })} />
      </label>
      <span>{paged.total} record{paged.total === 1 ? '' : 's'}</span>
      <button type="button" disabled={paged.page <= 1} onClick={() => onControls({ page: paged.page - 1 })}>Previous</button>
      <span>Page {paged.page} of {paged.pageCount}</span>
      <button type="button" disabled={paged.page >= paged.pageCount} onClick={() => onControls({ page: paged.page + 1 })}>Next</button>
      <button type="button" onClick={onReload}>Reload</button>
    </div>
    {canEdit
      ? <p>Tab to a cell, type, Enter saves it, Escape cancels the draft. One cell at a time.</p>
      : <p>This account can read the grid but not change it.</p>}
    <div className="fmweb-staff-grid portal-panel staff-table">
      <table style={{ width: '100%', borderCollapse: 'collapse' }}>
        <thead><tr>
          <th scope="col" align="left">Record</th>
          {columns.map((column) => {
            const active = view.sort?.column === column;
            return <th key={column} scope="col" align="left"
              aria-sort={active ? (view.sort?.direction === 'asc' ? 'ascending' : 'descending') : 'none'}>
              <button type="button" onClick={() => onControls({ sort: nextSort(column) })}>
                {fieldFor(column)?.label ?? column}{active ? (view.sort?.direction === 'asc' ? ' ▲' : ' ▼') : ''}
              </button>
            </th>;
          })}
        </tr></thead>
        <tbody>{paged.rows.map((record) => <tr key={record.recordId}>
          <td>{record.recordId}</td>
          {columns.map((column) => {
            const stored = record.values[column] ?? '';
            // The list response is capped at 1,024 characters per cell. Editing a list value
            // at the cap could erase text that only the record-detail request can read.
            const atListLimit = stored.length >= 1024;
            const candidate = editable(column);
            const rule = candidate?.readOnly;
            const controller = rule && rule !== 'always' ? fields.find((item) => item.id === rule.fieldId) : undefined;
            const locked = candidate && fieldReadOnly(candidate, controller, controller ? record.values[controller.fmFieldName] : undefined);
            const field = atListLimit || locked ? undefined : candidate;
            if (!field) return <td key={column} data-readonly="true"
              title={atListLimit ? 'Open this record from the list to edit the full value.' : canEdit ? 'Read only: this column is not an editable field of the form.' : 'A view-only account changes nothing.'}>
              {record.values[column] ?? ''}</td>;
            const key = `${record.recordId}|${field.id}`;
            const draft = drafts[key];
            const changed = draft !== undefined && draft !== stored;
            return <td key={column} style={{ padding: 0 }}>
              {/* The cell keeps the text a person typed so the field's rules decide at the
                  server: a number input would turn a typo into an empty value and clear the
                  cell without anyone asking. */}
              <input type="text"
                inputMode={field.kind === 'number' ? 'decimal' : undefined}
                aria-label={`${field.label} — row ${record.recordId}`}
                value={draft ?? stored}
                maxLength={field.maxLength}
                style={{ width: '100%', boxSizing: 'border-box', border: 'none', padding: '6px 8px', background: changed ? '#fff7d6' : 'transparent' }}
                onChange={(event) => setDrafts((current) => ({ ...current, [key]: event.target.value }))}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') { event.preventDefault(); drop(key); }
                  else if (event.key === 'Enter') { event.preventDefault(); void commit(record, field, key); }
                }} />
            </td>;
          })}
        </tr>)}</tbody>
      </table>
    </div>
    {/* The list stays the fallback where the screen is too narrow for the grid. */}
    <div className="fmweb-staff-grid-narrow">
      <p role="status">This screen is too narrow for the grid. The list shows the same records.</p>
      {fallback}
    </div>
  </>;
}

function SignInForm({ busy, error, notice, codeSent, codeUsedUp, emailSignIn, onSignIn, onRequestCode, onSignInWithCode }: {
  busy?: boolean;
  error?: string;
  notice?: string;
  codeSent?: boolean;
  codeUsedUp?: boolean;
  emailSignIn?: boolean;
  onSignIn: (password: string) => void;
  onRequestCode: (email: string) => void;
  onSignInWithCode: (email: string, code: string) => void;
}): React.JSX.Element {
  const [password, setPassword] = useState('');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  return <form className="portal-panel staff-form staff-sign-in" onSubmit={(event) => { event.preventDefault(); onSignIn(password); }}>
    <p>Sign in to review the submissions.</p>
    {error ? <p role="alert">{error}</p> : undefined}
    {notice ? <p role="status">{notice}</p> : undefined}
    <label>Staff password
      <input type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="current-password" />
    </label>
    <button type="submit" disabled={busy || password.length === 0}>Sign in</button>
    {emailSignIn ? <>
      <label>Email address
        <input type="email" value={email} onChange={(event) => setEmail(event.target.value)} autoComplete="email" />
      </label>
      <button type="button" disabled={busy || email.length === 0} onClick={() => onRequestCode(email)}>Send me a code</button>
      {codeSent ? <>
        <label>Sign-in code
          <input type="text" inputMode="numeric" value={code} onChange={(event) => setCode(event.target.value)} autoComplete="one-time-code" />
        </label>
        <button type="button" disabled={busy || code.length === 0} onClick={() => onSignInWithCode(email, code)}>Sign in with the code</button>
        {/* A code that cannot be used any more needs a new one. The server cannot say so - its
            answer is the same for every address - so the screen says it itself, and the new
            code is always one button away. */}
        {codeUsedUp ? <p role="status">This code can no longer be used. Send a new code.</p> : undefined}
        <button type="button" disabled={busy || email.length === 0} onClick={() => onRequestCode(email)}>Send a new code</button>
      </> : undefined}
    </> : undefined}
  </form>;
}

function DetailForm({ canEdit, signatureLink, fields, values, storedValues, busy, onChange, onBack, onSave }: {
  canEdit: boolean;
  fields: StaffField[];
  values: Record<string, string>;
  storedValues: Record<string, string>;
  signatureLink: (fieldId: string) => string;
  busy?: boolean;
  onChange: (name: string, value: string) => void;
  onBack: () => void;
  onSave: (values: Record<string, string>) => void;
}): React.JSX.Element {
  const visibleFields = fields.filter((field) => {
    const rule = field.showWhen;
    if (!rule) return true;
    const controller = fields.find((candidate) => candidate.id === rule.fieldId);
    return intakeValueMatches(controller, controller ? values[controller.fmFieldName] : undefined, rule.equals);
  });
  // The same rule the server enforces: locked in this state means not editable. A disabled
  // control keeps its value here because the values come from state, not from the form.
  const locked = (field: StaffField): boolean => {
    if (!canEdit) return true;
    const rule = field.readOnly;
    const controller = rule && rule !== 'always' ? fields.find((candidate) => candidate.id === rule.fieldId) : undefined;
    return [storedValues, values].some((state) =>
      fieldReadOnly(field, controller, controller ? state[controller.fmFieldName] : undefined));
  };
  // An account that may only read can still move into a long answer to scroll or copy it, so its
  // text boxes are read-only and not disabled. Choices have no such state and stay disabled.
  return <form className="portal-panel staff-form" onSubmit={(event) => { event.preventDefault(); onSave(values); }}>
    <button type="button" onClick={onBack}>Back to the list</button>
    {visibleFields.map((field) => field.kind === 'select' && (field.display === 'radio' || field.display === 'checkbox')
      ? <fieldset key={field.id} role={field.display === 'radio' ? 'radiogroup' : undefined} aria-labelledby={`choice-${field.id}-label`}>
        <legend id={`choice-${field.id}-label`}>{field.label}{field.required ? ' (required)' : ''}{canEdit && locked(field) ? ' (read-only)' : ''}</legend>
        {Array.from(new Set([...field.options, ...(field.display === 'checkbox' ? (values[field.fmFieldName] ?? '').split(/\r\n|\r|\n/).filter(Boolean)
          : [values[field.fmFieldName] ?? '', ...(field.required ? [] : [''])].filter((item) => item !== '' || !field.required))])).map((option) => {
          const value = values[field.fmFieldName] ?? '';
          const selected = value.split(/\r\n|\r|\n/).filter(Boolean);
          return <label key={option}><input type={field.display === 'checkbox' ? 'checkbox' : 'radio'}
            name={`choice-${field.id}`} value={option} disabled={locked(field)} checked={field.display === 'checkbox' ? selected.includes(option) : value === option}
            onChange={(event) => onChange(field.fmFieldName, field.display === 'checkbox'
              ? checkboxSelection(value, event.target.checked ? [...selected, option] : selected.filter((item) => item !== option)).replace(/\r\n|\n/g, '\r')
              : option)} />{option === '' ? '(empty)' : option}</label>;
        })}
      </fieldset>
      : field.signature ? <StaffSignature key={signatureLink(field.id)} label={field.label} link={storedValues[field.fmFieldName] ? signatureLink(field.id) : undefined} />
      : <p key={field.id}>
      <label>{field.label}{field.required ? ' *' : ''}{canEdit && locked(field) ? ' (read-only)' : ''}
        {field.kind === 'file'
          ? <input readOnly value={values[field.fmFieldName] ?? ''} />
          : field.kind === 'textarea'
          ? <textarea value={values[field.fmFieldName] ?? ''} maxLength={field.maxLength} readOnly={!canEdit} disabled={canEdit && locked(field)}
            onChange={(event) => onChange(field.fmFieldName, event.target.value)} />
          : field.kind === 'select'
            ? <select value={values[field.fmFieldName] ?? ''} disabled={locked(field)} onChange={(event) => onChange(field.fmFieldName, event.target.value)}>
              <option value="">—</option>
              {field.options.map((option) => <option key={option} value={option}>{option}</option>)}
            </select>
            : <input
              type={field.kind === 'email' ? 'email' : field.kind === 'number' ? 'number' : field.kind === 'date' ? 'date' : 'text'}
              value={values[field.fmFieldName] ?? ''} maxLength={field.maxLength} readOnly={!canEdit} disabled={canEdit && locked(field)}
              onChange={(event) => onChange(field.fmFieldName, event.target.value)} />}
      </label>
    </p>)}
    {canEdit ? <button type="submit" disabled={busy}>Save</button> : <p>You can read this record but not change it.</p>}
  </form>;
}

function StaffSignature({ label, link }: { label: string; link?: string }): React.JSX.Element {
  const [failed, setFailed] = useState(false);
  return <figure className="staff-signature">
    <figcaption>{label}</figcaption>
    {!link ? <p>Not signed.</p>
      : failed ? <p>The signature could not be shown here. Open the record in FileMaker to see it.</p>
      : <img src={link} alt={`Picture saved for ${label}`} onError={() => setFailed(true)} />}
  </figure>;
}
