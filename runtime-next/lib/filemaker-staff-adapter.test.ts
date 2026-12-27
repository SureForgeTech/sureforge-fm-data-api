import { describe, expect, it, vi } from 'vitest';
import {
  staffCalendar,
  staffCsvHeader,
  staffCsvRow,
  staffEditRecord,
  staffGetRecord,
  staffList,
  type StaffRecord
} from './filemaker-staff-adapter';

const fields = [
  { label: 'Name', fmFieldName: 'Name' },
  { label: 'Note, with comma', fmFieldName: 'Notes' }
];

function stubFetch(status: number, body: unknown, seen: Array<{ url: string; body: string; headers: Headers }> = []) {
  return vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    seen.push({
      url: String(url),
      body: String(init?.body ?? ''),
      headers: new Headers(init?.headers as HeadersInit)
    });
    return new Response(JSON.stringify(body), { status });
  }) as unknown as typeof fetch;
}

const env = { FMWEB_BRIDGE_URL: 'http://127.0.0.1:3999/fm', FMWEB_BRIDGE_TOKEN: 'token-value' };

describe('the staff handoff to the bridge', () => {
  it('asks the bridge over the loopback token and keeps only the shaped record', async () => {
    const seen: Array<{ url: string; body: string; headers: Headers }> = [];
    const fetchFn = stubFetch(200, {
      status: 'ok',
      records: [
        { recordId: '12', modId: '4', values: { Name: 'Ada', Notes: 'x' } },
        { recordId: 'not-an-id', values: { Name: 'dropped' } },
        { recordId: '13', values: { Name: 'Grace', Extra: 'not mapped' } }
      ]
    }, seen);

    const result = await staffList('event-registration', false, fetchFn, env);

    expect(seen[0]!.url).toBe('http://127.0.0.1:3999/fm/staffList');
    expect(seen[0]!.headers.get('X-FM-Bridge-Token')).toBe('token-value');
    expect(JSON.parse(seen[0]!.body)).toEqual({ intakeId: 'event-registration' });
    expect(result).toEqual({
      status: 'ok',
      records: [
        { recordId: '12', modId: '4', values: { Name: 'Ada', Notes: 'x' } },
        { recordId: '13', values: { Name: 'Grace', Extra: 'not mapped' } }
      ]
    });
  });

  it('refuses a bridge URL that is not the extension loopback, before any request', async () => {
    const fetchFn = stubFetch(200, { status: 'ok', records: [] });
    for (const url of ['https://evil.example/fm', 'http://127.0.0.1:3999/other', 'http://example.com:3999/fm', '']) {
      expect((await staffList('event-registration', false, fetchFn, { FMWEB_BRIDGE_URL: url, FMWEB_BRIDGE_TOKEN: 't' })).status).toBe('rejected');
    }
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('maps refusals, conflicts and failures to outcomes the screens can show', async () => {
    expect((await staffList('x', false, stubFetch(403, { error: 'no' }), env)).status).toBe('rejected');
    expect((await staffList('x', false, stubFetch(500, { error: 'oh no' }), env)).status).toBe('uncertain');
    expect((await staffEditRecord('x', '1', '2', {}, stubFetch(200, { status: 'conflict' }), env)).status).toBe('conflict');
    const invalid = await staffEditRecord('x', '1', '2', {}, stubFetch(200, {
      status: 'invalid', errors: [{ fieldId: 'name', message: 'This field is required.' }]
    }), env);
    expect(invalid).toEqual({ status: 'invalid', errors: [{ fieldId: 'name', message: 'This field is required.' }] });
    // A write whose outcome cannot be established is uncertain, never silently retried.
    expect((await staffEditRecord('x', '1', '2', {}, stubFetch(200, 'not json'), env)).status).toBe('uncertain');
  });

  it('carries the version with an edit and the record id with a read', async () => {
    const seen: Array<{ url: string; body: string; headers: Headers }> = [];
    await staffGetRecord('form-a', '42', stubFetch(200, { status: 'ok', record: { recordId: '42', values: {} } }, seen), env);
    expect(JSON.parse(seen[0]!.body)).toEqual({ intakeId: 'form-a', recordId: '42' });
    expect(seen[0]!.url.endsWith('/staffGetRecord')).toBe(true);
    await staffEditRecord('form-a', '42', '7', { name: 'Ada' }, stubFetch(200, { status: 'ok', modId: '8' }, seen), env);
    expect(JSON.parse(seen[1]!.body)).toEqual({ intakeId: 'form-a', recordId: '42', modId: '7', values: { name: 'Ada' } });
    expect(seen[1]!.url.endsWith('/staffEditRecord')).toBe(true);
  });

  it('asks for full values when the caller wants them and keeps a truncation flag', async () => {
    const seen: Array<{ url: string; body: string; headers: Headers }> = [];
    const long = 'x'.repeat(9500);
    const fetchFn = stubFetch(200, {
      status: 'ok', truncated: true, foundCount: 4312,
      records: [{ recordId: '1', values: { Name: long } }]
    }, seen);
    const result = await staffList('event-registration', true, fetchFn, env);

    expect(JSON.parse(seen[0]!.body)).toEqual({ intakeId: 'event-registration', full: true });
    expect(result).toEqual({ status: 'ok', truncated: true, foundCount: 4312, records: [{ recordId: '1', values: { Name: long } }] });
    // A value within the form contract's maximum is never cut on the way through.
    expect((result as { records: Array<{ values: Record<string, string> }> }).records[0]!.values.Name).toHaveLength(9500);
  });

  it('carries a whole export across the handoff', async () => {
    // The fail-before case of the review: the handoff once sliced replies at 500 records, so
    // the preview export silently served 500 of 4312 rows with no note at all.
    const rows = Array.from({ length: 4312 }, (_, index) => ({ recordId: String(index + 1), values: { Name: 'x' } }));
    const fetchFn = stubFetch(200, { status: 'ok', records: rows, foundCount: 4312 });
    const result = await staffList('event-registration', true, fetchFn, env);
    expect((result as { records: unknown[] }).records).toHaveLength(4312);
    expect((result as { foundCount?: number }).foundCount).toBe(4312);
    expect((result as { truncated?: boolean }).truncated).toBeUndefined();
  });

  it('carries whole lists only up to the export ceiling', async () => {
    // The handoff's bound is the export ceiling - not some smaller number a future edit could
    // quietly choose.
    const rows = Array.from({ length: 12000 }, (_, index) => ({ recordId: String(index + 1), values: {} }));
    const fetchFn = stubFetch(200, { status: 'ok', records: rows, foundCount: 12000, truncated: true });
    const result = await staffList('event-registration', true, fetchFn, env);
    expect((result as { records: unknown[] }).records).toHaveLength(10000);
    expect((result as { truncated?: boolean }).truncated).toBe(true);
  });

  it('reports an oversized reply as too large, its own outcome', async () => {
    // The fail-before case: the size failure used to share one message with "not available",
    // leaving the user to guess which it was.
    const rows = Array.from({ length: 1200 }, (_, index) => ({ recordId: String(index + 1), values: { Note: 'x'.repeat(10000) } }));
    const fetchFn = stubFetch(200, { status: 'ok', records: rows, foundCount: 1200 });
    const result = await staffList('event-registration', true, fetchFn, env);
    expect(result).toEqual({ status: 'too-large' });
  });

  it('reads any other failure as uncertain, never as too large', async () => {
    // The fail-before case for the size outcome's own boundary: only a reply past the byte
    // bound is "too large". A refused connection cannot claim the export is too big - that
    // would send the user hunting for a size problem that is not there.
    const fetchFn = vi.fn(async () => { throw new Error('a timeout'); }) as unknown as typeof fetch;
    const result = await staffList('event-registration', true, fetchFn, env);
    expect(result).toEqual({ status: 'uncertain' });
  });

  it('carries a busy list within the reply bound', async () => {
    // 200 submissions of a 20-field form with long notes is the shape that broke the first
    // bound: the list is a summary, and the summary must fit.
    const rows = Array.from({ length: 200 }, (_, index) => ({
      recordId: String(index + 1),
      modId: '1',
      values: Object.fromEntries(Array.from({ length: 20 }, (__, field) => [`f${field}`, 'x'.repeat(1024)]))
    }));
    const fetchFn = stubFetch(200, { status: 'ok', records: rows });
    const result = await staffList('event-registration', false, fetchFn, env);
    expect(result.status).toBe('ok');
    expect((result as { records: unknown[] }).records).toHaveLength(200);
  });

  it('defuses a cell a spreadsheet would read as a formula', () => {
    // A submission, or anything else that writes the bound layout, must not be able to run a
    // formula in the staff member's spreadsheet when the list is exported.
    for (const formula of ['=1+1', "=cmd|'/c calc'!A1", '+1+1', '-1+1', '@SUM(1)', '\t=1+1', '\r=1+1']) {
      const cell = staffCsvRow([{ fmFieldName: 'Name' }], { recordId: '9', values: { Name: formula } }).slice('9,'.length);
      // The cell carries the apostrophe guard first, whether or not quoting wrapped it.
      expect(cell.replace(/^"/, '').startsWith("'"), formula).toBe(true);
      expect(cell).toContain(formula.replace(/"/g, '""'));
    }
    // An ordinary value is untouched.
    expect(staffCsvRow([{ fmFieldName: 'Name' }], { recordId: '9', values: { Name: 'Ada' } })).toBe('9,Ada');
  });

  it('renders the CSV over the form labels and mapped fields', () => {
    expect(staffCsvHeader(fields)).toBe('Record ID,Name,"Note, with comma"');
    const record: StaffRecord = { recordId: '9', values: { Name: 'Ada "L"', Notes: 'line\nbreak' } };
    expect(staffCsvRow(fields, record)).toBe('9,"Ada ""L""","line\nbreak"');
  });
});

it('keeps related row values and record ids across the staff bridge', async () => {
  const related = { phones: [{ recordId: '168', values: { number: '555-0100' } }] };
  const fetchFn = stubFetch(200, { status: 'ok', record: { recordId: '42', values: {}, related } });
  expect(await staffGetRecord('event-registration', '42', fetchFn, env)).toEqual({ status: 'ok', record: { recordId: '42', values: {}, related } });
});

describe('the staff calendar handoff to the bridge', () => {
  it('carries a bounded calendar reply and rejects malformed calendar shapes', async () => {
    const seen: Array<{ url: string; body: string; headers: Headers }> = [];
    const calendar = {
      month: { start: '2026-12-01', end: '2026-12-31', days: 31 },
      events: [
        { recordId: '2', label: 'Year end', start: '2026-12-30', end: '2027-01-02', clippedStart: false, clippedEnd: true }
      ],
      skipped: 1,
      outsideRange: 1
    };
    const result = await staffCalendar(
      'projects',
      { monthAnchor: '2026-12-18' },
      stubFetch(200, { status: 'ok', calendar }, seen),
      env
    );
    expect(seen[0]!.url).toBe('http://127.0.0.1:3999/fm/staffCalendar');
    expect(JSON.parse(seen[0]!.body)).toEqual({ intakeId: 'projects', monthAnchor: '2026-12-18' });
    expect(result).toEqual({ status: 'ok', calendar });

    const badDay = await staffCalendar(
      'projects',
      {},
      stubFetch(200, { status: 'ok', calendar: { ...calendar, month: { ...calendar.month, end: '2026-12-32' } } }),
      env
    );
    expect(badDay.status).toBe('uncertain');
    const badEvent = await staffCalendar(
      'projects',
      {},
      stubFetch(200, { status: 'ok', calendar: { ...calendar, events: [{ ...calendar.events[0], recordId: 'not-an-id' }] } }),
      env
    );
    expect(badEvent.status).toBe('uncertain');
    const notObject = await staffCalendar('projects', {}, stubFetch(200, { status: 'ok', calendar: [] }), env);
    expect(notObject.status).toBe('uncertain');
  });
});
