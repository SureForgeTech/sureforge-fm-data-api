import * as vscode from 'vscode';

import { isAiFeatureSwitchOn } from '../ai/aiSettings';
import { readRestrictedSetting } from '../utils/policySetting';
import {
  buildAboutFacts,
  buildIssueUrl,
  formatActivationLine,
  formatFactsMarkdown,
  readBuildInfo,
  REPO_URL,
  type AboutFact,
  type AboutInputs,
  type InstallKind
} from './aboutInfo';

const COPY = 'Copy for bug report';
const CHANGELOG = 'Open Changelog';
const REPORT = 'Report an Issue';

function installKind(mode: vscode.ExtensionMode): InstallKind {
  if (mode === vscode.ExtensionMode.Development) {
    return 'development host';
  }
  if (mode === vscode.ExtensionMode.Test) {
    return 'test host';
  }
  return 'installed';
}

/** Reads the live host values. The only part of the About feature that touches VS Code. */
export function collectAboutInputs(
  context: vscode.ExtensionContext,
  enterpriseFile: { enterpriseMode?: boolean } = {}
): AboutInputs {
  const config = vscode.workspace.getConfiguration('filemaker');
  const build = readBuildInfo();
  const versions = process.versions as Record<string, string | undefined>;
  return {
    extensionVersion: (context.extension.packageJSON as { version?: string }).version,
    buildCommit: build.commit,
    buildDate: build.date,
    vscodeVersion: vscode.version,
    appName: vscode.env.appName,
    nodeVersion: versions.node ?? '',
    electronVersion: versions.electron,
    platform: process.platform,
    arch: process.arch,
    remoteName: vscode.env.remoteName,
    workspaceTrusted: vscode.workspace.isTrusted,
    language: vscode.env.language,
    installKind: installKind(context.extensionMode),
    aiEnabled: isAiFeatureSwitchOn(config),
    // The enforcing reader, not the raw setting, plus the enterprise file: a repository that
    // ships enterprise.mode: false must not make About report enterprise mode as off for a user
    // who has it on, and one that enables it in .vscode/filemaker.config.json must not be
    // reported as off either. Compared with === true, the same comparison RoleGuard enforces
    // with: the reader can hand back a truthy non-boolean from a hand-edited settings file, and
    // a truthy value must not read as on while nothing enforces it.
    enterpriseMode:
      readRestrictedSetting(config, 'enterprise.mode', false, true) === true ||
      enterpriseFile.enterpriseMode === true
  };
}

export function aboutFactsMarkdown(
  context: vscode.ExtensionContext,
  enterpriseFile: { enterpriseMode?: boolean } = {}
): {
  facts: AboutFact[];
  markdown: string;
} {
  const facts = buildAboutFacts(collectAboutInputs(context, enterpriseFile));
  return { facts, markdown: formatFactsMarkdown(facts) };
}

export function activationLogLine(context: vscode.ExtensionContext): string {
  // formatActivationLine renders the version, build, VS Code, platform and arch only - it has
  // never shown enterprise mode, so it needs no settings here.
  return formatActivationLine(collectAboutInputs(context));
}

export function registerAboutCommand(
  context: vscode.ExtensionContext,
  getEnterpriseFileSettings: () => { enterpriseMode?: boolean } = () => ({})
): vscode.Disposable {
  return vscode.commands.registerCommand('filemakerDataApiTools.about', async () => {
    const { facts, markdown } = aboutFactsMarkdown(context, getEnterpriseFileSettings());
    const value = (index: number): string => facts[index]?.value ?? 'unknown';
    const headline = `${value(0)}  |  Build ${value(1)}  |  VS Code ${value(2)}`;
    const choice = await vscode.window.showInformationMessage(headline, COPY, CHANGELOG, REPORT);
    if (choice === COPY) {
      await vscode.env.clipboard.writeText(markdown);
      void vscode.window.showInformationMessage(
        'Version details copied. Paste them into your bug report.'
      );
    } else if (choice === CHANGELOG) {
      try {
        await vscode.commands.executeCommand(
          'markdown.showPreview',
          vscode.Uri.joinPath(context.extensionUri, 'CHANGELOG.md')
        );
      } catch {
        await vscode.env.openExternal(vscode.Uri.parse(`${REPO_URL}/releases`));
      }
    } else if (choice === REPORT) {
      await vscode.env.openExternal(vscode.Uri.parse(buildIssueUrl(facts, markdown)));
    }
  });
}
