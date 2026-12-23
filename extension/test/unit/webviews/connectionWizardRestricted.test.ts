import { readFileSync } from 'fs';
import path from 'path';

import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';

import { SecretStore } from '../../../src/services/secretStore';
import type { ConnectionProfile } from '../../../src/types/fm';
import { ConnectionWizardPanel } from '../../../src/webviews/connectionWizard';
import type {
  ConnectionWizardOptions,
  ConnectionWizardPrefill
} from '../../../src/webviews/connectionWizard/types';
import { JSDOM, loadPage } from '../../helpers/jsdomPage';
import { InMemorySecretStorage } from '../mocks';

const uiSource = readFileSync(
  path.resolve(__dirname, '../../../src/webviews/connectionWizard/ui/index.js'),
  'utf8'
);

function stubPanel() {
  let onMessage: ((message: unknown) => void) | undefined;
  let onDispose: (() => void) | undefined;
  let page: ReturnType<typeof loadPage> | undefined;
  const posted: Array<Record<string, unknown>> = [];
  const panel = {
    webview: {
      html: '',
      cspSource: 'x',
      asWebviewUri: (u: unknown) => u,
      postMessage: vi.fn(async (message: Record<string, unknown>) => {
        posted.push(message);
        if (page) {
          const before = page.posted.length;
          page.send(message);
          page.posted.slice(before).forEach(send);
        }
        return true;
      }),
      onDidReceiveMessage: (cb: (message: unknown) => void) => (
        (onMessage = cb),
        { dispose: vi.fn() }
      )
    },
    onDidDispose: (cb: () => void) => ((onDispose = cb), { dispose: vi.fn() }),
    reveal: vi.fn(),
    dispose: vi.fn(() => onDispose?.())
  };
  const send = (message: unknown) => onMessage?.(message);
  return {
    panel,
    posted,
    send,
    attachPage: () => {
      page = loadPage(panel.webview.html, uiSource);
      page.posted.forEach(send);
      return page;
    }
  };
}

function open(
  trusted: boolean,
  prefill?: ConnectionWizardPrefill,
  editingProfile?: ConnectionProfile,
  afterSave?: ConnectionWizardOptions['afterSave']
) {
  (vscode.workspace as unknown as { isTrusted: boolean }).isTrusted = trusted;
  let onGrant: (() => void) | undefined;
  const panels: Array<ReturnType<typeof stubPanel>> = [];
  vi.mocked(vscode.workspace.onDidGrantWorkspaceTrust).mockImplementation(
    ((cb: () => void) => ((onGrant = cb), { dispose: vi.fn() })) as never
  );
  vi.mocked(vscode.window.createWebviewPanel).mockImplementation(() => {
    const stub = stubPanel();
    panels.push(stub);
    return stub.panel as never;
  });
  (ConnectionWizardPanel as unknown as { currentPanel: unknown }).currentPanel = undefined;
  const profiles = new Map<string, ConnectionProfile>();
  if (editingProfile) profiles.set(editingProfile.id, editingProfile);
  const show = (
    nextPrefill?: ConnectionWizardPrefill,
    profile?: ConnectionProfile,
    continuation?: ConnectionWizardOptions['afterSave']
  ) =>
    ConnectionWizardPanel.createOrShow(
      { extensionUri: { fsPath: '/ext' }, extension: { id: 'x.y' } } as never,
      {
        upsertProfile: vi.fn(async (saved: ConnectionProfile) => {
          profiles.set(saved.id, saved);
        }),
        listProfiles: vi.fn(async () => [...profiles.values()]),
        listProfilesSync: () => [...profiles.values()]
      } as never,
      new SecretStore(new InMemorySecretStorage() as never),
      {} as never,
      { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } as never,
      profile,
      { prefill: nextPrefill, afterSave: continuation }
    );
  show(prefill, editingProfile, afterSave);
  const first = panels[0]!;
  return { ...first, html: first.panel.webview.html, panels, show, grant: () => onGrant?.() };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 5));

describe('connection wizard in Restricted Mode', () => {
  beforeEach(() => vi.clearAllMocks());

  it.each([
    ['save', 'saveError'],
    ['reviewCertificate', 'error'],
    ['testConnection', 'testError']
  ])('rejects malformed %s messages with a reply', async (type, errorType) => {
    const { posted, send } = open(true);
    send({ type, payload: [] });
    await flush();
    expect(posted).toContainEqual({ type: errorType, message: 'The form data was not valid.' });
  });

  it.each([
    [{ serverUrl: 'not a URL' }, /Server URL/],
    [{ database: '' }, /Database/],
    [{ authMode: 'proxy', proxyEndpoint: 'bad' }, /Proxy endpoint/],
    [{ password: '' }, /Enter a password/]
  ])('ends a failed connection test with a useful form error', async (override, message) => {
    const { posted, send } = open(true);
    send({
      type: 'testConnection',
      payload: {
        name: 'Test',
        authMode: 'direct',
        serverUrl: 'https://fm.example.test',
        database: 'Sales',
        username: 'user',
        password: 'secret',
        apiBasePath: '/fmi/data',
        apiVersionPath: 'vLatest',
        ...override
      }
    });
    await vi.waitFor(() =>
      expect(posted).toContainEqual(
        expect.objectContaining({ type: 'testError', message: expect.stringMatching(message) })
      )
    );
    expect(posted).toContainEqual(expect.objectContaining({ type: 'testStarted' }));
    expect(posted.some((entry) => entry.type === 'testSuccess')).toBe(false);
  });

  it('tells the page whether the workspace is restricted when it starts', async () => {
    for (const trusted of [false, true]) {
      const { posted, send } = open(trusted);
      send({ type: 'ready' });
      await flush();
      expect(posted.find((m) => m.type === 'init')?.restricted, String(trusted)).toBe(!trusted);
    }
  });

  it('the Manage Workspace Trust button asks VS Code for the trust editor', async () => {
    const { send } = open(false);
    send({ type: 'manageWorkspaceTrust' });
    await flush();
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith('workbench.trust.manage');
  });

  it('trusting the workspace while the wizard is open sends a fresh init (so the notice goes away)', async () => {
    const { posted, grant } = open(false);
    (vscode.workspace as unknown as { isTrusted: boolean }).isTrusted = true;
    grant();
    await flush();
    expect(posted.filter((m) => m.type === 'init').at(-1)?.restricted).toBe(false);
  });

  it('sends editable ADK details through the template path only in a trusted Add wizard', async () => {
    const prefill = {
      serverUrl: 'https://fm.example.test',
      database: ' Contacts ',
      username: 'reader'
    };
    const trusted = open(true, prefill);
    trusted.send({ type: 'ready' });
    await vi.waitFor(() =>
      expect(trusted.posted).toContainEqual({
        type: 'loadTemplate',
        payload: {
          template: prefill,
          sourcePath: 'adk.json',
          hosts: ['https://fm.example.test'],
          lockedFields: []
        }
      })
    );
    expect(trusted.posted.map((message) => message.type)).toEqual([
      'init',
      'loadProfile',
      'certificateState',
      'loadTemplate'
    ]);
    trusted.send({
      type: 'testConnection',
      payload: {
        name: 'Portal',
        authMode: 'direct',
        ...prefill,
        apiBasePath: '/fmi/data',
        apiVersionPath: 'vLatest',
        password: 'test-value'
      }
    });
    await vi.waitFor(() =>
      expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
        expect.stringContaining('workspace file adk.json'),
        { modal: true },
        'Continue'
      )
    );

    const restricted = open(false, prefill);
    restricted.send({ type: 'ready' });
    await vi.waitFor(() =>
      expect(restricted.posted.map((message) => message.type)).toEqual([
        'init',
        'loadProfile',
        'certificateState'
      ])
    );
  });

  describe.skipIf(!JSDOM)('replacing the wizard when entering or leaving the ADK flow', () => {
    const prefill = {
      serverUrl: 'https://fm.example.test',
      database: ' Contacts ',
      username: 'reader'
    };
    const prompt = () =>
      expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
        'Replace the connection details you were typing?',
        { modal: true },
        'Replace'
      );
    const type = (page: ReturnType<typeof loadPage>, id: string, value: string) => {
      const field = page.document.getElementById(id)!;
      field.value = value;
      field.dispatchEvent(new page.window.Event('input', { bubbles: true }));
    };

    beforeEach(() => {
      vi.mocked(vscode.workspace.fs.readFile).mockRejectedValue({ code: 'FileNotFound' });
      vi.mocked(vscode.window.showWarningMessage).mockReset();
    });

    it.each([false, true])(
      'keeps the draft on cancel (already in the ADK flow: %s)',
      async (fromAdk) => {
        const wizard = open(true, fromAdk ? prefill : undefined);
        const page = wizard.attachPage();
        await flush();
        type(page, 'password', 'draft password');
        const before = page.posted.length;
        wizard.show(fromAdk ? undefined : prefill);
        await vi.waitFor(prompt);
        expect(wizard.panel.reveal).toHaveBeenCalledWith(vscode.ViewColumn.One);
        expect(wizard.panel.dispose).not.toHaveBeenCalled();
        expect(wizard.panels).toHaveLength(1);
        expect(page.document.getElementById('password')?.value).toBe('draft password');
        expect(page.posted.slice(before)).toEqual([
          { type: 'draftState', requestId: expect.any(Number), edited: true }
        ]);
      }
    );

    it('opens a prefilled form with empty credentials after Replace', async () => {
      const wizard = open(true);
      const page = wizard.attachPage();
      await flush();
      type(page, 'password', 'draft password');
      page.document.getElementById('modeProxyBtn')!.click();
      type(page, 'proxyApiKey', 'draft key');
      vi.mocked(vscode.window.showWarningMessage).mockResolvedValueOnce('Replace' as never);

      wizard.show(prefill);
      await vi.waitFor(() => expect(wizard.panels).toHaveLength(2));
      prompt();
      expect(wizard.panel.dispose).toHaveBeenCalledOnce();
      const replacement = wizard.panels[1]!.attachPage();
      await vi.waitFor(() =>
        expect(replacement.document.getElementById('database')?.value).toBe(prefill.database)
      );
      expect(replacement.document.getElementById('serverUrl')?.value).toBe(prefill.serverUrl);
      expect(replacement.document.getElementById('username')?.value).toBe(prefill.username);
      expect(replacement.document.getElementById('password')?.value).toBe('');
      expect(replacement.document.getElementById('proxyApiKey')?.value).toBe('');
    });

    it('keeps the old panel when the page does not answer and ignores its late reply', async () => {
      const wizard = open(true);
      vi.useFakeTimers();
      try {
        wizard.show(prefill);
        await vi.runAllTimersAsync();
      } finally {
        vi.useRealTimers();
      }
      const first = wizard.posted.find((message) => message.type === 'checkDraft');
      expect(first).toBeDefined();
      expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
        'Could not check for unsaved connection details. Close the wizard tab and try again.'
      );
      expect(wizard.panel.dispose).not.toHaveBeenCalled();

      wizard.show(prefill);
      await vi.waitFor(() =>
        expect(wizard.posted.filter((message) => message.type === 'checkDraft')).toHaveLength(2)
      );
      wizard.send({ type: 'draftState', requestId: first?.requestId, edited: false });
      await flush();
      expect(wizard.panel.dispose).not.toHaveBeenCalled();
      wizard.send({
        type: 'draftState',
        requestId: wizard.posted.at(-1)?.requestId,
        edited: false
      });
      await vi.waitFor(() => expect(wizard.panels).toHaveLength(2));
    });

    const profile: ConnectionProfile = {
      ...prefill,
      id: 'p1',
      name: 'Saved profile',
      authMode: 'direct'
    };

    it('ignores a duplicate request while the first request checks for unsaved edits', async () => {
      const wizard = open(true);
      wizard.show(prefill);
      await vi.waitFor(() =>
        expect(wizard.posted).toContainEqual({ type: 'checkDraft', requestId: 1 })
      );
      wizard.show({ ...prefill, database: 'Other' });
      await flush();
      expect(vscode.window.showInformationMessage).not.toHaveBeenCalled();
      expect(vscode.window.showWarningMessage).not.toHaveBeenCalled();
      expect(wizard.posted.filter(({ type }) => type === 'checkDraft')).toHaveLength(1);

      wizard.send({ type: 'draftState', requestId: 1, edited: false });
      await vi.waitFor(() => expect(wizard.panels).toHaveLength(2));
      const replacement = wizard.panels[1]!;
      replacement.send({ type: 'ready' });
      await vi.waitFor(() =>
        expect(replacement.posted).toContainEqual(
          expect.objectContaining({
            type: 'loadTemplate',
            payload: expect.objectContaining({ template: prefill })
          })
        )
      );
    });

    it('tells the user to finish an open replacement request before retrying', async () => {
      const wizard = open(true);
      let dismiss!: () => void;
      vi.mocked(vscode.window.showWarningMessage).mockReturnValueOnce(
        new Promise<undefined>((resolve) => {
          dismiss = () => resolve(undefined);
        }) as never
      );
      wizard.show(prefill);
      await vi.waitFor(() =>
        expect(wizard.posted).toContainEqual({ type: 'checkDraft', requestId: 1 })
      );
      wizard.send({ type: 'draftState', requestId: 1, edited: true });
      await vi.waitFor(prompt);

      try {
        wizard.show({ ...prefill, database: 'Other' });
        await vi.waitFor(() =>
          expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(
            'Finish the current connection wizard request, then try again.'
          )
        );
        expect(wizard.posted.filter(({ type }) => type === 'checkDraft')).toHaveLength(1);
        expect(vscode.window.showWarningMessage).toHaveBeenCalledOnce();
        expect(wizard.panel.dispose).not.toHaveBeenCalled();
      } finally {
        dismiss();
      }
    });

    it('keeps the newly opened connection when an older Replace prompt is answered', async () => {
      const wizard = open(true);
      const page = wizard.attachPage();
      await vi.waitFor(() => expect(wizard.posted).toContainEqual({ type: 'loadProfile' }));
      type(page, 'profileName', 'Draft connection');
      let acceptReplace!: () => void;
      vi.mocked(vscode.window.showWarningMessage).mockReturnValueOnce(
        new Promise<string>((resolve) => {
          acceptReplace = () => resolve('Replace');
        }) as never
      );
      wizard.show(prefill);
      await vi.waitFor(prompt);

      wizard.show(undefined, profile);
      await vi.waitFor(() =>
        expect(page.document.getElementById('profileName')?.value).toBe(profile.name)
      );
      acceptReplace();
      await flush();

      expect(wizard.panels).toHaveLength(1);
      expect(wizard.panel.dispose).not.toHaveBeenCalled();
    });

    it('keeps Save disabled when a certificate review fails during a pending save', async () => {
      const wizard = open(true, undefined, profile);
      const page = wizard.attachPage();
      await vi.waitFor(() =>
        expect(page.document.getElementById('profileName')?.value).toBe(profile.name)
      );
      page.send({ type: 'init', testPolicy: 'off' });
      const save = page.document.getElementById('saveBtn')!;
      save.click();
      expect(page.posted.at(-1)?.type).toBe('save');

      // The save has been submitted by the page. Leave its reply pending while reviewing.
      type(page, 'serverUrl', 'not a URL');
      page.document.getElementById('reviewCertBtn')!.click();
      expect(page.posted.at(-1)?.type).toBe('reviewCertificate');
      wizard.send(page.posted.at(-1));

      await vi.waitFor(() =>
        expect(page.document.getElementById('status')?.textContent).toBe(
          'Server URL must be a full address such as https://fm.example.com.'
        )
      );
      expect(save.disabled).toBe(true);
      expect(save.textContent).toBe('Saving...');
    });

    it.each([
      { edited: false, saved: false },
      { edited: true, saved: false },
      { edited: false, saved: true }
    ])(
      'resumes the portal step only from a pristine Add wizard (%j)',
      async ({ edited, saved }) => {
        const afterSave = { source: 'filemaker', starter: 'service-inquiry' } as const;
        const wizard = open(true, undefined, saved ? profile : undefined, afterSave);
        const page = wizard.attachPage();
        await vi.waitFor(() =>
          expect(wizard.posted).toContainEqual(expect.objectContaining({ type: 'loadProfile' }))
        );
        if (edited) type(page, 'profileName', 'Draft profile');
        if (edited || saved)
          vi.mocked(vscode.window.showWarningMessage).mockResolvedValueOnce('Replace' as never);

        wizard.show(prefill);
        await vi.waitFor(() => expect(wizard.panels).toHaveLength(2));
        if (edited || saved) {
          expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
            expect.stringContaining('will not continue to the portal builder'),
            { modal: true },
            'Replace'
          );
        } else {
          expect(vscode.window.showWarningMessage).not.toHaveBeenCalled();
        }
        const replacement = wizard.panels[1]!;
        replacement.send({ type: 'ready' });
        await vi.waitFor(() =>
          expect(replacement.posted.some(({ type }) => type === 'loadTemplate')).toBe(true)
        );
        vi.mocked(vscode.window.showWarningMessage).mockResolvedValueOnce('Continue' as never);
        replacement.send({
          type: 'save',
          payload: {
            name: 'Portal',
            authMode: 'direct',
            ...prefill,
            apiBasePath: '/fmi/data',
            apiVersionPath: 'vLatest'
          }
        });
        await vi.waitFor(() =>
          expect(replacement.posted.some(({ type }) => type === 'saveSuccess')).toBe(true)
        );
        const continuation = [
          'filemakerDataApiTools.createFmWebApp',
          { ...afterSave, changeSource: true }
        ];
        if (edited || saved)
          expect(vscode.commands.executeCommand).not.toHaveBeenCalledWith(...continuation);
        else expect(vscode.commands.executeCommand).toHaveBeenCalledWith(...continuation);
      }
    );

    it.each([false, true])(
      'replaces a pristine form without asking (showing a saved profile: %s)',
      async (saved) => {
        const wizard = open(true, undefined, saved ? profile : undefined);
        const page = wizard.attachPage();
        await vi.waitFor(() =>
          expect(wizard.posted).toContainEqual(expect.objectContaining({ type: 'loadProfile' }))
        );
        expect(page.document.getElementById('profileName')?.value).toBe(saved ? profile.name : '');

        wizard.show(prefill);
        await vi.waitFor(() => expect(wizard.panels).toHaveLength(2));
        expect(page.posted).toContainEqual({
          type: 'draftState',
          requestId: expect.any(Number),
          edited: false
        });
        expect(wizard.panel.dispose).toHaveBeenCalledOnce();
        const adk = wizard.panels[1]!;
        const adkPage = adk.attachPage();
        await vi.waitFor(() =>
          expect(adkPage.document.getElementById('database')?.value).toBe(prefill.database)
        );
        wizard.show();
        await vi.waitFor(() => expect(wizard.panels).toHaveLength(3));
        expect(adk.panel.dispose).toHaveBeenCalledOnce();
        expect(vscode.window.showWarningMessage).not.toHaveBeenCalled();
      }
    );

    it.each([false, true])('checks for edits made while saving: %s', async (editedWhileSaving) => {
      const wizard = open(true, undefined, profile);
      const page = wizard.attachPage();
      await vi.waitFor(() =>
        expect(page.document.getElementById('profileName')?.value).toBe(profile.name)
      );
      page.send({ type: 'init', testPolicy: 'off' });
      type(page, 'profileName', 'Updated profile');
      page.document.getElementById('saveBtn')!.click();
      expect(page.posted.at(-1)?.type).toBe('save');
      wizard.send(page.posted.at(-1));
      if (editedWhileSaving) type(page, 'profileName', 'Another edit');
      await vi.waitFor(() =>
        expect(wizard.posted).toContainEqual(expect.objectContaining({ type: 'saveSuccess' }))
      );

      wizard.show(prefill);
      if (editedWhileSaving) {
        await vi.waitFor(prompt);
        expect(wizard.panel.dispose).not.toHaveBeenCalled();
        expect(page.document.getElementById('profileName')?.value).toBe('Another edit');
      } else {
        await vi.waitFor(() => expect(wizard.panel.dispose).toHaveBeenCalledOnce());
        expect(vscode.window.showWarningMessage).not.toHaveBeenCalled();
        expect(page.posted).toContainEqual({
          type: 'draftState',
          requestId: expect.any(Number),
          edited: false
        });
      }
    });
  });

  describe.skipIf(!JSDOM)('the page', () => {
    const notice = (restricted: boolean | undefined) => {
      const { html } = open(!restricted);
      const page = loadPage(html, uiSource);
      page.send({ type: 'init', testPolicy: 'warn', restricted });
      return page;
    };

    it('shows the ADK account guidance and keeps the prefilled fields editable', () => {
      const page = notice(false);
      const template = {
        serverUrl: 'https://xn--pple-43d.com',
        database: ' Contacts ',
        username: 'reader'
      };
      page.send({
        type: 'loadTemplate',
        payload: { template, sourcePath: 'adk.json', lockedFields: [], hosts: [template.serverUrl] }
      });
      for (const [id, value] of Object.entries({ ...template, password: '' })) {
        const field = page.document.getElementById(id);
        expect(field?.value).toBe(value);
        expect(field?.getAttribute('readonly')).toBeNull();
      }
      expect(page.document.getElementById('profileTemplateBanner')?.textContent).toBe(
        'Details read from adk.json. It points at https://xn--pple-43d.com. Check that this is your server before entering a password. ' +
          "Claris's documentation says the ADK signs in with a full-access account; for a web portal use an account limited to the Data API."
      );
      expect(page.posted.map((message) => message.type)).not.toContain('testConnection');
    });

    it('shows the notice at the top, says what is limited, and offers Manage Workspace Trust', () => {
      const page = notice(true);
      const element = page.document.getElementById('restrictedNotice');
      expect(element?.classList.contains('hidden')).toBe(false);
      const text = element?.textContent ?? '';
      expect(text).toMatch(/This workspace is in Restricted Mode/);
      expect(text).toMatch(/profile template.*is ignored/);
      expect(text).toMatch(/workspace settings.*ignored until you trust the workspace/);
      expect(page.document.getElementById('manageTrustBtn')?.textContent).toBe(
        'Manage Workspace Trust'
      );
      // It comes before the form's own heading.
      const body = page.document.body.textContent ?? '';
      expect(body.indexOf('This workspace is in Restricted Mode')).toBeLessThan(
        body.indexOf('Connect to FileMaker')
      );
      page.document.getElementById('manageTrustBtn')?.click();
      expect(page.posted).toContainEqual({ type: 'manageWorkspaceTrust' });
    });

    it('is hidden in a trusted workspace, and hidden again when trust arrives', () => {
      expect(
        notice(false).document.getElementById('restrictedNotice')?.classList.contains('hidden')
      ).toBe(true);
      const page = notice(true);
      page.send({ type: 'init', testPolicy: 'warn', restricted: false });
      expect(page.document.getElementById('restrictedNotice')?.classList.contains('hidden')).toBe(
        true
      );
    });
  });
});
