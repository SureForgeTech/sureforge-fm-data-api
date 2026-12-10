import * as vscode from 'vscode';

import { ADK_PROJECT_FILE, hasAdkProject, readAdkProject } from '../services/adkProject';
import type { ProfileStore } from '../services/profileStore';
import { runAndReport, type FailureLogger } from '../utils/fireAndForget';
import { originOf } from '../webviews/connectionWizard/credentials';
import type { ConnectionWizardPrefill } from '../webviews/connectionWizard/types';

export const ADK_CONNECT_COMMAND = 'filemakerDataApiTools.adkConnect';
const HAS_ADK_PROJECT = 'filemaker.hasAdkProject';
const ADD_CONNECTION = 'filemakerDataApiTools.addConnectionProfile';
const ADD_LABEL = 'Add Connection Profile';

function escapePickerIcons(text: string): string {
  // Match VS Code's icon name and optional modifier, including an existing escape.
  return text.replace(/\\?\$\([a-z0-9-]+(?:~[a-z]+)?\)/gi, (icon) =>
    icon.startsWith('\\') ? icon : `\\${icon}`
  );
}

export function watchAdkProjects(logger: FailureLogger): vscode.Disposable {
  let revision = 0;
  let watchers: vscode.Disposable[] = [];
  const refresh = (): void => {
    const current = ++revision;
    runAndReport('Checking for ADK projects', logger, async () => {
      const present = await Promise.all(
        (vscode.workspace.workspaceFolders ?? []).map((folder) => hasAdkProject(folder.uri.fsPath))
      );
      if (current === revision) {
        await vscode.commands.executeCommand('setContext', HAS_ADK_PROJECT, present.some(Boolean));
      }
    });
  };
  const rebuild = (): void => {
    watchers.forEach((watcher) => watcher.dispose());
    watchers = (vscode.workspace.workspaceFolders ?? []).flatMap((folder) => {
      const pattern = new vscode.RelativePattern(folder, ADK_PROJECT_FILE);
      const watcher = vscode.workspace.createFileSystemWatcher(pattern, false, true, false);
      return [watcher, watcher.onDidCreate(refresh), watcher.onDidDelete(refresh)];
    });
    refresh();
  };

  const foldersChanged = vscode.workspace.onDidChangeWorkspaceFolders(rebuild);
  rebuild();
  return {
    dispose() {
      revision++;
      foldersChanged.dispose();
      watchers.forEach((watcher) => watcher.dispose());
    }
  };
}

export function registerAdkConnect(
  profileStore: ProfileStore,
  openAddWizard: (prefill: ConnectionWizardPrefill) => Promise<void>
): vscode.Disposable {
  return vscode.commands.registerCommand(ADK_CONNECT_COMMAND, async () => {
    const projects = await Promise.all(
      (vscode.workspace.workspaceFolders ?? []).map(async (folder) => ({
        folder,
        project: await readAdkProject(folder.uri.fsPath)
      }))
    );
    const entries = projects.flatMap(({ folder, project }) =>
      (project?.files ?? []).map((file) => ({
        label: escapePickerIcons(file.key),
        description: escapePickerIcons(folder.name),
        detail: escapePickerIcons(
          file.kind === 'hosted'
            ? file.host + (file.writtenHost ? ` (written as ${file.writtenHost} in adk.json)` : '')
            : 'Local FileMaker file'
        ),
        file
      }))
    );
    if (entries.length === 0) {
      const issues = [...new Set(projects.flatMap(({ project }) => project?.issues ?? []))];
      const message = projects.some(({ project }) => project !== undefined)
        ? [
            'adk.json has no usable FileMaker file.',
            ...issues,
            'Check the files listed in adk.json and try again.'
          ].join(' ')
        : 'No adk.json was found in this workspace. Open a workspace folder with adk.json at its root.';
      void vscode.window.showInformationMessage(message);
      return;
    }
    const selected =
      entries.length === 1
        ? entries[0]
        : await vscode.window.showQuickPick(entries, {
            title: 'Choose a FileMaker file from adk.json'
          });
    if (!selected) return;
    const { file } = selected;
    if (file.kind === 'local') {
      const choice = await vscode.window.showInformationMessage(
        'The Data API needs this file to be hosted on FileMaker Server. If you have a hosted copy, add a connection to it.',
        ADD_LABEL
      );
      if (choice === ADD_LABEL) await vscode.commands.executeCommand(ADD_CONNECTION);
      return;
    }
    if (!vscode.workspace.isTrusted) {
      const choice = await vscode.window.showInformationMessage(
        'Trust this workspace to fill in connection details from adk.json, or enter them yourself.',
        ADD_LABEL
      );
      if (choice === ADD_LABEL) await vscode.commands.executeCommand(ADD_CONNECTION);
      return;
    }

    const serverUrl = `https://${file.host}`;
    const matching = (await profileStore.listProfiles()).filter(
      (profile) =>
        originOf(profile.serverUrl) === originOf(serverUrl) && profile.database === file.database
    );
    if (matching.length > 0) {
      const existing = matching.map((profile) => ({
        label: profile.name,
        description: 'Use saved connection',
        profileId: profile.id
      }));
      const choice = await vscode.window.showQuickPick(
        [
          ...existing,
          {
            label: 'Add a New Connection',
            description: 'Enter a different account',
            profileId: undefined
          }
        ],
        { title: 'A saved connection already points to this FileMaker file' }
      );
      if (!choice) return;
      if (choice.profileId) {
        await vscode.commands.executeCommand('filemakerDataApiTools.connect', {
          profileId: choice.profileId
        });
        return;
      }
    }
    void vscode.window.showInformationMessage(
      'Your ADK project uses a Full Access account. For this connection and any web portal, use a separate account with only the access the portal needs and the fmrest extended privilege.'
    );
    await openAddWizard({ serverUrl, database: file.database });
  });
}
