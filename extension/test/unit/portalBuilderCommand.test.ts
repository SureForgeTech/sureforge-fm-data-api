import * as vscode from 'vscode';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as filesystem from 'fs/promises';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'fs';
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import path from 'path';
import { eventRegistrationExample } from '@fmweb/shared';
import type { FmWebEnvironmentProfile } from '../../src/types/fmWeb';
import { registerFmWebProjectCommands } from '../../src/commands/fmWebProject';
import * as releases from '../../src/services/fmWebReleases';
import { PublishPortalPanel, type PublishPortalDeps } from '../../src/webviews/publishPortal';
const layoutEdit = vi.hoisted(() => vi.fn());
const editable = vi.hoisted(() => vi.fn());
const load = vi.hoisted(() => vi.fn());
vi.mock('fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof filesystem>();
  // writeFile keeps writing for real: the publish step must create the folder it writes into,
  // and a spy that swallows the write cannot see that it did not.
  return { ...actual, readFile: vi.fn(actual.readFile), writeFile: vi.fn(actual.writeFile) };
});
vi.mock('../../src/services/fmWebIntakeService', () => ({
  FmWebIntakeService: class {
    load = load;
    definitionPathForEdit = editable;
    layoutForEdit = layoutEdit;
    previewFiles = async () => ({ intakes: new Map() });
    exportSnapshot = async () => [];
  }
}));
const exportedForms = {
  formIds: ['event-registration', 'feedback-request', 'application', 'service-inquiry']
};
function mockSelectedExport() {
  vi.mocked(vscode.commands.executeCommand).mockImplementation(
    async (_name, options) =>
      ({
        formIds: (options as { formIds?: string[] } | undefined)?.formIds ?? exportedForms.formIds
      }) as never
  );
}
const approve = 'Approve FileMaker mappings';
const proceedUnfiltered = 'Publish unfiltered record pages';
const unfilteredMessage = 'Public record pages without a record filter';
/** The command asks for the starter first and the action second. */
function pick(action: string, starterId = 'event-registration') {
  vi.mocked(vscode.window.showQuickPick)
    .mockResolvedValueOnce({ label: 'Event Registration', starter: { id: starterId } } as never)
    .mockResolvedValueOnce({ action } as never);
}
let workspaceRoot = '/workspace';
const template = new Map(
  ['package.json', 'shared/package.json', 'shared/src/index.ts', 'app/api/health/route.ts'].map(
    (name) => [name, Buffer.from(name)] as const
  )
);
const getProfile = vi.fn();
let environments: FmWebEnvironmentProfile[] = [];
function seedGenerated(withRelated = false, scriptName?: string) {
  const generated = path.join(workspaceRoot, '.fmweb', 'generated');
  const put = (name: string, bytes: string | Buffer) => {
    const file = path.join(generated, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, bytes);
    if (name.startsWith('intakes/') || name.startsWith('intake-layouts/')) {
      const authored = path.join(
        workspaceRoot,
        '.fmweb',
        name.replace(/^intake-layouts\//, 'layouts/')
      );
      mkdirSync(path.dirname(authored), { recursive: true });
      writeFileSync(authored, bytes);
    }
  };
  for (const [name, bytes] of template) put('runtime-next/' + name, bytes);
  const { definition, layout } = eventRegistrationExample();
  const mappedLayout = {
    ...layout,
    id: 'dacaaabb-1111-4111-8111-111111111111',
    fmLayoutName: ' Registrations '
  };
  const fields = [definition.fields[0]!.id];
  const views = [
    {
      list: { fields, access: 'public', filter: [{ fieldId: 'session', equals: 'Morning' }] },
      detail: { fields: ['email'], access: 'staff' }
    },
    { list: { fields, access: 'staff' } },
    { detail: { fields, access: 'public' } },
    undefined
  ];
  for (const [index, id] of exportedForms.formIds.entries()) {
    const related =
      withRelated && id === 'service-inquiry'
        ? [
            {
              id: 'children',
              portal: 'Children',
              label: 'Children',
              fields: [{ id: 'name', fmFieldName: 'Children::Name', label: 'Name', kind: 'text' }]
            }
          ]
        : undefined;
    put(
      'intakes/' + id + '.intake.json',
      JSON.stringify({
        ...definition,
        id,
        layoutId: mappedLayout.id,
        views: views[index],
        related,
        postSubmitScript: scriptName ? { name: scriptName } : undefined
      })
    );
  }
  put('intake-layouts/' + mappedLayout.id + '.layout.json', JSON.stringify(mappedLayout));
}
/** Plant a link; a machine without link privileges skips the case rather than erroring. */
async function link(target: string, at: string): Promise<boolean> {
  try {
    await filesystem.symlink(target, at);
    return true;
  } catch (error) {
    if (['EPERM', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '')) return false;
    throw error;
  }
}
const mockGetLayoutSchema = vi.fn();
/** The FileMaker client the account scope check reads the account's reach through. */
const listLayouts = vi.fn();
const listScripts = vi.fn();
const mockGetLatestSnapshot = vi.fn();
const defaultLiveFields = (withRelated = false) => [
  { name: ' Full Name ', type: 'text', result: 'text' },
  { name: 'Email Address', type: 'text', result: 'text' },
  { name: 'Session', type: 'text', result: 'text' },
  { name: 'Notes', type: 'text', result: 'text' },
  ...(withRelated ? [{ name: 'Children::Name', type: 'text', result: 'text' }] : [])
];
function passingSchema() {
  const fields = defaultLiveFields(true);
  const metadata = {
    fieldMetaData: fields,
    portalMetaData: { Children: [{ name: 'Children::Name', type: 'text', result: 'text' }] }
  };
  mockGetLayoutSchema.mockResolvedValue({ supported: true, fromCache: false, metadata, fields });
  mockGetLatestSnapshot.mockResolvedValue({
    id: 'snap-1',
    profileId: 'profile-1',
    layout: ' Registrations ',
    capturedAt: '2026-12-18T00:00:00.000Z',
    source: 'auto',
    metadata,
    schemaVersion: 1
  });
}
function handler(
  runtime = { previewTemplateFiles: async () => template },
  command = 'filemakerDataApiTools.buildPortal'
) {
  registerFmWebProjectCommands({
    context: {} as never,
    profileStore: { getProfile, getActiveProfileId: () => 'profile-1' } as never,
    fmClient: { listLayouts, listScripts } as never,
    schemaService: {
      invalidateLayout: vi.fn(),
      isOfflineModeEnabled: () => false,
      getLayoutSchema: mockGetLayoutSchema
    } as never,
    snapshotStore: { getLatestSnapshot: mockGetLatestSnapshot } as never,
    fmWebProjectService: {
      getWorkspaceRoot: () => workspaceRoot,
      publishingEnvironments: async () => environments,
      readProjectConfig: async () => ({ activeProfileId: 'profile-1' })
    } as never,
    fmWebRuntimeGenerator: runtime as never,
    fmBridgeServer: {} as never,
    roleGuard: {} as never,
    secretStore: { getPassword: async () => undefined },
    logger: { error: vi.fn(), warn: vi.fn() } as never,
    refreshExplorer: vi.fn()
  });
  return vi
    .mocked(vscode.commands.registerCommand)
    .mock.calls.filter(([id]) => id === command)
    .pop()![1] as (arg?: unknown) => Promise<void>;
}
beforeEach(async () => {
  vi.clearAllMocks();
  passingSchema();
  // The form multi-select answers with every mapped form unless a test answers it itself.
  vi.mocked(vscode.window.showQuickPick).mockImplementation(async (items, options) =>
    (options as { canPickMany?: boolean } | undefined)?.canPickMany
      ? ((items as unknown as Array<{ mapped?: boolean }>).filter((item) => item.mapped) as never)
      : (undefined as never)
  );
  vi.mocked(vscode.window.showWarningMessage).mockImplementation(
    async (_message, ...items) =>
      (items.find(
        (item) => (item as unknown) === approve || (item as unknown) === proceedUnfiltered
      ) as never) ?? undefined
  );
  environments = [];
  getProfile.mockResolvedValue({ database: 'Profile DB' });
  // The account the connection sees: no layout and no script unless a test says otherwise.
  listLayouts.mockReset().mockResolvedValue([]);
  listScripts.mockReset().mockResolvedValue([]);
  (vscode.workspace as { isTrusted: boolean }).isTrusted = true;
  workspaceRoot = await mkdtemp(path.join(tmpdir(), 'fmweb-publish-test-'));
  const saved = {
    definitionPath: '/workspace/.fmweb/intakes/event-registration.intake.json',
    layout: { id: 'source-layout' }
  };
  load.mockReset().mockResolvedValue(saved);
  editable.mockReset().mockResolvedValue(saved.definitionPath);
  layoutEdit.mockReset().mockResolvedValue({
    id: 'source-layout',
    filePath: '/workspace/.fmweb/layouts/source.layout.json',
    valid: true
  });
});
afterEach(async () => {
  (vscode.workspace as { isTrusted: boolean }).isTrusted = true;
  await rm(workspaceRoot, { recursive: true, force: true });
});
describe('Publish Your Portal', () => {
  const direct = {
    name: 'Sales',
    authMode: 'direct',
    serverUrl: 'https://fm.example.com/',
    apiBasePath: '/fmi/data',
    apiVersionPath: 'vLatest',
    database: 'Sales',
    username: 'web'
  };

  it('opens the page with the connection and hands it the exact prepared version', async () => {
    seedGenerated();
    mockSelectedExport();
    getProfile.mockResolvedValue(direct);
    const show = vi.spyOn(PublishPortalPanel, 'show').mockReturnValue(undefined);
    await handler(
      undefined,
      'filemakerDataApiTools.publishPortal'
    )({
      starterId: 'event-registration',
      action: 'publish'
    });
    const deps = show.mock.lastCall![1] as PublishPortalDeps;
    expect(deps).toMatchObject({
      root: workspaceRoot,
      site: 'default',
      connection: {
        server: 'fm.example.com',
        dataApiUrl: 'https://fm.example.com/fmi/data/vLatest',
        database: 'Sales',
        username: 'web'
      }
    });
    // Opening the page prepares nothing.
    expect(existsSync(path.join(workspaceRoot, '.fmweb/deploy'))).toBe(false);
    const release = await deps.prepare();
    expect(release).toMatchObject({ version: '1' });
    expect(release!.forms.map(({ id }) => id).sort()).toEqual([...exportedForms.formIds].sort());
    expect(release!.files.get('runtime-next/package.json')!.toString()).toBe('package.json');
    show.mockRestore();
  });

  it.each([
    ['while forms are chosen', 'choose'],
    ['while the mappings are approved', 'approve']
  ])('publishes nothing when the connection moves to another file %s', async (_name, moment) => {
    seedGenerated();
    mockSelectedExport();
    getProfile.mockResolvedValue(direct);
    const move = () => getProfile.mockResolvedValue({ ...direct, database: 'Other' });
    if (moment === 'choose') {
      vi.mocked(vscode.window.showQuickPick).mockImplementationOnce(async (items) => {
        move();
        return (items as unknown as Array<{ mapped?: boolean }>).filter(
          (item) => item.mapped
        ) as never;
      });
    } else {
      vi.mocked(vscode.window.showWarningMessage).mockImplementation(async (_message, ...items) => {
        const asked = items as unknown[];
        if (asked.includes(approve)) move();
        return [approve, proceedUnfiltered].find((item) => asked.includes(item)) as never;
      });
    }
    const show = vi.spyOn(PublishPortalPanel, 'show').mockReturnValue(undefined);
    await handler(
      undefined,
      'filemakerDataApiTools.publishPortal'
    )({
      starterId: 'event-registration',
      action: 'publish'
    });
    const { prepare } = show.mock.lastCall![1] as PublishPortalDeps;
    await expect(prepare()).rejects.toThrow(/connection changed/);
    if (moment === 'choose') expect(mockGetLayoutSchema).not.toHaveBeenCalled();
    expect(existsSync(path.join(workspaceRoot, '.fmweb/deploy/default'))).toBe(false);
    show.mockRestore();
  });

  it('never publishes a version that another window prepared meanwhile', async () => {
    seedGenerated();
    mockSelectedExport();
    getProfile.mockResolvedValue(direct);
    const show = vi.spyOn(PublishPortalPanel, 'show').mockReturnValue(undefined);
    await handler(
      undefined,
      'filemakerDataApiTools.publishPortal'
    )({
      starterId: 'event-registration',
      action: 'publish'
    });
    const { prepare } = show.mock.lastCall![1] as PublishPortalDeps;
    const read = vi
      .spyOn(releases, 'readActiveRelease')
      .mockResolvedValueOnce({ version: '9', files: new Map(), forms: [] } as never);
    await expect(prepare()).rejects.toThrow(/Another version was prepared/);
    read.mockRestore();
    show.mockRestore();
  });

  it('keeps the file it compared when the connection changes while the page opens', async () => {
    environments = [{ id: 'live', name: 'Live', profileId: 'profile-1', database: 'Sales' }];
    getProfile.mockResolvedValue({ ...direct, database: 'Other' }).mockResolvedValueOnce(direct);
    vi.mocked(vscode.window.showQuickPick).mockResolvedValueOnce({
      environment: environments[0]
    } as never);
    const show = vi.spyOn(PublishPortalPanel, 'show').mockReturnValue(undefined);
    await handler(undefined, 'filemakerDataApiTools.publishPortal')();
    const deps = show.mock.lastCall![1] as PublishPortalDeps;
    expect(deps.connection?.database).toBe('Sales');
    await expect(deps.prepare()).rejects.toThrow(/connection changed/);
    show.mockRestore();
  });

  it('refuses an environment whose file the layout check would not open', async () => {
    environments = [{ id: 'live', name: 'Live', profileId: 'profile-1', database: 'Live File' }];
    getProfile.mockResolvedValue(direct);
    vi.mocked(vscode.window.showQuickPick).mockResolvedValueOnce({
      environment: environments[0]
    } as never);
    const show = vi.spyOn(PublishPortalPanel, 'show').mockReturnValue(undefined);
    await handler(undefined, 'filemakerDataApiTools.publishPortal')();
    expect(show).not.toHaveBeenCalled();
    expect(vi.mocked(vscode.window.showErrorMessage).mock.lastCall![0]).toMatch(
      /Live File.*opens Sales/
    );
    show.mockRestore();
  });

  it('gives the page no connection when it signs in through a proxy', async () => {
    getProfile.mockResolvedValue({ ...direct, authMode: 'proxy' });
    const show = vi.spyOn(PublishPortalPanel, 'show').mockReturnValue(undefined);
    await handler(undefined, 'filemakerDataApiTools.publishPortal')();
    expect(show.mock.lastCall![1].connection).toBeUndefined();
    show.mockRestore();
  });

  it('needs a trusted folder', async () => {
    (vscode.workspace as { isTrusted: boolean }).isTrusted = false;
    const show = vi.spyOn(PublishPortalPanel, 'show').mockReturnValue(undefined);
    await handler(undefined, 'filemakerDataApiTools.publishPortal')();
    expect(show).not.toHaveBeenCalled();
    show.mockRestore();
  });
});
describe('Build a Portal guided entry', () => {
  it('prepares, promotes and rolls back using the selected connection without regenerating on activation', async () => {
    seedGenerated();
    environments = [
      { id: 'test', name: 'Test', profileId: 'test-connection' },
      {
        id: 'live',
        name: 'Live',
        profileId: 'live-connection',
        database: ' Live DB ',
        publicUrl: 'https://portal.example'
      }
    ];
    getProfile.mockResolvedValue({
      database: 'Profile DB',
      serverUrl: 'https://person:synthetic@profile.example.test/private?token=synthetic-private'
    });
    const run = handler();
    const choose = (index: number) =>
      vi
        .mocked(vscode.window.showQuickPick)
        .mockResolvedValueOnce({ environment: environments[index] } as never);
    const { definition, layout } = eventRegistrationExample();
    load.mockResolvedValue({ definition });
    vi.mocked(filesystem.readFile).mockResolvedValue(JSON.stringify(layout) as never);
    mockSelectedExport();
    for (const index of [1, 0]) {
      pick('publish');
      choose(index);
      await run();
    }
    load.mockRejectedValue(new Error('The source form has since been deleted'));
    pick('promote');
    choose(0);
    choose(1);
    await run();
    const live = path.join(workspaceRoot, '.fmweb/deploy/live');
    expect(readFileSync(path.join(live, '.env.example'), 'utf8')).toContain(
      'FMWEB_DATA_DATABASE=\n'
    );
    expect(JSON.parse(readFileSync(path.join(live, 'portal.meta.json'), 'utf8'))).toMatchObject({
      version: '2',
      environmentId: 'test'
    });
    expect(JSON.parse(readFileSync(path.join(live, 'deployment.json'), 'utf8'))).toMatchObject({
      environmentId: 'live',
      profileId: 'live-connection',
      database: ' Live DB ',
      publicUrl: 'https://portal.example'
    });
    pick('rollback');
    choose(1);
    await run();
    expect(JSON.parse(readFileSync(path.join(live, 'portal.meta.json'), 'utf8')).version).toBe('1');
    expect(vscode.commands.executeCommand).toHaveBeenCalledTimes(2);
    expect(load).not.toHaveBeenCalled();
    const approvals = vi
      .mocked(vscode.window.showWarningMessage)
      .mock.calls.filter(([message]) => message.startsWith('Approve the exact FileMaker mappings'));
    expect(approvals).toHaveLength(4);
    for (const [, options] of approvals) {
      const detail = (options as vscode.MessageOptions).detail;
      expect(detail).toContain(
        'Record list (public)\n    Shows " Full Name "\n    Only records where "Session"'
      );
      expect(detail).toContain(
        'Record detail (signed-in staff only)\n    Shows "Email Address"\n    No record filter'
      );
      expect(detail).toContain('Record pages disabled');
      expect(detail).toContain('Selected profile server: "https://profile.example.test"');
      expect(detail).not.toContain('synthetic');
      expect(detail).toContain('including records outside the page filters');
      expect(detail).toContain(
        'Staff with edit access can update those records, unless a form says below that nobody can change them.'
      );
      expect(detail).not.toContain('edited or older runtime files');
    }
  });

  it('offers to keep edited runtime files when generating for publishing', async () => {
    const runtime = {
      previewTemplateFiles: async () => template,
      inspectPreviewFiles: async () => ['app/page.tsx'],
      removePreviewFiles: vi.fn(),
      generateRuntimeAppTemplate: vi.fn(async () => ({
        created: [],
        updated: [],
        skipped: ['app/page.tsx'],
        needsManualUpdate: []
      }))
    };
    handler(runtime);
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValueOnce(
      'Keep edits for publishing' as never
    );
    const generate = vi
      .mocked(vscode.commands.registerCommand)
      .mock.calls.filter(([id]) => id === 'filemakerDataApiTools.generateFmWebNextApp')
      .pop()![1];
    expect(await generate({ forPublishing: true })).toMatchObject({ formIds: [] });
    expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
      expect.stringContaining('app/page.tsx'),
      { modal: true },
      'Regenerate from template',
      'Keep edits for publishing'
    );
    expect(runtime.removePreviewFiles).not.toHaveBeenCalled();
    expect(runtime.generateRuntimeAppTemplate).toHaveBeenCalledOnce();
  });

  it('cancels the environment picker before regeneration', async () => {
    environments = [{ id: 'live', name: 'Live', profileId: 'live-profile' }];
    pick('publish');
    vi.mocked(vscode.window.showQuickPick).mockResolvedValueOnce(undefined);
    await handler()();
    expect(vscode.commands.executeCommand).not.toHaveBeenCalled();
    expect(existsSync(path.join(workspaceRoot, '.fmweb'))).toBe(false);
  });

  it('can open the web portal guide from the first picker without creating an app', async () => {
    vi.mocked(vscode.window.showQuickPick).mockImplementationOnce((async (
      items: vscode.QuickPickItem[]
    ) => items.find(({ label }) => label === 'Read the web portal guide')) as never);
    await handler()();
    expect(vscode.commands.executeCommand).toHaveBeenCalledExactlyOnceWith(
      'filemakerDataApiTools.openWebPortalPath'
    );
    expect(vscode.window.showQuickPick).toHaveBeenCalledOnce();
    expect(load).not.toHaveBeenCalled();
  });

  it('opens source Layout Mode when a mapping is invalid, without full form validation', async () => {
    load.mockRejectedValue(new Error('Invalid mapping'));
    pick('layout');
    await handler()();
    expect(load).not.toHaveBeenCalled();
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
      'filemakerDataApiTools.openLayoutMode',
      { layoutId: 'source-layout' }
    );
  });
  it('opens malformed source JSON directly for repair instead of sending it into the designer', async () => {
    layoutEdit.mockResolvedValue({
      id: 'source-layout',
      filePath: '/workspace/.fmweb/layouts/source.layout.json',
      valid: false
    });
    pick('layout');
    await handler()();
    expect(vscode.commands.executeCommand).not.toHaveBeenCalled();
    expect(vscode.workspace.openTextDocument).toHaveBeenCalledWith(
      expect.objectContaining({ fsPath: '/workspace/.fmweb/layouts/source.layout.json' })
    );
  });

  it('opens invalid saved data for repair through the advanced definition action', async () => {
    load.mockRejectedValue(new Error('Invalid definition'));
    pick('definition');
    await handler()();
    expect(vscode.window.showQuickPick).toHaveBeenLastCalledWith(
      expect.arrayContaining([
        expect.objectContaining({ label: 'Open the saved definition file', action: 'definition' })
      ]),
      expect.objectContaining({ placeHolder: 'Create → edit → preview → publish' })
    );
    expect(editable).toHaveBeenCalledWith('event-registration');
    expect(vscode.workspace.openTextDocument).toHaveBeenCalledWith(
      expect.objectContaining({
        fsPath: '/workspace/.fmweb/intakes/event-registration.intake.json'
      })
    );
    expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
      expect.stringContaining('repair')
    );
    expect(vscode.commands.executeCommand).not.toHaveBeenCalled();
  });

  it('adds the related-table create privilege when another exported form has related rows', async () => {
    seedGenerated(true);
    pick('publish');
    mockSelectedExport();
    const definition = eventRegistrationExample().definition;
    load.mockResolvedValue({ definition });
    vi.mocked(filesystem.readFile).mockResolvedValue(
      JSON.stringify(eventRegistrationExample().layout) as never
    );
    await handler()();
    const guide = readFileSync(path.join(workspaceRoot, '.fmweb', 'deploy', 'DEPLOY.md'), 'utf8');
    expect(String(guide)).toContain('Related tables: "Children"');
  });

  it('prepares the publishing folder with the deployment guide and environment contract', async () => {
    seedGenerated();
    pick('publish');
    mockSelectedExport();
    vi.mocked(load).mockResolvedValue({
      definition: eventRegistrationExample().definition
    } as never);
    const layout = { ...eventRegistrationExample().layout, fmLayoutName: ' Registrations ' };
    vi.mocked(filesystem.readFile).mockResolvedValue(JSON.stringify(layout) as never);
    await handler()();

    // The picker offers the step beside the export. Select forms before generation.
    expect(vscode.window.showQuickPick).toHaveBeenCalledWith(
      expect.arrayContaining([expect.objectContaining({ action: 'publish' })]),
      expect.anything()
    );
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
      'filemakerDataApiTools.generateFmWebNextApp',
      { forPublishing: true, formIds: expect.any(Array) }
    );
    const deployRoot = path.join(workspaceRoot, '.fmweb', 'deploy');
    const defaultBundle = await filesystem.realpath(path.join(deployRoot, 'default'));
    expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(
      expect.stringContaining(`Publishing folder is ready in ${defaultBundle} (version 1)`)
    );
    expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(
      expect.stringContaining(
        `A copy of the guide is in ${path.join('.fmweb', 'deploy', 'DEPLOY.md')}.`
      )
    );
    const guide = readFileSync(path.join(deployRoot, 'DEPLOY.md'), 'utf8');
    const envExample = readFileSync(path.join(deployRoot, '.env.example'), 'utf8');
    expect(guide).toContain('## Staff workspaces');
    expect(guide).toContain('.fmweb/workspaces.json');
    expect(envExample).toContain('FMWEB_WORKSPACES_FILE=');
    expect(guide).toContain('## Embed a public intake on an approved website');
    expect(guide).toContain('.fmweb/intake-embeddings.json');
    expect(guide).toContain('<iframe src="https://portal.example.com/intake/');
    expect(envExample).toContain('FMWEB_INTAKE_EMBEDDINGS_FILE=');
    // The folder the contract is written into must exist - the writes happen for real here, so
    // without the step creating the folder nothing lands and this fails.
    expect(existsSync(path.join(deployRoot, 'DEPLOY.md'))).toBe(true);
    expect(existsSync(path.join(deployRoot, '.env.example'))).toBe(true);
    expect(guide).toContain('Node.js host');
    expect(guide).not.toContain('Related tables:');
    expect(guide).toContain(
      'cd runtime-next\nnpm ci --ignore-scripts --include=optional\nnpm run build'
    );
    expect(guide).toContain('npm ci');
    expect(guide).toContain('Docker Engine 28.0.0 or later');
    expect(guide).toContain('direct routing disabled');
    expect(guide).toContain('-p 127.0.0.1:3000:3000');
    expect(guide).toContain('-v fmweb-intake-state:/portal/.fmweb-intake-state');
    // Copying the active bundle is step one: installing or building inside the active folder
    // leaves output the next Prepare for publishing refuses.
    const copyStep = guide.indexOf('Copy the active bundle to a separate folder');
    expect(copyStep).toBeGreaterThan(-1);
    expect(copyStep).toBeLessThan(guide.indexOf('npm ci'));
    expect(copyStep).toBeLessThan(guide.indexOf('npm run build'));
    expect(copyStep).toBeLessThan(guide.indexOf('npm start'));
    // The proxy must forward the public Host, port included: $host strips the port and breaks
    // any non-default-port portal, which the same-origin check then refuses.
    expect(guide).toContain('ORIGINAL Host header');
    expect(guide).toContain('proxy_set_header Host $http_host;');
    // The scheme too: HSTS is only sent when the app sees the request as HTTPS, which it
    // learns from this header, so a proxy that forwards only Host leaves HTTPS without it.
    expect(guide).toContain('proxy_set_header X-Forwarded-Proto $scheme;');
    // The staff session's properties and their tradeoffs are the operator's business too.
    expect(guide).toContain('the password never travels in a cookie');
    expect(guide).toContain('random server-side token');
    expect(guide).toContain('may not be given twice');
    expect(guide).toContain('as ONE unit');
    expect(guide).toContain('can be revoked at sign-out');
    expect(guide).toContain('the one process these instructions describe');
    expect(guide).toContain('held off across the deployment');
    expect(guide).toContain('can be revoked at sign-out');
    expect(guide).toContain('long, random');
    expect(guide).toContain(' Registrations ');
    expect(guide).toContain('/intake/event-registration');
    expect(guide).toContain('/intake/feedback-request');
    expect(guide).toContain(
      '- Record pages at `/portal/event-registration`: open to anyone with the link'
    );
    expect(guide).toContain(
      '- Record pages at `/portal/event-registration/record/<record-id>`: signed-in staff only'
    );
    expect(guide).toContain('- Record pages at `/portal/feedback-request`: signed-in staff only');
    expect(guide).toContain(
      '- Record pages at `/portal/application/record/<record-id>`: open to anyone with the link'
    );
    expect(guide).not.toContain('/portal/service-inquiry');
    expect(guide).toContain('add a bot check at the proxy or host');
    expect(guide).toContain('NODE_EXTRA_CA_CERTS');
    expect(guide).toContain('my-published-portal-does-not-work');
    expect(guide).toContain('Use a record-level calculation to limit them.');
    // The checklist names each form's exact layout, and a form that only creates records
    // names no edit rights and no script.
    expect(guide).toContain('## FileMaker account checklist');
    expect(guide).toContain('- Layout: " Registrations "');
    expect(guide).not.toContain('- Edit: needed');
    expect(guide).toContain('records that the portal account can read on the form');
    expect(guide).toContain('Real-server testing so far used a full-access account');
    expect(guide).toContain('## Keep it running');
    expect(guide).toContain('To exclude a form from a release, leave it unselected');
    expect(guide).toContain('per server process. Set a per-IP limit');
    expect(guide).toContain('FMWEB_INTAKE_MAX_PER_MINUTE');
    // The record reads share one deployment-wide budget, and the guide says so.
    expect(guide).toContain('FMWEB_LIST_MAX_PER_MINUTE');
    expect(guide).toContain('per server process');
    expect(guide).toContain('Plain HTTP is refused');
    expect(guide).toContain('FMWEB_ALLOW_INSECURE_DATA_API');
    expect(envExample).toContain('FMWEB_DATA_API_URL');
    expect(envExample).toContain('FMWEB_STAFF_SECRET');
    expect(envExample).toContain('\nFMWEB_ALLOW_INSECURE_DATA_API=\n');
    expect(envExample).toContain('\nFMWEB_INTAKE_MAX_PER_MINUTE=\n');
    expect(envExample).toContain('\nFMWEB_LIST_MAX_PER_MINUTE=\n');
    // The secrets themselves are named, never written.
    // Every line of the contract file names a variable and nothing more: no value may be
    // written beside an equals sign.
    for (const line of String(envExample).split('\n')) {
      if (line.trim() === '' || line.startsWith('#')) continue;
      expect(line, line).toMatch(/^FMWEB_[A-Z_]+=$/);
    }
    expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
      expect.stringContaining('all 4 bundled forms'),
      expect.objectContaining({
        modal: true,
        detail: expect.stringContaining('/intake/feedback-request → layout " Registrations "')
      }),
      approve
    );
  });

  it('preserves the previous default bundle when exact mapping approval is dismissed', async () => {
    seedGenerated();
    mockSelectedExport();
    const run = handler();
    pick('publish');
    await run();
    const activation = path.join(workspaceRoot, '.fmweb/deploy/default/deployment.json');
    const previous = readFileSync(activation);
    vi.mocked(vscode.window.showWarningMessage)
      .mockResolvedValueOnce(proceedUnfiltered as never)
      .mockResolvedValueOnce(undefined);
    vi.mocked(vscode.window.showWarningMessage).mockClear();
    pick('publish');
    await run();
    expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
      expect.stringContaining('Approve the exact FileMaker mappings'),
      expect.anything(),
      approve
    );
    expect(readFileSync(activation)).toEqual(previous);
    expect(readdirSync(path.join(workspaceRoot, '.fmweb/releases/default'))).toEqual(['1']);
  });

  it('requires a separate decision for a public record page without a filter, then the mapping approval', async () => {
    seedGenerated();
    mockSelectedExport();
    const run = handler();
    pick('publish');
    await run();
    const calls = vi.mocked(vscode.window.showWarningMessage).mock.calls;
    const decisions = calls.filter(([message]) => message === unfilteredMessage);
    expect(decisions).toHaveLength(1);
    const [, options, ...buttons] = decisions[0]!;
    expect(buttons).toEqual(['Cancel and return', proceedUnfiltered]);
    const detail = String((options as vscode.MessageOptions).detail);
    expect(detail).toContain(
      '/intake/application → layout " Registrations ": record detail without a record filter'
    );
    expect(detail).toContain('including records saved before the form existed');
    // A filtered public view, a staff-only view and disabled record pages are not this decision.
    expect(detail).not.toContain('/intake/event-registration');
    expect(detail).not.toContain('/intake/feedback-request');
    expect(detail).not.toContain('/intake/service-inquiry');
    // Accepting still leads to the mapping and exposure approval.
    expect(
      calls.filter(([message]) => message.startsWith('Approve the exact FileMaker mappings'))
    ).toHaveLength(1);
    expect(readdirSync(path.join(workspaceRoot, '.fmweb/releases/default'))).toEqual(['1']);
  });

  it('names the list, the detail, or both for every affected form', async () => {
    seedGenerated();
    const intakes = path.join(workspaceRoot, '.fmweb', 'generated', 'intakes');
    const edit = (id: string, views: unknown) => {
      const file = path.join(intakes, id + '.intake.json');
      const form = JSON.parse(readFileSync(file, 'utf8'));
      form.views = views;
      writeFileSync(file, JSON.stringify(form));
    };
    edit('feedback-request', { list: { fields: ['name'], access: 'public' } });
    edit('service-inquiry', {
      list: { fields: ['name'], access: 'public' },
      detail: { fields: ['email'], access: 'public' }
    });
    mockSelectedExport();
    const run = handler();
    pick('publish');
    await run();
    const decisions = vi
      .mocked(vscode.window.showWarningMessage)
      .mock.calls.filter(([message]) => message === unfilteredMessage);
    expect(decisions).toHaveLength(1);
    const detail = String((decisions[0]![1] as vscode.MessageOptions).detail);
    expect(detail).toContain(
      '/intake/feedback-request → layout " Registrations ": record list without a record filter'
    );
    expect(detail).toContain(
      '/intake/service-inquiry → layout " Registrations ": record list and detail without a record filter'
    );
    expect(detail).toContain(
      '/intake/application → layout " Registrations ": record detail without a record filter'
    );
  });

  it('skips the decision for a deliberate blank-value filter on a public view', async () => {
    seedGenerated();
    // The generated runtime carries the filter runtime a prepared portal has.
    const filterRuntime = Buffer.from('// portal views');
    const generated = path.join(workspaceRoot, '.fmweb', 'generated');
    mkdirSync(path.join(generated, 'runtime-next/lib'), { recursive: true });
    writeFileSync(path.join(generated, 'runtime-next/lib/portal-views.ts'), filterRuntime);
    const application = path.join(generated, 'intakes/application.intake.json');
    const form = JSON.parse(readFileSync(application, 'utf8'));
    form.views.detail.filter = [{ fieldId: form.fields[0].id, equals: '' }];
    writeFileSync(application, JSON.stringify(form));
    mockSelectedExport();
    const run = handler({
      previewTemplateFiles: async () =>
        new Map([...template, ['lib/portal-views.ts', filterRuntime]])
    });
    pick('publish');
    await run();
    const calls = vi.mocked(vscode.window.showWarningMessage).mock.calls;
    expect(calls.filter(([message]) => message === unfilteredMessage)).toHaveLength(0);
    expect(
      calls.filter(([message]) => message.startsWith('Approve the exact FileMaker mappings'))
    ).toHaveLength(1);
  });

  it('keeps the active bundle and its history when the unfiltered-pages decision is declined', async () => {
    seedGenerated();
    mockSelectedExport();
    const run = handler();
    pick('publish');
    await run();
    const activation = path.join(workspaceRoot, '.fmweb/deploy/default/deployment.json');
    const previous = readFileSync(activation);
    vi.mocked(vscode.window.showWarningMessage).mockImplementationOnce(
      async (_message, ...items) =>
        items.includes('Cancel and return' as never) ? ('Cancel and return' as never) : undefined
    );
    pick('publish');
    await run();
    expect(readFileSync(activation)).toEqual(previous);
    expect(readdirSync(path.join(workspaceRoot, '.fmweb/releases/default'))).toEqual(['1']);
    // The mapping approval was never reached on the declined run.
    expect(
      vi
        .mocked(vscode.window.showWarningMessage)
        .mock.calls.filter(([message]) =>
          message.startsWith('Approve the exact FileMaker mappings')
        )
    ).toHaveLength(1);
  });

  it('decides on the archived bytes when promoting and rolling back an unfiltered archive', async () => {
    seedGenerated();
    environments = [
      { id: 'test', name: 'Test', profileId: 'test-connection' },
      {
        id: 'live',
        name: 'Live',
        profileId: 'live-connection',
        database: ' Live DB ',
        publicUrl: 'https://portal.example'
      }
    ];
    mockSelectedExport();
    const run = handler();
    const choose = (index: number) =>
      vi
        .mocked(vscode.window.showQuickPick)
        .mockResolvedValueOnce({ environment: environments[index] } as never);
    pick('publish');
    choose(1);
    await run();
    // The second release names another layout; only the archive of the first keeps the old name.
    const layoutFile = path.join(
      workspaceRoot,
      '.fmweb/generated/intake-layouts/dacaaabb-1111-4111-8111-111111111111.layout.json'
    );
    const layout = JSON.parse(readFileSync(layoutFile, 'utf8'));
    layout.fmLayoutName = ' Renamed ';
    writeFileSync(layoutFile, JSON.stringify(layout));
    pick('publish');
    choose(0);
    await run();
    load.mockRejectedValue(new Error('The source form has since been deleted'));
    pick('promote');
    choose(0);
    choose(1);
    await run();
    pick('rollback');
    choose(1);
    await run();
    const decisions = vi
      .mocked(vscode.window.showWarningMessage)
      .mock.calls.filter(([message]) => message === unfilteredMessage)
      .map(([, options]) => String((options as vscode.MessageOptions).detail));
    expect(decisions).toHaveLength(4);
    // The promoted archive is version 2; the roll-back archive is version 1.
    expect(decisions[2]).toContain('/intake/application → layout " Renamed ": record detail');
    expect(decisions[3]).toContain('/intake/application → layout " Registrations ": record detail');
    expect(decisions[3]).not.toContain('Renamed');
  });

  it('refuses before creating anything when the folder above is a planted link', async () => {
    const outside = await mkdtemp(path.join(tmpdir(), 'fmweb-outside-'));
    // The link sits at .fmweb itself: mkdir would create the deploy folder OUTSIDE the
    // workspace if the containment check ran second.
    if (!(await link(outside, path.join(workspaceRoot, '.fmweb')))) {
      await rm(outside, { recursive: true, force: true });
      return;
    }
    // The picker answers are queued only once the case will run: a machine without link
    // privileges must not leave answers queued for the cases that follow.
    pick('publish');
    mockSelectedExport();
    vi.mocked(load).mockResolvedValue({
      definition: eventRegistrationExample().definition
    } as never);
    const layout = { ...eventRegistrationExample().layout, fmLayoutName: ' Registrations ' };
    vi.mocked(filesystem.readFile).mockResolvedValue(JSON.stringify(layout) as never);
    await handler()();

    // The check runs before the folder exists: nothing may be created outside, not even the
    // folder itself. A guard placed after mkdir creates it and then refuses.
    expect(readdirSync(outside)).toEqual([]);
    expect(vscode.window.showInformationMessage).not.toHaveBeenCalled();
    await rm(outside, { recursive: true, force: true });
  });

  it('refuses a publishing folder that is a planted link', async () => {
    seedGenerated();
    const outside = await mkdtemp(path.join(tmpdir(), 'fmweb-outside-'));
    mkdirSync(path.join(workspaceRoot, '.fmweb'), { recursive: true });
    if (!(await link(outside, path.join(workspaceRoot, '.fmweb', 'deploy')))) {
      await rm(outside, { recursive: true, force: true });
      return;
    }
    // The picker answers are queued only once the case will run: a machine without link
    // privileges must not leave answers queued for the cases that follow.
    pick('publish');
    mockSelectedExport();
    vi.mocked(load).mockResolvedValue({
      definition: eventRegistrationExample().definition
    } as never);
    const layout = { ...eventRegistrationExample().layout, fmLayoutName: ' Registrations ' };
    vi.mocked(filesystem.readFile).mockResolvedValue(JSON.stringify(layout) as never);
    await handler()();

    // The writes must not escape the workspace through a planted link.
    expect(existsSync(path.join(outside, 'DEPLOY.md'))).toBe(false);
    expect(existsSync(path.join(outside, '.env.example'))).toBe(false);
    expect(vscode.window.showInformationMessage).not.toHaveBeenCalled();
    await rm(outside, { recursive: true, force: true });
  });

  it('refuses a contract file that is a planted link', async () => {
    seedGenerated();
    const victim = path.join(workspaceRoot, 'victim.txt');
    writeFileSync(victim, 'do not touch');
    mkdirSync(path.join(workspaceRoot, '.fmweb', 'deploy'), { recursive: true });
    if (!(await link(victim, path.join(workspaceRoot, '.fmweb', 'deploy', 'DEPLOY.md')))) return;
    // The picker answers are queued only once the case will run: a machine without link
    // privileges must not leave answers queued for the cases that follow.
    pick('publish');
    mockSelectedExport();
    vi.mocked(load).mockResolvedValue({
      definition: eventRegistrationExample().definition
    } as never);
    const layout = { ...eventRegistrationExample().layout, fmLayoutName: ' Registrations ' };
    vi.mocked(filesystem.readFile).mockResolvedValue(JSON.stringify(layout) as never);
    await handler()();

    // A link at the target must not redirect the write onto the victim.
    expect(readFileSync(victim, 'utf8')).toBe('do not touch');
    expect(vscode.window.showInformationMessage).not.toHaveBeenCalled();
  });

  it.each([false, undefined, 'portal-data-incomplete'])(
    'writes no publishing folder when the app was not regenerated (%s)',
    async (generated) => {
      seedGenerated();
      pick('publish');
      vi.mocked(vscode.commands.executeCommand).mockResolvedValue(generated);
      vi.mocked(load).mockResolvedValue({
        definition: eventRegistrationExample().definition
      } as never);
      await handler()();
      expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
        'filemakerDataApiTools.generateFmWebNextApp',
        { forPublishing: true, formIds: expect.any(Array) }
      );
      expect(
        vi
          .mocked(filesystem.writeFile)
          .mock.calls.some(([file]) => /DEPLOY\.md|\.env\.example/.test(String(file)))
      ).toBe(false);
      expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
        expect.stringContaining('Publishing was not prepared')
      );
      expect(vscode.window.showInformationMessage).not.toHaveBeenCalledWith(
        expect.stringContaining('Publishing folder is ready')
      );
    }
  );

  it('blocks a form without a FileMaker layout before showing the approval', async () => {
    seedGenerated();
    const layout = {
      ...eventRegistrationExample().layout,
      id: 'dacaaabb-1111-4111-8111-111111111111',
      fmLayoutName: undefined
    };
    writeFileSync(
      path.join(workspaceRoot, `.fmweb/generated/intake-layouts/${layout.id}.layout.json`),
      JSON.stringify(layout)
    );
    pick('publish');
    mockSelectedExport();
    await handler()();

    expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
      expect.stringContaining('Choose FileMaker fields'),
      expect.anything(),
      expect.anything()
    );
    expect(vscode.window.showWarningMessage).not.toHaveBeenCalled();
    expect(existsSync(path.join(workspaceRoot, '.fmweb/deploy/default'))).toBe(false);
  });

  it('offers a sample journey without a saved profile and stops cleanly on cancel', async () => {
    // The starter is chosen and the action is cancelled: nothing is written.
    vi.mocked(vscode.window.showQuickPick)
      .mockResolvedValueOnce({
        label: 'Event Registration',
        starter: { id: 'event-registration' }
      } as never)
      .mockResolvedValueOnce(undefined);
    await handler()();
    expect(vscode.commands.executeCommand).not.toHaveBeenCalled();
    expect(load).not.toHaveBeenCalled();
    expect(vscode.window.showQuickPick).toHaveBeenCalledWith(
      expect.arrayContaining([expect.objectContaining({ action: 'create' })]),
      expect.objectContaining({ title: 'Build a Portal' })
    );
  });
  it('offers the starters the wizard offers, not only the event registration', async () => {
    vi.mocked(vscode.window.showQuickPick).mockResolvedValue(undefined);
    await handler()();
    expect(vscode.window.showQuickPick).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({ label: 'Event Registration' }),
        expect.objectContaining({ label: 'Feedback or Request Form' }),
        expect.objectContaining({ label: 'Service Inquiry' }),
        expect.objectContaining({ label: 'Appointment Request' }),
        expect.objectContaining({ label: 'Application' }),
        expect.objectContaining({ label: 'Contact Form' }),
        expect.objectContaining({ label: 'Support Ticket' }),
        expect.objectContaining({ label: 'Membership Sign-up' }),
        expect.objectContaining({ label: 'Suggestion Box' }),
        expect.objectContaining({ label: 'RSVP' })
      ]),
      expect.objectContaining({ title: 'Build a Portal · Starter' })
    );
  });
  it.each(['create', 'edit'])(
    'opens the form editor for the selected starter during %s',
    async (action) => {
      pick(action, 'service-inquiry');
      await handler()();
      expect(vscode.commands.executeCommand).toHaveBeenCalledExactlyOnceWith(
        'filemakerDataApiTools.createFmWebApp',
        { starter: 'service-inquiry' }
      );
      expect(vscode.workspace.openTextDocument).not.toHaveBeenCalled();
    }
  );
  it('previews and opens the source layout for the starter the user picked', async () => {
    pick('preview', 'service-inquiry');
    await handler()();
    expect(load).toHaveBeenCalledWith('service-inquiry');
    pick('layout', 'service-inquiry');
    await handler()();
    expect(layoutEdit).toHaveBeenCalledWith('service-inquiry');
  });
  it('refuses trust before offering actions or writing files', async () => {
    (vscode.workspace as { isTrusted: boolean }).isTrusted = false;
    await handler()();
    expect(vscode.window.showQuickPick).not.toHaveBeenCalled();
    expect(vscode.commands.executeCommand).not.toHaveBeenCalled();
  });
  it.each(['definition', 'preview', 'layout', 'export'])(
    'routes %s through saved data or existing commands',
    async (action) => {
      pick(action);
      await handler()();
      if (action === 'layout') expect(layoutEdit).toHaveBeenCalledWith('event-registration');
      else expect(load).toHaveBeenCalledWith('event-registration');
      if (action === 'preview')
        expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
          'filemakerDataApiTools.startFmWebPreviewServer',
          { intakeId: 'event-registration' }
        );
      else if (action === 'export')
        expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
          'filemakerDataApiTools.generateFmWebNextApp'
        );
      else if (action === 'layout')
        expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
          'filemakerDataApiTools.openLayoutMode',
          { layoutId: 'source-layout' }
        );
      else
        expect(vscode.workspace.openTextDocument).toHaveBeenCalledWith(
          expect.objectContaining({
            fsPath: '/workspace/.fmweb/intakes/event-registration.intake.json'
          })
        );
    }
  );
  it.each(['preview', 'export'])(
    'says to create the portal first when %s runs before it exists',
    async (action) => {
      load.mockRejectedValue(
        Object.assign(
          new Error(
            "ENOENT: no such file or directory, lstat '/workspace/.fmweb/intakes/event-registration.intake.json'"
          ),
          { code: 'ENOENT' }
        )
      );
      editable.mockRejectedValue(
        Object.assign(
          new Error(
            "ENOENT: no such file or directory, lstat '/workspace/.fmweb/intakes/event-registration.intake.json'"
          ),
          { code: 'ENOENT' }
        )
      );
      pick(action);
      await handler()();
      expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
        expect.stringContaining('has not been created yet')
      );
      expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
        expect.stringContaining('Create or resume the app')
      );
      expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
      expect(vscode.commands.executeCommand).not.toHaveBeenCalled();
      expect(existsSync(path.join(workspaceRoot, '.fmweb', 'deploy'))).toBe(false);
    }
  );

  it('keeps the missing-layout error when the portal exists but its source layout is gone', async () => {
    load.mockRejectedValue(
      Object.assign(
        new Error(
          "ENOENT: no such file or directory, open '/workspace/.fmweb/layouts/custom.layout.json'"
        ),
        { code: 'ENOENT' }
      )
    );
    pick('preview');
    await handler()();
    expect(editable).toHaveBeenCalledWith('event-registration');
    expect(vscode.window.showWarningMessage).not.toHaveBeenCalledWith(
      expect.stringContaining('has not been created yet')
    );
    expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
      expect.stringContaining('custom.layout.json'),
      expect.anything(),
      expect.anything()
    );
    expect(vscode.commands.executeCommand).not.toHaveBeenCalled();
  });

  it('shows a repairable error for invalid saved data and never starts a preview', async () => {
    load.mockRejectedValue(new Error('Invalid definition'));
    pick('preview');
    await handler()();
    expect(vscode.window.showErrorMessage).toHaveBeenCalled();
    expect(vscode.commands.executeCommand).not.toHaveBeenCalled();
  });
});

describe('choosing the forms a release carries', () => {
  /** Two mapped forms (event-registration, application) and one saved sample that is not mapped. */
  function seedWithDraft() {
    seedGenerated();
    const generated = path.join(workspaceRoot, '.fmweb', 'generated');
    const sample = eventRegistrationExample().layout;
    writeFileSync(
      path.join(generated, 'intake-layouts', sample.id + '.layout.json'),
      JSON.stringify(sample)
    );
    const draft = path.join(generated, 'intakes/feedback-request.intake.json');
    const form = JSON.parse(readFileSync(draft, 'utf8'));
    form.layoutId = sample.id;
    writeFileSync(draft, JSON.stringify(form));
    const saved = path.join(workspaceRoot, '.fmweb');
    writeFileSync(path.join(saved, 'layouts', sample.id + '.layout.json'), JSON.stringify(sample));
    writeFileSync(path.join(saved, 'intakes/feedback-request.intake.json'), JSON.stringify(form));
    // Keep the old generated copy to prove the new release uses the saved selection.
    rmSync(path.join(saved, 'intakes/service-inquiry.intake.json'), { force: true });
    mockSelectedExport();
  }
  const multiSelect = () =>
    vi
      .mocked(vscode.window.showQuickPick)
      .mock.calls.find(([, options]) => (options as { canPickMany?: boolean })?.canPickMany);
  const approvals = () =>
    vi
      .mocked(vscode.window.showWarningMessage)
      .mock.calls.filter(([message]) => message.startsWith('Approve the exact FileMaker mappings'));

  it('opens selection when the saved library is larger than a release', async () => {
    seedWithDraft();
    const root = path.join(workspaceRoot, '.fmweb', 'intakes');
    const draft = JSON.parse(readFileSync(path.join(root, 'feedback-request.intake.json'), 'utf8'));
    for (let index = 0; index < 50; index++) {
      const id = `saved-draft-${index}`;
      writeFileSync(path.join(root, `${id}.intake.json`), JSON.stringify({ ...draft, id }));
    }
    pick('publish');
    vi.mocked(vscode.window.showQuickPick).mockResolvedValueOnce([
      { formId: 'event-registration' }
    ] as never);
    await handler()();
    expect(multiSelect()?.[0]).toHaveLength(53);
    expect(readdirSync(path.join(workspaceRoot, '.fmweb/deploy/default/intakes'))).toEqual([
      'event-registration.intake.json'
    ]);
  });

  it('bundles only the confirmed form and leaves the draft and the other form on disk', async () => {
    seedWithDraft();
    const run = handler();
    pick('publish');
    vi.mocked(vscode.window.showQuickPick).mockResolvedValueOnce([
      { formId: 'event-registration' }
    ] as never);
    await run();

    const active = path.join(workspaceRoot, '.fmweb/deploy/default');
    expect(readdirSync(path.join(active, 'intakes'))).toEqual(['event-registration.intake.json']);
    expect(readdirSync(path.join(active, 'intake-layouts'))).toEqual([
      'dacaaabb-1111-4111-8111-111111111111.layout.json'
    ]);
    // Nothing was deleted from the generated app.
    expect(readdirSync(path.join(workspaceRoot, '.fmweb/generated/intakes')).sort()).toEqual([
      'application.intake.json',
      'event-registration.intake.json',
      'feedback-request.intake.json',
      'service-inquiry.intake.json'
    ]);

    // The selection showed each form's exact mapped layout and included count.
    const items = multiSelect()![0] as unknown as Array<{
      description: string;
      detail: string;
      picked: boolean;
      formId: string;
    }>;
    expect(items.find((item) => item.formId === 'event-registration')).toMatchObject({
      description: 'layout " Registrations "',
      detail: `/intake/event-registration · ${eventRegistrationExample().definition.fields.length} fields included`,
      picked: true
    });
    expect(items.find((item) => item.formId === 'application')).toMatchObject({
      description: 'layout " Registrations "',
      picked: false
    });
    expect(items.find((item) => item.formId === 'feedback-request')?.description).toBe(
      'not mapped to a FileMaker layout'
    );

    // The approval and the guide describe only the bundled form.
    expect(approvals()).toHaveLength(1);
    const detail = String((approvals()[0]![1] as vscode.MessageOptions).detail);
    expect(detail).toContain('/intake/event-registration');
    expect(detail).not.toContain('/intake/application');
    expect(detail).not.toContain('/intake/feedback-request');
    const guide = readFileSync(path.join(workspaceRoot, '.fmweb/deploy/DEPLOY.md'), 'utf8');
    expect(guide).toContain('/intake/event-registration');
    expect(guide).not.toContain('/intake/application');
    expect(guide).toContain('Never edit files inside `.fmweb/deploy/` directly');
    expect(guide).toContain('read-only schema dry run');
  });

  it('does not activate existing generated files when the selected forms were not exported', async () => {
    seedWithDraft();
    pick('publish');
    vi.mocked(vscode.commands.executeCommand).mockResolvedValue({ formIds: [] });
    await handler()();
    expect(existsSync(path.join(workspaceRoot, '.fmweb/deploy/default/deployment.json'))).toBe(
      false
    );
    expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
      expect.stringContaining('form selection changed during export')
    );
  });

  it('links to an included staff page when the starter is not selected', async () => {
    seedWithDraft();
    pick('publish');
    vi.mocked(vscode.window.showQuickPick).mockResolvedValueOnce([
      { formId: 'application' }
    ] as never);
    await handler()();
    const guide = readFileSync(path.join(workspaceRoot, '.fmweb/deploy/DEPLOY.md'), 'utf8');
    expect(guide).toContain('/staff/application');
    expect(guide).not.toContain('/staff/event-registration');
  });

  it('keeps the prior active release when the selection is cancelled or empty', async () => {
    seedWithDraft();
    const run = handler();
    pick('publish');
    await run();
    const activation = path.join(workspaceRoot, '.fmweb/deploy/default/deployment.json');
    const previous = readFileSync(activation);
    expect(readdirSync(path.join(workspaceRoot, '.fmweb/deploy/default/intakes')).sort()).toEqual([
      'application.intake.json',
      'event-registration.intake.json'
    ]);

    pick('publish');
    vi.mocked(vscode.window.showQuickPick).mockResolvedValueOnce(undefined as never);
    await run();
    expect(readFileSync(activation)).toEqual(previous);

    pick('publish');
    vi.mocked(vscode.window.showQuickPick).mockResolvedValueOnce([] as never);
    await run();
    expect(readFileSync(activation)).toEqual(previous);
    expect(readdirSync(path.join(workspaceRoot, '.fmweb/releases/default'))).toEqual(['1']);
    expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
      expect.stringContaining('no form was selected')
    );
    // Only the first run reached the mapping approval.
    expect(approvals()).toHaveLength(1);
  });

  it('refuses a selected form that is not mapped to a FileMaker layout', async () => {
    seedWithDraft();
    const run = handler();
    pick('publish');
    vi.mocked(vscode.window.showQuickPick).mockResolvedValueOnce([
      { formId: 'feedback-request' }
    ] as never);
    await run();
    expect(existsSync(path.join(workspaceRoot, '.fmweb/deploy/default'))).toBe(false);
    expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
      expect.stringContaining('not mapped to a FileMaker layout')
    );
    expect(approvals()).toHaveLength(0);
  });

  it('keeps the archived form set through promotion and rollback', async () => {
    seedGenerated();
    mockSelectedExport();
    environments = [
      { id: 'test', name: 'Test', profileId: 'test-connection' },
      {
        id: 'live',
        name: 'Live',
        profileId: 'live-connection',
        database: ' Live DB ',
        publicUrl: 'https://portal.example'
      }
    ];
    const run = handler();
    const choose = (index: number) =>
      vi
        .mocked(vscode.window.showQuickPick)
        .mockResolvedValueOnce({ environment: environments[index] } as never);
    // Version 1 in live carries one form; version 2 in test carries two.
    pick('publish');
    choose(1);
    vi.mocked(vscode.window.showQuickPick).mockResolvedValueOnce([
      { formId: 'event-registration' }
    ] as never);
    await run();
    pick('publish');
    choose(0);
    vi.mocked(vscode.window.showQuickPick).mockResolvedValueOnce([
      { formId: 'event-registration' },
      { formId: 'application' }
    ] as never);
    await run();
    load.mockRejectedValue(new Error('The source form has since been deleted'));
    pick('promote');
    choose(0);
    choose(1);
    await run();
    expect(readdirSync(path.join(workspaceRoot, '.fmweb/deploy/live/intakes')).sort()).toEqual([
      'application.intake.json',
      'event-registration.intake.json'
    ]);
    pick('rollback');
    choose(1);
    await run();
    expect(readdirSync(path.join(workspaceRoot, '.fmweb/deploy/live/intakes'))).toEqual([
      'event-registration.intake.json'
    ]);
  });
});

describe('the FileMaker account scope check in the prepare flow', () => {
  it('warns when the account can see a layout no saved portal uses', async () => {
    seedGenerated();
    listLayouts.mockResolvedValue([' Registrations ', 'Invoices']);
    listScripts.mockResolvedValue([]);
    pick('publish');
    mockSelectedExport();

    await handler()();

    expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
      expect.stringContaining('FileMaker account scope')
    );
    expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
      expect.stringContaining('1 layout ("Invoices")')
    );
    expect(vscode.window.showInformationMessage).not.toHaveBeenCalledWith(
      expect.stringContaining('FileMaker account scope')
    );
  });

  it('reports an all-clear when the account sees only what the saved portals use', async () => {
    seedGenerated();
    listLayouts.mockResolvedValue([' Registrations ']);
    listScripts.mockResolvedValue([]);
    pick('publish');
    mockSelectedExport();

    await handler()();

    expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(
      expect.stringContaining('the account reaches exactly what the saved portals use.')
    );
    expect(vscode.window.showWarningMessage).not.toHaveBeenCalledWith(
      expect.stringContaining('FileMaker account scope')
    );
  });

  it('counts the script a saved portal runs', async () => {
    seedGenerated(false, 'After Save');
    listLayouts.mockResolvedValue([' Registrations ']);
    listScripts.mockResolvedValue([]);
    pick('publish');
    mockSelectedExport();

    await handler()();

    // The script the saved portal runs is needed by it, so the account cannot do without it.
    expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
      expect.stringContaining(
        '"After Save" is needed by a saved portal and not available to the account'
      )
    );
  });

  it('warns when the account can see a script no saved portal runs', async () => {
    seedGenerated();
    listLayouts.mockResolvedValue([' Registrations ']);
    listScripts.mockResolvedValue(['Wipe']);
    pick('publish');
    mockSelectedExport();

    await handler()();

    // The saved portal runs no script, so the script the account can see is one no portal uses.
    expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
      expect.stringContaining('1 script ("Wipe")')
    );
    expect(vscode.window.showInformationMessage).not.toHaveBeenCalledWith(
      expect.stringContaining('reaches exactly')
    );
  });

  it('leaves the script a saved portal runs out of the extra list', async () => {
    seedGenerated(false, 'After Save');
    listLayouts.mockResolvedValue([' Registrations ']);
    listScripts.mockResolvedValue(['After Save', 'Wipe']);
    pick('publish');
    mockSelectedExport();

    await handler()();

    expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
      expect.stringContaining('1 script ("Wipe")')
    );
    expect(vscode.window.showWarningMessage).not.toHaveBeenCalledWith(
      expect.stringContaining('"After Save")')
    );
  });

  it('says how many saved portals it could not read and claims no exact match', async () => {
    seedGenerated();
    // A saved portal whose layout file is gone cannot be read: it is left out of the comparison.
    writeFileSync(
      path.join(workspaceRoot, '.fmweb', 'intakes', 'unreadable-portal.intake.json'),
      JSON.stringify({
        ...eventRegistrationExample().definition,
        id: 'unreadable-portal',
        layoutId: 'missing-layout-id'
      })
    );
    listLayouts.mockResolvedValue([' Registrations ']);
    listScripts.mockResolvedValue([]);
    pick('publish');
    mockSelectedExport();

    await handler()();

    expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
      expect.stringContaining('1 saved portal could not be read and was left out of the comparison')
    );
    expect(vscode.window.showInformationMessage).not.toHaveBeenCalledWith(
      expect.stringContaining('reaches exactly')
    );
  });

  it.each([
    ['layout', 'the layout list could not be read'],
    ['script', 'the script list could not be read']
  ])('reports a failed %s probe honestly and still finishes Prepare', async (kind, said) => {
    seedGenerated();
    listLayouts.mockResolvedValue([' Registrations ']);
    listScripts.mockResolvedValue([]);
    // The probe fails the way a dropped connection fails it.
    if (kind === 'layout') listLayouts.mockRejectedValue(new Error('the connection dropped'));
    else listScripts.mockRejectedValue(new Error('the connection dropped'));
    pick('publish');
    mockSelectedExport();

    await handler()();

    // A probe that failed is unknown, never an all-clear.
    expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(expect.stringContaining(said));
    expect(vscode.window.showInformationMessage).not.toHaveBeenCalledWith(
      expect.stringContaining('reaches exactly')
    );
    // Prepare still finishes: the guide is written and the release is ready.
    expect(existsSync(path.join(workspaceRoot, '.fmweb', 'deploy', 'DEPLOY.md'))).toBe(true);
    expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(
      expect.stringContaining('Publishing folder is ready')
    );
  });

  it("probes the destination environment's own connection profile", async () => {
    seedGenerated();
    // The environment publishes with its own connection, and that is not the active one.
    environments = [{ id: 'live', name: 'Live', profileId: 'live-connection' }];
    getProfile.mockImplementation(async (id: string) => ({
      database: 'Sales',
      serverUrl: `https://${id}.example.test`,
      username: id
    }));
    listLayouts.mockResolvedValue([' Registrations ']);
    listScripts.mockResolvedValue([]);
    mockSelectedExport();
    pick('publish');
    vi.mocked(vscode.window.showQuickPick).mockResolvedValueOnce({
      environment: environments[0]
    } as never);

    await handler()();

    // The account that is checked is the one the destination environment publishes with.
    expect(getProfile).toHaveBeenCalledWith('live-connection');
    expect(listLayouts).toHaveBeenCalledWith(
      expect.objectContaining({ username: 'live-connection' })
    );
    expect(listScripts).toHaveBeenCalledWith(
      expect.objectContaining({ username: 'live-connection' })
    );
    // The active connection is a different account, and it is not the one that was checked.
    expect(listLayouts).not.toHaveBeenCalledWith(
      expect.objectContaining({ username: 'profile-1' })
    );
  });

  it('shows what the check cannot tell', async () => {
    seedGenerated();
    listLayouts.mockResolvedValue([' Registrations ']);
    listScripts.mockResolvedValue([]);
    pick('publish');
    mockSelectedExport();

    await handler()();

    // The list the check built travels with the message, so the reader does not take an
    // all-clear for more than it says.
    expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(
      expect.stringContaining('never writes or deletes a record')
    );
    expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(
      expect.stringContaining('stays a manual step in FileMaker Pro')
    );
  });

  it('writes the copy of what the check cannot tell into the guide', async () => {
    seedGenerated();
    listLayouts.mockResolvedValue([' Registrations ']);
    listScripts.mockResolvedValue([]);
    pick('publish');
    mockSelectedExport();

    await handler()();

    // The guide a portal operator follows carries the same copy.
    const guide = readFileSync(path.join(workspaceRoot, '.fmweb', 'deploy', 'DEPLOY.md'), 'utf8');
    expect(guide).toContain('It cannot tell what the account may do with the records it can see');
    // The guide wraps its lines, so the sentences are matched across the wrap.
    expect(guide).toMatch(/never writes or\s+deletes a record/);
    expect(guide).toMatch(/may be refused by its privilege set or simply\s+absent from the file/);
  });
});

describe('Prepare for publishing from the saved editor', () => {
  it('enters Prepare with the saved form and step, without the starter and action pickers', async () => {
    seedGenerated();
    mockSelectedExport();
    await handler()({ starterId: 'event-registration', action: 'publish' });
    // Only the form selection is asked; the starter and the step are already known.
    expect(vscode.window.showQuickPick).toHaveBeenCalledTimes(1);
    expect(
      (vi.mocked(vscode.window.showQuickPick).mock.calls[0]![1] as { canPickMany?: boolean })
        .canPickMany
    ).toBe(true);
    expect(existsSync(path.join(workspaceRoot, '.fmweb/deploy/default/portal.meta.json'))).toBe(
      true
    );
  });

  it('keeps the active bundle unchanged when the mapping approval is declined on that path', async () => {
    seedGenerated();
    mockSelectedExport();
    vi.mocked(vscode.window.showWarningMessage)
      .mockResolvedValueOnce(proceedUnfiltered as never)
      .mockResolvedValueOnce(undefined);
    await handler()({ starterId: 'event-registration', action: 'publish' });
    expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
      expect.stringContaining('Approve the exact FileMaker mappings'),
      expect.anything(),
      approve
    );
    expect(existsSync(path.join(workspaceRoot, '.fmweb/deploy/default'))).toBe(false);
  });

  it('asks for the starter and the step again when the argument is not that path', async () => {
    seedGenerated();
    mockSelectedExport();
    await handler()({ starterId: '../outside', action: 'publish' });
    expect(vscode.window.showQuickPick).toHaveBeenCalledTimes(1);
    expect(vi.mocked(vscode.window.showQuickPick).mock.calls[0]![0]).toEqual(
      expect.arrayContaining([expect.objectContaining({ label: 'Read the web portal guide' })])
    );
    expect(existsSync(path.join(workspaceRoot, '.fmweb/deploy/default'))).toBe(false);
  });
});

describe('pre-publish layout schema dry run', () => {
  it('blocks publishing when two selected portals have observed layout breaks, names every portal and field, and links to remapping', async () => {
    seedGenerated();
    pick('publish');
    mockSelectedExport();
    vi.mocked(load).mockResolvedValue({
      definition: eventRegistrationExample().definition
    } as never);
    const layout = { ...eventRegistrationExample().layout, fmLayoutName: ' Registrations ' };
    vi.mocked(filesystem.readFile).mockResolvedValue(JSON.stringify(layout) as never);

    // Notes was removed on the server, and Session became a calculation (lost writability).
    const brokenFields = [
      { name: ' Full Name ', type: 'text', result: 'text' },
      { name: 'Email Address', type: 'text', result: 'text' },
      { name: 'Session', type: 'calculation', result: 'text' }
    ];
    mockGetLayoutSchema.mockResolvedValue({
      supported: true,
      fromCache: false,
      metadata: { fieldMetaData: brokenFields },
      fields: brokenFields
    });
    const remap = 'Open First Affected Form';
    vi.mocked(vscode.window.showWarningMessage).mockImplementation(async (message) => {
      if (String(message).includes('layout changes break')) return remap as never;
      return undefined;
    });

    await handler()();

    expect(String(vi.mocked(vscode.window.showWarningMessage).mock.calls[0]![0])).toContain(
      'layout changes break'
    );
    const options = vi.mocked(vscode.window.showWarningMessage).mock.calls[0]![1] as {
      detail: string;
    };
    // Every selected portal sharing the broken layout is named with its exact broken fields.
    for (const formId of [
      'event-registration',
      'feedback-request',
      'application',
      'service-inquiry'
    ]) {
      expect(options.detail).toContain(formId);
    }
    expect(options.detail).toContain('Notes');
    expect(options.detail).toContain('Session');
    expect(options.detail).toMatch(/renamed or removed/i);
    expect(options.detail).toMatch(/read-only/i);
    // Nothing was regenerated or published, and the remap link opens the affected form.
    expect(vi.mocked(vscode.commands.executeCommand)).toHaveBeenCalledWith(
      'filemakerDataApiTools.createFmWebApp',
      { starter: 'application', source: 'filemaker', changeSource: true }
    );
    expect(existsSync(path.join(workspaceRoot, '.fmweb/deploy/default/deployment.json'))).toBe(
      false
    );
  });

  it('distinguishes unverified server metadata from a verified check and never publishes it silently', async () => {
    seedGenerated();
    pick('publish');
    mockSelectedExport();
    vi.mocked(load).mockResolvedValue({
      definition: eventRegistrationExample().definition
    } as never);
    const layout = { ...eventRegistrationExample().layout, fmLayoutName: ' Registrations ' };
    vi.mocked(filesystem.readFile).mockResolvedValue(JSON.stringify(layout) as never);
    mockGetLayoutSchema.mockResolvedValue({
      supported: false,
      fromCache: false,
      fields: [],
      unavailableReason: 'server',
      message: 'This account cannot read field details.'
    });

    // Operator cancels the unverified warning: nothing is published.
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValue(undefined as never);
    await handler()();
    const warning = String(vi.mocked(vscode.window.showWarningMessage).mock.calls[0]![0]);
    expect(warning).toMatch(/unverified/i);
    expect(warning).not.toMatch(/schema check passed/i);
    expect(existsSync(path.join(workspaceRoot, '.fmweb/deploy/default/deployment.json'))).toBe(
      false
    );

    // Operator explicitly chooses to publish despite unverified evidence.
    const publishAnyway = 'Publish Without Full Verification';
    vi.mocked(vscode.window.showWarningMessage).mockImplementation(async (message) => {
      if (String(message).includes('unverified')) return publishAnyway as never;
      if (String(message).includes('without a record filter')) return proceedUnfiltered as never;
      if (String(message).includes('Approve the exact FileMaker mappings')) return approve as never;
      return undefined;
    });
    pick('publish');
    await handler()();
    expect(existsSync(path.join(workspaceRoot, '.fmweb/deploy/default/deployment.json'))).toBe(
      true
    );
  });

  it('publishes without an unverified warning when fresh metadata and the saved snapshot match', async () => {
    seedGenerated();
    pick('publish');
    mockSelectedExport();
    vi.mocked(load).mockResolvedValue({
      definition: eventRegistrationExample().definition
    } as never);
    const layout = { ...eventRegistrationExample().layout, fmLayoutName: ' Registrations ' };
    vi.mocked(filesystem.readFile).mockResolvedValue(JSON.stringify(layout) as never);

    await handler()();

    expect(existsSync(path.join(workspaceRoot, '.fmweb/deploy/default/deployment.json'))).toBe(
      true
    );
    for (const call of vi.mocked(vscode.window.showWarningMessage).mock.calls) {
      expect(String(call[0])).not.toMatch(/unverified/i);
      expect(String(call[0])).not.toContain('layout changes break');
    }
  });
});
