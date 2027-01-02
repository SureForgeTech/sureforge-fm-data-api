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
const otherProfile = {
  id: 'p2',
  name: 'Prod',
  authMode: 'direct',
  serverUrl: 'https://fm.example.net',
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

/** Types a record ID in the box, the way a user does. */
function typeRecordId(page: Page, value: string): void {
  page.document.getElementById('recordIdInput')!.value = value;
  page.window.eval(
    "document.getElementById('recordIdInput').dispatchEvent(new Event('input', { bubbles: true }))"
  );
}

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

/** The record IDs the runs the page posted carry. */
function runRecordIds(page: Page): string[] {
  return page.posted
    .filter((message) => message.type === 'runScript')
    .map((message) => (message.payload as { recordId: string }).recordId);
}

/** Runs the script in the panel, the way a user does. */
function run(page: Page): void {
  page.document.getElementById('scriptNameInput')!.value = 'Commit Order';
  page.document.getElementById('runButton')!.click();
}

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
    choose(page, 'layoutSelect', 'Customers');
    expect(page.document.getElementById('recordIdInput')!.value).toBe('');

    run(page);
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

    run(page);

    expect(page.posted.at(-1)).toEqual(
      expect.objectContaining({
        type: 'runScript',
        payload: expect.objectContaining({ layout: 'Customers', recordId: '' })
      })
    );
  });

  it('does not run a script against the record of another connection while its layouts load', () => {
    const page = loadPage(open(), uiSource);
    page.send(init({ profileId: 'p1', layout: 'Invoices', recordId: '42' }));
    page.send({
      type: 'layoutsLoaded',
      payload: { profileId: 'p1', layouts: ['Invoices', 'Customers'] }
    });

    // The panel is reused for another connection, and the layouts of that one have not arrived.
    page.send(init({ profileId: 'p2', layout: 'Customers', recordId: '42' }));

    // The layouts of the connection left behind are not offered for the new one.
    expect(offeredLayouts(page)).not.toContain('Invoices');

    run(page);
    expect(runRecordIds(page)).not.toContain('42');
  });

  it('runs the record of the connection it names once that connection has settled', () => {
    const page = loadPage(open(), uiSource);
    page.send(init({ profileId: 'p1', layout: 'Invoices', recordId: '42' }));
    page.send({
      type: 'layoutsLoaded',
      payload: { profileId: 'p1', layouts: ['Invoices', 'Customers'] }
    });

    // The panel is reused for another connection, with the record of that connection.
    page.send(init({ profileId: 'p2', layout: 'Customers', recordId: '7' }));
    page.send({
      type: 'layoutsLoaded',
      payload: { profileId: 'p2', layouts: ['Customers', 'Orders'] }
    });

    expect(page.document.getElementById('layoutSelect')!.value).toBe('Customers');
    expect(page.document.getElementById('recordIdInput')!.value).toBe('7');

    run(page);
    expect(page.posted.at(-1)).toEqual(
      expect.objectContaining({
        type: 'runScript',
        payload: expect.objectContaining({
          profileId: 'p2',
          layout: 'Customers',
          recordId: '7'
        })
      })
    );
  });

  it('does not run a script against the record of a layout the connection does not have', () => {
    const page = loadPage(open(), uiSource);
    page.send(init({ profileId: 'p1', layout: 'Invoices', recordId: '42' }));

    // The connection does not have the layout the record belongs to.
    page.send({
      type: 'layoutsLoaded',
      payload: { profileId: 'p1', layouts: ['Customers', 'Orders'] }
    });
    expect(page.document.getElementById('layoutSelect')!.value).toBe('Customers');
    expect(page.document.getElementById('recordIdInput')!.value).toBe('');

    run(page);
    expect(page.posted.at(-1)).toEqual(
      expect.objectContaining({
        type: 'runScript',
        payload: expect.objectContaining({ layout: 'Customers', recordId: '' })
      })
    );
  });

  it('keeps a record ID that was typed before the layout list arrived', () => {
    const page = loadPage(open(), uiSource);
    page.send(init({ profileId: 'p1', layout: 'Invoices' }));

    // The user types the record ID while the layout list is still on its way.
    typeRecordId(page, '42');
    expect(page.document.getElementById('recordIdInput')!.value).toBe('42');

    page.send({
      type: 'layoutsLoaded',
      payload: { profileId: 'p1', layouts: ['Invoices', 'Customers'] }
    });
    expect(page.document.getElementById('layoutSelect')!.value).toBe('Invoices');
    expect(page.document.getElementById('recordIdInput')!.value).toBe('42');

    run(page);
    expect(page.posted.at(-1)).toEqual(
      expect.objectContaining({
        type: 'runScript',
        payload: expect.objectContaining({ layout: 'Invoices', recordId: '42' })
      })
    );
  });

  it('keeps the record ID when the panel is opened again for the same connection and layout', () => {
    const page = loadPage(open(), uiSource);
    page.send(init({ profileId: 'p1', layout: 'Invoices', recordId: '42' }));
    page.send({
      type: 'layoutsLoaded',
      payload: { profileId: 'p1', layouts: ['Invoices', 'Customers'] }
    });
    expect(page.document.getElementById('recordIdInput')!.value).toBe('42');

    // The panel is opened again for the same connection and layout, with no record of its own.
    page.send(init({ profileId: 'p1', layout: 'Invoices' }));
    expect(page.document.getElementById('layoutSelect')!.value).toBe('Invoices');
    expect(page.document.getElementById('recordIdInput')!.value).toBe('42');

    run(page);
    expect(page.posted.at(-1)).toEqual(
      expect.objectContaining({
        type: 'runScript',
        payload: expect.objectContaining({ layout: 'Invoices', recordId: '42' })
      })
    );
  });

  it('forgets the record ID when the user picks another connection', () => {
    const page = loadPage(open(), uiSource);
    page.send(init({ profileId: 'p1', layout: 'Invoices', recordId: '42' }));
    page.send({
      type: 'layoutsLoaded',
      payload: { profileId: 'p1', layouts: ['Invoices', 'Customers'] }
    });
    expect(page.document.getElementById('recordIdInput')!.value).toBe('42');

    // The user picks another connection in the panel.
    choose(page, 'profileSelect', 'p2');
    expect(page.document.getElementById('recordIdInput')!.value).toBe('');
    expect(offeredLayouts(page)).not.toContain('Invoices');
  });

  it('forgets the record ID when the panel is reused for another connection with the same layout name', () => {
    const page = loadPage(open(), uiSource);
    page.send(init({ profileId: 'p1', layout: 'Invoices', recordId: '42' }));
    page.send({
      type: 'layoutsLoaded',
      payload: { profileId: 'p1', layouts: ['Invoices', 'Customers'] }
    });

    // Another connection, a layout of the same name: the record of the old one does not go along.
    page.send(init({ profileId: 'p2', layout: 'Invoices' }));
    expect(page.document.getElementById('recordIdInput')!.value).toBe('');
  });

  it('sends a record ID that was typed in the box with the layout it was typed for', () => {
    const page = loadPage(open(), uiSource);
    page.send(init({ profileId: 'p1', layout: 'Invoices' }));
    page.send({
      type: 'layoutsLoaded',
      payload: { profileId: 'p1', layouts: ['Invoices', 'Customers'] }
    });

    typeRecordId(page, '42');
    run(page);

    expect(page.posted.at(-1)).toEqual(
      expect.objectContaining({
        type: 'runScript',
        payload: expect.objectContaining({ layout: 'Invoices', recordId: '42' })
      })
    );
  });

  it('never sends a record that does not belong to the layout on screen', () => {
    const page = loadPage(open(), uiSource);
    page.send(init({ profileId: 'p1', layout: 'Invoices', recordId: '42' }));
    page.send({
      type: 'layoutsLoaded',
      payload: { profileId: 'p1', layouts: ['Invoices', 'Customers'] }
    });
    expect(page.document.getElementById('recordIdInput')!.value).toBe('42');

    // The layout on screen is another one than the record belongs to, and the panel is not told.
    page.document.getElementById('layoutSelect')!.value = 'Customers';

    run(page);
    expect(page.posted.at(-1)).toEqual(
      expect.objectContaining({
        type: 'runScript',
        payload: expect.objectContaining({ layout: 'Customers', recordId: '' })
      })
    );
  });

  it('keeps the layout and the record of the connection on screen when the list of the one left behind arrives late', () => {
    const page = loadPage(open(), uiSource);
    page.send(init({ profileId: 'p1', layout: 'Invoices', recordId: '42' }));
    page.send({
      type: 'layoutsLoaded',
      payload: { profileId: 'p1', layouts: ['Invoices', 'Customers'] }
    });

    // The panel moves to another connection, which settles on its own layout and record.
    page.send(init({ profileId: 'p2', layout: 'Customers', recordId: '7' }));
    page.send({
      type: 'layoutsLoaded',
      payload: { profileId: 'p2', layouts: ['Customers', 'Orders'] }
    });

    // The list of the connection left behind arrives late.
    page.send({
      type: 'layoutsLoaded',
      payload: { profileId: 'p1', layouts: ['Invoices', 'Orders'] }
    });

    expect(page.document.getElementById('layoutSelect')!.value).toBe('Customers');
    expect(page.document.getElementById('recordIdInput')!.value).toBe('7');

    run(page);
    expect(page.posted.at(-1)).toEqual(
      expect.objectContaining({
        type: 'runScript',
        payload: expect.objectContaining({
          profileId: 'p2',
          layout: 'Customers',
          recordId: '7'
        })
      })
    );
  });
});
