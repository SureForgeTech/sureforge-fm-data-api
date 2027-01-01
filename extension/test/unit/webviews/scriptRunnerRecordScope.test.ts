import { readFileSync } from 'fs';
import path from 'path';

import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';

import { ScriptRunnerPanel } from '../../../src/webviews/scriptRunner';
import { loadPage } from '../../helpers/jsdomPage';
import { InMemoryMemento } from '../mocks';

const uiSource = readFileSync(
  path.resolve(__dirname, '../../../src/webviews/scriptRunner/ui/index.js'),
  'utf8'
);
const profile = {
  id: 'p1',
  name: 'Dev',
  authMode: 'direct',
  serverUrl: 'https://fm.example.com',
  database: 'Sales'
};

function open() {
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
  (ScriptRunnerPanel as unknown as { currentPanel: unknown }).currentPanel = undefined;
  ScriptRunnerPanel.createOrShow(
    { extensionUri: { fsPath: '/ext' }, workspaceState: new InMemoryMemento() } as never,
    {
      listProfiles: vi.fn(async () => [profile]),
      getProfile: vi.fn(async () => profile),
      getActiveProfileId: () => 'p1'
    } as never,
    {
      listLayouts: vi.fn(async () => ['Invoices', 'Customers']),
      listScripts: vi.fn(async () => []),
      runScript: vi.fn()
    } as never,
    { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } as never
  );
  return (
    vi.mocked(vscode.window.createWebviewPanel).mock.results.at(-1)?.value as {
      webview: { html: string };
    }
  ).webview.html;
}

const init = (defaults: Record<string, unknown>) => ({
  type: 'init',
  payload: {
    profiles: [profile],
    activeProfileId: 'p1',
    defaults,
    scriptRunnerEnabled: true,
    includeAuthByDefault: false,
    parameterBuilderEnabled: true
  }
});

describe('Script Runner: the record a run is about', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (vscode.workspace as unknown as { isTrusted: boolean }).isTrusted = true;
  });

  it('does not keep a record ID that was typed for another layout', () => {
    const page = loadPage(open(), uiSource);
    page.send(init({ profileId: 'p1', layout: 'Invoices', recordId: '42' }));
    page.send({
      type: 'layoutsLoaded',
      payload: { profileId: 'p1', layouts: ['Invoices', 'Customers'] }
    });
    expect(page.document.getElementById('layoutSelect')!.value).toBe('Invoices');
    expect(page.document.getElementById('recordIdInput')!.value).toBe('42');

    // The panel is reused for another layout, with no record of its own.
    page.send(init({ profileId: 'p1', layout: 'Customers' }));
    expect(page.document.getElementById('layoutSelect')!.value).toBe('Customers');
    expect(page.document.getElementById('recordIdInput')!.value).toBe('');
  });

  it('drops the record ID when the user picks another layout', () => {
    const page = loadPage(open(), uiSource);
    page.send(init({ profileId: 'p1', layout: 'Invoices', recordId: '42' }));
    page.send({
      type: 'layoutsLoaded',
      payload: { profileId: 'p1', layouts: ['Invoices', 'Customers'] }
    });
    expect(page.document.getElementById('recordIdInput')!.value).toBe('42');

    // The user picks another layout in the panel.
    page.document.getElementById('layoutSelect')!.value = 'Customers';
    page.window.eval(
      "document.getElementById('layoutSelect').dispatchEvent(new Event('change', { bubbles: true }))"
    );
    expect(page.document.getElementById('recordIdInput')!.value).toBe('');

    page.document.getElementById('scriptNameInput')!.value = 'Commit Order';
    page.document.getElementById('runButton')!.click();
    expect(page.posted.at(-1)).toEqual(
      expect.objectContaining({
        type: 'runScript',
        payload: expect.objectContaining({ layout: 'Customers', recordId: '' })
      })
    );
  });

  it('does not run a script against the record of another layout', () => {
    const page = loadPage(open(), uiSource);
    page.send(init({ profileId: 'p1', layout: 'Invoices', recordId: '42' }));
    page.send({
      type: 'layoutsLoaded',
      payload: { profileId: 'p1', layouts: ['Invoices', 'Customers'] }
    });
    page.send(init({ profileId: 'p1', layout: 'Customers' }));

    page.document.getElementById('scriptNameInput')!.value = 'Commit Order';
    page.document.getElementById('runButton')!.click();

    expect(page.posted.at(-1)).toEqual(
      expect.objectContaining({
        type: 'runScript',
        payload: expect.objectContaining({ layout: 'Customers', recordId: '' })
      })
    );
  });
});
