import { GenerationCancelledError, GenerationSkippedError } from '../services/generatedFileWriter';
import * as vscode from 'vscode';

import type { FMClient } from '../services/fmClient';
import type { ProfileStore } from '../services/profileStore';
import type { ConnectionProfile } from '../types/fm';
import { type ShowErrorOptions, showErrorWithDetails, toUserErrorMessage } from '../utils/errorUx';
import { openSettingsTab } from '../settings/effectiveSettings';
import { describeTlsSettings } from '../utils/tlsProfile';

export interface ProfileCommandArg {
  profileId?: string;
}

export interface LayoutCommandArg extends ProfileCommandArg {
  layout?: string;
  layoutName?: string;
}

export interface SavedQueryCommandArg extends ProfileCommandArg {
  queryId?: string;
  savedQueryId?: string;
}

export async function resolveProfileFromArg(
  arg: unknown,
  profileStore: ProfileStore,
  preferActive = false
): Promise<ConnectionProfile | undefined> {
  const profileId = parseProfileId(arg);

  if (profileId) {
    const profile = await profileStore.getProfile(profileId);
    if (!profile) {
      vscode.window.showErrorMessage(
        'That connection no longer exists. Refresh the Connections view.'
      );
    }

    return profile;
  }

  return pickProfile(profileStore, preferActive);
}

export async function pickProfile(
  profileStore: ProfileStore,
  preferActive = false
): Promise<ConnectionProfile | undefined> {
  const profiles = await profileStore.listProfiles();

  if (profiles.length === 0) {
    const action = await vscode.window.showWarningMessage(
      'No FileMaker connection profiles configured.',
      'Add Connection Profile'
    );
    if (action === 'Add Connection Profile') {
      await vscode.commands.executeCommand('filemakerDataApiTools.addConnectionProfile');
    }
    return undefined;
  }

  if (preferActive) {
    const activeProfileId = profileStore.getActiveProfileId();
    if (activeProfileId) {
      const activeProfile = profiles.find((profile) => profile.id === activeProfileId);
      if (activeProfile) {
        return activeProfile;
      }
    }

    if (profiles.length === 1) {
      return profiles[0];
    }
  }

  const picked = await vscode.window.showQuickPick(
    profiles.map((profile) => ({
      label: profile.name,
      description: profile.id === profileStore.getActiveProfileId() ? 'Active' : undefined,
      detail: [
        `${profile.database} • ${new URL(profile.serverUrl).origin} • ${profile.authMode}`,
        describeTlsSettings(profile)
      ]
        .filter(Boolean)
        .join(' • '),
      profile
    })),
    {
      title: 'Select FileMaker Connection Profile',
      placeHolder: 'Choose a connection profile',
      matchOnDetail: true,
      ignoreFocusOut: true
    }
  );

  return picked?.profile;
}

export const NO_LAYOUTS_MESSAGE =
  "This account can't see any layouts. In FileMaker, check that its privilege set can view at least one layout.";

export async function promptForLayout(
  profile: ConnectionProfile,
  fmClient: FMClient
): Promise<string | undefined> {
  let layouts: string[];
  try {
    layouts = await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Window,
        title: `FileMaker: Loading layouts for ${profile.name}`
      },
      () => fmClient.listLayouts(profile)
    );
  } catch (error) {
    await showCommandError(error, {
      fallbackMessage: `Failed to load layouts for "${profile.name}".`,
      actions: { profileId: profile.id, settingsKey: 'filemaker.requestTimeoutMs' }
    });
    return undefined;
  }

  if (layouts.length === 0) {
    const action = await vscode.window.showWarningMessage(
      NO_LAYOUTS_MESSAGE,
      'Edit Connection',
      'Diagnose Connection'
    );
    if (action === 'Edit Connection') {
      await vscode.commands.executeCommand('filemakerDataApiTools.editConnectionProfile', {
        profileId: profile.id
      });
    } else if (action === 'Diagnose Connection') {
      await vscode.commands.executeCommand('filemakerDataApiTools.diagnoseConnection', {
        profileId: profile.id
      });
    }
    return undefined;
  }

  const picked = await vscode.window.showQuickPick(layouts, {
    title: `Select Layout — ${profile.name}`,
    placeHolder: `Choose a layout in ${profile.database}`,
    ignoreFocusOut: true
  });

  return picked;
}

export async function resolveLayoutContext(
  arg: unknown,
  profileStore: ProfileStore,
  fmClient: FMClient
): Promise<{ profile: ConnectionProfile; layout: string } | undefined> {
  const contextArg = parseLayoutArg(arg);
  const profile = await resolveProfileFromArg(contextArg, profileStore, true);
  if (!profile) {
    return undefined;
  }

  const layout = contextArg.layout ?? (await promptForLayout(profile, fmClient));
  return layout ? { profile, layout } : undefined;
}

export function parseProfileId(arg: unknown): string | undefined {
  if (!arg || typeof arg !== 'object') {
    return undefined;
  }

  const value = arg as ProfileCommandArg;
  return typeof value.profileId === 'string' ? value.profileId : undefined;
}

export function parseLayoutArg(arg: unknown): LayoutCommandArg {
  if (!arg || typeof arg !== 'object') {
    return {};
  }

  const value = arg as LayoutCommandArg;
  const resolvedLayout =
    typeof value.layout === 'string'
      ? value.layout
      : typeof value.layoutName === 'string'
        ? value.layoutName
        : undefined;

  return {
    profileId: typeof value.profileId === 'string' ? value.profileId : undefined,
    layout: resolvedLayout
  };
}

/**
 * The exact FileMaker field name of a sidebar item. The name is kept exactly as the server sent
 * it, because that is the name a request or a script has to use.
 */
export function parseFieldNameArg(arg: unknown): string | undefined {
  if (!arg || typeof arg !== 'object') {
    return undefined;
  }

  const value = arg as { fieldName?: unknown };
  return typeof value.fieldName === 'string' && value.fieldName.length > 0
    ? value.fieldName
    : undefined;
}

export async function ensureTrustedWorkspace(action: string): Promise<boolean> {
  if (vscode.workspace.isTrusted) return true;

  void Promise.resolve(
    vscode.window.showWarningMessage(
      `${action} needs a trusted workspace.`,
      'Manage Workspace Trust'
    )
  )
    .then(async (selection) => {
      if (selection === 'Manage Workspace Trust') {
        await vscode.commands.executeCommand('workbench.trust.manage');
      }
    })
    .catch(() => {
      // The notice and its action run independently of the blocked command.
    });
  return false;
}

export async function showOfflineModeNotice(message: string, warning = false): Promise<void> {
  const setting = vscode.workspace.getConfiguration('filemaker').inspect?.<boolean>('offline.mode');
  const workspaceKeepsItOn =
    setting?.workspaceValue === true || setting?.workspaceFolderValue === true;
  const actions = [
    'Turn Off Offline Mode',
    ...(workspaceKeepsItOn ? ['Open Workspace Settings'] : [])
  ];
  const action = warning
    ? await vscode.window.showWarningMessage(message, ...actions)
    : await vscode.window.showInformationMessage(message, ...actions);
  if (action === 'Turn Off Offline Mode') {
    await vscode.commands.executeCommand('filemakerDataApiTools.toggleOfflineMode', false);
  } else if (action === 'Open Workspace Settings') {
    await openSettingsTab('workspace', 'filemaker.offline.mode');
  }
}

export async function showDisabledSetting(feature: string, setting: string): Promise<void> {
  const selection = await vscode.window.showInformationMessage(
    `${feature} is off. To turn it on, enable ${setting}.`,
    'Open Settings'
  );
  if (selection === 'Open Settings') {
    await vscode.commands.executeCommand('workbench.action.openSettings', setting);
  }
}

/**
 * Runs a task behind a progress notification so long operations show that work
 * is under way. Not cancellable: the services underneath take no cancel token.
 */
export function withProgressNotification<T>(title: string, task: () => Promise<T>): Thenable<T> {
  return vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: `FileMaker: ${title}` },
    task
  );
}

/** Record ID passed by a caller that already knows it (e.g. a Query Builder row). */
export function parseRecordIdArg(arg: unknown): string | undefined {
  if (!arg || typeof arg !== 'object') {
    return undefined;
  }

  const value = (arg as { recordId?: unknown }).recordId;
  if (typeof value === 'number' && Number.isInteger(value) && value > 0) {
    return String(value);
  }
  return typeof value === 'string' && /^\d+$/.test(value.trim()) ? value.trim() : undefined;
}

export function parseSavedQueryArg(arg: unknown): SavedQueryCommandArg {
  if (!arg || typeof arg !== 'object') {
    return {};
  }

  const value = arg as SavedQueryCommandArg;
  const queryId =
    typeof value.queryId === 'string'
      ? value.queryId
      : typeof value.savedQueryId === 'string'
        ? value.savedQueryId
        : undefined;

  return {
    profileId: typeof value.profileId === 'string' ? value.profileId : undefined,
    queryId
  };
}

export async function openJsonDocument(content: unknown): Promise<void> {
  const doc = await vscode.workspace.openTextDocument({
    language: 'json',
    content: JSON.stringify(content, null, 2)
  });

  await vscode.window.showTextDocument(doc, { preview: false });
}

export function formatError(error: unknown): string {
  return toUserErrorMessage(error, 'Unexpected error.');
}

export async function showCommandError(error: unknown, options?: ShowErrorOptions): Promise<void> {
  if (error instanceof GenerationCancelledError || error instanceof GenerationSkippedError) {
    await vscode.window.showInformationMessage(error.message);
    return;
  }
  await showErrorWithDetails(error, options);
}
