import path from 'node:path';
import { describe, expect, it } from 'vitest';

type Engine = {
  dispatch(request: {
    method: string;
    pathname: string;
    query: URLSearchParams;
    headers: Record<string, string>;
    body: Buffer;
  }): Promise<{
    status: number;
    json: { messages?: Array<{ code: string }>; response?: { token?: string } };
  }>;
};

// The mock server stands in for FileMaker: a checkbox set holds one value-list answer per line.
describe('mock server checkbox value lists', () => {
  it('accepts several listed answers and refuses an unlisted or repeated one', async () => {
    const module = (await import(path.resolve(__dirname, '../mock-server/lib/engine.mjs'))) as {
      createEngine(options: { env: Record<string, string> }): Engine;
    };
    const engine = module.createEngine({ env: {} });
    const base = '/fmi/data/vLatest/databases/Quality';
    const call = (
      method: string,
      pathname: string,
      body: unknown,
      headers: Record<string, string>
    ) =>
      engine.dispatch({
        method,
        pathname: base + pathname,
        query: new URLSearchParams(),
        headers: { host: '127.0.0.1:18080', 'content-type': 'application/json', ...headers },
        body: Buffer.from(JSON.stringify(body))
      });
    const login = await call(
      'POST',
      '/sessions',
      {},
      { authorization: `Basic ${Buffer.from('tester:testpass1').toString('base64')}` }
    );
    const token = login.json.response?.token;
    expect(token).toBeTruthy();
    const create = (region: string) =>
      call(
        'POST',
        '/layouts/Customers/records',
        { fieldData: { LastName: 'Check', Region: region } },
        { authorization: `Bearer ${token}` }
      );
    expect((await create('West\rEast')).json.messages?.[0]?.code).toBe('0');
    expect((await create('West')).json.messages?.[0]?.code).toBe('0');
    expect((await create('Mars\rWest')).json.messages?.[0]?.code).toBe('506');
    expect((await create('West\rWest')).json.messages?.[0]?.code).toBe('506');
  });
});
