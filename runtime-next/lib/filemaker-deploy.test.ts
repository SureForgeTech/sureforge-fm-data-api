import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import {
  createDeployIntakeAdapter,
  deployStaffEdit,
  deployStaffGet,
  deployStaffList,
  type DeployField,
  type DeployRecord
} from './filemaker-deploy';
import { resetDataApiSessions } from './filemaker-data-api';
import { IntakeSubmissionService } from './intake-submission';
import { eventRegistrationExample } from './registration-example';
import { deployPortalSource } from './portal-source';

const config = {
  endpoint: 'https://fm.example.invalid/fmi/data/vLatest',
  database: 'Events',
  username: 'portal-writer',
  password: 'pw'
};
const fields: DeployField[] = [{ fmFieldName: ' Full Name ' }, { fmFieldName: 'Email Address' }];

/** Answers the sign-in with a token and everything else with the given data response. */
function stubFetch(status: number, body: unknown, seen: Array<{ url: string; body?: string }> = []) {
  return vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const target = String(url);
    seen.push({ url: target, ...(typeof init?.body === 'string' ? { body: init.body } : {}) });
    const payload = target.endsWith('/sessions')
      ? { response: { token: 'sess-1' }, messages: [{ code: '0', message: 'OK' }] }
      : body;
    return new Response(JSON.stringify(payload), { status: target.endsWith('/sessions') ? 200 : status });
  }) as unknown as typeof fetch;
}

beforeEach(() => {
  resetDataApiSessions();
});
afterEach(() => { vi.restoreAllMocks(); });
const envelope = (response: unknown) => ({ response, messages: [{ code: '0', message: 'OK' }] });

describe('the deployment handoff', () => {
  it.each(['.', '..', '', '1/2', 'a'.repeat(121)])('refuses invalid staff record ID %j before contacting FileMaker', async (id) => {
    const fetchFn = vi.fn();
    await expect(deployStaffGet(config, 'L', fields, id, fetchFn)).resolves.toEqual({ status: 'invalid' });
    await expect(deployStaffEdit(config, 'L', id, '1', {}, fetchFn)).resolves.toMatchObject({ status: 'invalid' });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('logs one safe diagnostic when FileMaker refuses the create account', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const fetchFn = vi.fn(async () => Response.json({ messages: [{ code: '212', message: 'private-password private-field private-token' }] }, { status: 401 }));
    const adapter = createDeployIntakeAdapter({ ...config, password: 'private-password' }, 'L', fetchFn);
    await expect(adapter.createRecord({ ' Full Name ': 'private-field' })).resolves.toEqual({ status: 'unavailable' });
    expect(log).toHaveBeenCalledExactlyOnceWith('fmweb: FileMaker refused the new record (code 212: wrong account name or password). Check FMWEB_DATA_USERNAME and FMWEB_DATA_PASSWORD on the host.');
  });

  it.each([
    { code: '802', status: 500, operation: 'the record list', hint: 'privilege set includes fmrest',
      run: (fetchFn: typeof fetch) => expect(deployPortalSource(config, 'L', [], fetchFn).all()).rejects.toMatchObject({ code: '802' }) },
    { code: '105', status: 404, operation: 'the record read', hint: 'layout was renamed and regenerate the portal',
      run: (fetchFn: typeof fetch) => expect(deployPortalSource(config, 'L', [], fetchFn).get('1')).rejects.toMatchObject({ code: '105' }) },
    { code: '102', status: 200, operation: 'the record edit', hint: 'field was renamed',
      run: (fetchFn: typeof fetch) => expect(deployStaffEdit(config, 'L', '1', '2', { ' Full Name ': 'private-field' }, fetchFn)).resolves.toEqual({ status: 'uncertain' }) },
    { code: '952', status: 401, operation: 'the record read', hint: 'renews the session once',
      run: (fetchFn: typeof fetch) => expect(deployStaffGet(config, 'L', fields, '1', fetchFn)).resolves.toEqual({ status: 'uncertain' }) },
    { code: '956', status: 500, operation: 'the record list', hint: 'Free a Data API session',
      run: (fetchFn: typeof fetch) => expect(deployStaffList(config, 'L', fields, false, fetchFn)).resolves.toEqual({ status: 'uncertain' }) }
  ])('logs only the safe code and next step for $operation (code $code)', async ({ code, status, operation, hint, run }) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const fetchFn = stubFetch(status, { messages: [{ code, message: 'private-field private-password sess-1' }] });
    await run(fetchFn);
    if (code === '952') expect(fetchFn).toHaveBeenCalledTimes(4);
    expect(log).toHaveBeenCalledOnce();
    const [message] = log.mock.calls[0]!;
    expect(message).toContain(`FileMaker refused ${operation} (code ${code}:`);
    expect(message).toContain(hint);
    expect(message).not.toMatch(/private-field|private-password|sess-1|\r|\n/);
  });

  it('treats FileMaker code 401 as an empty list without logging an error', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const fetchFn = stubFetch(500, { messages: [{ code: '401', message: 'No records were found' }] });
    await expect(deployStaffList(config, 'L', fields, false, fetchFn)).resolves.toEqual({ status: 'ok', records: [] });
    await expect(deployPortalSource(config, 'L', [], fetchFn).all()).resolves.toEqual([]);
    expect(log).not.toHaveBeenCalled();
  });
  it('creates through the intake seam and reports the receipt the form shows', async () => {
    const fetchFn = stubFetch(200, envelope({ recordId: '42' }));
    const adapter = createDeployIntakeAdapter(config, ' Registrations ', fetchFn);

    const result = await adapter.createRecord({ ' Full Name ': 'Ada' });

    expect(result).toEqual({ status: 'accepted', receipt: 'fm-42' });
    // The sign-in precedes the write; the write itself is the call that carries the field data.
    const calls = (fetchFn as ReturnType<typeof vi.fn>).mock.calls as Array<[string, RequestInit?]>;
    expect(calls).toHaveLength(2);
    expect(calls[1]![0]).toContain('/layouts/%20Registrations%20/records');
    expect(JSON.parse(String(calls[1]![1]!.body))).toEqual({ fieldData: { ' Full Name ': 'Ada' }, dateformats: 2 });
  });

  it('the deployment export carries every submission, paged over the count', async () => {
    const pages = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => {
      const target = String(_url);
      if (target.endsWith('/sessions')) {
        return new Response(JSON.stringify({ response: { token: 'sess-1' }, messages: [{ code: '0' }] }), { status: 200 });
      }
      const offset = Number(/_offset=(\d+)/.exec(target)?.[1] ?? 1);
      const to = Math.min(offset + 199, 4312);
      return new Response(JSON.stringify({ response: {
        data: Array.from({ length: to - offset + 1 }, (_, index) => ({ recordId: String(offset + index), modId: '1', fieldData: {} })),
        dataInfo: { foundCount: 4312 }
      }, messages: [{ code: '0' }] }), { status: 200 });
    }) as unknown as typeof fetch;

    const page = await deployStaffList(config, 'L', fields, true, pages);

    const result = page as { records: DeployRecord[]; truncated?: boolean; foundCount?: number };
    expect(result.records).toHaveLength(4312);
    expect(result.records.at(-1)!.recordId).toBe('4312');
    expect(result.truncated).toBeUndefined();
    expect(result.foundCount).toBe(4312);
  });

  it('walks on through a short page and stops only on an empty one', async () => {
    const pages = vi.fn(async (url: string | URL | Request, _init?: RequestInit) => {
      const target = String(url);
      if (target.endsWith('/sessions')) {
        return new Response(JSON.stringify({ response: { token: 'sess-1' }, messages: [{ code: '0' }] }), { status: 200 });
      }
      const offset = Number(/_offset=(\d+)/.exec(target)?.[1] ?? 1);
      const to = Math.min(offset + 99, 250);
      return new Response(JSON.stringify({ response: {
        data: offset > 250 ? [] : Array.from({ length: to - offset + 1 }, (_, index) => ({ recordId: String(offset + index), modId: '1', fieldData: {} })),
        dataInfo: { foundCount: 250 }
      }, messages: [{ code: '0' }] }), { status: 200 });
    }) as unknown as typeof fetch;

    const page = await deployStaffList(config, 'L', fields, true, pages);

    expect((page as { records: DeployRecord[] }).records).toHaveLength(250);
  });

  it('ends the walk with what arrived when the server answers code 401 past the end', async () => {
    // FileMaker answers a past-the-end read with code 401 and empty data on any status; the
    // repo's failure-mode record says it must be accepted. Without that, an overstated count
    // turned the whole export into a 502.
    const pages = vi.fn(async (url: string | URL | Request, _init?: RequestInit) => {
      const target = String(url);
      if (target.endsWith('/sessions')) {
        return new Response(JSON.stringify({ response: { token: 'sess-1' }, messages: [{ code: '0' }] }), { status: 200 });
      }
      const offset = Number(/_offset=(\d+)/.exec(target)?.[1] ?? 1);
      if (offset > 250) {
        return new Response(JSON.stringify({ messages: [{ code: '401', message: 'No records match' }] }), { status: 200 });
      }
      return new Response(JSON.stringify({ response: {
        data: Array.from({ length: Math.min(200, 251 - offset) }, (_, index) => ({ recordId: String(offset + index), modId: '1', fieldData: {} })),
        dataInfo: { foundCount: 12000 }
      }, messages: [{ code: '0' }] }), { status: 200 });
    }) as unknown as typeof fetch;

    const page = await deployStaffList(config, 'L', fields, true, pages);

    const result = page as { records: DeployRecord[]; truncated?: boolean; foundCount?: number };
    expect(result.records).toHaveLength(250);
    expect(result.truncated).toBe(true);
    expect(result.foundCount).toBe(12000);
  });

  it('ends the walk with what arrived when code 401 rides on a 500', async () => {
    // S13: code 401 counts on ANY status - the repository's own mock produces exactly this
    // fault shape for a past-the-end read. Without the order fix the export becomes a 502.
    const pages = vi.fn(async (url: string | URL | Request, _init?: RequestInit) => {
      const target = String(url);
      if (target.endsWith('/sessions')) {
        return new Response(JSON.stringify({ response: { token: 'sess-1' }, messages: [{ code: '0' }] }), { status: 200 });
      }
      const offset = Number(/_offset=(\d+)/.exec(target)?.[1] ?? 1);
      if (offset > 250) {
        return new Response(JSON.stringify({ messages: [{ code: '401', message: 'No records match' }] }), { status: 500 });
      }
      return new Response(JSON.stringify({ response: {
        data: Array.from({ length: Math.min(200, 251 - offset) }, (_, index) => ({ recordId: String(offset + index), modId: '1', fieldData: {} })),
        dataInfo: { foundCount: 12000 }
      }, messages: [{ code: '0' }] }), { status: 200 });
    }) as unknown as typeof fetch;

    const page = await deployStaffList(config, 'L', fields, true, pages);

    expect((page as { records: DeployRecord[] }).records).toHaveLength(250);
    expect((page as { truncated?: boolean }).truncated).toBe(true);
  });

  it('is bounded by the ceiling alone and never returns a partial file on the deployed path', async () => {
    // The count is an expectation, not a bound - the same rule the preview walk follows.
    const rowsOf = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, index) => ({ recordId: String(from + index), modId: '1', fieldData: {} }));
    const understates = vi.fn(async (url: string | URL | Request, _init?: RequestInit) => {
      const target = String(url);
      if (target.endsWith('/sessions')) {
        return new Response(JSON.stringify({ response: { token: 'sess-1' }, messages: [{ code: '0' }] }), { status: 200 });
      }
      const offset = Number(/_offset=(\d+)/.exec(target)?.[1] ?? 1);
      return new Response(JSON.stringify({ response: {
        data: offset > 5000 ? [] : rowsOf(offset, Math.min(offset + 199, 5000)), dataInfo: { foundCount: 10 }
      }, messages: [{ code: '0' }] }), { status: 200 });
    }) as unknown as typeof fetch;
    const whole = await deployStaffList(config, 'L', fields, true, understates);
    expect((whole as { records: unknown[] }).records).toHaveLength(5000);

    // A page that cannot be read fails the export loudly - never a partial file.
    let call = 0;
    const flaky = vi.fn(async (url: string | URL | Request, _init?: RequestInit) => {
      const target = String(url);
      if (target.endsWith('/sessions')) {
        return new Response(JSON.stringify({ response: { token: 'sess-1' }, messages: [{ code: '0' }] }), { status: 200 });
      }
      call += 1;
      if (call > 1) throw new Error('a blip');
      return new Response(JSON.stringify({ response: { data: rowsOf(1, 200), dataInfo: { foundCount: 4312 } }, messages: [{ code: '0' }] }), { status: 200 });
    }) as unknown as typeof fetch;
    expect(await deployStaffList(config, 'L', fields, true, flaky)).toEqual({ status: 'uncertain' });
  });

  it('keeps rows the server sent and flags an uncounted ceiling on the deployed path too', async () => {
    const pages = vi.fn(async (url: string | URL | Request, _init?: RequestInit) => {
      const target = String(url);
      if (target.endsWith('/sessions')) {
        return new Response(JSON.stringify({ response: { token: 'sess-1' }, messages: [{ code: '0' }] }), { status: 200 });
      }
      const offset = Number(/_offset=(\d+)/.exec(target)?.[1] ?? 1);
      return new Response(JSON.stringify({ response: {
        data: Array.from({ length: 200 }, (_, index) => ({ recordId: String(offset + index), modId: '1', fieldData: {} }))
      }, messages: [{ code: '0' }] }), { status: 200 });
    }) as unknown as typeof fetch;

    // An uncounted ceiling is still flagged (the N4b gap the review found unpinned).
    const capped = await deployStaffList(config, 'L', fields, true, pages);
    expect((capped as { records: unknown[] }).records).toHaveLength(10000);
    expect((capped as { truncated?: boolean }).truncated).toBe(true);
  });

  it('flags the ceiling cut whatever the count says, and stops at exactly the ceiling', async () => {
    // The deployed twins of the two halves the mutation battery left surviving on this path:
    // an understated count must not hide a ceiling cut, and a page smaller than asked must not
    // push the file past the ceiling.
    const pages = vi.fn(async (url: string | URL | Request, _init?: RequestInit) => {
      const target = String(url);
      if (target.endsWith('/sessions')) {
        return new Response(JSON.stringify({ response: { token: 'sess-1' }, messages: [{ code: '0' }] }), { status: 200 });
      }
      const offset = Number(/_offset=(\d+)/.exec(target)?.[1] ?? 1);
      return new Response(JSON.stringify({ response: {
        data: offset > 12000 ? [] : Array.from({ length: Math.min(150, 12001 - offset) }, (_, index) => ({ recordId: String(offset + index), modId: '1', fieldData: {} })),
        dataInfo: { foundCount: 10 }
      }, messages: [{ code: '0' }] }), { status: 200 });
    }) as unknown as typeof fetch;

    const page = await deployStaffList(config, 'L', fields, true, pages);

    const result = page as { records: DeployRecord[]; truncated?: boolean };
    expect(result.records).toHaveLength(10000);
    expect(result.truncated).toBe(true);
  });

  it('shapes reads by the form fields and says when the list is capped', async () => {
    const fetchFn = stubFetch(200, envelope({
      data: [{ recordId: '1', modId: '2', fieldData: { ' Full Name ': 'Ada', SSN: 'never sent' } }],
      dataInfo: { foundCount: 4312 }
    }));

    const page = await deployStaffList(config, 'L', fields, false, fetchFn);

    expect(page).toEqual({
      status: 'ok',
      truncated: true,
      foundCount: 4312,
      // A field the record does not carry is absent, not an empty value.
      records: [{ recordId: '1', modId: '2', values: { ' Full Name ': 'Ada' } }]
    });
    expect(JSON.stringify(page)).not.toContain('never sent');
    // A whole list carries no cap flag.
    const whole = stubFetch(200, envelope({ data: [], dataInfo: { foundCount: 0 } }));
    expect((await deployStaffList(config, 'L', fields, true, whole)).status).toBe('ok');
  });

  it('shows the newest submissions when the table is longer than one page', async () => {
    // The deployment list reads the tail too: what arrived is what the review is for, and the
    // preview path already proved the shape.
    const rows = (from: number, to: number) =>
      Array.from({ length: to - from + 1 }, (_, index) => ({ recordId: String(from + index), modId: '1', fieldData: {} }));
    const seen: Array<{ url: string }> = [];
    const fetchFn = vi.fn(async (url: string | URL | Request, _init?: RequestInit) => {
      const target = String(url);
      seen.push({ url: target });
      const payload = target.endsWith('/sessions')
        ? { response: { token: 'sess-1' }, messages: [{ code: '0' }] }
        : target.includes('_offset=22')
          ? { response: { data: rows(22, 221), dataInfo: { foundCount: 221 } }, messages: [{ code: '0' }] }
          : { response: { data: rows(1, 200), dataInfo: { foundCount: 221 } }, messages: [{ code: '0' }] };
      return new Response(JSON.stringify(payload), { status: 200 });
    }) as unknown as typeof fetch;

    // The SCREEN reads the newest page; the export case above carries every submission.
    const page = await deployStaffList(config, 'L', fields, false, fetchFn);

    expect((page as { records: DeployRecord[] }).records.map((record) => record.recordId)).toContain('221');
    // The exact offset: 221 - 200 + 1 = 22, the first row of the last page. A substring
    // would also match 220 or 221 and let the arithmetic drift.
    expect(seen.some((call) => /_offset=22(&|$)/.test(call.url))).toBe(true);
    expect(seen.some((call) => /_offset=22[0-9]/.test(call.url))).toBe(false);
    expect((page as { truncated?: boolean }).truncated).toBe(true);
  });

  it('maps a version conflict and a refusal on the write', async () => {
    const conflict = stubFetch(400, { messages: [{ code: '306', message: 'changed' }] });
    expect(await deployStaffEdit(config, 'L', '1', '2', { ' Full Name ': 'Grace' }, conflict)).toEqual({ status: 'conflict' });
    for (const gone of [stubFetch(404, {}), stubFetch(500, { messages: [{ code: '101' }] })]) {
      expect(await deployStaffEdit(config, 'L', '1', '2', { ' Full Name ': 'Grace' }, gone)).toEqual({
        status: 'invalid', errors: [{ message: 'This record no longer exists. Return to the list to see the remaining records.' }]
      });
    }
    const down = vi.fn(async () => { throw new Error('offline'); }) as unknown as typeof fetch;
    expect(await deployStaffEdit(config, 'L', '1', '2', {}, down)).toEqual({ status: 'uncertain' });
    expect(await deployStaffGet(config, 'L', fields, '1', down)).toEqual({ status: 'uncertain' });
  });

  it('reports a read that found nothing as invalid, not as an error', async () => {
    const fetchFn = stubFetch(200, envelope({ data: [] }));
    expect(await deployStaffGet(config, 'L', fields, '9', fetchFn)).toEqual({ status: 'invalid' });
    const refused = stubFetch(403, {});
    const adapter = createDeployIntakeAdapter(config, 'L', refused);
    expect(await adapter.createRecord({})).toEqual({ status: 'uncertain' });
  });

  it.each(['500', '511', '201', '301', '401'])('treats a FileMaker refusal with code %s on HTTP 500 as rejected', async (code) => {
    const refused = stubFetch(500, { messages: [{ code, message: 'Private upstream detail' }] });
    await expect(createDeployIntakeAdapter(config, 'L', refused).createRecord({})).resolves.toEqual({ status: 'rejected' });
  });

  it.each(['100', 102, '105', '205', '210', '211', '213', '214', '956', '959', '1701'])('reports FileMaker setup and server fault %s as unavailable', async (code) => {
    const fetchFn = stubFetch(500, { messages: [{ code }] });
    await expect(createDeployIntakeAdapter(config, 'L', fetchFn).createRecord({})).resolves.toEqual({ status: 'unavailable' });
  });

  it.each([200, 401])('reports unavailable when sign-in fails with code 212 over HTTP %s', async (status) => {
    const fetchFn = vi.fn(async () => Response.json({ messages: [{ code: '212' }] }, { status }));
    await expect(createDeployIntakeAdapter(config, 'L', fetchFn).createRecord({})).resolves.toEqual({ status: 'unavailable' });
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it.each([['9', 500], ['802', 500], ['952', 401]] as const)('reports code %s as unavailable and allows a retry after recovery', async (code, status) => {
    const seen: Array<{ url: string }> = [];
    let fetchFn = stubFetch(status, { messages: [{ code, message: 'Private upstream detail' }] }, seen);
    const form = new IntakeSubmissionService(eventRegistrationExample().definition,
      createDeployIntakeAdapter(config, ' Registrations ', (...args) => fetchFn(...args)), 1);
    const id = randomUUID();
    const values = { name: 'Ada', email: 'ada@example.test', session: 'Morning' };
    await expect(form.submit(id, values)).resolves.toEqual({ status: 'unavailable' });
    expect(seen.filter(({ url }) => url.endsWith('/records'))).toHaveLength(code === '952' ? 2 : 1);
    fetchFn = stubFetch(200, envelope({ recordId: '54' }));
    await expect(form.submit(id, values)).resolves.toEqual({ status: 'accepted', receipt: 'fm-54' });
  });

  it('frees an attempt slot after a coded 500 refusal and keeps its details private', async () => {
    const refused = stubFetch(500, { messages: [{ code: '301', message: 'Private upstream detail' }] });
    const accepted = stubFetch(200, envelope({ recordId: '54' }));
    let fetchFn = refused;
    const form = new IntakeSubmissionService(eventRegistrationExample().definition,
      createDeployIntakeAdapter(config, ' Registrations ', (...args) => fetchFn(...args)), 1);
    const values = { name: 'Ada', email: 'ada@example.test', session: 'Morning' };
    await expect(form.submit(randomUUID(), values)).resolves.toEqual({ status: 'rejected' });
    fetchFn = accepted;
    await expect(form.submit(randomUUID(), values)).resolves.toEqual({ status: 'accepted', receipt: 'fm-54' });
  });

  it('leaves replies without a usable code and connection failures uncertain', async () => {
    const offline = vi.fn(async () => { throw new Error('offline'); }) as unknown as typeof fetch;
    for (const fetchFn of [stubFetch(500, { messages: [{ code: 'invalid' }] }), stubFetch(200, {}), offline]) {
      await expect(createDeployIntakeAdapter(config, 'L', fetchFn).createRecord({})).resolves.toEqual({ status: 'uncertain' });
    }
  });

  it.each(['-1', -1, undefined, 'invalid'])('keeps a submission with code %s uncertain without writing again', async (code) => {
    const seen: Array<{ url: string }> = [];
    const fetchFn = stubFetch(500, { messages: [{ code }] }, seen);
    const form = new IntakeSubmissionService(eventRegistrationExample().definition,
      createDeployIntakeAdapter(config, ' Registrations ', fetchFn));
    const id = randomUUID();
    const values = { name: 'Ada', email: 'ada@example.test', session: 'Morning' };

    expect(await form.submit(id, values)).toEqual({ status: 'uncertain' });
    expect(await form.submit(id, values)).toEqual({ status: 'uncertain' });
    expect(seen.filter(({ url }) => url.endsWith('/records'))).toHaveLength(1);
  });
});

it('sends the parent and related rows in one create request', async () => {
  const seen: Array<{ url: string; body?: string }> = [];
  const fetchFn = stubFetch(200, envelope({ recordId: '42' }), seen);
  const portalData = { 'Phone Numbers': [{ 'Phone Numbers::Number': '555-0100', 'Phone Numbers::Type': 'Work' }] };
  expect(await createDeployIntakeAdapter(config, ' Contact Details ', fetchFn).createRecord({ Name: 'Ada' }, portalData))
    .toEqual({ status: 'accepted', receipt: 'fm-42' });
  const writes = seen.filter((call) => call.url.includes('/records'));
  expect(writes).toHaveLength(1);
  expect(JSON.parse(writes[0].body!)).toEqual({ fieldData: { Name: 'Ada' }, portalData, dateformats: 2 });
});

it('returns only mapped related rows on staff get, including related record ids', async () => {
  const definition = eventRegistrationExample().definition;
  definition.related = [{ id: 'phones', portal: 'Phone Numbers', label: 'Phones', helpText: '', minRows: 0, maxRows: 5,
    fields: [{ id: 'number', fmFieldName: 'Phone Numbers::Number', label: 'Number', kind: 'text', required: false, helpText: '', maxLength: 20 }] }];
  const fetchFn = stubFetch(200, envelope({ data: [{ recordId: '42', modId: '2', fieldData: { ' Full Name ': 'Ada', SSN: 'private' },
    portalData: { 'Phone Numbers': [{ recordId: '168', 'Phone Numbers::Number': '555-0100', 'Phone Numbers::Private': 'hidden' }, { 'Phone Numbers::Number': 'no-id' }], Other: [{ recordId: '1', Secret: 'hidden' }] } }] }));
  const result = await deployStaffGet(config, 'Contact Details', fields, '42', fetchFn, definition);
  expect(result).toMatchObject({ status: 'ok', record: { related: { phones: [{ recordId: '168', values: { number: '555-0100' } }] } } });
  expect(JSON.stringify(result)).not.toMatch(/hidden|private|no-id/);
});
