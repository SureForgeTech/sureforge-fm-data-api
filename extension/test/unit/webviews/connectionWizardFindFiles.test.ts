import { readFileSync } from 'node:fs';
import path from 'node:path';
import nock from 'nock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';

import * as certificateTrust from '../../../src/services/certificateTrust';
import { FMClient } from '../../../src/services/fmClient';
import { SecretStore } from '../../../src/services/secretStore';
import { ConnectionWizardPanel } from '../../../src/webviews/connectionWizard';
import type { WizardContext } from '../../../src/webviews/connectionWizard/context';
import { handleFindFiles } from '../../../src/webviews/connectionWizard/findFiles';
import { handleMessage } from '../../../src/webviews/connectionWizard/messages';
import { handleTestConnection } from '../../../src/webviews/connectionWizard/testConnection';
import { JSDOM, loadPage } from '../../helpers/jsdomPage';
import { InMemorySecretStorage } from '../mocks';

const uiSource = readFileSync(
  path.resolve(__dirname, '../../../src/webviews/connectionWizard/ui/index.js'),
  'utf8'
);
const logger = { warn: vi.fn(), info: vi.fn(), debug: vi.fn(), error: vi.fn() };
const HOST = 'https://fm.example.test';
const LIST = '/fmi/data/vLatest/databases';
const ok = (names: string[]) => ({
  response: { databases: names.map((name) => ({ name })) },
  messages: [{ code: '0', message: 'OK' }]
});
const denied = {
  response: {},
  messages: [{ code: '212', message: 'Invalid user account and/or password; please try again' }]
};
const form = {
  name: '',
  authMode: 'direct' as const,
  serverUrl: HOST,
  database: '',
  username: 'tester',
  password: 'typed fixture',
  apiBasePath: '/fmi/data',
  apiVersionPath: 'vLatest'
};

function harness(extra: Partial<WizardContext> = {}) {
  const secrets = new SecretStore(new InMemorySecretStorage() as never);
  const posted: Array<Record<string, unknown>> = [];
  const ctx = {
    panel: { webview: { postMessage: async (m: Record<string, unknown>) => posted.push(m) } },
    secretStore: secrets,
    fmClient: new FMClient(secrets, logger),
    profileStore: { listProfiles: async () => [] },
    logger,
    options: {},
    certState: { legacy: false },
    templateOrigins: new Set(),
    ...extra
  } as unknown as WizardContext;
  return { ctx, posted };
}

afterEach(() => {
  nock.cleanAll();
  vi.restoreAllMocks();
});

describe('Find my files: the extension side', () => {
  it('lists files, sorted, without sending the account to a server that does not ask for it', async () => {
    const authorization: unknown[] = [];
    nock(HOST)
      .get(LIST)
      .reply(function () {
        authorization.push(this.req.headers.authorization);
        return [200, ok(['Sales', 'Inventory'])];
      });
    const { ctx, posted } = harness();
    await handleFindFiles(ctx, form, 'r1');
    expect(posted).toEqual([
      { type: 'filesFound', files: ['Inventory', 'Sales'], requestId: 'r1' }
    ]);
    expect(authorization).toEqual([undefined]);
  });

  it('signs in for the list when the server filters it', async () => {
    const basic = `Basic ${Buffer.from('tester:typed fixture').toString('base64')}`;
    nock(HOST).get(LIST).reply(401, denied);
    nock(HOST, { reqheaders: { authorization: basic } })
      .get(LIST)
      .reply(200, ok(['Sales']));
    const { ctx, posted } = harness();
    await handleFindFiles(ctx, form, 'r1');
    expect(posted).toEqual([{ type: 'filesFound', files: ['Sales'], requestId: 'r1' }]);
  });

  it('tries a refused account once and never repeats the password in the answer', async () => {
    let calls = 0;
    nock(HOST)
      .get(LIST)
      .times(5)
      .reply(() => {
        calls++;
        return [401, denied];
      });
    const { ctx, posted } = harness();
    await handleFindFiles(ctx, form, 'r1');
    expect(calls).toBe(2);
    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({ type: 'filesError', requestId: 'r1' });
    expect(String(posted[0]!.message)).toMatch(/account|password/i);
    expect(JSON.stringify([posted, logger.warn.mock.calls])).not.toContain('typed fixture');
  });

  it('asks for a password when the server needs one', async () => {
    nock(HOST).get(LIST).reply(401, denied);
    const { ctx, posted } = harness();
    await handleFindFiles(ctx, { ...form, password: '' }, 'r1');
    expect(posted[0]).toMatchObject({ type: 'filesError', field: 'password' });
  });

  it('uses the saved password for the same server and account, and not for another server', async () => {
    const editing = { id: 'p1', ...form, name: 'Saved', database: 'Sales', password: undefined };
    const getPassword = vi.fn(async () => 'saved fixture');
    const extra = {
      editingProfile: editing,
      secretStore: { getPassword }
    } as unknown as Partial<WizardContext>;
    const basic = `Basic ${Buffer.from('tester:saved fixture').toString('base64')}`;
    nock(HOST).get(LIST).reply(401, denied);
    nock(HOST, { reqheaders: { authorization: basic } })
      .get(LIST)
      .reply(200, ok(['Sales']));
    const same = harness(extra);
    await handleFindFiles(same.ctx, { ...form, password: '', database: 'Other' }, 'r1');
    expect(same.posted[0]).toMatchObject({ type: 'filesFound' });

    getPassword.mockClear();
    nock('https://elsewhere.example.test').get(LIST).reply(401, denied);
    const moved = harness(extra);
    await handleFindFiles(
      moved.ctx,
      { ...form, password: '', serverUrl: 'https://elsewhere.example.test' },
      'r2'
    );
    expect(getPassword).not.toHaveBeenCalled();
    expect(moved.posted.at(-1)).toMatchObject({ type: 'filesError' });
  });

  it('asks before contacting an address that came from the workspace', async () => {
    const list = nock(HOST)
      .get(LIST)
      .reply(200, ok(['Sales']));
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValueOnce(undefined);
    const { ctx, posted } = harness({ templateOrigins: new Set([HOST]) });
    await handleFindFiles(ctx, form, 'r1');
    expect(list.isDone()).toBe(false);
    expect(posted[0]).toMatchObject({ type: 'filesError' });
  });

  it('stops when another connection is opened while the address is being confirmed', async () => {
    const list = nock(HOST).get(LIST).reply(401, denied);
    const { ctx, posted } = harness({ targetVersion: 1, templateOrigins: new Set([HOST]) });
    vi.mocked(vscode.window.showWarningMessage).mockImplementationOnce(async () => {
      // The other connection skips certificate checks. This search must not inherit that.
      Object.assign(ctx, { targetVersion: 2, certState: { legacy: true } });
      return 'Continue' as never;
    });
    await handleFindFiles(ctx, form, 'r1');
    expect(list.isDone()).toBe(false);
    expect(posted).toEqual([expect.objectContaining({ type: 'filesError', requestId: 'r1' })]);
    expect(ctx.certState).toEqual({ legacy: true });
  });

  it('does not send a password after another connection is opened or the saved one is cleared', async () => {
    for (const change of ['opened', 'cleared'] as const) {
      const getPassword = vi.fn(async () => undefined as string | undefined);
      const { ctx, posted } = harness({
        targetVersion: 1,
        secretStore: { getPassword },
        editingProfile: { id: 'p1', ...form, name: 'Saved', database: 'Sales' }
      } as unknown as Partial<WizardContext>);
      let calls = 0;
      nock(HOST)
        .get(LIST)
        .times(2)
        .reply(() => {
          calls++;
          expect(getPassword).not.toHaveBeenCalled();
          if (change === 'opened') Object.assign(ctx, { targetVersion: 2 });
          return [401, denied];
        });
      await handleFindFiles(ctx, change === 'opened' ? form : { ...form, password: '' }, 'r1');
      expect(calls).toBe(1);
      expect(posted.at(-1)).toMatchObject({ type: 'filesError' });
      nock.cleanAll();
    }
  });

  it('stops when another connection is opened during the first message or a retry', async () => {
    const failure = Object.assign(new Error('self-signed certificate'), {
      code: 'DEPTH_ZERO_SELF_SIGNED_CERT'
    });
    for (const [run, during] of [
      [handleTestConnection, 'testStarted'],
      [handleTestConnection, 'certificateState'],
      [handleFindFiles, 'certificateState']
    ] as const) {
      const { ctx, posted } = harness({ targetVersion: 1 });
      const send = ctx.panel.webview.postMessage.bind(ctx.panel.webview);
      let opened = false;
      ctx.panel.webview.postMessage = async (message: { type?: string }) => {
        if (message.type === during && !opened) {
          opened = true;
          // The same server, but this connection skips certificate checks.
          Object.assign(ctx, { targetVersion: 2, certState: { legacy: true } });
        }
        return send(message);
      };
      const trust = vi
        .spyOn(certificateTrust, 'reviewAndTrustCertificate')
        .mockResolvedValue({ sha256: 'AA', allowExpired: false } as never);
      let after = 0;
      nock(HOST)
        .persist()
        .get(/.*/)
        .reply(() => {
          if (opened) after++;
          return [401, denied];
        });
      if (during === 'certificateState') {
        nock.cleanAll();
        nock(HOST).get(/.*/).replyWithError(failure);
        nock(HOST)
          .persist()
          .get(/.*/)
          .reply(() => {
            after++;
            return [401, denied];
          });
      }
      await run(ctx, { ...form, name: 'Sales', database: 'Sales' }, 'r1');
      expect(opened).toBe(true);
      expect(after).toBe(0);
      expect(String(posted.at(-1)!.message)).toContain('Another connection was opened');
      trust.mockRestore();
      nock.cleanAll();
    }
  });

  it('stops when the address changes while it waits, and keeps what is trusted for the new one', async () => {
    const trusted = { pin: { sha256: 'BB', allowExpired: false }, legacy: false };
    const other = 'https://other.example.test';
    const moveOn = async (ctx: WizardContext) => {
      await handleMessage(ctx, {
        type: 'addressChanged',
        payload: { authMode: 'direct', serverUrl: other }
      });
      Object.assign(ctx, { certificateTarget: other, certState: trusted });
    };
    const failure = Object.assign(new Error('self-signed certificate'), {
      code: 'DEPTH_ZERO_SELF_SIGNED_CERT'
    });
    const trust = vi
      .spyOn(certificateTrust, 'reviewAndTrustCertificate')
      .mockResolvedValue({ sha256: 'AA', allowExpired: false } as never);
    for (const run of [handleFindFiles, handleTestConnection]) {
      for (const during of ['confirmation', 'retry'] as const) {
        let after = 0;
        if (during === 'retry') nock(HOST).get(/.*/).replyWithError(failure);
        nock(HOST)
          .persist()
          .get(/.*/)
          .reply(() => {
            after++;
            return [401, denied];
          });
        const { ctx, posted } = harness({
          targetVersion: 1,
          ...(during === 'confirmation' ? { templateOrigins: new Set([HOST]) } : {})
        });
        if (during === 'confirmation') {
          vi.mocked(vscode.window.showWarningMessage).mockImplementationOnce(async () => {
            await moveOn(ctx);
            return 'Continue' as never;
          });
        } else {
          const send = ctx.panel.webview.postMessage.bind(ctx.panel.webview);
          let moved = false;
          ctx.panel.webview.postMessage = async (message: { type?: string }) => {
            if (message.type === 'certificateState' && !moved) {
              moved = true;
              await moveOn(ctx);
            }
            return send(message);
          };
        }
        await run(ctx, { ...form, name: 'Sales', database: 'Sales' }, 'r1');
        expect(ctx.certState).toEqual(trusted);
        expect(after).toBe(0);
        expect(String(posted.at(-1)!.message)).toContain('the address changed');
        nock.cleanAll();
      }
    }
    trust.mockRestore();
  });

  it('leaves nothing between checking the address and clearing its certificate', async () => {
    const trusted = { pin: { sha256: 'BB', allowExpired: false }, legacy: false };
    for (const run of [handleFindFiles, handleTestConnection]) {
      nock(HOST).persist().get(/.*/).reply(401, denied);
      const { ctx } = harness({
        certificateTarget: 'https://old.example.test',
        certState: { pin: { sha256: 'AA', allowExpired: false }, legacy: false }
      });
      let asked = false;
      // Another handler that runs at the very next chance trusts a new address.
      const guard = () => {
        if (!asked) queueMicrotask(() => Object.assign(ctx, { certState: trusted }));
        asked = true;
        return true;
      };
      await run(ctx, { ...form, name: 'Sales', database: 'Sales' }, 'r1', false, guard);
      expect(ctx.certState).toEqual(trusted);
      nock.cleanAll();
    }
  });

  it('drops a certificate decision once the form shows another address or connection', async () => {
    const trust = vi.spyOn(certificateTrust, 'reviewAndTrustCertificate');
    const failure = Object.assign(new Error('self-signed certificate'), {
      code: 'DEPTH_ZERO_SELF_SIGNED_CERT'
    });
    for (const run of [handleFindFiles, handleTestConnection]) {
      for (const change of ['address', 'connection'] as const) {
        nock(HOST).get(/.*/).times(3).replyWithError(failure);
        const { ctx, posted } = harness({ targetVersion: 1 });
        trust.mockImplementationOnce(async () => {
          if (change === 'connection') Object.assign(ctx, { targetVersion: 2 });
          else
            await handleMessage(ctx, {
              type: 'addressChanged',
              payload: { authMode: 'direct', serverUrl: 'https://other.example.test' }
            });
          return { sha256: 'AA', allowExpired: false } as never;
        });
        await run(ctx, { ...form, name: 'Sales', database: 'Sales' }, 'r1');
        expect(trust).toHaveBeenCalled();
        expect(ctx.certState).toEqual({ legacy: false });
        expect(posted.some((m) => m.type === 'certificateState')).toBe(false);
        trust.mockClear();
        nock.cleanAll();
      }
    }
  });

  it('runs only the next steps it knows', async () => {
    const run = vi.mocked(vscode.commands.executeCommand);
    run.mockClear();
    const { ctx } = harness();
    await handleMessage(ctx, { type: 'nextStep', step: 'workbench.action.closeWindow' });
    expect(run).not.toHaveBeenCalled();
    await handleMessage(ctx, { type: 'nextStep', step: 'build' });
    expect(run).toHaveBeenCalledWith('filemakerDataApiTools.createFmWebApp', {
      source: 'filemaker'
    });
  });
});

describe.skipIf(!JSDOM)('Find my files: the page', () => {
  beforeEach(() => vi.clearAllMocks());

  function load() {
    const webview = {
      html: '',
      cspSource: 'x',
      asWebviewUri: (u: unknown) => u,
      postMessage: vi.fn(async () => true),
      onDidReceiveMessage: vi.fn(() => ({ dispose: vi.fn() }))
    };
    vi.mocked(vscode.window.createWebviewPanel).mockReturnValue({
      webview,
      onDidDispose: vi.fn(() => ({ dispose: vi.fn() })),
      reveal: vi.fn(),
      dispose: vi.fn()
    } as never);
    (ConnectionWizardPanel as unknown as { currentPanel: unknown }).currentPanel = undefined;
    ConnectionWizardPanel.createOrShow(
      { extensionUri: { fsPath: '/ext' } } as never,
      {} as never,
      {} as never,
      {} as never,
      logger as never
    );
    const page = loadPage(webview.html, uiSource);
    const el = (id: string) => page.document.getElementById(id)!;
    const type = (id: string, value: string) => {
      el(id).value = value;
      el(id).dispatchEvent(new page.window.Event('input', { bubbles: true }));
    };
    const last = (kind: string) => page.posted.filter((m) => m.type === kind).at(-1);
    page.send({ type: 'init', testPolicy: 'warn' });
    page.send({ type: 'loadProfile' });
    return { ...page, el, type, last };
  }

  function signInAndList(files: string[]) {
    const page = load();
    page.type('serverUrl', HOST);
    page.type('username', 'tester');
    page.type('password', 'typed fixture');
    page.el('findFilesBtn').click();
    page.send({ type: 'filesFound', files, requestId: page.last('findFiles')!.requestId });
    return page;
  }

  it('picking a file fills in the file and a connection name, and shows markup as plain text', () => {
    const page = signInAndList(['<b>Sales</b>', 'Inventory']);
    const choices = Array.from(page.el('fileList').querySelectorAll('input'));
    expect(choices.map((c) => c.value)).toEqual(['<b>Sales</b>', 'Inventory']);
    expect(page.el('fileList').querySelector('b')).toBeNull();
    choices[1]!.click();
    expect(page.el('database').value).toBe('Inventory');
    expect(page.el('profileName').value).toBe('Inventory');
    page.type('profileName', 'Warehouse');
    page.el('fileList').querySelectorAll('input')[0]!.click();
    expect(page.el('profileName').value).toBe('Warehouse');
  });

  it('chooses the only file, and drops the list when the account changes', () => {
    const page = signInAndList(['Sales']);
    expect(page.el('database').value).toBe('Sales');
    page.type('username', 'someone-else');
    expect(page.el('fileList').classList.contains('hidden')).toBe(true);
  });

  it('ignores an answer for sign-in details that changed while it was looking', () => {
    const page = load();
    page.type('serverUrl', HOST);
    page.el('findFilesBtn').click();
    const { requestId } = page.last('findFiles')!;
    page.type('serverUrl', 'https://other.example.test');
    page.send({ type: 'filesFound', files: ['Sales'], requestId });
    expect(page.el('database').value).toBe('');
    expect(page.el('fileList').querySelectorAll('input')).toHaveLength(0);
  });

  it('filters a long list without counting it as an edit', () => {
    const page = signInAndList(Array.from({ length: 12 }, (_, i) => `File ${i}`));
    expect(page.el('fileFilterField').classList.contains('hidden')).toBe(false);
    page.type('fileFilter', '11');
    expect(page.el('fileList').querySelectorAll('input')).toHaveLength(1);
  });

  it('Connect tests, saves and connects in one click, then offers the next steps', () => {
    const page = signInAndList(['Sales']);
    page.el('connectBtn').click();
    expect(page.last('save')).toBeUndefined();
    page.send({
      type: 'testSuccess',
      requestId: page.last('testConnection')!.requestId,
      database: 'Sales',
      layoutCount: 14
    });
    expect(page.last('save')).toMatchObject({ connect: true, payload: { database: 'Sales' } });
    expect(page.el('testBtn').disabled).toBe(true);
    page.send({ type: 'saveSuccess', database: 'Sales', connecting: true });
    expect(page.el('connectBtn').disabled).toBe(true);
    page.send({ type: 'connected', name: 'Sales' });
    expect(page.el('nextSteps').classList.contains('hidden')).toBe(false);
    expect(page.el('nextStepsText').textContent).toContain('14 layouts');
    expect(page.el('testBtn').disabled).toBe(false);
    expect(page.el('connectBtn').disabled).toBe(false);
  });

  it('Connect is ready again when saving hands over to the app wizard', () => {
    const page = signInAndList(['Sales']);
    page.el('connectBtn').click();
    page.send({ type: 'testSuccess', requestId: page.last('testConnection')!.requestId });
    page.send({ type: 'saveSuccess', database: 'Sales' });
    expect(page.el('connectBtn').disabled).toBe(false);
    expect(page.el('connectBtn').textContent).toBe('Connect');
  });

  it('a late failure from an older test does not stop Connect', () => {
    const page = signInAndList(['Sales']);
    page.el('connectBtn').click();
    page.send({ type: 'testError', requestId: 'older', message: 'Old problem' });
    page.send({ type: 'testSuccess', requestId: page.last('testConnection')!.requestId });
    expect(page.last('save')).toMatchObject({ connect: true });
  });

  it('Save waits for a Connect that is under way, so one connection is stored once', () => {
    const page = signInAndList(['Sales']);
    page.el('saveBtn').click();
    const saveAnyway = page.el('saveAnywayBtn');
    page.el('connectBtn').click();
    page.el('saveBtn').click();
    saveAnyway.click();
    expect(page.last('save')).toBeUndefined();
    page.send({ type: 'testSuccess', requestId: page.last('testConnection')!.requestId });
    expect(page.posted.filter((m) => m.type === 'save')).toHaveLength(1);
    expect(page.last('save')).toMatchObject({ connect: true });
  });

  it('Connect waits for a save that is under way', () => {
    const page = signInAndList(['Sales']);
    page.el('testBtn').click();
    page.send({ type: 'testSuccess', requestId: page.last('testConnection')!.requestId });
    page.el('saveBtn').click();
    expect(page.last('save')!.connect).toBeUndefined();
    expect(page.el('connectBtn').disabled).toBe(true);
    page.send({ type: 'saveSuccess', database: 'Sales' });
    expect(page.el('connectBtn').disabled).toBe(false);
  });

  it('Save and Test wait while Connect is under way, so nothing is stored twice', () => {
    const page = signInAndList(['Sales']);
    page.el('connectBtn').click();
    page.el('saveBtn').click();
    page.el('testBtn').click();
    page.send({ type: 'testSuccess', requestId: page.last('testConnection')!.requestId });
    page.el('saveBtn').click();
    page.el('testBtn').click();
    expect(page.posted.filter((message) => message.type === 'save')).toHaveLength(1);
    expect(page.posted.filter((message) => message.type === 'testConnection')).toHaveLength(1);
    page.send({ type: 'saveSuccess', database: 'Sales', connecting: true });
    page.send({ type: 'connected', name: 'Sales' });
    expect(page.el('saveBtn').disabled).toBe(false);
    expect(page.el('testBtn').disabled).toBe(false);
  });

  it('asks for the password again when another file is picked for a saved connection', () => {
    const page = signInAndList(['Sales', 'Inventory']);
    page.send({
      type: 'loadProfile',
      payload: { ...form, name: 'Sales', database: 'Sales', password: undefined },
      hasPassword: true
    });
    expect(page.el('password').getAttribute('placeholder')).toContain('(saved)');
    page.el('database').value = 'Inventory';
    page.el('database').dispatchEvent(new page.window.Event('input', { bubbles: true }));
    expect(page.el('password').getAttribute('placeholder')).toBe('Enter the password again');
  });

  it('a failed sign-in stops Connect and saves nothing', () => {
    const page = signInAndList(['Sales']);
    page.el('connectBtn').click();
    page.send({
      type: 'testError',
      requestId: page.last('testConnection')!.requestId,
      message: 'Wrong password'
    });
    expect(page.last('save')).toBeUndefined();
    expect(page.el('connectBtn').disabled).toBe(false);
    page.el('testBtn').click();
    page.send({ type: 'testSuccess', requestId: page.last('testConnection')!.requestId });
    expect(page.last('save')).toBeUndefined();
  });
});
