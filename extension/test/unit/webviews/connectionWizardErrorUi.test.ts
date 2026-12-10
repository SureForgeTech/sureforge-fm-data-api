import { readFileSync } from 'fs';
import { createRequire } from 'module';
import path from 'path';

import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';

import { SecretStore } from '../../../src/services/secretStore';
import { ConnectionWizardPanel } from '../../../src/webviews/connectionWizard';
import { InMemorySecretStorage } from '../mocks';

// The page script is run in a real DOM (jsdom, which the designer-ui workspace installs).
interface DomElement {
  value: string;
  textContent: string | null;
  click(): void;
  contains(other: unknown): boolean;
  dispatchEvent(event: unknown): boolean;
  getAttribute(name: string): string | null;
}
interface JsdomWindow {
  document: {
    getElementById(id: string): DomElement | null;
    body: { textContent: string | null };
    activeElement: DomElement | null;
    querySelectorAll(selector: string): Array<{ remove(): void }>;
    dispatchEvent(event: unknown): boolean;
  };
  eval(code: string): void;
  dispatchEvent(event: unknown): boolean;
  MessageEvent: new (type: string, init: { data: unknown; origin?: string }) => unknown;
  Event: new (type: string, init?: { bubbles: boolean }) => unknown;
  location: { origin: string };
}
type JsdomCtor = new (
  html: string,
  options: { runScripts: string; url: string }
) => { window: JsdomWindow };
let JSDOM: JsdomCtor | undefined;
try {
  JSDOM = (
    createRequire(path.resolve(__dirname, '../../../../designer-ui/package.json'))('jsdom') as {
      JSDOM: JsdomCtor;
    }
  ).JSDOM;
} catch {
  JSDOM = undefined;
}

const uiSource = readFileSync(
  path.resolve(__dirname, '../../../src/webviews/connectionWizard/ui/index.js'),
  'utf8'
);

function pageHtml(): string {
  vi.mocked(vscode.window.createWebviewPanel).mockReturnValue({
    webview: {
      html: '',
      cspSource: 'x',
      asWebviewUri: (u: unknown) => u,
      postMessage: vi.fn(async () => true),
      onDidReceiveMessage: vi.fn(() => ({ dispose: vi.fn() }))
    },
    onDidDispose: vi.fn(() => ({ dispose: vi.fn() })),
    reveal: vi.fn(),
    dispose: vi.fn()
  } as never);
  (ConnectionWizardPanel as unknown as { currentPanel: unknown }).currentPanel = undefined;
  ConnectionWizardPanel.createOrShow(
    { extensionUri: { fsPath: '/ext' }, extension: { id: 'x.y' } } as never,
    { upsertProfile: vi.fn(), listProfiles: vi.fn(async () => []) } as never,
    new SecretStore(new InMemorySecretStorage() as never),
    {} as never,
    { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } as never
  );
  return (
    vi.mocked(vscode.window.createWebviewPanel).mock.results.at(-1)?.value as {
      webview: { html: string };
    }
  ).webview.html;
}

describe.skipIf(!JSDOM)('Test Connection failure in the wizard page', () => {
  beforeEach(() => vi.clearAllMocks());

  function load() {
    const dom = new (JSDOM as JsdomCtor)(pageHtml(), {
      runScripts: 'outside-only',
      url: 'https://wizard.invalid/'
    });
    const { window } = dom;
    window.document.querySelectorAll('script[src]').forEach((script) => script.remove());
    const posted: Array<Record<string, unknown>> = [];
    (window as unknown as { acquireVsCodeApi: () => unknown }).acquireVsCodeApi = () => ({
      postMessage: (m: Record<string, unknown>) => posted.push(m)
    });
    window.eval(uiSource);
    window.document.dispatchEvent(new window.Event('DOMContentLoaded'));
    const send = (data: unknown) =>
      window.dispatchEvent(
        new window.MessageEvent('message', { data, origin: window.location.origin })
      );
    return { window, document: window.document, posted, send };
  }

  const MESSAGE =
    "This server uses a certificate that is not trusted (FileMaker Server's default certificate is self-signed). You can trust this certificate in the wizard.";
  const occurrences = (text: string, needle: string) => text.split(needle).length - 1;
  const direct = { name: 'P', serverUrl: 'https://fm.example.com', database: 'D', username: 'u' };

  function testConnection(page: ReturnType<typeof load>) {
    page.document.getElementById('testBtn')!.click();
    const request = page.posted.filter(({ type }) => type === 'testConnection').at(-1);
    expect(request).toBeDefined();
    return request?.requestId;
  }

  it('marks and focuses the server address when saving or testing returns a field error', () => {
    const page = load();
    const input = page.document.getElementById('serverUrl')!;
    const message = 'Server URL must be a full address such as https://fm.example.com.';
    page.send({ type: 'saveError', field: 'serverUrl', message });
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(page.document.activeElement).toBe(input);
    expect(page.document.body.textContent).toContain(message);
    page.send({ type: 'loadProfile', payload: direct });
    const requestId = testConnection(page);
    page.document.getElementById('database')!.dispatchEvent(new page.window.Event('input'));
    page.send({ type: 'testError', requestId, field: 'serverUrl', message });
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(page.document.activeElement).toBe(input);
  });

  it('describes where the password goes', () => {
    expect(pageHtml()).toContain(
      "Saved in your computer's password store (Keychain, Credential Manager) through VS Code. Never saved in your project files."
    );
  });

  it.each([
    ['modeDirectBtn', 'username', 'Username', 'saveBtn'],
    ['modeProxyBtn', 'proxyEndpoint', 'Proxy endpoint', 'testBtn']
  ])(
    'focuses and marks the first empty field in %s, then clears the marker on input',
    (mode, lastId, label, buttonId) => {
      const { document, posted, window } = load();
      document.getElementById(mode)!.click();
      const button = document.getElementById(buttonId)!;
      for (const [id, field, value] of [
        ['profileName', 'Profile name', 'Test'],
        ['serverUrl', 'Server URL', 'https://host.invalid'],
        ['database', 'Database name', 'Database'],
        [lastId, label, 'test']
      ]) {
        button.click();
        const input = document.getElementById(id!)!;
        expect(document.getElementById('status')?.textContent).toContain(`${field} is required.`);
        expect(document.activeElement).toBe(input);
        expect(input.getAttribute('aria-invalid')).toBe('true');
        input.value = value!;
        input.dispatchEvent(new window.Event('input', { bubbles: true }));
        expect(input.getAttribute('aria-invalid')).toBeNull();
      }
      expect(posted.some(({ type }) => type === 'saveProfile' || type === 'testConnection')).toBe(
        false
      );
    }
  );

  it('shows the error once: the badge only says the test failed, the message box has the reason', () => {
    const page = load();
    const { document, send } = page;
    send({ type: 'init', testPolicy: 'warn' });
    send({ type: 'loadProfile', payload: direct });
    send({ type: 'testError', requestId: testConnection(page), message: MESSAGE, trust: 'trust' });

    expect(document.getElementById('testBadge')?.textContent).toBe('🔴 Test failed');
    expect(document.getElementById('status')?.textContent).toContain(MESSAGE);
    expect(occurrences(document.body.textContent ?? '', MESSAGE)).toBe(1);
  });

  it('puts the Trust this certificate… action with the error for certificate problems, and it asks for the review', () => {
    const page = load();
    const { document, send, posted } = page;
    send({ type: 'loadProfile', payload: direct });
    send({ type: 'testError', requestId: testConnection(page), message: MESSAGE, trust: 'trust' });

    const button = document.getElementById('trustCertFromErrorBtn') as DomElement;
    expect(button.textContent).toBe('Trust this certificate…');
    expect(document.getElementById('status')?.contains(button)).toBe(true);
    button.click();
    expect(posted.find((m) => m.type === 'reviewCertificate')).toBeDefined();
  });

  it('a changed certificate says Review and re-trust; other failures get no trust button', () => {
    const page = load();
    const { document, send } = page;
    send({ type: 'loadProfile', payload: direct });
    send({
      type: 'testError',
      requestId: testConnection(page),
      message: 'The certificate changed.',
      trust: 'retrust'
    });
    expect(document.getElementById('trustCertFromErrorBtn')?.textContent).toBe(
      'Review and re-trust'
    );

    send({
      type: 'testError',
      requestId: testConnection(page),
      message: 'Nothing is listening on host:443.'
    });
    expect(document.getElementById('trustCertFromErrorBtn')).toBeNull();
    expect(document.getElementById('status')?.textContent).toBe(
      'Nothing is listening on host:443.'
    );
  });

  it('clears typed credentials and the test result when the wizard loads a different profile', () => {
    const page = load();
    const { document, send } = page;
    const proxy = { ...direct, authMode: 'proxy', proxyEndpoint: 'https://proxy.example.com' };
    send({ type: 'loadProfile', payload: proxy });
    document.getElementById('proxyApiKey')!.value = 'test-key';
    document.getElementById('password')!.value = 'test-password';
    send({ type: 'testSuccess', requestId: testConnection(page) });
    expect(document.getElementById('testBadge')?.textContent).toContain('Test passed');

    send({ type: 'loadProfile', payload: { ...proxy, name: 'Other' } });
    expect(document.getElementById('profileName')?.value).toBe('Other');
    expect(document.getElementById('proxyApiKey')?.value).toBe('');
    expect(document.getElementById('password')?.value).toBe('');
    expect(document.getElementById('testBadge')?.textContent).toContain('Connection not tested');
    expect(document.getElementById('status')?.textContent).toBe('');
  });

  it('resets the form for a new profile and ignores results from the previous profile', () => {
    const page = load();
    const { document, send } = page;
    send({
      type: 'loadProfile',
      payload: {
        ...direct,
        authMode: 'proxy',
        proxyEndpoint: 'https://proxy.example.com',
        apiBasePath: '/custom',
        apiVersionPath: 'v2'
      }
    });
    const requestId = testConnection(page);
    send({ type: 'loadProfile' });
    send({ type: 'testSuccess', requestId });

    for (const id of [
      'profileName',
      'serverUrl',
      'database',
      'username',
      'proxyEndpoint',
      'proxyApiKey',
      'password'
    ]) {
      expect(document.getElementById(id)?.value).toBe('');
    }
    expect(document.getElementById('apiBasePath')?.value).toBe('/fmi/data');
    expect(document.getElementById('apiVersionPath')?.value).toBe('vLatest');
    expect(document.getElementById('modeDirectBtn')?.getAttribute('aria-pressed')).toBe('true');
    expect(document.getElementById('testBadge')?.textContent).toContain('Connection not tested');
    expect(document.getElementById('status')?.textContent).toBe('');
  });

  it('ignores a test result from before a reload even when a new test is pending', () => {
    const before = load();
    before.send({ type: 'loadProfile', payload: direct });
    const oldRequestId = testConnection(before);

    const after = load();
    after.send({ type: 'init', testPolicy: 'block' });
    after.send({ type: 'loadProfile', payload: { ...direct, username: 'different' } });
    const requestId = testConnection(after);
    after.send({ type: 'testSuccess', requestId: oldRequestId });
    expect(after.document.getElementById('testBadge')?.textContent).toContain(
      'Connection not tested'
    );
    expect(after.document.getElementById('testBtn')?.textContent).toBe('Testing...');
    expect(requestId).not.toBe(oldRequestId);
    expect(requestId).toMatch(/^[a-f0-9]{32}$/);

    after.send({ type: 'testSuccess', requestId });
    expect(after.document.getElementById('testBadge')?.textContent).toContain('Test passed');
  });

  it.each([undefined, direct])(
    'clears invalid field markers when the wizard loads %j',
    (payload) => {
      const { document, send } = load();
      document.getElementById('testBtn')!.click();
      const name = document.getElementById('profileName')!;
      expect(name.getAttribute('aria-invalid')).toBe('true');
      send({ type: 'loadProfile', payload });
      expect(name.getAttribute('aria-invalid')).toBeNull();
    }
  );

  it('counts a successful retry after trusting the server certificate during the test', () => {
    const page = load();
    const { document, posted, send } = page;
    send({ type: 'init', testPolicy: 'block' });
    send({ type: 'loadProfile', payload: direct });
    const requestId = testConnection(page);
    send({ type: 'certificateState', requestId, payload: { pin: { sha256: 'ab'.repeat(32) } } });
    send({ type: 'testSuccess', requestId });

    expect(document.getElementById('testBadge')?.textContent).toContain('Test passed');
    document.getElementById('saveBtn')!.click();
    expect(posted.at(-1)).toMatchObject({ type: 'save' });
  });

  it.each([
    ['testSuccess', false],
    ['testError', false],
    ['testSuccess', true]
  ])('marks %s stale after a form edit, with certificate retry %s', (type, retry) => {
    const page = load();
    const { document, posted, send, window } = page;
    send({ type: 'init', testPolicy: 'block' });
    send({ type: 'loadProfile', payload: direct });
    const requestId = testConnection(page);
    const username = document.getElementById('username')!;
    username.value = 'different';
    username.dispatchEvent(new window.Event('input', { bubbles: true }));
    if (retry)
      send({ type: 'certificateState', requestId, payload: { pin: { sha256: 'ab'.repeat(32) } } });
    send({ type, requestId });

    expect(document.getElementById('testBadge')?.textContent).toContain('Edits since last test');
    expect(document.getElementById('status')?.textContent).toContain(
      'Test the current values again.'
    );
    document.getElementById('saveBtn')!.click();
    expect(posted.some(({ type }) => type === 'save')).toBe(false);
    send({ type: 'testSuccess', requestId: testConnection(page) });
    document.getElementById('saveBtn')!.click();
    expect(posted.at(-1)).toMatchObject({ type: 'save', payload: { username: 'different' } });
  });
});
