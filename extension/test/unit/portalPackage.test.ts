import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';

import {
  hostedPackage,
  portalEnv,
  tarFiles,
  webAddress,
  zipFiles
} from '../../src/services/portalPackage';

const files = new Map([
  ['portal.meta.json', Buffer.from('{"version":"3"}')],
  ['runtime-next/app/[id]/page.tsx', Buffer.from('export default null;\n'.repeat(50))]
]);
const secrets = {
  dataApiUrl: 'https://fm.example.com/fmi/data/vLatest',
  database: 'Sales',
  username: 'web',
  password: 'fixture',
  staffPassword: 'staff fixture'
};

describe('webAddress', () => {
  it.each([
    ['portal.example.com', 'portal.example.com'],
    [' https://Portal.Example.com/ ', 'portal.example.com']
  ])('reads %j', (typed, expected) => expect(webAddress(typed)).toBe(expected));

  it.each([
    '',
    'localhost',
    '203.0.113.10',
    'http://portal.example.com',
    'portal.example.com/form',
    'portal.example.com:8443',
    'portal.example.com {\n respond hi\n}',
    '*.example.com',
    undefined
  ])('refuses %j', (typed) => expect(() => webAddress(typed)).toThrow(/web address/));
});

describe('portalEnv', () => {
  it('keeps characters that settings files treat specially', () => {
    const text = portalEnv({ ...secrets, password: `a'b $HOME #1 "q"` }).toString();
    expect(text).toContain(`FMWEB_DATA_PASSWORD='a\\'b $HOME #1 "q"'\n`);
    expect(text).toContain(`FMWEB_STAFF_ACCOUNTS='staff=staff fixture:edit'\n`);
    expect(text.trim().split('\n')).toHaveLength(5);
  });

  it.each(['line\nFMWEB_X=1', 'back\\slash', 'nul\u0000'])(
    'refuses %j without repeating it',
    (password) => {
      let message = '';
      try {
        portalEnv({ ...secrets, password });
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toMatch(/^The FileMaker password contains/);
      expect(message).not.toContain(password);
    }
  );
});

describe('hostedPackage', () => {
  const build = (address?: string) =>
    hostedPackage({
      files,
      version: '3',
      formIds: ['contact-form'],
      site: 'default',
      address
    });

  it('adds what a server needs and keeps the release as it is', () => {
    const built = build('portal.example.com');
    for (const [name, bytes] of files) expect(built.files.get(name)).toEqual(bytes);
    expect(built.files.get('Caddyfile')!.toString()).toMatch(/^portal\.example\.com \{$/m);
    const compose = built.files.get('compose.yaml')!.toString();
    expect(compose).toContain('- portal.env');
    // Only the web server publishes ports.
    expect(compose.match(/ports:/g)).toHaveLength(1);
    expect(compose).toContain('intake-state:/portal/.fmweb-intake-state');
    expect(built.files.get('START-HERE.md')!.toString()).toContain(
      'https://portal.example.com/intake/contact-form'
    );
  });

  it('names each version by what it holds, whatever its address', () => {
    const built = build('portal.example.com');
    expect(built.files.get('Caddyfile')!.toString()).toContain(
      `header /api/health x-portal-release ${built.id}`
    );
    expect(build('other.example.com').id).toBe(built.id);
    expect(
      hostedPackage({
        files: new Map([...files, ['extra', Buffer.from('x')]]),
        version: '3',
        formIds: [],
        site: 'default'
      }).id
    ).not.toBe(built.id);
  });

  it('tells the same version on two servers apart, and stays the same when tried again', () => {
    const on = (destination: string) =>
      hostedPackage({
        files,
        version: '3',
        formIds: ['contact-form'],
        site: 'default',
        address: 'portal.example.com',
        destination
      });
    expect(on('a').id).not.toBe(on('b').id);
    expect(on('a').tag).not.toBe(on('b').tag);
    expect(on('a')).toMatchObject({ id: on('a').id, tag: on('a').tag });
  });

  it('signs in to FileMaker only over HTTPS', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'fmweb-check-'));
    try {
      const file = path.join(dir, 'check.mjs');
      const { files: release } = hostedPackage({
        files,
        version: '3',
        formIds: ['contact-form'],
        site: 'default'
      });
      writeFileSync(file, release.get('check-filemaker.mjs')!);
      const env = { FMWEB_DATA_API_URL: 'http://fm.example.com/fmi/data/vLatest' };
      expect(execFileSync(process.execPath, [file], { env }).toString()).toBe(
        'filemaker=insecure\n'
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('names a release by its version and contents', () => {
    const first = build('portal.example.com').tag;
    expect(first).toMatch(/^3-[a-f0-9]{12}$/);
    expect(build('portal.example.com').tag).toBe(first);
    expect(build('other.example.com').tag).not.toBe(first);
  });
});

describe('archives', () => {
  it('writes a tar the system tar can read, with long names', () => {
    const folder = mkdtempSync(path.join(tmpdir(), 'fm-tar-'));
    try {
      const long = new Map([...files, [`${'folder/'.repeat(20)}file.txt`, Buffer.from('deep')]]);
      const archive = path.join(folder, 'a.tar');
      writeFileSync(archive, tarFiles(long));
      execFileSync('tar', ['-xf', archive, '-C', folder]);
      for (const [name, bytes] of long)
        expect(readFileSync(path.join(folder, name)).equals(bytes)).toBe(true);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it('dates every file, because Docker reuses an old file with the same size and date', () => {
    const when = new Date(2026, 11, 23, 14, 30, 8);
    const zip = zipFiles(files, 'portal-3', when);
    expect(zip.readUInt16LE(10)).toBe((14 << 11) | (30 << 5) | 4);
    expect(zip.readUInt16LE(12)).toBe((46 << 9) | (12 << 5) | 23);
    expect(parseInt(tarFiles(files, when).toString('ascii', 136, 147), 8)).toBe(
      when.getTime() / 1000
    );
  });

  it('writes a ZIP whose entries sit in one folder', () => {
    const zip = zipFiles(files, 'portal-3');
    const found = new Map<string, Buffer>();
    for (let at = 0; zip.readUInt32LE(at) === 0x04034b50;) {
      const size = zip.readUInt32LE(at + 18);
      const nameLength = zip.readUInt16LE(at + 26);
      const start = at + 30 + nameLength + zip.readUInt16LE(at + 28);
      const data = zip.subarray(start, start + size);
      found.set(
        zip.toString('utf8', at + 30, at + 30 + nameLength),
        zip.readUInt16LE(at + 8) === 8 ? inflateRawSync(data) : data
      );
      at = start + size;
    }
    expect([...found.keys()].sort()).toEqual([...files.keys()].map((n) => `portal-3/${n}`).sort());
    for (const [name, bytes] of files)
      expect(found.get(`portal-3/${name}`)!.equals(bytes)).toBe(true);
  });
});
