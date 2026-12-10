import { describe, it, expect, vi } from 'vitest';

import { FMClientError } from '../../../src/services/errors';
import { FMExplorerProvider, FMExplorerItem } from '../../../src/views/fmExplorer';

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
