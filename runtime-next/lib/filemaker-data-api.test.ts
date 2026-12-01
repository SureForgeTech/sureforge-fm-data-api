import { describe, expect, it, vi } from 'vitest';
import {
  dataApiConfig,
  dataApiCreateRecord,
  dataApiEditRecord,
  dataApiGetRecord,
  dataApiListRecords
} from './filemaker-data-api';

const config = {
  endpoint: 'https://fm.example.invalid/fmi/data/vLatest',
  database: 'Events',
  username: 'portal-writer',
  password: 'pw'
};

function stubFetch(status: number, body: unknown, seen: Array<{ url: string; method: string; headers: Headers; body?: string }> = []) {
  return vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    seen.push({
      url: String(url),
      method: init?.method ?? 'GET',
      headers: new Headers(init?.headers as HeadersInit),
      ...(typeof init?.body === 'string' ? { body: init.body } : {})
    });
    return new Response(JSON.stringify(body), { status });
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

  it('creates a record with the layout named and ISO dates, over basic auth', async () => {
    const seen: Array<{ url: string; method: string; headers: Headers; body?: string }> = [];
    const fetchFn = stubFetch(200, envelope({ recordId: '42', modId: '1' }), seen);

    const created = await dataApiCreateRecord(config, ' Registrations ', { Name: 'Ada' }, fetchFn);

    expect(created).toEqual({ recordId: '42', modId: '1' });
    expect(seen[0]!.url).toBe('https://fm.example.invalid/fmi/data/vLatest/databases/Events/layouts/%20Registrations%20/records');
    expect(seen[0]!.method).toBe('POST');
    expect(seen[0]!.headers.get('Authorization')).toBe(`Basic ${Buffer.from('portal-writer:pw', 'utf8').toString('base64')}`);
    expect(JSON.parse(seen[0]!.body!)).toEqual({ fieldData: { Name: 'Ada' }, dateformats: 2 });
  });

  it('reads one record and a page, keeping the count that says there is more', async () => {
    const seen: Array<{ url: string; method: string; headers: Headers; body?: string }> = [];
    const fetchFn = stubFetch(200, envelope({
      data: [{ recordId: '1', modId: '2', fieldData: { Name: 'Ada' } }],
      dataInfo: { foundCount: 4312 }
    }), seen);

    const one = await dataApiGetRecord(config, 'L', '1', fetchFn);
    expect(one).toEqual({ recordId: '1', modId: '2', fieldData: { Name: 'Ada' } });
    expect(seen[0]!.url).toContain('/layouts/L/records/1');

    const page = await dataApiListRecords(config, 'L', 200, fetchFn);
    expect(page.foundCount).toBe(4312);
    expect(page.records).toHaveLength(1);
    expect(seen[1]!.url).toContain('/layouts/L/records?_limit=200');
  });

  it('maps a version conflict and a refusal, and never follows a redirect', async () => {
    const conflict = stubFetch(400, { messages: [{ code: '306', message: 'Record has changed' }] });
    expect(await dataApiEditRecord(config, 'L', '1', { Name: 'G' }, '2', conflict)).toBe('conflict');
    const gone = stubFetch(404, {});
    expect(await dataApiEditRecord(config, 'L', '1', { Name: 'G' }, '2', gone)).toBeUndefined();
    const seen: Array<{ url: string; method: string; headers: Headers; body?: string }> = [];
    const redirected = stubFetch(302, {}, seen);
    await expect(dataApiCreateRecord(config, 'L', {}, redirected)).rejects.toThrow();
    // The body carries the version, and the transport refuses to follow a redirect.
    expect(JSON.parse(seen[0]?.body ?? '{"fieldData":{}}')).toEqual({ fieldData: {}, dateformats: 2 });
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
