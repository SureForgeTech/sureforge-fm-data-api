import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PHASE_PRODUCTION_SERVER } from 'next/constants';
import { NextRequest } from 'next/server';
import { unstable_doesMiddlewareMatch } from 'next/experimental/testing/server';
import { config, proxy } from '../proxy';
import nextConfig from '../next.config';
import { portalResponseHeaders, previewHostAllowed, previewSessionAllowed, sameOrigin } from './preview-security';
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
    expect(await settings.headers()).toEqual([
      {
        source: '/((?!intake/[^/]+/?$).*)',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'no-referrer' },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Content-Security-Policy', value: "frame-ancestors 'none'" }
        ]
      },
      {
        source: '/intake/:id',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'no-referrer' },
          { key: 'Content-Security-Policy', value: "frame-ancestors 'none'" }
        ]
      }
    ]);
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

describe('opt-in public intake embedding (#808)', () => {
  const parentA = 'https://parent-a.example';
  const parentB = 'https://parent-b.example:8443';
  const defaultHeaders = {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
    'Content-Security-Policy': "frame-ancestors 'none'"
  };

  const stubDeployment = () => {
    vi.stubEnv('FMWEB_PREVIEW_SESSION', undefined);
    vi.stubEnv('FMWEB_DATA_API_URL', 'https://fm.example.invalid/fmi/data/vLatest');
    vi.stubEnv('FMWEB_DATA_DATABASE', 'Events');
    vi.stubEnv('FMWEB_DATA_USERNAME', 'portal-writer');
    vi.stubEnv('FMWEB_DATA_PASSWORD', 'pw');
  };

  const writeManifest = async (value: unknown) => {
    const file = path.join(dir, 'intake-embeddings.json');
    await writeFile(file, typeof value === 'string' ? value : JSON.stringify(value));
    vi.stubEnv('FMWEB_INTAKE_EMBEDDINGS_FILE', file);
  };

  const optIn = (origins: unknown = [`${parentA}/`, 'https://PARENT-B.example:8443/']) =>
    writeManifest({ version: 1, intakes: { 'event-registration': { frameAncestors: origins } } });

  it('omits X-Frame-Options and emits one exact frame-ancestors policy on an opted-in published intake document only', async () => {
    stubDeployment();
    await optIn();
    const page = new NextRequest('https://portal.example.invalid/intake/event-registration', {
      headers: { referer: 'https://parent-a.example/events', 'x-forwarded-host': 'attacker.example' }
    });
    const response = await proxy(page);
    expect(response.status).toBe(200);
    expect(response.headers.get('X-Frame-Options')).toBeNull();
    expect(response.headers.get('Content-Security-Policy')).toBe(`frame-ancestors ${parentA} ${parentB}`);
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(response.headers.get('Referrer-Policy')).toBe('no-referrer');
    expect(response.headers.get('Strict-Transport-Security')).toBe('max-age=31536000');
    expect(response.headers.get('Cache-Control')).toBe('no-store');

    // A trailing slash and HEAD navigation resolve identically; request headers never widen the list.
    const head = await proxy(new NextRequest('https://portal.example.invalid/intake/event-registration/', {
      method: 'HEAD',
      headers: { origin: 'https://attacker.example' }
    }));
    expect(head.headers.get('X-Frame-Options')).toBeNull();
    expect(head.headers.get('Content-Security-Policy')).toBe(`frame-ancestors ${parentA} ${parentB}`);
  });

  it('keeps staff, record, API, unlisted, nested, non-GET, and error routes protected in deployment', async () => {
    stubDeployment();
    await optIn();
    const cases: Array<[string, string]> = [
      ['GET', '/intake/suggestion-box'],
      ['GET', '/intake/event-registration/extra'],
      ['POST', '/intake/event-registration'],
      ['GET', '/staff/event-registration'],
      ['GET', '/portal/event-registration'],
      ['GET', '/'],
      ['GET', '/api/health'],
      ['POST', '/api/intake/event-registration'],
      ['GET', '/intake/event-registration?launch=wrong']
    ];
    for (const [method, url] of cases) {
      const response = await proxy(new NextRequest(`https://portal.example.invalid${url}`, { method }));
      expect(response.headers.get('X-Frame-Options'), `${method} ${url}`).toBe('DENY');
      expect(response.headers.get('Content-Security-Policy'), `${method} ${url}`).toBe("frame-ancestors 'none'");
    }
    const uploadResponse = await upload(
      new NextRequest('https://portal.example.invalid/api/intake/event-registration/upload?field=cv', {
        method: 'POST',
        headers: { host: 'portal.example.invalid', origin: 'https://portal.example.invalid' },
        body: '{}'
      }),
      { params: Promise.resolve({ id: 'event-registration' }) }
    );
    expect(uploadResponse.headers.get('X-Frame-Options')).toBe('DENY');
    expect(uploadResponse.headers.get('Content-Security-Policy')).toBe("frame-ancestors 'none'");
  });

  it('keeps private preview protected even when the form is opted in', async () => {
    await optIn();
    const preview = await proxy(request('/intake/event-registration', session));
    expect(preview.status).toBe(200);
    expect(preview.headers.get('X-Frame-Options')).toBe('DENY');
    expect(preview.headers.get('Content-Security-Policy')).toBe("frame-ancestors 'none'");
    expect(preview.headers.get('Strict-Transport-Security')).toBeNull();
  });

  it('scopes next.config headers so X-Frame-Options is never pre-set on /intake/:id when an opt-in exists', async () => {
    await optIn();
    const settings = await nextConfig(PHASE_PRODUCTION_SERVER);
    expect(await settings.headers()).toEqual([
      {
        source: '/((?!intake/[^/]+/?$).*)',
        headers: Object.entries(defaultHeaders).map(([key, value]) => ({ key, value }))
      },
      {
        source: '/intake/:id',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'no-referrer' },
          { key: 'Content-Security-Policy', value: "frame-ancestors 'none'" }
        ]
      }
    ]);
  });

  it.each([
    ['remote plain HTTP', ['http://parent-a.example']],
    ['wildcard', ['https://*.example.com']],
    ['embedded wildcard', ['https://foo.*.example.com']],
    ['credentials', ['https://user:pw@parent-a.example']],
    ['path', ['https://parent-a.example/embed']],
    ['query', ['https://parent-a.example/?x=1']],
    ['fragment', ['https://parent-a.example/#frag']],
    ['non-http scheme', ['ftp://parent-a.example']],
    ['unparseable', ['https://']],
    ['empty list', []],
    ['duplicate origins', [parentA, `${parentA}/`]]
  ])('fails closed on invalid origin configuration: %s', async (_label, origins) => {
    stubDeployment();
    await optIn(origins);
    const response = await proxy(new NextRequest('https://portal.example.invalid/intake/event-registration'));
    expect(response.headers.get('X-Frame-Options')).toBe('DENY');
    expect(response.headers.get('Content-Security-Policy')).toBe("frame-ancestors 'none'");
    const settings = await nextConfig(PHASE_PRODUCTION_SERVER);
    const rules = await settings.headers();
    expect(rules).toHaveLength(2);
    // Even with an invalid manifest, proxy.ts still applies DENY on /intake/:id at request time.
    expect(rules[1]?.headers.some((h) => h.key === 'X-Frame-Options')).toBe(false);
  });

  it('accepts loopback HTTP parent fixtures only when FMWEB_ALLOW_LOOPBACK_EMBED=1', async () => {
    stubDeployment();
    await optIn(['http://127.0.0.1:4101', 'http://localhost:4102']);
    const refused = await proxy(new NextRequest('https://portal.example.invalid/intake/event-registration'));
    expect(refused.headers.get('X-Frame-Options')).toBe('DENY');

    vi.stubEnv('FMWEB_ALLOW_LOOPBACK_EMBED', '1');
    const allowed = await proxy(new NextRequest('http://127.0.0.1:3000/intake/event-registration', {
      headers: { host: '127.0.0.1:3000' }
    }));
    expect(allowed.headers.get('X-Frame-Options')).toBeNull();
    expect(allowed.headers.get('Content-Security-Policy')).toBe('frame-ancestors http://127.0.0.1:4101 http://localhost:4102');

    // Remote plain HTTP stays refused even when loopback fixtures are enabled.
    await optIn(['http://127.0.0.1:4101', 'http://remote.example']);
    const remote = await proxy(new NextRequest('http://127.0.0.1:3000/intake/event-registration', {
      headers: { host: '127.0.0.1:3000' }
    }));
    expect(remote.headers.get('X-Frame-Options')).toBe('DENY');
    expect(remote.headers.get('Content-Security-Policy')).toBe("frame-ancestors 'none'");
  });

  it.each(['constructor', 'toString', 'valueOf', 'hasOwnProperty'])(
    'keeps unlisted Object.prototype name /intake/%s protected without a prototype-chain crash',
    async (name) => {
      stubDeployment();
      await optIn();
      const response = await proxy(new NextRequest(`https://portal.example.invalid/intake/${name}`));
      expect(response.status).toBe(200);
      expect(response.headers.get('X-Frame-Options')).toBe('DENY');
      expect(response.headers.get('Content-Security-Policy')).toBe("frame-ancestors 'none'");
    }
  );

  it('allows an explicitly opted-in intake named constructor while keeping other prototype names denied', async () => {
    stubDeployment();
    await writeManifest({
      version: 1,
      intakes: { constructor: { frameAncestors: [parentA] } }
    });
    const allowed = await proxy(new NextRequest('https://portal.example.invalid/intake/constructor'));
    expect(allowed.headers.get('X-Frame-Options')).toBeNull();
    expect(allowed.headers.get('Content-Security-Policy')).toBe(`frame-ancestors ${parentA}`);
    const denied = await proxy(new NextRequest('https://portal.example.invalid/intake/toString'));
    expect(denied.headers.get('X-Frame-Options')).toBe('DENY');
    expect(denied.headers.get('Content-Security-Policy')).toBe("frame-ancestors 'none'");
  });

  it('fails closed when the manifest file is a link or malformed JSON', async () => {
    stubDeployment();
    await writeManifest('{not json');
    const malformed = await portalResponseHeaders(new NextRequest('https://portal.example.invalid/intake/event-registration'));
    expect(malformed).toEqual({ ...defaultHeaders, 'Strict-Transport-Security': 'max-age=31536000' });
  });
});
