import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as vscode from 'vscode';
import { FMClientError } from '../../../src/services/errors';

import { parseProfileId, parseLayoutArg, formatError } from '../../../src/commands/common';
import * as certificateTrust from '../../../src/services/certificateTrust';
import { setAgentReplacedPolicy } from '../../../src/services/tlsAgent';
import { registerCoreCommands } from '../../../src/commands/index';
import { registerRecordEditCommands } from '../../../src/commands/recordEdit';
import { registerScriptRunnerCommands } from '../../../src/commands/scriptRunner';
import { registerFmWebProjectCommands } from '../../../src/commands/fmWebProject';
import { RecordViewerPanel } from '../../../src/webviews/recordViewer';
import { RecordEditorPanel } from '../../../src/webviews/recordEditor';
import { ScriptRunnerPanel } from '../../../src/webviews/scriptRunner';
import { ProfileStore } from '../../../src/services/profileStore';
import { InMemoryMemento } from '../mocks';

describe('parseProfileId', () => {
  it('returns profileId from valid arg', () => {
    expect(parseProfileId({ profileId: 'p1' })).toBe('p1');
  });

  it('returns undefined for null arg', () => {
    expect(parseProfileId(null)).toBeUndefined();
  });

  it('returns undefined for non-object arg', () => {
    expect(parseProfileId('string')).toBeUndefined();
  });

  it('returns undefined when profileId is not a string', () => {
    expect(parseProfileId({ profileId: 42 })).toBeUndefined();
  });
});

describe('parseLayoutArg', () => {
  it('extracts layout from arg with layout field', () => {
    const result = parseLayoutArg({ profileId: 'p1', layout: 'Contacts' });
    expect(result).toEqual({ profileId: 'p1', layout: 'Contacts' });
  });

  it('extracts layout from arg with layoutName field', () => {
    const result = parseLayoutArg({ layoutName: 'Invoices' });
    expect(result).toEqual({ profileId: undefined, layout: 'Invoices' });
  });

  it('prefers layout over layoutName', () => {
    const result = parseLayoutArg({ layout: 'A', layoutName: 'B' });
    expect(result.layout).toBe('A');
  });

  it('returns empty object for null arg', () => {
    expect(parseLayoutArg(null)).toEqual({});
  });
});

describe('formatError', () => {
  it('extracts message from Error', () => {
    expect(formatError(new Error('boom'))).toContain('boom');
  });

  it('handles non-Error input', () => {
    expect(formatError('text')).toBeTruthy();
  });
});

describe('registerCoreCommands', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(vscode.window.showInputBox).mockReset();
    vi.mocked(vscode.window.showQuickPick).mockReset();
  });

  afterEach(() => vi.restoreAllMocks());

  function createMockDeps() {
    return {
      context: {
        subscriptions: [],
        extensionUri: { fsPath: '/ext' }
      } as unknown as vscode.ExtensionContext,
      profileStore: {
        upsertProfile: vi.fn(),
        removeProfile: vi.fn(),
        getProfile: vi.fn(),
        listProfiles: vi.fn().mockResolvedValue([]),
        getActiveProfileId: vi.fn().mockReturnValue(undefined),
        setActiveProfileId: vi.fn()
      } as never,
      secretStore: {
        setPassword: vi.fn(),
        deletePassword: vi.fn(),
        setProxyApiKey: vi.fn(),
        deleteProxyApiKey: vi.fn(),
        clearProfileSecretsForRetarget: vi.fn(),
        getPassword: vi.fn(),
        getProxyApiKey: vi.fn()
      } as never,
      savedQueriesStore: {
        removeQueriesForProfile: vi.fn()
      } as never,
      fmClient: {
        createSession: vi.fn(),
        deleteSession: vi.fn(),
        invalidateProfileCache: vi.fn(),
        listLayouts: vi.fn().mockResolvedValue([]),
        findRecords: vi.fn().mockResolvedValue({ data: [] })
      } as never,
      logger: {
        debug: vi.fn(),
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn()
      } as never,
      roleGuard: {
        assertFeature: vi.fn().mockResolvedValue(true),
        isProfileLocked: vi.fn().mockReturnValue(false)
      } as never,
      refreshExplorer: vi.fn(),
      onProfileDisconnected: vi.fn()
    };
  }

  it.each(['Cancel', undefined, 'Remove'])(
    'removes a profile and its secrets only after Remove: %s',
    async (choice) => {
      const deps = createMockDeps();
      const profile = { id: 'p1', name: 'Development' };
      Object.assign(deps.profileStore, { getProfile: vi.fn().mockResolvedValue(profile) });
      vi.mocked(vscode.window.showWarningMessage).mockResolvedValueOnce(choice as never);
      registerCoreCommands(deps);
      const remove = vi
        .mocked(vscode.commands.registerCommand)
        .mock.calls.find(([id]) => id === 'filemakerDataApiTools.removeConnectionProfile')![1];
      await remove({ profileId: 'p1' });
      for (const [object, method] of [
        [deps.profileStore, 'removeProfile'],
        [deps.savedQueriesStore, 'removeQueriesForProfile'],
        [deps.secretStore, 'clearProfileSecretsForRetarget'],
        [deps.fmClient, 'invalidateProfileCache']
      ] as const) {
        const fn = (object as Record<string, unknown>)[method];
        if (choice === 'Remove') expect(fn).toHaveBeenCalledWith('p1');
        else expect(fn).not.toHaveBeenCalled();
      }
      expect(deps.refreshExplorer).toHaveBeenCalledTimes(choice === 'Remove' ? 1 : 0);
    }
  );

  it('logs out while the profile and secrets still exist before removing them', async () => {
    const deps = createMockDeps();
    const profile = { id: 'p1', name: 'Development' };
    Object.assign(deps.profileStore, { getProfile: vi.fn().mockResolvedValue(profile) });
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValueOnce('Remove' as never);
    registerCoreCommands(deps);
    const remove = vi
      .mocked(vscode.commands.registerCommand)
      .mock.calls.find(([id]) => id === 'filemakerDataApiTools.removeConnectionProfile')![1];
    await remove({ profileId: 'p1' });
    const logout = (deps.fmClient as { deleteSession: ReturnType<typeof vi.fn> }).deleteSession;
    const clear = (deps.secretStore as { clearProfileSecretsForRetarget: ReturnType<typeof vi.fn> })
      .clearProfileSecretsForRetarget;
    const removeProfile = (deps.profileStore as { removeProfile: ReturnType<typeof vi.fn> })
      .removeProfile;
    expect(logout).toHaveBeenCalledExactlyOnceWith(profile);
    expect(logout.mock.invocationCallOrder[0]).toBeLessThan(clear.mock.invocationCallOrder[0]!);
    expect(logout.mock.invocationCallOrder[0]).toBeLessThan(
      removeProfile.mock.invocationCallOrder[0]!
    );
    expect(clear.mock.invocationCallOrder[0]).toBeLessThan(
      removeProfile.mock.invocationCallOrder[0]!
    );
  });

  it('clears retired secret scopes when removing a profile', async () => {
    const deps = createMockDeps();
    Object.assign(deps.profileStore, {
      getProfile: vi.fn().mockResolvedValue({
        id: 'p1',
        name: 'Development',
        credentialScope: '11111111-1111-4111-8111-111111111111',
        retiredCredentialScopes: ['', '22222222-2222-4222-8222-222222222222']
      })
    });
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValueOnce('Remove' as never);
    registerCoreCommands(deps);
    const remove = vi
      .mocked(vscode.commands.registerCommand)
      .mock.calls.find(([id]) => id === 'filemakerDataApiTools.removeConnectionProfile')![1];
    await remove({ profileId: 'p1' });
    expect(
      (
        deps.secretStore as { clearProfileSecretsForRetarget: ReturnType<typeof vi.fn> }
      ).clearProfileSecretsForRetarget.mock.calls.map(([id]) => id)
    ).toEqual([
      'p1.11111111-1111-4111-8111-111111111111',
      'p1',
      'p1.22222222-2222-4222-8222-222222222222'
    ]);
  });

  it('warns once per remote HTTP profile per session on Connect, without blocking', async () => {
    const deps = createMockDeps();
    const getProfile = vi.fn().mockResolvedValue({
      id: 'p1',
      name: 'Remote',
      authMode: 'direct',
      serverUrl: 'http://fm.example.test',
      database: 'Sales'
    });
    Object.assign(deps.profileStore, { getProfile });
    registerCoreCommands(deps);
    const connect = vi
      .mocked(vscode.commands.registerCommand)
      .mock.calls.find(([id]) => id === 'filemakerDataApiTools.connect')![1];
    await connect({ profileId: 'p1' });
    await connect({ profileId: 'p1' });
    expect(vscode.window.showWarningMessage).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining('unencrypted')
    );
    getProfile.mockResolvedValue({
      id: 'p2',
      name: 'Other',
      authMode: 'direct',
      serverUrl: 'http://other.example.test',
      database: 'Sales'
    });
    await connect({ profileId: 'p2' });
    expect(vscode.window.showWarningMessage).toHaveBeenCalledTimes(2);
    expect(
      (deps.fmClient as { createSession: ReturnType<typeof vi.fn> }).createSession
    ).toHaveBeenCalledTimes(3);
  });

  it('warns about an HTTP proxy endpoint even if its FileMaker server URL is HTTPS', async () => {
    const deps = createMockDeps();
    Object.assign(deps.profileStore, {
      getProfile: vi.fn().mockResolvedValue({
        id: 'p1',
        name: 'Proxy',
        authMode: 'proxy',
        serverUrl: 'https://fm.example.test',
        proxyEndpoint: 'http://proxy.example.test',
        database: 'Sales'
      })
    });
    registerCoreCommands(deps);
    await vi
      .mocked(vscode.commands.registerCommand)
      .mock.calls.find(([id]) => id === 'filemakerDataApiTools.connect')![1]({ profileId: 'p1' });
    expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
      expect.stringContaining('unencrypted')
    );
    expect(
      (deps.fmClient as { createSession: ReturnType<typeof vi.fn> }).createSession
    ).toHaveBeenCalled();
  });

  it.each([
    'https://fm.example.test',
    'http://localhost:8080',
    'http://127.0.0.1:8080',
    'http://[::1]:8080'
  ])('does not warn on Connect to %s', async (serverUrl) => {
    const deps = createMockDeps();
    Object.assign(deps.profileStore, {
      getProfile: vi.fn().mockResolvedValue({
        id: 'p1',
        name: 'Safe',
        authMode: 'direct',
        serverUrl,
        database: 'Sales'
      })
    });
    registerCoreCommands(deps);
    await vi
      .mocked(vscode.commands.registerCommand)
      .mock.calls.find(([id]) => id === 'filemakerDataApiTools.connect')![1]({ profileId: 'p1' });
    expect(vscode.window.showWarningMessage).not.toHaveBeenCalled();
    expect(
      (deps.fmClient as { createSession: ReturnType<typeof vi.fn> }).createSession
    ).toHaveBeenCalled();
  });

  it.each(['locked', 'writeOperations'])(
    'refuses certificate trust when %s policy blocks profile changes',
    async (restriction) => {
      const deps = createMockDeps();
      Object.assign(deps.profileStore, {
        getProfile: vi.fn().mockResolvedValue({ id: 'p1', name: 'Test' })
      });
      Object.assign(deps.roleGuard, {
        isProfileLocked: vi.fn().mockReturnValue(restriction === 'locked'),
        assertFeature: vi.fn().mockResolvedValue(restriction !== 'writeOperations')
      });
      const review = vi
        .spyOn(certificateTrust, 'reviewAndTrustCertificate')
        .mockResolvedValue(undefined);
      registerCoreCommands(deps);
      const run = vi
        .mocked(vscode.commands.registerCommand)
        .mock.calls.find(([id]) => id === 'filemakerDataApiTools.trustServerCertificate')![1];
      await run({ profileId: 'p1' });
      expect(review).not.toHaveBeenCalled();
      expect(
        (deps.profileStore as { upsertProfile: ReturnType<typeof vi.fn> }).upsertProfile
      ).not.toHaveBeenCalled();
      if (restriction === 'locked')
        expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
          expect.stringContaining('locked')
        );
      else
        expect(
          (deps.roleGuard as { assertFeature: ReturnType<typeof vi.fn> }).assertFeature
        ).toHaveBeenCalledWith('writeOperations', expect.any(String));
    }
  );

  it('offers to connect after trusting under override, without asking for a settings change', async () => {
    const deps = createMockDeps();
    const profile = {
      id: 'p1',
      name: 'LAN',
      authMode: 'direct' as const,
      serverUrl: 'https://192.0.2.1',
      database: 'Sales',
      username: 'tester'
    };
    const upsertProfile = vi.fn();
    Object.assign(deps.profileStore, { getProfile: vi.fn(async () => profile), upsertProfile });
    const clearAuthPause = vi.fn();
    Object.assign(deps.fmClient, { clearAuthPause });
    vi.spyOn(certificateTrust, 'reviewAndTrustCertificate').mockResolvedValue({
      sha256: 'a'.repeat(64),
      allowExpired: false
    });
    vi.mocked(vscode.window.showInformationMessage).mockResolvedValue('Connect' as never);
    setAgentReplacedPolicy(() => true);
    try {
      registerCoreCommands(deps);
      const command = vi
        .mocked(vscode.commands.registerCommand)
        .mock.calls.find(([name]) => name === 'filemakerDataApiTools.trustServerCertificate')?.[1];
      expect(command).toBeDefined();
      await command!({ profileId: 'p1' });
      expect(upsertProfile).toHaveBeenCalledWith(
        expect.objectContaining({ pinnedCertSha256: 'a'.repeat(64) })
      );
      expect(clearAuthPause).toHaveBeenCalledWith('p1');
      expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(
        'Certificate trusted for "LAN". Connect now?',
        'Connect'
      );
      expect(vscode.commands.executeCommand).toHaveBeenCalledWith('filemakerDataApiTools.connect', {
        profileId: 'p1'
      });
      expect(vscode.window.showWarningMessage).not.toHaveBeenCalled();
    } finally {
      setAgentReplacedPolicy(() => false);
    }
  });

  it('trusts a certificate without losing a legacy password when secret storage fails', async () => {
    const deps = createMockDeps();
    const global = new InMemoryMemento();
    const raw = {
      id: 'p1',
      name: 'Legacy',
      authMode: 'direct' as const,
      serverUrl: 'https://user:fixture-password@fm.example.test',
      database: 'Sales'
    };
    await global.update('filemakerDataApiTools.profiles', [raw]);
    deps.profileStore = new ProfileStore(global as never, new InMemoryMemento() as never, {
      getPassword: async () => undefined,
      setPassword: async () => {
        throw new Error('unavailable');
      }
    }) as never;
    Object.assign(deps.fmClient, { clearAuthPause: vi.fn() });
    vi.spyOn(certificateTrust, 'reviewAndTrustCertificate').mockResolvedValue({
      sha256: 'ab'.repeat(32),
      allowExpired: false
    });
    vi.mocked(vscode.window.showInformationMessage).mockResolvedValue(undefined);
    registerCoreCommands(deps);
    const trust = vi
      .mocked(vscode.commands.registerCommand)
      .mock.calls.find(([id]) => id === 'filemakerDataApiTools.trustServerCertificate')![1];

    await trust({ profileId: raw.id });

    expect(global.get('filemakerDataApiTools.profiles')).toEqual([
      expect.objectContaining({ serverUrl: raw.serverUrl, pinnedCertSha256: 'ab'.repeat(32) })
    ]);
    expect(deps.refreshExplorer).toHaveBeenCalledOnce();
    expect(vscode.window.showWarningMessage).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining('Re-enter or confirm')
    );
    expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
  });

  it('registers multiple command disposables', () => {
    const deps = createMockDeps();
    const disposables = registerCoreCommands(deps);

    expect(disposables.length).toBeGreaterThan(0);
    expect(vi.mocked(vscode.commands.registerCommand)).toHaveBeenCalled();
  });

  describe('connect view focus (#842)', () => {
    const httpsProfile = {
      id: 'p1',
      name: 'Prod',
      authMode: 'direct' as const,
      serverUrl: 'https://fm.example.test',
      database: 'Sales'
    };

    it('focuses the Connections view and reveals the profile only after a successful connect', async () => {
      const deps = createMockDeps();
      const focusConnectedProfile = vi.fn();
      Object.assign(deps.profileStore, { getProfile: vi.fn().mockResolvedValue(httpsProfile) });
      (deps.fmClient as { listLayouts: ReturnType<typeof vi.fn> }).listLayouts.mockResolvedValue([
        'Contacts'
      ]);
      vi.mocked(vscode.window.showQuickPick).mockResolvedValueOnce('Contacts' as never);
      Object.assign(deps, {
        focusConnectedProfile,
        onLayoutSelected: vi.fn(),
        getConnectBackoffPolicy: () => ({ maxRetries: 0, initialMs: 1, maxMs: 1, multiplier: 1 })
      });
      registerCoreCommands(deps);
      const connect = vi
        .mocked(vscode.commands.registerCommand)
        .mock.calls.find(([id]) => id === 'filemakerDataApiTools.connect')![1];

      await connect({ profileId: 'p1' });

      expect(
        (deps.profileStore as { setActiveProfileId: ReturnType<typeof vi.fn> }).setActiveProfileId
      ).toHaveBeenCalledWith('p1');
      expect(vscode.commands.executeCommand).toHaveBeenCalledWith('filemakerExplorer.focus');
      expect(focusConnectedProfile).toHaveBeenCalledWith('p1');
      const calls = vi.mocked(vscode.commands.executeCommand).mock.calls.map(([id]) => id);
      expect(calls.indexOf('filemakerExplorer.focus')).toBeLessThan(
        calls.indexOf('filemakerLayoutInspector.focus')
      );
    });

    it('logs a warning without failing an established session when reveal rejects', async () => {
      const deps = createMockDeps();
      const focusConnectedProfile = vi.fn().mockRejectedValue(new Error('getParent missing'));
      Object.assign(deps.profileStore, { getProfile: vi.fn().mockResolvedValue(httpsProfile) });
      Object.assign(deps, {
        focusConnectedProfile,
        getConnectBackoffPolicy: () => ({ maxRetries: 0, initialMs: 1, maxMs: 1, multiplier: 1 })
      });
      registerCoreCommands(deps);
      const connect = vi
        .mocked(vscode.commands.registerCommand)
        .mock.calls.find(([id]) => id === 'filemakerDataApiTools.connect')![1];

      await connect({ profileId: 'p1' });

      expect(
        (deps.fmClient as { createSession: ReturnType<typeof vi.fn> }).createSession
      ).toHaveBeenCalledTimes(1);
      expect((deps.logger as { warn: ReturnType<typeof vi.fn> }).warn).toHaveBeenCalledWith(
        'Failed to reveal the Connections view after connect.',
        expect.objectContaining({ profileId: 'p1' })
      );
      expect(vscode.window.showInformationMessage).toHaveBeenCalledWith('Connected to "Prod".');
      expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
    });

    it('does not focus or reveal the Connections view when sign-in is refused', async () => {
      const deps = createMockDeps();
      const focusConnectedProfile = vi.fn();
      Object.assign(deps.profileStore, { getProfile: vi.fn().mockResolvedValue(httpsProfile) });
      (
        deps.fmClient as { createSession: ReturnType<typeof vi.fn> }
      ).createSession.mockRejectedValue(
        Object.assign(new Error('Invalid credentials'), { statusCode: 401 })
      );
      Object.assign(deps, {
        focusConnectedProfile,
        getConnectBackoffPolicy: () => ({ maxRetries: 0, initialMs: 1, maxMs: 1, multiplier: 1 })
      });
      registerCoreCommands(deps);
      const connect = vi
        .mocked(vscode.commands.registerCommand)
        .mock.calls.find(([id]) => id === 'filemakerDataApiTools.connect')![1];

      await connect({ profileId: 'p1' });

      expect(vscode.commands.executeCommand).not.toHaveBeenCalledWith('filemakerExplorer.focus');
      expect(focusConnectedProfile).not.toHaveBeenCalled();
    });

    it('offers Retry in the message only when the connection screen is not waiting for the answer', async () => {
      const offered = async (fromWizard: boolean) => {
        vi.clearAllMocks();
        const deps = createMockDeps();
        Object.assign(deps.profileStore, { getProfile: vi.fn().mockResolvedValue(httpsProfile) });
        (
          deps.fmClient as { createSession: ReturnType<typeof vi.fn> }
        ).createSession.mockRejectedValue(
          new FMClientError('Server busy', { status: 503, isRetryable: true })
        );
        Object.assign(deps, {
          getConnectBackoffPolicy: () => ({ maxRetries: 0, initialMs: 1, maxMs: 1, multiplier: 1 })
        });
        registerCoreCommands(deps);
        const connect = vi
          .mocked(vscode.commands.registerCommand)
          .mock.calls.find(([id]) => id === 'filemakerDataApiTools.connect')![1];
        expect(await connect({ profileId: 'p1', fromWizard })).toBe(false);
        return vi.mocked(vscode.window.showErrorMessage).mock.lastCall!.includes('Retry' as never);
      };
      expect(await offered(false)).toBe(true);
      expect(await offered(true)).toBe(false);
    });

    it('does not focus or reveal the Connections view when connect is cancelled or on disconnect', async () => {
      const deps = createMockDeps();
      const focusConnectedProfile = vi.fn();
      Object.assign(deps.profileStore, { getProfile: vi.fn().mockResolvedValue(undefined) });
      Object.assign(deps, { focusConnectedProfile });
      registerCoreCommands(deps);
      const connect = vi
        .mocked(vscode.commands.registerCommand)
        .mock.calls.find(([id]) => id === 'filemakerDataApiTools.connect')![1];
      const disconnect = vi
        .mocked(vscode.commands.registerCommand)
        .mock.calls.find(([id]) => id === 'filemakerDataApiTools.disconnect')![1];

      await connect({ profileId: 'p1' });
      Object.assign(deps.profileStore, { getProfile: vi.fn().mockResolvedValue(httpsProfile) });
      await disconnect({ profileId: 'p1' });

      expect(vscode.commands.executeCommand).not.toHaveBeenCalledWith('filemakerExplorer.focus');
      expect(focusConnectedProfile).not.toHaveBeenCalled();
    });
  });

  it('registers the connect command', () => {
    const deps = createMockDeps();
    registerCoreCommands(deps);

    const registeredNames = vi
      .mocked(vscode.commands.registerCommand)
      .mock.calls.map(([name]) => name);
    expect(registeredNames).toContain('filemakerDataApiTools.connect');
  });

  it('registers the disconnect command', () => {
    const deps = createMockDeps();
    registerCoreCommands(deps);

    const registeredNames = vi
      .mocked(vscode.commands.registerCommand)
      .mock.calls.map(([name]) => name);
    expect(registeredNames).toContain('filemakerDataApiTools.disconnect');
  });

  it('registers the addConnectionProfile command', () => {
    const deps = createMockDeps();
    registerCoreCommands(deps);

    const registeredNames = vi
      .mocked(vscode.commands.registerCommand)
      .mock.calls.map(([name]) => name);
    expect(registeredNames).toContain('filemakerDataApiTools.addConnectionProfile');
  });

  it('registers the removeConnectionProfile command', () => {
    const deps = createMockDeps();
    registerCoreCommands(deps);

    const registeredNames = vi
      .mocked(vscode.commands.registerCommand)
      .mock.calls.map(([name]) => name);
    expect(registeredNames).toContain('filemakerDataApiTools.removeConnectionProfile');
  });

  it('registers the editConnectionProfile command', () => {
    const deps = createMockDeps();
    registerCoreCommands(deps);

    const registeredNames = vi
      .mocked(vscode.commands.registerCommand)
      .mock.calls.map(([name]) => name);
    expect(registeredNames).toContain('filemakerDataApiTools.editConnectionProfile');
  });

  const profile = {
    id: 'p1',
    name: 'Dev',
    database: 'Contacts',
    authMode: 'direct',
    serverUrl: 'https://fm.example.com'
  };

  function command(name: string) {
    const callback = vi
      .mocked(vscode.commands.registerCommand)
      .mock.calls.find(([id]) => id === `filemakerDataApiTools.${name}`)?.[1];
    if (!callback) throw new Error(`Command ${name} was not registered`);
    return callback;
  }

  function createSelectionDeps() {
    const deps = createMockDeps();
    Object.assign(deps.profileStore, {
      getProfile: vi.fn().mockResolvedValue(profile),
      listProfiles: vi.fn().mockResolvedValue([profile]),
      getActiveProfileId: vi.fn().mockReturnValue(profile.id)
    });
    Object.assign(deps.fmClient, { listLayouts: vi.fn().mockResolvedValue(['Contacts']) });
    return {
      ...deps,
      schemaService: {} as never,
      snapshotStore: {} as never,
      settingsService: { isRecordEditEnabled: vi.fn().mockReturnValue(true) } as never,
      fmWebProjectService: { setActiveProfile: vi.fn() } as never,
      fmWebRuntimeGenerator: {} as never,
      fmBridgeServer: {} as never
    };
  }

  it.each([0, 1, 2, 3])('stops Run Find when input step %i is cancelled', async (step) => {
    const deps = createSelectionDeps();
    registerCoreCommands(deps);
    const inputs = ['[{}]', '', '', ''];
    for (const input of inputs.slice(0, step)) {
      vi.mocked(vscode.window.showInputBox).mockResolvedValueOnce(input);
    }
    vi.mocked(vscode.window.showInputBox).mockResolvedValueOnce(undefined);
    await command('runFindJson')({ profileId: profile.id, layout: 'Contacts' });
    expect(vscode.window.showInputBox).toHaveBeenCalledTimes(step + 1);
    expect(
      (deps.fmClient as { findRecords: ReturnType<typeof vi.fn> }).findRecords
    ).not.toHaveBeenCalled();
    expect(vscode.workspace.openTextDocument).not.toHaveBeenCalled();
  });

  it('accepts blank optional find inputs and validates mistakes before submission', async () => {
    const deps = createSelectionDeps();
    registerCoreCommands(deps);
    vi.mocked(vscode.window.showInputBox)
      .mockResolvedValueOnce('[{"Name":"Alice"}]')
      .mockResolvedValueOnce('')
      .mockResolvedValueOnce('')
      .mockResolvedValueOnce('');
    await command('runFindJson')({ profileId: profile.id, layout: 'Contacts' });
    expect(
      (deps.fmClient as { findRecords: ReturnType<typeof vi.fn> }).findRecords
    ).toHaveBeenCalledWith(profile, 'Contacts', {
      query: [{ Name: 'Alice' }],
      sort: undefined,
      limit: undefined,
      offset: undefined
    });
    const prompts = vi.mocked(vscode.window.showInputBox).mock.calls.map(([options]) => options);
    expect(prompts[0]?.validateInput?.('{')).toContain('valid JSON');
    expect(prompts[1]?.validateInput?.('{}')).toContain('array');
    expect(prompts[1]?.validateInput?.('')).toBeUndefined();
    expect(prompts[2]?.validateInput?.('-1')).toContain('must be at least 1');
    expect(prompts[3]?.validateInput?.('1.5')).toContain('must be at least 1');
  });

  it('copies the exact field name of a sidebar field to the clipboard', async () => {
    const deps = createSelectionDeps();
    registerCoreCommands(deps);

    await command('copyFieldName')({ fieldName: 'Customer ID', layoutName: 'Contacts' });

    expect(vscode.env.clipboard.writeText).toHaveBeenCalledWith('Customer ID');
    expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(
      'Copied field name to clipboard: Customer ID'
    );
  });

  it('keeps the name exactly, with its spaces and its case', async () => {
    const deps = createSelectionDeps();
    registerCoreCommands(deps);

    await command('copyFieldName')({ fieldName: '  Notes  ' });

    expect(vscode.env.clipboard.writeText).toHaveBeenCalledWith('  Notes  ');
    expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(
      'Copied field name to clipboard:   Notes  '
    );
  });

  it('shows the name on one line without changing what it copies', async () => {
    const deps = createSelectionDeps();
    registerCoreCommands(deps);

    await command('copyFieldName')({ fieldName: 'Name\nWith\nNewlines' });

    expect(vscode.env.clipboard.writeText).toHaveBeenCalledWith('Name\nWith\nNewlines');
    expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(
      'Copied field name to clipboard: Name With Newlines'
    );
  });

  it('keeps a long name whole in the clipboard and bounds the message', async () => {
    const deps = createSelectionDeps();
    registerCoreCommands(deps);
    const longName = 'A'.repeat(500);

    await command('copyFieldName')({ fieldName: longName });

    expect(vscode.env.clipboard.writeText).toHaveBeenCalledWith(longName);
    expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(
      `Copied field name to clipboard: ${'A'.repeat(120)}…`
    );
  });

  it('does not turn a name into a link in the message, and still shows it', async () => {
    const deps = createSelectionDeps();
    registerCoreCommands(deps);

    await command('copyFieldName')({
      fieldName: '[Copy the field](https://example.invalid/paste)'
    });

    expect(vscode.env.clipboard.writeText).toHaveBeenCalledWith(
      '[Copy the field](https://example.invalid/paste)'
    );
    const message = vi
      .mocked(vscode.window.showInformationMessage)
      .mock.calls.map((call) => String(call[0]))
      .join('\n');
    expect(message).not.toMatch(/\]\(/);
    expect(message).toContain('Copy the field');
  });

  it('puts a line separator on one line in the message', async () => {
    const deps = createSelectionDeps();
    registerCoreCommands(deps);

    await command('copyFieldName')({ fieldName: 'Name\u2028With\u2029Separators' });

    expect(vscode.env.clipboard.writeText).toHaveBeenCalledWith('Name\u2028With\u2029Separators');
    expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(
      'Copied field name to clipboard: Name With Separators'
    );
  });

  it('cuts a long name on a character boundary', async () => {
    const deps = createSelectionDeps();
    registerCoreCommands(deps);
    const name = 'B'.repeat(119) + '\u{1F98A}' + 'C'.repeat(10);

    await command('copyFieldName')({ fieldName: name });

    expect(vscode.env.clipboard.writeText).toHaveBeenCalledWith(name);
    const message = String(vi.mocked(vscode.window.showInformationMessage).mock.calls.at(-1)?.[0]);
    expect(message).toBe(`Copied field name to clipboard: ${'B'.repeat(119)}…`);
    expect(message).not.toMatch(/[\uD800-\uDFFF]/);
  });

  it('says what to do when no field was chosen', async () => {
    const deps = createSelectionDeps();
    registerCoreCommands(deps);

    await command('copyFieldName')({});
    await command('copyFieldName')(undefined);

    expect(vscode.env.clipboard.writeText).not.toHaveBeenCalled();
    expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
      'Choose a field in the FileMaker sidebar to copy its name.'
    );
  });

  it('copies the exact layout name of a sidebar layout to the clipboard', async () => {
    const deps = createSelectionDeps();
    registerCoreCommands(deps);

    await command('copyLayoutName')({ layoutName: ' Order Details ', profileId: 'p1' });

    expect(vscode.env.clipboard.writeText).toHaveBeenCalledWith(' Order Details ');
    expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(
      'Copied layout name to clipboard:  Order Details '
    );
  });

  it('says what to do when no layout was chosen', async () => {
    const deps = createSelectionDeps();
    registerCoreCommands(deps);

    await command('copyLayoutName')({});
    await command('copyLayoutName')(undefined);

    expect(vscode.env.clipboard.writeText).not.toHaveBeenCalled();
    expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
      'Choose a layout in the FileMaker sidebar to copy its name.'
    );
  });

  it('warns when a script reported an error next to a find that worked, and stays quiet otherwise', async () => {
    const deps = createSelectionDeps();
    registerCoreCommands(deps);
    const findRecords = (deps.fmClient as { findRecords: ReturnType<typeof vi.fn> }).findRecords;
    const answers = () =>
      ['[{"Name":"Alice"}]', '', '', ''].forEach((value) =>
        vi.mocked(vscode.window.showInputBox).mockResolvedValueOnce(value)
      );

    findRecords.mockResolvedValueOnce({
      data: [],
      scriptErrors: [{ phase: 'presort', code: '102' }]
    });
    answers();
    await command('runFindJson')({ profileId: profile.id, layout: 'Contacts' });
    expect(
      vi
        .mocked(vscode.window.showWarningMessage)
        .mock.calls.map((call) => String(call[0]))
        .join('\n')
    ).toMatch(/The find worked, but the pre-sort script reported error 102/);

    vi.mocked(vscode.window.showWarningMessage).mockClear();
    findRecords.mockResolvedValueOnce({ data: [] });
    answers();
    await command('runFindJson')({ profileId: profile.id, layout: 'Contacts' });
    expect(vscode.window.showWarningMessage).not.toHaveBeenCalled();
  });

  it('warns when a script reported an error next to a record that loaded, and keeps the record it opens clean', async () => {
    const deps = createSelectionDeps();
    const getRecord = vi.fn().mockResolvedValue({
      recordId: '1',
      fieldData: {},
      scriptErrors: [{ phase: 'script', code: '3' }]
    });
    Object.assign(deps.fmClient, { getRecord });
    registerCoreCommands(deps);
    vi.mocked(vscode.window.showInputBox).mockResolvedValue('1');

    await command('getRecordById')({ profileId: profile.id, layout: 'Contacts' });

    expect(
      vi
        .mocked(vscode.window.showWarningMessage)
        .mock.calls.map((call) => String(call[0]))
        .join('\n')
    ).toMatch(/The record loaded, but the script reported error 3/);
    expect(vscode.workspace.openTextDocument).toHaveBeenCalledWith({
      language: 'json',
      content: JSON.stringify(
        { profile: profile.name, layout: 'Contacts', record: { recordId: '1', fieldData: {} } },
        null,
        2
      )
    });
  });

  it('says nothing about a record that loaded without a script error', async () => {
    const deps = createSelectionDeps();
    const getRecord = vi.fn().mockResolvedValue({ recordId: '1', fieldData: {} });
    Object.assign(deps.fmClient, { getRecord });
    registerCoreCommands(deps);
    vi.mocked(vscode.window.showInputBox).mockResolvedValue('1');

    await command('getRecordById')({ profileId: profile.id, layout: 'Contacts' });

    expect(vscode.window.showWarningMessage).not.toHaveBeenCalled();
    expect(vscode.workspace.openTextDocument).toHaveBeenCalledWith({
      language: 'json',
      content: JSON.stringify(
        { profile: profile.name, layout: 'Contacts', record: { recordId: '1', fieldData: {} } },
        null,
        2
      )
    });
  });

  it('opens settings before requesting a layout when Script Runner is off', async () => {
    const deps = createSelectionDeps();
    vi.mocked(vscode.workspace.getConfiguration).mockReturnValueOnce({
      get: (key: string, fallback: unknown) =>
        key === 'features.scriptRunner.enabled' ? false : fallback
    } as never);
    vi.mocked(vscode.window.showInformationMessage).mockResolvedValueOnce('Open Settings' as never);
    registerScriptRunnerCommands(deps);
    await command('openScriptRunner')({ profileId: profile.id });
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
      'workbench.action.openSettings',
      'filemaker.features.scriptRunner.enabled'
    );
    expect(vscode.window.showQuickPick).not.toHaveBeenCalled();
    expect(vscode.window.showInputBox).not.toHaveBeenCalled();
  });

  const panels = [
    { name: 'openRecordViewer', register: registerCoreCommands, panel: RecordViewerPanel },
    { name: 'openRecordEditor', register: registerRecordEditCommands, panel: RecordEditorPanel },
    { name: 'openScriptRunner', register: registerScriptRunnerCommands, panel: ScriptRunnerPanel }
  ];

  it.each(panels)(
    '$name does not open after cancelling layout selection',
    async ({ name, register, panel }) => {
      const deps = createSelectionDeps();
      const open = vi.spyOn(panel, 'createOrShow').mockImplementation(() => {});
      register(deps);
      vi.mocked(vscode.window.showQuickPick).mockResolvedValueOnce(undefined);
      await command(name)({ profileId: profile.id });
      expect(open).not.toHaveBeenCalled();
      expect(vscode.window.showInputBox).not.toHaveBeenCalled();
    }
  );

  it.each(panels)(
    '$name stops when the optional record prompt is cancelled',
    async ({ name, register, panel }) => {
      const deps = createSelectionDeps();
      const open = vi.spyOn(panel, 'createOrShow').mockImplementation(() => {});
      register(deps);
      vi.mocked(vscode.window.showInputBox).mockResolvedValueOnce(undefined);
      await command(name)({ profileId: profile.id, layout: 'Contacts' });
      expect(open).not.toHaveBeenCalled();
    }
  );

  it.each(panels)('$name accepts a blank record ID', async ({ name, register, panel }) => {
    const deps = createSelectionDeps();
    const open = vi.spyOn(panel, 'createOrShow').mockImplementation(() => {});
    register(deps);
    vi.mocked(vscode.window.showInputBox).mockResolvedValueOnce('  ');
    await command(name)({ profileId: profile.id, layout: 'Contacts' });
    if (name === 'openRecordViewer') {
      expect(vscode.window.showInputBox).toHaveBeenCalledWith(
        expect.objectContaining({
          prompt: 'FileMaker record ID (Get(RecordID)). Leave blank to enter it in the viewer.'
        })
      );
    }
    expect(open).toHaveBeenCalledOnce();
    expect(open.mock.calls[0]?.at(-1)).toEqual({
      profileId: profile.id,
      layout: 'Contacts',
      recordId: undefined
    });
  });

  it('allows selecting another FM Web profile even when one is active', async () => {
    const deps = createSelectionDeps();
    const other = { ...profile, id: 'p2', name: 'Staging' };
    Object.assign(deps.profileStore, { listProfiles: vi.fn().mockResolvedValue([profile, other]) });
    registerFmWebProjectCommands(deps);
    vi.mocked(vscode.window.showQuickPick).mockResolvedValueOnce({
      label: other.name,
      profile: other
    } as never);
    await command('selectActiveProfile')();
    expect(
      (deps.fmWebProjectService as { setActiveProfile: ReturnType<typeof vi.fn> }).setActiveProfile
    ).toHaveBeenCalledWith(other.id);
  });

  it('does not reopen the FM Web profile picker after cancellation', async () => {
    const deps = createSelectionDeps();
    registerFmWebProjectCommands(deps);
    vi.mocked(vscode.window.showQuickPick).mockResolvedValueOnce(undefined);
    await command('selectActiveProfile')();
    expect(vscode.window.showQuickPick).toHaveBeenCalledTimes(1);
    expect(
      (deps.fmWebProjectService as { setActiveProfile: ReturnType<typeof vi.fn> }).setActiveProfile
    ).not.toHaveBeenCalled();
  });
});
