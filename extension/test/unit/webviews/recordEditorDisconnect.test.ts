import { readFileSync } from 'fs';
import path from 'path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';

import { RecordEditorPanel } from '../../../src/webviews/recordEditor';
import { JSDOM, loadPage } from '../../helpers/jsdomPage';
import { InMemoryMemento } from '../mocks';

const uiSource = readFileSync(
  path.resolve(__dirname, '../../../src/webviews/recordEditor/ui/index.js'),
  'utf8'
);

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
  (RecordEditorPanel as unknown as { currentPanel: unknown }).currentPanel = undefined;
  RecordEditorPanel.createOrShow(
    { extensionUri: { fsPath: '/ext' }, workspaceState: new InMemoryMemento() } as never,
    {
      listProfiles: vi.fn(async () => []),
      getProfile: vi.fn(),
      getActiveProfileId: () => undefined
    } as never,
    {} as never,
    {} as never,
    { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } as never
  );
  return (
    vi.mocked(vscode.window.createWebviewPanel).mock.results.at(-1)?.value as {
      webview: { html: string };
    }
  ).webview.html;
}

function editorPage(dirty = true) {
  const page = loadPage(pageHtml(), uiSource);
  page.send({
    type: 'init',
    payload: {
      profiles: [
        { id: 'p', name: 'P' },
        { id: 'other', name: 'Other' }
      ],
      activeProfileId: 'p'
    }
  });
  page.send({
    type: 'layoutsLoaded',
    payload: { profileId: 'p', layouts: ['Layout', ' Other Layout '] }
  });
  page.document.getElementById('recordIdInput')!.value = '1';
  page.send({
    type: 'recordLoaded',
    payload: {
      profileId: 'p',
      layout: 'Layout',
      fields: [{ name: 'Name', type: 'text' }],
      presentationFields: [{ name: 'Name', type: 'text' }],
      record: { recordId: '1', fieldData: { Name: 'before' } }
    }
  });
  if (dirty)
    page.window.eval(
      `const input = document.querySelector('#fieldEditor input, #fieldEditor textarea'); input.value = 'after'; input.dispatchEvent(new Event('input'));`
    );
  return page;
}

function savePage() {
  const page = editorPage();
  page.document.getElementById('saveButton')!.click();
  return page;
}

describe.skipIf(!JSDOM)('Record Editor Save after its extension host disconnects', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    (vscode.workspace as unknown as { isTrusted: boolean }).isTrusted = true;
  });

  afterEach(() => vi.useRealTimers());

  it('keeps waiting when a live host acknowledges Save, then shows its trust refusal', () => {
    const page = savePage();
    page.send({ type: 'saveReceived' });
    vi.advanceTimersByTime(2500);
    expect(page.document.getElementById('status')?.textContent).toBe('Saving...');

    page.send({ type: 'error', message: 'The record editor is disabled in untrusted workspaces.' });
    expect(page.document.getElementById('status')?.textContent).toContain('untrusted workspaces');
    expect(page.document.getElementById('saveButton')?.disabled).toBe(false);
  });

  it('keeps inputs read-only until the save finishes', () => {
    const { document, send } = savePage();
    const field = document.getElementById('fieldEditor')!.querySelector('input, textarea')!;
    expect(field.getAttribute('readonly')).not.toBeNull();
    send({ type: 'saveReceived' });
    expect(field.getAttribute('readonly')).not.toBeNull();
    send({ type: 'saveCancelled' });
    expect(field.getAttribute('readonly')).toBeNull();
    expect(field.value).toBe('after');
  });

  it('explains a disconnected panel instead of leaving Saving on screen forever', () => {
    const page = savePage();
    expect(page.document.getElementById('status')?.textContent).toBe('Saving...');
    vi.advanceTimersByTime(2000);

    expect(page.document.getElementById('status')?.textContent).toMatch(
      /did not answer Save.*workspace is now untrusted/
    );
    expect(page.document.getElementById('status')?.textContent).toContain(
      'check the record before repeating Save'
    );
    expect(page.document.getElementById('saveButton')?.disabled).toBe(false);
  });
});

describe.skipIf(!JSDOM)('Record Editor draft protection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (vscode.workspace as { isTrusted: boolean }).isTrusted = true;
  });

  it('loads a record immediately when the draft has no changes', () => {
    const { document, posted } = editorPage(false);
    document.getElementById('loadButton')!.click();
    expect(posted.at(-1)).toEqual({
      type: 'loadRecord',
      payload: { profileId: 'p', layout: 'Layout', recordId: '1' }
    });
    expect(posted.some(({ type }) => type === 'confirmDiscardDraft')).toBe(false);
  });

  it('keeps the current draft and target when the panel is opened for a different record', () => {
    const { document, send, posted } = editorPage();
    const reopen = {
      type: 'init',
      payload: {
        profiles: [{ id: 'p', name: 'P' }],
        defaults: { profileId: 'p', layout: ' Other Layout ', recordId: '42' }
      }
    };
    send(reopen);
    expect(document.getElementById('layoutSelect')?.value).toBe('Layout');
    expect(document.getElementById('recordIdInput')?.value).toBe('1');
    expect(document.getElementById('fieldEditor')?.querySelector('input, textarea')?.value).toBe(
      'after'
    );
    expect(document.getElementById('status')?.textContent).toContain(
      'Your unsaved changes are still here.'
    );
    expect(posted.some(({ type }) => type === 'loadRecord')).toBe(false);

    document.getElementById('discardButton')!.click();
    send(reopen);
    expect(document.getElementById('recordIdInput')?.value).toBe('42');
    expect(posted.at(-1)).toEqual({
      type: 'loadRecord',
      payload: { profileId: 'p', layout: ' Other Layout ', recordId: '42' }
    });
  });

  it('reloads after a save conflict only after discard is confirmed', () => {
    const { document, send, posted } = editorPage();
    send({ type: 'saveConflict', payload: { recordId: '1', changedByOthers: ['Name'] } });
    document.getElementById('reloadAfterConflictButton')!.click();
    expect(posted.at(-1)).toEqual({ type: 'confirmDiscardDraft' });
    expect(document.getElementById('fieldEditor')?.querySelector('input, textarea')?.value).toBe(
      'after'
    );
    expect(posted.some(({ type }) => type === 'loadRecord')).toBe(false);

    send({ type: 'discardDraftConfirmed', confirmed: true });
    expect(posted.at(-1)).toEqual({
      type: 'loadRecord',
      payload: { profileId: 'p', layout: 'Layout', recordId: '1' }
    });
    send({
      type: 'recordLoaded',
      payload: {
        profileId: 'p',
        layout: 'Layout',
        fields: [{ name: 'Name', type: 'text' }],
        record: { recordId: '1', fieldData: { Name: 'changed by another user' } }
      }
    });
    expect(document.getElementById('fieldEditor')?.querySelector('input, textarea')?.value).toBe(
      'changed by another user'
    );
  });

  it.each(['loadButton', 'saveButton'])(
    'asks the user to try opening the other record again while %s is busy',
    (buttonId) => {
      const { document, send } = editorPage(buttonId === 'saveButton');
      document.getElementById(buttonId)!.click();
      expect(document.getElementById(buttonId)?.disabled).toBe(true);
      send({
        type: 'init',
        payload: {
          profiles: [{ id: 'p', name: 'P' }],
          defaults: { profileId: 'p', layout: ' Other Layout ', recordId: '42' }
        }
      });
      expect(document.getElementById('recordIdInput')?.value).toBe('1');
      expect(document.getElementById('status')?.textContent).toBe(
        'Wait for this operation to finish, then open the other record again.'
      );
      send({ type: 'saveCancelled' });
    }
  );

  it('runs Load on Enter in Record ID and waits for permission to replace a draft', () => {
    const page = editorPage();
    const { document, posted, send, window } = page;
    const draft = document.getElementById('fieldEditor')!.querySelector('input, textarea')!;
    const enter = () =>
      window.eval(
        `document.getElementById('recordIdInput').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', cancelable: true }))`
      );
    document.getElementById('recordIdInput')!.value = '42';
    enter();
    expect(posted.at(-1)).toEqual({ type: 'confirmDiscardDraft' });
    expect(posted.some(({ type }) => type === 'loadRecord')).toBe(false);

    send({ type: 'discardDraftConfirmed', confirmed: false });
    expect(draft.value).toBe('after');
    expect(document.getElementById('loadButton')!.disabled).toBe(false);
    expect(posted.some(({ type }) => type === 'loadRecord')).toBe(false);

    enter();
    send({ type: 'discardDraftConfirmed', confirmed: true });
    expect(posted.at(-1)).toEqual({
      type: 'loadRecord',
      payload: { profileId: 'p', layout: 'Layout', recordId: '42' }
    });
  });

  it.each([false, true])(
    'returns focus to Load after the discard confirmation answers %s',
    (confirmed) => {
      const { document, posted, send } = editorPage();
      const load = document.getElementById('loadButton')!;
      load.focus();
      load.click();
      expect(posted.at(-1)).toEqual({ type: 'confirmDiscardDraft' });
      document.getElementById('validateButton')!.focus();

      send({ type: 'discardDraftConfirmed', confirmed });
      expect(document.activeElement).toBe(load);
      expect(posted.some(({ type }) => type === 'loadRecord')).toBe(confirmed);
      if (confirmed) {
        expect(load.getAttribute('aria-disabled')).toBe('true');
        load.click();
        expect(posted.filter(({ type }) => type === 'loadRecord')).toHaveLength(1);
        send({ type: 'error', message: 'The record could not be loaded.' });
        expect(load.getAttribute('aria-disabled')).toBeNull();
      }
    }
  );

  it.each([
    ['profileSelect', 'p', 'other'],
    ['layoutSelect', 'Layout', ' Other Layout ']
  ])(
    'restores %s on cancellation and applies the exact selection on confirmation',
    (id, before, next) => {
      const { document, posted, send, window } = editorPage();
      const select = document.getElementById(id)!;
      const draft = () =>
        document.getElementById('fieldEditor')!.querySelector('input, textarea')!.value;
      const change = () => {
        select.value = next;
        select.dispatchEvent(new window.Event('change'));
      };

      change();
      expect(posted.at(-1)).toEqual({ type: 'confirmDiscardDraft' });
      document.getElementById('validateButton')!.focus();
      send({ type: 'discardDraftConfirmed', confirmed: false });
      expect(document.activeElement).toBe(select);
      expect(select.value).toBe(before);
      expect(draft()).toBe('after');
      expect(posted.some(({ profileId }) => profileId === 'other')).toBe(false);

      change();
      document.getElementById('validateButton')!.focus();
      send({ type: 'discardDraftConfirmed', confirmed: true });
      expect(document.activeElement).toBe(select);
      expect(select.value).toBe(next);
      expect(draft()).toBe('before');
      if (id === 'profileSelect')
        expect(posted.at(-1)).toEqual({ type: 'loadLayouts', profileId: 'other' });
    }
  );

  it('asks before discarding a new record with unsaved values', () => {
    const { document, posted, send, window } = loadPage(pageHtml(), uiSource);
    send({
      type: 'init',
      payload: {
        profiles: [{ id: 'p', name: 'P' }],
        activeProfileId: 'p',
        defaults: { mode: 'create' }
      }
    });
    send({
      type: 'layoutsLoaded',
      payload: { profileId: 'p', layouts: ['Layout', ' Other Layout '] }
    });
    send({
      type: 'layoutFields',
      payload: { profileId: 'p', layout: 'Layout', fields: [{ name: 'Name', type: 'text' }] }
    });
    const select = document.getElementById('layoutSelect')!;
    const change = () => {
      select.value = ' Other Layout ';
      select.dispatchEvent(new window.Event('change'));
    };
    const input = document.getElementById('fieldEditor')!.querySelector('input, textarea')!;
    input.value = 'draft';
    input.dispatchEvent(new window.Event('input'));
    send({
      type: 'init',
      payload: {
        profiles: [{ id: 'p', name: 'P' }],
        defaults: { profileId: 'p', layout: ' Other Layout ', recordId: '42' }
      }
    });
    expect(input.value).toBe('draft');
    expect(document.getElementById('status')?.textContent).toBe(
      'Create the record or click Discard Changes, then open the other record again.'
    );
    change();
    expect(posted.at(-1)).toEqual({ type: 'confirmDiscardDraft' });
    send({ type: 'discardDraftConfirmed', confirmed: true });
    expect(posted.at(-1)).toEqual({
      type: 'loadLayoutFields',
      payload: { profileId: 'p', layout: ' Other Layout ' }
    });
  });

  it('offers Discard Changes in create mode and clears the new record after confirmation', () => {
    const { document, posted, send, window } = loadPage(pageHtml(), uiSource);
    send({
      type: 'init',
      payload: {
        profiles: [{ id: 'p', name: 'P' }],
        activeProfileId: 'p',
        defaults: { mode: 'create' }
      }
    });
    send({ type: 'layoutsLoaded', payload: { profileId: 'p', layouts: ['Layout'] } });
    send({
      type: 'layoutFields',
      payload: { profileId: 'p', layout: 'Layout', fields: [{ name: ' Name ', type: 'text' }] }
    });
    const field = () => document.getElementById('fieldEditor')!.querySelector('input, textarea')!;
    field().value = 'draft';
    field().dispatchEvent(new window.Event('input'));

    const discard = document.getElementById('discardButton')!;
    expect(discard.classList.contains('hidden')).toBe(false);
    discard.click();
    expect(posted.at(-1)).toEqual({ type: 'confirmDiscardDraft' });
    send({ type: 'discardDraftConfirmed', confirmed: false });
    expect(field().value).toBe('draft');

    discard.click();
    send({ type: 'discardDraftConfirmed', confirmed: true });
    expect(field().value).toBe('');
    expect(document.getElementById('status')?.textContent).toBe('Draft changes discarded.');
    document.getElementById('createButton')!.click();
    expect(posted.some(({ type }) => type === 'createRecord')).toBe(false);
  });

  it('explains the edit flow and labels the preview and full record', () => {
    const { document } = loadPage(pageHtml(), uiSource);
    expect(document.body.textContent).toContain(
      'Load a record, change its fields, review what will be sent, then save.'
    );
    expect(document.getElementById('previewButton')?.textContent).toBe('Preview changes');
    expect(Array.from(document.querySelectorAll('h3'), (heading) => heading.textContent)).toEqual(
      expect.arrayContaining(['Changes to be sent', 'Full record (JSON)'])
    );
  });
});
