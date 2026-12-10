import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';

import type * as Common from '../../../src/commands/common';
import { promptForLayout } from '../../../src/commands/common';
import { registerLayoutInspectorCommands } from '../../../src/commands/layoutInspector';
import type { FMClient } from '../../../src/services/fmClient';
import type { Logger } from '../../../src/services/logger';
import type { ProfileStore } from '../../../src/services/profileStore';
import type { LayoutInspectorProvider } from '../../../src/views/layoutInspector';
import { command, logger, profile, resetCommandMocks } from '../../helpers/commandHarness';

// Only the layout prompt is faked: parseLayoutArg, resolveProfileFromArg and showCommandError stay
// real, so these tests still exercise the argument parsing and the error path the command relies on.
vi.mock('../../../src/commands/common', async (importOriginal) => {
  const actual = await importOriginal<typeof Common>();
  return { ...actual, promptForLayout: vi.fn() };
});

function setup(resolved: unknown) {
  const provider = {
    selectLayout: vi.fn(),
    refreshCurrent: vi.fn().mockResolvedValue(undefined)
  };
  const log = logger();
  const profileStore = {
    getProfile: vi.fn().mockResolvedValue(resolved),
    listProfiles: vi.fn().mockResolvedValue([]),
    getActiveProfileId: vi.fn().mockReturnValue(undefined)
  };

  registerLayoutInspectorCommands({
    profileStore: profileStore as unknown as ProfileStore,
    fmClient: {} as unknown as FMClient,
    layoutInspectorProvider: provider as unknown as LayoutInspectorProvider,
    logger: log as unknown as Logger
  });

  return { provider, log, profileStore };
}

describe('layout inspector commands', () => {
  beforeEach(() => {
    resetCommandMocks();
    vi.mocked(promptForLayout).mockReset();
  });

  it('stops when the connection no longer exists', async () => {
    const { provider } = setup(undefined);

    await command('selectLayoutForInspector')({ profileId: 'gone' });

    expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
      'That connection no longer exists. Refresh the Connections view.'
    );
    expect(provider.selectLayout).not.toHaveBeenCalled();
    expect(vscode.commands.executeCommand).not.toHaveBeenCalled();
  });

  it('stops before selecting anything when the connection is gone, even with a layout', async () => {
    // A stale id can arrive together with a layout, which parseLayoutArg accepts. Without the
    // profile guard the command would call selectLayout(undefined, 'Contacts') and focus the view.
    const { provider } = setup(undefined);

    await command('selectLayoutForInspector')({ profileId: 'gone', layout: 'Contacts' });

    expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
      'That connection no longer exists. Refresh the Connections view.'
    );
    expect(provider.selectLayout).not.toHaveBeenCalled();
    expect(vscode.commands.executeCommand).not.toHaveBeenCalled();
  });

  it('uses the layout from the argument without prompting', async () => {
    const { provider } = setup(profile);

    await command('selectLayoutForInspector')({ profileId: profile.id, layout: 'Contacts' });

    expect(promptForLayout).not.toHaveBeenCalled();
    expect(provider.selectLayout).toHaveBeenCalledWith(profile.id, 'Contacts');
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith('filemakerLayoutInspector.focus');
  });

  it('prompts for a layout when the argument carries none', async () => {
    const { provider } = setup(profile);
    vi.mocked(promptForLayout).mockResolvedValue('Sales');

    await command('selectLayoutForInspector')({ profileId: profile.id });

    expect(promptForLayout).toHaveBeenCalledWith(profile, expect.anything());
    expect(provider.selectLayout).toHaveBeenCalledWith(profile.id, 'Sales');
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith('filemakerLayoutInspector.focus');
  });

  it('stops when the layout prompt is dismissed', async () => {
    const { provider } = setup(profile);
    vi.mocked(promptForLayout).mockResolvedValue(undefined);

    await command('selectLayoutForInspector')({ profileId: profile.id });

    expect(provider.selectLayout).not.toHaveBeenCalled();
    expect(vscode.commands.executeCommand).not.toHaveBeenCalled();
  });

  it('refreshes the current layout', async () => {
    const { provider } = setup(profile);

    await command('refreshLayoutInspector')();

    expect(provider.refreshCurrent).toHaveBeenCalledTimes(1);
    expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
  });

  it('reports a failed refresh through the safe error path', async () => {
    const { provider, log } = setup(profile);
    provider.refreshCurrent.mockRejectedValue(new Error('boom'));

    await command('refreshLayoutInspector')();

    expect(log.error).toHaveBeenCalledWith('Layout Inspector refresh failed.', expect.anything());
    // The toast carries action buttons after the message, so the message itself is asserted.
    expect(vi.mocked(vscode.window.showErrorMessage).mock.calls[0]?.[0]).toBe('boom');
  });

  it('falls back to its own wording when the failure carries no message', async () => {
    // An empty message is where the command's fallbackMessage is what the user actually reads,
    // so this pins that string rather than only proving that some toast appeared.
    const { provider } = setup(profile);
    provider.refreshCurrent.mockRejectedValue(new Error(''));

    await command('refreshLayoutInspector')();

    expect(vi.mocked(vscode.window.showErrorMessage).mock.calls[0]?.[0]).toBe(
      'Failed to refresh Layout Inspector.'
    );
  });
});
