import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  PortalPublisher,
  serverTarget,
  type CommandResult,
  type SiteProbe
} from '../../src/services/portalPublisher';

let folder: string;
beforeEach(() => (folder = mkdtempSync(path.join(tmpdir(), 'fm-publish-'))));
afterEach(() => rmSync(folder, { recursive: true, force: true }));

const target = { host: '203.0.113.10', port: 22, user: 'ubuntu' };
const NEW = '2-aaaaaaaaaaaa';
const OLD = '1-bbbbbbbbbbbb';
const ready = `docker=28.1.0\ncompose=ok\ndisk=9000000\n`;
const ok = (stdout = ''): CommandResult => ({ code: 0, stdout, stderr: '' });

/** Which script ran, from the one phrase only it holds. */
const OWNER = 'a1b2c3';
const kinds: Array<[string, string]> = [
  ['docker version', 'inspect'],
  ['= "$2" ] || echo publish-state-changed', 'unchanged'],
  ['2>/dev/null)" = "$2" ] && exit', 'drop'],
  ['tar -xf', 'upload'],
  ['cat >portal.env.new', 'settings'],
  ['cp "$d/releases/$3/portal.env"', 'keep'],
  ['compose build', 'build'],
  ['check-filemaker', 'check'],
  ['compose up', 'start'],
  ['compose down', 'stop'],
  ['compose logs', 'logs'],
  ['touch history owner', 'record'],
  ['sed -n 2p', 'previous'],
  ['grep -vx', 'forget']
];

function harness(
  answers: Record<string, CommandResult | ((command: string) => CommandResult)> = {},
  probe: (url: string) => Promise<SiteProbe> = async (url) => ({
    status: 200,
    body: url.endsWith('/api/health') ? '{"ok":true,"version":"2"}' : '<html>',
    headers: { 'x-portal-release': 'abc123' }
  }),
  resolve: (host: string) => Promise<string[]> = async () => ['203.0.113.10']
) {
  const ran: Array<{ kind: string; args: string[]; input?: Buffer }> = [];
  const run = vi.fn(async (file: string, args: string[], options: { input?: Buffer }) => {
    const command = args.at(-1)!;
    const kind =
      file === 'ssh' ? (kinds.find(([text]) => command.includes(text))?.[1] ?? 'unknown') : file;
    ran.push({ kind, args, input: options.input });
    const answer = answers[kind];
    if (answer) return typeof answer === 'function' ? answer(command) : answer;
    if (kind === 'inspect') return ok(ready);
    if (kind === 'check') return ok('filemaker=ok');
    return ok();
  });
  const confirmHost = vi.fn(async () => true);
  const confirmReplace = vi.fn(async () => true);
  const publisher = new PortalPublisher({
    knownHostsFile: path.join(folder, 'known_hosts'),
    run,
    probe,
    resolve,
    confirmHost,
    confirmReplace,
    progress: () => undefined,
    waitMs: 0,
    attempts: 2
  });
  const publish = (extra = {}) =>
    publisher.publish({
      target,
      site: 'default',
      owner: OWNER,
      address: 'portal.example.com',
      formId: 'contact-form',
      release: { version: '2', id: 'abc123', tag: NEW, files: new Map([['a', Buffer.from('a')]]) },
      settings: Buffer.from("FMWEB_DATA_PASSWORD='secret fixture'\n"),
      secrets: ['secret fixture'],
      ...extra
    });
  return {
    ran,
    publisher,
    publish,
    confirmHost,
    confirmReplace,
    order: () => ran.map(({ kind }) => kind)
  };
}

describe('serverTarget', () => {
  it('fills in the usual port', () =>
    expect(serverTarget({ host: ' 203.0.113.10 ', user: 'root', port: '' })).toEqual({
      host: '203.0.113.10',
      user: 'root',
      port: 22
    }));

  it.each([
    { host: '-oProxyCommand=x', user: 'root' },
    { host: 'a b', user: 'root' },
    { host: '', user: 'root' },
    { host: 'server', user: '-l' },
    { host: 'server', user: 'root;id' },
    { host: 'server', user: 'root', port: '70000' },
    { host: 'server', user: 'root', keyPath: 'relative/key' },
    { host: 'server', user: 'root', keyPath: '/key"\nProxyCommand x' }
  ])('refuses %j', (value) => expect(() => serverTarget(value)).toThrow());
});

describe('publishing', () => {
  const formAnswers = (status: number, location?: string) =>
    harness({}, async (url) =>
      url.endsWith('/api/health')
        ? {
            status: 200,
            body: '{"ok":true,"version":"2"}',
            headers: { 'x-portal-release': 'abc123' }
          }
        : { status, body: '', headers: location ? { location } : {} }
    );

  it.each([
    '/portal/contact-form',
    '/staff/contact-form',
    'https://portal.example.com/portal/contact-form'
  ])('accepts a page that shows records only and leads to %s', async (location) => {
    await expect(formAnswers(307, location).publish()).resolves.toEqual({
      url: 'https://portal.example.com/intake/contact-form'
    });
  });

  it.each([
    [307, undefined],
    [307, '/portal/another-form'],
    [307, 'https://other.example.com/portal/contact-form'],
    [302, '/portal/contact-form']
  ])('refuses any other redirect: %s %s', async (status, location) => {
    await expect(formAnswers(status, location).publish()).rejects.toThrow(
      `answered with web status ${status}`
    );
  });

  it('checks FileMaker before it switches, and records only a working site', async () => {
    const run = harness();
    await expect(run.publish()).resolves.toEqual({
      url: 'https://portal.example.com/intake/contact-form'
    });
    expect(run.order()).toEqual([
      'inspect',
      'upload',
      'settings',
      'build',
      'check',
      'start',
      'record'
    ]);
  });

  it('sends settings only on standard input and signs in without a password prompt', async () => {
    const run = harness();
    await run.publish();
    expect(run.ran.some(({ args }) => args.join(' ').includes('secret fixture'))).toBe(false);
    expect(run.ran.find(({ kind }) => kind === 'settings')!.input!.toString()).toContain(
      'secret fixture'
    );
    const { args } = run.ran[0]!;
    expect(args).toEqual(
      expect.arrayContaining(['BatchMode=yes', 'StrictHostKeyChecking=yes', 'ForwardAgent=no'])
    );
    expect(args.slice(-3, -1)).toEqual(['--', '203.0.113.10']);
  });

  it('keeps the server’s settings when none are sent', async () => {
    const run = harness({ inspect: ok(`${ready}settings=yes\nactive=${OLD}\nowner=${OWNER}\n`) });
    await run.publish({ settings: undefined, live: '1' });
    expect(run.order()).not.toContain('settings');
    expect(run.ran.find(({ kind }) => kind === 'keep')!.args.at(-1)).toMatch(
      new RegExp(`${NEW} ${OLD} [a-f0-9]{24} 0$`)
    );
    await expect(harness().publish({ settings: undefined })).rejects.toThrow(/does not have/);
  });

  it.each([
    ['docker=missing', /Docker is not installed/],
    ['docker=refused', /usermod -aG docker ubuntu/],
    ['docker=27.5.1\ncompose=ok', /needs Docker 28/],
    ['docker=28.0.0\ncompose=missing', /Docker Compose is missing/],
    ['docker=28.0.0\ncompose=ok\ndisk=1000', /free disk space/],
    [`${ready}ports=busy`, /port 80 or 443/]
  ])('explains a server that is not ready: %s', async (answer, message) => {
    const run = harness({ inspect: ok(answer) });
    await expect(run.publish()).rejects.toThrow(message);
    expect(run.order()).toEqual(['inspect']);
  });

  it.each([
    ['code-212', /account name or password/],
    ['certificate', /does not trust/],
    ['code-802', /could not open that file/],
    ['code-9', /error 9/],
    ['insecure', /must use https/],
    ['unreachable', /cannot reach your FileMaker Server/]
  ])('stops before switching when FileMaker answers %s', async (word, message) => {
    const run = harness({
      inspect: ok(`${ready}active=${OLD}\nowner=${OWNER}\n`),
      check: ok(`filemaker=${word}`)
    });
    await expect(run.publish()).rejects.toThrow(message);
    expect(run.order()).not.toContain('start');
    // The version that never went live does not keep the passwords.
    expect(run.order().slice(-2)).toEqual(['check', 'drop']);
  });

  it.each([
    ['Get "https://auth.docker.io/token": net/http: Client.Timeout exceeded', /could not download/],
    [
      'Error Get "https://registry-1.docker.io/v2/": context deadline exceeded',
      /could not download/
    ],
    ['npm error code ENOTFOUND', /could not download/],
    ['no space left on device', /2 GB of memory/]
  ])('says what stopped the build: %s', async (stdout, message) => {
    const run = harness({ build: () => ({ code: 1, stdout, stderr: '' }) });
    await expect(run.publish()).rejects.toThrow(message);
    expect(run.order()).not.toContain('start');
  });

  it('returns to the version before when the new one does not start', async () => {
    const run = harness({
      inspect: ok(`${ready}active=${OLD}\nowner=${OWNER}\n`),
      start: (command) =>
        command.includes(OLD) ? ok() : { code: 1, stdout: 'bad secret fixture', stderr: '' },
      logs: ok('log with secret fixture')
    });
    const error = await run.publish().catch((caught: unknown) => caught);
    expect(error).toMatchObject({
      message: expect.stringContaining('The previous version is running again.'),
      log: 'bad [hidden]\nlog with [hidden]'
    });
    expect(run.order()).not.toContain('record');
    expect(run.order().slice(-2)).toEqual(['start', 'drop']);
  });

  it('stops a first version that fails its check', async () => {
    const run = harness({}, async () => ({ error: 'CERT_HAS_EXPIRED' }));
    await expect(run.publish()).rejects.toThrow(/no valid HTTPS certificate.*was stopped/);
    expect(run.order().slice(-2)).toEqual(['stop', 'drop']);
    // Both compare the server with how it was found.
    const last = (kind: string) =>
      run.ran
        .find((item) => item.kind === kind)!
        .args.at(-1)!
        .split(' fmweb ')[1]!
        .split(' ')
        .slice(3, 5);
    expect(last('stop')).toEqual(last('start'));
  });

  it('does not claim that a website was stopped when that failed', async () => {
    const run = harness({ stop: { code: 255, stdout: '', stderr: '' } }, async () => ({
      error: 'CERT_HAS_EXPIRED'
    }));
    await expect(run.publish()).rejects.toThrow(/could not be stopped, so it may be online/);
  });

  it('does not take another portal with the same version for this one', async () => {
    const run = harness({}, async () => ({
      status: 200,
      body: '{"ok":true,"version":"2"}',
      headers: { 'x-portal-release': 'other' }
    }));
    await expect(run.publish()).rejects.toThrow(/different website or version/);
  });

  it('touches nothing when someone else published in the meantime', async () => {
    const run = harness({
      inspect: ok(`${ready}state=42\nactive=${OLD}\nowner=${OWNER}\n`),
      start: { code: 1, stdout: 'publish-state-changed', stderr: '' }
    });
    await expect(run.publish()).rejects.toThrow(/published to this server at the same time/);
    const starts = run.ran.filter(({ kind }) => kind === 'start');
    expect(starts).toHaveLength(1);
    expect(starts[0]!.args.at(-1)).toMatch(/ ([a-f0-9]{24}) 42 \1$/);
    expect(run.order().at(-1)).toBe('drop');
  });

  it('uses one turn for the start and everything after it', async () => {
    const run = harness({
      inspect: ok(`${ready}state=42\nactive=${OLD}\nowner=${OWNER}\n`),
      start: (command) => (command.includes(OLD) ? ok() : { code: 1, stdout: '', stderr: '' })
    });
    await expect(run.publish()).rejects.toThrow(/previous version is running again/);
    const turns = run.ran
      .filter(({ kind }) => kind === 'start')
      .map(({ args }) => args.at(-1)!.split(' fmweb ')[1]!.split(' ')[3]);
    expect(turns).toHaveLength(2);
    expect(turns[0]).toMatch(/^[a-f0-9]{24}$/);
    expect(turns[1]).toBe(turns[0]);
    expect(run.order()).not.toContain('record');
  });

  it.each(['start', 'record', 'stop'])('gives way when the turn is gone at %s', async (kind) => {
    const gone = { code: 1, stdout: 'publish-state-changed\n', stderr: '' };
    const run = harness({
      ...(kind === 'record'
        ? {}
        : { start: { code: 1, stdout: kind === 'start' ? gone.stdout : '', stderr: '' } }),
      [kind]: gone
    });
    await expect(run.publish()).rejects.toThrow(/at the same time/);
    expect(run.order().filter((item) => item === kind)).toHaveLength(1);
  });

  it('says so when another publish removed what was being prepared', async () => {
    const run = harness({
      build: { code: 1, stdout: 'no such file', stderr: '' },
      unchanged: ok('publish-state-changed')
    });
    await expect(run.publish()).rejects.toThrow(/at the same time/);
    expect(run.order()).not.toContain('start');
  });

  it('asks again when yet another project took the website over', async () => {
    let owner = 'other1';
    const run = harness({ inspect: () => ok(`${ready}active=${OLD}\nowner=${owner}\n`) });
    const look = () =>
      run.publisher.inspect(target, 'default', OWNER, 'portal.example.com', { sent: true });
    await look();
    await look();
    expect(run.confirmReplace).toHaveBeenCalledTimes(1);
    owner = 'other2';
    await look();
    expect(run.confirmReplace).toHaveBeenCalledTimes(2);
  });

  it('leaves a website alone that another sign-in name started', async () => {
    const run = harness({ inspect: ok(`${ready}elsewhere=yes\n`) });
    await expect(run.publish()).rejects.toThrow(/another sign-in name/);
    await expect(run.publisher.undo(target, 'default', OWNER, '2')).rejects.toThrow(
      /another sign-in name/
    );
    expect(run.confirmReplace).not.toHaveBeenCalled();
    expect(new Set(run.order())).toEqual(new Set(['inspect']));
  });

  it('does not trust the history when another version is running', async () => {
    const run = harness({
      inspect: ok(`${ready}owner=${OWNER}\nactive=${OLD}\nsettings=yes\nrunning=${NEW}\n`)
    });
    await expect(run.publish({ settings: undefined, live: '1' })).rejects.toThrow(/did not finish/);
    await expect(run.publisher.undo(target, 'default', OWNER, '1')).rejects.toThrow(
      /did not finish/
    );
  });

  it('never sends a version again that already runs, also when it was not recorded', async () => {
    const run = harness({
      inspect: ok(`${ready}owner=${OWNER}\nactive=${OLD}\nsettings=yes\nrunning=${NEW}\n`)
    });
    await expect(run.publish()).rejects.toThrow(/already online/);
    expect(run.order()).toEqual(['inspect']);
  });

  it('does not accept another site or version at the address', async () => {
    const run = harness({}, async () => ({ status: 200, body: '{"ok":true,"version":"1"}' }));
    await expect(run.publish()).rejects.toThrow(/different website or version/);
  });

  it('asks before it replaces a website from another project', async () => {
    const other = ok(`${ready}settings=yes\nactive=${OLD}\nowner=other\naddress=a.example.com\n`);
    const kept = harness({ inspect: other });
    await expect(kept.publish({ settings: undefined })).rejects.toThrow(
      /another project.*a\.example/
    );
    kept.confirmReplace.mockResolvedValueOnce(false);
    await expect(kept.publish()).rejects.toThrow(/is unchanged/);
    expect(kept.order()).toEqual(['inspect', 'inspect']);
    await kept.publish();
    expect(kept.confirmReplace).toHaveBeenLastCalledWith('203.0.113.10', 'a.example.com');
    await expect(kept.publisher.undo(target, 'default', OWNER, '1')).rejects.toThrow(
      /Undo it from there/
    );
  });

  it('writes a sign-in only into the version it was sent with', async () => {
    const run = harness({
      inspect: ok(`${ready}settings=yes\nactive=${OLD}\nowner=${OWNER}\n`),
      build: { code: 255, stdout: '', stderr: 'Connection closed' }
    });
    await expect(run.publish()).rejects.toThrow();
    expect(run.order()).toEqual(['inspect', 'upload', 'settings', 'build', 'drop']);
    expect(run.ran.some(({ args }) => args.at(-1)!.includes(OLD))).toBe(false);
  });

  it('asks for the sign-in again when an unfinished publish left another version live', async () => {
    const run = harness({ inspect: ok(`${ready}settings=yes\nactive=${OLD}\nowner=${OWNER}\n`) });
    await expect(run.publish({ settings: undefined, live: '9' })).rejects.toThrow(
      /last publish did not finish/
    );
    await expect(run.publisher.undo(target, 'default', OWNER, '9')).rejects.toThrow(
      /did not finish/
    );
    expect(run.order()).toEqual(['inspect', 'inspect']);
  });

  it('asks before it replaces a website that never got a history', async () => {
    const run = harness({ inspect: ok(`${ready}owner=other\n`) });
    run.confirmReplace.mockResolvedValueOnce(false);
    await expect(run.publish()).rejects.toThrow(/is unchanged/);
  });

  it('keeps a working website when only its history cannot be saved', async () => {
    const run = harness({
      inspect: ok(`${ready}active=${OLD}\nowner=${OWNER}\n`),
      record: { code: 255, stdout: '', stderr: '' }
    });
    await expect(run.publish()).rejects.toThrow(/is online.*could not save its publishing history/);
    expect(run.order().filter((kind) => kind === 'start')).toHaveLength(1);
  });

  it('hides log lines when it does not know the server’s secrets', async () => {
    const run = harness({
      inspect: ok(`${ready}settings=yes\nactive=${OLD}\nowner=${OWNER}\n`),
      start: (command) => (command.includes(OLD) ? ok() : { code: 1, stdout: 'x', stderr: '' })
    });
    const error = await run
      .publish({ settings: undefined, live: '1' })
      .catch((caught: unknown) => caught);
    expect(error).toMatchObject({ log: undefined });
    expect(run.order()).not.toContain('logs');
  });
});

describe('a server that was not used before', () => {
  const unknown = { code: 255, stdout: '', stderr: 'Host key verification failed.' };
  const key = '203.0.113.10 ssh-ed25519 AAAAC3NzaFixture';

  function firstVisit(accept: boolean) {
    let seen = false;
    const run = harness({
      inspect: () => (seen ? ok(ready) : ((seen = true), unknown)),
      'ssh-keyscan': ok(`# comment\n${key}\nnot a key line; rm -rf\n`),
      'ssh-keygen': ok('256 SHA256:abc+/123 203.0.113.10 (ED25519)\n')
    });
    run.confirmHost.mockResolvedValue(accept);
    return run;
  }

  it('remembers exactly the identity the user accepted', async () => {
    const run = firstVisit(true);
    await run.publish();
    expect(run.confirmHost).toHaveBeenCalledWith('203.0.113.10', ['ED25519 SHA256:abc+/123']);
    expect(readFileSync(path.join(folder, 'known_hosts'), 'utf8')).toBe(`${key}\n`);
  });

  it('sends nothing when the user does not accept it', async () => {
    const run = firstVisit(false);
    await expect(run.publish()).rejects.toThrow(/Nothing was sent/);
    expect(run.order()).not.toContain('upload');
  });

  it('stops when a known server’s identity changed', async () => {
    const run = harness({
      inspect: {
        code: 255,
        stdout: '',
        stderr: 'REMOTE HOST IDENTIFICATION HAS CHANGED!\nHost key verification failed.'
      }
    });
    await expect(run.publish()).rejects.toThrow(/identity key changed/);
    expect(run.confirmHost).not.toHaveBeenCalled();
  });
});

describe('connection problems', () => {
  it.each([
    ['ubuntu@x: Permission denied (publickey).', /did not accept your key/],
    ['ssh: Could not resolve hostname x', /was not found/],
    ['connect to host x port 22: Operation timed out', /does not answer on port 22/],
    ['Load key: bad permissions', /only you can read it/]
  ])('explains %s', async (stderr, message) => {
    const run = harness({ inspect: { code: 255, stdout: '', stderr } });
    await expect(run.publish()).rejects.toThrow(message);
  });

  it('says when the key file is gone', async () => {
    const keyPath = path.join(folder, 'id');
    const run = harness();
    await expect(run.publish({ target: { ...target, keyPath } })).rejects.toThrow(/key file/);
    writeFileSync(keyPath, 'fixture');
    await run.publish({ target: { ...target, keyPath } });
    expect(run.ran[0]!.args).toEqual(expect.arrayContaining(['-i', keyPath, 'IdentitiesOnly=yes']));
  });
});

describe('the web address', () => {
  it.each([
    ['is unknown', async () => Promise.reject(new Error('ENOTFOUND'))],
    ['has no address', async () => []]
  ])('stops before the server is contacted when the name %s', async (_name, resolve) => {
    const run = harness({}, undefined, resolve);
    await expect(
      run.publisher.inspect(target, 'default', OWNER, 'portal.example.com', { sent: true })
    ).rejects.toThrow(
      `portal.example.com does not point anywhere yet. Where you manage the domain, add an A record for portal.example.com that points to ${target.host}.`
    );
    expect(run.ran).toEqual([]);
  });
});

describe('undo', () => {
  const site = (version: string) => async (): Promise<SiteProbe> => ({
    status: 200,
    body: `{"ok":true,"version":"${version}"}`
  });

  it('starts the version before and forgets the newer one', async () => {
    const run = harness(
      {
        inspect: ok(`${ready}active=${NEW}\nowner=${OWNER}\n`),
        previous: ok(`tag=${OLD}\naddress=old.example.com\nform=first-form\n`)
      },
      site('1')
    );
    await expect(run.publisher.undo(target, 'default', OWNER, '2')).resolves.toEqual({
      version: '1',
      // The website goes back to the address that version was published at.
      address: 'old.example.com',
      // And to the forms it had, which only the server is sure to know.
      formId: 'first-form'
    });
    expect(run.order().slice(-3)).toEqual(['keep', 'start', 'forget']);
  });

  it('does not take another portal with the same number for the earlier version', async () => {
    const run = harness(
      {
        inspect: ok(`${ready}active=${NEW}\nowner=${OWNER}\n`),
        previous: ok(`tag=${OLD}\naddress=portal.example.com\nid=abc1\n`)
      },
      async () => ({
        status: 200,
        body: '{"ok":true,"version":"1"}',
        headers: { 'x-portal-release': 'def2' }
      })
    );
    await expect(run.publisher.undo(target, 'default', OWNER, '2')).rejects.toThrow(
      /different website or version/
    );
    expect(run.order()).not.toContain('forget');
  });

  it('says when there is nothing to go back to', async () => {
    const run = harness({ inspect: ok(`${ready}active=${NEW}\nowner=${OWNER}\n`) });
    await expect(run.publisher.undo(target, 'default', OWNER, '2')).rejects.toThrow(
      /no earlier version/
    );
    expect(run.order()).not.toContain('start');
  });

  it('starts the current version again when the earlier one fails', async () => {
    const run = harness(
      {
        inspect: ok(`${ready}active=${NEW}\nowner=${OWNER}\n`),
        previous: ok(`tag=${OLD}\naddress=portal.example.com\n`)
      },
      site('9')
    );
    await expect(run.publisher.undo(target, 'default', OWNER, '2')).rejects.toThrow(
      /current version was started again/
    );
    expect(run.order().slice(-2)).toEqual(['start', 'drop']);
    expect(run.ran.at(-2)!.args.at(-1)).toContain(NEW);
    // The earlier version does not keep the sign-in it was lent.
    expect(run.ran.at(-1)!.args.at(-1)).toContain(OLD);
  });

  it('says so when the current version cannot be started again', async () => {
    const run = harness(
      {
        inspect: ok(`${ready}active=${NEW}\nowner=${OWNER}\n`),
        previous: ok(`tag=${OLD}\naddress=portal.example.com\n`),
        start: { code: 255, stdout: '', stderr: '' }
      },
      site('1')
    );
    await expect(run.publisher.undo(target, 'default', OWNER, '2')).rejects.toThrow(
      /could not be started again, so the earlier one may be online/
    );
  });
});
