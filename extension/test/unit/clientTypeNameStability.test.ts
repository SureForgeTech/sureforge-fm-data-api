import { mkdtemp, readFile, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { TypeGenService } from '../../src/services/typeGenService';
import type { ConnectionProfile } from '../../src/types/fm';

const profile: ConnectionProfile = {
  id: 'profile-a',
  name: 'Dev',
  authMode: 'direct',
  serverUrl: 'https://filemaker.example.test',
  database: 'SalesDB',
  username: 'admin'
};

const roots: string[] = [];

afterEach(async () => {
  while (roots.length) {
    const root = roots.pop();
    if (root) await rm(root, { recursive: true, force: true });
  }
});

function createService(): TypeGenService {
  const fields = [{ name: 'Name', type: 'normal', result: 'text' }];
  return new TypeGenService(
    {
      isOfflineModeEnabled: () => false,
      getLayoutSchema: vi.fn().mockResolvedValue({
        supported: true,
        fromCache: false,
        fields,
        metadata: { fieldMetaData: fields }
      })
    } as never,
    {} as never,
    { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }
  );
}

/** The type prefix the generated types file gave each layout. */
function typeSuffixes(types: string): Map<string, string> {
  const map = new Map<string, string>();
  const block = /export interface LayoutRecordMap \{([\s\S]*?)\n\}/.exec(types);
  expect(block, 'the generated types file has a LayoutRecordMap').not.toBeNull();
  for (const match of (block![1] as string).matchAll(/"((?:[^"\\]|\\.)*)": (\w+)Record;/g)) {
    map.set(JSON.parse(`"${match[1] as string}"`) as string, match[2] as string);
  }
  return map;
}

/** The find methods of the generated client, in the order they were written. */
function findMethodSuffixes(client: string): string[] {
  return [
    ...client.matchAll(
      /public async find(\w+)\(request: \w+FindRequest\): Promise<\w+Record\[\]>;/g
    )
  ].map((match) => match[1] as string);
}

/** The find method whose request names this layout, and nothing else. */
function findSuffixTargeting(client: string, layout: string): string | undefined {
  const matches = [
    ...client.matchAll(
      /public async find(\w+)\(request: \w+FindRequest\): Promise<\w+Record\[\]>;/g
    )
  ];
  for (let index = 0; index < matches.length; index += 1) {
    const start = matches[index]!.index;
    const end = index + 1 < matches.length ? matches[index + 1]!.index : client.length;
    const segment = client.slice(start, end);
    if (segment.includes(`encodeURIComponent(${JSON.stringify(layout)})`)) {
      return matches[index]![1] as string;
    }
  }
  return undefined;
}

describe('generated client type names', () => {
  it('gives a layout the same type name however the layouts were picked', async () => {
    const root = await mkdtemp(join(tmpdir(), 'fm-client-name-'));
    roots.push(root);

    const first = await createService().generateTypeScriptClient(
      profile,
      ['Sales', 'sales'],
      join(root, 'first')
    );
    const second = await createService().generateTypeScriptClient(
      profile,
      ['sales', 'Sales'],
      join(root, 'second')
    );

    const firstSuffixes = typeSuffixes(await readFile(first.typesPath, 'utf8'));
    const secondSuffixes = typeSuffixes(await readFile(second.typesPath, 'utf8'));

    expect(firstSuffixes.get('Sales')).toBeDefined();
    expect(firstSuffixes.get('sales')).toBeDefined();
    expect(secondSuffixes.get('Sales')).toBe(firstSuffixes.get('Sales'));
    expect(secondSuffixes.get('sales')).toBe(firstSuffixes.get('sales'));
  });

  it('keeps the find method pointed at the same layout after the tick order changes', async () => {
    const root = await mkdtemp(join(tmpdir(), 'fm-client-method-'));
    roots.push(root);

    const first = await createService().generateTypeScriptClient(
      profile,
      ['Sales', 'sales'],
      join(root, 'first')
    );
    const second = await createService().generateTypeScriptClient(
      profile,
      ['sales', 'Sales'],
      join(root, 'second')
    );

    const firstClient = await readFile(first.clientPath, 'utf8');
    const secondClient = await readFile(second.clientPath, 'utf8');

    // The layout named "Sales" keeps the same method name, and that method still asks for
    // the "Sales" layout after the tick order changed.
    expect(findSuffixTargeting(secondClient, 'Sales')).toBe(
      findSuffixTargeting(firstClient, 'Sales')
    );
    expect(findSuffixTargeting(secondClient, 'Sales')).toBe(
      typeSuffixes(await readFile(second.typesPath, 'utf8')).get('Sales')
    );
    expect(findMethodSuffixes(secondClient)).toHaveLength(2);
  });
});
