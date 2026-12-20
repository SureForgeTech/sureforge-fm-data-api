// @vitest-environment jsdom
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eventRegistrationExample } from '@fmweb/shared';
import { issueStaffSession, staffSessionCookie } from './staff-session';

const state: { cookie: string } = { cookie: '' };
vi.mock('next/headers', () => ({ cookies: async () => ({ toString: () => state.cookie }) }));
vi.mock('next/navigation', () => ({ notFound: () => { throw new Error('not-found'); } }));
vi.mock('./intake-registry', () => ({
  previewIntakes: {
    load: async (id: string) => {
      const app = eventRegistrationExample();
      return id === 'dispatch-jobs' || id === 'shared-map'
        ? { ...app, definition: { ...app.definition, id, title: id === 'dispatch-jobs' ? 'Dispatch jobs' : 'Shared map' } }
        : undefined;
    }
  }
}));

import WorkspacesPage from '../app/workspaces/page';
import WorkspacePage from '../app/workspaces/[id]/page';

const alice = { name: 'alice', secret: 'a'.repeat(64), role: 'edit' as const };
const carol = { name: 'carol', secret: 'c'.repeat(64), role: 'view' as const };

beforeEach(async () => {
  vi.stubEnv('FMWEB_STAFF_SECRET', '');
  vi.stubEnv('FMWEB_STAFF_ACCOUNTS', `alice=${alice.secret}:edit,carol=${carol.secret}:view`);
  const file = path.join(await mkdtemp(path.join(tmpdir(), 'fmweb-ws-pages-')), 'workspaces.json');
  await writeFile(file, JSON.stringify({
    version: 1,
    workspaces: [
      { id: 'dispatch', title: 'Dispatch team', accounts: ['alice'], views: ['dispatch-jobs', 'shared-map'] },
      { id: 'office', title: 'Office team', accounts: ['carol'], views: ['shared-map'] }
    ]
  }));
  vi.stubEnv('FMWEB_WORKSPACES_FILE', file);
  state.cookie = staffSessionCookie(issueStaffSession(alice)).split(';')[0]!;
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('the published workspace pages', () => {
  it('lists only the signed-in account’s workspaces and links the workspace’s staff views', async () => {
    const index = renderToStaticMarkup(await WorkspacesPage());
    expect(index).toContain('Dispatch team');
    expect(index).not.toContain('Office team');

    const detail = renderToStaticMarkup(await WorkspacePage({ params: Promise.resolve({ id: 'dispatch' }) }));
    expect(detail).toContain('Dispatch team');
    expect(detail).toContain('href="/staff/dispatch-jobs"');
    expect(detail).toContain('href="/staff/shared-map"');
    expect(detail).toContain('Dispatch jobs');
    expect(detail).toContain('Shared map');
  });

  it('hides a workspace from an account that is not a member', async () => {
    state.cookie = staffSessionCookie(issueStaffSession(carol)).split(';')[0]!;
    const index = renderToStaticMarkup(await WorkspacesPage());
    expect(index).toContain('Office team');
    expect(index).not.toContain('Dispatch team');
    await expect(WorkspacePage({ params: Promise.resolve({ id: 'dispatch' }) })).rejects.toThrow('not-found');
    expect(renderToStaticMarkup(await WorkspacePage({ params: Promise.resolve({ id: 'office' }) }))).toContain('Shared map');
  });
});
