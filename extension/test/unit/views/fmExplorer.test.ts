import { describe, it, expect, vi } from 'vitest';

import { FMClientError } from '../../../src/services/errors';
import type * as vscode from 'vscode';
import {
  FMExplorerProvider,
  FMExplorerItem,
  revealConnectedProfile
} from '../../../src/views/fmExplorer';

function createMockDeps() {
  return {
    profileStore: {
      listProfiles: vi.fn().mockResolvedValue([]),
      getActiveProfileId: vi.fn().mockReturnValue(undefined),
      getProfile: vi.fn().mockResolvedValue(undefined)
    },
    savedQueriesStore: {
      listQueries: vi.fn().mockResolvedValue([])
    },
    fmClient: {
      listLayouts: vi.fn().mockResolvedValue([]),
      hasSession: vi.fn().mockReturnValue(false)
    },
    schemaService: {
      getLayoutMetadata: vi
        .fn()
        .mockResolvedValue({ supported: false, fromCache: false, fields: [] })
    },
    snapshotStore: {
      listSummaries: vi.fn().mockResolvedValue([])
    },
    jobRunner: {
      listJobs: vi.fn().mockReturnValue([]),
      listRecentJobs: vi.fn().mockReturnValue([])
    },
    environmentSetStore: {
      listEnvironmentSets: vi.fn().mockResolvedValue([])
    },
    offlineModeService: {
      isOfflineModeEnabled: vi.fn().mockReturnValue(false)
    },
    logger: {
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn()
    }
  };
}

function createProvider(deps = createMockDeps()) {
  return new FMExplorerProvider(
    deps.profileStore as never,
    deps.savedQueriesStore as never,
    deps.fmClient as never,
    deps.schemaService as never,
    deps.snapshotStore as never,
    deps.jobRunner as never,
    deps.environmentSetStore as never,
    deps.offlineModeService as never,
    deps.logger as never
  );
}

describe('FMExplorerProvider', () => {
  describe('field and value-list branches', () => {
    function setup(schema: unknown) {
      const deps = createMockDeps();
      deps.profileStore.getProfile.mockResolvedValue({ id: 'p1' });
      const getFields = vi.fn().mockResolvedValue(schema);
      Object.assign(deps.schemaService, { getFields });
      return { deps, getFields, provider: createProvider(deps) };
    }
    it('keeps exact field names and explains repetitions and validation', async () => {
      const { provider, getFields } = setup({
        supported: true,
        fields: [{ name: ' Name ', result: 'text', repetitions: 3, validation: { required: true } }]
      });
      const children = await provider.getChildren(
        new FMExplorerItem({
          kind: 'fieldsRoot',
          label: 'Fields',
          profileId: 'p1',
          layoutName: ' Layout '
        })
      );
      expect(getFields).toHaveBeenCalledWith({ id: 'p1' }, ' Layout ');
      expect(children).toHaveLength(1);
      expect(children[0]).toMatchObject({
        label: ' Name ',
        fieldName: ' Name ',
        description: 'text • x3',
        tooltip: expect.stringContaining('Validation: {"required":true}')
      });
    });
    it('copies the exact field name when its row is clicked, without copying layout rows (#841)', async () => {
      const { provider, deps } = setup({
        supported: true,
        fields: [{ name: ' Full Name ', result: 'text', type: 'normal' }]
      });
      deps.fmClient.listLayouts.mockResolvedValue(['Contacts']);
      const fields = await provider.getChildren(
        new FMExplorerItem({
          kind: 'fieldsRoot',
          label: 'Fields',
          profileId: 'p1',
          layoutName: ' Contacts '
        })
      );
      expect(fields[0]?.command).toEqual({
        command: 'filemakerDataApiTools.copyFieldName',
        title: 'Copy Field Name',
        arguments: [{ profileId: 'p1', layoutName: ' Contacts ', fieldName: ' Full Name ' }]
      });

      const layouts = await provider.getChildren(
        new FMExplorerItem({ kind: 'profile', label: 'Prod', profileId: 'p1' })
      );
      const layout = layouts.find((node) => node.kind === 'layout');
      expect(layout).toBeDefined();
      expect(layout?.label).toBe('Contacts');
      expect(layout?.command).toBeUndefined();
    });

    it('says what kind of field it is, so a calculation is not mistaken for an ordinary field', async () => {
      const { provider } = setup({
        supported: true,
        fields: [
          { name: 'Name', result: 'text', type: 'normal' },
          { name: 'Total', result: 'number', type: 'calculation' },
          { name: 'Count', result: 'number', type: 'summary' },
          { name: 'Session', result: 'text', type: 'normal', global: true },
          { name: 'Avatar', result: 'container', type: 'normal' }
        ]
      });
      const children = await provider.getChildren(
        new FMExplorerItem({
          kind: 'fieldsRoot',
          label: 'Fields',
          profileId: 'p1',
          layoutName: 'L'
        })
      );

      expect(children.map((child) => [child.label, child.description])).toEqual([
        ['Name', 'text'],
        ['Total', 'number • calculation'],
        ['Count', 'number • summary'],
        ['Session', 'text • global'],
        ['Avatar', 'container']
      ]);
      expect(children[1]?.tooltip).toContain('Kind: calculation');
      // A normal field says nothing about its kind, and a container does not repeat its type.
      expect(children[0]?.tooltip).not.toContain('Kind:');
      expect(children[4]?.tooltip).not.toContain('Kind:');
    });

    it('does not say the kind twice when the server writes it in another case', async () => {
      const { provider } = setup({
        supported: true,
        fields: [{ name: 'Avatar', result: 'Container', type: 'normal' }]
      });
      const children = await provider.getChildren(
        new FMExplorerItem({
          kind: 'fieldsRoot',
          label: 'Fields',
          profileId: 'p1',
          layoutName: 'L'
        })
      );

      expect(children[0]?.description).toBe('Container');
      expect(children[0]?.tooltip).not.toContain('Kind:');
    });

    it.each([
      [
        { supported: false, fields: [] },
        "This server doesn't share field details for this layout. Field lists, types and snapshots aren't available."
      ],
      [{ supported: true, fields: [], message: 'No fields on layout' }, 'No field metadata found']
    ])('distinguishes unavailable metadata from an empty field list', async (schema, label) => {
      const { provider } = setup(schema);
      const children = await provider.getChildren(
        new FMExplorerItem({
          kind: 'fieldsRoot',
          label: 'Fields',
          profileId: 'p1',
          layoutName: 'L'
        })
      );
      expect(children.map((child) => child.label)).toEqual([label]);
    });
    it.each([
      ['setting', 'Turn on field details in settings.'],
      ['offline', 'No field details were saved for offline use.']
    ])(
      'shows the actual %s reason and only opens the setting when it applies',
      async (reason, message) => {
        const { provider } = setup({
          supported: false,
          fields: [],
          unavailableReason: reason,
          message
        });
        const [row] = await provider.getChildren(
          new FMExplorerItem({
            kind: 'fieldsRoot',
            label: 'Fields',
            profileId: 'p1',
            layoutName: 'L'
          })
        );
        expect(row?.label).toBe(message);
        expect(row?.command).toEqual(
          reason === 'setting'
            ? {
                command: 'workbench.action.openSettings',
                title: 'Open Settings',
                arguments: ['filemaker.schema.metadataEnabled']
              }
            : undefined
        );
      }
    );
    it('names the failure in each of the field and value-list branches', async () => {
      const { provider, getFields } = setup(undefined);
      getFields.mockRejectedValue(new Error('offline'));
      for (const [kind, label] of [
        ['fieldsRoot', 'Failed to load fields'],
        ['valueListsRoot', 'Failed to load value lists']
      ] as const) {
        const children = await provider.getChildren(
          new FMExplorerItem({ kind, label: 'Group', profileId: 'p1', layoutName: 'L' })
        );
        expect(children.map((child) => child.label)).toEqual([label]);
      }
    });
    it('says why a field list or value list could not be loaded', async () => {
      const { provider, getFields } = setup(undefined);
      getFields.mockRejectedValue(
        new FMClientError('The layout is not available.', { code: '105' })
      );
      for (const kind of ['fieldsRoot', 'valueListsRoot'] as const) {
        const children = await provider.getChildren(
          new FMExplorerItem({ kind, label: 'Group', profileId: 'p1', layoutName: 'L' })
        );
        expect(children[0]?.description).toBe('Layout is missing (code 105)');
        expect(children[0]?.tooltip).toContain('output channel');
      }
    });
    it('writes the value-list failure to the output channel', async () => {
      const { deps, provider, getFields } = setup(undefined);
      getFields.mockRejectedValue(new Error('offline'));
      await provider.getChildren(
        new FMExplorerItem({
          kind: 'valueListsRoot',
          label: 'Group',
          profileId: 'p1',
          layoutName: 'L'
        })
      );
      expect(deps.logger.warn).toHaveBeenCalledWith(
        'Failed to load value lists for layout.',
        expect.objectContaining({ layoutName: 'L' })
      );
    });
  });

  describe('getChildren (root)', () => {
    it('returns an empty array when nothing exists (lets viewsWelcome render)', async () => {
      const provider = createProvider();
      const children = await provider.getChildren();

      // Critical: an empty tree triggers contributes.viewsWelcome, which is
      // where the primary "Add Connection Profile" / "Open Walkthrough" CTAs
      // live. Any root node here suppresses that welcome view.
      expect(children).toEqual([]);
    });

    it('shows the welcome view with no connections even when jobs were saved earlier', async () => {
      const deps = createMockDeps();
      deps.jobRunner.listRecentJobs.mockReturnValue([
        { id: 'saved', name: 'Export', status: 'completed', progress: 100, startedAt: '2026-01-01' }
      ]);
      const provider = createProvider(deps);
      expect(await provider.getChildren()).toEqual([]);

      deps.offlineModeService.isOfflineModeEnabled.mockReturnValue(true);
      deps.environmentSetStore.listEnvironmentSets.mockResolvedValue([
        { id: 'set', name: 'Old set' }
      ]);
      expect(await provider.getChildren()).toEqual([]);
    });

    it('shows only in-progress jobs when no connections are configured', async () => {
      const deps = createMockDeps();
      const running = {
        id: 'live',
        name: 'Export',
        status: 'running',
        progress: 50,
        startedAt: '2026-01-02'
      };
      deps.jobRunner.listRecentJobs.mockReturnValue([
        {
          id: 'saved',
          name: 'Old export',
          status: 'completed',
          progress: 100,
          startedAt: '2026-01-01'
        }
      ]);
      deps.jobRunner.listJobs.mockReturnValue([running]);
      const provider = createProvider(deps);

      const [root] = await provider.getChildren();
      expect(root?.kind).toBe('jobsRoot');
      expect((await provider.getChildren(root)).map(({ jobId }) => jobId)).toEqual(['live']);

      deps.jobRunner.listJobs.mockReturnValue([{ ...running, status: 'completed', progress: 100 }]);
      expect(await provider.getChildren()).toEqual([]);
    });

    it('returns profile nodes when profiles exist', async () => {
      const deps = createMockDeps();
      deps.profileStore.listProfiles.mockResolvedValue([
        {
          id: 'p1',
          name: 'Dev Server',
          serverUrl: 'https://dev.fm',
          database: 'DevDB',
          authMode: 'direct'
        }
      ]);
      const provider = createProvider(deps);
      const children = await provider.getChildren();

      const profileNodes = children.filter((c) => c.kind === 'profile');
      expect(profileNodes).toHaveLength(1);
      expect(profileNodes[0]?.label).toBe('Dev Server');
    });

    it('omits Environment Sets root when zero env sets exist', async () => {
      const deps = createMockDeps();
      deps.profileStore.listProfiles.mockResolvedValue([
        { id: 'p1', name: 'Dev', serverUrl: 'https://x', database: 'D', authMode: 'direct' }
      ]);
      const provider = createProvider(deps);
      const children = await provider.getChildren();

      const kinds = children.map((c) => c.kind);
      expect(kinds).not.toContain('environmentSetsRoot');
    });

    it('shows Environment Sets root when at least one env set exists', async () => {
      const deps = createMockDeps();
      deps.environmentSetStore.listEnvironmentSets.mockResolvedValue([
        { id: 'e1', name: 'Prod vs Dev', profiles: ['p1', 'p2'], createdAt: '2026-01-01' }
      ]);
      deps.profileStore.listProfiles.mockResolvedValue([
        { id: 'p1', name: 'Dev', serverUrl: 'https://x', database: 'D', authMode: 'direct' }
      ]);
      const provider = createProvider(deps);
      const children = await provider.getChildren();

      const kinds = children.map((c) => c.kind);
      expect(kinds).toContain('environmentSetsRoot');
    });

    it('omits Jobs root when no jobs are tracked', async () => {
      const deps = createMockDeps();
      deps.profileStore.listProfiles.mockResolvedValue([
        { id: 'p1', name: 'Dev', serverUrl: 'https://x', database: 'D', authMode: 'direct' }
      ]);
      const provider = createProvider(deps);
      const children = await provider.getChildren();

      const kinds = children.map((c) => c.kind);
      expect(kinds).not.toContain('jobsRoot');
    });

    it('shows the final cancellation count in the Jobs list', async () => {
      const deps = createMockDeps();
      deps.profileStore.listProfiles.mockResolvedValue([
        { id: 'p1', name: 'Dev', serverUrl: 'https://x', database: 'D', authMode: 'direct' }
      ]);
      deps.jobRunner.listRecentJobs.mockReturnValue([
        {
          id: 'j1',
          name: 'Update',
          status: 'cancelled',
          details: 'Cancelled after 2 of 4',
          progress: 50,
          startedAt: '2026-01-01'
        }
      ]);
      const provider = createProvider(deps);
      const jobs = (await provider.getChildren()).find(({ kind }) => kind === 'jobsRoot');
      expect(jobs).toBeDefined();
      const children = await provider.getChildren(jobs);
      expect(children[0]?.description).toContain('Cancelled after 2 of 4');
    });

    it('shows Jobs root when jobs exist', async () => {
      const deps = createMockDeps();
      deps.jobRunner.listJobs = vi
        .fn()
        .mockReturnValue([
          { id: 'j1', name: 'Export', status: 'running', progress: 50, startedAt: '2026-01-01' }
        ]);
      deps.profileStore.listProfiles.mockResolvedValue([
        { id: 'p1', name: 'Dev', serverUrl: 'https://x', database: 'D', authMode: 'direct' }
      ]);
      const provider = createProvider(deps);
      const children = await provider.getChildren();

      const kinds = children.map((c) => c.kind);
      expect(kinds).toContain('jobsRoot');
    });

    it('includes offline badge when offline mode is enabled', async () => {
      const deps = createMockDeps();
      deps.profileStore.listProfiles.mockResolvedValue([
        { id: 'p1', name: 'Dev', serverUrl: 'https://x', database: 'D', authMode: 'direct' }
      ]);
      deps.offlineModeService.isOfflineModeEnabled.mockReturnValue(true);
      const provider = createProvider(deps);
      const children = await provider.getChildren();

      const badges = children.filter((c) => c.kind === 'offlineBadge');
      expect(badges).toHaveLength(1);
      expect(badges[0]?.label).toBe('OFFLINE MODE');
    });
  });

  describe('getChildren (profile)', () => {
    it('returns layout and grouping nodes for a profile', async () => {
      const deps = createMockDeps();
      deps.fmClient.hasSession.mockReturnValue(true);
      deps.fmClient.listLayouts.mockResolvedValue(['Contacts', 'Invoices']);
      deps.savedQueriesStore.listQueries.mockResolvedValue([]);

      const provider = createProvider(deps);

      const profileItem = new FMExplorerItem({
        kind: 'profile',
        label: 'Test',
        profileId: 'p1',
        collapsibleState: 1
      });

      const children = await provider.getChildren(profileItem);
      expect(children.length).toBeGreaterThan(0);
    });

    it('explains which FileMaker privileges to check when the layout list is empty', async () => {
      const deps = createMockDeps();
      deps.fmClient.hasSession.mockReturnValue(true);
      deps.profileStore.getProfile.mockResolvedValue({ id: 'p1' });
      const rows = await createProvider(deps).getChildren(
        new FMExplorerItem({ kind: 'profile', label: 'Test', profileId: 'p1' })
      );
      const message =
        "This account can't see any layouts. In FileMaker, check that its privilege set can view at least one layout.";
      expect(rows.find(({ label }) => label === 'No layouts found')).toMatchObject({
        description: message,
        tooltip: message
      });
    });

    it('says why the layouts could not be loaded', async () => {
      const deps = createMockDeps();
      deps.fmClient.hasSession.mockReturnValue(true);
      deps.fmClient.listLayouts.mockRejectedValue(new FMClientError('Not allowed.', { code: '9' }));
      deps.profileStore.getProfile.mockResolvedValue({ id: 'p1' });
      const provider = createProvider(deps);

      const children = await provider.getChildren(
        new FMExplorerItem({ kind: 'profile', label: 'Test', profileId: 'p1', collapsibleState: 1 })
      );

      const failure = children.find((child) => child.label === 'Failed to load layouts');
      expect(failure?.command).toMatchObject({
        command: 'filemakerDataApiTools.diagnoseConnection',
        arguments: [{ profileId: 'p1' }]
      });
      expect(failure?.description).toBe('Insufficient privileges (code 9)');
      expect(failure?.tooltip).toContain('output channel');
    });
  });

  describe('getTreeItem', () => {
    it('returns the item unchanged', async () => {
      const provider = createProvider();
      const item = new FMExplorerItem({
        kind: 'profile',
        label: 'Test Profile',
        contextValue: 'fmProfile'
      });

      const result = await provider.getTreeItem(item);
      expect(result).toBe(item);
    });
  });

  describe('refresh', () => {
    it('fires the onDidChangeTreeData event', () => {
      const provider = createProvider();
      let fired = false;

      provider.onDidChangeTreeData(() => {
        fired = true;
      });

      provider.refresh();
      expect(fired).toBe(true);
    });
  });
});

describe('FMExplorerItem', () => {
  it('stores kind and contextValue', () => {
    const item = new FMExplorerItem({
      kind: 'layout',
      label: 'Contacts',
      contextValue: 'fmLayout',
      profileId: 'p1',
      layoutName: 'Contacts'
    });

    expect(item.kind).toBe('layout');
    expect(item.contextValue).toBe('fmLayout');
    expect(item.profileId).toBe('p1');
    expect(item.layoutName).toBe('Contacts');
  });

  it('defaults collapsible state to None', () => {
    const item = new FMExplorerItem({ kind: 'field', label: 'Name' });
    expect(item.collapsibleState).toBe(0); // TreeItemCollapsibleState.None
  });
});

describe('FMExplorerProvider child groups', () => {
  const profile = { id: 'p1' };

  function baseDeps() {
    const deps = createMockDeps();
    deps.profileStore.getProfile.mockResolvedValue(profile);
    Object.assign(deps.savedQueriesStore, { listSavedQueries: vi.fn().mockResolvedValue([]) });
    Object.assign(deps.snapshotStore, { listSnapshots: vi.fn().mockResolvedValue([]) });
    Object.assign(deps.schemaService, {
      getFields: vi.fn().mockResolvedValue({ supported: false, fields: [] })
    });
    return deps;
  }

  it('returns nothing for a kind it does not expand', async () => {
    // A profile exists, so a default arm that fell through to the root getter would answer with
    // rows instead of nothing.
    const deps = baseDeps();
    deps.profileStore.listProfiles.mockResolvedValue([profile]);
    const provider = createProvider(deps);

    expect(
      await provider.getChildren(new FMExplorerItem({ kind: 'field', label: 'Name' }))
    ).toEqual([]);
    // An unknown kind that does carry ids must still expand to nothing, rather than fall through
    // to a getter that would answer for it.
    expect(
      await provider.getChildren(
        new FMExplorerItem({
          kind: 'field',
          label: 'Name',
          profileId: 'p1',
          layoutName: 'Contacts'
        })
      )
    ).toEqual([]);
  });

  describe('environment sets', () => {
    it('offers to create one when there are none', async () => {
      const provider = createProvider(baseDeps());

      const [row] = await provider.getChildren(
        new FMExplorerItem({ kind: 'environmentSetsRoot', label: 'Environment Sets' })
      );

      expect(row?.label).toBe('No environment sets');
      expect(row?.command).toEqual({
        command: 'filemakerDataApiTools.createEnvironmentSet',
        title: 'Create Environment Set'
      });
    });

    it('lists each set with its profile count', async () => {
      const deps = baseDeps();
      // Two sets, so a getter that returned only the first one could not pass, and one of them has
      // a single profile so both wordings are pinned. The production store refuses a set with
      // fewer than two profiles, so the singular row is not a state the product can produce today;
      // this pins the rendering for the case where that rule is relaxed.
      deps.environmentSetStore.listEnvironmentSets.mockResolvedValue([
        { id: 's1', name: 'Staging', profiles: ['p1', 'p2'], createdAt: '2026-12-01' },
        { id: 's2', name: 'Production', profiles: ['p3'], createdAt: '2026-12-02' }
      ]);
      const provider = createProvider(deps);

      const rows = await provider.getChildren(
        new FMExplorerItem({ kind: 'environmentSetsRoot', label: 'Environment Sets' })
      );

      expect(
        rows.map((row) => [row.kind, row.label, row.environmentSetId, row.description])
      ).toEqual([
        ['environmentSet', 'Staging', 's1', '2 profiles'],
        ['environmentSet', 'Production', 's2', '1 profile']
      ]);
      // A set row has to stay expandable and keep its menu, or its actions become unreachable.
      expect(rows[0]?.contextValue).toBe('fmEnvironmentSet');
      expect(rows[0]?.collapsibleState).toBe(1); // TreeItemCollapsibleState.Collapsed
      expect(rows[0]?.tooltip).toContain('p1');
      expect(rows[0]?.tooltip).toContain('Created: 2026-12-01');
      expect(rows[0]?.command).toEqual({
        command: 'filemakerDataApiTools.compareEnvironments',
        title: 'Compare Environments',
        arguments: [{ environmentSetId: 's1' }]
      });
    });

    it('has nothing to expand without an id', async () => {
      const provider = createProvider(baseDeps());

      expect(
        await provider.getChildren(new FMExplorerItem({ kind: 'environmentSet', label: 'Staging' }))
      ).toEqual([]);
    });

    it('offers every action a set has', async () => {
      const provider = createProvider(baseDeps());

      const rows = await provider.getChildren(
        new FMExplorerItem({ kind: 'environmentSet', label: 'Staging', environmentSetId: 's1' })
      );

      expect(rows.map((row) => [row.kind, row.label, row.command?.command])).toEqual([
        [
          'environmentSetAction',
          'Compare Environments',
          'filemakerDataApiTools.compareEnvironments'
        ],
        [
          'environmentSetAction',
          'Diff Layout Across Environments…',
          'filemakerDataApiTools.diffLayoutAcrossEnvironments'
        ],
        [
          'environmentSetAction',
          'Export Comparison Report',
          'filemakerDataApiTools.exportEnvironmentComparisonReport'
        ],
        ['environmentSetAction', 'Open Set JSON', 'filemakerDataApiTools.openEnvironmentSetJson']
      ]);
      expect(rows[0]?.command?.arguments).toEqual([{ environmentSetId: 's1' }]);
    });
  });

  describe('saved queries', () => {
    it('has nothing to show without a profile', async () => {
      const provider = createProvider(baseDeps());

      expect(
        await provider.getChildren(
          new FMExplorerItem({ kind: 'savedQueriesRoot', label: 'Saved Queries' })
        )
      ).toEqual([]);
    });

    it('says how to save one when there are none', async () => {
      const provider = createProvider(baseDeps());

      const [row] = await provider.getChildren(
        new FMExplorerItem({
          kind: 'savedQueriesRoot',
          label: 'Saved Queries',
          profileId: 'p1'
        })
      );

      expect(row).toMatchObject({
        kind: 'placeholder',
        label: 'No saved queries',
        description: 'Use Query Builder to save one.'
      });
    });

    it('lists each saved query with its layout and last run', async () => {
      const deps = baseDeps();
      // Two queries, and the second has never run, so both the row list and the optional
      // last-run tooltip are pinned.
      const listSavedQueries = vi.fn().mockResolvedValue([
        { id: 'q1', name: 'Open leads', layout: 'Contacts', lastRunAt: '2026-12-09' },
        { id: 'q2', name: 'Drafts', layout: 'Projects' }
      ]);
      Object.assign(deps.savedQueriesStore, { listSavedQueries });
      const provider = createProvider(deps);

      const rows = await provider.getChildren(
        new FMExplorerItem({
          kind: 'savedQueriesRoot',
          label: 'Saved Queries',
          profileId: 'p1'
        })
      );

      expect(listSavedQueries).toHaveBeenCalledWith({ profileId: 'p1' });
      expect(
        rows.map((row) => [row.kind, row.label, row.queryId, row.profileId, row.description])
      ).toEqual([
        ['savedQuery', 'Open leads', 'q1', 'p1', 'Contacts'],
        ['savedQuery', 'Drafts', 'q2', 'p1', 'Projects']
      ]);
      expect(rows[0]?.tooltip).toContain('Last run: 2026-12-09');
      expect(rows[1]?.tooltip).not.toContain('Last run:');
      expect(rows[0]?.command).toEqual({
        command: 'filemakerDataApiTools.openSavedQuery',
        title: 'Open Saved Query',
        arguments: [{ profileId: 'p1', queryId: 'q1' }]
      });
    });
  });

  describe('layouts and snapshots', () => {
    it('needs both a profile and a layout to expand a layout', async () => {
      const provider = createProvider(baseDeps());

      expect(
        await provider.getChildren(
          new FMExplorerItem({ kind: 'layout', label: 'Contacts', profileId: 'p1' })
        )
      ).toEqual([]);
      expect(
        await provider.getChildren(
          new FMExplorerItem({ kind: 'layout', label: 'Contacts', layoutName: 'Contacts' })
        )
      ).toEqual([]);
    });

    it('offers fields, value lists, snapshots and the diff action', async () => {
      const provider = createProvider(baseDeps());

      const children = await provider.getChildren(
        new FMExplorerItem({
          kind: 'layout',
          label: 'Contacts',
          profileId: 'p1',
          layoutName: 'Contacts'
        })
      );

      expect(children.map((child) => [child.kind, child.label])).toEqual([
        ['fieldsRoot', 'Fields'],
        ['valueListsRoot', 'Value Lists'],
        ['schemaSnapshotsRoot', 'Schema Snapshots'],
        ['schemaDiffAction', 'Diff Snapshots…']
      ]);
      // Every child has to carry the layout it belongs to, and the diff action its own command.
      expect(children.map((child) => [child.profileId, child.layoutName])).toEqual([
        ['p1', 'Contacts'],
        ['p1', 'Contacts'],
        ['p1', 'Contacts'],
        ['p1', 'Contacts']
      ]);
      expect(children[3]?.command).toEqual({
        command: 'filemakerDataApiTools.diffSchemaSnapshots',
        title: 'Diff Schema Snapshots',
        arguments: [{ profileId: 'p1', layout: 'Contacts' }]
      });
      expect(children.map((child) => child.contextValue)).toEqual([
        'fmFieldsRoot',
        'fmValueListsRoot',
        'fmSchemaSnapshotsRoot',
        'fmSchemaDiffAction'
      ]);
      // The three groups have to stay expandable, or they render as dead leaves.
      expect(children.slice(0, 3).map((child) => child.collapsibleState)).toEqual([1, 1, 1]);
    });

    it('needs both a profile and a layout to list snapshots', async () => {
      const deps = baseDeps();
      const listSnapshots = vi.fn().mockResolvedValue([]);
      Object.assign(deps.snapshotStore, { listSnapshots });
      const provider = createProvider(deps);

      // Each half of the guard on its own: a layout without a profile would otherwise ask the
      // store for snapshots from every profile on that layout.
      for (const item of [
        new FMExplorerItem({ kind: 'schemaSnapshotsRoot', label: 'Schema Snapshots' }),
        new FMExplorerItem({
          kind: 'schemaSnapshotsRoot',
          label: 'Schema Snapshots',
          profileId: 'p1'
        }),
        new FMExplorerItem({
          kind: 'schemaSnapshotsRoot',
          label: 'Schema Snapshots',
          layoutName: 'Contacts'
        })
      ]) {
        expect(await provider.getChildren(item)).toEqual([]);
      }
      expect(listSnapshots).not.toHaveBeenCalled();
    });

    it('says how to capture one when there are none', async () => {
      const provider = createProvider(baseDeps());

      const [row] = await provider.getChildren(
        new FMExplorerItem({
          kind: 'schemaSnapshotsRoot',
          label: 'Schema Snapshots',
          profileId: 'p1',
          layoutName: 'Contacts'
        })
      );

      expect(row).toMatchObject({
        kind: 'placeholder',
        label: 'No snapshots captured',
        description: 'Run FileMaker: Capture Schema Snapshot'
      });
    });

    it('lists each snapshot with when and where it came from', async () => {
      const deps = baseDeps();
      const listSnapshots = vi.fn().mockResolvedValue([
        { id: 'snap1', capturedAt: '2026-12-08T10:00:00.000Z', source: 'live' },
        { id: 'snap2', capturedAt: '2026-12-09T11:00:00.000Z', source: 'cache' }
      ]);
      Object.assign(deps.snapshotStore, { listSnapshots });
      const provider = createProvider(deps);

      const rows = await provider.getChildren(
        new FMExplorerItem({
          kind: 'schemaSnapshotsRoot',
          label: 'Schema Snapshots',
          profileId: 'p1',
          layoutName: 'Contacts'
        })
      );

      expect(listSnapshots).toHaveBeenCalledWith({ profileId: 'p1', layout: 'Contacts' });
      expect(rows.map((row) => [row.kind, row.label, row.snapshotId, row.description])).toEqual([
        ['schemaSnapshot', '2026-12-08T10:00:00.000Z', 'snap1', 'live'],
        ['schemaSnapshot', '2026-12-09T11:00:00.000Z', 'snap2', 'cache']
      ]);
      expect(rows[0]?.command).toEqual({
        command: 'filemakerDataApiTools.openSchemaSnapshotJson',
        title: 'Open Schema Snapshot JSON',
        arguments: [{ snapshotId: 'snap1' }]
      });
    });
  });

  describe('value lists', () => {
    const valueListsRoot = () =>
      new FMExplorerItem({
        kind: 'valueListsRoot',
        label: 'Value Lists',
        profileId: 'p1',
        layoutName: 'Contacts'
      });

    it('has none when the connection is gone', async () => {
      const deps = baseDeps();
      deps.profileStore.getProfile.mockResolvedValue(undefined);
      const provider = createProvider(deps);

      expect(await provider.getChildren(valueListsRoot())).toEqual([]);
    });

    it('says they are unavailable when the server does not share them', async () => {
      const provider = createProvider(baseDeps());

      const [row] = await provider.getChildren(valueListsRoot());

      expect(row).toMatchObject({ kind: 'placeholder', label: 'Value lists not available' });
    });

    it('says there are none on the layout', async () => {
      const deps = baseDeps();
      Object.assign(deps.schemaService, {
        getFields: vi.fn().mockResolvedValue({ supported: true, metadata: { valueLists: [] } })
      });
      const provider = createProvider(deps);

      const [row] = await provider.getChildren(valueListsRoot());

      expect(row).toMatchObject({ kind: 'placeholder', label: 'No value lists on this layout' });
    });

    it('needs both a profile and a layout before it asks the server', async () => {
      const deps = baseDeps();
      const getFields = vi.fn();
      Object.assign(deps.schemaService, { getFields });
      const provider = createProvider(deps);

      expect(
        await provider.getChildren(
          new FMExplorerItem({ kind: 'valueListsRoot', label: 'Value Lists', profileId: 'p1' })
        )
      ).toEqual([]);
      expect(
        await provider.getChildren(
          new FMExplorerItem({
            kind: 'valueListsRoot',
            label: 'Value Lists',
            layoutName: 'Contacts'
          })
        )
      ).toEqual([]);
      expect(getFields).not.toHaveBeenCalled();
    });

    it('counts the items in each value list', async () => {
      const deps = baseDeps();
      const getFields = vi.fn().mockResolvedValue({
        supported: true,
        metadata: {
          valueLists: [
            {
              name: 'Colors',
              values: [
                { value: 'Red', displayValue: 'Red' },
                { value: 'Blue', displayValue: 'Blue' }
              ]
            },
            { name: 'Sizes', values: [{ value: 'S', displayValue: 'S' }] }
          ]
        }
      });
      Object.assign(deps.schemaService, { getFields });
      const provider = createProvider(deps);

      const children = await provider.getChildren(valueListsRoot());

      // The layout it asks about has to be the one the row belongs to.
      expect(getFields).toHaveBeenCalledWith(profile, 'Contacts');
      expect(children.map((child) => [child.label, child.description])).toEqual([
        ['Colors', '2 items'],
        ['Sizes', '1 item']
      ]);
    });
  });

  it('resolves a profile from an id, an item, or neither', async () => {
    const provider = createProvider(baseDeps());

    expect(await provider.resolveProfile('p1')).toEqual(profile);
    expect(
      await provider.resolveProfile(
        new FMExplorerItem({ kind: 'profile', label: 'Dev', profileId: 'p1' })
      )
    ).toEqual(profile);
    expect(
      await provider.resolveProfile(new FMExplorerItem({ kind: 'field', label: 'Name' }))
    ).toBeUndefined();
  });
});

describe('Connections tree reveal and getParent (#842 review)', () => {
  it('reveals the exact connected profile even when another profile has the same name, enforcing VS Code getParent', async () => {
    const deps = createMockDeps();
    deps.profileStore.listProfiles.mockResolvedValue([
      {
        id: 'p1',
        name: 'Prod',
        database: 'Sales',
        authMode: 'direct',
        serverUrl: 'https://a.test'
      },
      { id: 'p2', name: 'Prod', database: 'Sales', authMode: 'direct', serverUrl: 'https://b.test' }
    ]);
    deps.profileStore.getActiveProfileId.mockReturnValue('p2');
    const provider = createProvider(deps);
    const reveal = vi.fn(
      async (
        element: FMExplorerItem,
        options?: { expand?: boolean; select?: boolean; focus?: boolean }
      ) => {
        if (typeof (provider as { getParent?: unknown }).getParent !== 'function') {
          throw new Error(
            "Required registered TreeDataProvider to implement 'getParent' method to access 'reveal' method"
          );
        }
        expect(element.id).toBe('profile:p2');
        expect(options).toEqual({ expand: true, select: true, focus: true });
      }
    );
    const tree = { reveal } as unknown as vscode.TreeView<FMExplorerItem>;

    await revealConnectedProfile(tree, provider, 'p2');

    expect(reveal).toHaveBeenCalledTimes(1);
    expect(reveal.mock.calls[0]![1]).toEqual({ expand: true, select: true, focus: true });
    const [first, second] = await provider.getChildren();
    expect(first?.id).toBe('profile:p1');
    expect(second?.id).toBe('profile:p2');
    expect(first?.id).not.toBe(second?.id);
  });

  it('maps every child node kind to its parent and root nodes to undefined', async () => {
    const deps = createMockDeps();
    deps.profileStore.getProfile.mockResolvedValue({
      id: 'p1',
      name: 'Prod',
      database: 'Sales',
      authMode: 'direct',
      serverUrl: 'https://a.test'
    });
    const provider = createProvider(deps);

    for (const kind of ['profile', 'offlineBadge', 'jobsRoot', 'environmentSetsRoot'] as const) {
      const root = new FMExplorerItem({
        kind,
        label: kind,
        profileId: kind === 'profile' ? 'p1' : undefined
      });
      expect(await provider.getParent(root)).toBeUndefined();
    }

    const savedRoot = new FMExplorerItem({
      kind: 'savedQueriesRoot',
      label: 'Saved Queries',
      profileId: 'p1'
    });
    const layout = new FMExplorerItem({
      kind: 'layout',
      label: 'Contacts',
      profileId: 'p1',
      layoutName: 'Contacts'
    });
    for (const child of [savedRoot, layout]) {
      const parent = await provider.getParent(child);
      expect(parent?.kind).toBe('profile');
      expect(parent?.profileId).toBe('p1');
      expect(parent?.id).toBe('profile:p1');
    }

    const savedQuery = new FMExplorerItem({
      kind: 'savedQuery',
      label: 'Q',
      profileId: 'p1',
      queryId: 'q1'
    });
    expect((await provider.getParent(savedQuery))?.kind).toBe('savedQueriesRoot');

    for (const kind of [
      'fieldsRoot',
      'valueListsRoot',
      'schemaSnapshotsRoot',
      'schemaDiffAction'
    ] as const) {
      const node = new FMExplorerItem({
        kind,
        label: kind,
        profileId: 'p1',
        layoutName: 'Contacts'
      });
      const parent = await provider.getParent(node);
      expect(parent?.kind).toBe('layout');
      expect(parent?.layoutName).toBe('Contacts');
    }

    for (const [kind, parentKind] of [
      ['field', 'fieldsRoot'],
      ['valueList', 'valueListsRoot'],
      ['schemaSnapshot', 'schemaSnapshotsRoot']
    ] as const) {
      const node = new FMExplorerItem({
        kind,
        label: kind,
        profileId: 'p1',
        layoutName: 'Contacts'
      });
      expect((await provider.getParent(node))?.kind).toBe(parentKind);
    }

    const envSet = new FMExplorerItem({
      kind: 'environmentSet',
      label: 'Set',
      environmentSetId: 'e1'
    });
    expect((await provider.getParent(envSet))?.kind).toBe('environmentSetsRoot');
    const envAction = new FMExplorerItem({
      kind: 'environmentSetAction',
      label: 'Compare',
      environmentSetId: 'e1'
    });
    expect((await provider.getParent(envAction))?.environmentSetId).toBe('e1');
    const job = new FMExplorerItem({ kind: 'job', label: 'Job', jobId: 'j1' });
    expect((await provider.getParent(job))?.kind).toBe('jobsRoot');
  });
});
