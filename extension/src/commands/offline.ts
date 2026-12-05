import * as vscode from 'vscode';

import type { RoleGuard } from '../enterprise/roleGuard';
import type { FMClient } from '../services/fmClient';
import type { Logger } from '../services/logger';
import type { ProfileStore } from '../services/profileStore';
import type { OfflineModeService } from '../offline/offlineModeService';
import { ensureTrustedWorkspace, resolveProfileFromArg, showCommandError, withProgressNotification } from './common';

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
    vscode.commands.registerCommand('filemakerDataApiTools.toggleOfflineMode', async () => {
      try {
        const result = await offlineModeService.toggleOfflineMode();
        await roleGuard.applyContexts();
        refreshExplorer();
        // Report the mode that is really in effect: a workspace setting can keep it on.
        vscode.window.showInformationMessage(
          result.effective
            ? result.keptOnBy
              ? `Offline mode is still on because of ${result.keptOnBy}. Your own setting is off; change it there to turn offline mode off.`
              : 'Offline mode enabled.'
            : 'Offline mode disabled.'
        );
      } catch (error) {
        await showCommandError(error, {
          fallbackMessage: 'Failed to change offline mode.',
          logger,
          logMessage: 'Toggle offline mode failed.'
        });
      }
    }),

    vscode.commands.registerCommand('filemakerDataApiTools.refreshOfflineCache', async (arg: unknown) => {
      const profile = await resolveProfileFromArg(arg, profileStore, true);
      if (!profile) {
        return;
      }

      if (!(await ensureTrustedWorkspace('Refreshing the offline cache'))) {
        return;
      }

      try {
        const result = await withProgressNotification('Saving layouts for offline use…', () =>
          offlineModeService.refreshCache(
            profile,
            async () => fmClient.listLayouts(profile),
            async (layout) => fmClient.getLayoutMetadata(profile, layout)
          )
        );

        refreshExplorer();

        vscode.window.showInformationMessage(
          `Saved ${result.cached} layouts for offline use${result.failed ? `; ${result.failed} could not be read` : ''}.`
        );
      } catch (error) {
        await showCommandError(error, {
          fallbackMessage: 'Failed to refresh offline cache.',
          logger,
          logMessage: 'Failed to refresh offline cache.'
        });
      }
    })
  ];
}
