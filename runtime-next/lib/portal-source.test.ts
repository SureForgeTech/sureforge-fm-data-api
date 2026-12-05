import { beforeEach, describe, expect, it } from 'vitest';
import { resetDataApiSessions } from './filemaker-data-api';
import { deployPortalSource } from './portal-source';

const config = {
  endpoint: 'https://fm.example.invalid/fmi/data/vLatest',
  database: 'Sales',
  username: 'tester',
  password: 'pw'
};

beforeEach(() => { resetDataApiSessions(); });

describe('the deployment walk', () => {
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
