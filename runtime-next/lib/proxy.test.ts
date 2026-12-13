import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { proxy } from '../proxy';

describe('portal health routing', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('serves release health independently of the FileMaker account', async () => {
    vi.stubEnv('FMWEB_PREVIEW_SESSION', '');
    vi.stubEnv('FMWEB_DATA_API_URL', 'http://private.example');
    vi.stubEnv('FMWEB_DATA_DATABASE', 'example');
    vi.stubEnv('FMWEB_DATA_USERNAME', 'example');
    vi.stubEnv('FMWEB_DATA_PASSWORD', 'example');
    const response = await proxy(new NextRequest('https://portal.example/api/health'));
    expect(response.headers.get('x-middleware-next')).toBe('1');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect((await proxy(new NextRequest('https://portal.example/api/health/other'))).status).toBe(503);
  });

  it('keeps the preview session gate on the health endpoint', async () => {
    vi.stubEnv('FMWEB_PREVIEW_SESSION', 'private-preview');
    const response = await proxy(new NextRequest('http://localhost:3000/api/health', {
      headers: { host: 'localhost:3000' }
    }));
    expect(response.status).toBe(401);
  });
});
