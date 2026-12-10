import { spawn, type ChildProcess } from 'child_process';
import { EventEmitter } from 'events';
import type * as FsPromises from 'fs/promises';
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  utimes,
  writeFile
} from 'fs/promises';
import { tmpdir } from 'os';
import path from 'path';
import * as vscode from 'vscode';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('child_process', () => ({ spawn: vi.fn() }));
vi.mock('fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>();
  return { ...actual, rm: vi.fn(actual.rm) };
});

import { FmWebRuntimeGenerator } from '../../src/services/fmWebRuntimeGenerator';
import {
  FmWebPreviewProcess,
  previewInstallDescription,
  previewProcessEnv,
  stopFmWebPreviews
} from '../../src/services/fmWebPreviewProcess';

type MockChild = ChildProcess & { stdout: EventEmitter; stderr: EventEmitter };
const calls: Array<{
  command: string;
  args: string[];
  options: Record<string, unknown>;
  child: MockChild;
}> = [];
let directory: string;
let signalExit: boolean;
let actualRm: typeof rm;
let taskkillExit: number;
let installExit: number;
const kill = vi.fn((pid: number) => {
  const child = calls.find((call) => call.child.pid === -pid)?.child;
  if (signalExit && child) exit(child);
  return true as const;
});
function exit(child: MockChild, code = 0) {
  Object.assign(child, { exitCode: code });
  child.emit('exit', code);
}
function preview(platform: NodeJS.Platform = 'linux', sourceEnv: NodeJS.ProcessEnv = {}) {
  return new FmWebPreviewProcess({ platform, spawn, kill, tempRoot: directory, sourceEnv });
}
const start = (preview: FmWebPreviewProcess, extra: Array<[string, Buffer]> = []) =>
  preview.start(
    new Map([
      ['package.json', Buffer.from('{}')],
      ['preview-server.mjs', Buffer.from('')],
      ...extra
    ]),
    new Map(),
    'http://127.0.0.1:1234/fm',
    'dummy-secret',
    'https://user:private@example.test:8443/path?session=private'
  );

beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), 'fmweb-process-test-'));
  actualRm = (await vi.importActual<typeof FsPromises>('fs/promises')).rm;
  calls.length = 0;
  vi.clearAllMocks();
  vi.mocked(rm).mockImplementation(actualRm);
  signalExit = true;
  taskkillExit = 0;
  installExit = 0;
  vi.mocked(spawn).mockImplementation(((
    command: string,
    args: string[],
    options: Record<string, unknown>
  ) => {
    const child = Object.assign(new EventEmitter(), {
      pid: 100 + calls.length,
      exitCode: null,
      signalCode: null,
      stdout: new EventEmitter(),
      stderr: new EventEmitter()
    }) as MockChild;
    calls.push({ command, args, options, child });
    queueMicrotask(() => {
      if (command === 'taskkill') {
        const target = calls.find((call) => call.child.pid === Number(args[1]))?.child;
        if (target && taskkillExit === 0) exit(target);
        exit(child, taskkillExit);
      } else if (args.includes('install') || args.includes('ci')) exit(child, installExit);
      else child.stdout.emit('data', Buffer.from('✓ Ready in 100ms'));
    });
    return child;
  }) as typeof spawn);
});
afterEach(async () => {
  signalExit = true;
  vi.useRealTimers();
  await stopFmWebPreviews();
  await actualRm(directory, { recursive: true, force: true });
});

describe('private preview process', () => {
  it('keeps saved intake source layouts separate from normal record views with owner-only files', async () => {
    const process = preview();
    await process.start(
      new Map([
        ['package.json', Buffer.from('{}')],
        ['preview-server.mjs', Buffer.from('')]
      ]),
      new Map([['source.layout.json', Buffer.from('{"id":"source"}')]]),
      'http://127.0.0.1:1234',
      'synthetic',
      undefined,
      new Map([['event-registration.intake.json', Buffer.from('{"id":"event-registration"}')]]),
      new Map([
        [
          'a1111111-1111-4111-8111-111111111111.layout.json',
          Buffer.from('{"name":"portal source"}')
        ]
      ])
    );
    const root = path.dirname(calls[1]!.options.cwd as string);
    expect(
      JSON.parse(
        await readFile(path.join(root, 'intakes', 'event-registration.intake.json'), 'utf8')
      ).id
    ).toBe('event-registration');
    expect(
      JSON.parse(
        await readFile(
          path.join(root, 'intake-layouts', 'a1111111-1111-4111-8111-111111111111.layout.json'),
          'utf8'
        )
      ).name
    ).toBe('portal source');
    expect(
      JSON.parse(await readFile(path.join(root, 'layouts', 'source.layout.json'), 'utf8')).id
    ).toBe('source');
    if (globalThis.process.platform !== 'win32')
      expect(
        (await lstat(path.join(root, 'intakes', 'event-registration.intake.json'))).mode & 0o777
      ).toBe(0o600);
  });

  it('passes explicit real mode only to the server and ignores inherited real-mode values', async () => {
    const process = preview('linux', { FMWEB_REGISTRATION_MODE: 'filemaker' });
    await process.start(
      new Map([
        ['package.json', Buffer.from('{}')],
        ['preview-server.mjs', Buffer.from('')]
      ]),
      new Map(),
      'http://127.0.0.1:1234',
      'synthetic',
      undefined,
      new Map([['event-registration.intake.json', Buffer.from('{}')]]),
      new Map(),
      'event-registration',
      'filemaker'
    );
    expect(calls[0]!.options.env).not.toHaveProperty('FMWEB_REGISTRATION_MODE');
    expect(calls[1]!.options.env).toHaveProperty('FMWEB_REGISTRATION_MODE', 'filemaker');
  });
  it('refuses real mode without an explicit saved form before spawning', async () => {
    await expect(
      preview().start(
        new Map(),
        new Map(),
        'http://127.0.0.1:1234',
        'synthetic',
        undefined,
        new Map(),
        new Map(),
        undefined,
        'filemaker'
      )
    ).rejects.toThrow('explicit saved intake');
    expect(calls).toHaveLength(0);
  });
  it('writes the staff sign-in credential beside the launch link when FileMaker saves are on', async () => {
    const process = preview('linux', { FMWEB_REGISTRATION_MODE: 'filemaker' });
    await process.start(
      new Map([
        ['package.json', Buffer.from('{}')],
        ['preview-server.mjs', Buffer.from('')]
      ]),
      new Map(),
      'http://127.0.0.1:1234',
      'synthetic',
      undefined,
      new Map([['event-registration.intake.json', Buffer.from('{"id":"event-registration"}')]]),
      new Map([
        [
          'a1111111-1111-4111-8111-111111111111.layout.json',
          Buffer.from('{"name":"portal source"}')
        ]
      ]),
      'event-registration',
      'filemaker'
    );
    const credentialPath = process.staffCredentialPath!;
    expect(credentialPath).toBeTruthy();
    const secret = (await readFile(credentialPath, 'utf8')).trim();
    expect(secret).toMatch(/^[0-9a-f]{64}$/);
    // The secret reaches the server process and the owner-only file, and nothing else.
    expect(calls[1]!.options.env).toHaveProperty('FMWEB_STAFF_SECRET', secret);
    if (globalThis.process.platform !== 'win32')
      expect((await lstat(credentialPath)).mode & 0o077).toBe(0);
  });

  it('carries no staff credential when FileMaker saves are not on', async () => {
    const process = preview();
    await process.start(
      new Map([
        ['package.json', Buffer.from('{}')],
        ['preview-server.mjs', Buffer.from('')]
      ]),
      new Map(),
      'http://127.0.0.1:1234',
      'synthetic'
    );
    expect(calls[1]!.options.env).not.toHaveProperty('FMWEB_STAFF_SECRET');
    await expect(readFile(process.staffCredentialPath!, 'utf8')).rejects.toThrow();
  });

  it('writes the private launch link into the preview folder, so a run without a browser can reach it', async () => {
    const process = preview();
    await process.start(
      new Map([
        ['package.json', Buffer.from('{}')],
        ['preview-server.mjs', Buffer.from('')]
      ]),
      new Map(),
      'http://127.0.0.1:1234',
      'synthetic'
    );
    const linkPath = process.launchLinkPath!;
    expect(linkPath).toBeTruthy();
    const link = (await readFile(linkPath, 'utf8')).trim();
    expect(link).toMatch(/^http:\/\/127\.0\.0\.1:3000\/\?launch=[0-9a-f]{64}$/);
    expect(link).toBe(vi.mocked(vscode.env.openExternal).mock.calls[0]![0].toString());
    // The folder is the preview's own, and only the owner may read the link. Windows does not
    // carry POSIX modes, so the check is for the platforms that do.
    if (globalThis.process.platform !== 'win32')
      expect((await lstat(linkPath)).mode & 0o077).toBe(0);
  });

  it('forgets the launch link once the preview is gone', async () => {
    const process = preview();
    await process.start(
      new Map([
        ['package.json', Buffer.from('{}')],
        ['preview-server.mjs', Buffer.from('')]
      ]),
      new Map(),
      'http://127.0.0.1:1234',
      'synthetic'
    );
    expect(process.launchLinkPath).toBeTruthy();
    await process.dispose();
    expect(process.launchLinkPath).toBeUndefined();
  });

  it('passes an explicit saved intake landing only to the private server', async () => {
    const process = preview('linux', { FMWEB_PREVIEW_INTAKE_ID: 'inherited-target' });
    await process.start(
      new Map([
        ['package.json', Buffer.from('{}')],
        ['preview-server.mjs', Buffer.from('')]
      ]),
      new Map(),
      'http://127.0.0.1:1234',
      'synthetic',
      undefined,
      new Map([['event-registration.intake.json', Buffer.from('{"id":"event-registration"}')]]),
      new Map(),
      'event-registration'
    );
    expect(calls[0]!.options.env).not.toHaveProperty('FMWEB_PREVIEW_INTAKE_ID');
    expect(calls[1]!.options.env).toHaveProperty('FMWEB_PREVIEW_INTAKE_ID', 'event-registration');
    expect(vi.mocked(vscode.env.openExternal).mock.calls[0]?.[0].toString()).toMatch(
      /^http:\/\/127\.0\.0\.1:3000\/\?launch=/
    );
  });

  it.each([
    '',
    '../event-registration',
    'event-registration?next=evil',
    'Upper',
    'a\n',
    'a\u2028',
    'a'.repeat(65),
    'missing'
  ])('rejects invalid or absent landing intake %s before any process or temp copy', async (id) => {
    const process = preview();
    await expect(
      process.start(
        new Map(),
        new Map(),
        'http://127.0.0.1:1234',
        'synthetic',
        undefined,
        new Map([['event-registration.intake.json', Buffer.from('{}')]]),
        new Map(),
        id
      )
    ).rejects.toThrow('intake is invalid or missing');
    expect(calls).toHaveLength(0);
    expect(await readdir(directory)).toEqual([]);
  });

  it('keeps the default homepage when no explicit landing is supplied, ignoring inherited values', async () => {
    await start(
      preview('linux', {
        FMWEB_PREVIEW_INTAKE_ID: 'event-registration',
        FMWEB_REGISTRATION_MODE: 'filemaker'
      })
    );
    for (const call of calls) {
      expect(call.options.env).not.toHaveProperty('FMWEB_PREVIEW_INTAKE_ID');
      expect(call.options.env).not.toHaveProperty('FMWEB_REGISTRATION_MODE');
    }
  });

  it.each(['../escape.intake.json', 'Upper.intake.json', 'bad.json'])(
    'rejects unsafe intake filename %s before spawning',
    async (name) => {
      const process = preview();
      await expect(
        process.start(
          new Map(),
          new Map(),
          'http://127.0.0.1:1234',
          'synthetic',
          undefined,
          new Map([[name, Buffer.from('{}')]])
        )
      ).rejects.toThrow('intake');
      expect(calls).toHaveLength(0);
    }
  );

  it('excludes npm, Node and Next overrides while preserving only the declared OS and network settings', () => {
    const network = Object.fromEntries(
      [
        'HTTP_PROXY',
        'HTTPS_PROXY',
        'NO_PROXY',
        'http_proxy',
        'https_proxy',
        'no_proxy',
        'NODE_EXTRA_CA_CERTS'
      ].map((key) => [key, `test-${key}`])
    );
    const result = previewProcessEnv({
      ...network,
      PATH: '/trusted/bin',
      HOME: '/home/user',
      npm_config_script_shell: './evil',
      NPM_CONFIG_REGISTRY: 'https://evil',
      NODE_OPTIONS: '--require=evil',
      NODE_PATH: './evil',
      NEXT_PUBLIC_FMWEB_BRIDGE_TOKEN: 'evil',
      FMWEB_BRIDGE_TOKEN: 'evil',
      SECRET: 'evil',
      ALL_PROXY: 'evil'
    });
    expect(result).toEqual({
      ...network,
      PATH: '/trusted/bin',
      HOME: '/home/user',
      NEXT_TELEMETRY_DISABLED: '1'
    });
  });

  it('uses private files, empty configs, no install scripts, and credentials only in the server env', async () => {
    const process = preview();
    await start(process);
    expect(calls).toHaveLength(2);
    const install = calls[0]!;
    const dev = calls[1]!;
    expect(install.command).toBe('npm');
    // The gated server, not `next dev` through npm: Next's own endpoints sit behind the cookie.
    expect(dev.command).toBe('node');
    expect(dev.args).toEqual(['preview-server.mjs']);
    expect((dev.options.env as NodeJS.ProcessEnv).NODE_ENV).toBe('development');
    expect(install.args).toEqual(
      expect.arrayContaining([
        'install',
        '--ignore-scripts',
        '--registry=https://registry.npmjs.org',
        '--workspaces=false'
      ])
    );
    expect(install.args).not.toContain('ci');
    for (const call of calls) {
      expect(call.options.shell).toBe(false);
      expect(call.options.detached).toBe(true);
      for (const config of call === install ? ['--userconfig=', '--globalconfig='] : []) {
        const file = call.args.find((arg) => arg.startsWith(config))!.slice(config.length);
        expect(await readFile(file, 'utf8')).toBe('');
      }
      expect(call.args.join(' ')).not.toContain('dummy-secret');
      expect(call.options.env).not.toHaveProperty('NEXT_PUBLIC_FMWEB_BRIDGE_TOKEN');
    }
    const installEnv = install.options.env as NodeJS.ProcessEnv;
    const devEnv = dev.options.env as NodeJS.ProcessEnv;
    expect(installEnv).not.toHaveProperty('FMWEB_BRIDGE_TOKEN');
    expect(devEnv.FMWEB_BRIDGE_TOKEN).toBe('dummy-secret');
    expect(devEnv.FMWEB_SERVER_ORIGIN).toBe('https://example.test:8443');
    expect(JSON.stringify(devEnv)).not.toContain('private');
    expect(installEnv).not.toHaveProperty('FMWEB_SERVER_ORIGIN');
    expect(devEnv.FMWEB_LAUNCH_CODE).toHaveLength(64);
    expect(devEnv.FMWEB_PREVIEW_SESSION).toHaveLength(64);
    expect(devEnv.FMWEB_LAUNCH_CODE).not.toBe(devEnv.FMWEB_PREVIEW_SESSION);
    const root = install.options.cwd as string;
    if (globalThis.process.platform !== 'win32')
      expect((await lstat(path.dirname(root))).mode & 0o777).toBe(0o700);
    expect(await readdir(root)).toEqual(['package.json', 'preview-server.mjs']);
    expect(vi.mocked(vscode.env.openExternal).mock.calls[0]?.[0].toString()).toBe(
      `http://127.0.0.1:3000/?launch=${devEnv.FMWEB_LAUNCH_CODE}`
    );
    await process.dispose();
    await expect(lstat(path.dirname(root))).rejects.toHaveProperty('code', 'ENOENT');
  });

  it('installs exactly the shipped lockfile when the template carries one', async () => {
    const process = preview();
    await start(process, [['package-lock.json', Buffer.from('{}')]]);
    const install = calls[0]!;
    expect(install.args).toEqual(
      expect.arrayContaining([
        'ci',
        '--ignore-scripts',
        '--registry=https://registry.npmjs.org',
        '--workspaces=false'
      ])
    );
    expect(install.args).not.toContain('install');
    expect(previewInstallDescription(new Map([['package-lock.json', Buffer.from('{}')]]))).toMatch(
      /^npm ci /
    );
    expect(previewInstallDescription(new Map())).toMatch(/^npm install /);
  });

  it('refuses to start a template without the gated preview server', async () => {
    const process = preview();
    await expect(
      process.start(
        new Map([['package.json', Buffer.from('{}')]]),
        new Map(),
        'http://127.0.0.1:1234/fm',
        'dummy-secret'
      )
    ).rejects.toThrow('does not carry the private preview server');
    expect(calls.map((call) => call.args.includes('install'))).toEqual([true]);
  });

  it('starts from a clean temp copy while workspace npm config and user runtime files survive', async () => {
    const workspace = path.join(directory, 'workspace');
    const generated = path.join(workspace, '.fmweb', 'generated');
    await mkdir(generated, { recursive: true });
    const generator = new FmWebRuntimeGenerator(
      { extensionUri: { fsPath: path.resolve(__dirname, '../..') } } as never,
      {
        isWorkspaceTrusted: () => true,
        ensureProjectInitialized: async () => undefined,
        getGeneratedDirPath: () => generated,
        getWorkspaceRoot: () => workspace,
        getProjectRoot: () => path.join(workspace, '.fmweb')
      } as never,
      { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }
    );
    await generator.generateRuntimeAppTemplate();
    const root = generator.getGeneratedRuntimeRoot();
    await writeFile(path.join(workspace, '.npmrc'), 'registry=https://private.invalid');
    await writeFile(path.join(root, 'app', 'user-page.tsx'), '// keep my page');
    await writeFile(path.join(root, 'next.config.ts'), '// keep my config');
    await writeFile(path.join(root, '.env.local'), 'NEXT_PUBLIC_CUSTOM=keep-me');
    expect(await generator.inspectPreviewFiles()).toEqual(
      ['.env.local', 'app/user-page.tsx', 'next.config.ts'].sort()
    );
    const process = preview();
    await process.start(
      await generator.previewTemplateFiles(),
      new Map(),
      'http://127.0.0.1:1234/fm',
      'dummy-secret'
    );
    const privateRoot = calls[0]!.options.cwd as string;
    expect(privateRoot).not.toBe(root);
    expect(await readFile(path.join(privateRoot, 'next.config.ts'), 'utf8')).toContain(
      'transpilePackages'
    );
    await expect(lstat(path.join(privateRoot, 'app', 'user-page.tsx'))).rejects.toHaveProperty(
      'code',
      'ENOENT'
    );
    await expect(lstat(path.join(privateRoot, '.env.local'))).rejects.toHaveProperty(
      'code',
      'ENOENT'
    );
    await expect(lstat(path.join(privateRoot, '.npmrc'))).rejects.toHaveProperty('code', 'ENOENT');
    expect(await readFile(path.join(workspace, '.npmrc'), 'utf8')).toBe(
      'registry=https://private.invalid'
    );
    expect(await readFile(path.join(root, 'app', 'user-page.tsx'), 'utf8')).toBe('// keep my page');
    expect(await readFile(path.join(root, 'next.config.ts'), 'utf8')).toBe('// keep my config');
    expect(await readFile(path.join(root, '.env.local'), 'utf8')).toBe(
      'NEXT_PUBLIC_CUSTOM=keep-me'
    );
  });

  it('on Windows resolves Node and npm from PATH, with no Electron paths or shell interpolation', async () => {
    const bin = path.join(directory, 'Node with spaces & shell chars');
    const cli = path.join(bin, 'node_modules', 'npm', 'bin', 'npm-cli.js');
    await mkdir(path.dirname(cli), { recursive: true });
    await writeFile(cli, '// mocked npm');
    await writeFile(path.join(bin, 'node.exe'), 'mocked node');
    const process = preview('win32', { PATH: `.;${bin}`, NODE_OPTIONS: '--require=evil' });
    await start(process);
    for (const call of calls) {
      expect(call.command).toBe(path.join(bin, 'node.exe'));
      expect(call.options).toMatchObject({ shell: false, detached: false, windowsHide: true });
    }
    expect(calls[0]!.args[0]).toBe(cli);
    expect(calls[1]!.args).toEqual(['preview-server.mjs']);
    const root = path.dirname(calls[0]!.options.cwd as string);
    await process.dispose();
    expect(calls[2]).toMatchObject({
      command: 'taskkill',
      args: ['/PID', String(calls[1]!.child.pid), '/T', '/F'],
      options: { shell: false }
    });
    await expect(lstat(root)).rejects.toHaveProperty('code', 'ENOENT');
    expect(kill).not.toHaveBeenCalled();
  });

  it('waits for Windows taskkill to finish the tree even after the npm wrapper exits', async () => {
    const bin = path.join(directory, 'node-bin');
    await mkdir(path.join(bin, 'node_modules', 'npm', 'bin'), { recursive: true });
    await writeFile(path.join(bin, 'node_modules', 'npm', 'bin', 'npm-cli.js'), '// npm');
    await writeFile(path.join(bin, 'node.exe'), 'node');
    const process = preview('win32', { PATH: bin });
    await start(process);
    const root = path.dirname(calls[0]!.options.cwd as string);
    const killer = new EventEmitter();
    vi.mocked(spawn).mockReturnValueOnce(killer as ChildProcess);
    const stopped = process.dispose();
    exit(calls[1]!.child);
    await Promise.resolve();
    expect(rm).not.toHaveBeenCalled();
    expect((await lstat(root)).isDirectory()).toBe(true);
    killer.emit('exit', 0);
    await stopped;
    await expect(lstat(root)).rejects.toHaveProperty('code', 'ENOENT');
  });

  async function windowsPreview() {
    const bin = path.join(directory, 'node-bin');
    await mkdir(path.join(bin, 'node_modules', 'npm', 'bin'), { recursive: true });
    await writeFile(path.join(bin, 'node_modules', 'npm', 'bin', 'npm-cli.js'), '// npm');
    await writeFile(path.join(bin, 'node.exe'), 'node');
    return preview('win32', { PATH: bin });
  }

  it.each(['exit', 'signal', 'install failure'])(
    'cleans up an already stopped Windows child (%s) without taskkill',
    async (reason) => {
      const process = await windowsPreview();
      if (reason === 'install failure') {
        installExit = 1;
        await expect(start(process)).rejects.toThrow('installation failed');
      } else {
        await start(process);
        const child = calls[1]!.child;
        if (reason === 'signal') Object.assign(child, { signalCode: 'SIGTERM' });
        else exit(child, 1);
      }
      const root = path.dirname(calls[0]!.options.cwd as string);
      taskkillExit = 128;
      await process.dispose();
      expect(calls.some((call) => call.command === 'taskkill')).toBe(false);
      await expect(lstat(root)).rejects.toHaveProperty('code', 'ENOENT');
    }
  );

  it('accepts Windows taskkill process-not-found (128) and removes the private files', async () => {
    const process = await windowsPreview();
    await start(process);
    taskkillExit = 128;
    const root = path.dirname(calls[0]!.options.cwd as string);
    await process.dispose();
    expect(calls.at(-1)?.command).toBe('taskkill');
    await expect(lstat(root)).rejects.toHaveProperty('code', 'ENOENT');
  });

  it('surfaces another taskkill failure once while still removing files and unregistering the preview', async () => {
    const process = await windowsPreview();
    await start(process);
    taskkillExit = 5;
    const root = path.dirname(calls[0]!.options.cwd as string);
    await expect(process.dispose()).rejects.toThrow('Could not stop the preview process tree');
    await expect(lstat(root)).rejects.toHaveProperty('code', 'ENOENT');
    const count = calls.length;
    const removals = vi.mocked(rm).mock.calls.length;
    await stopFmWebPreviews();
    expect(rm).toHaveBeenCalledTimes(removals);
    await expect(process.dispose()).resolves.toBeUndefined();
    expect(calls).toHaveLength(count);
  });

  it('cancelling during install stops its group, waits for exit, and never launches dev', async () => {
    const installer = Object.assign(new EventEmitter(), {
      pid: 123,
      exitCode: null,
      signalCode: null
    }) as MockChild;
    vi.mocked(spawn).mockImplementationOnce(((
      command: string,
      args: string[],
      options: Record<string, unknown>
    ) => {
      calls.push({ command, args, options, child: installer });
      return installer;
    }) as typeof spawn);
    const process = preview();
    const cancelled = expect(start(process)).rejects.toThrow('cancelled');
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    await process.dispose();
    await cancelled;
    expect(kill).toHaveBeenCalledWith(-123, 'SIGTERM');
    expect(calls).toHaveLength(1);
    expect(vscode.env.openExternal).not.toHaveBeenCalled();
  });

  it('waits for the POSIX process group to exit before removing files', async () => {
    const process = preview();
    await start(process);
    const root = path.dirname(calls[0]!.options.cwd as string);
    const child = calls[1]!.child;
    signalExit = false;
    const stopped = process.dispose();
    expect(kill).toHaveBeenCalledWith(-child.pid!, 'SIGTERM');
    expect((await lstat(root)).isDirectory()).toBe(true);
    expect(rm).not.toHaveBeenCalled();
    exit(child);
    await stopped;
    expect(kill).toHaveBeenCalledWith(-child.pid!, 'SIGKILL');
    await expect(lstat(root)).rejects.toHaveProperty('code', 'ENOENT');
  });

  it('awaits temporary-directory removal during shutdown', async () => {
    const process = preview();
    await start(process);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.mocked(rm).mockImplementationOnce(async (...args) => {
      await gate;
      await actualRm(...args);
    });
    let finished = false;
    const shutdown = stopFmWebPreviews().then(() => {
      finished = true;
    });
    await vi.waitFor(() => expect(rm).toHaveBeenCalledOnce());
    expect(finished).toBe(false);
    release();
    await shutdown;
    expect(finished).toBe(true);
  });

  it('bounds a stuck directory removal', async () => {
    const process = preview();
    await start(process);
    vi.mocked(rm).mockImplementationOnce(() => new Promise(() => undefined));
    vi.useFakeTimers();
    const stopped = expect(process.dispose()).rejects.toThrow('Timed out');
    await vi.advanceTimersByTimeAsync(5000);
    await stopped;
    vi.useRealTimers();
    await process.dispose();
  });

  it('only reaps old marked preview directories, leaving recent, unowned and linked folders alone', async () => {
    const names = [
      'fmweb-preview-old',
      'fmweb-preview-recent',
      'fmweb-preview-unowned',
      'unrelated-old'
    ];
    for (const name of names) {
      const folder = path.join(directory, name);
      await mkdir(folder);
      const marker = path.join(folder, '.fmweb-preview-owner');
      await writeFile(
        marker,
        name.endsWith('unowned')
          ? 'someone else'
          : 'filemaker-data-api-for-vs-code preview v1\n54321\n'
      );
      if (!name.endsWith('recent')) await utimes(marker, new Date(0), new Date(0));
    }
    await symlink(
      path.join(directory, 'unrelated-old'),
      path.join(directory, 'fmweb-preview-linked'),
      'junction'
    );
    kill.mockImplementationOnce(() => {
      throw Object.assign(new Error('dead'), { code: 'ESRCH' });
    });
    const process = preview();
    await start(process);
    expect(await readdir(directory)).not.toContain('fmweb-preview-old');
    for (const name of [...names.slice(1), 'fmweb-preview-linked'])
      expect(await readdir(directory)).toContain(name);
  });

  it('keeps old previews owned by another live or inaccessible host, and rejects inexact markers', async () => {
    const markers = [
      'filemaker-data-api-for-vs-code preview v1\n54321\n',
      'filemaker-data-api-for-vs-code preview v1\n54322\n',
      'filemaker-data-api-for-vs-code preview v1\n',
      'filemaker-data-api-for-vs-code preview v1\n54321\nextra',
      'filemaker-data-api-for-vs-code preview v1\n-1\n'
    ];
    for (const [index, content] of markers.entries()) {
      const folder = path.join(directory, `fmweb-preview-owner-${index}`);
      await mkdir(folder);
      const marker = path.join(folder, '.fmweb-preview-owner');
      await writeFile(marker, content);
      await utimes(marker, new Date(0), new Date(0));
    }
    kill
      .mockImplementationOnce(() => true)
      .mockImplementationOnce(() => {
        throw Object.assign(new Error('denied'), { code: 'EPERM' });
      });
    const process = preview();
    await start(process);
    for (const index of markers.keys())
      expect(await readdir(directory)).toContain(`fmweb-preview-owner-${index}`);
    expect(kill).toHaveBeenCalledTimes(2);
    const ownerFile = path.join(
      path.dirname(calls[0]!.options.cwd as string),
      '.fmweb-preview-owner'
    );
    expect(await readFile(ownerFile, 'utf8')).toBe(
      `filemaker-data-api-for-vs-code preview v1\n${globalThis.process.pid}\n`
    );
  });
});
