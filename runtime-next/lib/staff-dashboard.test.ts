import { describe, expect, it, vi } from 'vitest';
import type { DataApiConfig } from './filemaker-data-api';
import { deployStaffDashboard } from './filemaker-deploy';

let hostCounter = 0;
const config = (): DataApiConfig => ({
  endpoint: `https://fm-${++hostCounter}.example.invalid/fmi/data/vLatest`,
  database: 'Events',
  username: 'portal-writer',
  password: 'synthetic-pw'
});

function withSession(handler: (url: URL) => Response): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/sessions')) {
      return new Response(JSON.stringify({ messages: [{ code: '0' }], response: { token: 'synthetic-token' } }), { status: 200 });
    }
    return handler(url);
  }) as unknown as typeof fetch;
}

function pageResponse(rows: Array<Record<string, unknown>>, foundCount?: number): Response {
  return new Response(JSON.stringify({
    messages: [{ code: '0', message: 'OK' }],
    response: {
      data: rows.map((fieldData, index) => ({ recordId: String(index + 1), modId: '1', fieldData })),
      ...(foundCount !== undefined ? { dataInfo: { foundCount } } : {})
    }
  }), { status: 200, headers: { 'content-type': 'application/json' } });
}

describe('deployStaffDashboard', () => {
  const fields = [{ fmFieldName: 'Amount' }, { fmFieldName: 'Status' }];

  it('walks every page up to an empty page and shapes only the dashboard fields', async () => {
    // 401 records: three pages (200, 200, 1) plus the empty end page, with an unrequested field.
    const sizes = [200, 200, 1, 0];
    const fetchFn = vi.fn(withSession((url) => {
      const offset = Number(url.searchParams.get('_offset') ?? '1');
      const index = (offset - 1) / 200;
      const size = sizes[index] ?? 0;
      return pageResponse(
        Array.from({ length: size }, (_, i) => ({
          Amount: String((offset + i) % 7),
          Status: (offset + i) % 2 ? 'Active' : 'Lead',
          Notes: 'x'.repeat(5000),
          Secret: 'not-mapped'
        })),
        401
      );
    }));

    const result = await deployStaffDashboard(config(), 'Contacts', [...fields, { fmFieldName: 'Secret' }].slice(0, 2), fetchFn);
    expect(result.status).toBe('ok');
    if (result.status !== 'ok') return;
    expect(result.complete).toBe(true);
    expect(result.rows).toHaveLength(401);
    // One session sign-in plus three record pages and the empty end page.
    expect(fetchFn).toHaveBeenCalledTimes(5);
    expect(Object.keys(result.rows[0]!.values).sort()).toEqual(['Amount', 'Status']);
  });

  it('keeps reading past an understated foundCount instead of stopping early', async () => {
    const fetchFn = vi.fn(withSession((url) => {
      const offset = Number(url.searchParams.get('_offset') ?? '1');
      const size = offset === 1 ? 200 : offset === 201 ? 50 : 0;
      return pageResponse(Array.from({ length: size }, () => ({ Amount: '1', Status: 'Active' })), 200);
    }));
    const result = await deployStaffDashboard(config(), 'Contacts', fields, fetchFn);
    expect(result).toMatchObject({ status: 'ok', complete: true, foundCount: 200 });
    if (result.status === 'ok') expect(result.rows).toHaveLength(250);
  });

  it('reports incomplete when the set exceeds the ceiling or foundCount is missing at the ceiling', async () => {
    const fullPage = (foundCount?: number) => withSession((url) => {
      const offset = Number(url.searchParams.get('_offset') ?? '1');
      return pageResponse(Array.from({ length: 200 }, (_, i) => ({ Amount: String(offset + i), Status: 'Active' })), foundCount);
    });
    const over = await deployStaffDashboard(config(), 'Contacts', fields, fullPage(10001));
    expect(over).toMatchObject({ status: 'ok', complete: false, foundCount: 10001 });
    // The first page already says the set is too large, so no partial rows are gathered.
    if (over.status === 'ok') expect(over.rows).toEqual([]);

    const unknown = await deployStaffDashboard(config(), 'Contacts', fields, fullPage(undefined));
    expect(unknown).toMatchObject({ status: 'ok', complete: false });
    if (unknown.status === 'ok') expect(unknown.rows).toHaveLength(10000);
  });

  it('treats a missing foundCount with a short final page as complete and a failed page as uncertain', async () => {
    const short = await deployStaffDashboard(config(), 'Contacts', fields, withSession((url) =>
      Number(url.searchParams.get('_offset') ?? '1') === 1
        ? pageResponse([{ Amount: '3', Status: 'Lead' }])
        : pageResponse([])));
    expect(short).toMatchObject({ status: 'ok', complete: true });

    const empty = await deployStaffDashboard(config(), 'Contacts', fields, withSession(() =>
      pageResponse([], 0)));
    expect(empty).toMatchObject({ status: 'ok', complete: true, rows: [] });

    let calls = 0;
    const failing = withSession(() => {
      calls += 1;
      if (calls === 2) return new Response('upstream down', { status: 503 });
      return pageResponse(Array.from({ length: 200 }, () => ({ Amount: '1', Status: 'Active' })), 400);
    });
    expect(await deployStaffDashboard(config(), 'Contacts', fields, failing)).toEqual({ status: 'uncertain' });
  });
});
