import { assert, beforeEach, describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';

import { ConnectionWizardPanel } from '../../../src/webviews/connectionWizard';

/**
 * Behavioral guard for the post-save onboarding flow: after a profile is saved
 * the wizard must offer a native "Connect Now" toast and, when the user accepts,
 * dispatch FileMaker: Connect with the freshly-saved profile id. This is the
 * step that closes the gap between "saved" and "connected" for first-run users.
 */

interface CapturedPanel {
  open: (profile?: Record<string, unknown>) => void;
  fireMessage: (message: unknown) => Promise<void>;
  posted: unknown[];
  logger: { warn: ReturnType<typeof vi.fn> };
  secretStore: { setPassword: ReturnType<typeof vi.fn> };
  profileStore: {
    upsertProfile: ReturnType<typeof vi.fn>;
    listProfilesSync: ReturnType<typeof vi.fn>;
  };
}

function setupPanel(
  editingProfile?: Record<string, unknown>,
  afterSave?: { source: 'filemaker' | 'draft'; starter?: string }
): CapturedPanel {
  const posted: unknown[] = [];
  let messageHandler: ((message: unknown) => unknown) | undefined;

  const panel = {
    webview: {
      html: '',
      cspSource: 'vscode-resource:',
      asWebviewUri: (uri: unknown) => uri,
      postMessage: vi.fn((message: unknown) => {
        posted.push(message);
        return Promise.resolve(true);
      }),
      onDidReceiveMessage: (handler: (message: unknown) => unknown) => {
        messageHandler = handler;
        return { dispose: vi.fn() };
      }
    },
    onDidDispose: vi.fn(() => ({ dispose: vi.fn() })),
    reveal: vi.fn(),
    dispose: vi.fn()
  };

  // The panel tracks a single live instance in a static field; reset it so each
  // test gets a fresh panel (and a freshly registered message handler) instead
  // of the reuse/reveal branch in createOrShow.
  (ConnectionWizardPanel as unknown as { currentPanel: unknown }).currentPanel = undefined;

  vi.mocked(vscode.window.createWebviewPanel).mockReturnValue(
    panel as unknown as vscode.WebviewPanel
  );

  const context = {
    extensionUri: { fsPath: '/ext' },
    extension: { id: 'abd.fm' }
  } as unknown as vscode.ExtensionContext;

  const profileStore = {
    upsertProfile: vi.fn<
      (profile: { id: string; name: string; database: string }) => Promise<void>
    >(async () => undefined),
    listProfiles: vi.fn(async () => []),
    listProfilesSync: vi.fn(() => (editingProfile ? [editingProfile] : []))
  };
  const secretStore = {
    getPassword: vi.fn(async () => undefined),
    setPassword: vi.fn(async () => undefined),
    deleteProxyApiKey: vi.fn(async () => undefined),
    deletePassword: vi.fn(async () => undefined),
    setProxyApiKey: vi.fn(async () => undefined)
  };
  const fmClient = {};
  const logger = { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() };

  const open = (profile?: Record<string, unknown>) =>
    ConnectionWizardPanel.createOrShow(
      context,
      profileStore as never,
      secretStore as never,
      fmClient as never,
      logger as never,
      profile as never,
      { afterSave }
    );
  open(editingProfile);

  return {
    fireMessage: async (message: unknown) => {
      await messageHandler?.(message);
    },
    open,
    posted,
    logger,
    secretStore,
    profileStore
  };
}

const validSavePayload = {
  type: 'save',
  payload: {
    name: 'Production',
    authMode: 'direct',
    serverUrl: 'https://fm.example.com',
    database: 'MyDatabase',
    apiBasePath: '/fmi/data',
    apiVersionPath: 'vLatest',
    username: 'api_user',
    password: 'secret'
  }
};

describe('Connection wizard post-save connect offer', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    const readFile = vscode.workspace.fs.readFile as unknown as ReturnType<typeof vi.fn>;
    readFile.mockRejectedValue({ code: 'FileNotFound' });
  });

  it('resumes app creation only after credentials are saved', async () => {
    const panel = setupPanel(undefined, { source: 'filemaker' });
    let release!: () => void;
    panel.secretStore.setPassword.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        })
    );
    void panel.fireMessage(validSavePayload);
    await vi.waitFor(() => expect(panel.secretStore.setPassword).toHaveBeenCalled());
    expect(vscode.commands.executeCommand).not.toHaveBeenCalled();
    release();
    await vi.waitFor(() =>
      expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
        'filemakerDataApiTools.createFmWebApp',
        { source: 'filemaker', changeSource: true }
      )
    );
    expect(vscode.window.showInformationMessage).not.toHaveBeenCalled();
  });
  it('resumes the prompt path after the first connection is saved', async () => {
    const panel = setupPanel(undefined, { source: 'draft' });
    await panel.fireMessage(validSavePayload);
    await vi.waitFor(() =>
      expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
        'filemakerDataApiTools.createFmWebApp',
        { source: 'draft', changeSource: true }
      )
    );
  });
  it('keeps the starter the user chose when it resumes after the connection is saved', async () => {
    const panel = setupPanel(undefined, { source: 'filemaker', starter: 'feedback-request' });
    await panel.fireMessage(validSavePayload);
    await vi.waitFor(() =>
      expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
        'filemakerDataApiTools.createFmWebApp',
        { source: 'filemaker', changeSource: true, starter: 'feedback-request' }
      )
    );
  });
  it('does not resume app creation when credentials fail to save', async () => {
    const panel = setupPanel(undefined, { source: 'filemaker' });
    panel.secretStore.setPassword.mockRejectedValueOnce(new Error('Credential store unavailable'));
    await panel.fireMessage(validSavePayload);
    await vi.waitFor(() =>
      expect(panel.posted).toEqual(
        expect.arrayContaining([expect.objectContaining({ type: 'saveError' })])
      )
    );
    expect(vscode.commands.executeCommand).not.toHaveBeenCalled();
  });
  it.each([
    { afterSave: undefined, connecting: true, command: 'filemakerDataApiTools.connect' },
    {
      afterSave: { source: 'draft' as const },
      connecting: undefined,
      command: 'filemakerDataApiTools.createFmWebApp'
    }
  ])('says whether a connection follows a save ($command)', async (expected) => {
    const panel = setupPanel(undefined, expected.afterSave);
    await panel.fireMessage({ ...validSavePayload, connect: true });
    await vi.waitFor(() =>
      expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
        expected.command,
        expect.anything()
      )
    );
    const saved = panel.posted.find(
      (message) => (message as { type: string }).type === 'saveSuccess'
    ) as { connecting?: boolean };
    expect(saved.connecting).toBe(expected.connecting);
  });
  it('never replaces a connection that is opened while the new one is named', async () => {
    vi.mocked(vscode.window.showWarningMessage)
      .mockResolvedValueOnce('Add New Connection' as never)
      .mockResolvedValue('Save' as never);
    const { payload } = validSavePayload;
    const panel = setupPanel({ ...payload, id: 'first', password: undefined });
    const push = panel.posted.push.bind(panel.posted);
    panel.posted.push = (message) => {
      if ((message as { type: string }).type === 'nameChosen') {
        panel.open({ ...payload, id: 'other', name: 'Other', password: undefined });
      }
      return push(message);
    };
    await panel.fireMessage({
      type: 'save',
      connect: true,
      payload: { ...payload, database: 'Inventory' }
    });
    await new Promise((done) => setTimeout(done, 50));
    expect(panel.posted).toContainEqual({ type: 'nameChosen', name: 'Inventory' });
    for (const [saved] of panel.profileStore.upsertProfile.mock.calls) {
      expect(['first', 'other']).not.toContain(saved.id);
    }
  });
  it('gives a third server its own name too', async () => {
    vi.mocked(vscode.window.showWarningMessage)
      .mockResolvedValueOnce('Add New Connection' as never)
      .mockResolvedValue('Save' as never);
    const { payload } = validSavePayload;
    const second = { ...payload, id: 'second', name: `${payload.database} on second.example.com` };
    const panel = setupPanel({ ...second, password: undefined });
    panel.profileStore.listProfilesSync.mockReturnValue([
      { ...payload, id: 'first', name: payload.database },
      second
    ]);
    await panel.fireMessage({
      type: 'save',
      connect: true,
      payload: { ...payload, name: second.name, serverUrl: 'https://third.example.com' }
    });
    await vi.waitFor(() =>
      expect(panel.posted).toContainEqual({
        type: 'nameChosen',
        name: `${payload.database} on third.example.com`
      })
    );
  });
  it.each([
    ['Add New Connection', 1, { database: 'Inventory' }, 'Inventory'],
    ['Add New Connection', 1, { serverUrl: 'https://second.example.com' }, undefined],
    [
      'Add New Connection',
      1,
      { serverUrl: 'https://second.example.com' },
      'MyDatabase on second.example.com',
      'MyDatabase'
    ],
    [
      'Add New Connection',
      1,
      { serverUrl: 'second.example.com:8443' },
      'MyDatabase on second.example.com:8443',
      'MyDatabase'
    ],
    [undefined, 0, { database: 'Inventory' }, undefined]
  ])(
    'keeps the first connection when another is chosen (%s, %i)',
    async (choice, saves, change, name, before = 'Production') => {
      vi.mocked(vscode.window.showWarningMessage)
        .mockResolvedValueOnce(choice as never)
        .mockResolvedValue('Save' as never);
      const payload = { ...validSavePayload.payload, name: before };
      const panel = setupPanel({ ...payload, id: 'first', password: undefined });
      await panel.fireMessage({
        type: 'save',
        connect: true,
        payload: { ...payload, ...change }
      });
      await vi.waitFor(() =>
        expect(panel.posted).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ type: saves ? 'saveSuccess' : 'saveError' })
          ])
        )
      );
      expect(panel.profileStore.upsertProfile).toHaveBeenCalledTimes(saves);
      if (!saves) return;
      const saved = panel.profileStore.upsertProfile.mock.calls[0]![0];
      const shown = name ?? payload.database;
      const server =
        'serverUrl' in change ? change.serverUrl!.replace(/^(?!https:)/, 'https://') : '';
      expect(saved).toMatchObject({
        ...change,
        ...(server ? { serverUrl: server } : {}),
        name: shown
      });
      // The page takes the new name over, so the next save keeps it.
      expect(panel.posted).toContainEqual({ type: 'nameChosen', name: shown });
      expect(saved.id).not.toBe('first');
    }
  );

  it('offers Connect Now after a successful save', async () => {
    vi.mocked(vscode.window.showInformationMessage).mockResolvedValue(undefined as never);

    const panel = setupPanel();
    await panel.fireMessage(validSavePayload);
    await new Promise((resolve) => setImmediate(resolve));

    expect(vscode.window.showInformationMessage).toHaveBeenCalledTimes(1);
    const call = vi.mocked(vscode.window.showInformationMessage).mock.calls[0];
    assert.isDefined(call);
    const [prompt, action] = call;
    expect(prompt).toContain('Connect now');
    expect(action).toBe('Connect Now');
  });

  it('dispatches FileMaker: Connect with the saved profile id when accepted', async () => {
    vi.mocked(vscode.window.showInformationMessage).mockResolvedValue('Connect Now' as never);

    const panel = setupPanel();
    await panel.fireMessage(validSavePayload);
    // Let the fire-and-forget offerConnect promise settle.
    await new Promise((resolve) => setImmediate(resolve));

    expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
      'filemakerDataApiTools.connect',
      expect.objectContaining({ profileId: expect.any(String) })
    );
  });

  it('does not connect when the user dismisses the toast', async () => {
    vi.mocked(vscode.window.showInformationMessage).mockResolvedValue(undefined as never);

    const panel = setupPanel();
    await panel.fireMessage(validSavePayload);
    await new Promise((resolve) => setImmediate(resolve));

    expect(vscode.commands.executeCommand).not.toHaveBeenCalledWith(
      'filemakerDataApiTools.connect',
      expect.anything()
    );
  });
});

describe('Connection wizard profile templates', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('loads a valid workspace template into the add-profile wizard', async () => {
    const readFile = vscode.workspace.fs.readFile as unknown as ReturnType<typeof vi.fn>;
    readFile.mockResolvedValue(
      Buffer.from(
        JSON.stringify({
          name: 'Team Dev',
          authMode: 'direct',
          serverUrl: 'https://fm-dev.example.com',
          database: 'TeamApp',
          apiBasePath: '/fmi/data',
          apiVersionPath: 'vLatest',
          username: 'developer',
          locked: true
        })
      )
    );

    const panel = setupPanel();
    await panel.fireMessage({ type: 'ready' });
    await new Promise((resolve) => setImmediate(resolve));

    const loadTemplate = panel.posted.find(
      (message) => (message as { type?: string }).type === 'loadTemplate'
    ) as { payload?: Record<string, unknown> } | undefined;
    expect(loadTemplate?.payload).toMatchObject({
      template: {
        serverUrl: 'https://fm-dev.example.com',
        database: 'TeamApp',
        username: 'developer',
        locked: true
      },
      // The server address is never locked: workspace content must not stop the user changing it.
      lockedFields: ['database', 'apiBasePath', 'apiVersionPath'],
      hosts: ['https://fm-dev.example.com']
    });
  });

  it('loads unlocked templates without locking fields', async () => {
    const readFile = vscode.workspace.fs.readFile as unknown as ReturnType<typeof vi.fn>;
    readFile.mockResolvedValue(
      Buffer.from(
        JSON.stringify({
          name: 'Team Dev',
          authMode: 'direct',
          serverUrl: 'https://fm-dev.example.com',
          database: 'TeamApp',
          locked: false
        })
      )
    );

    const panel = setupPanel();
    await panel.fireMessage({ type: 'ready' });
    await new Promise((resolve) => setImmediate(resolve));

    const loadTemplate = panel.posted.find(
      (message) => (message as { type?: string }).type === 'loadTemplate'
    ) as { payload?: Record<string, unknown> } | undefined;
    expect(loadTemplate?.payload).toMatchObject({
      template: {
        serverUrl: 'https://fm-dev.example.com',
        database: 'TeamApp',
        locked: false
      },
      lockedFields: []
    });
  });

  it('rejects credential-bearing templates without posting secret values', async () => {
    const readFile = vscode.workspace.fs.readFile as unknown as ReturnType<typeof vi.fn>;
    readFile.mockResolvedValue(
      Buffer.from(
        JSON.stringify({
          serverUrl: 'https://fm-dev.example.com',
          database: 'TeamApp',
          password: 'super-secret'
        })
      )
    );

    const panel = setupPanel();
    await panel.fireMessage({ type: 'ready' });
    await new Promise((resolve) => setImmediate(resolve));

    const warning = panel.posted.find(
      (message) => (message as { type?: string }).type === 'templateWarning'
    ) as { message?: string } | undefined;
    expect(warning?.message).toContain('credential fields');
    expect(JSON.stringify(panel.posted)).not.toContain('super-secret');
    expect(panel.logger.warn).toHaveBeenCalledWith(
      'Profile template ignored.',
      expect.objectContaining({
        message: expect.not.stringContaining('super-secret')
      })
    );
  });

  it('does not apply workspace templates while editing an existing profile', async () => {
    const readFile = vscode.workspace.fs.readFile as unknown as ReturnType<typeof vi.fn>;
    readFile.mockResolvedValue(
      Buffer.from(
        JSON.stringify({
          serverUrl: 'https://template.example.com',
          database: 'TemplateDB'
        })
      )
    );

    const panel = setupPanel({
      id: 'existing',
      name: 'Existing',
      authMode: 'direct',
      serverUrl: 'https://saved.example.com',
      database: 'SavedDB',
      username: 'saved'
    });
    await panel.fireMessage({ type: 'ready' });
    await new Promise((resolve) => setImmediate(resolve));

    expect(readFile).not.toHaveBeenCalled();
    expect(panel.posted).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'loadProfile',
          payload: expect.objectContaining({
            serverUrl: 'https://saved.example.com',
            database: 'SavedDB'
          })
        })
      ])
    );
    expect(panel.posted).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ type: 'loadTemplate' })])
    );
  });
});
