import * as vscode from 'vscode';

import { AGENT_PORTAL_GUIDANCE } from '../services/agentPortalGuidance';
import { hasAdkProject } from '../services/adkProject';
import { applyMarkerSection, isTrackedByGit, readExistingFile, writeFileIfUnchanged } from '../services/aiContextWriter';
import { resolveConfinedFile } from '../utils/pathConfinement';

export const WRITE_AGENT_PORTAL_GUIDANCE = 'filemakerDataApiTools.writeAgentPortalGuidance';
const MARKER_NAME = 'filemaker-data-api-tools:web-portal';
const MARKERS = {
  name: 'FileMaker web portal guidance',
  start: `<!-- ${MARKER_NAME}:start -->`,
  end: `<!-- ${MARKER_NAME}:end -->`,
  preserveEndOfLine: true
};
const FILE_NAME = 'AGENTS.md';

export function registerAgentPortalGuidance(): vscode.Disposable {
  return vscode.commands.registerCommand(WRITE_AGENT_PORTAL_GUIDANCE, async () => {
    if (!vscode.workspace.isTrusted) {
      void vscode.window.showErrorMessage('Trust this workspace before adding web portal guidance to AGENTS.md.');
      return;
    }
    const folders = vscode.workspace.workspaceFolders ?? [];
    if (folders.length === 0) {
      void vscode.window.showInformationMessage('Open a workspace folder to add web portal guidance to AGENTS.md.');
      return;
    }
    try {
      const choices = await Promise.all(folders.map(async (folder) => ({
        label: folder.name,
        description: await hasAdkProject(folder.uri.fsPath) ? 'ADK project' : undefined,
        detail: folder.uri.fsPath,
        folder
      })));
      const selected = choices.length === 1 ? choices[0] : await vscode.window.showQuickPick(choices, {
        title: 'Choose the workspace folder for AGENTS.md'
      });
      if (!selected) return;
      const root = selected.folder.uri.fsPath;
      const target = await resolveConfinedFile(FILE_NAME, root, [root]);
      const existing = await readExistingFile(target.path);
      // A partial or inline marker is unsafe even if neither complete marker matches.
      const markerLines = (existing ?? '').replace(/^\uFEFF/, '').split(/\r?\n/);
      if (markerLines.some((line) => line.includes(MARKER_NAME) && line !== MARKERS.start && line !== MARKERS.end)) {
        throw new Error('AGENTS.md has a damaged web portal guidance marker. Fix or remove the markers and run the command again.');
      }
      const wrapped = `${MARKERS.start}\n${AGENT_PORTAL_GUIDANCE}\n${MARKERS.end}\n`;
      const applied = applyMarkerSection(existing, wrapped, true, MARKERS);
      if (applied.text === existing) {
        void vscode.window.showInformationMessage('Web portal guidance in AGENTS.md is already up to date.');
        return;
      }
      const tracked = await isTrackedByGit(root, target.path);
      const choice = await vscode.window.showWarningMessage(
        `Add or update the web portal guidance in ${target.path}?` +
        (tracked ? ' Git tracks this file. Review the change before you commit.' : ''),
        { modal: true },
        'Write Guidance'
      );
      if (choice !== 'Write Guidance' || !vscode.workspace.isTrusted) return;
      const currentTarget = await resolveConfinedFile(FILE_NAME, root, [root]);
      if (currentTarget.path !== target.path) {
        throw new Error('The workspace folder changed. Run the command again.');
      }
      await writeFileIfUnchanged(target.path, applied.text, existing);
      void vscode.window.showInformationMessage('Web portal guidance was written to AGENTS.md.');
    } catch (error) {
      const reason = error instanceof Error && !('code' in error) ? error.message : 'Check that the workspace and file are writable, then try again.';
      void vscode.window.showErrorMessage(`Could not write web portal guidance to AGENTS.md. ${reason}`);
    }
  });
}
