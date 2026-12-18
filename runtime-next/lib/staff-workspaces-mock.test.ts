// Staff workspaces against the repository's own mock FileMaker server over real HTTP: two
// workspaces, a shared view and a private view, denied across sign-in, list, detail, write, CSV
// and staff-only portal APIs, with mid-session revocation - VS Code closed, nothing stubbed.
import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { contactsStaffGridExample, type IntakeDefinition, type LayoutDefinition } from '@fmweb/shared';
import { POST as staffPOST, GET as staffCSV } from '../app/api/staff/[id]/route';
import { GET as portalListGET } from '../app/api/portal/[id]/route';
import { GET as portalRecordGET } from '../app/api/portal/[id]/record/[recordId]/route';
import { previewIntakes } from './intake-registry';
import { clearStaffSignInFailures, issueStaffSession, staffSessionCookie } from './staff-session';

const roots = [process.cwd(), __dirname];
let mockServer: string | undefined;
for (const start of roots) {
  for (let dir = start, up = 0; up < 6; dir = path.dirname(dir), up += 1) {
    const candidate = path.join(dir, 'extension', 'test', 'mock-server', 'server.mjs');
    if (existsSync(candidate)) { mockServer = candidate; break; }
  }
  if (mockServer) break;
}

const session = 's'.repeat(64);
const alice = { name: 'alice', secret: 'a'.repeat(64), role: 'edit' as const };
const bob = { name: 'bob', secret: 'b'.repeat(64), role: 'edit' as const };
let workspaceFile = '';

function forms(): Record<string, { definition: IntakeDefinition; layout: LayoutDefinition }> {
  const base = contactsStaffGridExample();
  const make = (id: string, title: string) => ({
    definition: {
      ...base.definition,
      id,
      title,
      views: {
        list: { fields: ['name', 'status'], filter: [], pageSize: 20, access: 'staff' as const },
        detail: { fields: ['name', 'score', 'status'], filter: [], access: 'staff' as const }
      }
    },
    layout: base.layout
  });
  return {
    'dispatch-jobs': make('dispatch-jobs', 'Dispatch jobs'),
    'office-invoices': make('office-invoices', 'Office invoices'),
    'shared-map': make('shared-map', 'Shared map')
  };
}

function saveManifest(dispatchAccounts: string[], sharedAccounts: string[]): Promise<void> {
  return writeFile(workspaceFile, JSON.stringify({
    version: 1,
    workspaces: [
      { id: 'dispatch', title: 'Dispatch', accounts: dispatchAccounts, views: ['dispatch-jobs', 'shared-map'] },
      { id: 'office', title: 'Office', accounts: ['bob'], views: ['office-invoices'] },
      ...(sharedAccounts.length ? [{ id: 'shared', title: 'Shared', accounts: sharedAccounts, views: ['shared-map'] }] : [])
    ]
  }));
}

function request(id: string, body: unknown, account?: typeof alice): NextRequest {
  const staff = account ? staffSessionCookie(issueStaffSession(account)).split(';')[0]! : '';
  return new NextRequest(`http://127.0.0.1:3000/api/staff/${id}`, {
    method: 'POST',
    headers: {
      host: '127.0.0.1:3000',
      origin: 'http://127.0.0.1:3000',
      cookie: `fmweb_preview=${session}${staff ? `; ${staff}` : ''}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify(body)
  });
}

function portalRequest(id: string, recordId?: string, account?: typeof alice): NextRequest {
  const staff = account ? staffSessionCookie(issueStaffSession(account)).split(';')[0]! : '';
  const suffix = recordId ? `/record/${recordId}` : '';
  return new NextRequest(`http://127.0.0.1:3000/api/portal/${id}${suffix}`, {
    headers: { host: '127.0.0.1:3000', cookie: `fmweb_preview=${session}${staff ? `; ${staff}` : ''}` }
  });
}

let mock: ChildProcess | undefined;
beforeEach(async () => {
  vi.stubEnv('FMWEB_PREVIEW_SESSION', session);
  vi.stubEnv('FMWEB_STAFF_SECRET', '');
  vi.stubEnv('FMWEB_STAFF_ACCOUNTS', `alice=${alice.secret}:edit,bob=${bob.secret}:edit`);
  const all = forms();
  vi.spyOn(previewIntakes, 'load').mockImplementation(async (id) => all[id]);
  workspaceFile = path.join(await mkdtemp(path.join(tmpdir(), 'fmweb-ws-mock-')), 'workspaces.json');
  await saveManifest(['alice'], ['alice', 'bob']);
  vi.stubEnv('FMWEB_WORKSPACES_FILE', workspaceFile);
  const child = spawn(process.execPath, [mockServer!], {
    env: { ...process.env, PORT: '0' },
    stdio: ['ignore', 'pipe', 'inherit']
  });
  mock = child;
  const baseUrl = await new Promise<string>((resolve, reject) => {
    let buffer = '';
    const timer = setTimeout(() => reject(new Error('the mock did not start')), 20000);
    child.once('exit', (code) => reject(new Error(`the mock exited early (${code})`)));
    child.stdout?.on('data', (chunk: Buffer) => {
      buffer += chunk.toString();
      const line = buffer.split('\n').find((entry) => entry.startsWith('MOCK_READY '));
      if (line) {
        clearTimeout(timer);
        resolve((JSON.parse(line.slice(11)) as { baseUrl: string }).baseUrl);
      }
    });
  });
  vi.stubEnv('FMWEB_DATA_API_URL', `${baseUrl}/fmi/data/vLatest`);
  vi.stubEnv('FMWEB_DATA_DATABASE', 'Sales');
  vi.stubEnv('FMWEB_DATA_USERNAME', 'tester');
  vi.stubEnv('FMWEB_DATA_PASSWORD', 'testpass1');
}, 30000);

afterEach(() => {
  mock?.kill();
  mock = undefined;
  clearStaffSignInFailures();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe.skipIf(!mockServer)('staff workspaces against the mock FileMaker server', () => {
  it('enforces Dispatch/Office grants on every surface and revokes mid-session', async () => {
    const dispatch = 'dispatch-jobs';
    const shared = 'shared-map';
    const editValues = { name: 'Workspace Writer', score: '7', status: 'Open' };

    // Sign-in itself refuses Bob on the private Dispatch view.
    expect((await staffPOST(request(dispatch, { action: 'signIn', password: bob.secret }, bob), { params: Promise.resolve({ id: dispatch }) })).status).toBe(403);

    // Every staff surface refuses Bob on Dispatch before touching FileMaker.
    for (const body of [
      { action: 'list' },
      { action: 'get', recordId: '1' },
      { action: 'edit', recordId: '1', modId: '1', values: editValues },
      { action: 'editCell', recordId: '1', modId: '1', fieldId: 'name', value: 'Nope' },
      { action: 'dashboard' }
    ]) {
      expect((await staffPOST(request(dispatch, body, bob), { params: Promise.resolve({ id: dispatch }) })).status, JSON.stringify(body)).toBe(403);
    }
    expect((await staffCSV(request(dispatch, {}, bob), { params: Promise.resolve({ id: dispatch }) })).status).toBe(403);
    expect((await portalListGET(portalRequest(dispatch, undefined, bob), { params: Promise.resolve({ id: dispatch }) })).status).toBe(403);
    expect((await portalRecordGET(portalRequest(dispatch, '1', bob), { params: Promise.resolve({ id: dispatch, recordId: '1' }) })).status).toBe(403);

    // Both users open the shared view; Alice opens Dispatch and edits a real mock record.
    expect((await staffPOST(request(shared, { action: 'list' }, bob), { params: Promise.resolve({ id: shared }) })).status).toBe(200);
    const aliceList = await staffPOST(request(dispatch, { action: 'list' }, alice), { params: Promise.resolve({ id: dispatch }) });
    expect(aliceList.status).toBe(200);
    const target = (await aliceList.json()).records[0] as { recordId: string; modId: string };
    const edited = await staffPOST(request(dispatch, {
      action: 'edit', recordId: target.recordId, modId: target.modId, values: editValues
    }, alice), { params: Promise.resolve({ id: dispatch }) });
    expect(edited.status).toBe(200);
    const portalList = await portalListGET(portalRequest(shared, undefined, bob), { params: Promise.resolve({ id: shared }) });
    expect(portalList.status).toBe(200);

    // Revoke Bob's shared grant while his session stays signed in: the next request is refused.
    await saveManifest(['alice'], ['alice']);
    expect((await staffPOST(request(shared, { action: 'list' }, bob), { params: Promise.resolve({ id: shared }) })).status).toBe(403);
    expect((await staffCSV(request(shared, {}, bob), { params: Promise.resolve({ id: shared }) })).status).toBe(403);
    expect((await portalListGET(portalRequest(shared, undefined, bob), { params: Promise.resolve({ id: shared }) })).status).toBe(403);
    // Alice keeps her access throughout.
    expect((await staffPOST(request(shared, { action: 'list' }, alice), { params: Promise.resolve({ id: shared }) })).status).toBe(200);
  }, 30000);
});
