import { readFileSync } from 'node:fs';
import path from 'node:path';

import { intakeStarters } from '@fmweb/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';

import { TemplateGalleryPanel, type TemplateGalleryDeps } from '../../src/webviews/templateGallery';
import { JSDOM } from '../helpers/jsdomPage';

// The page is plain JavaScript, so its elements are read without DOM types.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const script = readFileSync(
  path.resolve(__dirname, '../../src/webviews/templateGallery/ui/index.js'),
  'utf8'
);
const meta = (names: string[]) => ({
  fieldMetaData: names.map((name) => ({ name, type: 'normal', result: 'text' }))
});

function open(overrides: Partial<TemplateGalleryDeps> = {}) {
  let receive: (message: unknown) => void = () => undefined;
  let dom: Any;
  const sent: Array<Record<string, unknown>> = [];
  const webview = {
    html: '',
    cspSource: 'x',
    asWebviewUri: (uri: unknown) => uri,
    postMessage: vi.fn(async (message: Record<string, unknown>) => {
      dom?.window.dispatchEvent(new dom.window.MessageEvent('message', { data: message }));
      return true;
    }),
    onDidReceiveMessage: vi.fn((listener: typeof receive) => {
      receive = listener;
      return { dispose: vi.fn() };
    })
  };
  vi.mocked(vscode.window.createWebviewPanel).mockReturnValue({
    webview,
    onDidDispose: vi.fn(() => ({ dispose: vi.fn() })),
    reveal: vi.fn(),
    dispose: vi.fn()
  } as never);
  (TemplateGalleryPanel as unknown as { current: unknown }).current = undefined;
  const deps: TemplateGalleryDeps = {
    listProfiles: async () =>
      [
        { id: 'a', name: 'Sales', database: 'Sales' },
        { id: 'b', name: 'Clinic', database: 'Clinic' }
      ] as never,
    listLayouts: vi.fn(async () => ['Web', ' Web ']),
    readLayout: vi.fn(async () => meta(['Full Name', 'Email', 'Message', 'Other'])),
    isSaved: async (id) => id === 'rsvp',
    logger: { warn: vi.fn() },
    ...overrides
  };
  TemplateGalleryPanel.show({ extensionUri: { fsPath: '/ext' } } as never, deps, 'b');
  // The page's own script tag never loads here; the same file is run below.
  dom = new JSDOM!(webview.html, {
    runScripts: 'outside-only',
    url: 'https://page.test/'
  });
  const window: Any = dom.window;
  window.scrollTo = () => undefined;
  Object.assign(window, {
    acquireVsCodeApi: () => ({
      postMessage: (message: Record<string, unknown>) => {
        sent.push(message);
        receive(message);
      }
    })
  });
  window.eval(script);
  const el = (selector: string): Any => window.document.querySelector(selector);
  const change = (selector: string, value: string) => {
    const select = el(selector);
    select.value = value;
    select.dispatchEvent(new window.Event('change'));
  };
  return {
    window,
    el,
    change,
    sent,
    receive: (m: unknown) => receive(m),
    deps,
    html: webview.html
  };
}
const visible = (node: Any) => !node.closest('.hidden');

describe.skipIf(!JSDOM)('the template page', () => {
  beforeEach(() => vi.clearAllMocks());

  it('shows every template with what it offers, and marks the saved one', async () => {
    const page = open();
    await vi.waitFor(() =>
      expect(page.window.document.querySelectorAll('.card')).toHaveLength(intakeStarters.length)
    );
    expect(page.el('[data-template="project-status-tracker"]').textContent).toMatch(
      /Public list.*Staff area.*Dashboard.*Timeline/
    );
    expect(page.el('[data-template="rsvp"] .saved')).toBeTruthy();
    expect(page.window.document.querySelectorAll('.saved')).toHaveLength(1);
    expect(page.html).toContain("default-src 'none'");
  });

  it('says who sees records when a template has customer sign-in', async () => {
    const page = open();
    await vi.waitFor(() => expect(page.el('.card')).toBeTruthy());
    expect(page.el('[data-template="customer-portal"]').textContent).toContain('Customer sign-in');
    page.el('[data-template="customer-portal"]').click();
    await vi.waitFor(() => expect(page.el('#layout').disabled).toBe(false));
    page.change('#layout', page.el('#layout').options[1].value);
    await vi.waitFor(() => expect(visible(page.el('#matchForm'))).toBe(true));
    expect(visible(page.el('#publicRow'))).toBe(false);
    const email = page.el('[data-question="email"]');
    const choose = (question: string, index: number) => {
      const select = page.el(`[data-question="${question}"]`);
      select.value = select.options[index].value;
      select.dispatchEvent(new page.window.Event('change'));
    };
    const leaveOut = () => {
      for (const id of ['subject', 'topic', 'date', 'details', 'name', 'email']) choose(id, 0);
    };
    leaveOut();
    choose('email', 1);
    // An address alone gives customers nothing to look at, so the page must not promise it.
    expect(page.el('#customerRow').textContent).toMatch(
      /at least one of What do you need\?,.*let customers sign in/i
    );
    choose('subject', 2);
    expect(page.el('#customerRow').textContent).toContain(`only the records where ${email.value}`);
    choose('email', 0);
    expect(page.el('#customerRow').textContent).toContain('only signed-in staff');
    // Another template must not keep this one's rules: its own public choice comes back.
    page.el('#backBtn').click();
    page.el('[data-template="suggestion-box"]').click();
    await vi.waitFor(() => expect(page.el('#layout').disabled).toBe(false));
    page.change('#layout', page.el('#layout').options[1].value);
    await vi.waitFor(() => expect(page.el('[data-question="idea"]')).toBeTruthy());
    choose('idea', 1);
    expect(visible(page.el('#customerRow'))).toBe(false);
    expect(visible(page.el('#publicRow'))).toBe(true);
    // Without a question for the list there are no pages, so an earlier choice does not linger.
    page.el('#publicRecords').checked = true;
    choose('idea', 0);
    choose('area', 0);
    choose('details', 1);
    expect(visible(page.el('#publicRow'))).toBe(false);
    expect(page.el('#publicRecords').checked).toBe(false);
  });

  it('keeps the cards, and the keyboard on them, when nothing changed', async () => {
    const page = open();
    await vi.waitFor(() => expect(page.el('.card')).toBeTruthy());
    const card = page.el('.card');
    card.focus();
    page.receive({ type: 'ready' });
    await new Promise((done) => setTimeout(done, 20));
    expect(page.el('.card')).toBe(card);
    expect(page.window.document.activeElement).toBe(card);
  });

  it('does not show an old connection’s problem after another one was chosen', async () => {
    let fail: (error: Error) => void = () => undefined;
    const listLayouts = vi
      .fn()
      .mockImplementationOnce(() => new Promise((_done, reject) => (fail = reject)))
      .mockResolvedValue(['Web']);
    const page = open({ listLayouts });
    await vi.waitFor(() => expect(page.el('.card')).toBeTruthy());
    page.el('.card').click();
    await vi.waitFor(() => expect(listLayouts).toHaveBeenCalledTimes(1));
    page.change('#connection', 'a');
    await vi.waitFor(() => expect(page.el('#layout').disabled).toBe(false));
    fail(new Error('Clinic is offline'));
    await new Promise((done) => setTimeout(done, 20));
    expect(page.el('#status').textContent).toBe('');
  });

  it('offers another try when the layouts cannot be read', async () => {
    const listLayouts = vi
      .fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue(['Web']);
    const page = open({ listLayouts });
    await vi.waitFor(() => expect(page.el('.card')).toBeTruthy());
    page.el('.card').click();
    await vi.waitFor(() => expect(visible(page.el('#retryLayouts'))).toBe(true));
    page.el('#retryLayouts').click();
    await vi.waitFor(() => expect(page.el('#layout').disabled).toBe(false));
    expect(visible(page.el('#retryLayouts'))).toBe(false);
  });

  it('goes on with a connection that was just added', async () => {
    const list = [{ id: 'b', name: 'Clinic', database: 'Clinic' }];
    const page = open({ listProfiles: async () => [...list] as never });
    await vi.waitFor(() => expect(page.el('.card')).toBeTruthy());
    page.el('.card').click();
    expect(page.el('#connection').value).toBe('b');
    list.push({ id: 'c', name: 'New', database: 'New' });
    page.receive({ type: 'ready' });
    await vi.waitFor(() => expect(page.el('#connection').value).toBe('c'));
  });

  it('shows the connection the user asked for, and keeps the matches otherwise', async () => {
    const page = open();
    await vi.waitFor(() => expect(page.el('.card')).toBeTruthy());
    page.el('.card').click();
    await vi.waitFor(() => expect(page.el('#layout').disabled).toBe(false));
    expect(page.el('#connection').value).toBe('b');
    page.change('#layout', 'Web');
    await vi.waitFor(() => expect(visible(page.el('#matchForm'))).toBe(true));
    TemplateGalleryPanel.show({} as never, page.deps, 'b');
    await new Promise((done) => setTimeout(done, 20));
    expect(visible(page.el('#matchForm'))).toBe(true);
    TemplateGalleryPanel.show({} as never, page.deps, 'a');
    await vi.waitFor(() => expect(page.el('#connection').value).toBe('a'));
    expect(visible(page.el('#matchForm'))).toBe(false);
    // Also when the page shows the cards at that moment.
    page.el('#backBtn').click();
    TemplateGalleryPanel.show({} as never, page.deps, 'b');
    await new Promise((done) => setTimeout(done, 20));
    page.el('.card').click();
    expect(page.el('#connection').value).toBe('b');
  });

  it('keeps a connection picked on the page when it is returned to or opened again', async () => {
    const page = open();
    await vi.waitFor(() => expect(page.el('.card')).toBeTruthy());
    page.el('.card').click();
    await vi.waitFor(() => expect(page.el('#layout').disabled).toBe(false));
    // Asked for the connection that is already shown, then another one is picked by hand.
    TemplateGalleryPanel.show({} as never, page.deps, 'b');
    await new Promise((done) => setTimeout(done, 20));
    page.change('#connection', 'a');
    await vi.waitFor(() => expect(page.el('#layout').disabled).toBe(false));
    page.change('#layout', 'Web');
    await vi.waitFor(() => expect(visible(page.el('#matchForm'))).toBe(true));
    page.receive({ type: 'ready' });
    TemplateGalleryPanel.show({} as never, page.deps, undefined, 'b');
    await new Promise((done) => setTimeout(done, 20));
    expect(page.el('#connection').value).toBe('a');
    expect(visible(page.el('#matchForm'))).toBe(true);
  });

  it('prefers the connection asked for over one that was just added', async () => {
    const list = [
      { id: 'a', name: 'Sales', database: 'Sales' },
      { id: 'b', name: 'Clinic', database: 'Clinic' }
    ];
    const page = open({ listProfiles: async () => [...list] as never });
    await vi.waitFor(() => expect(page.el('.card')).toBeTruthy());
    page.el('.card').click();
    await vi.waitFor(() => expect(page.el('#layout').disabled).toBe(false));
    list.push({ id: 'c', name: 'Store', database: 'Store' });
    list.push({ id: 'd', name: 'Club', database: 'Club' });
    TemplateGalleryPanel.show({} as never, page.deps, 'd');
    await vi.waitFor(() => expect(page.el('#connection').value).toBe('d'));
  });

  it('starts with the active connection while none was picked on the page', async () => {
    const page = open();
    await vi.waitFor(() => expect(page.el('.card')).toBeTruthy());
    TemplateGalleryPanel.show({} as never, page.deps, undefined, 'a');
    await new Promise((done) => setTimeout(done, 20));
    page.el('.card').click();
    expect(page.el('#connection').value).toBe('a');
  });

  it('does not use matches after the connection was pointed at another server', async () => {
    let serverUrl = 'https://one.example.com';
    const page = open({
      listProfiles: async () =>
        [{ id: 'b', name: 'Clinic', database: 'Clinic', authMode: 'direct', serverUrl }] as never
    });
    await vi.waitFor(() => expect(page.el('.card')).toBeTruthy());
    page.el('.card').click();
    await vi.waitFor(() => expect(page.el('#layout').disabled).toBe(false));
    page.change('#layout', 'Web');
    await vi.waitFor(() => expect(visible(page.el('#matchForm'))).toBe(true));
    serverUrl = 'https://two.example.com';
    page
      .el('#matchForm')
      .dispatchEvent(new page.window.Event('submit', { bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(page.el('#status').textContent).toMatch(/was changed/));
    expect(vscode.commands.executeCommand).not.toHaveBeenCalled();
    // Coming back to the page reads the layouts of the new server.
    page.receive({ type: 'ready' });
    await vi.waitFor(() => expect(page.deps.listLayouts).toHaveBeenCalledTimes(2));
    expect(visible(page.el('#matchForm'))).toBe(false);
  });

  it('goes from a template to matched fields to the form', async () => {
    const page = open();
    await vi.waitFor(() => expect(page.el('[data-template="contact-form"]')).toBeTruthy());
    page.el('[data-template="contact-form"]').click();
    expect(page.el('#connection').value).toBe('b');
    await vi.waitFor(() => expect(page.el('#layout').options).toHaveLength(3));
    page.change('#layout', ' Web ');
    await vi.waitFor(() => expect(visible(page.el('#matchForm'))).toBe(true));
    expect(page.deps.readLayout).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'b' }),
      ' Web '
    );
    expect(page.el('[data-question="name"]').value).toBe('Full Name');

    // One field cannot answer two questions.
    page.change('[data-question="message"]', 'Email');
    expect(page.el('#createBtn').disabled).toBe(true);
    expect(page.el('#status').textContent).toContain('Two questions use "Email"');
    page.change('[data-question="message"]', 'Message');
    page.el('#matchForm').dispatchEvent(new page.window.Event('submit', { cancelable: true }));
    await vi.waitFor(() =>
      expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
        'filemakerDataApiTools.createFmWebApp',
        {
          starter: 'contact-form',
          profileId: 'b',
          layoutName: ' Web ',
          matches: { name: 'Full Name', email: 'Email', message: 'Message' },
          publicRecords: false
        }
      )
    );
  });

  it('lets visitors see records only when the developer says so', async () => {
    const page = open({ readLayout: async () => meta(['Name', 'Department', 'Notes']) });
    await vi.waitFor(() => expect(page.el('[data-template="people-directory"]')).toBeTruthy());
    page.el('[data-template="people-directory"]').click();
    await vi.waitFor(() => expect(page.el('#layout').disabled).toBe(false));
    page.change('#layout', 'Web');
    await vi.waitFor(() => expect(visible(page.el('#matchForm'))).toBe(true));
    expect(visible(page.el('#publicRow'))).toBe(true);
    expect(page.el('#publicRecords').checked).toBe(false);
    expect(page.el('#publicText').textContent).toContain('Only signed-in staff');
    page.el('#publicRecords').click();
    expect(page.el('#publicText').textContent).toMatch(/read Name, Department for every record/);
    page.el('#matchForm').dispatchEvent(new page.window.Event('submit', { cancelable: true }));
    await vi.waitFor(() =>
      expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
        'filemakerDataApiTools.createFmWebApp',
        expect.objectContaining({ starter: 'people-directory', publicRecords: true })
      )
    );
  });

  it('keeps the matches when the page is returned to', async () => {
    const page = open();
    await vi.waitFor(() => expect(page.el('[data-template="contact-form"]')).toBeTruthy());
    page.el('[data-template="contact-form"]').click();
    await vi.waitFor(() => expect(page.el('#layout').disabled).toBe(false));
    page.change('#layout', 'Web');
    await vi.waitFor(() => expect(visible(page.el('#matchForm'))).toBe(true));
    page.change('[data-question="message"]', 'Other');
    page.window.dispatchEvent(new page.window.Event('focus'));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(visible(page.el('#matchForm'))).toBe(true);
    expect(page.el('[data-question="message"]').value).toBe('Other');
    expect(page.deps.listLayouts).toHaveBeenCalledTimes(1);
  });

  it('keeps the matches when connections are renamed or another one changes', async () => {
    let list = [
      { id: 'a', name: 'Sales', database: 'Sales' },
      { id: 'b', name: 'Clinic', database: 'Clinic' }
    ];
    const page = open({ listProfiles: async () => list as never });
    await vi.waitFor(() => expect(page.el('[data-template="contact-form"]')).toBeTruthy());
    page.el('[data-template="contact-form"]').click();
    await vi.waitFor(() => expect(page.el('#layout').disabled).toBe(false));
    page.change('#layout', 'Web');
    await vi.waitFor(() => expect(visible(page.el('#matchForm'))).toBe(true));
    page.change('[data-question="message"]', 'Other');
    const names = () => [...page.el('#connection').options].map((option: Any) => option.text);
    for (const next of [
      // Another connection gets a new name, then this one, then the other opens another file.
      [{ id: 'a', name: 'Orders', database: 'Sales' }, list[1]!],
      [
        { id: 'a', name: 'Orders', database: 'Sales' },
        { id: 'b', name: 'Patients', database: 'Clinic' }
      ],
      [
        { id: 'a', name: 'Orders', database: 'Archive' },
        { id: 'b', name: 'Patients', database: 'Clinic' }
      ],
      // The other one is deleted.
      [{ id: 'b', name: 'Patients', database: 'Clinic' }]
    ]) {
      list = next;
      page.receive({ type: 'ready' });
      await vi.waitFor(() =>
        expect(names()).toEqual(next.map((item) => `${item.name} (${item.database})`))
      );
      expect(page.el('#connection').value).toBe('b');
      expect(visible(page.el('#matchForm'))).toBe(true);
      expect(page.el('[data-question="message"]').value).toBe('Other');
    }
    expect(page.deps.listLayouts).toHaveBeenCalledTimes(1);
    // The picked connection is deleted: its matches go with it.
    list = [{ id: 'a', name: 'Orders', database: 'Archive' }];
    page.receive({ type: 'ready' });
    await vi.waitFor(() => expect(page.el('#connection').value).toBe('a'));
    expect(visible(page.el('#matchForm'))).toBe(false);
  });

  it('offers a connection when there is none, and sample data always', async () => {
    const page = open({ listProfiles: async () => [] });
    await vi.waitFor(() => expect(page.el('[data-template="contact-form"]')).toBeTruthy());
    page.el('[data-template="contact-form"]').click();
    expect(visible(page.el('#noConnection'))).toBe(true);
    expect(visible(page.el('#mapping'))).toBe(false);
    page.el('#connectBtn').click();
    page.el('#sampleBtn').click();
    await vi.waitFor(() =>
      expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
        'filemakerDataApiTools.createFmWebApp',
        { starter: 'contact-form', source: 'sample' }
      )
    );
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
      'filemakerDataApiTools.addConnectionProfile'
    );
  });

  it('says what went wrong with a server or a layout', async () => {
    const page = open({
      listLayouts: vi.fn(async () => {
        throw new Error('The server did not answer.');
      })
    });
    await vi.waitFor(() => expect(page.el('[data-template="contact-form"]')).toBeTruthy());
    page.el('[data-template="contact-form"]').click();
    await vi.waitFor(() =>
      expect(page.el('#status').textContent).toContain('The server did not answer.')
    );
    const empty = open({ readLayout: async () => meta([]) });
    await vi.waitFor(() => expect(empty.el('[data-template="contact-form"]')).toBeTruthy());
    empty.el('[data-template="contact-form"]').click();
    await vi.waitFor(() => expect(empty.el('#layout').disabled).toBe(false));
    empty.change('#layout', 'Web');
    await vi.waitFor(() =>
      expect(empty.el('#status').textContent).toContain('no fields a form can fill in')
    );
  });

  it('passes on only templates and fields it knows', async () => {
    const page = open();
    page.receive({ type: 'sample', template: 'workbench.action.quit' });
    page.receive({ type: 'layouts', profileId: 'a' });
    await vi.waitFor(() => expect(page.deps.listLayouts).toHaveBeenCalled());
    page.receive({ type: 'match', template: 'contact-form', layout: 'Web' });
    await vi.waitFor(() => expect(page.deps.readLayout).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(vscode.commands.executeCommand).not.toHaveBeenCalled();
    page.receive({
      type: 'create',
      template: 'contact-form',
      layout: 'Web',
      matches: { email: 'Email', name: 'Not on the layout', unknown: 'Other' }
    });
    await vi.waitFor(() =>
      expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
        'filemakerDataApiTools.createFmWebApp',
        expect.objectContaining({ matches: { email: 'Email' } })
      )
    );
  });

  it('creates the form over the layout whose matches were checked', async () => {
    let hold: Promise<void> | undefined;
    const page = open({
      listProfiles: async () => {
        await hold;
        return [{ id: 'a', name: 'Sales', database: 'Sales' }] as never;
      }
    });
    const settle = () => new Promise((resolve) => setTimeout(resolve, 5));
    page.receive({ type: 'layouts', profileId: 'a' });
    await settle();
    page.receive({ type: 'match', template: 'contact-form', layout: 'Web' });
    await settle();
    const create = { type: 'create', template: 'contact-form', matches: { email: 'Email' } };
    // Answers for a layout that is no longer the one on the page.
    page.receive({ ...create, layout: ' Web ' });
    await settle();
    expect(vscode.commands.executeCommand).not.toHaveBeenCalled();
    let release: () => void = () => undefined;
    hold = new Promise((resolve) => (release = resolve));
    page.receive({ ...create, layout: 'Web' });
    // Another layout finishes loading while the connection is still being looked up.
    hold = undefined;
    page.receive({ type: 'match', template: 'contact-form', layout: ' Web ' });
    await vi.waitFor(() => expect(page.deps.readLayout).toHaveBeenCalledTimes(2));
    await settle();
    release();
    await vi.waitFor(() =>
      expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
        'filemakerDataApiTools.createFmWebApp',
        expect.objectContaining({ profileId: 'a', layoutName: 'Web' })
      )
    );
  });
});
