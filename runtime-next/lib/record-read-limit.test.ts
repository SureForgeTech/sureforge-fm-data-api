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

const listRequest = (formId = 'event-registration'): NextRequest =>
  new NextRequest(`https://portal.example.invalid/api/portal/${formId}`);
const detailRequest = (formId = 'event-registration'): NextRequest =>
  new NextRequest(`https://portal.example.invalid/api/portal/${formId}/record/r1`);
const pageRequest = (formId = 'event-registration'): NextRequest =>
  new NextRequest(`https://portal.example.invalid/portal/${formId}`);
const recordPageRequest = (formId = 'event-registration'): NextRequest =>
  new NextRequest(`https://portal.example.invalid/portal/${formId}/record/r1`);
// The route resolves the form from the context, not from the URL: each call must pass the id
// it addresses, or a per-form budget would pass a test that claims to exclude one.
const listContext = (formId = 'event-registration') => ({
  params: Promise.resolve({ id: formId })
});
const detailContext = (formId = 'event-registration') => ({
  params: Promise.resolve({ id: formId, recordId: 'r1' })
});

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

    expect((await list(listRequest(), listContext())).status).toBe(200);
    expect((await list(listRequest(), listContext())).status).toBe(200);
    const refused = await list(listRequest(), listContext());

    expect(refused.status).toBe(429);
    expect(refused.headers.get('Retry-After')).toMatch(/^\d+$/);
    expect(await refused.json()).toEqual({ error: 'Too many record requests. Try again shortly.' });
  });

  it('refuses before it reads anything from the record source', async () => {
    deployment();
    vi.stubEnv('FMWEB_LIST_MAX_PER_MINUTE', '1');
    const { GET: list } = await import('../app/api/portal/[id]/route');
    const { portalSourceFor } = await import('./portal-source');

    expect((await list(listRequest(), listContext())).status).toBe(200);
    expect(portalSourceFor).toHaveBeenCalledTimes(1);

    expect((await list(listRequest(), listContext())).status).toBe(429);
    expect(portalSourceFor).toHaveBeenCalledTimes(1);
  });

  it('counts lists and single records from different forms against one budget', async () => {
    deployment();
    vi.stubEnv('FMWEB_LIST_MAX_PER_MINUTE', '2');
    const { GET: list } = await import('../app/api/portal/[id]/route');
    const { GET: detail } = await import('../app/api/portal/[id]/record/[recordId]/route');

    expect(
      (await list(listRequest('event-registration'), listContext('event-registration'))).status
    ).toBe(200);
    expect((await detail(detailRequest('other-form'), detailContext('other-form'))).status).toBe(
      200
    );
    // A per-form budget would admit these; one budget for the process does not.
    expect((await list(listRequest('third-form'), listContext('third-form'))).status).toBe(429);
    expect((await detail(detailRequest('fourth-form'), detailContext('fourth-form'))).status).toBe(
      429
    );
  });

  it('counts the public record pages against the same budget', async () => {
    deployment();
    vi.stubEnv('FMWEB_LIST_MAX_PER_MINUTE', '2');
    const { proxy } = await import('../proxy');
    const { GET: list } = await import('../app/api/portal/[id]/route');

    // The pages are the documented public surface and read FileMaker themselves.
    expect((await proxy(pageRequest())).status).toBe(200);
    expect((await proxy(recordPageRequest())).status).toBe(200);
    // The JSON route shares what is left of the budget with them.
    expect((await list(listRequest(), listContext())).status).toBe(429);
    const refusedPage = await proxy(pageRequest());
    expect(refusedPage.status).toBe(429);
    expect(refusedPage.headers.get('Retry-After')).toMatch(/^\d+$/);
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
      expect((await list(previewRequest(), listContext())).status).toBe(200);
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

  it('honours the environment override', async () => {
    deployment();
    vi.stubEnv('FMWEB_LIST_MAX_PER_MINUTE', '3');
    const { recordReadRetryAfter } = await import('./intake-rate-limit');
    const now = 2_000_000;

    expect(recordReadRetryAfter(now)).toBe(0);
    expect(recordReadRetryAfter(now)).toBe(0);
    expect(recordReadRetryAfter(now)).toBe(0);
    expect(recordReadRetryAfter(now)).toBeGreaterThan(0);
  });

  it('falls back to the documented default, not to a smaller one, when the value is unusable', async () => {
    deployment();
    vi.stubEnv('FMWEB_LIST_MAX_PER_MINUTE', '120/min');
    const { recordReadRetryAfter } = await import('./intake-rate-limit');
    const now = 3_000_000;

    // The intake limiter's own default is 60; this budget must not inherit it.
    for (let admitted = 0; admitted < 120; admitted += 1) {
      expect(recordReadRetryAfter(now)).toBe(0);
    }
    expect(recordReadRetryAfter(now)).toBeGreaterThan(0);
  });
});
