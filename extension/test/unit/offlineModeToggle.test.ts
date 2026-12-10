import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';

import { registerOfflineCommands } from '../../src/commands/offline';
import { OfflineModeService } from '../../src/offline/offlineModeService';
import {
  command,
  layout,
  logger,
  profile,
  profileStore,
  resetCommandMocks
} from '../helpers/commandHarness';

interface Scopes {
  globalValue?: boolean;
  workspaceValue?: boolean;
  workspaceFolderValue?: boolean;
  globalRemoteValue?: boolean;
}

/** A settings object whose `update` really changes the scope it is given. */
function makeConfiguration(initial: Scopes) {
  const scopes: Scopes = { ...initial };
  const update = vi.fn(async (_key: string, value: boolean, target: number) => {
    if (target === vscode.ConfigurationTarget.Global) scopes.globalValue = value;
    else if (target === vscode.ConfigurationTarget.Workspace) scopes.workspaceValue = value;
    else throw new Error('Unable to write to Workspace Settings because no workspace is opened.');
  });
  return {
    update,
    scopes,
    configuration: {
      get: (_key: string, fallback?: boolean) => scopes.globalValue ?? fallback,
      inspect: () => ({ key: 'offline.mode', defaultValue: false, ...scopes }),
      update
    }
  };
}

function makeService(initial: Scopes) {
  const settings = makeConfiguration(initial);
  const service = new OfflineModeService(
    { warn: vi.fn() },
    {
      getWorkspaceRoot: () => undefined,
      getConfiguration: () => settings.configuration as never
    }
  );
  return { service, ...settings };
}

describe('OfflineModeService.toggleOfflineMode', () => {
  it('writes the user scope, never the workspace, so it works with no folder open', async () => {
    const { service, update, scopes } = makeService({});

    const result = await service.toggleOfflineMode();

    expect(result).toEqual({ requested: true, effective: true });
    expect(update).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith('offline.mode', true, vscode.ConfigurationTarget.Global);
    expect(scopes.workspaceValue).toBeUndefined();
  });

  it('turns an offline mode set in user settings off', async () => {
    const { service } = makeService({ globalValue: true });
    expect(await service.toggleOfflineMode()).toEqual({ requested: false, effective: false });
  });

  it('reports that a workspace setting keeps offline mode on', async () => {
    const { service } = makeService({ globalValue: false, workspaceValue: true });
    expect(await service.toggleOfflineMode(false)).toEqual({
      requested: false,
      effective: true,
      keptOnBy: 'the workspace settings'
    });
  });

  it('names the workspace folder as the source when it is the one keeping it on', async () => {
    expect(
      (await makeService({ workspaceFolderValue: true }).service.toggleOfflineMode(false)).keptOnBy
    ).toBe('the workspace folder settings');
  });
});

describe('Toggle Offline Mode command', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  async function run(initial: Scopes): Promise<string> {
    const { service } = makeService(initial);
    registerOfflineCommands({
      profileStore: {} as never,
      fmClient: {} as never,
      offlineModeService: service,
      roleGuard: { applyContexts: vi.fn(async () => undefined) } as never,
      logger: { warn: vi.fn(), error: vi.fn() } as never,
      refreshExplorer: vi.fn()
    });
    const handler = vi
      .mocked(vscode.commands.registerCommand)
      .mock.calls.find(
        ([id]) => id === 'filemakerDataApiTools.toggleOfflineMode'
      )?.[1] as () => Promise<void>;
    await handler();
    return String(vi.mocked(vscode.window.showInformationMessage).mock.calls.at(-1)?.[0]);
  }

  it('says enabled / disabled for a plain toggle', async () => {
    expect(await run({})).toBe('Offline mode enabled.');
    expect(await run({ globalValue: true })).toBe('Offline mode disabled.');
  });

  it('does not claim it is disabled when a workspace setting keeps it on', async () => {
    vi.mocked(vscode.window.showInformationMessage).mockResolvedValueOnce(
      'Open Workspace Settings' as never
    );
    const message = await run({ globalValue: true, workspaceValue: true });
    expect(message).toContain('still on because of the workspace settings');
    expect(message).not.toContain('disabled');
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
      'workbench.action.openWorkspaceSettings',
      { query: '@id:filemaker.offline.mode' }
    );
  });
});

describe('Refresh Offline Metadata Cache command', () => {
  beforeEach(resetCommandMocks);

  function setup(failed: number) {
    const client = { listLayouts: vi.fn().mockResolvedValue([layout]), getLayoutMetadata: vi.fn() };
    const refreshCache = vi.fn(async (_profile, listLayouts, readMetadata) => {
      const [name] = await listLayouts();
      await readMetadata(name);
      return { cached: 3, failed };
    });
    const refreshExplorer = vi.fn();
    registerOfflineCommands({
      profileStore: profileStore() as never,
      fmClient: client as never,
      offlineModeService: { refreshCache } as never,
      roleGuard: {} as never,
      logger: logger() as never,
      refreshExplorer
    });
    return { client, refreshCache, refreshExplorer };
  }

  it.each([
    [0, 'Saved 3 layouts for offline use.'],
    [2, 'Saved 3 layouts for offline use. Could not read 2.']
  ])('shows progress and reports the saved and unread layouts (%s)', async (failed, message) => {
    const { client, refreshExplorer } = setup(failed);
    await command('refreshOfflineCache')({ profileId: profile.id });
    expect(vscode.window.withProgress).toHaveBeenCalledWith(
      {
        location: vscode.ProgressLocation.Notification,
        title: 'FileMaker: Saving layouts for offline use…',
        cancellable: true
      },
      expect.any(Function)
    );
    expect(client.getLayoutMetadata).toHaveBeenCalledWith(profile, layout);
    expect(refreshExplorer).toHaveBeenCalledOnce();
    expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(message);
  });

  it('reports the number saved when the refresh is cancelled', async () => {
    setup(0);
    vi.mocked(vscode.window.withProgress).mockImplementationOnce(async (_options, task) =>
      task({ report: vi.fn() }, { isCancellationRequested: true, onCancellationRequested: vi.fn() })
    );
    await command('refreshOfflineCache')({ profileId: profile.id });
    expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(
      'Refresh cancelled. Saved 3 layouts for offline use.'
    );
  });

  it('offers to manage workspace trust before refreshing', async () => {
    const { refreshCache } = setup(0);
    (vscode.workspace as { isTrusted: boolean }).isTrusted = false;
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValueOnce(
      'Manage Workspace Trust' as never
    );
    await command('refreshOfflineCache')({ profileId: profile.id });
    expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
      'Refreshing the offline cache needs a trusted workspace.',
      'Manage Workspace Trust'
    );
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith('workbench.trust.manage');
    expect(refreshCache).not.toHaveBeenCalled();
  });
});
