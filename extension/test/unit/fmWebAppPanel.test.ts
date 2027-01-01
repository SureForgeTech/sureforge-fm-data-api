import { readFileSync } from 'fs';
import path from 'path';
import * as vscode from 'vscode';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  contactsStaffGridExample,
  eventRegistrationExample,
  intakeDefinitionSchema,
  INTAKE_SCHEMA_VERSION,
  type IntakeDefinition
} from '@fmweb/shared';
import { registrationAppFromFields } from '../../src/services/fmWebAppModel';
import { FmWebAppPanel, renderAppEditor } from '../../src/webviews/fmWebApp';
import { JSDOM, type DomElement } from '../helpers/jsdomPage';

let dispose: () => void;
let receive: (message: unknown) => void;
let dom: InstanceType<NonNullable<typeof JSDOM>> | undefined;
const context = {
  extensionUri: { fsPath: '/extension' },
  subscriptions: []
} as unknown as vscode.ExtensionContext;
const client = readFileSync(
  path.resolve(__dirname, '../../src/webviews/fmWebApp/ui/main.js'),
  'utf8'
);
function fixture(
  saved?: IntakeDefinition,
  app = eventRegistrationExample(),
  initiallyUnsaved = false
) {
  const save = vi
    .fn<(definition: IntakeDefinition) => Promise<void>>()
    .mockResolvedValue(undefined);
  const run = vi.fn<(action: string) => Promise<void>>().mockResolvedValue(undefined);
  const assertAvailable = vi.fn();
  const changeSource = vi.fn(async () => undefined);
  const webview = {
    html: '',
    cspSource: 'vscode-resource:',
    asWebviewUri: (uri: unknown) => String(uri),
    onDidReceiveMessage: (listener: typeof receive) => {
      receive = listener;
    },
    postMessage: vi.fn(async (message) => {
      dom?.window.dispatchEvent(new dom.window.MessageEvent('message', { data: message }));
      return true;
    })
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
  FmWebAppPanel.open(context, saved ?? app.definition, app.layout, {
    initiallyUnsaved,
    save,
    run,
    assertAvailable,
    changeSource
  });
  return { app, save, run, assertAvailable, changeSource, panel, webview };
}
function browser(html: string) {
  if (!JSDOM) throw new Error('jsdom is required');
  dom = new JSDOM(html, { runScripts: 'outside-only', url: 'https://panel.invalid/' });
  const sent = vi.fn((message: unknown) => receive(message));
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

describe('FM Web app form editor', () => {
  it('saves changed labels, rules, choices, order and branding without opening JSON, then requests preview', async () => {
    const { webview, save, run } = fixture();
    const { document } = browser(webview.html);
    expect(document.querySelector('[data-action="export"]')?.textContent).toBe(
      'Save and export app'
    );
    expect(document.querySelector('[data-action="layout"]')?.textContent).toBe(
      'Save and open source layout'
    );
    (document.getElementById('title') as DomElement).value = 'New workshop';
    (document.getElementById('organization') as DomElement).value = 'Example team';
    (document.querySelector('.field-label') as DomElement).value = 'Attendee name';
    (document.querySelector('.help') as DomElement).value = 'Enter your name';
    (document.querySelector('.required') as DomElement).checked = false;
    const rows = document.querySelectorAll('.app-field');
    (rows[2]!.querySelector('.choices') as DomElement).value = 'Morning\nEvening';
    (rows[2]!.querySelector('.choice-display') as DomElement).value = 'checkbox';
    (rows[3]!.querySelector('.include') as DomElement).checked = false;
    (rows[1]!.querySelector('[data-move="up"]') as DomElement).click();
    (document.querySelector('[data-action="preview"]') as DomElement).click();
    await vi.waitFor(() => expect(run).toHaveBeenCalledWith('preview'));
    expect(save).toHaveBeenCalledOnce();
    const definition = save.mock.calls[0]![0];
    expect(definition.title).toBe('New workshop');
    expect(definition.branding?.organizationName).toBe('Example team');
    expect(definition.fields.map((field) => field.id)).toEqual(['email', 'name', 'session']);
    expect(definition.fields[1]).toMatchObject({
      fmFieldName: ' Full Name ',
      label: 'Attendee name',
      required: false,
      helpText: 'Enter your name'
    });
    expect(definition.fields[2]?.options).toEqual(['Morning', 'Evening']);
    expect(definition.fields[2]?.display).toBe('checkbox');
    expect(save.mock.invocationCallOrder[0]).toBeLessThan(run.mock.invocationCallOrder[0]!);
    expect(vscode.workspace.openTextDocument).not.toHaveBeenCalled();
  });
  it('confirms changing fields without saving an invalid draft', async () => {
    const { webview, save, changeSource, panel } = fixture();
    const { document } = browser(webview.html);
    (document.getElementById('title') as DomElement).value = '';
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValue('Choose fields' as never);
    (document.querySelector('[data-action="source"]') as DomElement).click();
    await vi.waitFor(() => expect(changeSource).toHaveBeenCalledOnce());
    expect(save).not.toHaveBeenCalled();
    expect(panel.dispose).toHaveBeenCalledOnce();
  });
  it('opens prompt drafting from an existing editor only after confirmation', async () => {
    const { webview, save, changeSource, panel } = fixture();
    const { document } = browser(webview.html);
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValue('Draft form' as never);
    (document.querySelector('[data-action="draft"]') as DomElement).click();
    await vi.waitFor(() => expect(changeSource).toHaveBeenCalledWith('draft'));
    expect(save).not.toHaveBeenCalled();
    expect(panel.dispose).toHaveBeenCalledOnce();
  });
  it('offers the invented data again and asks for it after confirmation', async () => {
    const { webview, save, changeSource, panel } = fixture();
    const { document } = browser(webview.html);
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValue('Try sample fields' as never);
    (document.querySelector('[data-action="sample"]') as DomElement).click();
    await vi.waitFor(() => expect(changeSource).toHaveBeenCalledWith('sample'));
    expect(save).not.toHaveBeenCalled();
    expect(panel.dispose).toHaveBeenCalledOnce();
  });
  it('keeps the editor and draft when changing fields is canceled', async () => {
    const { webview, save, changeSource, panel } = fixture();
    const { document } = browser(webview.html);
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValue(undefined);
    (document.querySelector('[data-action="source"]') as DomElement).click();
    await vi.waitFor(() => expect(webview.postMessage).toHaveBeenCalled());
    expect(save).not.toHaveBeenCalled();
    expect(changeSource).not.toHaveBeenCalled();
    expect(panel.dispose).not.toHaveBeenCalled();
  });
  it('marks a reordered saved form as unsaved', async () => {
    const { webview, save } = fixture();
    const { document } = browser(webview.html);
    (document.getElementById('save') as DomElement).click();
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
    await vi.waitFor(() =>
      expect(document.getElementById('status')?.textContent).toBe('App saved.')
    );
    (
      document.querySelectorAll('.app-field')[1]!.querySelector('[data-move="up"]') as DomElement
    ).click();
    expect(document.getElementById('status')?.textContent).toBe('Unsaved changes');
  });
  it('refuses tampered targets, names and unsupported actions at the host boundary', async () => {
    const { app, save, webview } = fixture();
    for (const message of [
      null,
      { action: 'runScript', definition: app.definition },
      { action: 'save', definition: { ...app.definition, environmentId: 'live' } },
      {
        action: 'save',
        definition: {
          ...app.definition,
          fields: [{ ...app.definition.fields[0], fmFieldName: 'Admin' }]
        }
      }
    ]) {
      receive(message);
      await vi.waitFor(() => expect(webview.postMessage).toHaveBeenCalled());
      webview.postMessage.mockClear();
    }
    expect(save).not.toHaveBeenCalled();
  });
  it('serializes saves and never starts preview after a failed save', async () => {
    const { app, save, run, webview } = fixture();
    let fail!: (reason: Error) => void;
    save.mockImplementationOnce(
      () =>
        new Promise<void>((_resolve, reject) => {
          fail = reject;
        })
    );
    receive({ action: 'preview', definition: app.definition });
    receive({ action: 'preview', definition: app.definition });
    expect(save).toHaveBeenCalledOnce();
    fail(new Error('Edited elsewhere'));
    await vi.waitFor(() =>
      expect(webview.postMessage).toHaveBeenCalledWith({
        type: 'error',
        message: 'Edited elsewhere'
      })
    );
    expect(run).not.toHaveBeenCalled();
  });
  it('reports validation errors while keeping inputs editable and permits retry', async () => {
    const { webview, save } = fixture();
    const { document } = browser(webview.html);
    const label = document.querySelector('.field-label') as DomElement;
    label.value = ' ';
    (document.getElementById('save') as DomElement).click();
    await vi.waitFor(() =>
      expect(document.getElementById('status')?.textContent).toContain('visible label')
    );
    expect(save).not.toHaveBeenCalled();
    expect(label.disabled).toBe(false);
    label.value = 'Corrected label';
    (document.getElementById('save') as DomElement).click();
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
  });
  it('says a rule conflict is a rule conflict, not a label problem', async () => {
    // The fail-before case: the schema's message was dropped at the webview boundary and the
    // operator saw "Check the form title, labels and character limits" for a rule conflict.
    const { app, save, webview } = fixture();
    const fields = app.definition.fields.map((field: Record<string, unknown>, index: number) =>
      index === 0
        ? { ...field, showWhen: { fieldId: 'email', equals: 'x' } }
        : index === 1
          ? { ...field, showWhen: { fieldId: 'name', equals: 'x' } }
          : field
    );
    receive({ action: 'save', definition: { ...app.definition, fields } });

    await vi.waitFor(() =>
      expect(webview.postMessage).toHaveBeenCalledWith({
        type: 'error',
        message: expect.stringContaining('always shown')
      })
    );
    expect(save).not.toHaveBeenCalled();
  });

  it('keeps a saved visibility rule selected when the editor reopens', async () => {
    // The fail-before case of the review: the option list excluded the row's own target, so a
    // reopened rule read as "the form is complete as-is" and the next save deleted it silently.
    const app = eventRegistrationExample();
    const definition = {
      ...app.definition,
      fields: app.definition.fields.map((field) =>
        field.id === 'notes' ? { ...field, showWhen: { fieldId: 'name', equals: 'Ada' } } : field
      )
    };
    const webview = {
      cspSource: 'vscode-resource:',
      asWebviewUri: () => 'vscode-resource:/main.js'
    } as never;
    const html = renderAppEditor(webview, context, definition as never, definition.fields as never);
    const page = browser(html);
    const rows = Array.from(page.document.querySelectorAll('.app-field')) as DomElement[];
    const notesRow = rows.find(
      (row) => (row.querySelector('.showwhen') as DomElement).value === 'name'
    );
    expect(notesRow, 'the rule target is offered and selected').toBeTruthy();
    const valueInput = notesRow!.querySelector('.showwhen-value') as DomElement;
    expect(valueInput.value).toBe('Ada');
  });

  it('escapes markup and script terminators in data, and shares the existing webview CSP/theme', () => {
    const app = eventRegistrationExample();
    app.definition.title = '</script><script>attack()</script>';
    const webview = {
      cspSource: 'vscode-resource:',
      asWebviewUri: () => 'vscode-resource:/main.js'
    } as never;
    const html = renderAppEditor(
      webview,
      context,
      app.definition,
      app.definition.fields,
      'Registrations',
      undefined,
      undefined,
      true,
      'Reopened with FileMaker connection "<Staging>".'
    );
    const page = browser(html);
    expect(page.document.querySelectorAll('script')).toHaveLength(2);
    expect(
      page.document
        .querySelector('meta[http-equiv="Content-Security-Policy"]')
        ?.getAttribute('content')
    ).toContain("default-src 'none'");
    expect((page.document.getElementById('title') as DomElement).value).toBe(app.definition.title);
    expect(page.document.body.textContent).toContain(
      'Reopened with FileMaker connection "<Staging>".'
    );
    // A successful save binds the connection, so its notice goes instead of staying stale.
    page.window.dispatchEvent(
      new page.window.MessageEvent('message', { data: { type: 'saved', message: 'App saved.' } })
    );
    expect(page.document.getElementById('connection-notice')).toBeNull();
  });
});

it('the webview carries the visibility rule from the row controls to the model', () => {
  // The webview bundle has no unit harness of its own, so this is a tripwire on its shape: the
  // row renders the rule controls and the collector maps them into the saved field. A rename of
  // either half fails here; the behaviour itself is held by the shared schema and the form.
  const root = path.resolve(__dirname, '../..');
  const template = readFileSync(path.join(root, 'src/webviews/fmWebApp/index.ts'), 'utf8');
  const collector = readFileSync(path.join(root, 'src/webviews/fmWebApp/ui/main.js'), 'utf8');
  expect(template).toContain('class="showwhen"');
  expect(template).toContain('class="showwhen-value"');
  expect(collector).toContain("row.querySelector('.showwhen').value");
  expect(collector).toContain("equals: row.querySelector('.showwhen-value').value");
});

describe('pages in the form editor', () => {
  const paged = (titles: [string, string] = ['About you', 'Your details']): IntakeDefinition => {
    const app = eventRegistrationExample();
    const saved = JSON.parse(JSON.stringify(app.definition)) as Record<string, unknown>;
    saved.schemaVersion = 3;
    saved.fields = (saved.fields as Array<Record<string, unknown>>).map((field, index) => ({
      ...field,
      pageId: index < 2 ? 'page-1' : 'page-2'
    }));
    saved.pages = [
      { id: 'page-1', title: titles[0], description: '' },
      { id: 'page-2', title: titles[1], description: '' }
    ];
    return saved as unknown as IntakeDefinition;
  };

  it('adds a page, moves fields onto it and saves every field with its page', async () => {
    const { webview, save } = fixture();
    const { document } = browser(webview.html);
    (document.querySelector('[data-page-add]') as DomElement).click();
    const blocks = document.querySelectorAll('.app-page');
    expect(blocks).toHaveLength(2);
    // Every page needs a field, so a new one starts with the form's last field.
    expect((blocks[1]!.querySelector('.page-title') as DomElement).value).toBe('');
    (blocks[1]!.querySelector('.page-title') as DomElement).value = 'Your details';
    (document.getElementById('save') as DomElement).click();
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
    const definition = save.mock.calls[0]![0];
    expect(definition.pages?.map((page) => [page.id, page.title])).toEqual([
      ['page-1', ''],
      ['page-2', 'Your details']
    ]);
    expect(definition.fields.map((field) => [field.id, field.pageId])).toEqual([
      ['name', 'page-1'],
      ['email', 'page-1'],
      ['session', 'page-1'],
      ['notes', 'page-2']
    ]);
  });

  it('opens a saved two-page app with its pages selected, and removing a page moves its fields to the one before', async () => {
    const { webview, save } = fixture(paged());
    const { document } = browser(webview.html);
    const blocks = document.querySelectorAll('.app-page');
    expect(blocks).toHaveLength(2);
    expect((blocks[0]!.querySelector('.page-title') as DomElement).value).toBe('About you');
    const selects = Array.from(document.querySelectorAll('.pageof')) as DomElement[];
    expect(selects.map((select) => select.value)).toEqual(['page-1', 'page-1', 'page-2', 'page-2']);
    (blocks[1]!.querySelector('[data-page-remove]') as DomElement).click();
    expect(document.querySelectorAll('.app-page')).toHaveLength(1);
    expect(Array.from(document.querySelectorAll('.pageof')) as DomElement[]).toHaveLength(4);
    for (const select of Array.from(document.querySelectorAll('.pageof')) as DomElement[])
      expect(select.value).toBe('page-1');
    (document.getElementById('save') as DomElement).click();
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
    const definition = save.mock.calls[0]![0];
    expect(definition.pages?.map((page) => page.id)).toEqual(['page-1']);
    expect(definition.fields.every((field) => field.pageId === 'page-1')).toBe(true);
  });

  it('reorders pages and keeps the order at save', async () => {
    const { webview, save } = fixture(paged());
    const { document } = browser(webview.html);
    (document.querySelector('[data-page-move="down"]') as DomElement).click();
    (document.getElementById('save') as DomElement).click();
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
    const definition = save.mock.calls[0]![0];
    expect(definition.pages?.map((page) => page.title)).toEqual(['Your details', 'About you']);
  });

  it('saves a one-page app back with no pages at all', async () => {
    // The fail-before case of the migration: opening an app from before pages and saving it must
    // not grow a pages structure behind the creator's back.
    const { webview, save } = fixture();
    const { document } = browser(webview.html);
    (document.getElementById('save') as DomElement).click();
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
    const definition = save.mock.calls[0]![0] as unknown as Record<string, unknown>;
    expect(definition.pages).toBeUndefined();
    for (const field of definition.fields as Array<Record<string, unknown>>)
      expect(field.pageId).toBeUndefined();
  });

  it('moves a field within its own page and never past another page', async () => {
    const { webview, save } = fixture(paged());
    const { document } = browser(webview.html);
    const rows = document.querySelectorAll('.app-field');
    // Row 2 (email, page-1) moves up: it swaps with name.
    (rows[1]!.querySelector('[data-move="up"]') as DomElement).click();
    // Row 1 (now email) moves up again: name is its page neighbour; session is on page-2 and
    // must not be jumped.
    (
      document.querySelectorAll('.app-field')[0]!.querySelector('[data-move="up"]') as DomElement
    ).click();
    (document.getElementById('save') as DomElement).click();
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect(save.mock.calls[0]![0].fields.map((field) => field.id)).toEqual([
      'email',
      'name',
      'session',
      'notes'
    ]);
  });
});

describe('what the review found in the page editor', () => {
  const paged = (): IntakeDefinition => {
    const app = eventRegistrationExample();
    const saved = JSON.parse(JSON.stringify(app.definition)) as Record<string, unknown>;
    saved.schemaVersion = 3;
    saved.fields = (saved.fields as Array<Record<string, unknown>>).map((field, index) => ({
      ...field,
      pageId: index < 2 ? 'page-1' : 'page-2'
    }));
    saved.pages = [
      { id: 'page-1', title: 'About you', description: '' },
      { id: 'page-2', title: 'Your details', description: '' }
    ];
    return saved as unknown as IntakeDefinition;
  };

  // The form as it was saved: the last page holds the form's last field and nothing else,
  // so a new page that takes that field leaves the page empty.
  const lastPageAlone = (): IntakeDefinition => {
    const app = eventRegistrationExample();
    const saved = JSON.parse(JSON.stringify(app.definition)) as Record<string, unknown>;
    saved.schemaVersion = INTAKE_SCHEMA_VERSION;
    saved.fields = (saved.fields as Array<Record<string, unknown>>).map((field, index) => ({
      ...field,
      pageId: index < 3 ? 'page-1' : 'page-3'
    }));
    saved.pages = [
      { id: 'page-1', title: 'About you', description: '' },
      { id: 'page-3', title: 'Your details', description: '' }
    ];
    return saved as unknown as IntakeDefinition;
  };

  // The form as it was saved: every page holds one field, so no field can move without
  // leaving a page empty.
  const oneFieldPerPage = (): IntakeDefinition => {
    const app = eventRegistrationExample();
    const saved = JSON.parse(JSON.stringify(app.definition)) as Record<string, unknown>;
    saved.schemaVersion = INTAKE_SCHEMA_VERSION;
    saved.fields = (saved.fields as Array<Record<string, unknown>>)
      .filter((field) => field.id === 'name' || field.id === 'email')
      .map((field, index) => ({ ...field, pageId: index === 0 ? 'page-1' : 'page-3' }));
    saved.pages = [
      { id: 'page-1', title: 'About you', description: '' },
      { id: 'page-3', title: 'Your details', description: '' }
    ];
    return saved as unknown as IntakeDefinition;
  };

  it('never moves a field past another page, and swaps within its own', async () => {
    // The fail-before case: the earlier pin never reached a boundary, so a move that interleaved
    // the pages - and the CSV columns - passed everything.
    const { webview, save } = fixture(paged());
    const { document } = browser(webview.html);
    let rows = document.querySelectorAll('.app-field');
    // session (page 2) moves up past email (page 1): nothing may swap.
    (rows[2]!.querySelector('[data-move="up"]') as DomElement).click();
    rows = document.querySelectorAll('.app-field');
    expect(
      Array.from(rows).map((row) => (row.querySelector('.field-label') as DomElement).value)
    ).toEqual(['Your name', 'Email address', 'Workshop session', 'Anything we should know?']);
    // Within page 2, notes swaps with session.
    (rows[3]!.querySelector('[data-move="up"]') as DomElement).click();
    (document.getElementById('save') as DomElement).click();
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect(save.mock.calls[0]![0].fields.map((field) => field.id)).toEqual([
      'name',
      'email',
      'notes',
      'session'
    ]);
  });

  it('takes an included field for a new page, not an unchecked one', async () => {
    // The fail-before case: the new page took the last row whatever its state, so an unchecked
    // field left the page empty and the save refused with a message that named no page.
    const { webview, save } = fixture();
    const { document } = browser(webview.html);
    const rows = document.querySelectorAll('.app-field');
    (rows[3]!.querySelector('.include') as DomElement).checked = false;
    (document.querySelector('[data-page-add]') as DomElement).click();
    (document.getElementById('save') as DomElement).click();
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
    const definition = save.mock.calls[0]![0];
    expect(definition.fields.map((field) => [field.id, field.pageId])).toEqual([
      ['name', 'page-1'],
      ['email', 'page-1'],
      ['session', 'page-2']
    ]);
  });

  it('keeps a field on every page when a page is added', async () => {
    // The fail-before case: the new page took the form's last field, so the page that held
    // only that field was left empty and the save was refused with a message that named no
    // page.
    const { webview, save } = fixture(lastPageAlone());
    const { document } = browser(webview.html);
    (document.querySelector('[data-page-add]') as DomElement).click();
    (document.getElementById('save') as DomElement).click();
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
    const definition = save.mock.calls[0]![0];
    // Every page of the saved form has a field of its own.
    for (const page of definition.pages ?? [])
      expect(definition.fields.some((field) => field.pageId === page.id)).toBe(true);
    // The questions keep their order, and the last one starts the new page.
    expect(definition.fields.map((field) => field.id)).toEqual([
      'name',
      'email',
      'session',
      'notes'
    ]);
    expect(definition.fields.map((field) => field.pageId)).toEqual([
      'page-1',
      'page-1',
      'page-3',
      'page-2'
    ]);
    const checked = intakeDefinitionSchema.safeParse(definition);
    expect(checked.error?.issues ?? []).toEqual([]);
  });

  it('adds no page when no field can move, and the form still saves', async () => {
    // Every page holds one field, so a new page would leave one of them empty: no page is
    // added, and the editor says why.
    const { webview, save } = fixture(oneFieldPerPage());
    const { document } = browser(webview.html);
    (document.querySelector('[data-page-add]') as DomElement).click();
    expect(document.querySelectorAll('.app-page')).toHaveLength(2);
    expect((document.getElementById('status') as DomElement).textContent).toContain(
      'no field to move'
    );
    (document.getElementById('save') as DomElement).click();
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
  });
});

describe('record pages in the form editor', () => {
  it('saves the checked fields, the rule and the access choice - and keeps the detail in step', async () => {
    const { webview, save } = fixture();
    const { document } = browser(webview.html);
    for (const box of Array.from(document.querySelectorAll('.list-field')) as DomElement[]) {
      if (['name', 'email'].includes(box.getAttribute('data-field-id') ?? '')) box.checked = true;
    }
    for (const box of Array.from(document.querySelectorAll('.detail-field')) as DomElement[]) {
      if ((box.getAttribute('data-field-id') ?? '') === 'name') box.checked = true;
    }
    (document.querySelector('.list-filter-field') as DomElement).value = 'session';
    (document.querySelector('.list-filter-value') as DomElement).value = 'Morning';
    (document.querySelector('.list-access') as DomElement).value = 'staff';
    (document.getElementById('save') as DomElement).click();
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
    const definition = save.mock.calls[0]![0] as unknown as {
      views: { list: Record<string, unknown>; detail: Record<string, unknown> };
    };
    expect(definition.views.list.fields).toEqual(['name', 'email']);
    expect(definition.views.list.filter).toEqual([{ fieldId: 'session', equals: 'Morning' }]);
    expect(definition.views.list.access).toBe('staff');
    // The detail keeps the list's rule: the list and its detail agree about which records exist.
    expect(definition.views.detail).toMatchObject({
      fields: ['name'],
      filter: [{ fieldId: 'session', equals: 'Morning' }]
    });
  });

  it('saves a form without record pages back without them', async () => {
    const { webview, save } = fixture();
    const { document } = browser(webview.html);
    (document.getElementById('save') as DomElement).click();
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect((save.mock.calls[0]![0] as unknown as Record<string, unknown>).views).toBeUndefined();
  });

  it('preserves a blank-value rule on a detail-only page when saving another edit', async () => {
    const app = eventRegistrationExample();
    const detail = {
      fields: ['name'],
      filter: [{ fieldId: 'notes', equals: '' }],
      access: 'public' as const
    };
    const { webview, save } = fixture({ ...app.definition, views: { detail } }, app);
    const { document } = browser(webview.html);
    expect((document.querySelector('.list-filter-field') as DomElement).value).toBe('notes');
    (document.getElementById('title') as DomElement).value = 'Updated registration';
    (document.getElementById('save') as DomElement).click();
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect(save.mock.calls[0]![0].views).toEqual({ detail });
  });
});

describe('the confirmation settings in the form editor', () => {
  it('saves the address field, the subject and the message - and nothing when they are blank', async () => {
    const { webview, save } = fixture();
    const { document } = browser(webview.html);
    (document.querySelector('.confirm-address') as DomElement).value = 'email';
    (document.querySelector('.confirm-subject') as DomElement).value = 'Thanks, {name}';
    (document.querySelector('.confirm-body') as DomElement).value = 'We received it.';
    (document.getElementById('save') as DomElement).click();
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect(save.mock.calls[0]![0].confirmation).toEqual({
      addressFieldId: 'email',
      subject: 'Thanks, {name}',
      body: 'We received it.'
    });
    // The form stays busy until the save round-trip releases it.
    await vi.waitFor(() =>
      expect(document.getElementById('status')?.textContent).toContain('App saved')
    );

    (document.querySelector('.confirm-address') as DomElement).value = '';
    (document.getElementById('save') as DomElement).click();
    await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    expect(
      (save.mock.calls[1]![0] as unknown as Record<string, unknown>).confirmation
    ).toBeUndefined();
  });
});

describe('the record pickers name the form, not the layout', () => {
  it('offers no field the form dropped', async () => {
    // The fail-before case (the review's P2): the fix that made the pickers offer the form's
    // fields was unpinned - the next edit to that renderer could reopen the dead end where a
    // picker offered a field the schema refuses.
    const app = eventRegistrationExample();
    const extra = { ...app.definition.fields[0]!, id: 'extra', fmFieldName: ' Extra ' };
    const webview = {
      cspSource: 'vscode-resource:',
      asWebviewUri: () => 'vscode-resource:/main.js'
    } as never;
    const html = renderAppEditor(webview, context, app.definition, [
      ...app.definition.fields,
      extra
    ] as never);
    const page = browser(html);
    const pickers = [
      ...page.document.querySelectorAll('.list-field'),
      ...page.document.querySelectorAll('.detail-field')
    ] as DomElement[];
    expect(pickers.length).toBe(app.definition.fields.length * 2);
    expect(pickers.some((box) => box.getAttribute('data-field-id') === 'extra')).toBe(false);
  });
});

describe('a file field in the form editor', () => {
  it('saves its bounds with it, and nothing without it', async () => {
    const { webview, save } = fixture();
    const { document } = browser(webview.html);
    const rows = document.querySelectorAll('.app-field');
    (rows[0]!.querySelector('.kind') as DomElement).value = 'file';
    (rows[0]!.querySelector('.max-bytes') as DomElement).value = '4096';
    (rows[0]!.querySelector('.accept') as DomElement).value = '.pdf, image/*';
    (document.getElementById('save') as DomElement).click();
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
    const fields = save.mock.calls[0]![0].fields as Array<Record<string, unknown>>;
    expect(fields[0]).toMatchObject({ kind: 'file', maxBytes: 4096, accept: ['.pdf', 'image/*'] });
    expect(fields[1]!.maxBytes).toBeUndefined();
  });

  it('becomes a signature and back, without leftovers', async () => {
    const { webview, save } = fixture();
    const { document } = browser(webview.html);
    const kind = document.querySelectorAll('.app-field')[0]!.querySelector('.kind') as DomElement;
    kind.value = 'signature';
    (document.getElementById('save') as DomElement).click();
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
    const saved = save.mock.calls[0]![0].fields[0] as Record<string, unknown>;
    expect(saved).toMatchObject({ kind: 'file', signature: true });
    expect(saved.maxBytes ?? saved.accept).toBeUndefined();
  });

  it('opens a saved signature as one, and drops the setting with the type', async () => {
    const app = registrationAppFromFields('Web', [
      { name: 'Name' },
      { name: 'Mark', type: 'container', kind: 'container' }
    ]);
    app.definition.fields[1] = { ...app.definition.fields[1]!, signature: true };
    const { webview, save } = fixture(undefined, app);
    const { document } = browser(webview.html);
    const row = document.querySelectorAll('.app-field')[1]!;
    const kind = row.querySelector('.kind') as DomElement;
    expect(kind.value).toBe('signature');
    kind.value = 'file';
    (document.getElementById('save') as DomElement).click();
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect((save.mock.calls[0]![0].fields[1] as Record<string, unknown>).signature).toBeUndefined();
  });
});

describe('the approved script in the form editor', () => {
  it('saves its name with the app, and nothing when the box is blank', async () => {
    const { webview, save } = fixture();
    const { document } = browser(webview.html);
    (document.querySelector('.post-script') as DomElement).value = 'After submission';
    (document.getElementById('save') as DomElement).click();
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect(save.mock.calls[0]![0].postSubmitScript).toEqual({ name: 'After submission' });
    await vi.waitFor(() =>
      expect(document.getElementById('status')?.textContent).toContain('App saved')
    );
    (document.querySelector('.post-script') as DomElement).value = '';
    (document.getElementById('save') as DomElement).click();
    await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    expect(
      (save.mock.calls[1]![0] as unknown as Record<string, unknown>).postSubmitScript
    ).toBeUndefined();
  });
});

it('lets the developer include a portal and choose its mapped fields in the editor', async () => {
  const { registrationAppFromFields } = await import('../../src/services/fmWebAppModel');
  const app = registrationAppFromFields('Contact Details', [{ name: 'Name' }], {
    portals: [
      {
        name: 'Phone Numbers',
        fields: [
          { name: 'Phone Numbers::Number', type: 'text' },
          { name: 'Phone Numbers::Type', options: ['Work', 'Home'], displayType: 'popupList' }
        ]
      }
    ]
  });
  const { webview, save } = fixture(undefined, app);
  const { document } = browser(webview.html);
  expect(webview.html).toContain('Phone Numbers::Number');
  (document.querySelector('.include-related') as DomElement).click();
  (document.querySelector('.related-label') as DomElement).value = 'Your phone numbers';
  (document.querySelector('.related-min') as DomElement).value = '1';
  (document.querySelector('.related-max') as DomElement).value = '3';
  (document.querySelectorAll('.related-field')[1] as DomElement).checked = false;
  (document.querySelector('#save') as DomElement).click();
  await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
  expect(save.mock.calls[0]![0].related?.[0]).toMatchObject({
    portal: 'Phone Numbers',
    label: 'Your phone numbers',
    minRows: 1,
    maxRows: 3,
    fields: [{ fmFieldName: 'Phone Numbers::Number' }]
  });
  expect(save.mock.calls[0]![0].related?.[0]!.fields).toHaveLength(1);
});

function manyPortalApp() {
  return import('../../src/services/fmWebAppModel').then(({ registrationAppFromFields }) =>
    registrationAppFromFields('Contacts', [{ name: 'Name' }], {
      portals: Array.from({ length: 6 }, (_, index) => ({
        name: `Portal${index}`,
        fields: Array.from({ length: 11 }, (_, field) => ({
          name: `Portal${index}::Field${field}`
        }))
      }))
    })
  );
}

it('offers portals as opt-in choices and preselects at most ten fields per new portal', async () => {
  const { webview, save } = fixture(undefined, await manyPortalApp());
  const { document } = browser(webview.html);
  const portals = document.querySelectorAll('.app-related');
  expect(portals).toHaveLength(6);
  for (const portal of portals) {
    expect((portal.querySelector('.include-related') as DomElement).checked).toBe(false);
    expect(portal.querySelectorAll('.related-field:checked')).toHaveLength(10);
    expect(portal.querySelectorAll('.related-field')).toHaveLength(11);
  }
  (document.querySelector('#save') as DomElement).click();
  await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
  expect(save.mock.calls[0]![0].related).toBeUndefined();
});

it('keeps a saved portal selection even when the chosen field is past the first ten', async () => {
  const app = await manyPortalApp();
  const { editableRelatedGroups } = await import('../../src/services/fmWebAppModel');
  const group = editableRelatedGroups(app.definition, app.layout)[0]!;
  app.definition.related = [{ ...group, fields: [group.fields[10]!] }];
  const { webview, save } = fixture(undefined, app);
  const { document } = browser(webview.html);
  expect((document.querySelector('.include-related') as DomElement).checked).toBe(true);
  const checked = document
    .querySelectorAll('.app-related')[0]!
    .querySelectorAll('.related-field:checked');
  expect(checked).toHaveLength(1);
  expect(checked[0]!.getAttribute('data-field')).toBe('10');
  (document.querySelector('#save') as DomElement).click();
  await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
  expect(save.mock.calls[0]![0].related).toEqual(app.definition.related);
});

it('explains portal and field limits before sending an invalid form', async () => {
  const { webview, save } = fixture(undefined, await manyPortalApp());
  const { document, sent } = browser(webview.html);
  const portals = document.querySelectorAll('.app-related');
  for (const portal of portals) (portal.querySelector('.include-related') as DomElement).click();
  (document.querySelector('#save') as DomElement).click();
  expect(document.getElementById('status')?.textContent).toBe(
    'A form can include up to 5 related portals'
  );
  expect(sent).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(document.getElementById('status'));
  for (const portal of Array.from(portals).slice(1))
    (portal.querySelector('.include-related') as DomElement).click();
  (portals[0]!.querySelectorAll('.related-field')[10] as DomElement).checked = true;
  (document.querySelector('#save') as DomElement).click();
  expect(document.getElementById('status')?.textContent).toBe(
    'Choose up to 10 fields from one portal'
  );
  expect(sent).not.toHaveBeenCalled();
  expect(save).not.toHaveBeenCalled();
  (portals[0]!.querySelectorAll('.related-field')[10] as DomElement).checked = false;
  (document.querySelector('#save') as DomElement).click();
  await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
  expect(save.mock.calls[0]![0].related?.[0]!.fields).toHaveLength(10);
});

it.each([
  ['portals', 'A form can include up to 5 related portals'],
  ['fields', 'Choose up to 10 fields from one portal']
])('explains excessive related %s at the host boundary', async (limit, message) => {
  const app = await manyPortalApp();
  const { editableRelatedGroups } = await import('../../src/services/fmWebAppModel');
  const { save, webview } = fixture(undefined, app);
  const groups = editableRelatedGroups(app.definition, app.layout);
  const related =
    limit === 'portals'
      ? groups.map((group) => ({ ...group, fields: group.fields.slice(0, 10) }))
      : [groups[0]];
  receive({ action: 'save', definition: { ...app.definition, related } });
  await vi.waitFor(() =>
    expect(webview.postMessage).toHaveBeenCalledWith({ type: 'error', message })
  );
  expect(save).not.toHaveBeenCalled();
});

it.each(['text', 'email'] as const)(
  'keeps masking only while the editor saves input type %s',
  async (kind) => {
    const app = eventRegistrationExample();
    app.definition.fields[0] = { ...app.definition.fields[0]!, kind: 'text', masked: true };
    const { webview, save } = fixture(undefined, app);
    const { document } = browser(webview.html);
    (document.querySelector('.kind') as DomElement).value = kind;
    (document.querySelector('#save') as DomElement).click();
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect(save.mock.calls[0]![0].fields[0]?.masked).toBe(kind === 'text' ? true : undefined);
  }
);

it.each([
  ['date', 'today-or-later', 'date'],
  ['date', 'today-or-later', 'text'],
  ['number', 'nonnegative-integer', 'number'],
  ['number', 'nonnegative-integer', 'text']
] as const)('saves a %s field with rule %s as %s', async (kind, validation, selected) => {
  const app = eventRegistrationExample();
  app.definition.fields[0] = { ...app.definition.fields[0]!, kind, validation };
  const { webview, save } = fixture(undefined, app);
  const { document } = browser(webview.html);
  (document.querySelector('.kind') as DomElement).value = selected;
  (document.querySelector('#save') as DomElement).click();
  await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
  expect(save.mock.calls[0]![0].fields[0]?.validation).toBe(
    selected === kind ? validation : undefined
  );
});

describe('read-only rules for staff edits', () => {
  it('shows the saved rule and saves a changed one', async () => {
    const app = eventRegistrationExample();
    const [name, , session] = app.definition.fields;
    app.definition.fields[2] = { ...session!, id: 'always' };
    app.definition.fields[0] = { ...name!, readOnly: { fieldId: 'always', equals: 'Morning' } };
    const { webview, save } = fixture(undefined, app);
    const { document } = browser(webview.html);
    expect((document.querySelector('.readonly') as DomElement).value).toBe('field:always');
    expect((document.querySelector('.readonly-value') as DomElement).value).toBe('Morning');

    (document.querySelector('.readonly') as DomElement).value = 'always';
    (document.querySelector('#save') as DomElement).click();
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect(save.mock.calls[0]![0].fields[0]?.readOnly).toBe('always');
  });
});

describe('settings that apply to the selected input type', () => {
  const typedApp = () => {
    const { definition } = eventRegistrationExample();
    const [name, , session] = definition.fields;
    return intakeDefinitionSchema.parse({
      ...definition,
      fields: [
        {
          ...name!,
          id: 'notes',
          fmFieldName: 'Notes',
          label: 'Notes',
          kind: 'textarea',
          maxLength: 500
        },
        {
          ...name!,
          id: 'cv',
          fmFieldName: 'CV',
          label: 'CV',
          kind: 'file',
          maxBytes: 1048576,
          accept: ['.pdf']
        },
        { ...session!, id: 'session', label: 'Session', kind: 'select', display: 'radio' }
      ]
    });
  };
  const hidden = (row: DomElement, selector: string) =>
    Boolean(row.querySelector(selector)?.closest('[data-kinds]')?.hidden);

  it('shows only the settings that apply, and a hidden setting cannot take focus', () => {
    const { webview } = fixture(typedApp());
    const { document, window } = browser(webview.html);
    const rows = document.querySelectorAll('.app-field');
    const [longText, file, choice] = [rows[0]!, rows[1]!, rows[2]!];

    // A Long text input shows neither the file bounds nor the choice settings.
    for (const selector of ['.max-bytes', '.accept', '.choice-display', '.choices']) {
      expect(hidden(longText, selector)).toBe(true);
      const control = longText.querySelector(selector) as DomElement;
      expect(control.disabled).toBe(true);
      control.focus();
      expect(document.activeElement).not.toBe(control);
    }
    // A file input shows only the file bounds; a choice input only the choice settings.
    expect(hidden(file, '.max-bytes')).toBe(false);
    expect(hidden(file, '.accept')).toBe(false);
    expect(hidden(file, '.choice-display')).toBe(true);
    expect(hidden(file, '.choices')).toBe(true);
    expect(hidden(choice, '.choice-display')).toBe(false);
    expect(hidden(choice, '.choices')).toBe(false);
    expect(hidden(choice, '.max-bytes')).toBe(true);
    expect(hidden(choice, '.accept')).toBe(true);
    // Label, page, requiredness, the condition and the character limit stay for every type.
    for (const row of [longText, file, choice]) {
      for (const selector of ['.field-label', '.pageof', '.required', '.showwhen', '.max-length']) {
        expect(row.querySelector(selector)?.closest('[data-kinds]')).toBeNull();
        expect((row.querySelector(selector) as DomElement).disabled).toBe(false);
      }
    }

    // Switching the type reveals only the right options.
    const kind = longText.querySelector('.kind') as DomElement;
    kind.value = 'select';
    kind.dispatchEvent(new window.Event('change', { bubbles: true }));
    expect(hidden(longText, '.choices')).toBe(false);
    expect(hidden(longText, '.choice-display')).toBe(false);
    expect(hidden(longText, '.max-bytes')).toBe(true);
    expect((longText.querySelector('.max-bytes') as DomElement).disabled).toBe(true);
    kind.value = 'file';
    kind.dispatchEvent(new window.Event('change', { bubbles: true }));
    expect(hidden(longText, '.max-bytes')).toBe(false);
    expect((longText.querySelector('.max-bytes') as DomElement).disabled).toBe(false);
    expect(hidden(longText, '.choices')).toBe(true);
    expect((longText.querySelector('.choices') as DomElement).disabled).toBe(true);
  });

  it('saves the same values when nothing was edited', async () => {
    const app = typedApp();
    const { webview, save } = fixture(app);
    const { document } = browser(webview.html);
    (document.querySelector('#save') as DomElement).click();
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect(save.mock.calls[0]![0].fields).toEqual(app.fields);
  });

  it('does not bring back settings that no longer apply after a type change', async () => {
    const first = fixture(typedApp());
    const a = browser(first.webview.html);
    const rows = a.document.querySelectorAll('.app-field');
    // The file input becomes Text and the choice input becomes Long text.
    (rows[1]!.querySelector('.kind') as DomElement).value = 'text';
    (rows[1]!.querySelector('.kind') as DomElement).dispatchEvent(
      new a.window.Event('change', { bubbles: true })
    );
    (rows[2]!.querySelector('.kind') as DomElement).value = 'textarea';
    (rows[2]!.querySelector('.kind') as DomElement).dispatchEvent(
      new a.window.Event('change', { bubbles: true })
    );
    (a.document.querySelector('#save') as DomElement).click();
    await vi.waitFor(() => expect(first.save).toHaveBeenCalledOnce());
    const saved = first.save.mock.calls[0]![0];
    expect(saved.fields[1]).toMatchObject({ id: 'cv', kind: 'text' });
    expect(saved.fields[1]!.maxBytes).toBeUndefined();
    expect(saved.fields[1]!.accept).toBeUndefined();
    expect(saved.fields[1]!.options).toBeUndefined();
    expect(saved.fields[1]!.display).toBeUndefined();
    expect(saved.fields[2]).toMatchObject({ id: 'session', kind: 'textarea' });
    expect(saved.fields[2]!.options).toBeUndefined();
    expect(saved.fields[2]!.display).toBeUndefined();
    // The Long text field keeps the character limit that still applies to it.
    expect(saved.fields[0]).toMatchObject({ id: 'notes', kind: 'textarea', maxLength: 500 });

    // Reopening the saved form shows no stale file or choice values.
    first.panel.dispose();
    (a.window as unknown as { close(): void }).close();
    const second = fixture(saved);
    const b = browser(second.webview.html);
    const reopened = b.document.querySelectorAll('.app-field');
    expect(hidden(reopened[1]!, '.max-bytes')).toBe(true);
    expect(hidden(reopened[1]!, '.accept')).toBe(true);
    expect((reopened[1]!.querySelector('.accept') as DomElement).value).toBe('');
    expect(hidden(reopened[2]!, '.choices')).toBe(true);
    expect((reopened[2]!.querySelector('.choices') as DomElement).value).toBe('');
    expect((reopened[0]!.querySelector('.max-length') as DomElement).value).toBe('500');
  });
});

describe('Prepare for publishing from the saved editor', () => {
  const mappedApp = () => {
    const app = eventRegistrationExample();
    return {
      ...app,
      layout: {
        ...app.layout,
        id: 'dacaaabb-1111-4111-8111-111111111111',
        fmLayoutName: ' Registrations '
      }
    };
  };

  it('opens the publish page for the saved form without rewriting the source definition', async () => {
    const { webview, save } = fixture(undefined, mappedApp());
    const { document } = browser(webview.html);
    expect(document.querySelector('[data-action="publish"]')?.textContent).toBe('Publish…');
    (document.querySelector('[data-action="publish"]') as DomElement).click();
    await vi.waitFor(() => expect(vscode.commands.executeCommand).toHaveBeenCalled());
    expect(save).not.toHaveBeenCalled();
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
      'filemakerDataApiTools.publishPortal',
      { starterId: 'event-registration', action: 'publish' }
    );
  });

  it('requires a save before preparing an unsaved replacement mapping', () => {
    const { webview, save } = fixture(undefined, mappedApp(), true);
    const { document, sent } = browser(webview.html);
    (document.querySelector('[data-action="publish"]') as DomElement).click();
    expect(document.body.textContent).toContain('Save your changes before preparing');
    expect(sent).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
  });

  it('keeps Save disabled until the publishing command returns', async () => {
    const { webview } = fixture(undefined, mappedApp());
    let complete: () => void = () => {};
    vi.mocked(vscode.commands.executeCommand).mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          complete = resolve;
        })
    );
    const { document } = browser(webview.html);
    const saveButton = document.getElementById('save') as DomElement;
    (document.querySelector('[data-action="publish"]') as DomElement).click();
    expect(saveButton.disabled).toBe(true);
    await vi.waitFor(() => expect(vscode.commands.executeCommand).toHaveBeenCalled());
    complete();
    await vi.waitFor(() => expect(saveButton.disabled).toBe(false));
  });

  it('asks the user to save edits before preparing the form', () => {
    const { webview, save } = fixture(undefined, mappedApp());
    const { document, window, sent } = browser(webview.html);
    const title = document.getElementById('title') as DomElement;
    title.value = 'Unsaved form title';
    title.dispatchEvent(new window.Event('input', { bubbles: true }));
    const button = document.querySelector('[data-action="publish"]') as DomElement;
    button.click();
    button.click();
    expect(document.body.textContent).toContain('Save your changes before preparing');
    expect(sent).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
  });

  it('still asks the user to save after cancelling a field source change', async () => {
    const { webview, save } = fixture(undefined, mappedApp());
    const { document, window } = browser(webview.html);
    const title = document.getElementById('title') as DomElement;
    title.dispatchEvent(new window.Event('input', { bubbles: true }));
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValueOnce(undefined as never);
    (document.querySelector('[data-action="source"]') as DomElement).click();
    await vi.waitFor(() => expect(vscode.window.showWarningMessage).toHaveBeenCalled());
    window.dispatchEvent(
      new window.MessageEvent('message', {
        data: { type: 'unchanged', message: 'Your edits remain in this tab.' }
      })
    );
    (document.querySelector('[data-action="publish"]') as DomElement).click();
    expect(document.body.textContent).toContain('Save your changes before preparing');
    expect(save).not.toHaveBeenCalled();
    expect(vscode.commands.executeCommand).not.toHaveBeenCalled();
  });

  it('offers a mapping path for a form that still uses sample fields', async () => {
    const { webview, save } = fixture();
    const { document } = browser(webview.html);
    (document.querySelector('[data-action="publish"]') as DomElement).click();
    await vi.waitFor(() => expect(vscode.window.showWarningMessage).toHaveBeenCalled());
    expect(save).not.toHaveBeenCalled();
    expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
      expect.stringContaining('Choose FileMaker fields')
    );
    expect(vscode.commands.executeCommand).not.toHaveBeenCalledWith(
      'filemakerDataApiTools.publishPortal',
      expect.anything()
    );
  });

  it('keeps the sample preview action independent', async () => {
    const { webview, run, save } = fixture(undefined, mappedApp());
    const { document } = browser(webview.html);
    (document.querySelector('[data-action="preview"]') as DomElement).click();
    await vi.waitFor(() => expect(run).toHaveBeenCalledWith('preview'));
    expect(save).toHaveBeenCalledOnce();
    expect(vscode.commands.executeCommand).not.toHaveBeenCalledWith(
      'filemakerDataApiTools.buildPortal',
      expect.anything()
    );
  });
});

describe('a jump between pages in the form editor', () => {
  // Registration type -> Employer details -> Review, where the session choice on the first
  // page jumps to Review. The starter's session select is the single-choice input.
  const pages3 = (withJump: boolean): IntakeDefinition => {
    const app = eventRegistrationExample();
    const saved = JSON.parse(JSON.stringify(app.definition)) as Record<string, unknown>;
    saved.schemaVersion = INTAKE_SCHEMA_VERSION;
    saved.fields = (saved.fields as Array<Record<string, unknown>>).map((field) => ({
      ...field,
      pageId: field.id === 'session' ? 'page-1' : field.id === 'notes' ? 'page-3' : 'page-2'
    }));
    saved.pages = [
      {
        id: 'page-1',
        title: 'Registration type',
        ...(withJump
          ? { branch: { fieldId: 'session', equals: 'Morning', targetPageId: 'page-3' } }
          : {})
      },
      { id: 'page-2', title: 'Employer details' },
      { id: 'page-3', title: 'Review' }
    ];
    return saved as unknown as IntakeDefinition;
  };

  it('reopens a saved jump in the page controls and saves it back unchanged', async () => {
    const { webview, save } = fixture(pages3(true));
    const { document } = browser(webview.html);
    const first = document.querySelectorAll('.app-page')[0]!;
    expect((first.querySelector('.branch-field') as DomElement).value).toBe('session');
    expect((first.querySelector('.branch-when') as DomElement).hidden).toBe(false);
    expect(
      Array.from(first.querySelector('.branch-choice')!.querySelectorAll('option')).map(
        (option) => option.value
      )
    ).toEqual(['', 'Morning', 'Afternoon']);
    expect(
      Array.from(first.querySelector('.branch-target')!.querySelectorAll('option')).map(
        (option) => option.value
      )
    ).toEqual(['', 'page-2', 'page-3']);
    (document.getElementById('save') as DomElement).click();
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
    const definition = save.mock.calls[0]![0];
    expect(definition.pages?.[0]?.branch).toEqual({
      fieldId: 'session',
      equals: 'Morning',
      targetPageId: 'page-3'
    });
    expect(definition.pages?.[1]?.branch).toBeUndefined();
    expect(definition.pages?.[2]?.branch).toBeUndefined();
  });

  it('configures a jump from the page controls and saves it with the form', async () => {
    const { webview, save } = fixture(pages3(false));
    const { document, window } = browser(webview.html);
    const first = document.querySelectorAll('.app-page')[0]!;
    const fieldSelect = first.querySelector('.branch-field') as DomElement;
    fieldSelect.value = 'session';
    fieldSelect.dispatchEvent(new window.Event('change', { bubbles: true }));
    // The value and target controls appear with the input chosen; the value starts unset so
    // the creator picks the matching answer deliberately.
    expect(first.querySelector('.branch-when')!.hidden).toBe(false);
    expect((first.querySelector('.branch-choice') as DomElement).value).toBe('');
    (first.querySelector('.branch-choice') as DomElement).value = 'Afternoon';
    (first.querySelector('.branch-target') as DomElement).value = 'page-3';
    (document.getElementById('save') as DomElement).click();
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect(save.mock.calls[0]![0].pages?.[0]?.branch).toEqual({
      fieldId: 'session',
      equals: 'Afternoon',
      targetPageId: 'page-3'
    });
  });

  it('refuses the save with an actionable message when the jump’s target page is removed', async () => {
    const { webview, save } = fixture(pages3(true));
    const { document } = browser(webview.html);
    const blocks = document.querySelectorAll('.app-page');
    (blocks[2]!.querySelector('[data-page-remove]') as DomElement).click();
    (document.getElementById('save') as DomElement).click();
    await vi.waitFor(() =>
      expect(document.getElementById('status')?.textContent).toContain(
        'The jump on “Registration type” must target a later page of this form.'
      )
    );
    expect(save).not.toHaveBeenCalled();
  });

  it('refuses the save when the controlling input moves off the jumping page', async () => {
    const { webview, save } = fixture(pages3(true));
    const { document, window } = browser(webview.html);
    const sessionRow = document.querySelectorAll('.app-field')[2]!;
    const pageof = sessionRow.querySelector('.pageof') as DomElement;
    pageof.value = 'page-2';
    pageof.dispatchEvent(new window.Event('change', { bubbles: true }));
    // The jump still names the input, now visible as unavailable rather than silently dropped.
    const first = document.querySelectorAll('.app-page')[0]!;
    expect((first.querySelector('.branch-field') as DomElement).value).toBe('session');
    expect(
      (first.querySelector('.branch-field') as DomElement).querySelector('option[value="session"]')
        ?.textContent
    ).toContain('unavailable now');
    (document.getElementById('save') as DomElement).click();
    await vi.waitFor(() =>
      expect(document.getElementById('status')?.textContent).toContain(
        'The jump on “Registration type” must name a single-choice input of the same page'
      )
    );
    expect(save).not.toHaveBeenCalled();
  });

  it('refuses a half-configured jump with what to choose', async () => {
    const { webview, save } = fixture(pages3(false));
    const { document, window } = browser(webview.html);
    const first = document.querySelectorAll('.app-page')[0]!;
    const fieldSelect = first.querySelector('.branch-field') as DomElement;
    fieldSelect.value = 'session';
    fieldSelect.dispatchEvent(new window.Event('change', { bubbles: true }));
    (document.getElementById('save') as DomElement).click();
    await vi.waitFor(() =>
      expect(document.getElementById('status')?.textContent).toContain(
        'Each jump needs a value from its input and a later page'
      )
    );
    expect(save).not.toHaveBeenCalled();
  });
});

describe('staff dashboard settings', () => {
  it('shows the saved dashboard mappings and saves changes or clears them', async () => {
    const app = contactsStaffGridExample();
    const { webview, save } = fixture(undefined, app);
    const { document } = browser(webview.html);
    expect((document.querySelector('#dashboard-sum') as DomElement).value).toBe('score');
    expect((document.querySelector('#dashboard-group') as DomElement).value).toBe('status');
    expect((document.querySelector('#dashboard-filter') as DomElement).value).toBe('status');

    (document.querySelector('#dashboard-filter') as DomElement).value = '';
    (document.querySelector('#save') as DomElement).click();
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect(save.mock.calls[0]![0].staffDashboard).toEqual({
      sumFieldId: 'score',
      groupFieldId: 'status'
    });
  });

  it('saves no dashboard mapping when the form never opted in', async () => {
    const plain = fixture(undefined, eventRegistrationExample());
    const plainDoc = browser(plain.webview.html).document;
    expect((plainDoc.querySelector('#dashboard-sum') as DomElement).value).toBe('');
    (plainDoc.querySelector('#save') as DomElement).click();
    await vi.waitFor(() => expect(plain.save).toHaveBeenCalledOnce());
    expect(plain.save.mock.calls[0]![0].staffDashboard).toBeUndefined();
  });
});

describe('staff timeline settings', () => {
  it('shows and saves the timeline label, start and end Date fields', async () => {
    const app = eventRegistrationExample();
    app.definition.fields.push(
      {
        id: 'starts',
        fmFieldName: 'Starts',
        label: 'Starts',
        kind: 'date',
        required: false,
        helpText: '',
        maxLength: 10
      },
      {
        id: 'ends',
        fmFieldName: 'Ends',
        label: 'Ends',
        kind: 'date',
        required: false,
        helpText: '',
        maxLength: 10
      }
    );
    app.definition.staffTimeline = {
      labelFieldId: 'name',
      startFieldId: 'starts',
      endFieldId: 'ends'
    };
    const { webview, save } = fixture(undefined, app);
    const { document } = browser(webview.html);
    expect((document.querySelector('#timeline-label') as DomElement).value).toBe('name');
    expect((document.querySelector('#timeline-start') as DomElement).value).toBe('starts');
    expect((document.querySelector('#timeline-end') as DomElement).value).toBe('ends');

    (document.querySelector('#timeline-label') as DomElement).value = 'session';
    (document.querySelector('#save') as DomElement).click();
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect(save.mock.calls[0]![0].staffTimeline).toEqual({
      labelFieldId: 'session',
      startFieldId: 'starts',
      endFieldId: 'ends'
    });
  });
});

describe('staff calendar settings', () => {
  it('shows and saves the calendar label, start and optional end Date fields and validates them', async () => {
    const app = eventRegistrationExample();
    app.definition.fields.push(
      {
        id: 'starts',
        fmFieldName: 'Starts',
        label: 'Starts',
        kind: 'date',
        required: false,
        helpText: '',
        maxLength: 10
      },
      {
        id: 'ends',
        fmFieldName: 'Ends',
        label: 'Ends',
        kind: 'date',
        required: false,
        helpText: '',
        maxLength: 10
      }
    );
    app.definition.staffCalendar = { labelFieldId: 'name', startFieldId: 'starts' };
    const { webview, save } = fixture(undefined, app);
    const { document } = browser(webview.html);
    expect((document.querySelector('#calendar-label') as DomElement).value).toBe('name');
    expect((document.querySelector('#calendar-start') as DomElement).value).toBe('starts');
    expect((document.querySelector('#calendar-end') as DomElement).value).toBe('');

    (document.querySelector('#calendar-end') as DomElement).value = 'ends';
    (document.querySelector('#save') as DomElement).click();
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect(save.mock.calls[0]![0].staffCalendar).toEqual({
      labelFieldId: 'name',
      startFieldId: 'starts',
      endFieldId: 'ends'
    });
  });

  it('turns the calendar off when its label is emptied, as the timeline does', async () => {
    const app = eventRegistrationExample();
    app.definition.fields.push({
      id: 'starts',
      fmFieldName: 'Starts',
      label: 'Starts',
      kind: 'date',
      required: false,
      helpText: '',
      maxLength: 10
    });
    app.definition.staffCalendar = { labelFieldId: 'name', startFieldId: 'starts' };
    const { webview, save } = fixture(undefined, app);
    const { document } = browser(webview.html);
    (document.querySelector('#calendar-label') as DomElement).value = '';
    (document.querySelector('#save') as DomElement).click();
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect(save.mock.calls[0]![0].staffCalendar).toBeUndefined();
  });

  it('refuses a calendar whose end Date field is the same as its start', async () => {
    const app = eventRegistrationExample();
    app.definition.fields.push(
      {
        id: 'starts',
        fmFieldName: 'Starts',
        label: 'Starts',
        kind: 'date',
        required: false,
        helpText: '',
        maxLength: 10
      },
      {
        id: 'ends',
        fmFieldName: 'Ends',
        label: 'Ends',
        kind: 'date',
        required: false,
        helpText: '',
        maxLength: 10
      }
    );
    app.definition.staffCalendar = { labelFieldId: 'name', startFieldId: 'starts' };
    const bad = fixture(undefined, app);
    const badDoc = browser(bad.webview.html).document;
    (badDoc.querySelector('#calendar-start') as DomElement).value = 'starts';
    (badDoc.querySelector('#calendar-end') as DomElement).value = 'starts';
    (badDoc.querySelector('#save') as DomElement).click();
    expect((badDoc.querySelector('#status') as DomElement).textContent).toMatch(
      /different Date field.*staff calendar|staff calendar.*different Date field/i
    );
    expect(bad.save).not.toHaveBeenCalled();
  });
});

it('leaves a field out of the write, and refuses it on a required field', async () => {
  const app = eventRegistrationExample();
  const { webview, save } = fixture(undefined, app);
  const { document } = browser(webview.html);
  const rows = document.querySelectorAll('.app-field');
  const name = rows[0]!;
  const notes = rows[3]!;
  // A required field cannot be left out: the record needs it, and the screen says so.
  (name.querySelector('.omit') as DomElement).checked = true;
  (document.querySelector('#save') as DomElement).click();
  expect(document.getElementById('status')?.textContent).toBe(
    '“Your name” is required: a required field cannot be left out of the write.'
  );
  expect(save).not.toHaveBeenCalled();
  // An optional text field may be left out, and the setting is saved with it.
  (name.querySelector('.omit') as DomElement).checked = false;
  (notes.querySelector('.kind') as DomElement).value = 'text';
  (notes.querySelector('.omit') as DomElement).checked = true;
  (document.querySelector('#save') as DomElement).click();
  await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
  expect(save.mock.calls[0]![0].fields[3]?.omitFromWrite).toBe(true);
});

it('reports a saved omit setting that the new input type cannot carry', async () => {
  const app = eventRegistrationExample();
  app.definition.fields[3] = { ...app.definition.fields[3]!, kind: 'text', omitFromWrite: true };
  const { webview, save } = fixture(undefined, app);
  const { document } = browser(webview.html);
  const notes = document.querySelectorAll('.app-field')[3]!;
  (notes.querySelector('.kind') as DomElement).value = 'email';
  (document.querySelector('#save') as DomElement).click();
  expect(document.getElementById('status')?.textContent).toBe(
    'Only a text field can be left out of the write: “Anything we should know?” is no longer a text field. Switch it back to Text or clear the setting.'
  );
  expect(save).not.toHaveBeenCalled();
});

it('saves a type change after the omit setting was cleared', async () => {
  const app = eventRegistrationExample();
  app.definition.fields[3] = { ...app.definition.fields[3]!, kind: 'text', omitFromWrite: true };
  const { webview, save } = fixture(undefined, app);
  const { document } = browser(webview.html);
  const notes = document.querySelectorAll('.app-field')[3]!;
  // The author clears the setting while the field is still a text field, then changes the type.
  // The cleared setting is gone, so it must not block the save.
  (notes.querySelector('.omit') as DomElement).checked = false;
  (notes.querySelector('.kind') as DomElement).value = 'email';
  (document.querySelector('#save') as DomElement).click();
  await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
  expect(save.mock.calls[0]![0].fields[3]?.kind).toBe('email');
  expect(save.mock.calls[0]![0].fields[3]?.omitFromWrite).toBeUndefined();
});

it('reports a newly ticked omit setting that the new input type cannot carry', async () => {
  const app = eventRegistrationExample();
  app.definition.fields[3] = { ...app.definition.fields[3]!, kind: 'text' };
  const { webview, save } = fixture(undefined, app);
  const { document } = browser(webview.html);
  const notes = document.querySelectorAll('.app-field')[3]!;
  // The author ticks the setting on a text field and then changes the type before saving: the
  // new setting is reported, not dropped quietly.
  (notes.querySelector('.omit') as DomElement).checked = true;
  (notes.querySelector('.kind') as DomElement).value = 'email';
  (document.querySelector('#save') as DomElement).click();
  expect(document.getElementById('status')?.textContent).toBe(
    'Only a text field can be left out of the write: “Anything we should know?” is no longer a text field. Switch it back to Text or clear the setting.'
  );
  expect(save).not.toHaveBeenCalled();
});

it('opens and saves a customer list and detail without changing their access or owner field', async () => {
  const original = eventRegistrationExample().definition;
  const saved = intakeDefinitionSchema.parse({
    ...original,
    views: {
      customerEmailFieldId: 'email',
      list: { fields: ['name'], access: 'customer' },
      detail: { fields: ['name'], access: 'customer' }
    }
  });
  const { webview, save } = fixture(saved);
  const { document, window } = browser(webview.html);
  expect(document.querySelector('.list-access')?.value).toBe('customer');
  expect(document.querySelector('.detail-access')?.value).toBe('customer');
  expect(document.querySelector('#customer-email-field')?.value).toBe('email');
  expect(document.querySelectorAll('#customer-email-field option')).toHaveLength(2);
  const title = document.getElementById('title') as DomElement;
  title.value = 'Updated customer page';
  title.dispatchEvent(new window.Event('input', { bubbles: true }));
  (document.querySelector('[data-action="preview"]') as DomElement).click();
  await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
  expect(save.mock.calls[0]![0].views).toEqual(saved.views);
});

it('offers newly selected email types in the customer owner field', () => {
  const { webview } = fixture();
  const { document, window } = browser(webview.html);
  const kind = document.querySelector('.app-field .kind') as DomElement;
  kind.value = 'email';
  kind.dispatchEvent(new window.Event('change', { bubbles: true }));
  expect(document.querySelector('#customer-email-field option[value="name"]')).toBeTruthy();
});

it.each(['no-new', 'read-only'] as const)(
  'opens and saves a page that shows records only: %s',
  async (recordUse) => {
    const original = eventRegistrationExample().definition;
    const { webview, save } = fixture(intakeDefinitionSchema.parse({ ...original, recordUse }));
    const { document } = browser(webview.html);
    expect(document.querySelector('#record-use')?.value).toBe(recordUse);
    (document.querySelector('[data-action="preview"]') as DomElement).click();
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect(save.mock.calls[0]![0].recordUse).toBe(recordUse);
  }
);

it('accepts new records again once that is chosen', async () => {
  const original = eventRegistrationExample().definition;
  const { webview, save } = fixture(
    intakeDefinitionSchema.parse({ ...original, recordUse: 'read-only' })
  );
  const { document } = browser(webview.html);
  (document.querySelector('#record-use') as DomElement).value = '';
  (document.querySelector('[data-action="preview"]') as DomElement).click();
  await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
  expect(save.mock.calls[0]![0].recordUse).toBeUndefined();
});

it('says what to do when a page that takes no submissions still has a follow-up', async () => {
  const original = eventRegistrationExample().definition;
  const { webview, save } = fixture(
    intakeDefinitionSchema.parse({
      ...original,
      confirmation: { addressFieldId: 'email', subject: 'Hi', body: 'Hi' }
    })
  );
  const { document } = browser(webview.html);
  (document.querySelector('#record-use') as DomElement).value = 'no-new';
  (document.querySelector('[data-action="preview"]') as DomElement).click();
  await vi.waitFor(() =>
    expect(document.getElementById('status')?.textContent).toBe(
      'A page that does not accept new records cannot send a confirmation email. Turn it off, or let visitors add records.'
    )
  );
  expect(save).not.toHaveBeenCalled();
});
