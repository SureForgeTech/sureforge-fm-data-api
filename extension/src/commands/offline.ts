import * as vscode from 'vscode';

import { openSettingsTab } from '../settings/effectiveSettings';
import type { RoleGuard } from '../enterprise/roleGuard';
import type { FMClient } from '../services/fmClient';
import type { Logger } from '../services/logger';
import type { ProfileStore } from '../services/profileStore';
import type { OfflineModeService } from '../offline/offlineModeService';
import { ensureTrustedWorkspace, resolveProfileFromArg, showCommandError } from './common';

interface RegisterOfflineCommandsDeps {
  profileStore: ProfileStore;
  fmClient: FMClient;
  offlineModeService: OfflineModeService;
  roleGuard: RoleGuard;
  logger: Logger;
  refreshExplorer: () => void;
}

export function registerOfflineCommands(deps: RegisterOfflineCommandsDeps): vscode.Disposable[] {
  const { profileStore, fmClient, offlineModeService, roleGuard, logger, refreshExplorer } = deps;

  return [
    vscode.commands.registerCommand(
      'filemakerDataApiTools.toggleOfflineMode',
      async (enabled?: boolean) => {
        try {
          const result = await offlineModeService.toggleOfflineMode(
            enabled === false ? false : undefined
          );
          await roleGuard.applyContexts();
          refreshExplorer();
          // Report the mode that is really in effect: a workspace setting can keep it on.
          if (result.keptOnBy) {
            const message = `Offline mode is still on because of ${result.keptOnBy}. Change it there to turn offline mode off.`;
            if (
              result.keptOnBy === 'the workspace settings' ||
              result.keptOnBy === 'the workspace folder settings'
            ) {
              const action = await vscode.window.showInformationMessage(
                message,
                'Open Workspace Settings'
              );
              if (action === 'Open Workspace Settings')
                await openSettingsTab('workspace', 'filemaker.offline.mode');
            } else {
              void vscode.window.showInformationMessage(message);
            }
          } else {
            void vscode.window.showInformationMessage(
              result.effective ? 'Offline mode enabled.' : 'Offline mode disabled.'
            );
          }
        } catch (error) {
          await showCommandError(error, {
            fallbackMessage: 'Failed to change offline mode.',
            logger,
            logMessage: 'Toggle offline mode failed.'
          });
        }
      }
    ),

    vscode.commands.registerCommand(
      'filemakerDataApiTools.refreshOfflineCache',
      async (arg: unknown) => {
        const profile = await resolveProfileFromArg(arg, profileStore, true);
        if (!profile) {
          return;
        }

        if (!(await ensureTrustedWorkspace('Refreshing the offline cache'))) {
          return;
        }

        try {
          const { result, cancelled } = await vscode.window.withProgress(
            {
              location: vscode.ProgressLocation.Notification,
              title: 'FileMaker: Saving layouts for offline use…',
              cancellable: true
            },
            async (_progress, token) => {
              const result = await offlineModeService.refreshCache(
                profile,
                async () => fmClient.listLayouts(profile),
                async (layout) => fmClient.getLayoutMetadata(profile, layout),
                token
              );
              return { result, cancelled: token.isCancellationRequested };
            }
          );

          refreshExplorer();

          vscode.window.showInformationMessage(
            `${cancelled ? 'Refresh cancelled. ' : ''}Saved ${result.cached} ${result.cached === 1 ? 'layout' : 'layouts'} for offline use${result.failed ? `. Could not read ${result.failed}` : ''}.`
          );
        } catch (error) {
          await showCommandError(error, {
            fallbackMessage: 'Failed to refresh offline cache.',
            logger,
            logMessage: 'Failed to refresh offline cache.'
          });
        }
      }
    )
  ];
}
