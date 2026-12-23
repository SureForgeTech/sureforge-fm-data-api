import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';

/**
 * The dependency callbacks `activate` hands to the services it builds: the AI tool service's
 * settings and dialogs, the MCP controller's session and workspace readers, and the option
 * getters of the stores and services. Each one is captured at construction and then called, so
 * the test asserts what the callback answers rather than that activation ran.
 */
const captured = vi.hoisted(() => ({
  savedQueries: [] as unknown[][],
  history: [] as unknown[][],
  metrics: [] as unknown[][],
  schemaService: [] as unknown[][],
  snapshotStore: [] as unknown[][],
  typeGen: [] as unknown[][],
  bridge: [] as unknown[][],
  aiService: [] as unknown[][],
  aiMcp: [] as unknown[][]
}));

vi.mock('../../src/services/savedQueriesStore', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const Original = actual.SavedQueriesStore as new (...args: unknown[]) => object;
  return {
    ...actual,
    SavedQueriesStore: class extends Original {
      public constructor(...args: unknown[]) {
        super(...args);
        captured.savedQueries.push(args);
      }
    }
  };
});

vi.mock('../../src/services/historyStore', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const Original = actual.HistoryStore as new (...args: unknown[]) => object;
  return {
    ...actual,
    HistoryStore: class extends Original {
      public constructor(...args: unknown[]) {
        super(...args);
        captured.history.push(args);
      }
    }
  };
});

vi.mock('../../src/diagnostics/metricsStore', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const Original = actual.MetricsStore as new (...args: unknown[]) => object;
  return {
    ...actual,
    MetricsStore: class extends Original {
      public constructor(...args: unknown[]) {
        super(...args);
        captured.metrics.push(args);
      }
    }
  };
});

vi.mock('../../src/services/schemaService', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const Original = actual.SchemaService as new (...args: unknown[]) => object;
  return {
    ...actual,
    SchemaService: class extends Original {
      public constructor(...args: unknown[]) {
        super(...args);
        captured.schemaService.push(args);
      }
    }
  };
});

vi.mock('../../src/services/schemaSnapshotStore', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const Original = actual.SchemaSnapshotStore as new (...args: unknown[]) => object;
  return {
    ...actual,
    SchemaSnapshotStore: class extends Original {
      public constructor(...args: unknown[]) {
        super(...args);
        captured.snapshotStore.push(args);
      }
    }
  };
});

vi.mock('../../src/services/typeGenService', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const Original = actual.TypeGenService as new (...args: unknown[]) => object;
  return {
    ...actual,
    TypeGenService: class extends Original {
      public constructor(...args: unknown[]) {
        super(...args);
        captured.typeGen.push(args);
      }
    }
  };
});

vi.mock('../../src/services/fmBridgeServer', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const Original = actual.FmBridgeServer as new (...args: unknown[]) => object;
  return {
    ...actual,
    FmBridgeServer: class extends Original {
      public constructor(...args: unknown[]) {
        super(...args);
        captured.bridge.push(args);
      }
    }
  };
});

vi.mock('../../src/ai/aiToolService', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const Original = actual.AiToolService as new (...args: unknown[]) => object;
  return {
    ...actual,
    AiToolService: class extends Original {
      public constructor(...args: unknown[]) {
        super(...args);
        captured.aiService.push(args);
      }
    }
  };
});

vi.mock('../../src/ai/mcp/aiMcpController', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const Original = actual.AiMcpController as new (...args: unknown[]) => object;
  return {
    ...actual,
    AiMcpController: class extends Original {
      public constructor(...args: unknown[]) {
        super(...args);
        captured.aiMcp.push(args);
      }
    }
  };
});

interface AiDeps {
  featureSwitchOn: () => boolean;
  featureGuard: (feature: string) => { allowed: boolean };
  isTrusted: () => boolean;
  isOffline: () => boolean;
  getProfile: (id: string) => Promise<unknown>;
  ui: {
    confirm: (spec: { message: string; detail?: string; confirmLabel: string }) => Promise<boolean>;
    notifyCancelled: () => void;
    input: (spec: { title: string; prompt: string }) => Promise<string | undefined>;
  };
  now: () => number;
}

interface McpDeps {
  remoteName: () => string | undefined;
  workspaceFolders: () => string[];
  state: { get: () => number | undefined; set: (value: number) => void };
  permission: { epoch: () => number };
  log: (message: string) => void;
  notify: (message: string) => void;
}

interface BridgeOptions {
  getRateLimitConfig: () => { perSecond: number; burst: number; budget: number };
  authorizeRoute: (route: string) => Promise<string | undefined>;
}

const argsOf = (key: keyof typeof captured): unknown[] => {
  const first = captured[key][0];
  if (!first) throw new Error(`nothing captured for ${key}`);
  return first;
};

describe('the dependency callbacks activation builds', () => {
  beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();
    for (const key of Object.keys(captured) as Array<keyof typeof captured>) {
      captured[key].length = 0;
    }
    vi.mocked(vscode.commands.executeCommand).mockReset();
    vi.mocked(vscode.window.showWarningMessage).mockReset().mockResolvedValue(undefined);
    installActivationVsCodeMocks();
    // Keep activation off the filesystem and off a real MCP server.
    const { FmWebProjectService } = await import('../../src/services/fmWebProjectService');
    const { SchemaSnapshotStore } = await import('../../src/services/schemaSnapshotStore');
    vi.spyOn(FmWebProjectService.prototype, 'readProjectConfig').mockResolvedValue(undefined);
    vi.spyOn(SchemaSnapshotStore.prototype, 'listSnapshots').mockResolvedValue([]);
    const { AiMcpController } = await import('../../src/ai/mcp/aiMcpController');
    vi.spyOn(AiMcpController.prototype, 'autostart').mockResolvedValue(undefined);
  });

  afterEach(() => vi.restoreAllMocks());

  it('answers the AI tool service dependencies from the live configuration', async () => {
    const context = await activateWith({ 'features.ai.enabled': false, 'offline.mode': true });
    const deps = argsOf('aiService')[0] as AiDeps;

    expect(deps.featureSwitchOn()).toBe(false);
    expect(deps.isOffline()).toBe(true);
    const before = Date.now();
    expect(deps.isTrusted()).toBe(true);
    // Offline mode is on in this activation, and the guard the AI tools ask is the same one
    // the commands ask: writes are refused with the reason the user will be shown.
    expect(deps.featureGuard('recordEdit')).toEqual({
      allowed: false,
      reason: 'Offline mode is enabled; write operations are disabled.'
    });
    await expect(deps.getProfile('p1')).resolves.toMatchObject({ id: 'p1' });
    // The clock the AI tools stamp their audit with is the real one, not a frozen value.
    expect(deps.now()).toBeGreaterThanOrEqual(before);
    expect(deps.now()).toBeLessThanOrEqual(Date.now());
    disposeSubscriptions(context);
  });

  it('shows the AI confirmation, cancellation and input dialogs', async () => {
    const context = await activateWith({});
    const deps = argsOf('aiService')[0] as AiDeps;

    vi.mocked(vscode.window.showWarningMessage).mockResolvedValue('Confirm' as never);
    await expect(
      deps.ui.confirm({ message: 'Proceed?', detail: 'It writes.', confirmLabel: 'Confirm' })
    ).resolves.toBe(true);
    expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
      'Proceed?',
      { modal: true, detail: 'It writes.' },
      'Confirm'
    );

    vi.mocked(vscode.window.showWarningMessage).mockResolvedValue(undefined);
    await expect(deps.ui.confirm({ message: 'Proceed?', confirmLabel: 'Confirm' })).resolves.toBe(
      false
    );

    deps.ui.notifyCancelled();
    expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(
      'An AI tool request was cancelled. Anything you approve in the dialog that is still open will not be applied.'
    );

    vi.mocked(vscode.window.showInputBox).mockResolvedValue('typed' as never);
    await expect(deps.ui.input({ title: 'Name', prompt: 'Type a name' })).resolves.toBe('typed');
    expect(vscode.window.showInputBox).toHaveBeenCalledWith({
      title: 'Name',
      prompt: 'Type a name',
      ignoreFocusOut: true
    });
    disposeSubscriptions(context);
  });

  it('answers the MCP controller dependencies from the session and the workspace', async () => {
    const { Logger } = await import('../../src/services/logger');
    const info = vi.spyOn(Logger.prototype, 'info');
    const context = await activateWith({});
    const deps = argsOf('aiMcp')[0] as McpDeps;
    (vscode.env as unknown as { remoteName?: string }).remoteName = 'ssh-remote';

    expect(deps.remoteName()).toBe('ssh-remote');
    expect(deps.workspaceFolders()).toEqual(['/tmp/workspace']);
    expect(deps.state.get()).toBeUndefined();
    deps.state.set(7);
    expect(context.workspaceState.update).toHaveBeenCalledWith(expect.any(String), 7);
    expect(deps.permission.epoch()).toBe(0);
    deps.log('started');
    expect(info).toHaveBeenCalledWith('started');
    deps.notify('ready');
    expect(vscode.window.showInformationMessage).toHaveBeenCalledWith('ready');
    disposeSubscriptions(context);
  });

  it('answers the option getters of the stores and services it built', async () => {
    const context = await activateWith({
      'savedQueries.scope': 'global',
      'history.maxEntries': 42,
      'schema.cacheTtlSeconds': 30,
      'schema.metadataEnabled': false,
      'schema.snapshots.storage': 'workspaceState',
      'typegen.outputDir': 'my-types'
    });

    expect((argsOf('savedQueries')[2] as { getScope: () => string }).getScope()).toBe('global');
    expect((argsOf('history')[1] as { getMaxEntries: () => number }).getMaxEntries()).toBe(42);
    // The metrics store's ceiling is a constant of the extension, not a setting.
    expect((argsOf('metrics')[1] as { getMaxEntries: () => number }).getMaxEntries()).toBe(200);

    const schema = argsOf('schemaService')[2] as {
      getCacheTtlMs: () => number;
      isMetadataEnabled: () => boolean;
    };
    // 30 configured seconds, normalised to milliseconds.
    expect(schema.getCacheTtlMs()).toBe(30_000);
    expect(schema.isMetadataEnabled()).toBe(false);

    const snapshots = argsOf('snapshotStore')[2] as {
      getStorageMode: () => string;
      getWorkspaceRoot: () => string | undefined;
      isWorkspaceTrusted: () => boolean;
    };
    expect(snapshots.getStorageMode()).toBe('workspaceState');
    expect(snapshots.getWorkspaceRoot()).toBe('/tmp/workspace');
    expect(snapshots.isWorkspaceTrusted()).toBe(true);

    const typeGen = argsOf('typeGen')[3] as {
      getOutputDir: () => string;
      getWorkspaceRoot: () => string | undefined;
      isWorkspaceTrusted: () => boolean;
    };
    expect(typeGen.getOutputDir()).toBe('my-types');
    expect(typeGen.getWorkspaceRoot()).toBe('/tmp/workspace');
    expect(typeGen.isWorkspaceTrusted()).toBe(true);

    const bridge = argsOf('bridge')[4] as BridgeOptions;
    expect(bridge.getRateLimitConfig()).toEqual({ perSecond: 20, burst: 60, budget: 10_000 });
    await expect(bridge.authorizeRoute('/listRecords')).resolves.toBeUndefined();
    disposeSubscriptions(context);
  });

  it('sets the command-palette context keys again when enterprise mode changes', async () => {
    const { SchemaSnapshotStore } = await import('../../src/services/schemaSnapshotStore');
    const { FmWebProjectService } = await import('../../src/services/fmWebProjectService');
    const snapshots = vi.spyOn(SchemaSnapshotStore.prototype, 'listSnapshots');
    const project = vi.spyOn(FmWebProjectService.prototype, 'readProjectConfig');
    const context = await activateWith({});
    snapshots.mockClear();
    project.mockClear();

    // The listener is registered during activation; an unrelated setting must not refresh, and
    // the enterprise-mode one must re-read what the palette keys depend on.
    for (const [listener] of vi.mocked(vscode.workspace.onDidChangeConfiguration).mock.calls) {
      listener({ affectsConfiguration: () => false } as never);
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(snapshots).not.toHaveBeenCalled();

    vi.mocked(vscode.commands.executeCommand).mockClear();
    for (const [listener] of vi.mocked(vscode.workspace.onDidChangeConfiguration).mock.calls) {
      listener({
        affectsConfiguration: (key: string) => key === 'filemaker.enterprise.mode'
      } as never);
    }
    // What this asserts is the observable effect: after an enterprise-mode change the palette
    // keys are set again. It does not isolate the listener at extension.ts:940-949 - the other
    // configuration listener reaches the same refresh through the explorer - so a regression
    // confined to that one listener would not be caught here.
    await vi.waitFor(() => {
      expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
        'setContext',
        'filemaker.hasSchemaSnapshots',
        expect.any(Boolean)
      );
    });
    disposeSubscriptions(context);
  });

  it('resumes the first-run wizard when a folder choice left it pending', async () => {
    const context = await activateWith({}, { pendingFirstRun: true });

    expect(context.globalState.update).toHaveBeenCalledWith(
      'filemaker.pendingFirstRunWizard',
      undefined
    );
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
      'filemakerDataApiTools.createFmWebApp'
    );
    disposeSubscriptions(context);
  });

  it('resumes at the templates when the folder was chosen from there', async () => {
    const context = await activateWith({}, { pendingFirstRun: 'templates' });
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
      'filemakerDataApiTools.chooseTemplate'
    );
    disposeSubscriptions(context);
  });

  it('refuses a bridge write route while offline mode is on', async () => {
    const context = await activateWith({ 'offline.mode': true });
    const bridge = argsOf('bridge')[4] as BridgeOptions;

    await expect(bridge.authorizeRoute('/editRecord')).resolves.toContain(
      'Offline mode is enabled'
    );
    disposeSubscriptions(context);
  });
});

/** Activation with the given `filemaker.*` overrides, shaped like a real configuration. */
async function activateWith(
  overrides: Record<string, unknown>,
  options: { pendingFirstRun?: boolean | string } = {}
): Promise<vscode.ExtensionContext> {
  vi.mocked(vscode.workspace.getConfiguration).mockReturnValue({
    get: vi.fn((key: string, defaultValue?: unknown) =>
      key in overrides ? overrides[key] : defaultValue
    ),
    inspect: vi.fn((key: string) =>
      key in overrides
        ? {
            key,
            defaultValue: undefined,
            globalValue: overrides[key],
            workspaceValue: undefined,
            workspaceFolderValue: undefined
          }
        : undefined
    ),
    update: vi.fn()
  } as never);
  const { activate } = await import('../../src/extension');
  const context = createActivationContext(options.pendingFirstRun ?? false);
  await activate(context);
  return context;
}

function installActivationVsCodeMocks(): void {
  const disposable = () => ({ dispose: vi.fn() });
  const createStatusBarItem = (): vscode.StatusBarItem => ({
    id: 'filemaker-test',
    alignment: vscode.StatusBarAlignment.Left,
    priority: undefined,
    name: undefined,
    text: '',
    tooltip: undefined,
    command: undefined,
    color: undefined,
    backgroundColor: undefined,
    accessibilityInformation: undefined,
    show: vi.fn(),
    hide: vi.fn(),
    dispose: vi.fn()
  });
  const configuration = {
    get: vi.fn((_key: string, defaultValue?: unknown) => defaultValue),
    inspect: vi.fn(() => undefined),
    update: vi.fn()
  };

  const vscodeMock = vscode as unknown as {
    Disposable: new (callback: () => void) => vscode.Disposable;
    StatusBarAlignment: { Left: number; Right: number };
    ThemeColor: new (id: string) => unknown;
    window: typeof vscode.window & {
      createStatusBarItem: ReturnType<typeof vi.fn>;
      registerTreeDataProvider: ReturnType<typeof vi.fn>;
    };
    workspace: typeof vscode.workspace & {
      onDidGrantWorkspaceTrust: ReturnType<typeof vi.fn>;
      onDidChangeConfiguration: ReturnType<typeof vi.fn>;
    };
  };

  vscodeMock.Disposable = class {
    public constructor(private readonly callback: () => void) {}
    public dispose(): void {
      this.callback();
    }
  };
  vscodeMock.StatusBarAlignment = { Left: 1, Right: 2 };
  vscodeMock.ThemeColor = class {
    public constructor(public readonly id: string) {}
  };
  vscodeMock.window.createStatusBarItem = vi.fn(createStatusBarItem);
  vscodeMock.window.registerTreeDataProvider = vi.fn(disposable);
  vscodeMock.workspace.onDidGrantWorkspaceTrust = vi.fn(disposable);
  vscodeMock.workspace.onDidChangeConfiguration = vi.fn(disposable);
  vi.mocked(vscode.workspace.getConfiguration).mockReturnValue(configuration as never);
  vi.mocked(vscode.commands.registerCommand).mockImplementation(() => disposable());
}

function createActivationContext(
  pendingFirstRun: boolean | string = false
): vscode.ExtensionContext {
  const profile = {
    id: 'p1',
    name: 'Development',
    serverUrl: 'https://fm.example.test',
    database: 'Contacts',
    authMode: 'direct',
    username: 'admin'
  };
  const globalState = createMemento((key, defaultValue) => {
    if (key === 'filemakerDataApiTools.profiles') {
      return [profile];
    }
    // Choosing a folder reloads the window; the wizard is resumed on the next activation.
    if (key === 'filemaker.pendingFirstRunWizard') {
      return pendingFirstRun;
    }
    return defaultValue;
  });

  return {
    subscriptions: [],
    extensionUri: vscode.Uri.file('/test/extension'),
    globalState,
    workspaceState: createMemento(),
    secrets: {
      get: vi.fn().mockResolvedValue(undefined),
      store: vi.fn().mockResolvedValue(undefined),
      delete: vi.fn().mockResolvedValue(undefined),
      onDidChange: vi.fn()
    },
    extension: {
      id: 'SureForgeTech.filemaker-data-api-tools',
      packageJSON: { version: '1.1.0' }
    },
    extensionMode: 1,
    asAbsolutePath: (path: string) => `/test/extension/${path}`
  } as unknown as vscode.ExtensionContext;
}

function createMemento(
  getValue: (key: string, defaultValue?: unknown) => unknown = (_key, defaultValue) => defaultValue
): vscode.Memento {
  return {
    get: vi.fn(getValue),
    update: vi.fn().mockResolvedValue(undefined),
    keys: vi.fn(() => []),
    setKeysForSync: vi.fn()
  } as unknown as vscode.Memento;
}

function disposeSubscriptions(context: vscode.ExtensionContext): void {
  for (const subscription of context.subscriptions) {
    subscription.dispose();
  }
}
