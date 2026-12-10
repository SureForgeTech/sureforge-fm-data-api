import { mkdtemp, mkdir, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

import * as vscode from 'vscode';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  ADK_CONNECT_COMMAND,
  registerAdkConnect,
  watchAdkProjects
} from '../../../src/commands/adkConnect';
import * as adkProject from '../../../src/services/adkProject';
import type { ConnectionProfile } from '../../../src/types/fm';

const workspace = vscode.workspace as {
  workspaceFolders: readonly vscode.WorkspaceFolder[];
  isTrusted: boolean;
};
const originalFolders = workspace.workspaceFolders;

describe('FileMaker: Connect to the FileMaker File in This ADK Project', () => {
  let root: string;
  const openWizard = vi.fn(async () => undefined);
  const existing = {
    id: 'existing',
    name: 'Existing',
    serverUrl: 'https://fm.example.test/',
    database: ' Contacts '
  };

  beforeEach(async () => {
    vi.clearAllMocks();
    root = await mkdtemp(join(tmpdir(), 'fm-adk-command-'));
    workspace.workspaceFolders = [{ name: 'ADK Test', uri: vscode.Uri.file(root), index: 0 }];
    workspace.isTrusted = true;
    vi.mocked(vscode.window.showQuickPick).mockResolvedValue(undefined);
    vi.mocked(vscode.window.showInformationMessage).mockResolvedValue(undefined);
  });

  afterEach(async () => {
    workspace.workspaceFolders = originalFolders;
    workspace.isTrusted = true;
    await rm(root, { recursive: true, force: true });
  });

  async function files(
    entries: Record<string, { target: string; username?: string }> = {
      Contacts: {
        target: 'fmnet:/fm.example.test:5003/%20Contacts%20.FMP12',
        username: 'adk-full-access'
      }
    }
  ) {
    await writeFile(
      join(root, 'adk.json'),
      JSON.stringify({ version: 1, files: entries, apps: {} })
    );
  }

  async function run(profiles: Array<Partial<ConnectionProfile>> = []) {
    registerAdkConnect({ listProfiles: async () => profiles } as never, openWizard);
    const command = vi
      .mocked(vscode.commands.registerCommand)
      .mock.calls.find(([id]) => id === ADK_CONNECT_COMMAND)?.[1];
    if (!command) throw new Error('ADK connection command was not registered');
    await command();
  }

  it('prefills only the hosted server and file without the ADK account, fmnet port or starting a test', async () => {
    await files();
    await run([
      { ...existing, database: 'Contacts' },
      { ...existing, serverUrl: 'https://other.example.test' }
    ]);
    expect(openWizard).toHaveBeenCalledExactlyOnceWith({
      serverUrl: 'https://fm.example.test',
      database: ' Contacts '
    });
    expect(vscode.commands.executeCommand).not.toHaveBeenCalled();
  });

  it('shows account guidance before opening the wizard without waiting for dismissal', async () => {
    await files();
    vi.mocked(vscode.window.showInformationMessage).mockReturnValue(new Promise(() => undefined));
    await run();
    expect(vscode.window.showInformationMessage).toHaveBeenCalledExactlyOnceWith(
      'Your ADK project uses a Full Access account. For this connection and any web portal, use a separate account with only the access the portal needs and the fmrest extended privilege.'
    );
    expect(
      vi.mocked(vscode.window.showInformationMessage).mock.invocationCallOrder[0]
    ).toBeLessThan(openWizard.mock.invocationCallOrder[0]!);
  });

  it('offers a file picker when more than one entry exists', async () => {
    await files({
      First: { target: 'fmnet://one.example.test/First', username: '' },
      Second: { target: 'fmnet://[2001:db8::1]:5003/Second', username: 'reader' }
    });
    vi.mocked(vscode.window.showQuickPick).mockImplementationOnce(
      (async (items: unknown[]) => items[1]) as never
    );
    await run();
    expect(openWizard).toHaveBeenCalledExactlyOnceWith({
      serverUrl: 'https://[2001:db8::1]',
      database: 'Second'
    });
  });

  it('escapes only complete codicons in file labels and folder names while preserving connection values', async () => {
    workspace.workspaceFolders = [
      { ...workspace.workspaceFolders[0]!, name: 'Kit $(folder) \\$(lock) a$(b' }
    ];
    await files({
      'a$(b': { target: 'fmnet://one.example.test/First' },
      ' $(warning) $(sync~spin) $(with space) ': {
        target: 'fmnet://two.example.test/%20%24(lock)%20',
        username: ' reader '
      }
    });
    vi.mocked(vscode.window.showQuickPick).mockImplementationOnce(
      (async (items: unknown[]) => items[1]) as never
    );
    await run();
    expect(vscode.window.showQuickPick).toHaveBeenCalledWith(
      [
        expect.objectContaining({ label: 'a$(b', description: 'Kit \\$(folder) \\$(lock) a$(b' }),
        expect.objectContaining({ label: ' \\$(warning) \\$(sync~spin) $(with space) ' })
      ],
      expect.anything()
    );
    expect(openWizard).toHaveBeenCalledExactlyOnceWith({
      serverUrl: 'https://two.example.test',
      database: ' $(lock) '
    });
  });

  it('escapes codicons in picker details', async () => {
    const readProject = vi.spyOn(adkProject, 'readAdkProject').mockResolvedValueOnce({
      files: [
        {
          key: 'First',
          kind: 'hosted',
          database: 'First',
          host: 'one.example.test',
          writtenHost: '$(warning)'
        },
        { key: 'Second', kind: 'local', database: 'Second' }
      ],
      issues: []
    });
    try {
      await run();
      expect(vscode.window.showQuickPick).toHaveBeenCalledWith(
        [
          expect.objectContaining({
            detail: 'one.example.test (written as \\$(warning) in adk.json)'
          }),
          expect.objectContaining({ detail: 'Local FileMaker file' })
        ],
        expect.anything()
      );
    } finally {
      readProject.mockRestore();
    }
  });

  it('shows canonical hosts in the picker and prefills the selected canonical server', async () => {
    await files({
      First: { target: 'fmnet://аpple.com/First' },
      Second: { target: 'fmnet://2130706433/Second' }
    });
    vi.mocked(vscode.window.showQuickPick).mockImplementationOnce(
      (async (items: unknown[]) => items[1]) as never
    );
    await run();
    expect(vscode.window.showQuickPick).toHaveBeenCalledWith(
      [
        expect.objectContaining({ detail: 'xn--pple-43d.com (written as аpple.com in adk.json)' }),
        expect.objectContaining({ detail: '127.0.0.1 (written as 2130706433 in adk.json)' })
      ],
      expect.anything()
    );
    expect(openWizard).toHaveBeenCalledExactlyOnceWith({
      serverUrl: 'https://127.0.0.1',
      database: 'Second'
    });
  });

  it('offers the ordinary Add Connection for a local file', async () => {
    await files({ Contacts: { target: 'Contacts.fmp12', username: 'reader' } });
    vi.mocked(vscode.window.showInformationMessage).mockResolvedValueOnce(
      'Add Connection Profile' as never
    );
    await run();
    expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(
      expect.stringContaining('hosted on FileMaker Server'),
      'Add Connection Profile'
    );
    expect(vscode.commands.executeCommand).toHaveBeenCalledExactlyOnceWith(
      'filemakerDataApiTools.addConnectionProfile'
    );
    expect(openWizard).not.toHaveBeenCalled();
  });

  it('uses a matching saved connection only after the user chooses it', async () => {
    await files();
    await run([existing]);
    expect(vscode.commands.executeCommand).not.toHaveBeenCalled();
    vi.mocked(vscode.window.showQuickPick).mockImplementationOnce(
      (async (items: unknown[]) => items[0]) as never
    );
    await run([existing]);
    expect(vscode.commands.executeCommand).toHaveBeenCalledExactlyOnceWith(
      'filemakerDataApiTools.connect',
      { profileId: 'existing' }
    );
    expect(openWizard).not.toHaveBeenCalled();
  });

  it('lets the user add a different account for the same server and database', async () => {
    await files();
    vi.mocked(vscode.window.showQuickPick).mockImplementationOnce(
      (async (items: unknown[]) => items[1]) as never
    );
    await run([existing]);
    expect(openWizard).toHaveBeenCalledExactlyOnceWith({
      serverUrl: 'https://fm.example.test',
      database: ' Contacts '
    });
    expect(vscode.commands.executeCommand).not.toHaveBeenCalled();
  });

  it('reads in Restricted Mode without using project details or connecting', async () => {
    await files();
    workspace.isTrusted = false;
    await run([existing]);
    expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(
      expect.stringContaining('Trust this workspace'),
      'Add Connection Profile'
    );
    expect(openWizard).not.toHaveBeenCalled();
    expect(vscode.commands.executeCommand).not.toHaveBeenCalled();
  });

  it('explains where adk.json belongs when the workspace has no project file', async () => {
    await run();
    expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(
      expect.stringContaining('No adk.json was found')
    );
    expect(openWizard).not.toHaveBeenCalled();
  });

  it('distinguishes a project with no FileMaker files from a missing project', async () => {
    await files({});
    await run();
    expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(
      expect.stringContaining('adk.json has no usable FileMaker file')
    );
    expect(openWizard).not.toHaveBeenCalled();
  });

  it('explains rejected server and database names without showing their values', async () => {
    await files({
      BadServer: { target: 'fmnet://user@host/DB' },
      BadDatabase: { target: 'fmnet://host/Bad%2FName' }
    });
    await run();
    expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(
      expect.stringMatching(
        /adk\.json has no usable FileMaker file.*server name.*characters that are not allowed.*FileMaker file name.*slash/i
      )
    );
    expect(vscode.window.showInformationMessage).not.toHaveBeenCalledWith(
      expect.stringMatching(/user@host|Bad%2FName/)
    );
    expect(openWizard).not.toHaveBeenCalled();
  });

  it('updates context at activation, on root create and delete, and after a folder change', async () => {
    const logger = { error: vi.fn() };
    const subscriptions = watchAdkProjects(logger);
    try {
      const command = vi.mocked(vscode.commands.executeCommand);
      const expectContext = (enabled: boolean) =>
        vi.waitFor(() =>
          expect(command).toHaveBeenLastCalledWith('setContext', 'filemaker.hasAdkProject', enabled)
        );
      await expectContext(false);

      const watches = vi.mocked(vscode.workspace.createFileSystemWatcher);
      expect(watches).toHaveBeenLastCalledWith(
        expect.objectContaining({
          base: workspace.workspaceFolders[0],
          pattern: 'adk.json'
        }),
        false,
        true,
        false
      );
      const watcher = watches.mock.results.at(-1)?.value;
      if (!watcher) throw new Error('No root watcher');
      await files();
      vi.mocked(watcher.onDidCreate).mock.calls[0]?.[0](vscode.Uri.file(join(root, 'adk.json')));
      await expectContext(true);
      await rm(join(root, 'adk.json'));
      vi.mocked(watcher.onDidDelete).mock.calls[0]?.[0](vscode.Uri.file(join(root, 'adk.json')));
      await expectContext(false);

      const nested = join(root, 'another');
      await mkdir(nested);
      await writeFile(join(nested, 'adk.json'), '{}');
      const added = { name: 'Another', uri: vscode.Uri.file(nested), index: 1 };
      workspace.workspaceFolders = [...workspace.workspaceFolders, added];
      const changed = vi.mocked(vscode.workspace.onDidChangeWorkspaceFolders).mock.calls[0]?.[0];
      changed?.({ added: [added], removed: [] });
      await expectContext(true);
      expect(watcher.dispose).toHaveBeenCalled();
      expect(watches).toHaveBeenLastCalledWith(
        expect.objectContaining({ base: added, pattern: 'adk.json' }),
        false,
        true,
        false
      );
    } finally {
      subscriptions.dispose();
    }
  });
});
