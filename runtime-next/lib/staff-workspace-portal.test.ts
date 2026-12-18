import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eventRegistrationExample } from '@fmweb/shared';
import { GET as portalListGET } from '../app/api/portal/[id]/route';
import { GET as portalRecordGET } from '../app/api/portal/[id]/record/[recordId]/route';
import { previewIntakes } from './intake-registry';
import { portalSourceFor } from './portal-source';
import { clearStaffSignInFailures, issueStaffSession, staffSessionCookie } from './staff-session';

vi.mock('./portal-source', () => ({ portalSourceFor: vi.fn() }));

const session = 's'.repeat(64);
const alice = { name: 'alice', secret: 'a'.repeat(64), role: 'edit' as const };
const bob = { name: 'bob', secret: 'b'.repeat(64), role: 'edit' as const };

function request(url: string, account?: typeof alice): NextRequest {
  const staff = account ? staffSessionCookie(issueStaffSession(account)).split(';')[0]! : '';
  return new NextRequest(url, {
    headers: { host: '127.0.0.1:3000', cookie: `fmweb_preview=${session}${staff ? `; ${staff}` : ''}` }
  });
}

beforeEach(async () => {
  vi.stubEnv('FMWEB_PREVIEW_SESSION', session);
  vi.stubEnv('FMWEB_STAFF_SECRET', '');
  vi.stubEnv('FMWEB_STAFF_ACCOUNTS', `alice=${alice.secret}:edit,bob=${bob.secret}:edit`);
  const app = eventRegistrationExample();
  const staffViews = {
    ...app.definition,
    id: 'dispatch-jobs',
    views: {
      list: { fields: ['name'], filter: [], pageSize: 20, access: 'staff' as const },
      detail: { fields: ['name'], filter: [], access: 'staff' as const }
    }
  };
  vi.spyOn(previewIntakes, 'load').mockResolvedValue({ ...app, definition: staffViews });
  vi.mocked(portalSourceFor).mockReturnValue({
    all: async () => [{ recordId: '1', values: { ' Full Name ': 'Ada' } }],
    get: async () => ({ recordId: '1', values: { ' Full Name ': 'Ada' } })
  });
  const file = path.join(await mkdtemp(path.join(tmpdir(), 'fmweb-ws-portal-')), 'workspaces.json');
  await writeFile(file, JSON.stringify({
    version: 1,
    workspaces: [{ id: 'dispatch', title: 'Dispatch', accounts: ['alice'], views: ['dispatch-jobs'] }]
  }));
  vi.stubEnv('FMWEB_WORKSPACES_FILE', file);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  clearStaffSignInFailures();
});

describe('staff workspaces on staff-only portal views', () => {
  it('denies a signed-in user without the grant on list and record APIs, and allows a granted user', async () => {
    const listUrl = 'http://127.0.0.1:3000/api/portal/dispatch-jobs';
    const recordUrl = 'http://127.0.0.1:3000/api/portal/dispatch-jobs/record/1';
    expect((await portalListGET(request(listUrl), { params: Promise.resolve({ id: 'dispatch-jobs' }) })).status).toBe(401);
    expect((await portalListGET(request(listUrl, bob), { params: Promise.resolve({ id: 'dispatch-jobs' }) })).status).toBe(403);
    expect((await portalRecordGET(request(recordUrl, bob), { params: Promise.resolve({ id: 'dispatch-jobs', recordId: '1' }) })).status).toBe(403);
    expect((await portalListGET(request(listUrl, alice), { params: Promise.resolve({ id: 'dispatch-jobs' }) })).status).toBe(200);
    expect((await portalRecordGET(request(recordUrl, alice), { params: Promise.resolve({ id: 'dispatch-jobs', recordId: '1' }) })).status).toBe(200);
  });
});
