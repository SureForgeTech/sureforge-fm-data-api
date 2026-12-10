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

it('builds the shared workspace before bundling the real check', () => {
  const manifest = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  expect(manifest.scripts['real:check']).toMatch(
    /^npm run build --prefix \.\.\/shared && esbuild /
  );
});

function runCheck(
  env: Record<string, string | undefined>,
  options: {
    layout?: Error;
    cleanup?: Error;
    beyond?: Error | { recordId: string }[];
    oldTokenStatuses?: number[];
    deleteStatus?: number;
    deleteCode?: string;
    renewal?: Error;
    echoSecrets?: boolean;
    productName?: string;
    readBack?: string | Error;
    sortedValues?: string[];
    layoutHasRecords?: boolean;
    firstPageText?: string;
    wildcardMatches?: boolean;
    keychainError?: Error;
    acceptWrongPassword?: boolean;
    rejectSuppliedPassword?: boolean;
  } = {}
) {
  const output: string[] = [];
  const supplied = env.FM_PASSWORD ?? 'test-password';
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
  const listLayouts = vi.fn(async (storage: InMemorySecretStorage) => {
    if (options.layout) throw options.layout;
    if (deletedBehindClient) {
      if (options.renewal) throw options.renewal;
      await storage.store('session', tokenFor(++token));
    }
    return [' Test Layout '];
  });
  const client = {
    createSession: vi.fn(async (storage: InMemorySecretStorage) => {
      const wrong = (await storage.get('password')) === `${supplied}-wrong`;
      if ((wrong && !options.acceptWrongPassword) || (!wrong && options.rejectSuppliedPassword)) {
        if (options.echoSecrets) {
          throw Object.assign(new Error('Wrong password'), {
            status: 401,
            code: `echo ${supplied}-wrong tail`
          });
        }
        throw Object.assign(new Error('Wrong password'), { code: '212', status: 401 });
      }
      const value = wrong ? tokenFor(0) : tokenFor(++token);
      await storage.store('session', value);
      return value;
    }),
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
      const data =
        request.offset === 1 && options.layoutHasRecords
          ? [{ recordId: '1', fieldData: { ' Test Field ': options.firstPageText ?? '' } }]
          : (beyond ?? []);
      return { data, dataInfo: { totalRecordCount: options.layoutHasRecords ? 1 : 0 } };
    },
    findRecords: vi.fn(
      (
        _profile: unknown,
        _layout: string,
        request: { query: Record<string, string>[]; sort?: unknown }
      ) => {
        const criterion = request.query[0]?.[' Test Field '];
        if (request.sort && options.sortedValues) {
          return {
            data: options.sortedValues.map((value) => ({ fieldData: { ' Test Field ': value } }))
          };
        }
        const data =
          (criterion === '*' && options.wildcardMatches !== false) ||
          criterion === `==${marker} edited` ||
          (request.query[0]?.omit === 'true' && options.layoutHasRecords)
            ? [{ recordId: '1', fieldData: { ' Test Field ': marker } }]
            : [];
        return { data, dataInfo: { foundCount: data.length } };
      }
    ),
    createRecord: () => ({ recordId: '1' }),
    editRecord: vi.fn(
      (_profile: unknown, _layout: string, _id: string, values: Record<string, string>) => {
        if (values[' Test Field '] === `${marker} stale`)
          throw Object.assign(new Error('Stale edit'), { code: '306' });
        return { modId: '1' };
      }
    ),
    getRecord(_profile: unknown, _layout: string, id: string) {
      if (id !== '1' || deleteRecord.mock.calls.length > 0) throw missing;
      if (options.readBack instanceof Error) throw options.readBack;
      return {
        recordId: id,
        modId: '0',
        fieldData: { ' Test Field ': options.readBack ?? marker }
      };
    }
  };
  const execFileSync = vi.fn(() => {
    throw options.keychainError;
  });
  const modules: Record<string, unknown> = {
    'node:child_process': { execFileSync },
    '../../src/services/fmClient': {
      FMClient: function ({ storage }: { storage: InMemorySecretStorage }) {
        return {
          ...client,
          createSession: () => client.createSession(storage),
          listLayouts: () => client.listLayouts(storage)
        };
      }
    },
    '../../src/services/secretStore': {
      SecretStore: function (storage: InMemorySecretStorage) {
        return {
          storage,
          setPassword: async (id: string, value: string) => {
            passwords(id, value);
            await storage.store('password', value);
          }
        };
      }
    },
    '../unit/mocks': { InMemorySecretStorage }
  };
  const delays: number[] = [];
  const timeout = vi.fn((ms: number) => AbortSignal.timeout(ms));
  const fetch = vi.fn((url: string, init?: RequestInit) => {
    if (url.endsWith('/productInfo')) {
      return {
        status: 200,
        json: async () => ({
          response: {
            productInfo: {
              name: options.productName ?? host.toUpperCase(),
              version: options.echoSecrets ? `echo ${supplied} tail` : undefined
            }
          },
          messages: [{ code: '0' }]
        })
      };
    }
    if (init?.method === 'DELETE') {
      const status = options.deleteStatus ?? 200;
      const code = options.deleteCode ?? '0';
      deletedBehindClient = status === 200 && code === '0';
      return { status, ok: status === 200, json: async () => ({ messages: [{ code }] }) };
    }
    if (url.endsWith('/_find')) {
      return {
        status: 200,
        json: async () => ({
          messages: [{ code: options.echoSecrets ? `echo ${tokenFor(1)} tail` : '401' }]
        })
      };
    }
    if (new Headers(init?.headers).get('Authorization') === `Bearer ${tokenFor(1)}`) {
      const statuses = options.oldTokenStatuses ?? [401];
      const status = statuses[Math.min(oldTokenProbes++, statuses.length - 1)];
      return { status, json: async () => ({ messages: [{ code: status === 401 ? '952' : '0' }] }) };
    }
    return {
      status: 401,
      json: async () => ({ messages: [{ code: options.echoSecrets ? tokenFor(3) : '952' }] })
    };
  });
  const finished = new Promise<number>((resolve) => {
    runInNewContext(script, {
      require: (name: string) => modules[name],
      exports: {},
      URL,
      AbortSignal: { timeout, any: AbortSignal.any.bind(AbortSignal) },
      Date: class extends Date {
        static now() {
          return now;
        }
      },
      setTimeout: (callback: () => void, delay: number) => {
        delays.push(delay);
        now += delay;
        queueMicrotask(callback);
      },
      process: {
        env: {
          FM_SERVER: `https://${host}`,
          FM_DATABASE: 'Test',
          FM_ACCOUNT: 'tester',
          FM_PASSWORD: 'test-password',
          ...env
        },
        version: process.version,
        exit: resolve
      },
      console: {
        log: (line: string) => output.push(line),
        error: (line: string) => output.push(line)
      },
      fetch
    });
  });
  return {
    finished,
    output,
    passwords,
    deleteSession,
    deleteRecord,
    listLayouts,
    fetch,
    delays,
    execFileSync,
    timeout,
    client
  };
}

it('hides the server address in every line, including a stopped run', async () => {
  const { finished, output } = runCheck(
    { FM_HIDE_SERVER: '1' },
    {
      layout: new Error(`Could not reach https://${host} with test-password`)
    }
  );
  expect(await finished).toBe(1);
  expect(output).toContainEqual(expect.stringContaining('name=<server>'));
  expect(output).toContainEqual(expect.stringContaining('STOPPED'));
  expect(output.join('\n')).not.toMatch(/qa\.example\.invalid|8443|test-password/i);
});

it('hides the whole host before redacting a password that occurs in the host', async () => {
  const { finished, output } = runCheck(
    { FM_HIDE_SERVER: '1', FM_PASSWORD: 'qa' },
    { productName: `https://${host}` }
  );
  expect(await finished).toBe(0);
  expect(output).toContainEqual(expect.stringContaining('Server: <server>'));
  expect(output).toContainEqual(expect.stringContaining('name=https://<server>'));
  expect(output.join('\n')).not.toMatch(/qa\.example\.invalid|8443/i);
});

it('redacts an echoed account name when it contains the password, even alongside a hidden host', async () => {
  const account = 'tester-qa';
  const { finished, output } = runCheck(
    { FM_HIDE_SERVER: '1', FM_ACCOUNT: account, FM_PASSWORD: 'qa' },
    {
      productName: `https://${host} for ${account}`
    }
  );
  expect(await finished).toBe(0);
  expect(output).toContainEqual(expect.stringContaining('Server: <server>'));
  expect(output).toContainEqual(expect.stringContaining('name=<hidden>'));
  expect(output.join('\n')).not.toMatch(/tester-qa|qa\.example\.invalid|8443/i);
});

it('skips a find with matches when records exist but the chosen field is empty', async () => {
  const { finished, output, client } = runCheck(
    { FM_TEXT_FIELD: ' Test Field ' },
    { layoutHasRecords: true, wildcardMatches: false }
  );
  expect(await finished).toBe(0);
  expect(output).toContain(
    '- note: a find with matches returns records: Skipped because the chosen text field is empty on the first page. Set FM_TEXT_FIELD to a field with a value and run the check again.'
  );
  expect(output.at(-1)).toMatch(/^\d+ passed, 0 failed, 2 skipped$/);
  expect(client.findRecords).toHaveBeenCalledWith(expect.anything(), ' Test Layout ', {
    query: [{ ' Test Field ': '*' }],
    limit: 5
  });
  expect(client.findRecords.mock.calls.some(([, , request]) => request.sort)).toBe(false);
  expect(output).toContain('- PASS: a find with no matches returns an empty list');
  expect(output).toContainEqual(expect.stringContaining('PASS: an omit-only find'));
});

it('fails an empty wildcard find when the first page has a text value', async () => {
  const { finished, output } = runCheck(
    { FM_TEXT_FIELD: ' Test Field ' },
    {
      layoutHasRecords: true,
      firstPageText: 'Sample',
      wildcardMatches: false
    }
  );
  expect(await finished).toBe(1);
  expect(output).toContain('- FAIL: a find with matches returns records (found=0)');
});

it('fails a find with matches when the layout has no records', async () => {
  const { finished, output } = runCheck({}, { wildcardMatches: false });
  expect(await finished).toBe(1);
  expect(output).toContain('- FAIL: a find with matches returns records (found=0)');
});

it('skips the failed sign-in only when FM_SKIP_BAD_PASSWORD is set to 1', async () => {
  const regular = runCheck({});
  expect(await regular.finished).toBe(0);
  expect(regular.passwords.mock.calls).toEqual([
    ['real', 'test-password'],
    ['real', 'test-password-wrong']
  ]);

  const skipped = runCheck({ FM_SKIP_BAD_PASSWORD: '1' });
  expect(await skipped.finished).toBe(0);
  expect(skipped.passwords.mock.calls).toEqual([['real', 'test-password']]);
  expect(skipped.output).toContainEqual(expect.stringMatching(/wrong password.*skipped/i));
});

it('stops after the supplied password is rejected without trying the probe password', async () => {
  const { finished, output, passwords, client, deleteSession } = runCheck(
    {},
    { rejectSuppliedPassword: true }
  );
  expect(await finished).toBe(1);
  expect(client.createSession).toHaveBeenCalledOnce();
  expect(passwords.mock.calls).toEqual([['real', 'test-password']]);
  expect(deleteSession).not.toHaveBeenCalled();
  expect(output).toContainEqual(expect.stringContaining('STOPPED: status=401 code=212'));
  expect(output).not.toContainEqual(expect.stringContaining('wrong password shape'));
});

it('reports the test marker once when cleanup fails and still signs out', async () => {
  const { finished, output, deleteSession } = runCheck(
    { FM_WRITE: '1' },
    {
      cleanup: new Error('Delete failed for private field value')
    }
  );
  expect(await finished).toBe(1);
  expect(output.filter((line) => line.includes(marker))).toEqual([
    expect.stringMatching(/FAIL.*Delete.*ZZ SureForge real-check \(safe to delete\).*by hand/i)
  ]);
  expect(output.join('\n')).not.toContain('private field value');
  expect(deleteSession).toHaveBeenCalledOnce();
});

it.each(['private field value', new Error('Record read failed')])(
  'leaves the record for manual cleanup when the read-back cannot confirm the marker (%s)',
  async (readBack) => {
    const { finished, output, deleteRecord, deleteSession, client } = runCheck(
      { FM_WRITE: '1' },
      { readBack }
    );
    expect(await finished).toBe(1);
    expect(deleteRecord).not.toHaveBeenCalled();
    expect(client.editRecord).not.toHaveBeenCalled();
    expect(deleteSession).toHaveBeenCalledOnce();
    expect(output).toContainEqual(
      expect.stringContaining(`Delete the test record with text starting with "${marker}" by hand.`)
    );
    expect(output.join('\n')).not.toContain('private field value');
  }
);

it.each([
  { sortedValues: ['a', 'é', 'z'], outcome: 'PASS' },
  { sortedValues: ['z', 'É'], outcome: 'PASS' },
  { sortedValues: ['Z', 'a'], outcome: 'note' }
])(
  'reports sorted results as $outcome without printing field values',
  async ({ sortedValues, outcome }) => {
    const { finished, output, client } = runCheck({}, { sortedValues });
    expect(await finished).toBe(0);
    expect(client.findRecords).toHaveBeenCalledWith(
      expect.anything(),
      ' Test Layout ',
      expect.objectContaining({
        sort: [{ fieldName: ' Test Field ', sortOrder: 'ascend' }]
      })
    );
    const row = output.find((line) => line.includes('sorted find'));
    expect(row).toBe(
      outcome === 'PASS'
        ? '- PASS: a sorted find comes back in order'
        : '- note: sorted find: The returned order differed from both comparisons.'
    );
  }
);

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

it('reports why it skipped the second page when there are fewer than three records', async () => {
  const { finished, output } = runCheck({}, { layoutHasRecords: true, firstPageText: 'Sample' });
  expect(await finished).toBe(0);
  expect(output).toContain(
    '- note: the second page holds different records: Skipped because the layout has fewer than three records. Use a layout with at least three records to check a second page.'
  );
  expect(output.at(-1)).toMatch(/^\d+ passed, 0 failed, 1 skipped$/);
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
  const { finished, output, fetch, delays } = runCheck(
    {},
    { oldTokenStatuses: [200, 200, 401, 200] }
  );
  expect(await finished).toBe(0);
  const probes = fetch.mock.calls.filter(
    ([url, init]) =>
      url.endsWith('/layouts') &&
      new Headers(init?.headers).get('Authorization') === `Bearer ${tokenFor(1)}`
  );
  expect(probes).toHaveLength(3);
  expect(delays).toHaveLength(2);
  expect(delays.reduce((sum, delay) => sum + delay, 0)).toBeLessThan(1500);
  expect(output).toContainEqual(expect.stringContaining('PASS: the replaced session was closed'));
});

it('sets a timeout and refuses redirects on every raw request', async () => {
  const { finished, fetch, timeout } = runCheck({});
  expect(await finished).toBe(0);
  expect(fetch.mock.calls).toHaveLength(5);
  for (const [, init] of fetch.mock.calls) {
    expect(init).toMatchObject({ redirect: 'manual', signal: expect.any(AbortSignal) });
  }
  expect(timeout.mock.calls.filter(([ms]) => ms === 20000)).toHaveLength(5);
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
  expect(fetch).toHaveBeenCalledWith(
    expect.stringContaining(`/sessions/${tokenFor(2)}`),
    expect.objectContaining({
      method: 'DELETE',
      headers: { Authorization: `Bearer ${tokenFor(2)}` }
    })
  );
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
  const { finished, output } = runCheck(
    {},
    {
      echoSecrets: true,
      renewal: Object.assign(new Error(`Renewal failed with ${tokenFor(2)}`), {
        kind: `echo ${tokenFor(2)} tail`
      })
    }
  );
  expect(await finished).toBe(1);
  const report = output.join('\n');
  expect(report).not.toContain('test-password');
  expect(report).not.toContain(tokenFor(1));
  expect(report).not.toContain(tokenFor(2));
  expect(report).not.toContain('echo <hidden>');
  expect(report).toContain('version=<hidden>');
  expect(report).toContain('FileMaker code <hidden>');
  expect(report).toContain('kind=<hidden>');
});

it.each([
  { password: 'test', safeMarker: marker },
  { password: 'a', safeMarker: '<hidden>' }
])(
  'keeps fixed wording intact when it contains the supplied password $password',
  async ({ password, safeMarker }) => {
    const { finished, output } = runCheck(
      { FM_PASSWORD: password, FM_WRITE: '1' },
      {
        echoSecrets: true,
        cleanup: new Error('Cannot delete record')
      }
    );
    expect(await finished).toBe(1);
    expect(output).toContain(
      '- PASS: a wrong password gives a readable error (status=401 code=<hidden> kind=-)'
    );
    expect(output).toContain(
      `- FAIL: deletes the record again (Delete the test record with text starting with "${safeMarker}" by hand.)`
    );
    expect(output).toContain('25 passed, 1 failed, 1 skipped');
  }
);

it('reports a Keychain failure without printing the command output or error', async () => {
  const { finished, output, execFileSync } = runCheck(
    { FM_PASSWORD: undefined, FM_KEYCHAIN_SERVICE: 'test' },
    {
      keychainError: new Error('Keychain failure containing test-password')
    }
  );
  expect(await finished).toBe(2);
  expect(execFileSync).toHaveBeenCalledWith(
    'security',
    expect.anything(),
    expect.objectContaining({
      stdio: ['ignore', 'pipe', 'pipe']
    })
  );
  expect(output).toEqual([expect.stringContaining('check that FM_KEYCHAIN_SERVICE')]);
});

it('reports an invalid server URL without printing the input', async () => {
  const { finished, output, fetch } = runCheck({
    FM_SERVER: 'invalid server URL containing test-password'
  });
  expect(await finished).toBe(2);
  expect(output).toEqual(['Set FM_SERVER to a valid server URL.']);
  expect(fetch).not.toHaveBeenCalled();
});
