import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import nock from 'nock';
import * as vscode from 'vscode';

import { FMClient } from '../../../src/services/fmClient';
import { ProfileStore } from '../../../src/services/profileStore';
import { SecretStore } from '../../../src/services/secretStore';
import type { ConnectionProfile } from '../../../src/types/fm';
import { ConnectionWizardPanel } from '../../../src/webviews/connectionWizard';
import { handleSave } from '../../../src/webviews/connectionWizard/save';
import { handleTestConnection } from '../../../src/webviews/connectionWizard/testConnection';
import type { WizardContext } from '../../../src/webviews/connectionWizard/context';
import { InMemoryMemento, InMemorySecretStorage } from '../mocks';

const logger = { warn: vi.fn(), info: vi.fn(), debug: vi.fn(), error: vi.fn() };
const uiSource = readFileSync(
  path.resolve(__dirname, '../../../src/webviews/connectionWizard/ui/index.js'),
  'utf8'
);

const savedProfile: ConnectionProfile = {
  id: 'p-sales',
  name: 'Sales',
  authMode: 'direct',
  serverUrl: 'https://fm.example.test',
  database: 'Sales',
  username: 'tester',
  apiBasePath: '/fmi/data',
  apiVersionPath: 'vLatest',
  credentialScope: '11111111-1111-4111-8111-111111111111'
};

function harness(editingProfile?: ConnectionProfile) {
  const globalState = new InMemoryMemento();
  const secrets = new SecretStore(new InMemorySecretStorage() as never);
  const profileStore = new ProfileStore(globalState as never, new InMemoryMemento() as never);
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
    profileStore,
    secretStore: secrets,
    fmClient: client,
    logger,
    options: {},
    targetVersion: 1,
    disposed: false,
    savingProfileIds: new Set<string>(),
    editingProfile,
    certState: { legacy: false },
    templateOrigins: new Set()
  } as unknown as WizardContext;
  return { ctx, posted, globalState, profileStore, secrets };
}

afterEach(() => {
  nock.cleanAll();
  vi.restoreAllMocks();
});

describe('connection wizard .fmp12 and port 5003 handling', () => {
  it('tests a pasted .fmp12 database name against the hosted name without the suffix and says so', async () => {
    const { ctx, posted } = harness();
    const server = nock('https://fm.example.test')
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
      .reply(200, {
        response: { token: 'test-session-fixture' },
        messages: [{ code: '0', message: 'OK' }]
      })
      .delete('/fmi/data/vLatest/databases/Sales/sessions/test-session-fixture')
      .reply(200, { response: {}, messages: [{ code: '0', message: 'OK' }] });

    await handleTestConnection(ctx, {
      name: 'Test',
      authMode: 'direct',
      serverUrl: 'https://fm.example.test',
      database: 'Sales.fmp12',
      username: 'tester',
      password: 'typed fixture',
      apiBasePath: '/fmi/data',
      apiVersionPath: 'vLatest'
    });

    expect(server.isDone()).toBe(true);
    expect(posted).toContainEqual(
      expect.objectContaining({
        type: 'testSuccess',
        database: 'Sales',
        databaseNotice: expect.stringContaining('Removed .fmp12')
      })
    );
  });

  it('reuses the saved password and credential scope when an existing profile is edited with a pasted .fmp12 name', async () => {
    const { ctx, posted, profileStore, secrets } = harness(savedProfile);
    await profileStore.upsertProfile(savedProfile);
    await secrets.setPassword('p-sales.11111111-1111-4111-8111-111111111111', 'saved fixture');
    const server = nock('https://fm.example.test')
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
      .reply(200, {
        response: { token: 'test-session-fixture' },
        messages: [{ code: '0', message: 'OK' }]
      })
      .delete('/fmi/data/vLatest/databases/Sales/sessions/test-session-fixture')
      .reply(200, { response: {}, messages: [{ code: '0', message: 'OK' }] });

    const form = {
      name: 'Sales',
      authMode: 'direct' as const,
      serverUrl: 'https://fm.example.test',
      database: 'Sales.fmp12',
      username: 'tester',
      password: '',
      apiBasePath: '/fmi/data',
      apiVersionPath: 'vLatest'
    };
    await handleTestConnection(ctx, form);
    expect(server.isDone()).toBe(true);
    expect(posted.some((m) => m.type === 'testSuccess')).toBe(true);

    await handleSave(ctx, form);
    expect(posted.some((m) => m.type === 'saveError')).toBe(false);
    expect(posted).toContainEqual(
      expect.objectContaining({
        type: 'saveSuccess',
        database: 'Sales',
        databaseNotice: expect.stringContaining('Removed .fmp12')
      })
    );
    const stored = profileStore.listProfilesSync().find((p) => p.id === 'p-sales');
    expect(stored).toMatchObject({
      database: 'Sales',
      credentialScope: '11111111-1111-4111-8111-111111111111',
      retiredCredentialScopes: undefined
    });
    expect(await secrets.getPassword('p-sales.11111111-1111-4111-8111-111111111111')).toBe(
      'saved fixture'
    );
  });

  it('keeps a previously saved port-5003 profile visible in the list while refusing to save or test port 5003', async () => {
    const globalState = new InMemoryMemento();
    await globalState.update('filemakerDataApiTools.profiles', [
      { ...savedProfile, serverUrl: 'https://fm.example.test:5003' }
    ]);
    const store = new ProfileStore(globalState as never, new InMemoryMemento() as never);
    expect(store.listProfilesSync()).toHaveLength(1);
    expect(store.listProfilesSync()[0]?.serverUrl).toContain(':5003');
    await expect(
      store.upsertProfile({ ...savedProfile, serverUrl: 'https://fm.example.test:5003' })
    ).rejects.toThrow(/Port 5003/);

    const { ctx, posted } = harness();
    const server = nock('https://fm.example.test:5003')
      .get('/fmi/data/vLatest/productInfo')
      .reply(200, {});

    await handleTestConnection(ctx, {
      name: 'Test',
      authMode: 'direct',
      serverUrl: 'fm.example.test:5003',
      database: 'Sales',
      username: 'tester',
      password: 'typed fixture',
      apiBasePath: '/fmi/data',
      apiVersionPath: 'vLatest'
    });

    expect(server.isDone()).toBe(false);
    expect(posted).toContainEqual(
      expect.objectContaining({
        type: 'testError',
        field: 'serverUrl',
        message: expect.stringContaining('Port 5003 is the FileMaker client port.')
      })
    );
  });
});

// The page script is run in a real DOM (jsdom, which the designer-ui workspace installs).
interface DomElement {
  value: string;
  textContent: string | null;
  disabled: boolean;
  click(): void;
  dispatchEvent(event: unknown): boolean;
}
interface JsdomWindow {
  document: {
    getElementById(id: string): DomElement | null;
    querySelectorAll(selector: string): Array<{ remove(): void }>;
    dispatchEvent(event: unknown): boolean;
    body: { textContent: string | null };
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

describe.skipIf(!JSDOM)('connection wizard page Test → Save with a pasted .fmp12 name', () => {
  it.each(['block', 'warn'] as const)(
    'saves immediately after a successful test under testPolicy %s',
    (testPolicy) => {
      const dom = new (JSDOM as JsdomCtor)(wizardHtml(), {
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

      send({ type: 'init', testPolicy });
      for (const [id, value] of [
        ['profileName', 'Sales'],
        ['serverUrl', 'https://fm.example.test'],
        ['database', 'Sales.fmp12'],
        ['username', 'tester'],
        ['password', 'typed fixture']
      ] as Array<[string, string]>) {
        const el = window.document.getElementById(id)!;
        el.value = value;
        el.dispatchEvent(new window.Event('input', { bubbles: true }));
      }

      window.document.getElementById('testBtn')!.click();
      const requestId = posted.find(({ type }) => type === 'testConnection')?.requestId;
      expect(requestId).toBeDefined();
      send({
        type: 'testSuccess',
        requestId,
        message: 'Connection successful.',
        database: 'Sales',
        databaseNotice: 'Removed .fmp12: testing hosted database "Sales".'
      });

      expect(window.document.getElementById('database')!.value).toBe('Sales');
      expect(window.document.body.textContent).toContain('Removed .fmp12');

      window.document.getElementById('saveBtn')!.click();
      expect(posted.filter(({ type }) => type === 'save')).toHaveLength(1);
      expect(window.document.getElementById('status')?.textContent ?? '').not.toContain(
        'Save blocked'
      );
      expect(window.document.getElementById('saveAnywayBtn')).toBeNull();
    }
  );
});
