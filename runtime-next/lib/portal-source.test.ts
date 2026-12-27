import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { intakeDefinitionSchema, starterById } from '@fmweb/shared';
import { resetDataApiSessions } from './filemaker-data-api';
import { deployPortalSource, forgetPortalRecords, portalSourceFor, sampleCustomer } from './portal-source';
import { portalDetail } from './portal-views';
import { eventRegistrationExample } from './registration-example';

const config = {
  endpoint: 'https://fm.example.invalid/fmi/data/vLatest',
  database: 'Sales',
  username: 'tester',
  password: 'pw'
};

beforeEach(() => { resetDataApiSessions(); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

function enableDeploy() {
  vi.stubEnv('FMWEB_PREVIEW_SESSION', '');
  vi.stubEnv('FMWEB_DATA_API_URL', config.endpoint);
  vi.stubEnv('FMWEB_DATA_DATABASE', config.database);
  vi.stubEnv('FMWEB_DATA_USERNAME', config.username);
  vi.stubEnv('FMWEB_DATA_PASSWORD', config.password);
}
function form(id: string) {
  return intakeDefinitionSchema.parse({
    ...eventRegistrationExample().definition, id,
    views: {
      list: { fields: ['name'] },
      detail: { fields: ['name'], filter: [{ fieldId: 'session', equals: 'Morning' }] }
    }
  });
}
const envelope = (response: unknown) => Response.json({ response, messages: [{ code: '0' }] });

describe('the preview list', () => {
  it('is the same for pages and routes, which are bundled separately', async () => {
    vi.resetModules();
    const route = await import('./portal-source');
    vi.resetModules();
    const page = await import('./portal-source');
    expect(page).not.toBe(route);
    route.rememberPreviewSubmission('shared-form', '7', { Name: 'Sample' });
    expect(await page.previewPortalSource('shared-form').get('7')).toEqual({ recordId: '7', values: { Name: 'Sample' } });
  });
});

describe('the deployment walk', () => {
  it('shares the in-flight list walk and reuses it for thirty seconds per form and view', async () => {
    enableDeploy();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(50_000);
    const fetchFn = vi.fn(async (url) => String(url).endsWith('/sessions')
      ? envelope({ token: 'test-session' }) : envelope({ data: [] })) as typeof fetch;
    const read = (id: string, view: 'list' | 'detail' = 'list') => portalSourceFor(form(id), ' Contacts ', view, fetchFn)!.all();
    const a = read('cached-form');
    const b = read('cached-form');
    expect(a).toBe(b);
    await Promise.all([a, b]);
    expect(fetchFn).toHaveBeenCalledTimes(2);
    clock.mockReturnValue(79_999);
    await read('cached-form');
    expect(fetchFn).toHaveBeenCalledTimes(2);
    await read('cached-form', 'detail');
    await read('another-form');
    expect(fetchFn).toHaveBeenCalledTimes(4);
    clock.mockReturnValue(80_000);
    await read('cached-form');
    expect(fetchFn).toHaveBeenCalledTimes(5);
  });

  it('evicts an old result at the cache ceiling and retries a failed walk', async () => {
    enableDeploy();
    let fail = false;
    const fetchFn = vi.fn(async (url) => {
      if (String(url).endsWith('/sessions')) return envelope({ token: 'test-session' });
      return fail ? new Response(null, { status: 503 }) : envelope({ data: [] });
    }) as typeof fetch;
    const read = (id: string) => portalSourceFor(form(id), ' Contacts ', 'list', fetchFn)!.all();
    for (let i = 0; i < 17; i += 1) await read(`bounded-cache-${i}`);
    fail = true;
    await expect(read('bounded-cache-0')).rejects.toThrow();
    fail = false;
    await expect(read('bounded-cache-0')).resolves.toEqual([]);
    expect(fetchFn).toHaveBeenCalledTimes(20);
  });

  it('reads details by record ID and applies the detail filter and field allow-list', async () => {
    enableDeploy();
    const fetchFn = vi.fn(async (url) => {
      const target = String(url);
      if (target.endsWith('/sessions')) return envelope({ token: 'test-session' });
      const recordId = target.split('/').at(-1)!.split('?')[0];
      return envelope({ data: [{ recordId, fieldData: { ' Full Name ': 'Ada', Session: recordId === '1' ? 'Morning' : 'Afternoon', Notes: 'private' } }] });
    }) as typeof fetch;
    const definition = form('direct-record-form');
    const source = portalSourceFor(definition, ' Contacts ', 'detail', fetchFn)!;
    await expect(portalDetail(definition, source, '1')).resolves.toEqual({ status: 'ok', record: { recordId: '1', values: { name: 'Ada' } } });
    await expect(portalDetail(definition, source, '2')).resolves.toEqual({ status: 'not-found' });
    expect(vi.mocked(fetchFn).mock.calls.map(([url]) => String(url).split('/').at(-1))).toEqual(['sessions', '1?dateformats=2', '2?dateformats=2']);
  });

  it('reads every page once, with a 1-based offset and no repeated boundary record', async () => {
    // The fail-before case: an offset that is off by one repeats the last record of every page.
    const seen: string[] = [];
    const fetchFn = (async (url: string | URL | Request) => {
      const target = String(url);
      seen.push(target);
      if (target.endsWith('/sessions')) {
        return new Response(JSON.stringify({ response: { token: 'sess-1' }, messages: [{ code: '0', message: 'OK' }] }), { status: 200 });
      }
      const offset = Number(new URL(target).searchParams.get('_offset') ?? '1');
      const rows = [];
      for (let index = offset; index <= Math.min(250, offset + 199); index += 1) {
        // The server sends everything its layout carries; the source must keep only what it named.
        rows.push({ recordId: `r${index}`, modId: '0', fieldData: { ' Name ': `n${index}`, ' Extra ': `x${index}`, ' Secret ': 's' } });
      }
      return new Response(JSON.stringify({ response: { data: rows, dataInfo: { foundCount: 250 } }, messages: [{ code: '0', message: 'OK' }] }),
        { status: 200 });
    }) as unknown as typeof fetch;

    const records = await deployPortalSource(config, ' Contacts ', [' Name '], fetchFn).all();

    expect(records).toHaveLength(250);
    expect(new Set(records.map((record) => record.recordId)).size).toBe(250);
    // FileMaker's offset is 1-based: the page after rows 1..200 starts at 201, never at 200.
    expect(seen.some((url) => url.includes('_offset=201'))).toBe(true);
    expect(seen.some((url) => url.includes('_offset=200'))).toBe(false);
    // The source reads only the fields it was named - the extra and the secret never arrive.
    expect(Object.keys(records[0]!.values)).toEqual([' Name ']);
    expect(JSON.stringify(records)).not.toContain('Secret');
  });
});

describe('forgetPortalRecords', () => {
  it.each([200, 503])('drops an in-flight walk that finishes with HTTP %s without losing the fresh walk', async (status) => {
    enableDeploy();
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => { markStarted = resolve; });
    let finishOldPage!: (response: Response) => void;
    const oldPage = new Promise<Response>((resolve) => { finishOldPage = resolve; });
    const rows = (name: string) => envelope({ data: [{ recordId: '1', fieldData: { ' Full Name ': name } }] });
    let reads = 0;
    const fetchFn: typeof fetch = async (url) => {
      const target = new URL(String(url));
      if (target.pathname.endsWith('/sessions')) return envelope({ token: 'test-session' });
      if (target.searchParams.has('_offset')) return envelope({ data: [] });
      if (++reads === 1) {
        markStarted();
        return oldPage;
      }
      return rows('Updated');
    };
    const id = `in-flight-form-${status}`;
    const source = portalSourceFor(form(id), 'L', 'list', fetchFn)!;
    const stale = source.all();
    await started;
    forgetPortalRecords(id);
    const fresh = source.all();
    finishOldPage(status === 200 ? rows('Original') : new Response(null, { status }));
    if (status === 200) await expect(stale).resolves.toEqual([{ recordId: '1', values: { ' Full Name ': 'Original' } }]);
    else await expect(stale).rejects.toThrow('HTTP 503');
    await expect(fresh).resolves.toEqual([{ recordId: '1', values: { ' Full Name ': 'Updated' } }]);
    expect(source.all()).toBe(fresh);
    expect(reads).toBe(2);
    forgetPortalRecords(id);
  });

  it('makes the next list read the records afresh for that form only', async () => {
    vi.stubEnv('FMWEB_DATA_API_URL', 'https://fm.example.invalid/fmi/data/vLatest');
    vi.stubEnv('FMWEB_DATA_DATABASE', 'Events');
    vi.stubEnv('FMWEB_DATA_USERNAME', 'portal');
    vi.stubEnv('FMWEB_DATA_PASSWORD', 'pw');
    vi.stubEnv('FMWEB_PREVIEW_SESSION', '');
    let reads = 0;
    const fetchFn = (async (url: string | URL | Request) => {
      const target = String(url);
      if (target.endsWith('/sessions')) return new Response(JSON.stringify({ response: { token: 't' }, messages: [{ code: '0', message: 'OK' }] }), { status: 200 });
      const first = !target.includes('_offset');
      if (first) reads += 1;
      return new Response(JSON.stringify({ response: { data: first ? [{ recordId: '1', modId: '0', fieldData: { Name: 'Ada' } }] : [] }, messages: [{ code: '0', message: 'OK' }] }), { status: 200 });
    }) as unknown as typeof fetch;
    await portalSourceFor(form('walk-a'), 'L', 'list', fetchFn)!.all();
    await portalSourceFor(form('walk-a'), 'L', 'list', fetchFn)!.all();
    await portalSourceFor(form('walk-b'), 'L', 'list', fetchFn)!.all();
    expect(reads).toBe(2);
    forgetPortalRecords('walk-a');
    await portalSourceFor(form('walk-a'), 'L', 'list', fetchFn)!.all();
    await portalSourceFor(form('walk-b'), 'L', 'list', fetchFn)!.all();
    expect(reads).toBe(3);
    vi.unstubAllEnvs();
  });
});

it('includes the unlisted owner field and bypasses the walk cache for every customer read', async () => {
  enableDeploy();
  const base = form('customer-cache');
  const definition = intakeDefinitionSchema.parse({ ...base, views: {
    customerEmailFieldId: 'email', list: { fields: ['name'], access: 'customer' }
  } });
  const queries: Array<{ query: object[]; offset: number }> = [];
  const fetchFn: typeof fetch = async (url, init) => {
    const target = String(url);
    if (target.endsWith('/sessions')) return envelope({ token: 'session' });
    if (!target.endsWith('/_find')) throw new Error('A customer list must never walk all records.');
    const body = JSON.parse(String(init?.body));
    queries.push(body);
    return envelope({ data: body.offset === 1 ? [
      { recordId: '1', fieldData: { ' Full Name ': 'Alice', 'Email Address': 'alice@example.test', Notes: 'Hidden' } }
    ] : [] });
  };
  expect(portalSourceFor(definition, 'Contacts', 'list', fetchFn)).toBeUndefined();
  for (const viewer of ['alice@example.test', 'alice@example.test', 'bob@example.test']) {
    expect(await portalSourceFor(definition, 'Contacts', 'list', fetchFn, viewer)!.all()).toEqual([
      { recordId: '1', values: { ' Full Name ': 'Alice', 'Email Address': 'alice@example.test' } }
    ]);
  }
  expect(queries.map(({ query, offset }) => [query, offset])).toEqual([
    [[{ 'Email Address': '==alice@example.test' }], 1], [[{ 'Email Address': '==alice@example.test' }], 2],
    [[{ 'Email Address': '==alice@example.test' }], 1], [[{ 'Email Address': '==alice@example.test' }], 2],
    [[{ 'Email Address': '==bob@example.test' }], 1], [[{ 'Email Address': '==bob@example.test' }], 2]
  ]);
});

describe('the sample customer the sign-in page suggests', () => {
  it('is offered only while the page shows sample records', () => {
    const { definition } = starterById('customer-portal')!.example();
    expect(sampleCustomer(definition)).toBe('avery@example.com');
    expect(sampleCustomer({ ...definition, layoutId: '11111111-1111-4111-8111-111111111111' })).toBeUndefined();
    expect(sampleCustomer(starterById('people-directory')!.example().definition)).toBeUndefined();
    vi.stubEnv('FMWEB_REGISTRATION_MODE', 'filemaker');
    expect(sampleCustomer(definition)).toBeUndefined();
    vi.unstubAllEnvs();
    enableDeploy();
    expect(sampleCustomer(definition)).toBeUndefined();
  });
});
