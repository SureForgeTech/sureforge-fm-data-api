import { describe, expect, it } from 'vitest';
import {
  canAccessStaffView,
  parseStaffWorkspaceManifest,
  restrictedStaffViews,
  staffWorkspaceManifestSchema,
  workspacesForAccount
} from '../src/index';

const dispatchOffice = {
  version: 1 as const,
  workspaces: [
    {
      id: 'dispatch',
      title: 'Dispatch',
      accounts: ['alice', 'carol'],
      views: ['dispatch-jobs', 'shared-map']
    },
    {
      id: 'office',
      title: 'Office',
      accounts: ['bob'],
      views: ['office-invoices', 'shared-map']
    }
  ]
};

describe('staff workspace manifest', () => {
  it('parses a valid manifest, including a shared view in two workspaces', () => {
    const parsed = staffWorkspaceManifestSchema.parse(dispatchOffice);
    expect(parsed.workspaces).toHaveLength(2);
    expect(parsed.restrictedViews).toBeUndefined();
  });

  it('refuses unknown keys, duplicate ids, empty grants and invalid restriction config', () => {
    expect(() => staffWorkspaceManifestSchema.parse({ ...dispatchOffice, extra: 1 })).toThrow();
    expect(() => staffWorkspaceManifestSchema.parse({ version: 2, workspaces: [] })).toThrow();
    expect(() => staffWorkspaceManifestSchema.parse({
      ...dispatchOffice,
      workspaces: [dispatchOffice.workspaces[0], { ...dispatchOffice.workspaces[1], id: 'dispatch' }]
    })).toThrow();
    expect(() => staffWorkspaceManifestSchema.parse({
      ...dispatchOffice,
      workspaces: [{ id: 'empty', title: 'Empty', accounts: [], views: ['shared-map'] }]
    })).toThrow();
    expect(() => staffWorkspaceManifestSchema.parse({
      ...dispatchOffice,
      workspaces: [{ id: 'dup', title: 'Dup', accounts: ['alice', 'alice'], views: ['shared-map'] }]
    })).toThrow();
    // A restricted view no workspace links to would lock everyone out: refuse it.
    expect(() => staffWorkspaceManifestSchema.parse({
      ...dispatchOffice,
      restrictedViews: ['orphan-view']
    })).toThrow();
    expect(() => staffWorkspaceManifestSchema.parse({
      ...dispatchOffice,
      restrictedViews: ['shared-map', 'shared-map']
    })).toThrow();
  });

  it('keeps unrestricted views open to any staff account and restricts listed views to workspace grants', () => {
    const manifest = staffWorkspaceManifestSchema.parse(dispatchOffice);
    // A form in no workspace keeps its current behavior.
    expect(canAccessStaffView(manifest, 'alice', 'unlisted-form')).toBe(true);
    expect(canAccessStaffView(manifest, 'stranger', 'unlisted-form')).toBe(true);

    // Listed views are restricted to accounts of a workspace that lists them.
    expect(canAccessStaffView(manifest, 'alice', 'dispatch-jobs')).toBe(true);
    expect(canAccessStaffView(manifest, 'carol', 'dispatch-jobs')).toBe(true);
    expect(canAccessStaffView(manifest, 'bob', 'dispatch-jobs')).toBe(false);
    expect(canAccessStaffView(manifest, 'stranger', 'dispatch-jobs')).toBe(false);

    // A view in two workspaces allows any current grant to that view.
    expect(canAccessStaffView(manifest, 'alice', 'shared-map')).toBe(true);
    expect(canAccessStaffView(manifest, 'bob', 'shared-map')).toBe(true);
    expect(canAccessStaffView(manifest, 'carol', 'shared-map')).toBe(true);
    expect(canAccessStaffView(manifest, 'stranger', 'shared-map')).toBe(false);

    // Removing an account from every workspace revokes it immediately on the next check.
    const revoked = staffWorkspaceManifestSchema.parse({
      ...dispatchOffice,
      workspaces: dispatchOffice.workspaces.map((workspace) => ({
        ...workspace,
        accounts: workspace.accounts.filter((name) => name !== 'carol')
      }))
    });
    expect(canAccessStaffView(revoked, 'carol', 'shared-map')).toBe(false);
    expect(canAccessStaffView(revoked, 'carol', 'dispatch-jobs')).toBe(false);
    expect(canAccessStaffView(revoked, 'alice', 'shared-map')).toBe(true);
  });

  it('honors an explicit restrictedViews subset and lists only the caller’s workspaces', () => {
    const manifest = staffWorkspaceManifestSchema.parse({
      ...dispatchOffice,
      restrictedViews: ['dispatch-jobs']
    });
    expect([...restrictedStaffViews(manifest)]).toEqual(['dispatch-jobs']);
    expect(canAccessStaffView(manifest, 'stranger', 'shared-map')).toBe(true);
    expect(canAccessStaffView(manifest, 'stranger', 'dispatch-jobs')).toBe(false);
    expect(workspacesForAccount(manifest, 'alice').map((workspace) => workspace.id)).toEqual(['dispatch']);
    expect(workspacesForAccount(manifest, 'carol').map((workspace) => workspace.id)).toEqual(['dispatch']);
    expect(workspacesForAccount(manifest, 'bob').map((workspace) => workspace.id)).toEqual(['office']);
    expect(workspacesForAccount(manifest, 'stranger')).toEqual([]);
  });

  it('parses JSON text safely and rejects malformed or oversized documents', () => {
    expect(parseStaffWorkspaceManifest(JSON.stringify(dispatchOffice))).toEqual({
      ok: true,
      manifest: staffWorkspaceManifestSchema.parse(dispatchOffice)
    });
    expect(parseStaffWorkspaceManifest('{not json').ok).toBe(false);
    expect(parseStaffWorkspaceManifest('null').ok).toBe(false);
    expect(parseStaffWorkspaceManifest(JSON.stringify(dispatchOffice), 64).ok).toBe(false);
  });
});
