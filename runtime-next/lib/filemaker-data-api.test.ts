import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  dataApiConfig,
  resetDataApiSessions,
  dataApiCreateRecord,
  dataApiEditRecord,
  dataApiFindRecords,
  dataApiGetRecord,
  dataApiListRecords,
  dataApiReadContainer
} from './filemaker-data-api';

beforeEach(() => {
  resetDataApiSessions();
});

const config = {
  endpoint: 'https://fm.example.invalid/fmi/data/vLatest',
  database: 'Events',
  username: 'portal-writer',
  password: 'pw'
};

/** Answers the sign-in with a token and everything else with the given data response. */
function stubFetch(status: number, body: unknown, seen: Array<{ url: string; method: string; headers: Headers; body?: string }> = []) {
  return vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const target = String(url);
    seen.push({
      url: target,
      method: init?.method ?? 'GET',
      headers: new Headers(init?.headers as HeadersInit),
      ...(typeof init?.body === 'string' ? { body: init.body } : {})
    });
    const payload = target.endsWith('/sessions')
      ? { response: { token: 'sess-1' }, messages: [{ code: '0', message: 'OK' }] }
      : body;
    return new Response(JSON.stringify(payload), { status: target.endsWith('/sessions') ? 200 : status });
  }) as unknown as typeof fetch;
}

const envelope = (response: unknown) => ({ response, messages: [{ code: '0', message: 'OK' }] });

describe('the deployment data api adapter', () => {
  it('takes its configuration from the host environment and nowhere else', () => {
    expect(dataApiConfig({})).toBeUndefined();
    expect(dataApiConfig({ FMWEB_DATA_API_URL: 'https://fm.example.invalid/fmi/data/vLatest',
      FMWEB_DATA_DATABASE: 'Events', FMWEB_DATA_USERNAME: 'u', FMWEB_DATA_PASSWORD: 'p' })).toEqual({
      endpoint: 'https://fm.example.invalid/fmi/data/vLatest', database: 'Events', username: 'u', password: 'p'
    });
    // A URL with credentials or queries in it is refused: the endpoint is a root, nothing else.
    expect(dataApiConfig({ FMWEB_DATA_API_URL: 'https://user:pw@fm.example.invalid/x?y=1',
      FMWEB_DATA_DATABASE: 'E', FMWEB_DATA_USERNAME: 'u', FMWEB_DATA_PASSWORD: 'p' })).toBeUndefined();
    expect(dataApiConfig({ FMWEB_DATA_API_URL: 'ftp://fm.example.invalid/x',
      FMWEB_DATA_DATABASE: 'E', FMWEB_DATA_USERNAME: 'u', FMWEB_DATA_PASSWORD: 'p' })).toBeUndefined();
    expect(dataApiConfig({ FMWEB_DATA_API_URL: 'https://fm.example.invalid/x',
      FMWEB_DATA_DATABASE: '', FMWEB_DATA_USERNAME: 'u', FMWEB_DATA_PASSWORD: 'p' })).toBeUndefined();
  });

  it('refuses remote plain HTTP by default and logs only the setting names and next step', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const environment = {
        FMWEB_DATA_API_URL: 'http://fm.example.invalid/private-path',
        FMWEB_DATA_DATABASE: 'Events', FMWEB_DATA_USERNAME: 'u', FMWEB_DATA_PASSWORD: 'test-password-canary'
      };
      expect(dataApiConfig(environment)).toBeUndefined();
      expect(dataApiConfig({ ...environment, FMWEB_ALLOW_INSECURE_DATA_API: 'true' })).toBeUndefined();
      expect(log).toHaveBeenCalledExactlyOnceWith('FileMaker Data API connection refused because FMWEB_DATA_API_URL uses plain HTTP. Use HTTPS, or set FMWEB_ALLOW_INSECURE_DATA_API=1 for a private network.');
      expect(JSON.stringify(log.mock.calls)).not.toMatch(/private-path|test-password-canary/);
      expect(dataApiConfig({ ...environment, FMWEB_ALLOW_INSECURE_DATA_API: '1' })?.endpoint).toBe(environment.FMWEB_DATA_API_URL);
      for (const host of ['localhost', '127.0.0.1', '[::1]']) {
        const endpoint = `http://${host}:8090/fmi/data/vLatest`;
        expect(dataApiConfig({ ...environment, FMWEB_DATA_API_URL: endpoint })?.endpoint).toBe(endpoint);
      }
    } finally {
      log.mockRestore();
    }
  });

  it('shares a cold or refreshing sign-in across concurrent requests', async () => {
    let signIns = 0;
    let expired = false;
    const fetchFn = vi.fn(async (url, init) => {
      if (String(url).endsWith('/sessions')) {
        signIns += 1;
        return Response.json(envelope({ token: `session-${signIns}` }));
      }
      if (expired && new Headers(init?.headers).get('Authorization') === 'Bearer session-1') {
        return Response.json({}, { status: 401 });
      }
      return Response.json(envelope({ data: [] }));
    }) as typeof fetch;
    const read = () => dataApiListRecords(config, 'L', 10, undefined, fetchFn);
    await Promise.all([read(), read(), read()]);
    expect(signIns).toBe(1);
    expired = true;
    await Promise.all([read(), read(), read()]);
    expect(signIns).toBe(2);
  });

  it('shares a failed sign-in and allows a later request to open a new session', async () => {
    let signIns = 0;
    const fetchFn = vi.fn(async (url) => {
      if (String(url).endsWith('/sessions')) {
        signIns += 1;
        return signIns === 1 ? new Response(null, { status: 503 }) : Response.json(envelope({ token: 'new-session' }));
      }
      return Response.json(envelope({ data: [] }));
    }) as typeof fetch;
    const read = () => dataApiListRecords(config, 'L', 10, undefined, fetchFn);
    const failed = await Promise.allSettled([read(), read()]);
    expect(failed.map((result) => result.status)).toEqual(['rejected', 'rejected']);
    expect(signIns).toBe(1);
    await expect(read()).resolves.toEqual({ records: [] });
    expect(signIns).toBe(2);
  });

  it('creates a record with the layout named and ISO dates, over basic auth', async () => {
    const seen: Array<{ url: string; method: string; headers: Headers; body?: string }> = [];
    const fetchFn = stubFetch(200, envelope({ recordId: '42', modId: '1' }), seen);

    const created = await dataApiCreateRecord(config, ' Registrations ', { Name: 'Ada' }, fetchFn);

    expect(created).toEqual({ recordId: '42', modId: '1' });
    // The Data API takes Basic only on sign-in; the write spends the Bearer token it returns.
    expect(seen[0]!.url).toBe('https://fm.example.invalid/fmi/data/vLatest/databases/Events/sessions');
    expect(seen[0]!.method).toBe('POST');
    expect(seen[0]!.headers.get('Authorization')).toBe(`Basic ${Buffer.from('portal-writer:pw', 'utf8').toString('base64')}`);
    expect(seen[1]!.url).toBe('https://fm.example.invalid/fmi/data/vLatest/databases/Events/layouts/%20Registrations%20/records');
    expect(seen[1]!.method).toBe('POST');
    expect(seen[1]!.headers.get('Authorization')).toBe('Bearer sess-1');
    expect(JSON.parse(seen[1]!.body!)).toEqual({ fieldData: { Name: 'Ada' }, dateformats: 2 });
  });

  it('reads one record and a page, keeping the count that says there is more', async () => {
    const seen: Array<{ url: string; method: string; headers: Headers; body?: string }> = [];
    const fetchFn = stubFetch(200, envelope({
      data: [{ recordId: '1', modId: '2', fieldData: { Name: 'Ada' } }],
      dataInfo: { foundCount: 4312 }
    }), seen);

    const one = await dataApiGetRecord(config, 'L', '1', fetchFn);
    expect(one).toEqual({ recordId: '1', modId: '2', fieldData: { Name: 'Ada' } });
    expect(seen[1]!.url).toContain('/layouts/L/records/1');

    const page = await dataApiListRecords(config, 'L', 200, undefined, fetchFn);
    expect(page.foundCount).toBe(4312);
    expect(page.records).toHaveLength(1);
    expect(seen[2]!.url).toContain('/layouts/L/records?_limit=200');
    // Reads ask for ISO dates, the YYYY-MM-DD the forms write and validate: without it a staff edit of
    // a dated record is refused ("Enter a real date"), and the date box shows it blank.
    expect(new URL(seen[1]!.url).searchParams.get('dateformats')).toBe('2');
    expect(new URL(seen[2]!.url).searchParams.get('dateformats')).toBe('2');
  });

  it('answers as a real server does past the last record and for an unknown record (HTTP 500, code 101)', async () => {
    const missing = JSON.stringify({ response: {}, messages: [{ code: '101', message: 'Record is missing' }] });
    const fetchFn = (async (url: string | URL | Request) => String(url).endsWith('/sessions')
      ? new Response(JSON.stringify({ response: { token: 'sess-1' }, messages: [{ code: '0', message: 'OK' }] }), { status: 200 })
      : new Response(missing, { status: 500 })) as unknown as typeof fetch;

    // A page that starts after the last record is an empty page, not a failed read.
    expect(await dataApiListRecords(config, 'L', 200, 39, fetchFn)).toEqual({ records: [] });
    // The first page keeps the failure: code 101 there is not "past the end".
    await expect(dataApiListRecords(config, 'L', 200, undefined, fetchFn)).rejects.toMatchObject({ code: '101' });
    await expect(dataApiListRecords(config, 'L', 200, 1, fetchFn)).rejects.toMatchObject({ code: '101' });
    // An unknown record id is "no such record".
    expect(await dataApiGetRecord(config, 'L', '999999', fetchFn)).toBeUndefined();
  });

  it.each(['101', '401'])('returns a missing record without logging FileMaker code %s', async (code) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const fetchFn = stubFetch(500, { messages: [{ code }] });
      expect(await dataApiGetRecord(config, 'L', '999999', fetchFn)).toBeUndefined();
      expect(log).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
    }
  });

  it('maps a version conflict and a refusal, and never follows a redirect', async () => {
    // 306 names the refusal whatever HTTP status carried it: the body code is what says so.
    const conflict = stubFetch(400, { messages: [{ code: '306', message: 'Record has changed' }] });
    expect(await dataApiEditRecord(config, 'L', '1', { Name: 'G' }, '2', conflict)).toBe('conflict');
    const conflictOn500 = stubFetch(500, { messages: [{ code: '306', message: 'Record has changed' }] });
    expect(await dataApiEditRecord(config, 'L', '1', { Name: 'G' }, '2', conflictOn500)).toBe('conflict');
    const gone = stubFetch(404, {});
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await dataApiEditRecord(config, 'L', '1', { Name: 'G' }, '2', gone)).toBeUndefined();
    expect(await dataApiEditRecord(config, 'L', '1', { Name: 'G' }, '2',
      stubFetch(500, { messages: [{ code: '101', message: 'Record is missing' }] }))).toBeUndefined();
    // A version conflict or a missing record is an ordinary outcome, not a refusal to log.
    expect(quiet).not.toHaveBeenCalled();
    quiet.mockRestore();
    const seen: Array<{ url: string; method: string; headers: Headers; body?: string }> = [];
    const redirected = stubFetch(302, {}, seen);
    await expect(dataApiCreateRecord(config, 'L', {}, redirected)).rejects.toThrow();
    // The body carries the version, and the transport refuses to follow a redirect.
    expect(JSON.parse(seen[0]?.body ?? '{"fieldData":{}}')).toEqual({ fieldData: {}, dateformats: 2 });
  });

  it('retries the write once on an aged-off session and spends the new token', async () => {
    // FileMaker ages sessions off; a 401 proves the write was not made, so one re-sign-in and
    // one retry is safe for the write exactly as it is for the reads.
    let signIns = 0;
    const seen: Array<{ url: string; headers: Headers }> = [];
    const fetchFn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const target = String(url);
      seen.push({ url: target, headers: new Headers(init?.headers as HeadersInit) });
      if (target.endsWith('/sessions')) {
        signIns += 1;
        return new Response(JSON.stringify({ response: { token: `sess-${signIns}` }, messages: [{ code: '0' }] }), { status: 200 });
      }
      const token = new Headers(init?.headers as HeadersInit).get('Authorization');
      return token === 'Bearer sess-2'
        ? new Response(JSON.stringify({ response: { recordId: '7', modId: '3' }, messages: [{ code: '0' }] }), { status: 200 })
        : new Response(JSON.stringify({ messages: [{ code: '952', message: 'Invalid data' }] }), { status: 401 });
    }) as unknown as typeof fetch;

    const edited = await dataApiEditRecord(config, 'L', '1', { Name: 'G' }, '2', fetchFn);

    expect(edited).toEqual({ recordId: '1', modId: '3' });
    expect(signIns).toBe(2);
    const writes = seen.filter((call) => !call.url.endsWith('/sessions'));
    expect(writes.map((call) => call.headers.get('Authorization'))).toEqual(['Bearer sess-1', 'Bearer sess-2']);
  });

  it('an edit that matches no record reads as invalid, on any status', async () => {
    // Code 401 says no record matched: the write did not happen, and saying "ok" would claim
    // a write that never was. The code rides on whatever status the server chose.
    for (const status of [200, 500]) {
      const fetchFn = vi.fn(async (url: string | URL | Request, _init?: RequestInit) => {
        const target = String(url);
        if (target.endsWith('/sessions')) {
          return new Response(JSON.stringify({ response: { token: 'sess-1' }, messages: [{ code: '0' }] }), { status: 200 });
        }
        return new Response(JSON.stringify({ messages: [{ code: '401', message: 'No records match' }] }), { status });
      }) as unknown as typeof fetch;
      expect(await dataApiEditRecord(config, 'L', '1', { Name: 'G' }, '2', fetchFn)).toBeUndefined();
    }
  });

  it('treats HTTP 500 with code 101 as a record that disappeared before the edit', async () => {
    const fetchFn = stubFetch(500, { messages: [{ code: '101', message: 'Record is missing' }] });
    await expect(dataApiEditRecord(config, 'L', '1', { Name: 'G' }, '2', fetchFn)).resolves.toBeUndefined();
  });

  it('fails loudly when a refused token blocks the write, not as a validation refusal', async () => {
    const fetchFn = vi.fn(async (url: string | URL | Request, _init?: RequestInit) => {
      const target = String(url);
      if (target.endsWith('/sessions')) {
        return new Response(JSON.stringify({ response: { token: 'sess-1' }, messages: [{ code: '0' }] }), { status: 200 });
      }
      return new Response(JSON.stringify({ messages: [{ code: '952', message: 'Invalid data' }] }), { status: 401 });
    }) as unknown as typeof fetch;
    // "Invalid" would say the values were wrong; a refused account says nothing about them.
    await expect(dataApiEditRecord(config, 'L', '1', { Name: 'G' }, '2', fetchFn)).rejects.toThrow();
  });

  it('fails loudly when the token is refused twice, never answering with an empty list', async () => {
    // "No submissions" must mean there are none, not that the account was refused.
    const fetchFn = vi.fn(async (url: string | URL | Request, _init?: RequestInit) => {
      const target = String(url);
      if (target.endsWith('/sessions')) {
        return new Response(JSON.stringify({ response: { token: 'sess-1' }, messages: [{ code: '0' }] }), { status: 200 });
      }
      return new Response(JSON.stringify({ messages: [{ code: '952', message: 'Invalid data' }] }), { status: 401 });
    }) as unknown as typeof fetch;
    await expect(dataApiListRecords(config, 'L', 200, undefined, fetchFn)).rejects.toThrow();
  });

  it('reports a FileMaker refusal with its code, and a non-Data-API answer as an error', async () => {
    const refused = stubFetch(200, { response: {}, messages: [{ code: '500', message: 'Invalid' }] });
    await expect(dataApiCreateRecord(config, 'L', {}, refused)).rejects.toMatchObject({ code: '500' });
    // An answer that is not a Data API envelope is an error, never a silent success.
    const shapeless = stubFetch(200, {});
    await expect(dataApiCreateRecord(config, 'L', {}, shapeless)).rejects.toThrow(/refused/);
    const notJson = vi.fn(async () => new Response('<html>sign in</html>', { status: 200 })) as unknown as typeof fetch;
    await expect(dataApiCreateRecord(config, 'L', {}, notJson)).rejects.toThrow();
  });
});

it('posts only the authored owner criterion with an exact operator and ISO dates', async () => {
  const seen: Parameters<typeof stubFetch>[2] = [];
  const row = { recordId: '1', modId: '0', fieldData: { ' Exact Email ': 'alice@example.test' } };
  const fetchFn = stubFetch(200, envelope({ data: [row] }), seen);
  expect(await dataApiFindRecords(config, ' Exact Layout ', ' Exact Email ', 'alice@example.test', 200, 201, fetchFn))
    .toEqual([row]);
  expect(seen[1]).toMatchObject({
    url: config.endpoint + '/databases/Events/layouts/%20Exact%20Layout%20/_find',
    method: 'POST',
    body: JSON.stringify({ query: [{ ' Exact Email ': '==alice@example.test' }], limit: 200, offset: 201, dateformats: 2 })
  });
});

it('treats FileMaker no-match code 401 as empty even on the first find', async () => {
  const fetchFn = stubFetch(500, { messages: [{ code: '401' }] });
  await expect(dataApiFindRecords(config, 'L', 'Email', 'alice@example.test', 200, 1, fetchFn)).resolves.toEqual([]);
});

it('ends a find walk on code 101 only after its first page', async () => {
  const fetchFn = stubFetch(500, { messages: [{ code: '101' }] });
  const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  try {
    await expect(dataApiFindRecords(config, 'L', 'Email', 'alice@example.test', 200, 201, fetchFn)).resolves.toEqual([]);
    await expect(dataApiFindRecords(config, 'L', 'Email', 'alice@example.test', 200, 1, fetchFn)).rejects.toMatchObject({ code: '101' });
  } finally {
    log.mockRestore();
  }
});

describe('reading a container', () => {
  const files = (answer: () => Response) => {
    const seen: Array<{ url: string; init?: RequestInit }> = [];
    const fetchFn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      seen.push({ url: String(url), init });
      return String(url).endsWith('/sessions') ? Response.json(envelope({ token: 'sess-1' })) : answer();
    }) as unknown as typeof fetch;
    return { seen, fetchFn };
  };
  const link = 'https://fm.example.invalid/Streaming_SSL/MainDB/abc.png?-db=Events';

  it('sends the token only to the configured server, whatever host the link names', async () => {
    for (const host of ['https://fm.example.invalid', 'https://elsewhere.invalid', 'http://user:pw@elsewhere.invalid:8080', '']) {
      const { seen, fetchFn } = files(() => new Response('ink'));
      const bytes = await dataApiReadContainer(config, `${host}/Streaming_SSL/MainDB/abc.png?-db=Events`, 100, fetchFn);
      expect(bytes?.toString()).toBe('ink');
      expect(seen.at(-1)!.url).toBe(link);
      expect(seen.at(-1)!.init).toMatchObject({ redirect: 'manual', headers: { Cookie: 'X-FM-Data-Access-Token=sess-1' } });
    }
  });

  it('takes the cookie and the one redirect FileMaker Server answers a first request with', async () => {
    const hop = (location?: string, cookie = true) => {
      const headers = new Headers(location ? { location } : {});
      if (cookie) headers.append('set-cookie', 'X-FMS-Session-Key=key-1; HttpOnly; Secure');
      return new Response(null, { status: 302, headers });
    };
    for (const location of [link, '/Streaming_SSL/MainDB/abc.png?-db=Events', undefined]) {
      let asked = 0;
      const { seen, fetchFn } = files(() => ++asked === 1 ? hop(location) : new Response('ink'));
      expect((await dataApiReadContainer(config, link, 100, fetchFn))?.toString()).toBe('ink');
      expect(seen.at(-1)).toMatchObject({ url: link, init: { redirect: 'manual', headers: { Cookie: 'X-FMS-Session-Key=key-1' } } });
    }
    // Never to another server or another kind of page, never without a cookie, never twice.
    for (const [answer, requests] of [[() => hop('https://elsewhere.invalid/Streaming_SSL/a.png'), 1], [() => hop('http://fm.example.invalid/Streaming_SSL/a.png'), 1],
      [() => hop('/fmi/admin/api'), 1], [() => hop(link, false), 1], [() => hop(link), 2]] as const) {
      const { seen, fetchFn } = files(answer);
      expect(await dataApiReadContainer(config, link, 100, fetchFn)).toBeUndefined();
      expect(seen.filter(({ url }) => !url.endsWith('/sessions'))).toHaveLength(requests);
    }
  });

  it('asks for nothing but a stored file', async () => {
    for (const other of ['https://fm.example.invalid/fmi/admin/api', '/Streaming_SSL/../fmi/data/vLatest', 'not a link', 'javascript:alert(1)']) {
      const { seen, fetchFn } = files(() => new Response('ink'));
      expect(await dataApiReadContainer(config, other, 100, fetchFn), other).toBeUndefined();
      expect(seen, other).toHaveLength(0);
    }
  });

  it('reads a refusal, a failure and a larger file as nothing', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const answer of [() => new Response('no', { status: 401 }), () => new Response('x'.repeat(101)), () => { throw new Error('down'); }]) {
      expect(await dataApiReadContainer(config, link, 100, files(answer).fetchFn)).toBeUndefined();
    }
    log.mockRestore();
  });
});
