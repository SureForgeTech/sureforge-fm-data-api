import { createHash } from 'crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';

import { setRuntimeVersion } from '../../../src/about/runtimeVersion';
import * as csp from '../../../src/webviews/common/csp';
import { ConnectionWizardPanel } from '../../../src/webviews/connectionWizard';
import {
  allProfileSecretIds,
  credentialBinding,
  profileSecretId
} from '../../../src/utils/credentialBinding';
import type { ConnectionProfile } from '../../../src/types/fm';
import type { ConnectionWizardOptions } from '../../../src/webviews/connectionWizard/types';

const profile = {
  id: 'p1',
  name: 'Production',
  authMode: 'direct' as const,
  serverUrl: 'https://fm.example.com',
  database: 'Sales',
  apiBasePath: '/fmi/data',
  apiVersionPath: 'vLatest',
  username: 'alice'
};
const form = { ...profile, password: ' typed password ' };
const secondProfile = {
  ...profile,
  id: 'p2',
  name: 'Second',
  serverUrl: 'https://second.example.com'
};

function makePanel(events: string[]) {
  const posted: Array<Record<string, unknown>> = [];
  let disposed = false;
  const webview = {
    html: '',
    cspSource: 'https://wizard.invalid',
    asWebviewUri: (uri: { fsPath: string }) => `https://wizard.invalid${uri.fsPath}`,
    onDidReceiveMessage: vi.fn<(handler: (message: unknown) => void) => void>(),
    postMessage: vi.fn(async (message: Record<string, unknown>) => {
      if (disposed) throw new Error('Panel is disposed');
      posted.push(message);
      events.push(String(message.type));
      return true;
    })
  };
  const onDidDispose = vi.fn<(handler: () => void) => void>();
  vi.mocked(vscode.window.createWebviewPanel).mockReturnValue({
    webview,
    onDidDispose,
    reveal: vi.fn(),
    set title(_title: string) {
      if (disposed) throw new Error('Panel is disposed');
    }
  } as never);
  // Drain the host's fire-and-forget work without a timer or socket.
  const fire = async (message: unknown) => {
    webview.onDidReceiveMessage.mock.calls[0]?.[0](message);
    await new Promise<void>((resolve) => setImmediate(resolve));
  };
  const close = () => {
    disposed = true;
    onDidDispose.mock.calls[0]?.[0]();
  };
  return { posted, webview, fire, close };
}

function setup(editing: ConnectionProfile = profile) {
  const events: string[] = [];
  const record = (event: string) =>
    vi.fn<(...args: unknown[]) => Promise<void>>(async () => {
      events.push(event);
    });
  const panel = makePanel(events);
  (ConnectionWizardPanel as unknown as { currentPanel: unknown }).currentPanel = undefined;
  const secrets = {
    getPassword: vi.fn(async () => 'saved password'),
    getProxyApiKey: vi.fn(async () => 'saved key'),
    setPassword: record('setPassword'),
    setProxyApiKey: record('setProxyApiKey'),
    deletePassword: record('deletePassword'),
    deleteProxyApiKey: record('deleteProxyApiKey'),
    deleteSessionToken: record('deleteSessionToken'),
    clearProfileSecretsForRetarget: record('clearProfileSecretsForRetarget')
  };
  const client = {
    clearAuthPause: record('clearAuthPause'),
    invalidateProfileCache: record('invalidateProfileCache'),
    getProductInfo: vi.fn(async () => {
      events.push('product');
      return { name: 'FileMaker Server', version: '21' };
    }),
    listHostedDatabases: vi.fn(async () => {
      events.push('databases');
      return ['Sales'];
    }),
    createSession: record('createSession'),
    listLayouts: vi.fn(async () => {
      events.push('listLayouts');
      return ['Contacts'];
    }),
    listScripts: vi.fn(async () => {
      events.push('listScripts');
      return ['AfterSave'];
    }),
    deleteSession: record('deleteSession'),
    forgetProfile: record('forgetProfile')
  };
  Object.assign(client, { createIsolatedClient: vi.fn(() => client) });
  const stored = new Map<string, ConnectionProfile>([
    [editing.id, editing],
    [secondProfile.id, secondProfile]
  ]);
  const upsert = vi.fn(async (saved: ConnectionProfile) => {
    events.push('upsert');
    stored.set(saved.id, saved);
  });
  const logger = { warn: vi.fn() };
  const show = (target?: ConnectionProfile, options?: ConnectionWizardOptions) =>
    ConnectionWizardPanel.createOrShow(
      { extensionUri: vscode.Uri.file('/ext') } as never,
      {
        upsertProfile: upsert,
        listProfiles: vi.fn(async () => []),
        listProfilesSync: () => [...stored.values()]
      } as never,
      secrets as never,
      client as never,
      logger as never,
      target,
      options
    );
  show(editing);
  const reopen = (target: ConnectionProfile) => {
    const next = makePanel(events);
    show(target);
    return next;
  };
  return { ...panel, events, secrets, client, upsert, stored, logger, show, reopen };
}

describe('connection wizard extraction characterization', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders the HTML with the shared stylesheet, CSP, resource paths and footer', () => {
    const nonce = vi.spyOn(csp, 'createNonce').mockReturnValue('characterization-nonce');
    setRuntimeVersion('1.6.0');
    try {
      const { webview } = setup();
      // Includes the shared stylesheet link with a fixed nonce, version and resource root.
      expect(createHash('sha256').update(webview.html).digest('hex')).toBe(
        'f33d02d034bdaa5096fc44b0fe5a6c80a4e8c4af9f2f7f1fbfc8cbb0a735a571'
      );
    } finally {
      nonce.mockRestore();
    }
  });

  it('clears a moved pin and old credentials before saving the new destination', async () => {
    const h = setup({ ...profile, pinnedCertSha256: 'a'.repeat(64) } as typeof profile);
    await h.fire({ type: 'ready' });
    h.events.length = 0;
    await h.fire({ type: 'save', payload: { ...form, serverUrl: 'https://other.example.com' } });
    expect(h.events).toEqual([
      'certificateState',
      'certificateNotice',
      'deleteSession',
      'clearProfileSecretsForRetarget',
      'upsert',
      'clearAuthPause',
      'invalidateProfileCache',
      'setPassword',
      'saveSuccess'
    ]);
    expect(h.upsert).toHaveBeenCalledWith(
      expect.not.objectContaining({ pinnedCertSha256: expect.anything() })
    );
    expect(h.client.deleteSession).toHaveBeenCalledWith(
      expect.objectContaining({ serverUrl: profile.serverUrl }),
      { signal: expect.any(AbortSignal) }
    );
    const retargeted = h.upsert.mock.calls[0]?.[0] as ConnectionProfile;
    expect(h.secrets.setPassword).toHaveBeenCalledWith(
      profileSecretId(retargeted),
      ' typed password ',
      credentialBinding(retargeted)
    );
  });

  it('saves a retargeted profile even when logout fails', async () => {
    const h = setup(profile);
    h.client.deleteSession.mockRejectedValueOnce(new Error('The old server is unavailable.'));
    await h.fire({ type: 'save', payload: { ...form, database: 'New Database' } });
    expect(h.client.deleteSession).toHaveBeenCalledWith(profile, {
      signal: expect.any(AbortSignal)
    });
    expect(h.posted).toContainEqual(expect.objectContaining({ type: 'saveSuccess' }));
  });

  it('continues retargeting after the old logout reaches its deadline', async () => {
    const h = setup(profile);
    const controller = new AbortController();
    const deadline = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(controller.signal);
    try {
      h.client.deleteSession.mockImplementationOnce(() => new Promise(() => {}));
      await h.fire({ type: 'save', payload: { ...form, database: 'New Database' } });
      expect(h.client.deleteSession).toHaveBeenCalled();
      expect(h.upsert).not.toHaveBeenCalled();
      controller.abort();
      await vi.waitFor(() =>
        expect(h.posted).toContainEqual(expect.objectContaining({ type: 'saveSuccess' }))
      );
    } finally {
      deadline.mockRestore();
    }
  });

  it('reconciles the same profile reopened while its old session is signing out', async () => {
    const h = setup();
    const serverUrl = 'https://other.example.com';
    let finishLogout!: () => void;
    h.client.deleteSession.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finishLogout = resolve;
      })
    );
    await h.fire({ type: 'save', payload: { ...form, serverUrl } });
    expect(h.client.deleteSession).toHaveBeenCalledOnce();
    expect(h.upsert).not.toHaveBeenCalled();

    h.show({ ...profile });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(h.posted).toContainEqual(
      expect.objectContaining({
        type: 'loadProfile',
        targetVersion: 1,
        payload: profile,
        saving: true
      })
    );
    await h.fire({ type: 'save', payload: { ...profile, password: '' } });
    expect(h.upsert).not.toHaveBeenCalled();

    finishLogout();
    await new Promise<void>((resolve) => setImmediate(resolve));
    const saved = h.upsert.mock.calls[0]?.[0] as ConnectionProfile;
    expect(saved).toMatchObject({ id: profile.id, serverUrl });
    expect(h.secrets.setPassword).toHaveBeenCalledWith(
      profileSecretId(saved),
      form.password,
      credentialBinding(saved)
    );
    expect(h.secrets.getPassword).toHaveBeenLastCalledWith(profileSecretId(saved));
    expect(h.posted.filter(({ type }) => type === 'loadProfile').at(-1)).toMatchObject({
      targetVersion: 1,
      payload: saved,
      hasPassword: true,
      refreshAfterSave: true
    });

    await h.fire({ type: 'save', payload: { ...profile, password: '' } });
    expect(h.upsert).toHaveBeenCalledTimes(1);
    expect(h.posted.at(-1)).toMatchObject({
      type: 'saveError',
      message: expect.stringContaining('Enter the password again')
    });

    await h.fire({
      type: 'save',
      payload: { ...profile, serverUrl, name: 'Updated', password: '' }
    });
    expect(h.upsert).toHaveBeenCalledTimes(2);
    const updated = h.upsert.mock.calls[1]?.[0] as ConnectionProfile;
    expect(profileSecretId(updated)).toBe(profileSecretId(saved));
    expect(allProfileSecretIds(updated)).toEqual([profileSecretId(saved), profile.id]);
    expect(h.secrets.setPassword).toHaveBeenCalledOnce();
  });

  it('refuses a stale name-only save after closing and reopening a connection during a retarget', async () => {
    const h = setup();
    const serverUrl = 'https://other.example.com';
    let finishLogout!: () => void;
    h.client.deleteSession.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finishLogout = resolve;
      })
    );
    await h.fire({ type: 'save', payload: { ...form, serverUrl } });
    expect(h.client.deleteSession).toHaveBeenCalledOnce();
    expect(h.upsert).not.toHaveBeenCalled();

    h.close();
    const reopened = h.reopen({ ...profile });
    await reopened.fire({ type: 'ready' });
    expect(reopened.posted).toContainEqual(
      expect.objectContaining({ type: 'loadProfile', payload: profile })
    );

    finishLogout();
    await new Promise<void>((resolve) => setImmediate(resolve));
    const saved = h.stored.get(profile.id)!;
    expect(saved.serverUrl).toBe(serverUrl);
    const secretId = profileSecretId(saved);
    expect(secretId).not.toBe(profile.id);
    expect(h.secrets.setPassword).toHaveBeenCalledExactlyOnceWith(
      secretId,
      form.password,
      credentialBinding(saved)
    );

    await reopened.fire({ type: 'save', payload: { ...profile, name: 'Renamed', password: '' } });
    expect(h.upsert).toHaveBeenCalledOnce();
    expect(h.stored.get(profile.id)).toMatchObject({ serverUrl, retiredCredentialScopes: [''] });
    expect(profileSecretId(h.stored.get(profile.id)!)).toBe(secretId);
    expect(reopened.posted.filter(({ type }) => type === 'loadProfile').at(-1)).toMatchObject({
      payload: saved,
      saving: false,
      saveError: expect.stringContaining('changed since the form was opened')
    });
    expect(h.secrets.deleteProxyApiKey).not.toHaveBeenCalled();
  });

  it.each([
    ['the account changed', { ...profile, username: 'bob' }],
    [
      'the credential scope changed',
      { ...profile, credentialScope: '11111111-1111-4111-8111-111111111111' }
    ],
    ['the retired scopes changed', { ...profile, retiredCredentialScopes: [''] }],
    ['the profile was removed', undefined]
  ])('refuses a stale save when %s', async (_change, saved) => {
    const h = setup();
    if (saved) h.stored.set(profile.id, saved);
    else h.stored.delete(profile.id);

    await h.fire({ type: 'save', payload: { ...profile, name: 'Renamed', password: '' } });

    expect(h.upsert).not.toHaveBeenCalled();
    expect(h.secrets.deleteProxyApiKey).not.toHaveBeenCalled();
    const reload = h.posted.find(({ type }) => type === 'loadProfile');
    expect(reload?.payload).toEqual(saved);
    expect(reload?.saving).toBe(false);
    expect(reload?.saveError).toEqual(
      expect.stringContaining(saved ? 'changed since the form was opened' : 'was removed')
    );
  });

  it('keeps AI access off when an older form renames the connection', async () => {
    const h = setup({ ...profile, aiAccess: 'write' });
    h.stored.set(profile.id, { ...profile }); // The store represents "None" without an aiAccess value.

    await h.fire({ type: 'save', payload: { ...profile, name: 'Renamed' } });

    expect(h.stored.get(profile.id)).toMatchObject({ name: 'Renamed' });
    expect(h.stored.get(profile.id)?.aiAccess).toBeUndefined();
    expect(h.posted).toContainEqual(expect.objectContaining({ type: 'saveSuccess' }));
  });

  it.each([
    ['pins the certificate', {}, { pinnedCertSha256: 'a'.repeat(64) }],
    [
      'accepts an expired pin',
      { pinnedCertSha256: 'a'.repeat(64) },
      { pinnedCertAllowExpired: true }
    ],
    [
      'stops skipping certificate checks',
      { allowSelfSigned: true },
      { allowSelfSigned: undefined }
    ],
    ['sets a custom CA file', {}, { caBundlePath: '/certs/new-ca.pem' }]
  ])('reloads the form when another command %s', async (_change, before, after) => {
    const editing = { ...profile, ...before };
    const h = setup(editing);
    await h.fire({ type: 'ready' });
    const saved: ConnectionProfile = { ...editing, ...after };
    h.stored.set(profile.id, saved);

    await h.fire({ type: 'save', payload: { ...profile, name: 'Renamed' } });

    expect(h.upsert).not.toHaveBeenCalled();
    expect(h.posted.filter(({ type }) => type === 'loadProfile').at(-1)).toMatchObject({
      payload: saved,
      saving: false,
      saveError: expect.stringContaining('The latest details are now shown')
    });
    expect(h.posted.at(-1)).toEqual({
      type: 'certificateState',
      payload: {
        legacy: saved.allowSelfSigned === true,
        pin: saved.pinnedCertSha256
          ? { sha256: saved.pinnedCertSha256, allowExpired: saved.pinnedCertAllowExpired === true }
          : undefined
      }
    });
  });

  it.each(['closed', 'on another connection', 'switched during reload', 'closed after removal'])(
    'notifies the user when a stale save fails and the wizard is %s',
    async (screen) => {
      const h = setup();
      let finishLogout!: () => void;
      h.client.deleteSession.mockReturnValueOnce(
        new Promise<void>((resolve) => {
          finishLogout = resolve;
        })
      );
      await h.fire({ type: 'save', payload: { ...form, serverUrl: 'https://other.example.com' } });
      expect(h.client.deleteSession).toHaveBeenCalledOnce();

      let finishReload!: () => void;
      if (screen.startsWith('closed')) h.close();
      else if (screen === 'on another connection') h.show(secondProfile);
      else
        h.secrets.getPassword.mockReturnValueOnce(
          new Promise<string>((resolve) => {
            finishReload = () => resolve('saved password');
          })
        );
      if (screen === 'closed after removal') h.stored.delete(profile.id);
      else h.stored.set(profile.id, { ...profile, serverUrl: 'https://new.example.com' });
      finishLogout();
      await new Promise<void>((resolve) => setImmediate(resolve));
      if (screen === 'switched during reload') {
        expect(h.secrets.getPassword).toHaveBeenCalledOnce();
        h.show(secondProfile);
        finishReload();
        await new Promise<void>((resolve) => setImmediate(resolve));
      }

      expect(h.upsert).not.toHaveBeenCalled();
      expect(h.secrets.clearProfileSecretsForRetarget).not.toHaveBeenCalled();
      expect(h.posted).not.toContainEqual(
        expect.objectContaining({ saveError: expect.any(String) })
      );
      expect(vscode.window.showErrorMessage).toHaveBeenCalledExactlyOnceWith(
        screen === 'closed after removal'
          ? 'Could not save the connection Production because it was removed. Open another connection or add a new one.'
          : 'Could not save the connection Production because it changed while the form was open. Reopen the connection and try again.'
      );
    }
  );

  it('rechecks the stored profile after signing out and before clearing the old credential', async () => {
    const h = setup();
    let finishLogout!: () => void;
    h.client.deleteSession.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finishLogout = resolve;
      })
    );
    await h.fire({ type: 'save', payload: { ...form, serverUrl: 'https://other.example.com' } });
    expect(h.client.deleteSession).toHaveBeenCalledOnce();

    const saved = { ...profile, serverUrl: 'https://new.example.com' };
    h.stored.set(profile.id, saved);
    finishLogout();
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(h.upsert).not.toHaveBeenCalled();
    expect(h.secrets.clearProfileSecretsForRetarget).not.toHaveBeenCalled();
    expect(h.posted.find(({ type }) => type === 'loadProfile')).toMatchObject({
      payload: saved,
      saving: false
    });
  });

  it.each(['succeeds', 'fails'])(
    'keeps a newly added profile in the saving state until its write %s',
    async (outcome) => {
      const h = setup();
      h.show();
      let finishWrite!: () => void;
      let failWrite!: (error: Error) => void;
      h.upsert.mockImplementationOnce((added) => {
        h.stored.set(added.id, added);
        return new Promise<void>((resolve, reject) => {
          finishWrite = resolve;
          failWrite = reject;
        });
      });
      await h.fire({ type: 'save', payload: form });
      expect(h.upsert).toHaveBeenCalledOnce();
      const added = h.upsert.mock.calls[0]![0];
      expect(added.id).not.toBe(profile.id);

      h.show(added);
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(h.posted.filter(({ type }) => type === 'loadProfile').at(-1)).toMatchObject({
        payload: added,
        saving: true
      });

      if (outcome === 'fails') failWrite(new Error('Profile store unavailable'));
      else finishWrite();
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(h.posted.filter(({ type }) => type === 'loadProfile').at(-1)).toMatchObject({
        payload: added,
        saving: false
      });
    }
  );

  it('reloads and re-enables saving when a pending profile write fails after reopening the same profile', async () => {
    const h = setup();
    let failSave!: (error: Error) => void;
    h.upsert.mockReturnValueOnce(
      new Promise<void>((_resolve, reject) => {
        failSave = reject;
      })
    );
    await h.fire({ type: 'save', payload: form });
    expect(h.upsert).toHaveBeenCalledOnce();

    h.show({ ...profile });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(h.posted).toContainEqual(
      expect.objectContaining({ type: 'loadProfile', targetVersion: 1, saving: true })
    );

    failSave(new Error('Profile store unavailable'));
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(h.posted.filter(({ type }) => type === 'loadProfile').at(-1)).toMatchObject({
      targetVersion: 1,
      payload: profile,
      saving: false,
      preserveDraft: true,
      saveError: expect.stringContaining('Profile store unavailable')
    });
    expect(h.secrets.setPassword).not.toHaveBeenCalled();
  });

  it('reloads after an interrupted confirmation even if the stored password cannot be read', async () => {
    const h = setup();
    let confirmAddress!: (answer: string) => void;
    vi.mocked(vscode.window.showWarningMessage).mockReturnValueOnce(
      new Promise<string>((resolve) => {
        confirmAddress = resolve;
      }) as never
    );
    await h.fire({ type: 'save', payload: { ...form, serverUrl: 'http://other.example.com' } });
    expect(vscode.window.showWarningMessage).toHaveBeenCalledOnce();

    h.show({ ...profile });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(h.posted).toContainEqual(
      expect.objectContaining({ type: 'loadProfile', targetVersion: 1, saving: true })
    );

    h.secrets.getPassword.mockRejectedValueOnce(new Error('Password store unavailable'));
    confirmAddress('Continue anyway');
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(h.posted.filter(({ type }) => type === 'loadProfile').at(-1)).toMatchObject({
      targetVersion: 1,
      payload: profile,
      saving: false,
      saveError: expect.stringContaining('connection form changed')
    });
    expect(h.upsert).not.toHaveBeenCalled();
  });

  it('finishes saving the profile and password after the reopened panel closes', async () => {
    const h = setup();
    const serverUrl = 'https://other.example.com';
    let finishLogout!: () => void;
    h.client.deleteSession.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finishLogout = resolve;
      })
    );
    await h.fire({ type: 'save', payload: { ...form, serverUrl } });
    expect(h.client.deleteSession).toHaveBeenCalledOnce();

    h.show({ ...profile });
    await new Promise<void>((resolve) => setImmediate(resolve));
    h.close();
    h.webview.postMessage.mockClear();
    finishLogout();
    await new Promise<void>((resolve) => setImmediate(resolve));

    const saved = h.stored.get(profile.id)!;
    expect(saved.serverUrl).toBe(serverUrl);
    expect(h.secrets.setPassword).toHaveBeenCalledExactlyOnceWith(
      profileSecretId(saved),
      form.password,
      credentialBinding(saved)
    );
    expect(h.webview.postMessage).not.toHaveBeenCalled();
    expect(h.logger.warn).not.toHaveBeenCalled();
  });

  it.each([
    ['Add Connection', undefined],
    ['editing another connection', secondProfile]
  ])(
    'finishes saving a new address and password while the wizard is on %s',
    async (_action, nextProfile) => {
      const h = setup();
      let finishLogout!: () => void;
      h.client.deleteSession.mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            finishLogout = resolve;
          })
      );
      await h.fire({ type: 'save', payload: { ...form, serverUrl: 'https://other.example.com' } });
      expect(h.client.deleteSession).toHaveBeenCalled();
      expect(h.upsert).not.toHaveBeenCalled();

      h.show(nextProfile, { afterSave: { source: 'draft' } });
      await new Promise<void>((resolve) => setImmediate(resolve));
      const messageCount = h.posted.length;
      finishLogout();
      await new Promise<void>((resolve) => setImmediate(resolve));
      const saved = h.upsert.mock.calls[0]?.[0] as ConnectionProfile;
      expect(saved).toMatchObject({ id: profile.id, serverUrl: 'https://other.example.com' });
      expect(h.secrets.setPassword).toHaveBeenCalledExactlyOnceWith(
        profileSecretId(saved),
        form.password,
        credentialBinding(saved)
      );
      expect(h.client.clearAuthPause).toHaveBeenCalledExactlyOnceWith(saved.id);
      expect(h.client.invalidateProfileCache).toHaveBeenCalledExactlyOnceWith(saved.id);
      expect(h.posted).toHaveLength(messageCount);
      expect(vscode.commands.executeCommand).not.toHaveBeenCalled();

      const nextForm = nextProfile ?? {
        ...form,
        name: 'New Connection',
        serverUrl: 'https://new.example.com'
      };
      await h.fire({ type: 'save', payload: { ...nextForm, password: form.password } });
      expect(h.upsert).toHaveBeenCalledTimes(2);
      const savedNext = h.upsert.mock.calls[1]?.[0] as ConnectionProfile;
      expect(savedNext.name).toBe(nextForm.name);
      expect(vscode.commands.executeCommand).toHaveBeenCalledExactlyOnceWith(
        'filemakerDataApiTools.createFmWebApp',
        { source: 'draft', changeSource: true }
      );
      if (nextProfile) {
        expect(savedNext.id).toBe(nextProfile.id);
      } else {
        expect(savedNext.id).not.toBe(profile.id);
      }
    }
  );

  it.each(['direct', 'proxy'] as const)(
    'stores a new %s connection credential after opening an existing connection during Add',
    async (authMode) => {
      const h = setup();
      h.show();
      let finishSave!: () => void;
      h.upsert.mockReturnValueOnce(
        new Promise<void>((resolve) => {
          finishSave = resolve;
        })
      );
      const payload = {
        ...form,
        authMode,
        proxyEndpoint: 'https://proxy.example.com',
        proxyApiKey: ' typed proxy key '
      };

      await h.fire({ type: 'save', payload });
      expect(h.upsert).toHaveBeenCalledOnce();
      const saved = h.upsert.mock.calls[0]?.[0] as ConnectionProfile;
      expect(saved.id).not.toBe(profile.id);

      h.show(secondProfile);
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(h.posted).toContainEqual(
        expect.objectContaining({ type: 'loadProfile', payload: secondProfile })
      );
      const messageCount = h.posted.length;
      finishSave();
      await new Promise<void>((resolve) => setImmediate(resolve));

      if (authMode === 'direct') {
        expect(h.secrets.setPassword).toHaveBeenCalledExactlyOnceWith(
          profileSecretId(saved),
          payload.password,
          credentialBinding(saved)
        );
        expect(h.secrets.setProxyApiKey).not.toHaveBeenCalled();
      } else {
        expect(h.secrets.setProxyApiKey).toHaveBeenCalledExactlyOnceWith(
          profileSecretId(saved),
          payload.proxyApiKey,
          credentialBinding(saved)
        );
        expect(h.secrets.setPassword).not.toHaveBeenCalled();
      }
      expect(h.client.clearAuthPause).toHaveBeenCalledExactlyOnceWith(saved.id);
      expect(h.client.invalidateProfileCache).toHaveBeenCalledExactlyOnceWith(saved.id);
      expect(h.posted).toHaveLength(messageCount);
    }
  );

  it.each(['profile', 'credential', 'credential failure', 'reply'])(
    'leaves the new continuation in place when a password-only save is waiting on its %s',
    async (pending) => {
      const h = setup();
      let finishSave!: () => void;
      let failSave!: (error: Error) => void;
      const saving = new Promise<void>((resolve, reject) => {
        finishSave = resolve;
        failSave = reject;
      });
      if (pending === 'profile') h.upsert.mockReturnValueOnce(saving);
      if (pending.startsWith('credential')) h.secrets.setPassword.mockReturnValueOnce(saving);
      if (pending === 'reply') {
        h.webview.postMessage.mockImplementationOnce(async (message) => {
          h.posted.push(message);
          await saving;
          return true;
        });
      }

      await h.fire({ type: 'save', payload: form });
      h.show(secondProfile, { afterSave: { source: 'filemaker' } });
      if (pending === 'credential failure') failSave(new Error('Password store unavailable'));
      else finishSave();
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(h.posted.filter((message) => message.type === 'saveSuccess')).toHaveLength(
        pending === 'reply' ? 1 : 0
      );
      expect(h.posted).not.toContainEqual(expect.objectContaining({ type: 'saveError' }));
      expect(h.secrets.setPassword).toHaveBeenCalledExactlyOnceWith(
        profileSecretId(profile),
        form.password,
        credentialBinding(profile)
      );
      if (pending === 'credential failure') {
        expect(vscode.window.showErrorMessage).toHaveBeenCalledExactlyOnceWith(
          'The connection Production was saved, but its password could not be stored. Open it and enter the password again.'
        );
      } else {
        expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
      }
      expect(vscode.commands.executeCommand).not.toHaveBeenCalled();
      expect(vscode.window.showInformationMessage).not.toHaveBeenCalled();

      await h.fire({ type: 'save', payload: { ...secondProfile, password: form.password } });
      expect(vscode.commands.executeCommand).toHaveBeenCalledExactlyOnceWith(
        'filemakerDataApiTools.createFmWebApp',
        { source: 'filemaker', changeSource: true }
      );
    }
  );

  it('reports a profile write failure in a notification after opening another connection', async () => {
    const h = setup();
    let failSave!: (error: Error) => void;
    h.upsert.mockReturnValueOnce(
      new Promise<void>((_resolve, reject) => {
        failSave = reject;
      })
    );
    await h.fire({ type: 'save', payload: form });
    expect(h.upsert).toHaveBeenCalledOnce();

    h.show(secondProfile);
    failSave(new Error('Profile store unavailable'));
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(vscode.window.showErrorMessage).toHaveBeenCalledExactlyOnceWith(
      'Could not finish saving the connection Production. Check the connection list before trying again.'
    );
    expect(h.posted).not.toContainEqual(expect.objectContaining({ type: 'saveError' }));
  });

  it('retries a new profile save with the same id when storing its password fails', async () => {
    const h = setup();
    h.show();
    h.secrets.setPassword.mockRejectedValueOnce(new Error('Password store unavailable'));
    await h.fire({ type: 'save', payload: form });
    expect(h.posted).toContainEqual(expect.objectContaining({ type: 'saveError' }));
    const firstSave = h.upsert.mock.calls[0]?.[0] as ConnectionProfile;
    expect(firstSave.id).not.toBe(profile.id);

    await h.fire({ type: 'save', payload: form });
    expect(h.upsert).toHaveBeenCalledTimes(2);
    expect(h.upsert).toHaveBeenNthCalledWith(2, expect.objectContaining({ id: firstSave.id }));
    expect(h.posted).toContainEqual(expect.objectContaining({ type: 'saveSuccess' }));
  });

  it.each(['Continue anyway', undefined])(
    'stops a save confirming its address when the wizard switches profiles (%s)',
    async (answer) => {
      const h = setup();
      let confirmAddress!: (answer: string | undefined) => void;
      const confirmation = new Promise<string | undefined>((resolve) => {
        confirmAddress = resolve;
      });
      vi.mocked(vscode.window.showWarningMessage).mockReturnValueOnce(confirmation as never);
      await h.fire({ type: 'save', payload: { ...form, serverUrl: 'http://other.example.com' } });
      expect(vscode.window.showWarningMessage).toHaveBeenCalled();

      h.show(secondProfile);
      confirmAddress(answer);
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
        expect.stringContaining(profile.name)
      );
      expect(h.posted).not.toContainEqual(expect.objectContaining({ type: 'saveError' }));
      expect(h.upsert).not.toHaveBeenCalled();
      expect(h.client.deleteSession).not.toHaveBeenCalled();
    }
  );

  it('uses HTTPS for a bare address when testing and saving', async () => {
    const h = setup();
    const payload = { ...form, serverUrl: 'new.example.com:8443' };
    await h.fire({ type: 'testConnection', payload });
    expect(h.client.createSession).toHaveBeenCalledWith(
      expect.objectContaining({ serverUrl: 'https://new.example.com:8443' }),
      { userInitiated: true }
    );
    await h.fire({ type: 'save', payload });
    expect(h.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ serverUrl: 'https://new.example.com:8443' })
    );
  });

  it('identifies the Server URL field in both kinds of validation reply', async () => {
    const h = setup();
    const payload = { ...form, serverUrl: 'not an address' };
    await h.fire({ type: 'testConnection', payload, requestId: '1' });
    await h.fire({ type: 'save', payload });
    const message = 'Server URL must be a full address such as https://fm.example.com.';
    expect(h.posted).toContainEqual({
      type: 'testError',
      field: 'serverUrl',
      message,
      requestId: '1'
    });
    expect(h.posted).toContainEqual({ type: 'saveError', field: 'serverUrl', message });
    expect(h.client.createSession).not.toHaveBeenCalled();
    expect(h.upsert).not.toHaveBeenCalled();
  });

  it('keeps the Test Connection ladder, replies and throwaway cleanup in order', async () => {
    const h = setup();
    await h.fire({ type: 'testConnection', payload: form });
    expect(h.events).toEqual([
      'testStarted',
      'testProgress',
      'testProgress',
      'product',
      'testProgress',
      'databases',
      'testProgress',
      'createSession',
      'testProgress',
      'listLayouts',
      'listScripts',
      'testProgress',
      'deleteSession',
      'testSuccess',
      'forgetProfile'
    ]);
    const testId =
      h.client.createSession.mock.calls[0]?.[0] &&
      (h.client.createSession.mock.calls[0][0] as { id: string }).id;
    expect(testId).toMatch(/^test-connection-/);
    expect(h.client.createSession).toHaveBeenCalledWith(expect.objectContaining({ id: testId }), {
      userInitiated: true
    });
    expect(h.secrets.setPassword).not.toHaveBeenCalled();
    expect(h.secrets.deleteSessionToken).not.toHaveBeenCalled();
    expect(h.posted.find((m) => m.type === 'testSuccess')?.message).toBe(
      'Connection successful. Session opened and closed cleanly. Server: FileMaker Server 21. 1 layout available (Contacts). 1 script available.'
    );
  });

  it('rejects overlong optional secrets before Save, Test or certificate review can act', async () => {
    const h = setup();
    for (const type of [
      'save',
      'testConnection',
      'reviewCertificate',
      'convertLegacyCertificate'
    ]) {
      await h.fire({ type, payload: { ...form, password: 'x'.repeat(4097) } });
    }
    expect(h.posted).toEqual([
      { type: 'saveError', message: 'The form data was not valid.' },
      { type: 'testError', message: 'The form data was not valid.' },
      { type: 'error', message: 'The form data was not valid.' },
      { type: 'error', message: 'The form data was not valid.' }
    ]);
    expect(h.upsert).not.toHaveBeenCalled();
    expect(h.secrets.setPassword).not.toHaveBeenCalled();
  });
});
