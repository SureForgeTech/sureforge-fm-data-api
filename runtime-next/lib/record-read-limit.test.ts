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

const request = (path: string): NextRequest =>
  new NextRequest(`https://portal.example.invalid${path}`);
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

describe('the record-read budget', () => {
  it('counts page reads and refuses the one over the budget with Retry-After', async () => {
    deployment();
    vi.stubEnv('FMWEB_LIST_MAX_PER_MINUTE', '2');
    const { proxy } = await import('../proxy');

    expect((await proxy(request('/portal/event-registration'))).status).toBe(200);
    expect((await proxy(request('/portal/event-registration/record/r1'))).status).toBe(200);
    const refused = await proxy(request('/portal/event-registration'));

    expect(refused.status).toBe(429);
    expect(refused.headers.get('Retry-After')).toMatch(/^[1-9]\d*$/);
    expect(await refused.text()).toBe('Too many record requests. Try again shortly.');
  });

  it('answers a JSON record read over the budget with a JSON 429', async () => {
    deployment();
    vi.stubEnv('FMWEB_LIST_MAX_PER_MINUTE', '1');
    const { proxy } = await import('../proxy');

    expect((await proxy(request('/api/portal/event-registration'))).status).toBe(200);
    const refused = await proxy(request('/api/portal/event-registration/record/r1'));

    expect(refused.status).toBe(429);
    expect(refused.headers.get('Retry-After')).toMatch(/^[1-9]\d*$/);
    expect(await refused.json()).toEqual({ error: 'Too many record requests. Try again shortly.' });
  });

  it('counts pages and JSON routes from different forms against one budget', async () => {
    deployment();
    vi.stubEnv('FMWEB_LIST_MAX_PER_MINUTE', '2');
    const { proxy } = await import('../proxy');

    expect((await proxy(request('/portal/event-registration'))).status).toBe(200);
    expect((await proxy(request('/api/portal/other-form'))).status).toBe(200);
    // A per-form budget would admit these; one budget for the process does not.
    expect((await proxy(request('/portal/third-form'))).status).toBe(429);
    expect((await proxy(request('/api/portal/fourth-form/record/r1'))).status).toBe(429);
  });

  it('is counted only at the proxy: the route handlers do not count', async () => {
    deployment();
    vi.stubEnv('FMWEB_LIST_MAX_PER_MINUTE', '2');
    const { GET: list } = await import('../app/api/portal/[id]/route');
    const { GET: detail } = await import('../app/api/portal/[id]/record/[recordId]/route');
    const { portalSourceFor } = await import('./portal-source');

    // A production build gives the proxy and the handlers separate module state, so a handler
    // that counted would give the process a second budget.
    for (let attempt = 0; attempt < 5; attempt += 1) {
      expect((await list(request('/api/portal/event-registration'), listContext())).status).toBe(
        200
      );
      expect(
        (await detail(request('/api/portal/event-registration/record/r1'), detailContext())).status
      ).toBe(200);
    }
    expect(portalSourceFor).toHaveBeenCalledTimes(10);
  });

  it('does not limit the loopback preview', async () => {
    vi.stubEnv('FMWEB_PREVIEW_SESSION', SESSION);
    vi.stubEnv('FMWEB_LIST_MAX_PER_MINUTE', '1');
    const { proxy } = await import('../proxy');
    const previewRequest = (path: string): NextRequest =>
      new NextRequest(`http://127.0.0.1:3000${path}`, {
        headers: { host: '127.0.0.1:3000', cookie: `fmweb_preview=${SESSION}` }
      });

    for (let attempt = 0; attempt < 5; attempt += 1) {
      expect((await proxy(previewRequest('/portal/event-registration'))).status).toBe(200);
      expect((await proxy(previewRequest('/api/portal/event-registration'))).status).toBe(200);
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
