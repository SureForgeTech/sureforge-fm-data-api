import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PHASE_PRODUCTION_SERVER } from 'next/constants';
import { NextRequest } from 'next/server';
import { unstable_doesMiddlewareMatch } from 'next/experimental/testing/server';
import { config, proxy } from '../proxy';
import nextConfig from '../next.config';
import { previewHostAllowed, previewSessionAllowed, sameOrigin } from './preview-security';
import { POST } from '../app/api/bridge/[route]/route';
import { POST as submit } from '../app/api/intake/[id]/route';
import { POST as upload } from '../app/api/intake/[id]/upload/route';
import { GET as list } from '../app/api/portal/[id]/route';
import { GET as detail } from '../app/api/portal/[id]/record/[recordId]/route';
import { GET as staffExport, POST as staffAction } from '../app/api/staff/[id]/route';

let dir: string;
const secret = 'test-private-bridge-canary';
const session = 's'.repeat(64);
const launch = 'l'.repeat(64);
const request = (url: string, cookie?: string, host = '127.0.0.1:3000') => new NextRequest(`http://127.0.0.1:3000${url}`, {
  method: url.startsWith('/api/') ? 'POST' : 'GET',
  headers: { host, origin: 'http://127.0.0.1:3000', ...(cookie ? { cookie: `fmweb_preview=${cookie}` } : {}) },
  ...(url.startsWith('/api/') ? { body: '{"layout":"L"}' } : {})
});

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'preview-auth-'));
  vi.stubEnv('FMWEB_BRIDGE_TOKEN', secret);
  vi.stubEnv('FMWEB_BRIDGE_URL', 'http://127.0.0.1:1234/fm');
  vi.stubEnv('FMWEB_PREVIEW_SESSION', session);
  vi.stubEnv('FMWEB_LAUNCH_CODE', launch);
  vi.stubEnv('FMWEB_LAUNCH_EXPIRES', String(Date.now() + 120000));
  vi.stubEnv('FMWEB_LAUNCH_STATE', path.join(dir, 'used'));
});
afterEach(async () => { vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); await rm(dir, { recursive: true, force: true }); });

describe('A8 private preview', () => {
  it.each(['preview', 'deployment'])('sets protective headers on public, staff, and error responses in %s', async (mode) => {
    if (mode === 'deployment') {
      vi.stubEnv('FMWEB_PREVIEW_SESSION', undefined);
      vi.stubEnv('FMWEB_DATA_API_URL', 'https://fm.example.invalid/fmi/data/vLatest');
      vi.stubEnv('FMWEB_DATA_DATABASE', 'Events');
      vi.stubEnv('FMWEB_DATA_USERNAME', 'portal-writer');
      vi.stubEnv('FMWEB_DATA_PASSWORD', 'pw');
    }
    const pageRequest = (url: string) => mode === 'preview' ? request(url, session) : new NextRequest(`https://portal.example.invalid${url}`);
    for (const url of ['/staff/event-registration', '/portal/event-registration', '/intake/event-registration', '/absent', '/api/portal/list']) {
      const response = await proxy(pageRequest(url));
      expect(response.status).toBe(200);
      expect(response.headers.get('X-Frame-Options')).toBe('DENY');
      expect(response.headers.get('Content-Security-Policy')).toBe("frame-ancestors 'none'");
      expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
      expect(response.headers.get('Referrer-Policy')).toBe('no-referrer');
      expect(response.headers.get('Strict-Transport-Security')).toBe(mode === 'deployment' ? 'max-age=31536000' : null);
    }
    const refused = await proxy(pageRequest('/intake/event-registration?launch=wrong'));
    expect(refused.status).toBe(401);
    expect(refused.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(refused.headers.get('X-Frame-Options')).toBe('DENY');
    const http = await proxy(new NextRequest('http://portal.example.invalid/'));
    expect(http.headers.get('Strict-Transport-Security')).toBeNull();
    if (mode === 'preview') {
      const https = new NextRequest('https://localhost:3000/', { headers: { host: 'localhost:3000', cookie: `fmweb_preview=${session}` } });
      expect((await proxy(https)).headers.get('Strict-Transport-Security')).toBeNull();
    }
  });

  it('configures protective headers before routing and disables the framework header', async () => {
    const settings = await nextConfig(PHASE_PRODUCTION_SERVER);
    expect(settings.poweredByHeader).toBe(false);
    expect(await settings.headers()).toEqual([{ source: '/:path*', headers: [
      { key: 'X-Content-Type-Options', value: 'nosniff' },
      { key: 'Referrer-Policy', value: 'no-referrer' },
      { key: 'X-Frame-Options', value: 'DENY' },
      { key: 'Content-Security-Policy', value: "frame-ancestors 'none'" }
    ] }]);
  });

  it('lets the upload route enforce its limits before Next buffers request bodies', () => {
    expect(unstable_doesMiddlewareMatch({ config, url: '/api/intake/event-registration/upload?field=cv' })).toBe(false);
    expect(unstable_doesMiddlewareMatch({ config, url: '/api/intake/event-registration' })).toBe(true);
    expect(unstable_doesMiddlewareMatch({ config, url: '/api/bridge/find' })).toBe(true);
  });
  it('requires a cookie for pages, assets, and the proxy route', async () => {
    for (const url of ['/', '/layouts/example', '/_next/static/chunk.js', '/api/bridge/find']) {
      expect((await proxy(request(url))).status).toBe(401);
    }
    expect((await POST(request('/api/bridge/find'), { params: Promise.resolve({ route: 'find' }) })).status).toBe(401);
  });
  it('exchanges the code once for a strict HttpOnly cookie and removes the query', async () => {
    const first = await proxy(request(`/?launch=${launch}`));
    expect(first.status).toBe(303);
    expect(first.headers.get('location')).toBe('http://127.0.0.1:3000/');
    expect(first.headers.get('set-cookie')).toContain('HttpOnly');
    expect(first.headers.get('set-cookie')).toContain('SameSite=strict');
    expect(first.headers.get('set-cookie')).toContain('Path=/');
    expect((await proxy(request(`/?launch=${launch}`))).status).toBe(401);
    expect((await proxy(request('/', session))).status).toBe(200);
  });
  it('atomically refuses concurrent reuse, wrong codes and expired launches', async () => {
    expect((await proxy(request('/?launch=wrong'))).status).toBe(401);
    vi.stubEnv('FMWEB_LAUNCH_EXPIRES', String(Date.now() - 1));
    expect((await proxy(request(`/?launch=${launch}`))).status).toBe(401);
    vi.stubEnv('FMWEB_LAUNCH_EXPIRES', String(Date.now() + 120000));
    const result = await Promise.all([proxy(request(`/?launch=${launch}`)), proxy(request(`/?launch=${launch}`))]);
    expect(result.map((r) => r.status).sort()).toEqual([303, 401]);
  });
  it.each(['evil.test:3000', '127.0.0.1:3001', 'localhost.evil:3000'])('rejects wrong Host %s even with a cookie', async (host) => {
    expect((await proxy(request('/', session, host))).status).toBe(403);
    expect((await POST(request('/api/bridge/find', session, host), { params: Promise.resolve({ route: 'find' }) })).status).toBe(403);
  });
  it('adds the token only on the server and returns no upstream headers or secrets', async () => {
    const fetcher = vi.fn(async () => Response.json({ data: [] }, { headers: { 'x-debug': secret } }));
    vi.stubGlobal('fetch', fetcher);
    const response = await POST(request('/api/bridge/find', session), { params: Promise.resolve({ route: 'find' }) });
    expect(response.status).toBe(200);
    expect(fetcher).toHaveBeenCalledWith('http://127.0.0.1:1234/fm/find', expect.objectContaining({ headers: expect.objectContaining({ 'X-FM-Bridge-Token': secret, Origin: 'http://127.0.0.1:3000' }) }));
    expect(await response.text()).not.toContain(secret);
    expect(response.headers.get('x-debug')).toBeNull();
  });
  it('rejects forged/missing Origin, cookies and unknown routes without calling the bridge', async () => {
    const fetcher = vi.fn(); vi.stubGlobal('fetch', fetcher);
    expect((await POST(request('/api/bridge/find', 'wrong'), { params: Promise.resolve({ route: 'find' }) })).status).toBe(401);
    const forged = request('/api/bridge/find', session); forged.headers.set('origin', 'http://evil.test');
    expect((await POST(forged, { params: Promise.resolve({ route: 'find' }) })).status).toBe(403);
    expect((await POST(request('/api/bridge/evil', session), { params: Promise.resolve({ route: 'evil' }) })).status).toBe(404);
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('has no public credential in the client source graph or config', async () => {
    for (const file of ['lib/runtime-data.ts', 'lib/runtime-behavior.ts', 'lib/bridge-client.ts', 'app/layouts/[id]/runtime-layout-client.tsx', 'next.config.ts']) {
      const source = await readFile(path.resolve(file), 'utf8');
      expect(source).not.toMatch(/NEXT_PUBLIC_FMWEB_BRIDGE_TOKEN|process\.env\.FMWEB_BRIDGE_TOKEN|preview-security|bridge-proxy/);
    }
  });

  it('accepts the page it serves over https and closes the bridge in deployment', async () => {
    // A deployed portal is reached over HTTPS: the same-origin check must speak its scheme, or
    // every submission from the page it serves is refused.
    vi.stubEnv('FMWEB_DATA_API_URL', 'https://fm.example.invalid/fmi/data/vLatest');
    vi.stubEnv('FMWEB_DATA_DATABASE', 'Events');
    vi.stubEnv('FMWEB_DATA_USERNAME', 'portal-writer');
    vi.stubEnv('FMWEB_DATA_PASSWORD', 'pw');
    vi.unstubAllEnvs();
    vi.stubEnv('FMWEB_DATA_API_URL', 'https://fm.example.invalid/fmi/data/vLatest');
    vi.stubEnv('FMWEB_DATA_DATABASE', 'Events');
    vi.stubEnv('FMWEB_DATA_USERNAME', 'portal-writer');
    vi.stubEnv('FMWEB_DATA_PASSWORD', 'pw');
    const httpsPost = new NextRequest('https://portal.example.com/api/bridge/find', {
      method: 'POST', headers: { origin: 'https://portal.example.com' }, body: '{}'
    });
    expect(sameOrigin(httpsPost)).toBe(true);
    expect((await POST(httpsPost, { params: Promise.resolve({ route: 'find' }) })).status).toBe(403);
    const httpPost = new NextRequest('http://127.0.0.1:3000/api/bridge/find', {
      method: 'POST', headers: { host: '127.0.0.1:3000', origin: 'http://127.0.0.1:3000' }, body: '{}'
    });
    expect(sameOrigin(httpPost)).toBe(true);
    const crossOrigin = new NextRequest('https://portal.example.com/api/bridge/find', {
      method: 'POST', headers: { origin: 'https://attacker.invalid' }, body: '{}'
    });
    expect(sameOrigin(crossOrigin)).toBe(false);
    vi.unstubAllEnvs();
    vi.stubEnv('FMWEB_PREVIEW_SESSION', session);
  });

  it('a deployed portal is reached over its own host with no preview session', () => {
    // The deployment marker is the server-side account; without it nothing changes and the
    // private preview keeps its host and session gates exactly as they were.
    const deployed = request('/', undefined, 'portal.example.com');
    // The marker is the COMPLETE server-side account: a partial one is not a deployment.
    vi.stubEnv('FMWEB_DATA_API_URL', 'https://fm.example.invalid/fmi/data/vLatest');
    vi.stubEnv('FMWEB_DATA_DATABASE', 'Events');
    vi.stubEnv('FMWEB_DATA_USERNAME', 'portal-writer');
    vi.stubEnv('FMWEB_DATA_PASSWORD', 'pw');
    vi.stubEnv('FMWEB_PREVIEW_SESSION', undefined);
    expect(previewHostAllowed(deployed)).toBe(true);
    expect(previewSessionAllowed(deployed)).toBe(true);
    vi.unstubAllEnvs();
    expect(previewHostAllowed(deployed)).toBe(false);
    expect(previewSessionAllowed(deployed)).toBe(false);
    vi.stubEnv('FMWEB_PREVIEW_SESSION', session);
    expect(previewHostAllowed(deployed)).toBe(false);
    expect(previewSessionAllowed(deployed)).toBe(false);
    vi.unstubAllEnvs();
    vi.stubEnv('FMWEB_BRIDGE_TOKEN', secret);
    vi.stubEnv('FMWEB_BRIDGE_URL', 'http://127.0.0.1:1234/fm');
    vi.stubEnv('FMWEB_PREVIEW_SESSION', session);
    vi.stubEnv('FMWEB_LAUNCH_CODE', launch);
    vi.stubEnv('FMWEB_LAUNCH_EXPIRES', String(Date.now() + 120000));
    vi.stubEnv('FMWEB_LAUNCH_STATE', path.join(dir, 'used'));
  });

  it('keeps an HTTP configuration refusal generic for visitors and actionable for staff operators', async () => {
    vi.stubEnv('FMWEB_PREVIEW_SESSION', undefined);
    vi.stubEnv('FMWEB_ALLOW_INSECURE_DATA_API', undefined);
    vi.stubEnv('FMWEB_DATA_API_URL', 'http://fm.example.invalid/server-only-path');
    vi.stubEnv('FMWEB_DATA_DATABASE', 'Events');
    vi.stubEnv('FMWEB_DATA_USERNAME', 'portal-writer');
    vi.stubEnv('FMWEB_DATA_PASSWORD', 'test-value');
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const visitorError = 'This portal is temporarily unavailable. Try again later.';
      const operatorError = 'FileMaker Data API connection refused because FMWEB_DATA_API_URL uses plain HTTP. Use HTTPS, or set FMWEB_ALLOW_INSECURE_DATA_API=1 for a private network.';
      const context = { params: Promise.resolve({ id: 'event-registration', recordId: 'r1' }) };
      const endpoints = [
        ['POST', '/api/intake/event-registration', submit, visitorError],
        ['POST', '/api/intake/event-registration/upload', upload, visitorError],
        ['GET', '/api/portal/event-registration', list, visitorError],
        ['GET', '/api/portal/event-registration/record/r1', detail, visitorError],
        ['GET', '/api/staff/event-registration', staffExport, operatorError],
        ['POST', '/api/staff/event-registration', staffAction, operatorError]
      ] as const;
      for (const [method, url, handler, error] of endpoints) {
        const request = new NextRequest(`https://portal.example.invalid${url}`, { method });
        for (const response of [await proxy(request), await handler(request, context)]) {
          expect(response.status).toBe(503);
          expect(await response.json()).toEqual({ error });
        }
      }
      const page = await proxy(new NextRequest('https://portal.example.invalid/intake/event-registration'));
      expect(page.status).toBe(503);
      expect(await page.text()).toBe(visitorError);
      expect(log).toHaveBeenCalledExactlyOnceWith(operatorError);
    } finally {
      log.mockRestore();
    }
  });
});
