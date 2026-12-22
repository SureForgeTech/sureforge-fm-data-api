import { readFileSync } from 'fs';
import path from 'path';
import * as vscode from 'vscode';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LayoutWorkspacePanel } from '../../src/webviews/layoutWorkspace';
import { JSDOM, type DomElement } from '../helpers/jsdomPage';

let dispose: () => void;
let receive: (message: unknown) => void;
let dom: InstanceType<NonNullable<typeof JSDOM>> | undefined;
const context = {
  extensionUri: { fsPath: '/extension' },
  subscriptions: []
} as unknown as vscode.ExtensionContext;
const client = readFileSync(
  path.resolve(__dirname, '../../src/webviews/layoutWorkspace/ui/main.js'),
  'utf8'
);

const metadata = {
  fieldMetaData: [
    { name: 'Email', type: 'normal', result: 'text' },
    { name: ' Full Name ', type: 'normal', result: 'text' },
    { name: 'Photo', type: 'normal', result: 'container' }
  ],
  portalMetaData: {
    'Phone Numbers': [{ name: 'Phone Numbers::Number', type: 'normal', result: 'text' }]
  },
  valueLists: [{ name: 'Colors', values: [{ value: 'Red' }, { value: 'Blue' }] }]
};

function fixture() {
  const profile = { id: 'profile-a', name: 'Dev Events', database: 'Events' };
  const otherProfile = { id: 'profile-b', name: 'Staging Events', database: 'Staging' };
  const profileStore = {
    getProfile: vi.fn(async (id: string) =>
      id === profile.id ? profile : id === otherProfile.id ? otherProfile : undefined
    ),
    listProfiles: vi.fn(async () => [profile, otherProfile]),
    getActiveProfileId: vi.fn(() => profile.id)
  };
  const fmClient = {
    getLayoutMetadata: vi.fn(async () => metadata),
    listRecords: vi.fn(async () => ({
      data: [
        {
          recordId: '1',
          modId: '0',
          fieldData: { Email: 'ada@example.com', ' Full Name ': 'Ada' }
        },
        { recordId: '2', fieldData: { Email: 'grace@example.com' } }
      ],
      dataInfo: { foundCount: 42, returnedCount: 2 }
    })),
    listLayouts: vi.fn(async () => ['Customers', 'Orders'])
  };
  const logger = { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() };
  const webview = {
    html: '',
    cspSource: 'vscode-resource:',
    asWebviewUri: (uri: unknown) => String(uri),
    onDidReceiveMessage: (listener: typeof receive) => {
      receive = listener;
    },
    postMessage: vi.fn(async () => true)
  };
  const panel = {
    webview,
    reveal: vi.fn(),
    onDidDispose: (listener: () => void) => {
      dispose = listener;
    },
    dispose: vi.fn(() => dispose())
  };
  vi.mocked(vscode.window.createWebviewPanel).mockReturnValue(panel as never);
  return { panel, webview, profile, otherProfile, profileStore, fmClient, logger };
}

type Webview = ReturnType<typeof fixture>['webview'];

/** The messages the host posted to the page, of one type. */
function posted(webview: Webview, type: string): Array<{ type: string; payload?: never }> {
  return webview.postMessage.mock.calls
    .map((call: unknown[]) => call[0] as { type: string; payload?: never })
    .filter((message) => message.type === type);
}

function browser(html: string) {
  if (!JSDOM) throw new Error('jsdom is required');
  dom = new JSDOM(html, { runScripts: 'outside-only', url: 'https://panel.invalid/' });
  const sent = vi.fn();
  Object.assign(dom.window, { acquireVsCodeApi: () => ({ postMessage: sent }) });
  dom.window.eval(client);
  return {
    window: dom.window,
    document: dom.window.document as typeof dom.window.document & {
      querySelector(selector: string): DomElement | null;
    },
    sent
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});
afterEach(() => {
  dispose?.();
  if (dom) (dom.window as unknown as { close(): void }).close();
  dom = undefined;
});

describe('Layout workspace', () => {
  it('holds one connection and layout, and reads the layout metadata once', async () => {
    const { webview, profile, profileStore, fmClient, logger } = fixture();
    LayoutWorkspacePanel.createOrShow(context, profileStore as never, fmClient as never, logger, {
      profileId: profile.id,
      layout: 'Customers'
    });
    receive({ type: 'ready' });
    await vi.waitFor(() => expect(posted(webview, 'fields')).toHaveLength(1));
    expect(fmClient.getLayoutMetadata).toHaveBeenCalledTimes(1);
    expect(fmClient.getLayoutMetadata).toHaveBeenCalledWith(profile, 'Customers', {
      recordHistory: false
    });
    expect(posted(webview, 'init')[0]!.payload).toMatchObject({
      profileName: 'Dev Events',
      layout: 'Customers',
      tab: 'fields',
      limit: 20,
      offset: 1
    });
    const fields = posted(webview, 'fields')[0]!.payload as unknown as {
      fields: Array<{ name: string }>;
      portals: unknown;
      valueLists: unknown;
    };
    expect(fields.fields.map((field) => field.name)).toEqual(['Email', ' Full Name ', 'Photo']);
    expect(fields.portals).toEqual([{ name: 'Phone Numbers', fields: ['Phone Numbers::Number'] }]);
    expect(fields.valueLists).toEqual([{ name: 'Colors', values: ['Red', 'Blue'] }]);

    // Asking again for the same layout is answered from the one read.
    receive({ type: 'ready' });
    await vi.waitFor(() => expect(posted(webview, 'fields')).toHaveLength(2));
    expect(fmClient.getLayoutMetadata).toHaveBeenCalledTimes(1);
  });

  it('retargets the open panel when another layout is selected, keeping connection and layout paired', async () => {
    const { webview, profile, otherProfile, profileStore, fmClient, logger } = fixture();
    LayoutWorkspacePanel.createOrShow(context, profileStore as never, fmClient as never, logger, {
      profileId: profile.id,
      layout: 'Customers'
    });
    receive({ type: 'ready' });
    await vi.waitFor(() => expect(posted(webview, 'fields')).toHaveLength(1));

    LayoutWorkspacePanel.createOrShow(context, profileStore as never, fmClient as never, logger, {
      profileId: otherProfile.id,
      layout: 'Orders',
      preserveFocus: true
    });
    await vi.waitFor(() => expect(posted(webview, 'fields')).toHaveLength(2));
    expect(posted(webview, 'init')[1]!.payload).toMatchObject({
      profileName: 'Staging Events',
      layout: 'Orders'
    });
    expect(fmClient.getLayoutMetadata).toHaveBeenLastCalledWith(otherProfile, 'Orders', {
      recordHistory: false
    });
  });

  it('browses records without a find body', async () => {
    const { webview, profile, profileStore, fmClient, logger } = fixture();
    LayoutWorkspacePanel.createOrShow(context, profileStore as never, fmClient as never, logger, {
      profileId: profile.id,
      layout: 'Customers'
    });
    receive({ type: 'browse', offset: 21, limit: 10 });
    await vi.waitFor(() => expect(posted(webview, 'records')).toHaveLength(1));
    // Exactly limit and offset: no find body is sent.
    expect(fmClient.listRecords).toHaveBeenCalledWith(profile, 'Customers', {
      limit: 10,
      offset: 21
    });
    const records = posted(webview, 'records')[0]!.payload as unknown as {
      offset: number;
      limit: number;
      foundCount: number;
      returnedCount: number;
      records: unknown[];
    };
    expect(records).toMatchObject({ offset: 21, limit: 10, foundCount: 42, returnedCount: 2 });
    expect(records.records[0]).toEqual({
      recordId: '1',
      modId: '0',
      fields: { Email: 'ada@example.com', ' Full Name ': 'Ada' }
    });
    expect(records.records[1]).toEqual({
      recordId: '2',
      fields: { Email: 'grace@example.com' }
    });
  });

  it('clamps a browse request to the pages FileMaker can answer', async () => {
    const { profile, profileStore, fmClient, logger } = fixture();
    LayoutWorkspacePanel.createOrShow(context, profileStore as never, fmClient as never, logger, {
      profileId: profile.id,
      layout: 'Customers'
    });
    receive({ type: 'browse', offset: 0, limit: 5000 });
    await vi.waitFor(() =>
      expect(fmClient.listRecords).toHaveBeenCalledWith(profile, 'Customers', {
        limit: 100,
        offset: 1
      })
    );
  });

  it('opens the existing find and script surfaces for the same connection and layout', async () => {
    const { profile, profileStore, fmClient, logger } = fixture();
    LayoutWorkspacePanel.createOrShow(context, profileStore as never, fmClient as never, logger, {
      profileId: profile.id,
      layout: 'Customers'
    });
    receive({ type: 'openFind' });
    await vi.waitFor(() =>
      expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
        'filemakerDataApiTools.openQueryBuilder',
        { profileId: profile.id, layout: 'Customers' }
      )
    );
    receive({ type: 'openScripts' });
    await vi.waitFor(() =>
      expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
        'filemakerDataApiTools.openScriptRunner',
        { profileId: profile.id, layout: 'Customers' }
      )
    );
  });

  it('reports a connection that no longer exists and ignores unknown messages', async () => {
    const { webview, profileStore, fmClient, logger } = fixture();
    LayoutWorkspacePanel.createOrShow(context, profileStore as never, fmClient as never, logger, {
      profileId: 'gone',
      layout: 'Customers'
    });
    receive({ type: 'ready' });
    await vi.waitFor(() => expect(posted(webview, 'error')).toHaveLength(1));
    expect(fmClient.getLayoutMetadata).not.toHaveBeenCalled();

    webview.postMessage.mockClear();
    receive({ type: 'runAnyCommand' });
    receive('not a message');
    await Promise.resolve();
    expect(webview.postMessage).not.toHaveBeenCalled();
  });

  it('switches tabs and asks for records from the page', () => {
    const { webview, profile, profileStore, fmClient, logger } = fixture();
    LayoutWorkspacePanel.createOrShow(context, profileStore as never, fmClient as never, logger, {
      profileId: profile.id,
      layout: 'Customers'
    });
    const page = browser(webview.html);
    expect(page.sent).toHaveBeenCalledWith({ type: 'ready' });

    const browse = page.document.getElementById('tab-browse') as DomElement;
    browse.click();
    expect(browse.getAttribute('aria-selected')).toBe('true');
    expect((page.document.getElementById('panel-browse') as DomElement).hidden).toBe(false);
    expect((page.document.getElementById('panel-fields') as DomElement).hidden).toBe(true);

    (page.document.getElementById('browse-run') as DomElement).click();
    expect(page.sent).toHaveBeenCalledWith({ type: 'browse', offset: 1, limit: 20 });

    page.window.dispatchEvent(
      new page.window.MessageEvent('message', {
        data: {
          type: 'records',
          payload: {
            offset: 1,
            limit: 20,
            foundCount: 42,
            returnedCount: 1,
            records: [{ recordId: '1', fields: { Email: 'ada@example.com' } }]
          }
        }
      })
    );
    expect(page.document.querySelector('#browse-table table')).toBeTruthy();
    expect(page.document.getElementById('browse-summary')?.textContent).toContain('of 42');
    expect((page.document.getElementById('browse-next') as DomElement).disabled).toBe(false);
  });

  it('drops a browse answer that a layout switch has made stale', async () => {
    const { webview, profile, otherProfile, profileStore, fmClient, logger } = fixture();
    let resolveOld: ((value: unknown) => void) | undefined;
    fmClient.listRecords.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveOld = resolve;
        }) as never
    );
    LayoutWorkspacePanel.createOrShow(context, profileStore as never, fmClient as never, logger, {
      profileId: profile.id,
      layout: 'Customers'
    });
    receive({ type: 'browse', offset: 1, limit: 20 });
    await vi.waitFor(() => expect(fmClient.listRecords).toHaveBeenCalledTimes(1));

    LayoutWorkspacePanel.createOrShow(context, profileStore as never, fmClient as never, logger, {
      profileId: otherProfile.id,
      layout: 'Orders'
    });
    await vi.waitFor(() => expect(posted(webview, 'init')).toHaveLength(1));
    resolveOld!({
      data: [{ recordId: '1', fieldData: { Email: 'stale@example.com' } }],
      dataInfo: { foundCount: 1, returnedCount: 1 }
    });
    await vi.waitFor(() => expect(posted(webview, 'fields')).toHaveLength(1));
    expect(posted(webview, 'records')).toHaveLength(0);
  });

  it('retries a layout read that failed instead of caching the failure', async () => {
    const { webview, profile, profileStore, fmClient, logger } = fixture();
    fmClient.getLayoutMetadata.mockRejectedValueOnce(new Error('The server is busy.'));
    LayoutWorkspacePanel.createOrShow(context, profileStore as never, fmClient as never, logger, {
      profileId: profile.id,
      layout: 'Customers'
    });
    receive({ type: 'ready' });
    await vi.waitFor(() => expect(posted(webview, 'fieldsError')).toHaveLength(1));

    receive({ type: 'ready' });
    await vi.waitFor(() => expect(posted(webview, 'fields')).toHaveLength(1));
    expect(fmClient.getLayoutMetadata).toHaveBeenCalledTimes(2);
  });

  it('starts the page over when the workspace switches layout and shows a failed read', () => {
    const { webview, profile, profileStore, fmClient, logger } = fixture();
    LayoutWorkspacePanel.createOrShow(context, profileStore as never, fmClient as never, logger, {
      profileId: profile.id,
      layout: 'Customers'
    });
    const page = browser(webview.html);
    const dispatch = (data: unknown) =>
      page.window.dispatchEvent(new page.window.MessageEvent('message', { data }));
    dispatch({
      type: 'records',
      payload: {
        offset: 1,
        limit: 20,
        foundCount: 42,
        returnedCount: 1,
        records: [{ recordId: '1', fields: { Email: 'ada@example.com' } }]
      }
    });
    expect(page.document.querySelector('#browse-table table')).toBeTruthy();
    expect(page.document.getElementById('browse-summary')?.textContent).toContain('of 42');

    dispatch({
      type: 'init',
      payload: {
        profileName: 'Staging Events',
        layout: 'Orders',
        tab: 'fields',
        limit: 20,
        offset: 1
      }
    });
    expect(page.document.querySelector('#browse-table table')).toBeNull();
    expect(page.document.getElementById('browse-summary')?.textContent).toBe('');
    expect((page.document.getElementById('fields-loading') as DomElement).hidden).toBe(false);

    dispatch({ type: 'fieldsError', message: 'The server is busy.' });
    const loading = page.document.getElementById('fields-loading') as DomElement;
    expect(loading.hidden).toBe(false);
    expect(loading.textContent).toBe('The server is busy.');
  });
});
