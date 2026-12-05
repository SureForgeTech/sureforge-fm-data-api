import { createHash } from 'crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';

import { setRuntimeVersion } from '../../../src/about/runtimeVersion';
import * as csp from '../../../src/webviews/common/csp';
import { ConnectionWizardPanel } from '../../../src/webviews/connectionWizard';
import { credentialBinding, profileSecretId } from '../../../src/utils/credentialBinding';
import type { ConnectionProfile } from '../../../src/types/fm';

const profile = {
  id: 'p1', name: 'Production', authMode: 'direct' as const,
  serverUrl: 'https://fm.example.com', database: 'Sales',
  apiBasePath: '/fmi/data', apiVersionPath: 'vLatest', username: 'alice'
};
const form = { ...profile, password: ' typed password ' };

function setup(editing = profile) {
  const events: string[] = [];
  const posted: Array<Record<string, unknown>> = [];
  const record = (event: string) => vi.fn<(...args: unknown[]) => Promise<void>>(async () => { events.push(event); });
  const webview = {
    html: '', cspSource: 'https://wizard.invalid',
    asWebviewUri: (uri: { fsPath: string }) => `https://wizard.invalid${uri.fsPath}`,
    onDidReceiveMessage: vi.fn<(handler: (message: unknown) => void) => void>(),
    postMessage: vi.fn(async (message: Record<string, unknown>) => {
      posted.push(message);
      events.push(String(message.type));
      return true;
    })
  };
  vi.mocked(vscode.window.createWebviewPanel).mockReturnValue({
    webview, onDidDispose: vi.fn(), reveal: vi.fn()
  } as never);
  (ConnectionWizardPanel as unknown as { currentPanel: unknown }).currentPanel = undefined;
  const secrets = {
    getPassword: vi.fn(async () => 'saved password'),
    getProxyApiKey: vi.fn(async () => 'saved key'),
    setPassword: record('setPassword'), setProxyApiKey: record('setProxyApiKey'),
    deletePassword: record('deletePassword'), deleteProxyApiKey: record('deleteProxyApiKey'),
    deleteSessionToken: record('deleteSessionToken'),
    clearProfileSecretsForRetarget: record('clearProfileSecretsForRetarget')
  };
  const client = {
    clearAuthPause: record('clearAuthPause'), invalidateProfileCache: record('invalidateProfileCache'),
    getProductInfo: vi.fn(async () => { events.push('product'); return { name: 'FileMaker Server', version: '21' }; }),
    listHostedDatabases: vi.fn(async () => { events.push('databases'); return ['Sales']; }),
    createSession: record('createSession'), deleteSession: record('deleteSession'),
    forgetProfile: record('forgetProfile')
  };
  Object.assign(client, { createIsolatedClient: vi.fn(() => client) });
  const upsert = record('upsert');
  ConnectionWizardPanel.createOrShow(
    { extensionUri: vscode.Uri.file('/ext') } as never,
    { upsertProfile: upsert, listProfiles: vi.fn(async () => []) } as never,
    secrets as never, client as never,
    { warn: vi.fn() } as never, editing
  );
  // Call the registered receiver, then drain its fire-and-forget work without a timer or socket.
  const fire = async (message: unknown) => {
    webview.onDidReceiveMessage.mock.calls[0]?.[0](message);
    await new Promise<void>((resolve) => setImmediate(resolve));
  };
  return { events, posted, webview, secrets, client, upsert, fire };
}

describe('connection wizard extraction characterization', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('renders the HTML with the shared stylesheet, CSP, resource paths and footer', () => {
    const nonce = vi.spyOn(csp, 'createNonce').mockReturnValue('characterization-nonce');
    setRuntimeVersion('1.6.0');
    try {
      const { webview } = setup();
      // Includes the shared stylesheet link with a fixed nonce, version and resource root.
      expect(createHash('sha256').update(webview.html).digest('hex')).toBe('a6ddde597f95bac7601d4e25773e182131fc53798d821061dd5f60cf39c5f0e9');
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
      'certificateState', 'certificateNotice', 'deleteSession', 'clearProfileSecretsForRetarget', 'upsert',
      'clearAuthPause', 'invalidateProfileCache', 'setPassword', 'saveSuccess'
    ]);
    expect(h.upsert).toHaveBeenCalledWith(expect.not.objectContaining({ pinnedCertSha256: expect.anything() }));
    expect(h.client.deleteSession).toHaveBeenCalledWith(expect.objectContaining({ serverUrl: profile.serverUrl }), { signal: expect.any(AbortSignal) });
    const retargeted = h.upsert.mock.calls[0]?.[0] as ConnectionProfile;
    expect(h.secrets.setPassword).toHaveBeenCalledWith(profileSecretId(retargeted), ' typed password ', credentialBinding(retargeted));
  });

  it('saves a retargeted profile even when logout fails', async () => {
    const h = setup(profile);
    h.client.deleteSession.mockRejectedValueOnce(new Error('The old server is unavailable.'));
    await h.fire({ type: 'save', payload: { ...form, database: 'New Database' } });
    expect(h.client.deleteSession).toHaveBeenCalledWith(profile, { signal: expect.any(AbortSignal) });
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
      await vi.waitFor(() => expect(h.posted).toContainEqual(expect.objectContaining({ type: 'saveSuccess' })));
    } finally {
      deadline.mockRestore();
    }
  });

  it('keeps the Test Connection ladder, replies and throwaway cleanup in order', async () => {
    const h = setup();
    await h.fire({ type: 'testConnection', payload: form });
    expect(h.events).toEqual([
      'testStarted', 'testProgress', 'testProgress', 'product',
      'testProgress', 'databases', 'testProgress', 'createSession', 'testProgress',
      'deleteSession', 'testSuccess', 'forgetProfile'
    ]);
    const testId = h.client.createSession.mock.calls[0]?.[0] && (h.client.createSession.mock.calls[0][0] as { id: string }).id;
    expect(testId).toMatch(/^test-connection-/);
    expect(h.client.createSession).toHaveBeenCalledWith(expect.objectContaining({ id: testId }), { userInitiated: true });
    expect(h.secrets.setPassword).not.toHaveBeenCalled();
    expect(h.secrets.deleteSessionToken).not.toHaveBeenCalled();
    expect(h.posted.find((m) => m.type === 'testSuccess')?.message).toBe(
      'Connection successful. Session opened and closed cleanly. Server: FileMaker Server 21.'
    );
  });

  it('rejects overlong optional secrets before Save, Test or certificate review can act', async () => {
    const h = setup();
    for (const type of ['save', 'testConnection', 'reviewCertificate', 'convertLegacyCertificate']) {
      await h.fire({ type, payload: { ...form, password: 'x'.repeat(4097) } });
    }
    expect(h.posted).toEqual([
      { type: 'saveError', message: 'The form data was not valid.' },
      { type: 'testError', message: 'The form data was not valid.' },
      { type: 'saveError', message: 'The form data was not valid.' },
      { type: 'saveError', message: 'The form data was not valid.' }
    ]);
    expect(h.upsert).not.toHaveBeenCalled();
    expect(h.secrets.setPassword).not.toHaveBeenCalled();
  });
});
