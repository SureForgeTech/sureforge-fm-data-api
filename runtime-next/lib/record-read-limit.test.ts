import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { eventRegistrationExample } from './registration-example';

vi.mock('./portal-source', () => ({
  portalSourceFor: vi.fn(() => ({
    all: async () => [],
    get: async (recordId: string) => ({ recordId, values: {} })
  }))
}));

const example = eventRegistrationExample();
const mappedLayout = {
  ...example.layout,
  id: 'e4426c4a-22a7-4863-b5cf-1b2e6bca93af',
  fmLayoutName: 'Synthetic Registrations'
};
let root: string;

async function saveForm(id: string, views: object): Promise<void> {
  await writeFile(path.join(root, 'intakes', `${id}.intake.json`),
    JSON.stringify({ ...example.definition, id, layoutId: mappedLayout.id, views }));
}

const publicViews = { list: { fields: ['name'] }, detail: { fields: ['name'] } };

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

it('returns a retryable response when record admission is temporarily unavailable', async () => {
  deployment();
  const { previewIntakes } = await import('./intake-registry');
  const { proxy } = await import('../proxy');
  vi.spyOn(previewIntakes, 'loadForAdmission').mockResolvedValue('capacity');
  for (const route of ['/portal/event-registration', '/api/portal/event-registration']) {
    const response = await proxy(request(route));
    expect(response.status).toBe(503);
    expect(response.headers.get('Retry-After')).toBe('1');
  }
});

beforeEach(async () => {
  // A fresh module registry per test: the budget is process state, exactly as it is in one host.
  vi.resetModules();
  root = await mkdtemp(path.join(tmpdir(), 'fmweb-record-budget-'));
  const runtime = path.join(root, 'runtime-next');
  await mkdir(runtime);
  await mkdir(path.join(root, 'intakes'));
  await mkdir(path.join(root, 'intake-layouts'));
  vi.spyOn(process, 'cwd').mockReturnValue(runtime);
  await writeFile(path.join(root, 'intake-layouts', `${mappedLayout.id}.layout.json`),
    JSON.stringify(mappedLayout));
  await saveForm('event-registration', publicViews);
  await saveForm('other-form', publicViews);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await rm(root, { recursive: true, force: true });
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
    expect((await proxy(request('/portal/other-form'))).status).toBe(429);
    expect((await proxy(request('/api/portal/event-registration/record/r1'))).status).toBe(429);
  });

  it('keeps staff denials and rejected views outside the anonymous budget', async () => {
    deployment();
    vi.stubEnv('FMWEB_LIST_MAX_PER_MINUTE', '1');
    const staff = { fields: ['name'], access: 'staff' };
    await saveForm('staff-only', { list: staff, detail: staff });
    await saveForm('list-only', { list: publicViews.list });
    await saveForm('invalid', { list: { fields: ['not-a-field'] } });
    const { proxy } = await import('../proxy');
    const { GET: list } = await import('../app/api/portal/[id]/route');
    const { GET: detail } = await import('../app/api/portal/[id]/record/[recordId]/route');
    const { portalSourceFor } = await import('./portal-source');
    const rejected = [
      '/portal/staff-only', '/portal/staff-only/record/r1',
      '/api/portal/staff-only', '/api/portal/staff-only/record/r1',
      '/portal/unknown', '/api/portal/suggestion-box', '/portal/invalid',
      '/portal/list-only/record/r1', '/api/portal/list-only/record/r1',
      '/api/portal/event-registration/record/%2F', '/portal/event-registration/record/%zz'
    ];
    for (const url of rejected) {
      expect((await proxy(request(url))).headers.get('x-middleware-next'), url).toBe('1');
    }
    const first = await proxy(request('/api/portal/%65vent-registration/record/r%31'));
    expect(first.status).toBe(200);
    expect((await proxy(request('/portal/event-registration'))).status).toBe(429);

    for (const url of rejected) {
      expect((await proxy(request(url))).headers.get('x-middleware-next'), url).toBe('1');
    }
    expect((await list(request('/api/portal/staff-only'), listContext('staff-only'))).status).toBe(401);
    expect((await detail(request('/api/portal/staff-only/record/r1'), detailContext('staff-only'))).status).toBe(401);
    expect(portalSourceFor).not.toHaveBeenCalled();
  });

  it('uses each explicit view policy independently of the other view and query parameters', async () => {
    deployment();
    vi.stubEnv('FMWEB_LIST_MAX_PER_MINUTE', '1');
    await saveForm('mixed', { list: { fields: ['name'], access: 'staff' }, detail: publicViews.detail });
    const { proxy } = await import('../proxy');

    expect((await proxy(request('/portal/mixed?access=public'))).status).toBe(200);
    expect((await proxy(request('/portal/mixed/record/r1?access=staff'))).status).toBe(200);
    expect((await proxy(request('/api/portal/mixed/record/r2'))).status).toBe(429);
    expect((await proxy(request('/api/portal/mixed'))).status).toBe(200);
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

it('shares the customer read limit across JSON list and detail but keeps each address independent', async () => {
  deployment();
  const view = { access: 'customer', fields: ['name'] };
  await saveForm('event-registration', { customerEmailFieldId: 'email', list: view, detail: view });
  await saveForm('other-form', { customerEmailFieldId: 'email', list: view, detail: view });
  const { requestCustomerCode, verifyCustomerCode, customerCookie } = await import('./customer-session');
  const { GET: list } = await import('../app/api/portal/[id]/route');
  const { GET: detail } = await import('../app/api/portal/[id]/record/[recordId]/route');
  function signIn(address: string) {
    const issued = requestCustomerCode('event-registration', address);
    if (!('challenge' in issued)) throw new Error('No challenge');
    const verified = verifyCustomerCode('event-registration', issued.challenge, issued.code);
    if (!verified || !('token' in verified)) throw new Error('No session');
    return customerCookie(verified.token).split(';')[0]!;
  }
  const alice = signIn('alice-rate@example.test');
  const bob = signIn('bob-rate@example.test');
  const authed = (cookie: string, suffix = '') => new NextRequest(`https://portal.example.invalid/api/portal/event-registration${suffix}`, { headers: { cookie } });
  for (let index = 0; index < 60; index += 1) {
    expect((await list(authed(alice), listContext())).status).toBe(200);
  }
  const refused = await detail(authed(alice, '/record/r1'), detailContext('other-form'));
  expect(refused.status).toBe(429);
  expect(refused.headers.get('Retry-After')).toMatch(/^[1-9]\d*$/);
  expect(await refused.json()).toEqual({ error: 'Too many record requests. Try again shortly.' });
  // A second sign-in with the same address shares the budget.
  expect((await list(authed(signIn('alice-rate@example.test')), listContext())).status).toBe(429);
  const refusedList = await list(authed(alice), listContext());
  expect(refusedList.status).toBe(429);
  expect(refusedList.headers.get('Retry-After')).toMatch(/^[1-9]\d*$/);
  expect(await refusedList.json()).toEqual({ error: 'Too many record requests. Try again shortly.' });
  expect((await list(authed(bob), listContext())).status).toBe(200);
});
