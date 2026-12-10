import { mkdir, mkdtemp, rm, symlink, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { describe, expect, it } from 'vitest';

import {
  ADK_MAX_BYTES,
  hasAdkProject,
  parseAdkProject,
  readAdkProject
} from '../../src/services/adkProject';

const parse = (project: unknown) => parseAdkProject(Buffer.from(JSON.stringify(project)));
const project = (files: unknown) => ({ version: 1, files, apps: {} });

describe('adk.json', () => {
  it('reads hosted names literally after percent decoding and drops the fmnet port', () => {
    expect(
      parse(
        project({
          ' Contacts ': {
            target: 'FMNET://FM.Example.test:5003/%20Contacts%202026%20%2520%20',
            username: ' File User ',
            password: 'unused'
          },
          IPv6: { target: 'fmnet://[2001:db8::1]:5003/People' },
          Dots: { target: 'fmnet://fm.example.test/..' }
        })
      )
    ).toEqual([
      {
        key: ' Contacts ',
        kind: 'hosted',
        host: 'fm.example.test',
        writtenHost: 'FM.Example.test',
        database: ' Contacts 2026 %20 ',
        username: ' File User '
      },
      { key: 'IPv6', kind: 'hosted', host: '[2001:db8::1]', database: 'People' },
      { key: 'Dots', kind: 'hosted', host: 'fm.example.test', database: '..' }
    ]);
  });

  it.each([
    ['аpple.com', 'xn--pple-43d.com'],
    ['2130706433', '127.0.0.1'],
    ['[2001:0DB8:0:0::1]', '[2001:db8::1]']
  ])('returns the canonical host for %s', (writtenHost, host) => {
    expect(parse(project({ A: { target: `fmnet://${writtenHost}/DB` } }))).toEqual([
      { key: 'A', kind: 'hosted', host, writtenHost, database: 'DB' }
    ]);
  });

  it('keeps literal percent signs alongside escaped characters', () => {
    expect(parse(project({ A: { target: 'fmnet://host/100%%20%GG%20%252F%' } }))).toEqual([
      { key: 'A', kind: 'hosted', host: 'host', database: '100% %GG %2F%' }
    ]);
  });

  it.each([
    ['fmnet://host/Name.fmp12', 'Name'],
    ['fmnet://host/%20Name%20.fmp12.FmP12', ' Name .fmp12'],
    ['fmnet://host/Name.fmp12%20', 'Name.fmp12 '],
    ['fmnet:/host/Name', 'Name'],
    ['fmnet:/host:5003/%20Name%20.FMP12', ' Name ']
  ])('reads %s as the exact database name %j', (target, database) => {
    expect(parse(project({ A: { target } }))).toEqual([
      { key: 'A', kind: 'hosted', host: 'host', database }
    ]);
  });

  it.each([' می\u200Cخواهم ', ' 👨\u200D👩\u200D👧\u200D👦 '])(
    'preserves names with joiners and spaces: %s',
    (name) => {
      expect(
        parse(
          project({
            [name]: { target: `fmnet://host/${encodeURIComponent(name)}`, username: name },
            Local: { target: `/somewhere/${name}.fmp12` }
          })
        )
      ).toEqual([
        { key: name, kind: 'hosted', host: 'host', database: name, username: name },
        { key: 'Local', kind: 'local', database: name }
      ]);
    }
  );

  it.each([
    '\u202a',
    '\u202b',
    '\u202c',
    '\u202d',
    '\u202e',
    '\u2066',
    '\u2067',
    '\u2068',
    '\u2069',
    '\u200e',
    '\u200f',
    '\u061c',
    '\u200b',
    '\u2060',
    '\u2061',
    '\u2062',
    '\u2063',
    '\u2064',
    '\uFEFF',
    '\u{E0001}',
    '\u0000',
    '\u0085',
    '\u2028',
    '\u2029',
    '\u115f',
    '\u1160',
    '\u3164',
    '\uffa0'
  ])(
    'rejects hidden or control character case %# in keys, database names and usernames',
    (character) => {
      expect(
        parse(
          project({
            [`File${character}`]: { target: 'ok.fmp12' },
            Hosted: { target: `fmnet://host/DB${encodeURIComponent(character)}.fmp12` },
            Local: { target: `DB${character}.fmp12` },
            User: { target: 'ok.fmp12', username: `reader${character}` },
            Good: { target: 'ok.fmp12' }
          })
        )
      ).toEqual([{ key: 'Good', kind: 'local', database: 'ok' }]);
    }
  );

  it('accepts a project without apps', () => {
    expect(parse({ version: 1, files: { A: { target: 'a.fmp12' } } })).toEqual([
      { key: 'A', kind: 'local', database: 'a' }
    ]);
  });

  it('extracts local names from relative, POSIX and Windows paths without opening the targets', () => {
    expect(
      parse(
        project({
          Relative: { target: '../never-open/ Sales .fmp12', username: 42 },
          Absolute: { target: '/nonexistent/Sales%20Archive.FMP12' },
          Windows: { target: 'C:\\nonexistent\\People.fmp12', username: 'reader' }
        })
      )
    ).toEqual([
      { key: 'Relative', kind: 'local', database: ' Sales ' },
      { key: 'Absolute', kind: 'local', database: 'Sales%20Archive' },
      { key: 'Windows', kind: 'local', database: 'People', username: 'reader' }
    ]);
  });

  it.each([2, '1', null])('refuses version %s', (version) => {
    expect(parse({ version, files: { A: { target: 'a.fmp12' } }, apps: {} })).toEqual([]);
  });

  it.each([
    null,
    [],
    {},
    { version: 1, apps: {} },
    { version: 1, files: [], apps: {} },
    { version: 1, files: { A: { target: 'a.fmp12' } }, apps: [] },
    project({ A: 'a.fmp12', B: null, C: [], D: { target: 123 } })
  ])('refuses wrong shapes %#', (value) => {
    expect(parse(value)).toEqual([]);
  });

  it('rejects malformed JSON, invalid UTF-8 and input beyond 256 KiB', () => {
    expect(parseAdkProject(Buffer.from('{'))).toEqual([]);
    expect(parseAdkProject(Buffer.from([255]))).toEqual([]);
    const valid = Buffer.from(JSON.stringify(project({ A: { target: 'a.fmp12' } })));
    expect(
      parseAdkProject(Buffer.concat([valid, Buffer.alloc(ADK_MAX_BYTES - valid.length, ' ')]))
    ).toHaveLength(1);
    expect(
      parseAdkProject(Buffer.concat([valid, Buffer.alloc(ADK_MAX_BYTES - valid.length + 1, ' ')]))
    ).toEqual([]);
  });

  it('accepts up to 50 file entries', () => {
    const files = Object.fromEntries(
      Array.from({ length: 50 }, (_, index) => [`File ${index}`, { target: 'a.fmp12' }])
    );
    expect(parse(project(files))).toHaveLength(50);
    expect(parse(project({ ...files, Extra: { target: 'a.fmp12' } }))).toEqual([]);
  });

  it('handles __proto__ and other prototype keys without merging project objects', () => {
    const raw =
      '{"version":1,"files":{"__proto__":{"target":"a.fmp12","polluted":true},"constructor":{"target":"b.fmp12"},"prototype":{"target":"c.fmp12"},"A":{"target":"ok.fmp12","__proto__":{"username":"fake"}},"B":{"__proto__":{"target":"no.fmp12"}}},"apps":{}}';
    expect(parseAdkProject(Buffer.from(raw))).toEqual([
      { key: 'A', kind: 'local', database: 'ok' }
    ]);
    expect(Object.prototype).not.toHaveProperty('polluted');
  });

  it.each([
    'fmnet://host/%00a',
    'fmnet://host/%C2%85a',
    'fmnet://host/%E2%80%A8a',
    'fmnet://host/%FF',
    'fmnet://host/one%2Ftwo',
    'fmnet://host/one%5ctwo',
    'fmnet://host/a\nb',
    'fmnet://host/one/two',
    'fmnet://host/db?other',
    'fmnet://host/db#other',
    'fmnet://user@host/db',
    'fmnet://[invalid]/db',
    'fmnet://host:65536/db',
    'fmnet://host:0/db',
    'fmnet://host:abc/db',
    'fmnet://host/',
    'fmnet:///host/DB',
    'fmnet://host/.fmp12',
    'fmnet:local.fmp12',
    'https://example.test/local.fmp12',
    `fmnet://host/${'a'.repeat(256)}`,
    `fmnet://${'a.'.repeat(127)}b/db`,
    'local.txt',
    '.fmp12'
  ])('rejects invalid targets %#', (target) => {
    expect(parse(project({ A: { target } }))).toEqual([]);
  });

  it('rejects overlong names and control characters in keys and usernames', () => {
    expect(
      parse(
        project({
          'Bad\u0000Key': { target: 'ok.fmp12' },
          ['a'.repeat(256)]: { target: 'ok.fmp12' },
          'Bad user': { target: 'ok.fmp12', username: 'user\tname' },
          'Long user': { target: 'ok.fmp12', username: 'a'.repeat(256) },
          'Good user': { target: 'ok.fmp12', username: '' }
        })
      )
    ).toEqual([{ key: 'Good user', kind: 'local', database: 'ok', username: '' }]);
  });

  it('reads only regular root files and never scans nested folders', async () => {
    const root = await mkdtemp(join(tmpdir(), 'fm-adk-read-'));
    try {
      await mkdir(join(root, 'nested'));
      const valid = JSON.stringify(project({ A: { target: 'missing.fmp12' } }));
      await writeFile(join(root, 'nested', 'adk.json'), valid);
      expect(await hasAdkProject(root)).toBe(false);
      expect(await readAdkProject(root)).toBeUndefined();
      await writeFile(join(root, 'adk.json'), Buffer.alloc(ADK_MAX_BYTES + 1, ' '));
      expect(await hasAdkProject(root)).toBe(true);
      expect(await readAdkProject(root)).toEqual({ files: [], issues: [] });
      await writeFile(join(root, 'adk.json'), valid);
      expect((await readAdkProject(root))?.files).toEqual([
        { key: 'A', kind: 'local', database: 'missing' }
      ]);
      if (process.platform !== 'win32') {
        await rm(join(root, 'adk.json'));
        await symlink(join(root, 'nested', 'adk.json'), join(root, 'adk.json'));
        expect(await hasAdkProject(root)).toBe(false);
        expect(await readAdkProject(root)).toEqual({
          files: [],
          issues: ['Use a regular adk.json file at the workspace folder root.']
        });
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
