import { readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import * as vscode from 'vscode';

import type { PublisherOptions, PublishRequest } from '../../src/services/portalPublisher';
import { OrderUnclear } from '../../src/services/digitalOcean';
import { OnlineError, PublishError } from '../../src/services/portalPublisher';
import { PublishPortalPanel, type PublishPortalDeps } from '../../src/webviews/publishPortal';
import { JSDOM, loadPage } from '../helpers/jsdomPage';

const uiSource = readFileSync(
  path.resolve(__dirname, '../../src/webviews/publishPortal/ui/index.js'),
  'utf8'
);
const form = {
  type: 'publish',
  address: 'portal.example.com',
  host: '203.0.113.10',
  user: 'ubuntu',
  port: '22',
  keyPath: '',
  username: 'web',
  password: '',
  changeSignIn: true
};

function setup(overrides: Partial<PublishPortalDeps> = {}, stored = new Map<string, unknown>()) {
  let receive: (message: unknown) => void = () => undefined;
  let dispose: () => void = () => undefined;
  const posted: Array<Record<string, unknown>> = [];
  const webview = {
    html: '',
    cspSource: 'x',
    asWebviewUri: (uri: unknown) => uri,
    postMessage: vi.fn(async (message: Record<string, unknown>) => posted.push(message)),
    onDidReceiveMessage: vi.fn((listener: typeof receive) => {
      receive = listener;
      return { dispose: vi.fn() };
    })
  };
  vi.mocked(vscode.window.createWebviewPanel).mockReturnValue({
    webview,
    onDidDispose: vi.fn((listener: () => void) => {
      dispose = listener;
      return { dispose: vi.fn() };
    }),
    reveal: vi.fn(),
    dispose: vi.fn()
  } as never);
  const statics = PublishPortalPanel as unknown as { current: unknown; working: Set<string> };
  statics.current = undefined;
  statics.working.clear();
  const secrets = new Map<string, string>();
  const publish = vi.fn<(request: PublishRequest) => Promise<{ url: string }>>(async () => ({
    url: 'https://portal.example.com/intake/contact-form'
  }));
  const inspect = vi.fn(
    async (): Promise<{ active?: string; running?: string; state: string }> => ({ state: '1' })
  );
  const undo = vi.fn(async () => ({
    version: '1',
    address: 'old.example.com',
    formId: 'contact-form' as string | undefined
  }));
  let options: PublisherOptions | undefined;
  const deps: PublishPortalDeps = {
    root: '/work/project',
    site: 'default',
    connection: {
      name: 'Sales',
      server: 'fm.example.com',
      dataApiUrl: 'https://fm.example.com/fmi/data/vLatest',
      database: 'Sales',
      username: 'web',
      password: async () => 'saved fixture'
    },
    prepare: vi.fn(async () => ({
      version: '2',
      files: new Map([['portal.meta.json', Buffer.from('{}')]]),
      forms: [{ id: 'contact-form', title: 'Contact Form' }]
    })),
    isOffline: () => false,
    logger: { warn: vi.fn() },
    createPublisher: (given) => {
      options = given;
      return { inspect, publish, undo };
    },
    ...overrides
  };
  const context = {
    extensionUri: { fsPath: '/ext' },
    globalStorageUri: { fsPath: '/storage' },
    globalState: {
      get: (key: string) => stored.get(key),
      update: async (key: string, value: unknown) => void stored.set(key, value)
    },
    secrets: {
      get: async (key: string) => secrets.get(key),
      store: async (key: string, value: string) => void secrets.set(key, value),
      delete: async (key: string) => void secrets.delete(key)
    }
  } as never;
  PublishPortalPanel.show(context, deps);
  const until = (type: string) =>
    vi.waitFor(() => {
      const found = posted.filter((message) => message.type === type).at(-1);
      expect(found, JSON.stringify(posted)).toBeDefined();
      return found!;
    });
  return {
    context,
    webview,
    posted,
    inspect,
    publish,
    undo,
    deps,
    stored,
    secrets,
    until,
    send: (message: unknown) => receive(message),
    dispose: () => dispose(),
    options: () => options!
  };
}

describe('Publish Your Portal: the extension side', () => {
  beforeEach(() => vi.clearAllMocks());

  it('publishes with the saved FileMaker password and keeps every password off the page', async () => {
    const page = setup();
    page.send(form);
    const done = await page.until('published');
    const request = page.publish.mock.calls[0]![0];
    expect(request.settings!.toString()).toContain("FMWEB_DATA_PASSWORD='saved fixture'");
    const [staffPassword] = [...page.secrets.values()];
    expect(staffPassword).toMatch(/^[A-Za-z0-9_-]{24}$/);
    expect(request.settings!.toString()).toContain(`staff=${staffPassword}:edit`);
    expect(request.secrets).toEqual(['saved fixture', staffPassword]);
    expect(done).toMatchObject({
      version: '2',
      pages: [{ staffUrl: 'https://portal.example.com/staff/contact-form' }],
      hasStaffPassword: true
    });
    // Nothing secret reaches the page, the release or what is remembered between visits.
    const visible =
      JSON.stringify([page.posted, [...page.stored.values()]]) +
      [...request.release.files.values()].map(String).join('');
    expect(visible).not.toContain('saved fixture');
    expect(visible).not.toContain(staffPassword);
  });

  it('keeps the website’s sign-in when it is published again', async () => {
    const first = setup();
    first.send(form);
    await first.until('published');
    const again = setup({}, first.stored);
    again.send({ ...form, changeSignIn: false });
    await again.until('published');
    expect(again.publish.mock.calls[0]![0]).not.toHaveProperty('settings');
    expect(again.publish.mock.calls[0]![0].live).toBe('2');
    // Another server does not have it yet, so it is sent there.
    const moved = setup({}, first.stored);
    moved.send({ ...form, host: '203.0.113.11', changeSignIn: false });
    await moved.until('published');
    expect(moved.publish.mock.calls[0]![0].settings).toBeDefined();
  });

  it('keeps the staff password of a website that is online although publishing failed', async () => {
    const page = setup();
    page.publish.mockRejectedValueOnce(new PublishError('It was stopped.'));
    page.send(form);
    await page.until('failed');
    expect(page.secrets.size).toBe(0);
    await new Promise((done) => setImmediate(done));
    page.publish.mockRejectedValueOnce(new OnlineError('It is online.'));
    page.send(form);
    await vi.waitFor(() => expect(page.secrets.size).toBe(1));
    expect(page.publish.mock.calls[1]![0].settings!.toString()).toContain(
      `staff=${Object.values(JSON.parse([...page.secrets.values()][0]!) as object)[0][0]}:edit`
    );
  });

  it('keeps the earlier staff password until it is known which one the website uses', async () => {
    const page = setup();
    const sent = (call: number) =>
      /staff=([^:]+):/.exec(page.publish.mock.calls[call]![0].settings!.toString())![1]!;
    const settle = () => new Promise((done) => setImmediate(done));
    const copy = async (answer?: string) => {
      vi.mocked(vscode.env.clipboard.writeText).mockClear();
      if (answer) {
        vi.mocked(vscode.window.showQuickPick).mockImplementationOnce((async (
          items: vscode.QuickPickItem[]
        ) =>
          items.find(({ label, description }) =>
            `${label} ${description}`.includes(answer)
          )) as never);
      }
      page.send({ type: 'copyStaff' });
      await settle();
      return vi.mocked(vscode.env.clipboard.writeText).mock.lastCall?.[0];
    };
    page.send(form);
    await page.until('published');
    await settle();
    page.publish.mockRejectedValueOnce(new OnlineError('It may be online.'));
    page.send(form);
    expect(await page.until('failed')).toMatchObject({ maybeOnline: true });
    await settle();
    expect(sent(1)).not.toBe(sent(0));
    expect(await copy('that finished')).toBe(sent(0));
    expect(await copy('did not finish')).toBe(sent(1));
    expect(await copy('Something else')).toBeUndefined();
    // A mistake before the server is reached changes nothing about that.
    page.posted.length = 0;
    page.send({ ...form, host: '-bad' });
    expect(await page.until('failed')).toMatchObject({ maybeOnline: true });
    await settle();
    // Another server keeps its own, and neither outcome changes the first one's.
    page.publish.mockRejectedValueOnce(new OnlineError('It may be online.'));
    page.send({ ...form, host: '203.0.113.99' });
    await vi.waitFor(() => expect(page.publish).toHaveBeenCalledTimes(3));
    await settle();
    expect(await copy('@203.0.113.99:22')).toBe(sent(2));
    expect(await copy(`@${form.host}:22 New`)).toBe(sent(1));
    // The next publish that works settles its own server only.
    page.send(form);
    await vi.waitFor(() => expect(page.publish).toHaveBeenCalledTimes(4));
    await settle();
    expect(await copy(`@${form.host}:22`)).toBe(sent(3));
    expect(await copy('@203.0.113.99:22')).toBe(sent(2));
  });

  it('offers both passwords after two first publishes in a row ended uncertainly', async () => {
    const page = setup();
    const settle = () => new Promise((done) => setImmediate(done));
    for (const count of [1, 2]) {
      page.posted.length = 0;
      page.publish.mockRejectedValueOnce(new OnlineError('It may be online.'));
      page.send(form);
      expect(await page.until('failed')).toMatchObject({ maybeOnline: true });
      expect(page.publish).toHaveBeenCalledTimes(count);
      await settle();
    }
    // A wrong address never reaches a server, so both still count.
    page.posted.length = 0;
    page.send({ ...form, host: '-bad' });
    expect(await page.until('failed')).toMatchObject({ maybeOnline: true });
    await settle();
    const [first, second] = page.publish.mock.calls.map(
      ([{ settings }]) => /staff=([^:]+):/.exec(settings!.toString())![1]!
    );
    vi.mocked(vscode.window.showQuickPick).mockClear();
    page.send({ type: 'copyStaff' });
    await settle();
    expect(vi.mocked(vscode.window.showQuickPick).mock.lastCall![0]).toMatchObject([
      { password: second },
      { password: first }
    ]);
    page.send(form);
    await page.until('published');
    await settle();
    page.posted.length = 0;
    page.send({ type: 'ready' });
    expect(await page.until('init')).toMatchObject({ maybeOnline: false });
  });

  it('says before it publishes what will not work on the server', async () => {
    const files = new Map([
      [
        'intakes/contact-form.intake.json',
        Buffer.from('{"title":"Contact us","confirmation":{"addressFieldId":"email"}}')
      ],
      [
        'workspaces.json',
        Buffer.from('{"workspaces":[{"id":"a","title":"Front desk","accounts":["kim"]}]}')
      ]
    ]);
    const page = setup({
      prepare: async () => ({
        version: '2',
        files,
        forms: [{ id: 'contact-form', title: 'Contact us' }]
      })
    });
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValueOnce(undefined as never);
    page.send(form);
    await page.until('idle');
    expect(page.publish).not.toHaveBeenCalled();
    const { detail } = vi.mocked(vscode.window.showWarningMessage).mock.calls[0]![1] as {
      detail: string;
    };
    expect(detail).toMatch(/Confirmation emails are not sent.*Contact us/);
    expect(detail).toMatch(/Nobody can open.*Front desk/);
    await new Promise((done) => setImmediate(done));
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValueOnce('Publish Anyway' as never);
    page.send(form);
    await page.until('published');
  });

  it.each([
    [{ address: '203.0.113.10' }, /web address/],
    [{ host: '-oProxyCommand=x' }, /server address/],
    [{ username: 'other' }, /Enter the FileMaker password for other/]
  ])('asks for nothing in FileMaker when the form is wrong: %j', async (change, message) => {
    const page = setup();
    page.send({ ...form, ...change });
    expect((await page.until('failed')).message).toMatch(message);
    expect(page.deps.prepare).not.toHaveBeenCalled();
    expect(page.publish).not.toHaveBeenCalled();
  });

  it('keeps undo pointed at the live website after a failed publish elsewhere', async () => {
    const first = setup();
    first.send(form);
    await first.until('published');
    const page = setup({}, first.stored);
    page.inspect.mockRejectedValueOnce(new PublishError('The address does not point anywhere.'));
    page.send({ ...form, address: 'new.example.com', host: '203.0.113.99' });
    await page.until('failed');
    await new Promise((done) => setImmediate(done));
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValueOnce('Go Back' as never);
    page.send({ type: 'undo' });
    await page.until('undone');
    expect(page.undo).toHaveBeenCalledWith(
      expect.objectContaining({ host: '203.0.113.10' }),
      'default',
      expect.stringMatching(/^[a-f0-9]{24}$/),
      '2'
    );
    // The new address is still there to correct.
    expect([...page.stored.values()][0]).toMatchObject({ address: 'new.example.com' });
  });

  it('sends the new sign-in when the connection now names another file', async () => {
    const first = setup();
    first.send(form);
    await first.until('published');
    const { connection } = first.deps;
    const page = setup(
      { connection: { ...connection!, database: 'Production', password: async () => 'other' } },
      first.stored
    );
    page.send({ type: 'ready' });
    expect(await page.until('init')).toMatchObject({ connectionChanged: true });
    page.send({ ...form, changeSignIn: false });
    await page.until('published');
    expect(page.publish.mock.calls[0]![0].settings!.toString()).toContain("'Production'");
    page.send({ type: 'ready' });
    await vi.waitFor(() =>
      expect(page.posted.filter(({ type }) => type === 'init').at(-1)).toMatchObject({
        connectionChanged: false
      })
    );
  });

  it('uses the changed connection when the open page is asked for again', async () => {
    const page = setup();
    page.send({ type: 'ready' });
    await page.until('init');
    const { connection } = page.deps;
    const again = (database: string) =>
      PublishPortalPanel.show({} as never, {
        ...page.deps,
        connection: { ...connection!, database }
      });
    // Nothing changed, so what was typed stays.
    again('Sales');
    again('Production');
    await vi.waitFor(() =>
      expect(page.posted.filter(({ type }) => type === 'init')).toMatchObject([
        { connection: { database: 'Sales' } },
        { connection: { database: 'Production' } }
      ])
    );
    page.send(form);
    await page.until('published');
    expect(page.publish.mock.calls[0]![0].settings!.toString()).toContain("'Production'");
  });

  it('says what happened on the server even when the user cancelled', async () => {
    const page = setup();
    page.publish.mockImplementationOnce(async () => {
      page.send({ type: 'cancel' });
      throw new PublishError('The previous version could not be restarted.');
    });
    page.send(form);
    expect((await page.until('failed')).message).toMatch(/could not be restarted/);
  });

  it('never sends a FileMaker password to an address without HTTPS', async () => {
    const page = setup({
      connection: {
        name: 'Sales',
        server: 'fm.example.com',
        dataApiUrl: 'http://fm.example.com/fmi/data/vLatest',
        database: 'Sales',
        username: 'web',
        password: async () => 'saved fixture'
      }
    });
    page.send(form);
    expect((await page.until('failed')).message).toMatch(/must use https/);
    expect(page.publish).not.toHaveBeenCalled();
  });

  it('refuses to publish offline or without a direct connection', async () => {
    const offline = setup({ isOffline: () => true });
    offline.send(form);
    expect((await offline.until('failed')).message).toMatch(/Offline mode/);
    await new Promise((done) => setImmediate(done));
    offline.send({ type: 'undo' });
    await vi.waitFor(() =>
      expect(offline.posted.filter(({ type }) => type === 'failed')).toHaveLength(2)
    );
    expect(offline.undo).not.toHaveBeenCalled();
    const proxy = setup({ connection: undefined });
    proxy.send(form);
    expect((await proxy.until('failed')).message).toMatch(/FileMaker connection/);
  });

  it('does not prepare the website twice when a failed publish is tried again', async () => {
    const page = setup();
    page.publish.mockRejectedValueOnce(new PublishError('Port 80 is closed.', 'log line'));
    page.send(form);
    expect(await page.until('failed')).toMatchObject({
      message: 'Port 80 is closed.',
      log: 'log line',
      canRetry: true
    });
    await new Promise((done) => setImmediate(done));
    page.send({ ...form, reuse: true });
    await page.until('published');
    expect(page.deps.prepare).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['its answer was lost', { active: '2-aaaaaaaaaaaa' }],
    ['it was not recorded', { active: '1-aaaaaaaaaaaa', running: '2-aaaaaaaaaaaa' }]
  ])('prepares a new version when the last one went online although %s', async (_why, tags) => {
    const page = setup();
    page.publish.mockRejectedValueOnce(new PublishError('The connection ended early.'));
    page.send(form);
    await page.until('failed');
    await new Promise((done) => setImmediate(done));
    page.inspect.mockResolvedValueOnce({ state: '1', ...tags });
    page.send({ ...form, reuse: true });
    await page.until('published');
    expect(page.deps.prepare).toHaveBeenCalledTimes(2);
  });

  it('waits for the publish of a closed page to stop', async () => {
    const page = setup();
    page.publish.mockImplementation(() => new Promise(() => undefined));
    page.send(form);
    await vi.waitFor(() => expect(page.publish).toHaveBeenCalled());
    page.dispose();
    PublishPortalPanel.show(page.context, page.deps);
    page.send(form);
    expect((await page.until('failed')).message).toMatch(/still stopping/);
    expect(page.publish).toHaveBeenCalledTimes(1);
  });

  it('checks the address and server before it asks the user to review anything', async () => {
    const page = setup();
    page.inspect.mockRejectedValueOnce(new PublishError('The address does not point anywhere.'));
    page.send(form);
    expect(await page.until('failed')).toMatchObject({
      message: 'The address does not point anywhere.',
      canRetry: false
    });
    expect(page.deps.prepare).not.toHaveBeenCalled();
    // What was typed is still there on the next visit.
    expect([...page.stored.values()][0]).toMatchObject({
      address: 'portal.example.com',
      host: '203.0.113.10'
    });
  });

  it('gives the staff a new password with each new sign-in', async () => {
    const page = setup();
    page.send(form);
    await page.until('published');
    const [first] = [...page.secrets.values()];
    await new Promise((done) => setImmediate(done));
    page.posted.length = 0;
    page.send(form);
    await page.until('published');
    const [second] = [...page.secrets.values()];
    expect(second).not.toBe(first);
    expect(page.publish.mock.calls[1]![0].settings!.toString()).toContain(`staff=${second}:edit`);
  });

  it('does not open the save dialog after the ZIP was cancelled', async () => {
    const page = setup();
    let finish: (value: undefined) => void = () => undefined;
    const waiting = new Promise<undefined>((done) => (finish = done));
    const prepared = await page.deps.prepare();
    vi.mocked(page.deps.prepare).mockImplementation(async () => {
      await waiting;
      return prepared;
    });
    page.send({ type: 'zip', address: '' });
    await vi.waitFor(() => expect(page.deps.prepare).toHaveBeenCalledTimes(2));
    page.send({ type: 'cancel' });
    finish(undefined);
    expect(await page.until('failed')).toMatchObject({ message: 'Publishing was cancelled.' });
    expect(vscode.window.showSaveDialog).not.toHaveBeenCalled();
  });

  it('opens the form the server names after an undo, also when nothing was kept here', async () => {
    for (const [formId, path] of [
      ['form-a', '/intake/form-a'],
      [undefined, '/']
    ] as const) {
      const page = setup();
      page.send(form);
      await page.until('published');
      await new Promise((done) => setImmediate(done));
      page.undo.mockResolvedValueOnce({ version: '1', address: 'old.example.com', formId });
      vi.mocked(vscode.window.showWarningMessage).mockResolvedValueOnce('Go Back' as never);
      page.send({ type: 'undo' });
      expect(await page.until('undone')).toMatchObject({ url: `https://old.example.com${path}` });
      page.dispose();
    }
  });

  it('names what it publishes after the server it goes to', async () => {
    const stored = new Map<string, unknown>();
    const ids: string[] = [];
    for (const host of ['203.0.113.10', '203.0.113.11']) {
      // The same project, so only the server differs.
      const page = setup({}, stored);
      page.send({ ...form, host });
      await page.until('published');
      ids.push(
        (page.publish.mock.lastCall as unknown as [{ release: { id: string } }])[0].release.id
      );
      page.dispose();
    }
    expect(ids[0]).not.toBe(ids[1]);
  });

  it('runs one publish at a time and stops when the page closes', async () => {
    const page = setup();
    page.publish.mockImplementation(() => new Promise(() => undefined));
    page.send(form);
    await vi.waitFor(() => expect(page.publish).toHaveBeenCalled());
    page.send(form);
    page.send({ type: 'undo' });
    expect(page.publish).toHaveBeenCalledTimes(1);
    expect(page.options().signal!.aborted).toBe(false);
    page.dispose();
    expect(page.options().signal!.aborted).toBe(true);
  });

  it('shows a new server’s identity and accepts only an explicit yes', async () => {
    const page = setup();
    page.send(form);
    await page.until('published');
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValueOnce(undefined as never);
    await expect(page.options().confirmHost('203.0.113.10', ['ED25519 SHA256:x'])).resolves.toBe(
      false
    );
    expect(vi.mocked(vscode.window.showWarningMessage).mock.lastCall![1]).toMatchObject({
      modal: true,
      detail: expect.stringContaining('ED25519 SHA256:x')
    });
  });

  it('saves a ZIP without passwords', async () => {
    const page = setup();
    vi.mocked(vscode.window.showInformationMessage).mockResolvedValue(undefined as never);
    vi.mocked(vscode.window.showSaveDialog).mockResolvedValueOnce({
      fsPath: '/out/portal.zip'
    } as never);
    page.send({ type: 'zip', address: '' });
    expect(await page.until('zipped')).toMatchObject({ path: '/out/portal.zip' });
    const [, bytes] = vi.mocked(vscode.workspace.fs.writeFile).mock.lastCall!;
    expect(Buffer.from(bytes).toString('latin1')).toContain('portal-2/START-HERE.md');
    expect(page.publish).not.toHaveBeenCalled();
  });

  it('asks before undoing and remembers the version that is live', async () => {
    const page = setup();
    page.send(form);
    await page.until('published');
    await new Promise((done) => setImmediate(done));
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValueOnce(undefined as never);
    page.send({ type: 'undo' });
    await page.until('idle');
    expect(page.undo).not.toHaveBeenCalled();
    await new Promise((done) => setImmediate(done));
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValueOnce('Go Back' as never);
    page.send({ type: 'undo' });
    expect(await page.until('undone')).toMatchObject({
      version: '1',
      url: 'https://old.example.com/intake/contact-form'
    });
    expect([...page.stored.values()][0]).toMatchObject({ live: { version: '1' } });
  });
});

describe('Publish Your Portal: a new DigitalOcean server', () => {
  beforeEach(() => vi.clearAllMocks());
  const plan = {
    slug: 's-1vcpu-2gb',
    memoryGb: 2,
    cpus: 1,
    diskGb: 50,
    monthly: 12,
    regions: [{ slug: 'nyc3', name: 'New York 3' }]
  };
  const order = {
    type: 'cloudCreate',
    token: 'secret-token',
    address: 'portal.example.com',
    plan: plan.slug,
    region: 'nyc3'
  };

  async function cloudPage(overrides: Partial<PublishPortalDeps> = {}) {
    const cloud = {
      plans: vi.fn(async () => [plan]),
      key: vi.fn(async () => ({ file: '/storage/key', publicKey: 'ssh-ed25519 AAAA' })),
      create: vi.fn(async () => 42),
      address: vi.fn(async () => '203.0.113.20')
    };
    const page = setup({ createCloud: () => cloud, ...overrides });
    page.send({ type: 'cloudPlans', token: 'secret-token' });
    return { ...page, cloud };
  }
  const settled = () => new Promise((done) => setImmediate(done));

  it('orders nothing until the user agrees to the price', async () => {
    const page = await cloudPage();
    await page.until('cloudPlans');
    await settled();
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValueOnce(undefined as never);
    page.send(order);
    await page.until('idle');
    expect(vi.mocked(vscode.window.showWarningMessage).mock.lastCall![0]).toContain(
      '$12.00 a month'
    );
    expect(page.cloud.create).not.toHaveBeenCalled();
  });

  it('creates one server and fills it in, without keeping the token', async () => {
    const page = await cloudPage();
    await page.until('cloudPlans');
    await settled();
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValueOnce(
      'Create Server for $12.00 a Month' as never
    );
    page.send(order);
    expect(await page.until('cloudReady')).toMatchObject({
      host: '203.0.113.20',
      user: 'root',
      keyPath: '/storage/key'
    });
    expect([...page.stored.values()]).toContainEqual(
      expect.objectContaining({ host: '203.0.113.20' })
    );
    expect(JSON.stringify([page.posted, [...page.stored], [...page.secrets]])).not.toContain(
      'secret-token'
    );
    await settled();
    page.send(order);
    await page.until('failed');
    expect(page.cloud.create).toHaveBeenCalledTimes(1);
  });

  const agree = () =>
    vi
      .mocked(vscode.window.showWarningMessage)
      .mockResolvedValueOnce('Create Server for $12.00 a Month' as never);

  it.each([
    ['an unclear order', 'create', 'https://cloud.digitalocean.com/droplets'],
    ['a server without an address', 'address', 'https://cloud.digitalocean.com/droplets/42']
  ] as const)(
    'says so when the page was closed before %s, and after a restart',
    async (_name, at, url) => {
      const page = await cloudPage();
      await page.until('cloudPlans');
      await settled();
      let fail: (error: Error) => void = () => undefined;
      (page.cloud[at] as Mock).mockImplementationOnce(
        () => new Promise((_done, reject) => (fail = reject))
      );
      agree();
      page.send(order);
      await vi.waitFor(() => expect(page.cloud[at]).toHaveBeenCalled());
      page.dispose();
      vi.mocked(vscode.window.showWarningMessage).mockClear();
      fail(new OrderUnclear('A server may have been created.'));
      await vi.waitFor(() =>
        expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
          'A server may have been created.'
        )
      );
      await settled();
      // Another project mentions it too: the bill is for the account.
      const later = setup({ site: 'other' }, page.stored);
      later.send({ type: 'ready' });
      expect(await later.until('orders')).toMatchObject({
        orders: [{ address: order.address, url }]
      });
      later.posted.length = 0;
      later.send({ type: 'orderSeen' });
      expect(await later.until('orders')).toMatchObject({ orders: [] });
      later.dispose();
    }
  );

  it('“I checked it” clears only the orders that page showed', async () => {
    const page = await cloudPage();
    await page.until('cloudPlans');
    await settled();
    // The other window opened before this order, so it shows none.
    const other = setup({ site: 'other' }, page.stored);
    other.send({ type: 'ready' });
    expect(await other.until('orders')).toMatchObject({ orders: [] });
    page.posted.length = 0;
    page.cloud.create.mockRejectedValueOnce(new OrderUnclear('It may exist.'));
    agree();
    page.send(order);
    await page.until('failed');
    // The page that ordered shows it at once.
    expect(await page.until('orders')).toMatchObject({ orders: [{ address: order.address }] });
    await settled();
    other.posted.length = 0;
    other.send({ type: 'orderSeen' });
    // It learns about the order now, and the next click can clear it.
    expect(await other.until('orders')).toMatchObject({ orders: [{ address: order.address }] });
    other.posted.length = 0;
    other.send({ type: 'orderSeen' });
    expect(await other.until('orders')).toMatchObject({ orders: [] });
    other.dispose();
  });

  it('writes an unclear order down again when another window checked it while the order was sent', async () => {
    const page = await cloudPage();
    await page.until('cloudPlans');
    await settled();
    let fail: (error: Error) => void = () => undefined;
    page.cloud.create.mockImplementationOnce(() => new Promise((_done, reject) => (fail = reject)));
    agree();
    page.send(order);
    await vi.waitFor(() => expect(page.cloud.create).toHaveBeenCalled());
    // Another window shows the note for the pending order and the user checks it there.
    const other = setup({ site: 'other' }, page.stored);
    other.send({ type: 'ready' });
    expect(await other.until('orders')).toMatchObject({ orders: [{ address: order.address }] });
    other.posted.length = 0;
    other.send({ type: 'orderSeen' });
    expect(await other.until('orders')).toMatchObject({ orders: [] });
    other.dispose();
    // The order ends unclearly: the reminder must be back despite the check in between.
    page.posted.length = 0;
    fail(new OrderUnclear('A server may have been created.'));
    await page.until('failed');
    expect(await page.until('orders')).toMatchObject({ orders: [{ address: order.address }] });
  });

  it('forgets only the order whose outcome is known', async () => {
    const page = await cloudPage();
    await page.until('cloudPlans');
    const orders = async () => {
      await settled();
      page.posted.length = 0;
      page.send({ type: 'ready' });
      return (await page.until('orders')).orders;
    };
    await settled();
    page.cloud.create.mockRejectedValueOnce(new OrderUnclear('It may exist.'));
    agree();
    page.send(order);
    await page.until('failed');
    const unclear = [{ address: order.address, url: 'https://cloud.digitalocean.com/droplets' }];
    expect(await orders()).toEqual(unclear);

    for (const outcome of ['refused', 'ready']) {
      page.send({ type: 'cloudPlans', token: 'secret-token' });
      await page.until('cloudPlans');
      await settled();
      page.cloud.create.mockImplementationOnce(async () => {
        // Nobody can have checked an order that is being sent.
        page.send({ type: 'orderSeen' });
        await settled();
        if (outcome === 'refused') throw new PublishError('Refused.');
        return 43;
      });
      agree();
      page.send({ ...order, address: 'second.example.com' });
      await page.until(outcome === 'refused' ? 'failed' : 'cloudReady');
      expect(vi.mocked(vscode.window.showWarningMessage).mock.lastCall![1]).toMatchObject({
        detail: expect.stringContaining('you may already have a server')
      });
      expect(await orders()).toEqual(unclear);
    }
  });

  it('orders nothing when the price changed since it was shown', async () => {
    const page = await cloudPage();
    await page.until('cloudPlans');
    await settled();
    page.cloud.plans.mockResolvedValueOnce([{ ...plan, monthly: 18 }]);
    vi.mocked(vscode.window.showWarningMessage).mockClear();
    page.send(order);
    expect((await page.until('failed')).message).toMatch(/Nothing was ordered/);
    expect(page.posted.filter(({ type }) => type === 'cloudPlans').at(-1)).toMatchObject({
      plans: [{ monthly: 18 }]
    });
    expect(vscode.window.showWarningMessage).not.toHaveBeenCalled();
    expect(page.cloud.create).not.toHaveBeenCalled();
  });

  it('refuses a server that was not offered, and does nothing offline', async () => {
    const page = await cloudPage();
    await page.until('cloudPlans');
    await settled();
    page.send({ ...order, plan: 's-32vcpu' });
    expect((await page.until('failed')).message).toMatch(/Choose a server/);
    const offline = await cloudPage({ isOffline: () => true });
    expect((await offline.until('failed')).message).toMatch(/Offline mode/);
    expect(offline.cloud.plans).not.toHaveBeenCalled();
  });
});

describe.skipIf(!JSDOM)('Publish Your Portal: the page', () => {
  beforeEach(() => vi.clearAllMocks());

  function load(saved?: Record<string, unknown>) {
    const page = loadPage(setup().webview.html, uiSource);
    page.send({
      type: 'init',
      connection: { name: 'Sales', server: 'fm.example.com', database: 'Sales', username: 'web' },
      saved
    });
    const el = (id: string) => page.document.getElementById(id)!;
    const hidden = (id: string) => el(id).classList.contains('hidden');
    const last = (type: string) => page.posted.filter((m) => m.type === type).at(-1);
    return { ...page, el, hidden, last };
  }

  it('names every order that may have left a server, until the user checked them', () => {
    const page = load();
    expect(page.hidden('openOrder')).toBe(true);
    page.send({
      type: 'orders',
      orders: [
        { address: 'a.example.com', url: 'https://cloud.digitalocean.com/droplets/42' },
        { address: 'b.example.com', url: 'https://cloud.digitalocean.com/droplets' }
      ]
    });
    expect(page.hidden('openOrder')).toBe(false);
    expect(page.el('openOrderText').textContent).toMatch(
      /a\.example\.com.*droplets\/42.*b\.example/
    );
    page.el('orderSeen').click();
    expect(page.last('orderSeen')).toBeDefined();
    page.send({ type: 'orders', orders: [] });
    expect(page.hidden('openOrder')).toBe(true);
  });

  it('starts with the connection’s account and sends the form', () => {
    const page = load();
    expect(page.el('username').value).toBe('web');
    expect(page.el('password-hint').textContent).toContain('password saved with Sales');
    page.el('host').value = '203.0.113.10';
    page.el('publishBtn').click();
    expect(page.last('publish')).toMatchObject({ host: '203.0.113.10', changeSignIn: true });
    page.send({ type: 'busy' });
    page.send({ type: 'progress', step: 'Checking the server' });
    expect(page.el('publishBtn').disabled).toBe(true);
    expect(page.el('steps').textContent).toBe('Checking the server');
    page.send({
      type: 'published',
      version: '2',
      url: 'https://portal.example.com/intake/a',
      pages: [{ title: '<b>Form</b>', url: 'https://portal.example.com/intake/a', staffUrl: 's' }],
      hasStaffPassword: true
    });
    expect(page.hidden('progress')).toBe(true);
    expect(page.hidden('copyStaff')).toBe(false);
    // A form title is shown as text, never as markup.
    expect(page.el('livePages').querySelector('strong')!.textContent).toBe('<b>Form</b>');
    expect(page.el('publishBtn').textContent).toBe('Publish again');
    expect(page.hidden('signInFields')).toBe(true);
  });

  it('shows what is live and asks for the sign-in only when it changes', () => {
    const page = load({
      host: 'h',
      port: 2222,
      user: 'root',
      address: 'portal.example.com',
      live: {
        version: '4',
        url: 'https://portal.example.com/intake/a',
        host: 'h',
        port: 2222,
        user: 'root'
      }
    });
    expect(page.el('liveText').textContent).toContain('Version 4');
    expect(page.el('port').value).toBe('2222');
    page.el('publishBtn').click();
    expect(page.last('publish')).toMatchObject({ changeSignIn: false });
    page.send({ type: 'failed', message: 'x' });
    expect(page.hidden('signInFields')).toBe(true);
    // Another server has no sign-in yet, so the page asks for it.
    page.el('host').value = 'other';
    page.el('host').dispatchEvent(new page.window.Event('input'));
    expect(page.hidden('signInFields')).toBe(false);
  });

  it('shows the prices before it offers to create a server, then hands over to publishing', () => {
    const page = load();
    page.document.querySelectorAll('input[value="cloud"]')[0]!.click();
    page.el('cloudToken').value = 'token';
    page.el('cloudAddress').value = 'portal.example.com';
    page.el('cloudBtn').click();
    expect(page.last('cloudPlans')).toMatchObject({ token: 'token' });
    page.send({ type: 'busy' });
    page.send({
      type: 'cloudPlans',
      plans: [
        {
          slug: 's-2',
          memoryGb: 2,
          cpus: 1,
          diskGb: 50,
          monthly: 12,
          regions: [{ slug: 'nyc3', name: 'New York 3' }]
        }
      ]
    });
    expect(page.el('cloudPlan').textContent).toContain('$12.00 a month');
    page.el('cloudBtn').click();
    expect(page.last('cloudCreate')).toMatchObject({ plan: 's-2', region: 'nyc3' });
    page.send({ type: 'busy' });
    page.send({
      type: 'cloudReady',
      host: '203.0.113.20',
      user: 'root',
      port: 22,
      keyPath: '/key',
      address: 'portal.example.com'
    });
    expect(page.el('cloudToken').value).toBe('');
    expect(page.hidden('serverForm')).toBe(false);
    expect(page.el('host').value).toBe('203.0.113.20');
    expect(page.el('notice').textContent).toContain('A record');
  });

  it('moves the keyboard with the click, and never away from a question in VS Code', () => {
    const page = load();
    const progress = page.el('progressTitle');
    const focus = vi.spyOn(progress as unknown as { focus: () => void }, 'focus');
    const inPage = vi.spyOn(page.document as unknown as { hasFocus: () => boolean }, 'hasFocus');
    inPage.mockReturnValue(true);
    page.el('publishBtn').click();
    expect(focus).toHaveBeenCalledTimes(1);
    // The form picker is open by the time the extension answers.
    inPage.mockReturnValue(false);
    page.send({ type: 'busy' });
    expect(focus).toHaveBeenCalledTimes(1);
    const problem = vi.spyOn(page.el('problemText') as unknown as { focus: () => void }, 'focus');
    page.send({ type: 'failed', message: 'Stopped.' });
    expect(problem).not.toHaveBeenCalled();
  });

  it('offers the staff password when a first version may be online', () => {
    const page = load();
    expect(page.hidden('maybeOnline')).toBe(true);
    page.send({ type: 'failed', message: 'It may be online.', maybeOnline: true });
    expect(page.hidden('maybeOnline')).toBe(false);
    // Still there after the page was opened again, and gone once a publish worked.
    const again = load();
    again.send({ type: 'init', maybeOnline: true });
    expect(again.hidden('maybeOnline')).toBe(false);
    // A failure that says nothing about it changes nothing.
    again.send({ type: 'failed', message: 'Stopped.' });
    expect(again.hidden('maybeOnline')).toBe(false);
    again.el('copyStaffAnyway').click();
    expect(again.last('copyStaff')).toBeDefined();
    again.send({ type: 'published', version: '2', url: 'https://portal.example.com/', pages: [] });
    expect(again.hidden('maybeOnline')).toBe(true);
  });

  it('shows a failure with its details and tries again with the corrected form', () => {
    const page = load();
    page.el('publishBtn').click();
    page.send({ type: 'busy' });
    page.send({ type: 'failed', message: 'Port 80 is closed.', log: 'details', canRetry: true });
    expect(page.el('problemText').textContent).toBe('Port 80 is closed.');
    expect(page.el('problemLog').textContent).toBe('details');
    page.el('host').value = 'fixed.example.com';
    page.el('retryBtn').click();
    expect(page.last('publish')).toMatchObject({ host: 'fixed.example.com', reuse: true });
  });
});

it.each(['list', 'detail'])(
  'refuses a prepared customer %s on My server without a publish override',
  async (kind) => {
    const files = new Map([
      [
        'intakes/contact-form.intake.json',
        Buffer.from(
          JSON.stringify({
            title: 'Contact us',
            views: {
              customerEmailFieldId: 'email',
              [kind]: { access: 'customer', fields: ['name'] }
            }
          })
        )
      ]
    ]);
    const page = setup({
      prepare: async () => ({
        version: '2',
        files,
        forms: [{ id: 'contact-form', title: 'Contact us' }]
      })
    });
    page.send(form);
    expect((await page.until('failed')).message).toBe(
      'My server cannot send customer sign-in emails yet. Use the ZIP and set FMWEB_MAIL_SMTP_URL and FMWEB_MAIL_FROM on the host.'
    );
    expect(page.publish).not.toHaveBeenCalled();
    expect(vscode.window.showWarningMessage).not.toHaveBeenCalled();
  }
);
