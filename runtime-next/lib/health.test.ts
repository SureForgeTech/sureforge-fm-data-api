import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PHASE_PRODUCTION_BUILD, PHASE_PRODUCTION_SERVER } from 'next/constants';
import config from '../next.config';
import { GET } from '../app/api/health/route';

describe('GET /api/health', () => {
  let generatedRoot: string;
  let metadata: string;

  beforeEach(async () => {
    generatedRoot = await mkdtemp(path.join(tmpdir(), 'fmweb-health-'));
    const runtime = path.join(generatedRoot, 'runtime-next');
    await mkdir(runtime);
    vi.spyOn(process, 'cwd').mockReturnValue(runtime);
    metadata = path.join(generatedRoot, 'portal.meta.json');
    vi.stubEnv('FMWEB_PREVIEW_SESSION', undefined);
    vi.stubEnv('FMWEB_BUILD_RELEASE_VERSION', undefined);
    vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Health contacted FileMaker'); }));
    vi.stubEnv('FMWEB_DATA_API_URL', 'https://private.example.invalid');
    vi.stubEnv('FMWEB_DATA_DATABASE', 'private-example');
    vi.stubEnv('FMWEB_DATA_USERNAME', 'example-user');
    vi.stubEnv('FMWEB_DATA_PASSWORD', 'example-only');
  });

  afterEach(async () => {
    expect(fetch).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await rm(generatedRoot, { recursive: true, force: true });
  });

  async function buildVersion(): Promise<void> {
    const build = await config(PHASE_PRODUCTION_BUILD);
    vi.stubEnv('FMWEB_BUILD_RELEASE_VERSION', build.env.FMWEB_BUILD_RELEASE_VERSION);
  }

  async function expectHealth(version: string, status = 200): Promise<void> {
    const response = GET();
    expect(response.status).toBe(status);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({ ok: status === 200, version });
  }

  it('keeps the build version before and after metadata edits and a server config reload', async () => {
    await writeFile(metadata, JSON.stringify({
      version: '1.2.3-rc.1+build.2', environmentId: 'private-staging', builtAt: 'yesterday'
    }));
    await buildVersion();
    await expectHealth('1.2.3-rc.1+build.2');
    await writeFile(metadata, '{"version":"2.0.0"}');
    await expectHealth('1.2.3-rc.1+build.2');
    const start = await config(PHASE_PRODUCTION_SERVER);
    expect(start.env.FMWEB_BUILD_RELEASE_VERSION).toBe('unknown');
    await expectHealth('1.2.3-rc.1+build.2');
    await buildVersion();
    await expectHealth('2.0.0');
  });

  it.each(['incomplete previous config', 'missing config', 'refused HTTP'])(
    'returns a generic 503 with the build version for %s', async (kind) => {
      await writeFile(metadata, '{"version":"1"}');
      await buildVersion();
      vi.stubEnv('FMWEB_ALLOW_INSECURE_DATA_API', undefined);
      if (kind === 'refused HTTP') {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        vi.stubEnv('FMWEB_DATA_API_URL', 'http://private.example.invalid');
      } else {
        vi.stubEnv('FMWEB_DATA_PASSWORD', undefined);
        if (kind === 'missing config') {
          vi.stubEnv('FMWEB_DATA_API_URL', undefined);
          vi.stubEnv('FMWEB_DATA_DATABASE', undefined);
          vi.stubEnv('FMWEB_DATA_USERNAME', undefined);
        }
      }
      await expectHealth('1', 503);
    }
  );

  it.each(['https://private.example.invalid?', 'https://private.example.invalid#', 'https://private.example.invalid '])(
    'rejects unusable endpoint roots (%#)', async (endpoint) => {
      vi.stubEnv('FMWEB_DATA_API_URL', endpoint);
      await expectHealth('unknown', 503);
    }
  );

  it('answers a gated preview without a deployment account', async () => {
    vi.stubEnv('FMWEB_PREVIEW_SESSION', 'synthetic');
    vi.stubEnv('FMWEB_DATA_PASSWORD', undefined);
    await expectHealth('unknown');
  });

  it('returns unknown without release metadata', async () => {
    await buildVersion();
    await expectHealth('unknown');
  });

  it.each([
    '{invalid', 'null', '{}', '[]', '{"version":false}', '{"version":""}',
    '{"version":"https://private.example.invalid"}', JSON.stringify({ version: 'x'.repeat(129) }),
    JSON.stringify({ version: '1.0', extra: 'x'.repeat(16384) })
  ])('returns unknown for invalid metadata (case %#)', async (contents) => {
    await writeFile(metadata, contents);
    await buildVersion();
    await expectHealth('unknown');
  });

  it.skipIf(process.platform === 'win32')('does not follow metadata symlinks', async () => {
    const target = path.join(generatedRoot, 'other.json');
    await writeFile(target, '{"version":"private"}');
    await symlink(target, metadata);
    await buildVersion();
    await expectHealth('unknown');
  });
});
