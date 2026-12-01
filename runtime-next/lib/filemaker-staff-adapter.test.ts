import { describe, expect, it, vi } from 'vitest';
import {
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

    const result = await staffList('event-registration', fetchFn, env);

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
      expect((await staffList('event-registration', fetchFn, { FMWEB_BRIDGE_URL: url, FMWEB_BRIDGE_TOKEN: 't' })).status).toBe('rejected');
    }
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('maps refusals, conflicts and failures to outcomes the screens can show', async () => {
    expect((await staffList('x', stubFetch(403, { error: 'no' }), env)).status).toBe('rejected');
    expect((await staffList('x', stubFetch(500, { error: 'oh no' }), env)).status).toBe('uncertain');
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

  it('renders the CSV over the form labels and mapped fields', () => {
    expect(staffCsvHeader(fields)).toBe('Record ID,Name,"Note, with comma"');
    const record: StaffRecord = { recordId: '9', values: { Name: 'Ada "L"', Notes: 'line\nbreak' } };
    expect(staffCsvRow(fields, record)).toBe('9,"Ada ""L""","line\nbreak"');
  });
});
