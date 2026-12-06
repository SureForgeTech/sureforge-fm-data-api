import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createServer, request as httpRequest, ServerResponse, IncomingMessage } from 'node:http';
import { Socket } from 'node:net';
import { answerFailedRequest, createPreviewLandingRedirect, previewGateStatus } from './preview-gate.mjs';

const session = 's'.repeat(64);
const request = (url: string, cookie?: string, host = '127.0.0.1:3000', method = 'GET', origin?: string) =>
  ({ url, method, headers: { host, ...(cookie ? { cookie } : {}), ...(origin !== undefined ? { origin } : {}) } });
const devEndpoints = ['/_next/hmr', '/_next/webpack-hmr', '/_next/static/chunks/main.js', '/__nextjs_original-stack-frames', '/__nextjs_source-map?launch=x', '/_next/webpack-hmr?launch=x'];

describe('private preview gate in front of Next', () => {
  it.each(devEndpoints)('refuses %s without the session cookie, as a request and as a WebSocket upgrade', (url) => {
    expect(previewGateStatus(request(url), session)).toBe(401);
    expect(previewGateStatus(request(url), session, true)).toBe(401);
    expect(previewGateStatus(request(url, 'fmweb_preview=wrong'), session, true)).toBe(401);
    expect(previewGateStatus(request(url, `other=${session}`), session, true)).toBe(401);
  });

  it.each(devEndpoints)('lets %s through with the session cookie', (url) => {
    expect(previewGateStatus(request(url, `theme=dark; fmweb_preview=${session}`), session)).toBe(200);
    expect(previewGateStatus(request(url, `fmweb_preview=${session}`), session, true)).toBe(200);
  });

  it('refuses another Host even with the cookie', () => {
    expect(previewGateStatus(request('/', `fmweb_preview=${session}`, 'evil.example:3000'), session)).toBe(403);
    expect(previewGateStatus(request('/_next/webpack-hmr', `fmweb_preview=${session}`, 'evil.example'), session, true)).toBe(403);
  });

  it('refuses a WebSocket upgrade from a page on another site even with the cookie', () => {
    const cookie = `fmweb_preview=${session}`;
    for (const origin of ['http://evil.example', 'https://127.0.0.1:3000', 'http://127.0.0.1:3001', 'null', ''])
      expect(previewGateStatus(request('/_next/webpack-hmr', cookie, '127.0.0.1:3000', 'GET', origin), session, true)).toBe(403);
    for (const origin of ['http://127.0.0.1:3000', 'http://localhost:3000'])
      expect(previewGateStatus(request('/_next/webpack-hmr', cookie, '127.0.0.1:3000', 'GET', origin), session, true)).toBe(200);
    // Only upgrades are checked; ordinary requests are left to the cookie and Host checks.
    expect(previewGateStatus(request('/', cookie, '127.0.0.1:3000', 'GET', 'http://evil.example'), session)).toBe(200);
  });

  it('lets only the first page load with a launch code through without the cookie', () => {
    expect(previewGateStatus(request('/?launch=abc'), session)).toBe(200);
    expect(previewGateStatus(request('/'), session)).toBe(401);
    expect(previewGateStatus(request('/?other=1'), session)).toBe(401);
    expect(previewGateStatus(request('/?launch=abc', undefined, '127.0.0.1:3000', 'POST'), session)).toBe(401);
    expect(previewGateStatus(request('/?launch=abc'), session, true)).toBe(401);
    expect(previewGateStatus(request('//_next/webpack-hmr?launch=abc'), session)).toBe(401);
    expect(previewGateStatus(request('http://127.0.0.1:3000/_next/x?launch=abc'), session)).toBe(401);
  });

  it('refuses everything when no session was configured', () => {
    expect(previewGateStatus(request('/', 'fmweb_preview='), undefined)).toBe(401);
    expect(previewGateStatus(request('/', 'fmweb_preview=undefined'), undefined)).toBe(401);
  });

  it('is wired in front of both requests and upgrades, and Next gets no server to listen on itself', async () => {
    const server = await readFile(path.resolve(__dirname, '../preview-server.mjs'), 'utf8');
    expect(server).toContain('httpServer: gatedUpgrades');
    expect(server).not.toContain('getUpgradeHandler');
    expect(server).not.toContain('void handle(');
    expect(server).toMatch(/handle\(request, response\)\.catch\([\s\S]*?answerFailedRequest\(response\)/);
    expect(server.match(/previewGateStatus\(request, session(?:, true)?\)/g)).toHaveLength(2);
    expect(server.indexOf('previewGateStatus(request, session)')).toBeLessThan(server.indexOf('handle(request, response)'));
    expect(server.indexOf('previewGateStatus(request, session, true)')).toBeLessThan(server.indexOf("gatedUpgrades.emit('upgrade', request, socket, head)"));
  });
});

describe('private preview intake landing', () => {
  const authenticated = (url = '/', method = 'GET') => request(url, `fmweb_preview=${session}`, '127.0.0.1:3000', method);

  it('waits for launch redemption, redirects to the form, then permits later homepage visits', () => {
    const redirect = createPreviewLandingRedirect(session, 'event-registration');
    expect(redirect(request('/?launch=abc'))).toBeUndefined();
    expect(redirect(request('/'))).toBeUndefined();
    expect(redirect(authenticated())).toBe('/intake/event-registration');
    expect(redirect(authenticated())).toBeUndefined();
  });

  it('does not consume the landing on another route, query, method, Host or wrong session', () => {
    const redirect = createPreviewLandingRedirect(session, 'event-registration');
    for (const denied of [
      authenticated('/_next/static/file.js'), authenticated('/intake/event-registration'),
      authenticated('/?other=1'), authenticated('/?launch=abc'), authenticated('/', 'POST'),
      request('/', 'fmweb_preview=wrong'), request('/', `fmweb_preview=${session}`, 'evil.example:3000')
    ]) expect(redirect(denied)).toBeUndefined();
    expect(redirect(authenticated())).toBe('/intake/event-registration');
  });

  it.each([undefined, '', '../escape', '//evil.example', 'event-registration?next=evil', 'Upper', 'a\n', 'a\u2028', 'a'.repeat(65)])('ignores absent or unsafe intake id %s', (id) => {
    expect(createPreviewLandingRedirect(session, id)(authenticated())).toBeUndefined();
  });

  it('cannot redirect when no session is configured', () => {
    expect(createPreviewLandingRedirect(undefined, 'event-registration')(authenticated())).toBeUndefined();
  });

  it('wires the landing after the request gate and before Next handles the request', async () => {
    const server = await readFile(path.resolve(__dirname, '../preview-server.mjs'), 'utf8');
    expect(server).toContain('createPreviewLandingRedirect(session, process.env.FMWEB_PREVIEW_INTAKE_ID)');
    expect(server.indexOf('previewGateStatus(request, session)')).toBeLessThan(server.indexOf('landingRedirect(request)'));
    expect(server.indexOf('landingRedirect(request)')).toBeLessThan(server.indexOf('handle(request, response)'));
    expect(server).toContain("response.writeHead(303, { ...protectiveHeaders, Location: destination, 'Cache-Control': 'no-store' })");
  });
});

describe('answer for a page that failed to render', () => {
  const fresh = () => new ServerResponse(new IncomingMessage(new Socket()));

  it('replaces headers Next set but did not send with a plain 500', () => {
    const response = fresh();
    response.setHeader('Content-Encoding', 'gzip');
    response.setHeader('Content-Length', '999');
    answerFailedRequest(response);
    expect(response.statusCode).toBe(500);
    expect(response.getHeader('content-encoding')).toBeUndefined();
    expect(response.getHeader('content-length')).toBeUndefined();
    expect(response.getHeader('content-type')).toBe('text/plain; charset=utf-8');
    expect(response.getHeader('cache-control')).toBe('no-store');
    expect(response.getHeader('x-content-type-options')).toBe('nosniff');
    expect(response.getHeader('referrer-policy')).toBe('strict-origin-when-cross-origin');
    expect(response.getHeader('x-frame-options')).toBe('DENY');
    expect(response.getHeader('content-security-policy')).toBe("frame-ancestors 'none'");
    expect(response.writableEnded).toBe(true);
  });

  it('ends the connection instead of appending text after part of the page went out', () => {
    const response = fresh();
    response.writeHead(200, { 'Content-Type': 'text/html' });
    const destroy = vi.spyOn(response, 'destroy');
    const end = vi.spyOn(response, 'end');
    answerFailedRequest(response);
    expect(destroy).toHaveBeenCalledOnce();
    expect(end).not.toHaveBeenCalled();
    expect(response.statusCode).toBe(200);
  });

  it('leaves a finished reply alone', () => {
    const response = fresh();
    response.end('done');
    const destroy = vi.spyOn(response, 'destroy');
    const writeHead = vi.spyOn(response, 'writeHead');
    answerFailedRequest(response);
    expect(destroy).not.toHaveBeenCalled();
    expect(writeHead).not.toHaveBeenCalled();
  });

  it('sends the 500 and message over a real connection', async () => {
    const server = createServer((_req, res) => { res.setHeader('Content-Encoding', 'gzip'); answerFailedRequest(res); });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as { port: number };
    try {
      const reply = await new Promise<{ status?: number; encoding?: string; body: string }>((resolve, reject) => {
        httpRequest({ host: '127.0.0.1', port, path: '/' }, (res) => {
          let body = '';
          res.setEncoding('utf8').on('data', (chunk) => { body += chunk; }).on('end', () =>
            resolve({ status: res.statusCode, encoding: res.headers['content-encoding'], body }));
        }).on('error', reject).end();
      });
      expect(reply).toEqual({ status: 500, encoding: undefined, body: 'This page failed to load. Reload it, or start the preview again from VS Code.' });
    } finally {
      server.close();
    }
  });
});
