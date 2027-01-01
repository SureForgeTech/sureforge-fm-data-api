import { readFileSync } from 'fs';
import path from 'path';
import * as vscode from 'vscode';
import { describe, expect, it, vi } from 'vitest';
import {
  eventRegistrationExample,
  intakeDefinitionSchema,
  type IntakeDefinition
} from '@fmweb/shared';
import { FmWebAppPanel, renderAppEditor } from '../../src/webviews/fmWebApp';
import { loadPage } from '../helpers/jsdomPage';

const client = readFileSync(
  path.resolve(__dirname, '../../src/webviews/fmWebApp/ui/main.js'),
  'utf8'
);

const webview = {
  html: '',
  cspSource: 'vscode-resource:',
  asWebviewUri: (uri: unknown) => String(uri)
};
const context = { extensionUri: { fsPath: '/extension' }, subscriptions: [] };

const app = eventRegistrationExample();

type Page = { id: string; title: string; description: string };

function definition(pages: Page[]): IntakeDefinition {
  return {
    ...app.definition,
    pages,
    fields: app.definition.fields.map((field, index) => ({
      ...field,
      pageId: pages[Math.min(index, pages.length - 1)]!.id
    }))
  };
}

function pageIds(document: { querySelectorAll(selector: string): unknown[] }): string[] {
  return Array.from(
    document.querySelectorAll('.app-page') as Array<{ dataset: { pageId: string } }>
  ).map((block) => block.dataset.pageId);
}

function open(pages: Page[]) {
  const html = renderAppEditor(
    webview as never,
    context as never,
    definition(pages),
    definition(pages).fields as never,
    'Sample fields'
  );
  return loadPage(html, client);
}

function click(document: unknown, selector: string) {
  const found = (
    document as { querySelector(selector: string): { click(): void } | null }
  ).querySelector(selector);
  if (!found) throw new Error(`No ${selector} in the form editor.`);
  found.click();
}

describe('FM Web app page identifiers', () => {
  it('gives a new page an identifier no page of the reopened form already uses', () => {
    // The form as it comes back after its middle page was removed: the pages keep the
    // identifiers they were saved with, so the next one must not be one of them.
    const { document } = open([
      { id: 'page-1', title: 'One', description: '' },
      { id: 'page-3', title: 'Three', description: 'the third page' }
    ]);
    expect(pageIds(document)).toEqual(['page-1', 'page-3']);

    click(document, '[data-page-add]');

    const after = pageIds(document);
    expect(after).toHaveLength(3);
    // Each page needs its own identifier.
    expect(new Set(after).size).toBe(after.length);
  });

  it('gives a new page an identifier of its own when the saved identifiers are not page-N', () => {
    const { document } = open([
      { id: 'details', title: 'Details', description: '' },
      { id: 'page-3', title: 'Three', description: '' }
    ]);

    click(document, '[data-page-add]');

    const after = pageIds(document);
    expect(after).toHaveLength(3);
    expect(new Set(after).size).toBe(after.length);
  });

  it('opens a form saved with two pages sharing an identifier and saves it', () => {
    const { document, posted } = open([
      { id: 'page-1', title: 'One', description: '' },
      { id: 'page-3', title: 'Three', description: 'the third page' },
      { id: 'page-3', title: 'New', description: 'the third page' }
    ]);

    (document.getElementById('save') as unknown as { click(): void }).click();

    expect(posted).toHaveLength(1);
    const saved = posted[0]!.definition as IntakeDefinition;
    const ids = (saved.pages ?? []).map((page) => page.id);
    expect(ids.length).toBeGreaterThan(1);
    expect(new Set(ids).size).toBe(ids.length);
    const checked = intakeDefinitionSchema.safeParse(saved);
    expect(checked.success).toBe(true);
  });

  it('names the pages that share an identifier when a save carries one', async () => {
    const app = eventRegistrationExample();
    const postMessage = vi.fn<(message: unknown) => Promise<boolean>>(async () => true);
    let listener: ((message: unknown) => void) | undefined;
    const panel = {
      webview: {
        html: '',
        cspSource: 'vscode-resource:',
        asWebviewUri: (uri: unknown) => String(uri),
        onDidReceiveMessage: (l: (message: unknown) => void) => {
          listener = l;
        },
        postMessage
      },
      reveal: vi.fn(),
      onDidDispose: () => undefined,
      dispose: vi.fn()
    };
    vi.mocked(vscode.window.createWebviewPanel).mockReturnValue(panel as never);
    FmWebAppPanel.open(context as never, app.definition, app.layout, {
      save: vi.fn(async () => undefined),
      run: vi.fn(async () => undefined),
      assertAvailable: vi.fn()
    });
    const clashing = {
      ...app.definition,
      pages: [
        { id: 'page-1', title: 'One', description: '' },
        { id: 'page-3', title: 'Three', description: '' },
        { id: 'page-3', title: 'New', description: '' }
      ]
    };
    listener?.({ action: 'save', definition: clashing });
    await vi.waitFor(() => expect(postMessage).toHaveBeenCalled());
    const message = postMessage.mock.calls.at(-1)![0] as unknown as {
      type: string;
      message: string;
    };
    expect(message.type).toBe('error');
    expect(message.message).toContain('page-3');
    expect(message.message).not.toContain('character limits');
  });
});
