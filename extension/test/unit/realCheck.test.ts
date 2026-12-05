import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

import { transformSync } from 'esbuild';
import { expect, it, vi } from 'vitest';

import { InMemorySecretStorage } from './mocks';

const script = transformSync(
  readFileSync(new URL('../real-server/real-check.mjs', import.meta.url), 'utf8'),
  { format: 'cjs' }
).code;
const host = 'qa.example.invalid:8443';
const marker = 'ZZ SureForge real-check (safe to delete)';
const tokenFor = (number: number) => String(number).padStart(24, '0');

function runCheck(env: Record<string, string | undefined>, options: {
  layout?: Error;
  cleanup?: Error;
  beyond?: Error | { recordId: string }[];
  oldTokenStatuses?: number[];
  deleteStatus?: number;
  deleteCode?: string;
  renewal?: Error;
  echoSecrets?: boolean;
  keychainError?: Error;
  acceptWrongPassword?: boolean;
} = {}) {
  const output: string[] = [];
  const passwords = vi.fn<(profileId: string, password: string) => void>();
  const deleteSession = vi.fn();
  const deleteRecord = vi.fn(() => {
    if (options.cleanup) throw options.cleanup;
  });
  const missing = Object.assign(new Error('Record missing'), { code: '101' });
  let token = 0;
  let now = 0;
  let oldTokenProbes = 0;
  let deletedBehindClient = false;
  let storage: InMemorySecretStorage;
  const listLayouts = vi.fn(async () => {
    if (options.layout) throw options.layout;
    if (deletedBehindClient) {
      if (options.renewal) throw options.renewal;
      await storage.store('session', tokenFor(++token));
    }
    return [' Test Layout '];
  });
  const client = {
    async createSession() {
      if (passwords.mock.lastCall?.[1] === 'test-password-wrong' && !options.acceptWrongPassword) {
        if (options.echoSecrets) {
          throw Object.assign(new Error('Wrong password'), { status: 401, code: 'test-password-wrong' });
        }
        throw Object.assign(new Error('Wrong password'), { code: '212', status: 401 });
      }
      const value = passwords.mock.lastCall?.[1] === 'test-password-wrong' ? tokenFor(0) : tokenFor(++token);
      await storage.store('session', value);
      return value;
    },
    deleteSession,
    listLayouts,
    listScripts: () => [],
    getLayoutMetadata(_profile: unknown, layout: string) {
      if (layout !== ' Test Layout ') throw new Error('Layout missing');
      return { fieldMetaData: [{ name: ' Test Field ', result: 'text', type: 'normal' }] };
    },
    listRecords(_profile: unknown, _layout: string, request: { offset: number }) {
      const beyond = request.offset > 1 ? options.beyond : undefined;
      if (beyond instanceof Error) throw beyond;
      return { data: beyond ?? [], dataInfo: { totalRecordCount: 0 } };
    },
    findRecords(_profile: unknown, _layout: string, request: { query: Record<string, string>[] }) {
      const criterion = request.query[0]?.[' Test Field '];
      const data = criterion === '*' || criterion === `==${marker} edited`
        ? [{ recordId: '1', fieldData: { ' Test Field ': marker } }]
        : [];
      return { data, dataInfo: { foundCount: data.length } };
    },
    createRecord: () => ({ recordId: '1' }),
    editRecord(_profile: unknown, _layout: string, _id: string, values: Record<string, string>) {
      if (values[' Test Field '] === `${marker} stale`) throw Object.assign(new Error('Stale edit'), { code: '306' });
      return { modId: '1' };
    },
    getRecord(_profile: unknown, _layout: string, id: string) {
      if (id !== '1' || deleteRecord.mock.calls.length > 0) throw missing;
      return { recordId: id, modId: '0', fieldData: { ' Test Field ': marker } };
    }
  };
  const execFileSync = vi.fn(() => { throw options.keychainError; });
  const modules: Record<string, unknown> = {
    'node:child_process': { execFileSync },
    '../../src/services/fmClient': { FMClient: function () { return client; } },
    '../../src/services/secretStore': {
      SecretStore: function (secretStorage: InMemorySecretStorage) {
        storage = secretStorage;
        return { setPassword: async (id: string, value: string) => {
          passwords(id, value);
          await storage.store('password', value);
        } };
      }
    },
    '../unit/mocks': { InMemorySecretStorage }
  };
  const delays: number[] = [];
  const fetch = vi.fn((url: string, init?: { method?: string; headers?: Record<string, string> }) => {
    if (url.endsWith('/productInfo')) {
      return { status: 200, json: async () => ({
        response: { productInfo: { name: host.toUpperCase(), version: options.echoSecrets ? 'test-password' : undefined } },
        messages: [{ code: '0' }]
      }) };
    }
    if (init?.method === 'DELETE') {
      const status = options.deleteStatus ?? 200;
      const code = options.deleteCode ?? '0';
      deletedBehindClient = status === 200 && code === '0';
      return { status, ok: status === 200, json: async () => ({ messages: [{ code }] }) };
    }
    if (url.endsWith('/_find')) {
      return { status: 200, json: async () => ({ messages: [{ code: options.echoSecrets ? tokenFor(1) : '401' }] }) };
    }
    if (init?.headers?.Authorization === `Bearer ${tokenFor(1)}`) {
      const statuses = options.oldTokenStatuses ?? [401];
      const status = statuses[Math.min(oldTokenProbes++, statuses.length - 1)];
      return { status, json: async () => ({ messages: [{ code: status === 401 ? '952' : '0' }] }) };
    }
    return { status: 401, json: async () => ({ messages: [{ code: options.echoSecrets ? tokenFor(3) : '952' }] }) };
  });
  const finished = new Promise<number>((resolve) => {
    runInNewContext(script, {
      require: (name: string) => modules[name],
      exports: {},
      URL,
      AbortSignal,
      Date: class extends Date { static now() { return now; } },
      setTimeout: (callback: () => void, delay: number) => {
        delays.push(delay);
        now += delay;
        queueMicrotask(callback);
      },
      process: {
        env: { FM_SERVER: `https://${host}`, FM_DATABASE: 'Test', FM_ACCOUNT: 'tester', FM_PASSWORD: 'test-password', ...env },
        version: process.version,
        exit: resolve
      },
      console: { log: (line: string) => output.push(line), error: (line: string) => output.push(line) },
      fetch
    });
  });
  return { finished, output, passwords, deleteSession, listLayouts, fetch, delays, execFileSync };
}

it('hides the server address in every line, including a stopped run', async () => {
  const { finished, output } = runCheck({ FM_HIDE_SERVER: '1' }, {
    layout: new Error(`Could not reach https://${host} with test-password`)
  });
  expect(await finished).toBe(1);
  expect(output).toContainEqual(expect.stringContaining('name=<server>'));
  expect(output).toContainEqual(expect.stringContaining('STOPPED'));
  expect(output.join('\n')).not.toMatch(/qa\.example\.invalid|test-password/i);
});

it('skips the failed sign-in only when FM_SKIP_BAD_PASSWORD is set to 1', async () => {
  const regular = runCheck({});
  expect(await regular.finished).toBe(0);
  expect(regular.passwords).toHaveBeenCalledWith('real', 'test-password-wrong');

  const skipped = runCheck({ FM_SKIP_BAD_PASSWORD: '1' });
  expect(await skipped.finished).toBe(0);
  expect(skipped.passwords.mock.calls).toEqual([['real', 'test-password']]);
  expect(skipped.output).toContainEqual(expect.stringMatching(/wrong password.*skipped/i));
});

it('reports the test marker once when cleanup fails and still signs out', async () => {
  const { finished, output, deleteSession } = runCheck({ FM_WRITE: '1' }, {
    cleanup: new Error('Delete failed for private field value')
  });
  expect(await finished).toBe(1);
  expect(output.filter((line) => line.includes(marker))).toEqual([
    expect.stringMatching(/FAIL.*Delete.*ZZ SureForge real-check \(safe to delete\).*by hand/i)
  ]);
  expect(output.join('\n')).not.toContain('private field value');
  expect(deleteSession).toHaveBeenCalledOnce();
});

it('signs out when the selected layout throws before the sign-out check', async () => {
  const { finished, output, deleteSession } = runCheck({ FM_LAYOUT: 'Missing Layout' });
  expect(await finished).toBe(1);
  expect(deleteSession).toHaveBeenCalledOnce();
  expect(output).toContainEqual(expect.stringContaining('STOPPED'));
  expect(output).not.toContainEqual(expect.stringContaining('signing out closes'));
});

it('also signs out the session if the wrong password was unexpectedly accepted', async () => {
  const { finished, output, deleteSession } = runCheck({}, { acceptWrongPassword: true });
  expect(await finished).toBe(1);
  expect(deleteSession).toHaveBeenCalledTimes(2);
  expect(output).toContainEqual(expect.stringContaining('FAIL: a wrong password'));
});

it.each([
  { beyond: undefined, exit: 0, outcome: 'PASS' },
  { beyond: [{ recordId: '1' }], exit: 1, outcome: 'FAIL' },
  { beyond: new Error('Could not read page'), exit: 1, outcome: 'FAIL' }
])('reports paging past the last record as $outcome', async ({ beyond, exit, outcome }) => {
  const { finished, output, deleteSession } = runCheck({}, { beyond });
  expect(await finished).toBe(exit);
  expect(output).toContainEqual(expect.stringContaining(`${outcome}: offset past the last record`));
  expect(deleteSession).toHaveBeenCalledOnce();
});

it('polls the replaced session until the first rejection', async () => {
  const { finished, output, fetch, delays } = runCheck({}, { oldTokenStatuses: [200, 200, 401, 200] });
  expect(await finished).toBe(0);
  const probes = fetch.mock.calls.filter(([url, init]) =>
    url.endsWith('/layouts') && init?.headers?.Authorization === `Bearer ${tokenFor(1)}`);
  expect(probes).toHaveLength(3);
  expect(delays).toHaveLength(2);
  expect(delays.reduce((sum, delay) => sum + delay, 0)).toBeLessThan(1500);
  expect(output).toContainEqual(expect.stringContaining('PASS: the replaced session was closed'));
});

it('fails when the replaced session is still accepted at the polling deadline', async () => {
  const { finished, output, delays } = runCheck({}, { oldTokenStatuses: [200] });
  expect(await finished).toBe(1);
  expect(delays.reduce((sum, delay) => sum + delay, 0)).toBe(5000);
  expect(output).toContainEqual(expect.stringContaining('FAIL: the replaced session was closed'));
});

it('authenticates the deletion and checks that the next client call succeeds', async () => {
  const { finished, output, fetch, listLayouts } = runCheck({});
  expect(await finished).toBe(0);
  expect(fetch).toHaveBeenCalledWith(expect.stringContaining(`/sessions/${tokenFor(2)}`), expect.objectContaining({
    method: 'DELETE',
    headers: { Authorization: `Bearer ${tokenFor(2)}` }
  }));
  expect(listLayouts).toHaveBeenCalledTimes(2);
  expect(output).toContainEqual(expect.stringContaining('PASS: a session that expired'));
  expect(output).toContainEqual(expect.stringContaining('PASS: signing out closes the session'));
});

it.each([{ deleteStatus: 403 }, { deleteStatus: 200, deleteCode: '952' }])(
  'fails the expiry check when session deletion fails (%j)',
  async (options) => {
    const { finished, output, listLayouts } = runCheck({}, options);
    expect(await finished).toBe(1);
    expect(output).toContainEqual(expect.stringContaining('FAIL: deletes the session'));
    expect(listLayouts).toHaveBeenCalledOnce();
  }
);

it('fails the expiry check when the next client call throws after deletion', async () => {
  const { finished, output } = runCheck({}, { renewal: new Error('Could not renew the session') });
  expect(await finished).toBe(1);
  expect(output).toContainEqual(expect.stringContaining('FAIL: a session that expired'));
});

it('redacts passwords and session tokens echoed in report details', async () => {
  const { finished, output } = runCheck({}, { echoSecrets: true });
  expect(await finished).toBe(0);
  const report = output.join('\n');
  expect(report).not.toContain('test-password');
  expect(report).not.toContain(tokenFor(1));
  expect(report).not.toContain(tokenFor(3));
});

it('reports a Keychain failure without printing the command output or error', async () => {
  const { finished, output, execFileSync } = runCheck({ FM_PASSWORD: undefined, FM_KEYCHAIN_SERVICE: 'test' }, {
    keychainError: new Error('Keychain failure containing test-password')
  });
  expect(await finished).toBe(2);
  expect(execFileSync).toHaveBeenCalledWith('security', expect.anything(), expect.objectContaining({
    stdio: ['ignore', 'pipe', 'pipe']
  }));
  expect(output).toEqual([expect.stringContaining('check that FM_KEYCHAIN_SERVICE')]);
});

it('reports an invalid server URL without printing the input', async () => {
  const { finished, output, fetch } = runCheck({ FM_SERVER: 'invalid server URL containing test-password' });
  expect(await finished).toBe(2);
  expect(output).toEqual(['Set FM_SERVER to a valid server URL.']);
  expect(fetch).not.toHaveBeenCalled();
});
