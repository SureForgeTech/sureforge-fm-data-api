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
  serverUrl: 'https://fm.example.test',
  database: 'Sales'
};
const otherProfile = {
  id: 'p2',
  name: 'Prod',
  authMode: 'direct',
  serverUrl: 'https://fm.example.test',
  database: 'Customers'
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
      listProfiles: vi.fn(async () => [profile, otherProfile]),
      getProfile: vi.fn(async (id: string) => (id === profile.id ? profile : otherProfile)),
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
    profiles: [profile, otherProfile],
    activeProfileId: 'p1',
    defaults,
    scriptRunnerEnabled: true,
    includeAuthByDefault: false,
    parameterBuilderEnabled: true
  }
});

type Page = ReturnType<typeof loadPage>;

/** Picks another connection or layout in the panel, the way a user does. */
function choose(page: Page, id: string, value: string): void {
  page.document.getElementById(id)!.value = value;
  page.window.eval(
    "document.getElementById('" + id + "').dispatchEvent(new Event('change', { bubbles: true }))"
  );
}

/** The layouts the panel offers. */
function offeredLayouts(page: Page): string[] {
  const select = page.document.getElementById('layoutSelect') as unknown as {
    options: ArrayLike<{ value: string }>;
  };
  return Array.from(select.options).map((option) => option.value);
}

/** Runs the script in the panel, the way a user does. */
function run(page: Page): void {
  page.document.getElementById('scriptNameInput')!.value = 'Commit Order';
  page.document.getElementById('runButton')!.click();
}

describe('Script Runner: the layout the user had chosen', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (vscode.workspace as unknown as { isTrusted: boolean }).isTrusted = true;
  });

  it('keeps the layout the user had chosen when the connection they pick offers it', () => {
    const page = loadPage(open(), uiSource);
    page.send(init({ profileId: 'p1', layout: 'Invoices' }));
    page.send({
      type: 'layoutsLoaded',
      payload: { profileId: 'p1', layouts: ['Invoices', 'Customers'] }
    });
    expect(page.document.getElementById('layoutSelect')!.value).toBe('Invoices');

    // The user picks another connection that offers the same layout.
    choose(page, 'profileSelect', 'p2');
    page.send({
      type: 'layoutsLoaded',
      payload: { profileId: 'p2', layouts: ['Orders', 'Invoices'] }
    });

    expect(page.document.getElementById('layoutSelect')!.value).toBe('Invoices');
  });

  it('runs the script against the layout the user had chosen', () => {
    const page = loadPage(open(), uiSource);
    page.send(init({ profileId: 'p1', layout: 'Invoices' }));
    page.send({
      type: 'layoutsLoaded',
      payload: { profileId: 'p1', layouts: ['Invoices', 'Customers'] }
    });

    choose(page, 'profileSelect', 'p2');
    page.send({
      type: 'layoutsLoaded',
      payload: { profileId: 'p2', layouts: ['Orders', 'Invoices'] }
    });

    run(page);

    expect(page.posted.at(-1)).toEqual(
      expect.objectContaining({
        type: 'runScript',
        payload: expect.objectContaining({ profileId: 'p2', layout: 'Invoices' })
      })
    );
  });

  it('settles on a layout of the new connection when it does not offer the chosen one', () => {
    const page = loadPage(open(), uiSource);
    page.send(init({ profileId: 'p1', layout: 'Invoices' }));
    page.send({
      type: 'layoutsLoaded',
      payload: { profileId: 'p1', layouts: ['Invoices', 'Customers'] }
    });

    // The new connection does not have the layout the user had chosen.
    choose(page, 'profileSelect', 'p2');
    page.send({
      type: 'layoutsLoaded',
      payload: { profileId: 'p2', layouts: ['Orders', 'Customers'] }
    });

    expect(offeredLayouts(page)).not.toContain('Invoices');
    expect(page.document.getElementById('layoutSelect')!.value).toBe('Orders');
  });

  it('keeps the layout the user picks by hand on the connection they are on', () => {
    const page = loadPage(open(), uiSource);
    page.send(init({ profileId: 'p1', layout: 'Invoices' }));
    page.send({
      type: 'layoutsLoaded',
      payload: { profileId: 'p1', layouts: ['Invoices', 'Customers'] }
    });

    // The user picks another layout by hand.
    choose(page, 'layoutSelect', 'Customers');
    expect(page.document.getElementById('layoutSelect')!.value).toBe('Customers');

    // The list of that connection arrives again.
    page.send({
      type: 'layoutsLoaded',
      payload: { profileId: 'p1', layouts: ['Invoices', 'Customers'] }
    });

    expect(page.document.getElementById('layoutSelect')!.value).toBe('Customers');
  });
});
