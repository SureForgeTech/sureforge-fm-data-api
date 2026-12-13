import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

// Synthetic identifiers only: no real portal, record or host from any deployment.
vi.mock('./intake-registry', async () => {
  const { eventRegistrationExample } = await import('./registration-example');
  const app = eventRegistrationExample();
  const definition = {
    ...app.definition,
    views: { list: { fields: ['name'] }, detail: { fields: ['name'] } }
  };
  return { previewIntakes: { load: async () => ({ definition, layout: app.layout }) } };
});
vi.mock('./portal-source', () => ({ portalSourceFor: vi.fn(() => ({})) }));
vi.mock('./portal-views', () => ({
  portalView: () => ({ access: 'public' }),
  portalList: async () => ({ records: [], total: 0 }),
  portalDetail: async () => ({ status: 'ok', record: { recordId: 'r1', values: {} } })
}));

const SESSION = 's'.repeat(64);

const deployment = (): void => {
  vi.stubEnv('FMWEB_PREVIEW_SESSION', undefined);
  vi.stubEnv('FMWEB_DATA_API_URL', 'https://fm.example.invalid/fmi/data/vLatest');
  vi.stubEnv('FMWEB_DATA_DATABASE', 'Events');
  vi.stubEnv('FMWEB_DATA_USERNAME', 'portal-writer');
  vi.stubEnv('FMWEB_DATA_PASSWORD', 'pw');
};

const listRequest = (): NextRequest => new NextRequest('https://portal.example.invalid/api/portal/event-registration');
const detailRequest = (): NextRequest =>
  new NextRequest('https://portal.example.invalid/api/portal/event-registration/record/r1');
const listContext = { params: Promise.resolve({ id: 'event-registration' }) };
const detailContext = { params: Promise.resolve({ id: 'event-registration', recordId: 'r1' }) };

beforeEach(() => {
  // A fresh module registry per test: the budget is process state, exactly as it is in one host.
  vi.resetModules();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('the deployment-wide record-read budget', () => {
  it('answers while the budget lasts and refuses with Retry-After after it', async () => {
    deployment();
    vi.stubEnv('FMWEB_LIST_MAX_PER_MINUTE', '2');
    const { GET: list } = await import('../app/api/portal/[id]/route');

    expect((await list(listRequest(), listContext)).status).toBe(200);
    expect((await list(listRequest(), listContext)).status).toBe(200);
    const refused = await list(listRequest(), listContext);

    expect(refused.status).toBe(429);
    expect(refused.headers.get('Retry-After')).toMatch(/^\d+$/);
    expect(await refused.json()).toEqual({ error: 'Too many record requests. Try again shortly.' });
  });

  it('refuses before it reads anything from the record source', async () => {
    deployment();
    vi.stubEnv('FMWEB_LIST_MAX_PER_MINUTE', '1');
    const { GET: list } = await import('../app/api/portal/[id]/route');
    const { portalSourceFor } = await import('./portal-source');

    expect((await list(listRequest(), listContext)).status).toBe(200);
    expect(portalSourceFor).toHaveBeenCalledTimes(1);

    expect((await list(listRequest(), listContext)).status).toBe(429);
    expect(portalSourceFor).toHaveBeenCalledTimes(1);
  });

  it('counts lists and single records against one budget, so many forms cannot multiply it', async () => {
    deployment();
    vi.stubEnv('FMWEB_LIST_MAX_PER_MINUTE', '2');
    const { GET: list } = await import('../app/api/portal/[id]/route');
    const { GET: detail } = await import('../app/api/portal/[id]/record/[recordId]/route');

    expect((await list(listRequest(), listContext)).status).toBe(200);
    expect((await detail(detailRequest(), detailContext)).status).toBe(200);
    // Whichever route the third read takes, the budget is spent.
    expect((await list(listRequest(), listContext)).status).toBe(429);
    expect((await detail(detailRequest(), detailContext)).status).toBe(429);
  });

  it('does not limit the loopback preview', async () => {
    vi.stubEnv('FMWEB_PREVIEW_SESSION', SESSION);
    vi.stubEnv('FMWEB_LIST_MAX_PER_MINUTE', '1');
    const { GET: list } = await import('../app/api/portal/[id]/route');
    const previewRequest = (): NextRequest =>
      new NextRequest('http://127.0.0.1:3000/api/portal/event-registration', {
        headers: { host: '127.0.0.1:3000', cookie: `fmweb_preview=${SESSION}` }
      });

    for (let attempt = 0; attempt < 5; attempt += 1) {
      expect((await list(previewRequest(), listContext)).status).toBe(200);
    }
  });

  it('defaults to 120 reads a minute', async () => {
    deployment();
    const { recordReadRetryAfter } = await import('./intake-rate-limit');
    const now = 1_000_000;

    for (let admitted = 0; admitted < 120; admitted += 1) {
      expect(recordReadRetryAfter(now)).toBe(0);
    }
    expect(recordReadRetryAfter(now)).toBeGreaterThan(0);
  });

  it('honours the environment override and ignores an unusable one', async () => {
    deployment();
    vi.stubEnv('FMWEB_LIST_MAX_PER_MINUTE', '3');
    const first = await import('./intake-rate-limit');
    const now = 2_000_000;
    expect(first.recordReadRetryAfter(now)).toBe(0);
    expect(first.recordReadRetryAfter(now)).toBe(0);
    expect(first.recordReadRetryAfter(now)).toBe(0);
    expect(first.recordReadRetryAfter(now)).toBeGreaterThan(0);

    vi.resetModules();
    vi.stubEnv('FMWEB_LIST_MAX_PER_MINUTE', 'not a number');
    const second = await import('./intake-rate-limit');
    // The default budget applies again rather than an unusable one.
    expect(second.recordReadRetryAfter(now)).toBe(0);
  });
});
