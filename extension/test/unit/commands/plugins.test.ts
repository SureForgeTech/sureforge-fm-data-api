import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';

import { registerPluginCommands } from '../../../src/commands/plugins';
import type { PluginRegistry } from '../../../src/plugins/pluginRegistry';
import { command, resetCommandMocks } from '../../helpers/commandHarness';

const activePlugin = {
  id: 'p1',
  name: 'Alpha',
  source: 'workspace' as const,
  commandCount: 2,
  treeProviderCount: 1
};

const secondPlugin = {
  id: 'p2',
  name: 'Beta',
  source: 'internal' as const,
  commandCount: 0,
  treeProviderCount: 3
};

function setup(active: unknown[] = []): { reload: ReturnType<typeof vi.fn> } {
  const pluginRegistry = {
    reload: vi.fn().mockResolvedValue(undefined),
    listActivePlugins: vi.fn().mockReturnValue(active)
  };
  registerPluginCommands({ pluginRegistry: pluginRegistry as unknown as PluginRegistry });
  return pluginRegistry;
}

describe('plugin commands', () => {
  beforeEach(() => {
    resetCommandMocks();
  });

  it('reloads the plugins and says so', async () => {
    const registry = setup();

    await command('reloadPlugins')();

    expect(registry.reload).toHaveBeenCalledTimes(1);
    expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(
      'Reloaded FileMaker plugins.'
    );
  });

  it('reports when no plugin is active', async () => {
    setup([]);

    await command('listActivePlugins')();

    expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(
      'No active FileMaker plugins.'
    );
    expect(vscode.window.showQuickPick).not.toHaveBeenCalled();
    expect(vscode.workspace.openTextDocument).not.toHaveBeenCalled();
  });

  it('offers every active plugin with its counts', async () => {
    setup([activePlugin]);
    vi.mocked(vscode.window.showQuickPick).mockImplementationOnce((async () => undefined) as never);

    await command('listActivePlugins')();

    expect(vscode.window.showQuickPick).toHaveBeenCalledWith(
      [
        {
          label: 'Alpha',
          description: 'workspace • commands: 2',
          detail: 'id=p1 • treeProviders=1',
          plugin: activePlugin
        }
      ],
      { title: 'Active FileMaker Plugins' }
    );
  });

  it('does nothing when the pick is dismissed', async () => {
    setup([activePlugin]);
    vi.mocked(vscode.window.showQuickPick).mockImplementationOnce((async () => undefined) as never);

    await command('listActivePlugins')();

    expect(vscode.workspace.openTextDocument).not.toHaveBeenCalled();
    expect(vscode.window.showTextDocument).not.toHaveBeenCalled();
  });

  it('opens the picked plugin as JSON', async () => {
    // Two entries and the second one picked, so this cannot pass by opening the first list entry.
    setup([activePlugin, secondPlugin]);
    vi.mocked(vscode.window.showQuickPick).mockImplementationOnce(
      (async (items: unknown[]) => items[1]) as never
    );

    await command('listActivePlugins')();

    expect(vscode.workspace.openTextDocument).toHaveBeenCalledWith({
      language: 'json',
      content: JSON.stringify(secondPlugin, null, 2)
    });
    expect(vscode.window.showTextDocument).toHaveBeenCalledWith({}, { preview: false });
  });
});
