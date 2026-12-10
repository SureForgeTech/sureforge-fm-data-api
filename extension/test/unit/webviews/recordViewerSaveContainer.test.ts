import { readFileSync } from 'fs';
import path from 'path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';

import { FMClientError } from '../../../src/services/errors';
import { RecordViewerPanel } from '../../../src/webviews/recordViewer';
import { JSDOM, loadPage } from '../../helpers/jsdomPage';
import { InMemoryMemento } from '../mocks';

const uiSource = readFileSync(
  path.resolve(__dirname, '../../../src/webviews/recordViewer/ui/index.js'),
  'utf8'
);

const LINK = '/Streaming_SSL/MainDB/upload-1-photo.png?RCType=EmbeddedRCFileProcessor';
const profile = {
  id: 'p1',
  name: 'Mock',
  database: 'Quality',
  serverUrl: 'https://fm.example',
  authMode: 'direct'
};
const record = {
  recordId: '1',
  modId: '0',
  fieldData: { Photo: LINK, Notes: 'hello' }
};

type Handler = (message: unknown) => Promise<void> | void;

function open() {
  let handler: Handler | undefined;
  const posted: Array<Record<string, unknown>> = [];

  vi.mocked(vscode.window.createWebviewPanel).mockReturnValue({
    webview: {
      html: '',
      cspSource: 'x',
      asWebviewUri: (uri: unknown) => uri,
      postMessage: vi.fn(async (message: Record<string, unknown>) => {
        posted.push(message);
        return true;
      }),
      onDidReceiveMessage: (callback: Handler) => {
        handler = callback;
        return { dispose: vi.fn() };
      }
    },
    reveal: vi.fn(),
    onDidDispose: vi.fn(() => ({ dispose: vi.fn() })),
    dispose: vi.fn()
  } as never);

  const fmClient = {
    listLayouts: vi.fn(async () => ['Contacts']),
    getRecord: vi.fn(async () => record),
    getLayoutMetadata: vi.fn(async () => ({})),
    downloadContainer: vi.fn(async () => ({
      fileName: 'upload-1-photo.png',
      contentType: 'image/png',
      content: Buffer.from('pixels')
    }))
  };
  const profileStore = {
    listProfiles: vi.fn(async () => [profile]),
    getProfile: vi.fn(async (id: string) => (id === 'p1' ? profile : undefined)),
    getActiveProfileId: vi.fn(() => 'p1')
  };

  (RecordViewerPanel as unknown as { currentPanel: unknown }).currentPanel = undefined;
  RecordViewerPanel.createOrShow(
    { extensionUri: { fsPath: '/ext' }, workspaceState: new InMemoryMemento() } as never,
    profileStore as never,
    fmClient as never,
    { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } as never
  );
  // The panel dispatches each message fire-and-forget; a turn of the loop lets it finish.
  const send = async (message: unknown) => {
    handler?.(message);
    await new Promise((resolve) => setTimeout(resolve, 5));
  };
  return { send, posted, fmClient };
}

async function loadARecord(send: (message: unknown) => Promise<void> | void) {
  await send({
    type: 'loadRecord',
    payload: { profileId: 'p1', layout: 'Contacts', recordId: '1' }
  });
}

describe('saving a container file from the record viewer', () => {
  let chosen: never;
  beforeEach(() => {
    vi.clearAllMocks();
    (vscode.workspace as unknown as { isTrusted: boolean }).isTrusted = true;
    chosen = vscode.Uri.file('/tmp/saved/upload-1-photo.png') as never;
    vi.mocked(vscode.window.showSaveDialog).mockResolvedValue(chosen);
    vi.mocked(vscode.workspace.fs.writeFile).mockResolvedValue(undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('saves the file the field points at, to the destination the developer chose', async () => {
    const h = open();
    await loadARecord(h.send);

    await h.send({ type: 'saveContainerFile', payload: { field: 'Photo' } });

    // The value comes from the loaded record, not from the webview.
    expect(h.fmClient.downloadContainer).toHaveBeenCalledWith(profile, LINK);
    const write = vi.mocked(vscode.workspace.fs.writeFile).mock.calls[0];
    // The file lands in the destination the dialog returned - not beside the workspace or the
    // link's own name.
    expect(write?.[0]).toBe(chosen);
    expect(Buffer.from(write?.[1] as Uint8Array).toString()).toBe('pixels');
    expect(h.posted).toContainEqual({
      type: 'containerSaved',
      message: 'Saved upload-1-photo.png.'
    });
  });

  it('writes nothing when the dialog is cancelled', async () => {
    const h = open();
    await loadARecord(h.send);
    vi.mocked(vscode.window.showSaveDialog).mockResolvedValue(undefined);

    await h.send({ type: 'saveContainerFile', payload: { field: 'Photo' } });

    expect(vscode.workspace.fs.writeFile).not.toHaveBeenCalled();
    expect(h.fmClient.downloadContainer).not.toHaveBeenCalled();
  });

  it('refuses a value that is not a container link before the dialog', async () => {
    const h = open();
    h.fmClient.getRecord.mockResolvedValueOnce({
      ...record,
      fieldData: { ...record.fieldData, Photo: 'https://evil.example/Streaming_SSL/MainDB/x' }
    });
    await loadARecord(h.send);

    await h.send({ type: 'saveContainerFile', payload: { field: 'Photo' } });

    expect(vscode.window.showSaveDialog).not.toHaveBeenCalled();
    const errors = h.posted.filter((message) => message.type === 'error');
    expect(errors[0]?.message).toMatch(/not a container file link/);
  });

  it('reports an invalid or expired link as one to re-read', async () => {
    const h = open();
    await loadARecord(h.send);
    h.fmClient.downloadContainer.mockRejectedValueOnce(
      new FMClientError(
        'The container link is no longer valid (HTTP 401). Re-read the record to get a current link, then save again.',
        { code: 'CONTAINER_LINK_EXPIRED' }
      )
    );

    await h.send({ type: 'saveContainerFile', payload: { field: 'Photo' } });

    expect(vscode.workspace.fs.writeFile).not.toHaveBeenCalled();
    const errors = h.posted.filter((message) => message.type === 'error');
    expect(errors[0]?.message).toMatch(/Re-read the record/);
  });

  it('says so when the field holds no container link', async () => {
    const h = open();
    await loadARecord(h.send);

    await h.send({ type: 'saveContainerFile', payload: { field: 'Notes' } });

    expect(vscode.window.showSaveDialog).not.toHaveBeenCalled();
    const errors = h.posted.filter((message) => message.type === 'error');
    expect(errors[0]?.message).toMatch(/not a container file link/);
  });
});

describe.skipIf(!JSDOM)('the container save affordance', () => {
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
    (RecordViewerPanel as unknown as { currentPanel: unknown }).currentPanel = undefined;
    RecordViewerPanel.createOrShow(
      { extensionUri: { fsPath: '/ext' }, workspaceState: new InMemoryMemento() } as never,
      {
        listProfiles: vi.fn(async () => [profile]),
        getProfile: vi.fn(),
        getActiveProfileId: () => 'p1'
      } as never,
      {} as never,
      { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } as never
    );
    return (
      vi.mocked(vscode.window.createWebviewPanel).mock.results.at(-1)?.value as {
        webview: { html: string };
      }
    ).webview.html;
  }

  it('offers Save file on a container value and not on other values', () => {
    const { document, send, posted } = loadPage(pageHtml(), uiSource);
    send({
      type: 'init',
      payload: { profiles: [profile], activeProfileId: 'p1', defaults: undefined }
    });
    send({
      type: 'recordLoaded',
      payload: {
        profileId: 'p1',
        layout: 'Contacts',
        record,
        presentationFields: [
          { name: 'Photo', result: 'container' },
          { name: 'Notes', result: 'text' }
        ]
      }
    });

    const query = (selector: string) =>
      (document as unknown as { querySelector(s: string): { click(): void } | null }).querySelector(
        selector
      );
    const save = query('[aria-label="Save Photo"]');
    expect(save).toBeTruthy();
    expect(query('[aria-label="Save Notes"]')).toBeNull();

    save!.click();
    const saves = posted.filter((message) => message.type === 'saveContainerFile');
    expect(saves).toHaveLength(1);
    expect(saves[0]?.payload).toEqual({ field: 'Photo' });
  });

  it('shows what was saved when the host reports it', () => {
    const { document, send } = loadPage(pageHtml(), uiSource);
    send({
      type: 'init',
      payload: { profiles: [profile], activeProfileId: 'p1', defaults: undefined }
    });
    send({ type: 'containerSaved', message: 'Saved upload-1-photo.png.' });
    expect(document.getElementById('status')?.textContent).toBe('Saved upload-1-photo.png.');
  });
});
