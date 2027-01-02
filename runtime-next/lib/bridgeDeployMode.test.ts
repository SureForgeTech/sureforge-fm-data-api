import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from '../app/api/bridge/[route]/route';

// A deployed portal has no extension to talk to: the bridge is a preview surface. The refusal
// has to name that, because the origin check would refuse the same request with another
// reason and a caller cannot tell the two apart.
const deployed = () => {
  vi.stubEnv('FMWEB_PREVIEW_SESSION', undefined);
  vi.stubEnv('FMWEB_DATA_API_URL', 'https://fm.example.invalid/fmi/data/vLatest');
  vi.stubEnv('FMWEB_DATA_DATABASE', 'Events');
  vi.stubEnv('FMWEB_DATA_USERNAME', 'portal-writer');
  vi.stubEnv('FMWEB_DATA_PASSWORD', 'pw');
};

// A request that is otherwise valid: the host is allowed, the session is not asked for, the
// origin is the one the route serves and the bridge is configured. Only the deploy-mode
// check can refuse it.
const request = () =>
  new NextRequest('http://portal.example.com/api/bridge/find', {
    method: 'POST',
    headers: { host: 'portal.example.com', origin: 'http://portal.example.com' },
    body: '{}'
  });

beforeEach(() => {
  vi.stubEnv('FMWEB_BRIDGE_TOKEN', 'test-private-bridge-token');
  vi.stubEnv('FMWEB_BRIDGE_URL', 'http://127.0.0.1:1234/fm');
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe('the bridge in deployment mode', () => {
  it('refuses a post with the deploy-mode reason, and never calls the extension', async () => {
    deployed();
    const fetcher = vi.fn(async () => Response.json({ data: [] }));
    vi.stubGlobal('fetch', fetcher);
    const response = await POST(request(), { params: Promise.resolve({ route: 'find' }) });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      error: 'The bridge is a preview surface: a deployment has no extension to talk to.'
    });
    expect(fetcher).not.toHaveBeenCalled();
  });
});
