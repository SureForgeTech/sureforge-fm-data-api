import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import nock from 'nock';
import * as vscode from 'vscode';

import { FMClient } from '../../../src/services/fmClient';
import { SecretStore } from '../../../src/services/secretStore';
import { ConnectionWizardPanel } from '../../../src/webviews/connectionWizard';
import { handleTestConnection } from '../../../src/webviews/connectionWizard/testConnection';
import type { WizardContext } from '../../../src/webviews/connectionWizard/context';
import { InMemorySecretStorage } from '../mocks';

const logger = { warn: vi.fn(), info: vi.fn(), debug: vi.fn(), error: vi.fn() };
const uiSource = readFileSync(
  path.resolve(__dirname, '../../../src/webviews/connectionWizard/ui/index.js'),
  'utf8'
);

function harness() {
  const secrets = new SecretStore(new InMemorySecretStorage() as never);
  const client = new FMClient(secrets, logger);
  const posted: Array<Record<string, unknown>> = [];
  const ctx = {
    panel: {
      webview: {
        postMessage: async (message: Record<string, unknown>) => {
          posted.push(message);
        }
      }
    },
    secretStore: secrets,
    fmClient: client,
    logger,
    options: {},
    certState: { legacy: false },
    templateOrigins: new Set()
  } as unknown as WizardContext;
  return { ctx, posted };
}

function mockSignIn(baseUrl: string, calls: string[]) {
  return nock(baseUrl)
    .get('/fmi/data/vLatest/productInfo')
    .reply(200, {
      response: { productInfo: { name: 'FileMaker Server', version: '21' } },
      messages: [{ code: '0', message: 'OK' }]
    })
    .get('/fmi/data/vLatest/databases')
    .reply(200, {
      response: { databases: [{ name: 'Sales' }] },
      messages: [{ code: '0', message: 'OK' }]
    })
    .post('/fmi/data/vLatest/databases/Sales/sessions')
    .reply(200, () => {
      calls.push('signIn');
      return {
        response: { token: 'probe-session-token' },
        messages: [{ code: '0', message: 'OK' }]
      };
    })
    .delete('/fmi/data/vLatest/databases/Sales/sessions/probe-session-token')
    .reply(200, () => {
      calls.push('signOut');
      return { response: {}, messages: [{ code: '0', message: 'OK' }] };
    });
}

const form = {
  name: 'Test',
  authMode: 'direct' as const,
  serverUrl: 'https://fm.example.test',
  database: 'Sales',
  username: 'tester',
  password: 'typed fixture',
  apiBasePath: '/fmi/data',
  apiVersionPath: 'vLatest'
};

afterEach(() => {
  nock.cleanAll();
  vi.restoreAllMocks();
});

describe('connection test privilege-set probe (#834)', () => {
  it('lists layouts and scripts before closing the session and summarizes what the account can use', async () => {
    const { ctx, posted } = harness();
    const calls: string[] = [];
    const server = mockSignIn('https://fm.example.test', calls)
      .get('/fmi/data/vLatest/databases/Sales/layouts')
      .reply(200, () => {
        calls.push('layouts');
        return {
          response: {
            layouts: ['Contacts', 'Invoices', 'Events', 'Secret Fourth Layout'].map((name) => ({
              name
            }))
          },
          messages: [{ code: '0', message: 'OK' }]
        };
      })
      .get('/fmi/data/vLatest/databases/Sales/scripts')
      .reply(200, () => {
        calls.push('scripts');
        return {
          response: { scripts: [{ name: 'After Save' }, { name: 'Notify Owner' }] },
          messages: [{ code: '0', message: 'OK' }]
        };
      });

    await handleTestConnection(ctx, form);

    expect(server.isDone()).toBe(true);
    expect(calls).toEqual(['signIn', 'layouts', 'scripts', 'signOut']);
    const success = posted.find((m) => m.type === 'testSuccess');
    expect(success).toBeDefined();
    const message = String(success?.message);
    expect(message).toContain('Connection successful.');
    expect(message).toMatch(/4 layouts/);
    expect(message).toContain('Contacts');
    expect(message).toContain('Invoices');
    expect(message).toContain('Events');
    expect(message).not.toContain('Secret Fourth Layout');
    expect(message).toMatch(/2 scripts/);
  });

  it('explains an empty layout list in FileMaker privilege-set terms even when script listing is denied', async () => {
    const { ctx, posted } = harness();
    const calls: string[] = [];
    const server = mockSignIn('https://fm.example.test', calls)
      .get('/fmi/data/vLatest/databases/Sales/layouts')
      .reply(200, {
        response: { layouts: [] },
        messages: [{ code: '0', message: 'OK' }]
      })
      .get('/fmi/data/vLatest/databases/Sales/scripts')
      .reply(200, {
        response: {},
        messages: [{ code: '9', message: 'Not enough privileges' }]
      });

    await handleTestConnection(ctx, form);

    expect(server.isDone()).toBe(true);
    expect(calls).toEqual(['signIn', 'signOut']);
    const success = posted.find((m) => m.type === 'testSuccess');
    expect(success).toBeDefined();
    const message = String(success?.message);
    expect(message).toMatch(/signed in/i);
    expect(message).toMatch(/no layouts/i);
    expect(message).toContain('fmrest');
    expect(message).toMatch(/privilege set/i);
    expect(message).not.toMatch(/certificate/i);
  });

  it('keeps a successful sign-in successful when the layout probe itself fails', async () => {
    const { ctx, posted } = harness();
    const calls: string[] = [];
    const server = mockSignIn('https://fm.example.test', calls)
      .get('/fmi/data/vLatest/databases/Sales/layouts')
      .reply(500, { response: {}, messages: [{ code: '500', message: 'Probe boom' }] })
      .get('/fmi/data/vLatest/databases/Sales/scripts')
      .reply(200, { response: { scripts: [] }, messages: [{ code: '0', message: 'OK' }] });

    await handleTestConnection(ctx, form);

    expect(server.isDone()).toBe(true);
    expect(calls).toEqual(['signIn', 'signOut']);
    expect(posted.some((m) => m.type === 'testError')).toBe(false);
    const success = posted.find((m) => m.type === 'testSuccess');
    expect(success).toBeDefined();
    expect(String(success?.message)).toMatch(/signed in|Connection successful/i);
    expect(String(success?.message)).toMatch(/layout/i);
    expect(String(success?.message)).not.toMatch(/certificate problem|not trusted/i);
  });
});

// The page script is run in a real DOM (jsdom, which the designer-ui workspace installs).
interface DomElement {
  value: string;
  open: boolean;
  click(): void;
  closest(selector: string): DomElement | null;
  getAttribute(name: string): string | null;
  dispatchEvent(event: unknown): boolean;
}
interface JsdomWindow {
  document: {
    getElementById(id: string): DomElement | null;
    querySelector(selector: string): DomElement | null;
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

function wizardHtml(): string {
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
    logger as never
  );
  return (
    vi.mocked(vscode.window.createWebviewPanel).mock.results.at(-1)?.value as {
      webview: { html: string };
    }
  ).webview.html;
}

describe.skipIf(!JSDOM)('connection wizard first screen vs Advanced (#834)', () => {
  function load() {
    const dom = new (JSDOM as JsdomCtor)(wizardHtml(), {
      runScripts: 'outside-only',
      url: 'https://wizard.invalid/'
    });
    const { window } = dom;
    window.document.querySelectorAll('script[src]').forEach((script) => script.remove());
    (window as unknown as { acquireVsCodeApi: () => unknown }).acquireVsCodeApi = () => ({
      postMessage: () => undefined
    });
    window.eval(uiSource);
    window.document.dispatchEvent(new window.Event('DOMContentLoaded'));
    const send = (data: unknown) =>
      window.dispatchEvent(
        new window.MessageEvent('message', { data, origin: window.location.origin })
      );
    return { document: window.document, send };
  }

  it('keeps host, file, account and password on the first screen with Direct/Proxy and proxy fields in Advanced', () => {
    const { document } = load();
    for (const id of ['profileName', 'serverUrl', 'database', 'username', 'password']) {
      expect(document.getElementById(id)!.closest('details'), id).toBeNull();
    }
    const advanced = document.querySelector('details.advanced-toggle')!;
    for (const id of [
      'modeDirectBtn',
      'modeProxyBtn',
      'proxyFields',
      'apiBasePath',
      'apiVersionPath'
    ]) {
      expect(document.getElementById(id)!.closest('details'), id).toBe(advanced);
    }
    expect(document.getElementById('modeDirectBtn')!.getAttribute('aria-pressed')).toBe('true');
    expect(advanced.open).toBe(false);
  });

  it('opens Advanced when Proxy is chosen or a saved proxy profile is loaded', () => {
    const { document, send } = load();
    const advanced = document.querySelector('details.advanced-toggle')!;
    document.getElementById('modeProxyBtn')!.click();
    expect(advanced.open).toBe(true);

    advanced.open = false;
    send({
      type: 'loadProfile',
      payload: {
        id: 'p1',
        name: 'Proxy',
        authMode: 'proxy',
        serverUrl: 'https://fm.example.test',
        proxyEndpoint: 'https://proxy.example.test/fm',
        database: 'Sales',
        apiBasePath: '/fmi/data',
        apiVersionPath: 'vLatest'
      }
    });
    expect(advanced.open).toBe(true);
  });
});
