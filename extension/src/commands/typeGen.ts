import * as vscode from 'vscode';
import { basename, dirname } from 'path';
import { notificationText } from '../utils/errorUx';

import type { FMClient } from '../services/fmClient';
import type { Logger } from '../services/logger';
import type { ProfileStore } from '../services/profileStore';
import type { SettingsService } from '../services/settingsService';
import type { TypeGenService } from '../services/typeGenService';
import { resolveConfinedWorkspaceFile } from '../services/typeGenService';
import type { ConnectionProfile } from '../types/fm';
import {
  ensureTrustedWorkspace,
  parseLayoutArg,
  promptForLayout,
  resolveProfileFromArg,
  showCommandError,
  withProgressNotification
} from './common';

interface RegisterTypeGenCommandsDeps {
  profileStore: ProfileStore;
  fmClient: FMClient;
  typeGenService: TypeGenService;
  settingsService: SettingsService;
  logger: Logger;
}

export function registerTypeGenCommands(deps: RegisterTypeGenCommandsDeps): vscode.Disposable[] {
  const { profileStore, fmClient, typeGenService, settingsService, logger } = deps;

  return [
    vscode.commands.registerCommand(
      'filemakerDataApiTools.generateTypesForLayout',
      async (arg: unknown) => {
        if (!(await ensureTrustedWorkspace('Generating types'))) {
          return;
        }

        const contextArg = parseLayoutArg(arg);
        const profile = await resolveProfileFromArg(contextArg, profileStore, true);
        if (!profile) {
          return;
        }

        const layout = contextArg.layout ?? (await promptForLayout(profile, fmClient));
        if (!layout) {
          return;
        }

        try {
          const artifact = await withProgressNotification(`Generating types for ${layout}…`, () =>
            typeGenService.generateTypesForLayout(profile, layout)
          );
          await openGeneratedFile(artifact.filePath);
          vscode.window.showInformationMessage(`Generated types for ${layout}.`);
        } catch (error) {
          await showCommandError(error, {
            fallbackMessage: 'Type generation failed for layout.',
            logger,
            logMessage: 'Type generation failed for layout.'
          });
        }
      }
    ),

    vscode.commands.registerCommand(
      'filemakerDataApiTools.generateTypesForAllLayouts',
      async (arg: unknown) => {
        if (!(await ensureTrustedWorkspace('Generating types'))) {
          return;
        }

        const profile = await resolveProfileFromArg(arg, profileStore, true);
        if (!profile) {
          return;
        }

        try {
          const { artifacts, cancelled } = await vscode.window.withProgress(
            {
              location: vscode.ProgressLocation.Notification,
              title: `FileMaker: Generating types for every layout in ${profile.name}…`,
              cancellable: true
            },
            async (_progress, token) => {
              const artifacts = await typeGenService.generateTypesForAllLayouts(profile, token);
              return { artifacts, cancelled: token.isCancellationRequested };
            }
          );
          if (cancelled) {
            const count = artifacts.length;
            void vscode.window.showInformationMessage(
              `Type generation cancelled. Saved types for ${count} ${count === 1 ? 'layout' : 'layouts'}.`
            );
            return;
          }
          const first = artifacts[0];
          if (!first) {
            void vscode.window.showInformationMessage('No layout type files were saved.');
            return;
          }
          const count = artifacts.length;
          const folder = dirname(first.filePath);
          const action = await vscode.window.showInformationMessage(
            `Saved ${count} layout type ${count === 1 ? 'file' : 'files'} to ${notificationText(basename(folder))}.`,
            'Open Folder'
          );
          if (action === 'Open Folder') {
            await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(folder));
          }
        } catch (error) {
          await showCommandError(error, {
            fallbackMessage: 'Type generation failed for all layouts.',
            logger,
            logMessage: 'Type generation failed for all layouts.'
          });
        }
      }
    ),

    vscode.commands.registerCommand(
      'filemakerDataApiTools.generateSnippetsForLayout',
      async (arg: unknown) => {
        if (!(await ensureTrustedWorkspace('Generating snippets'))) {
          return;
        }

        const contextArg = parseLayoutArg(arg);
        const profile = await resolveProfileFromArg(contextArg, profileStore, true);
        if (!profile) {
          return;
        }

        const layout = contextArg.layout ?? (await promptForLayout(profile, fmClient));
        if (!layout) {
          return;
        }

        try {
          const artifact = await withProgressNotification(
            `Generating snippets for ${layout}…`,
            () => typeGenService.generateSnippetsForLayout(profile, layout)
          );
          await openGeneratedFile(artifact.filePath);
          vscode.window.showInformationMessage(`Generated snippets for ${layout}.`);
        } catch (error) {
          await showCommandError(error, {
            fallbackMessage: 'Snippet generation failed.',
            logger,
            logMessage: 'Snippet generation failed.'
          });
        }
      }
    ),

    vscode.commands.registerCommand(
      'filemakerDataApiTools.generateTypeScriptClient',
      async (arg: unknown) => {
        if (!(await ensureTrustedWorkspace('Generating a TypeScript client'))) {
          return;
        }

        const contextArg = parseLayoutArg(arg);
        const profile = await resolveProfileFromArg(contextArg, profileStore, true);
        if (!profile) {
          return;
        }

        const layouts = contextArg.layout
          ? [contextArg.layout]
          : await promptForLayouts(profile, fmClient);
        if (!layouts || layouts.length === 0) {
          return;
        }

        try {
          const outputDirectory = await promptForOutputDirectory();
          if (!outputDirectory) return;
          const artifacts = await withProgressNotification('Generating TypeScript client…', () =>
            typeGenService.generateTypeScriptClient(profile, layouts, outputDirectory)
          );
          if (!artifacts.skippedPaths?.includes(artifacts.readmePath))
            await openGeneratedFile(artifacts.readmePath);
          vscode.window.showInformationMessage(
            `Generated TypeScript client for ${artifacts.layouts.length} layout${artifacts.layouts.length === 1 ? '' : 's'}.${artifacts.skippedPaths?.length ? ` Skipped existing files: ${artifacts.skippedPaths.join(', ')}` : ''}`
          );
        } catch (error) {
          await showCommandError(error, {
            fallbackMessage: 'TypeScript client generation failed.',
            logger,
            logMessage: 'TypeScript client generation failed.'
          });
        }
      }
    ),

    vscode.commands.registerCommand('filemakerDataApiTools.openGeneratedTypesFolder', async () => {
      if (!(await ensureTrustedWorkspace('Opening the generated types folder'))) {
        return;
      }

      const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
      if (!workspaceFolder) {
        vscode.window.showWarningMessage('Open a workspace folder first.');
        return;
      }

      try {
        const outputDir = settingsService.getTypegenOutputDir();
        const candidateFile = await resolveConfinedWorkspaceFile(
          workspaceFolder.uri.fsPath,
          outputDir,
          '.filemaker-types-check'
        );
        const uri = vscode.Uri.file(dirname(candidateFile));
        await vscode.workspace.fs.createDirectory(uri);
        await vscode.commands.executeCommand('revealFileInOS', uri);
      } catch (error) {
        await showCommandError(error, {
          fallbackMessage:
            'Cannot open the generated types folder because its path is outside the workspace or passes through a symbolic link.',
          logger,
          logMessage: 'Cannot open the generated types folder.'
        });
      }
    })
  ];
}

async function promptForLayouts(
  profile: ConnectionProfile,
  fmClient: FMClient
): Promise<string[] | undefined> {
  const layouts = await fmClient.listLayouts(profile);
  const picks = await vscode.window.showQuickPick(
    layouts.map((layout) => ({ label: layout })),
    {
      canPickMany: true,
      placeHolder: 'Choose layouts to include in the generated TypeScript client'
    }
  );

  return picks?.map((pick) => pick.label);
}

async function promptForOutputDirectory(): Promise<string | undefined> {
  const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
  const defaultUri = workspaceFolder
    ? vscode.Uri.joinPath(workspaceFolder.uri, '.filemaker', 'generated', 'client')
    : undefined;
  const uris = await vscode.window.showOpenDialog({
    canSelectFiles: false,
    canSelectFolders: true,
    canSelectMany: false,
    defaultUri,
    openLabel: 'Generate Client Here',
    title: 'Choose TypeScript client output folder'
  });

  return uris?.[0]?.fsPath;
}

async function openGeneratedFile(path: string): Promise<void> {
  const uri = vscode.Uri.file(path);
  const document = await vscode.workspace.openTextDocument(uri);
  await vscode.window.showTextDocument(document, { preview: false });

  const directory = vscode.Uri.file(dirname(path));
  await vscode.workspace.fs.createDirectory(directory);
}
