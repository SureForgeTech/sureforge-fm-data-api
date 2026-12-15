import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
    vi.stubEnv('FMWEB_DATA_API_URL', 'https://private.example.invalid');
    vi.stubEnv('FMWEB_DATA_DATABASE', 'private-example');
    vi.stubEnv('FMWEB_DATA_USERNAME', 'example-user');
    vi.stubEnv('FMWEB_DATA_PASSWORD', 'example-only');
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await rm(generatedRoot, { recursive: true, force: true });
  });

  async function expectHealth(version: string): Promise<void> {
    const response = await GET();
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({ ok: true, version });
    const headers = JSON.stringify(Array.from(response.headers));
    for (const value of ['private.example.invalid', 'private-example', 'example-user', 'example-only']) {
      expect(headers).not.toContain(value);
    }
  }

  it('reads only the release version on each request', async () => {
    for (const version of ['1.2.3-rc.1+build.2', '2.0.0']) {
      await writeFile(metadata, JSON.stringify({ version, environmentId: 'private-staging', builtAt: 'yesterday' }));
      await expectHealth(version);
    }
  });

  it('returns unknown without release metadata', async () => {
    await expectHealth('unknown');
  });

  it.each([
    '{invalid', 'null', '{}', '[]', '{"version":false}', '{"version":""}',
    '{"version":"https://private.example.invalid"}', JSON.stringify({ version: 'x'.repeat(129) }),
    JSON.stringify({ version: '1.0', extra: 'x'.repeat(16384) })
  ])('returns unknown for invalid metadata (case %#)', async (contents) => {
    await writeFile(metadata, contents);
    await expectHealth('unknown');
  });

  it.skipIf(process.platform === 'win32')('does not follow metadata symlinks', async () => {
    const target = path.join(generatedRoot, 'other.json');
    await writeFile(target, '{"version":"private"}');
    await symlink(target, metadata);
    await expectHealth('unknown');
  });
});
