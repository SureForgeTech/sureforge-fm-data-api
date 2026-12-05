import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

import { transformSync } from 'esbuild';
import { expect, it, vi } from 'vitest';

const script = transformSync(
  readFileSync(new URL('../real-server/real-check.mjs', import.meta.url), 'utf8'),
  { format: 'cjs' }
).code;
const host = 'qa.example.invalid:8443';
const marker = 'ZZ SureForge real-check (safe to delete)';

function runCheck(env: Record<string, string>, failures: { layout?: Error; cleanup?: Error } = {}) {
  const output: string[] = [];
  const passwords = vi.fn<(profileId: string, password: string) => void>();
  const deleteSession = vi.fn();
  const deleteRecord = vi.fn(() => {
    if (failures.cleanup) throw failures.cleanup;
  });
  const missing = Object.assign(new Error('Record missing'), { code: '101' });
  let token = 0;
  const client = {
    createSession() {
      if (passwords.mock.lastCall?.[1] === 'test-password-wrong') {
        throw Object.assign(new Error('Wrong password'), { code: '212', status: 401 });
      }
      return String(++token).padStart(24, '0');
    },
    deleteSession,
    listLayouts() {
      if (failures.layout) throw failures.layout;
      return [' Test Layout '];
    },
    listScripts: () => [],
    getLayoutMetadata(_profile: unknown, layout: string) {
      if (layout !== ' Test Layout ') throw new Error('Layout missing');
      return { fieldMetaData: [{ name: ' Test Field ', result: 'text', type: 'normal' }] };
    },
    listRecords: () => ({ data: [], dataInfo: { totalRecordCount: 0 } }),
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
  const modules: Record<string, unknown> = {
    'node:child_process': {},
    '../../src/services/fmClient': { FMClient: function () { return client; } },
    '../../src/services/secretStore': { SecretStore: function () { return { setPassword: passwords }; } },
    '../unit/mocks': { InMemorySecretStorage: class {} }
  };
  const finished = new Promise<number>((resolve) => {
    runInNewContext(script, {
      require: (name: string) => modules[name],
      exports: {},
      URL,
      setTimeout: queueMicrotask,
      process: {
        env: { FM_SERVER: `https://${host}`, FM_DATABASE: 'Test', FM_ACCOUNT: 'tester', FM_PASSWORD: 'test-password', ...env },
        version: process.version,
        exit: resolve
      },
      console: { log: (line: string) => output.push(line), error: (line: string) => output.push(line) },
      fetch: (url: string) => url.endsWith('/productInfo')
        ? { status: 200, json: async () => ({ response: { productInfo: { name: host.toUpperCase() } }, messages: [{ code: '0' }] }) }
        : { status: 401, json: async () => ({ messages: [{ code: '952' }] }) }
    });
  });
  return { finished, output, passwords, deleteSession };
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
