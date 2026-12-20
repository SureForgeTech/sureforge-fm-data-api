import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { issueStaffSession, staffSessionCookie, type StaffAccount } from './staff-session';
import { loadStaffWorkspaces, staffViewAccess } from './staff-workspaces';

const alice = { name: 'alice', secret: 'a'.repeat(64), role: 'edit' as const };
const bob = { name: 'bob', secret: 'b'.repeat(64), role: 'view' as const };
const accounts = [alice, bob];
const dirs: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'fmweb-workspaces-'));
  dirs.push(dir);
  return dir;
}

function requestFor(account: StaffAccount = alice): { headers: { get(name: string): string | null } } {
  const cookie = staffSessionCookie(issueStaffSession(account)).split(';')[0]!;
  return { headers: { get: (name) => (name.toLowerCase() === 'cookie' ? cookie : null) } };
}

const manifest = {
  version: 1,
  workspaces: [
    { id: 'dispatch', title: 'Dispatch', accounts: ['alice', 'carol'], views: ['dispatch-jobs', 'shared-map'] },
    { id: 'office', title: 'Office', accounts: ['bob'], views: ['shared-map'] }
  ]
};

afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

describe('the staff workspace resolver', () => {
  it('treats a missing manifest as no restrictions', async () => {
    const file = path.join(await tempDir(), 'workspaces.json');
    expect(await loadStaffWorkspaces(file)).toEqual({ status: 'ok', manifest: { version: 1, workspaces: [] } });
    const access = await staffViewAccess(requestFor(bob), 'anything', accounts, file);
    expect(access).toMatchObject({ status: 'ok', identity: { name: 'bob', role: 'view' } });
  });

  it('resolves grants on every request so revoking a grant ends an existing session’s access', async () => {
    const file = path.join(await tempDir(), 'workspaces.json');
    await writeFile(file, JSON.stringify(manifest));
    const aliceRequest = requestFor(alice);
    expect(await staffViewAccess(aliceRequest, 'dispatch-jobs', accounts, file)).toMatchObject({ status: 'ok' });
    expect(await staffViewAccess(aliceRequest, 'shared-map', accounts, file)).toMatchObject({ status: 'ok' });
    expect(await staffViewAccess(requestFor(bob), 'dispatch-jobs', accounts, file)).toMatchObject({ status: 'forbidden' });
    // Bob's grant keeps his view-only role; the workspace never makes him an editor.
    expect(await staffViewAccess(requestFor(bob), 'shared-map', accounts, file)).toMatchObject({
      status: 'ok',
      identity: { name: 'bob', role: 'view' }
    });

    await writeFile(file, JSON.stringify({
      ...manifest,
      workspaces: manifest.workspaces.map((workspace) => ({
        ...workspace,
        accounts: workspace.accounts.filter((name) => name !== 'alice')
      }))
    }));
    // Same session cookie, next request: access is gone.
    expect(await staffViewAccess(aliceRequest, 'dispatch-jobs', accounts, file)).toMatchObject({ status: 'forbidden' });
    expect(await staffViewAccess(aliceRequest, 'shared-map', accounts, file)).toMatchObject({ status: 'forbidden' });
  });

  it('fails closed on malformed JSON, a symlink, or an oversized manifest', async () => {
    const dir = await tempDir();
    const bad = path.join(dir, 'bad.json');
    await writeFile(bad, '{broken');
    expect(await loadStaffWorkspaces(bad)).toEqual({ status: 'invalid' });
    expect(await staffViewAccess(requestFor(alice), 'unlisted', accounts, bad)).toEqual({ status: 'invalid' });

    const target = path.join(dir, 'target.json');
    await writeFile(target, JSON.stringify(manifest));
    const link = path.join(dir, 'link.json');
    await symlink(target, link);
    expect(await loadStaffWorkspaces(link)).toEqual({ status: 'invalid' });

    const big = path.join(dir, 'big.json');
    await writeFile(big, ' '.repeat(65537));
    expect(await loadStaffWorkspaces(big)).toEqual({ status: 'invalid' });
  });

  it('refuses an unauthenticated request before reading the manifest', async () => {
    const access = await staffViewAccess(
      { headers: { get: () => null } },
      'dispatch-jobs',
      accounts,
      path.join(await tempDir(), 'missing.json')
    );
    expect(access).toEqual({ status: 'unauthenticated' });
  });
});
