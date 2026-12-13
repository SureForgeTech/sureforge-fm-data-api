import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';

import { collectAboutInputs } from '../../src/about/aboutCommand';
import { buildDiagnosticReport } from '../../src/commands/showDiagnostics';
import { RoleGuard } from '../../src/enterprise/roleGuard';
import { SettingsService } from '../../src/services/settingsService';
import {
  collectExplanations,
  type Collected,
  type Dependencies
} from '../../src/settings/effectiveSettings';

/**
 * Every surface that reports enterprise mode has to agree with the component that enforces it.
 * About, the diagnostics report and the effective-settings view are driven here from one shared
 * configuration per case, so an edit to any one of them that lets them drift apart fails.
 * The Command Palette context key is covered by extensionLazyLoading.test.ts, which drives the
 * real activation.
 */

const manifest = {
  version: '9.9.9',
  capabilities: {
    untrustedWorkspaces: {
      restrictedConfigurations: ['filemaker.enterprise.mode', 'filemaker.enterprise.role']
    }
  }
};

interface Layers {
  def?: unknown;
  user?: unknown;
  workspace?: unknown;
  folder?: unknown;
}

const DEFAULTS: Record<string, unknown> = {
  'enterprise.mode': false,
  'enterprise.role': 'developer',
  'offline.mode': false,
  'features.ai.enabled': true,
  'features.batch.enabled': true,
  'features.recordEdit.enabled': true,
  'features.scriptRunner.enabled': true,
  'ai.hiddenFields': [],
  'ai.enabled': false,
  'ai.allowWrites': false,
  'ai.allowScripts': false,
  'ai.scriptAllowlist': {},
  'ai.readableLayouts': {},
  'ai.connection': '',
  'ai.contextPath': '',
  'ai.externalServer.enabled': false,
  'secrets.fallback': 'vscode-only',
  'export.neutralizeFormulas': true,
  'savedQueries.scope': 'workspace',
  'typegen.outputDir': 'filemaker-types',
  'schema.snapshots.storage': 'workspaceFiles',
  'batch.maxRecords': 10000,
  'batch.concurrency': 4,
  'batch.dryRunDefault': true
};

/** One configuration shaped like VS Code's, over every key the policy rows read. */
function makeConfig(layers: Record<string, Layers>): vscode.WorkspaceConfiguration {
  const layer = (key: string): Layers => ({ def: DEFAULTS[key], ...layers[key] });
  return {
    inspect: (key: string) => {
      const value = layer(key);
      return {
        key,
        defaultValue: value.def,
        globalValue: value.user,
        workspaceValue: value.workspace,
        workspaceFolderValue: value.folder
      };
    },
    get: (key: string, fallback?: unknown) => {
      const value = layer(key);
      return value.folder ?? value.workspace ?? value.user ?? value.def ?? fallback;
    }
  } as unknown as vscode.WorkspaceConfiguration;
}

function setup(layers: Record<string, Layers>, enterpriseFile?: string): Dependencies {
  const config = makeConfig(layers);
  (vscode.workspace as unknown as { isTrusted: boolean }).isTrusted = true;
  vi.mocked(vscode.workspace.getConfiguration).mockReturnValue(config);
  const roleGuard = new RoleGuard(
    { debug: () => undefined, warn: () => undefined },
    {
      getConfiguration: () => config,
      isWorkspaceTrusted: () => true,
      getWorkspaceRoot: () => '/w',
      readConfigFile: async () => enterpriseFile
    }
  );
  const settingsService = new SettingsService({
    getConfiguration: () => config,
    isWorkspaceTrusted: () => true
  });
  const state = new Map<string, unknown>();
  const memento = {
    get: (key: string, fallback?: unknown) => (state.has(key) ? state.get(key) : fallback),
    update: vi.fn(async (key: string, value: unknown) => {
      state.set(key, value);
    })
  };
  const context = {
    extension: { id: 'x.y', packageJSON: manifest },
    extensionMode: 1,
    globalState: memento,
    workspaceState: memento
  } as unknown as vscode.ExtensionContext;
  return { context, roleGuard, settingsService };
}

const find = (collected: Collected, key: string) => {
  const row = collected.rows.find((entry) => entry.key === `filemaker.${key}`);
  if (!row) throw new Error(`no row for ${key}`);
  return row;
};

const workspace = vscode.workspace as unknown as {
  workspaceFolders: unknown;
  workspaceFile: unknown;
  isTrusted: boolean;
};

beforeEach(() => {
  vi.clearAllMocks();
  // No folder: the workspace-file readers report nothing rather than reaching a real path.
  workspace.workspaceFolders = undefined;
  workspace.workspaceFile = undefined;
  workspace.isTrusted = true;
});

afterEach(() => {
  workspace.workspaceFolders = undefined;
  workspace.workspaceFile = undefined;
  workspace.isTrusted = true;
});

interface Case {
  name: string;
  layers: Record<string, Layers>;
  enterpriseFile?: string;
  enforced: boolean;
}

const CASES: Case[] = [
  { name: 'the user turned it on', layers: { 'enterprise.mode': { user: true } }, enforced: true },
  {
    name: 'a workspace turned it on for itself',
    layers: { 'enterprise.mode': { user: false, workspace: true } },
    enforced: true
  },
  {
    name: 'a workspace tried to turn it off for a user who has it on',
    layers: { 'enterprise.mode': { user: true, workspace: false } },
    enforced: true
  },
  {
    name: "the repository's own enterprise file turned it on",
    layers: {},
    enterpriseFile: JSON.stringify({ enterpriseMode: true }),
    enforced: true
  },
  {
    name: 'nothing turned it on',
    layers: { 'enterprise.mode': { user: false } },
    enterpriseFile: JSON.stringify({ enterpriseMode: false }),
    enforced: false
  },
  {
    name: 'a hand-edited user value that is not a boolean',
    layers: { 'enterprise.mode': { user: 'true' } },
    enforced: false
  },
  {
    name: 'a hand-edited workspace value that is not a boolean',
    layers: { 'enterprise.mode': { user: false, workspace: 'true' } },
    enforced: false
  }
];

describe('enterprise mode reporting agrees with the enforcer', () => {
  it.each(CASES)('$name', async ({ layers, enterpriseFile, enforced }) => {
    const deps = setup(layers, enterpriseFile);
    await deps.roleGuard.refresh();
    const file = deps.roleGuard.getEnterpriseFileSettings();

    // The enforcer is the reference; the three surfaces must match it exactly.
    expect(deps.roleGuard.isEnterpriseModeEnabled()).toBe(enforced);
    expect(collectAboutInputs(deps.context, file).enterpriseMode).toBe(enforced);
    expect(find(await collectExplanations(deps), 'enterprise.mode').effective).toBe(enforced);

    const report = await buildDiagnosticReport(deps.context, () =>
      deps.roleGuard.getEnterpriseFileSettings()
    );
    expect(report).toContain(`- **Enterprise mode:** ${enforced ? 'on' : 'off'}`);
    expect(report).not.toContain(`- **Enterprise mode:** ${enforced ? 'off' : 'on'}`);
  });

  it('never renders a truthy non-boolean as on', async () => {
    const deps = setup({ 'enterprise.mode': { user: 'true' } });
    await deps.roleGuard.refresh();

    expect(deps.roleGuard.isEnterpriseModeEnabled()).toBe(false);
    const report = await buildDiagnosticReport(deps.context, () =>
      deps.roleGuard.getEnterpriseFileSettings()
    );
    expect(report).toContain('- **Enterprise mode:** off');
    expect(report).not.toContain('- **Enterprise mode:** on');
  });

  it('keeps the diagnostics settings block labelled as configured values', async () => {
    // The dump shows what is configured, which may differ from what is enforced; the label is
    // what keeps the two blocks from contradicting each other.
    const deps = setup({ 'enterprise.mode': { user: true, workspace: false } });
    await deps.roleGuard.refresh();

    const report = await buildDiagnosticReport(deps.context, () =>
      deps.roleGuard.getEnterpriseFileSettings()
    );
    expect(report).toContain('## Settings (filemaker.*), as configured');
    expect(report).toContain('- **Enterprise mode:** on');
  });
});
