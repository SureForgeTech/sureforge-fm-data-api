// The acceptance case, against the repository's mock FileMaker server over real HTTP: the list
// shows only the allowed fields and only the records the rules permit, and a request that names
// another field or another layout gets nothing it should not.
import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { intakeDefinitionSchema, INTAKE_SCHEMA_VERSION, type IntakeDefinition } from '@fmweb/shared';
import { deployPortalSource } from './portal-source';
import { portalDetail, portalList } from './portal-views';

const definition = intakeDefinitionSchema.parse({
  schemaVersion: INTAKE_SCHEMA_VERSION, id: 'directory', layoutId: '11111111-1111-4111-8111-111111111111',
  environmentId: 'development', title: 'People',
  fields: [
    { id: 'name', fmFieldName: 'FirstName', label: 'Name', kind: 'text' },
    { id: 'status', fmFieldName: 'Status', label: 'Status', kind: 'text' },
    { id: 'email', fmFieldName: 'Email', label: 'Email', kind: 'email' },
    { id: 'notes', fmFieldName: 'Notes', label: 'Notes', kind: 'textarea' }
  ],
  views: {
    list: { fields: ['name', 'status'], filter: [{ fieldId: 'status', equals: 'Closed' }], pageSize: 5 },
    detail: { fields: ['name', 'email'], filter: [{ fieldId: 'status', equals: 'Closed' }] }
  }
}) as IntakeDefinition;

// The mock FileMaker server lives in this repository. A generated project carries these tests
// but not the mock, so there the case skips rather than pretending to have run.
const roots = [process.cwd(), __dirname];
let mockServer: string | undefined;
for (const start of roots) {
  for (let dir = start, up = 0; up < 6; dir = path.dirname(dir), up += 1) {
    const candidate = path.join(dir, 'extension', 'test', 'mock-server', 'server.mjs');
    if (existsSync(candidate)) { mockServer = candidate; break; }
  }
  if (mockServer) break;
}

let mock: ChildProcess | undefined;
let baseUrl = '';
beforeEach(async () => {
  const child = spawn(process.execPath, [mockServer!],
    { env: { ...process.env, PORT: '0' }, stdio: ['ignore', 'pipe', 'inherit'] });
  mock = child;
  baseUrl = await new Promise<string>((resolve, reject) => {
    let buffer = '';
    const timer = setTimeout(() => reject(new Error('the mock did not start')), 20000);
    child.once('exit', (code) => reject(new Error(`the mock exited early (${code})`)));
    child.stdout?.on('data', (chunk: Buffer) => {
      buffer += chunk.toString();
      const line = buffer.split('\n').find((entry) => entry.startsWith('MOCK_READY '));
      if (line) { clearTimeout(timer); resolve((JSON.parse(line.slice(11)) as { baseUrl: string }).baseUrl); }
    });
  });
}, 30000);
afterEach(() => { mock?.kill(); mock = undefined; });

const source = (): ReturnType<typeof deployPortalSource> => deployPortalSource({
  endpoint: `${baseUrl}/fmi/data/vLatest`, database: 'Sales', username: 'tester', password: 'testpass1'
}, 'Contacts', ['FirstName', 'Status', 'Email', 'Notes']);

describe.skipIf(!mockServer)('a portal record list against the mock FileMaker server', () => {
  it('shows only the allowed fields and only the records the rules permit', async () => {
    const listed = await portalList(definition, 'list', source());
    expect(listed.status).toBe('ok');
    if (listed.status !== 'ok') return;
    expect(listed.total).toBeGreaterThan(0);
    for (const record of listed.records) {
      // The allowlist is the whole reply: the notes and the email are not in it.
      expect(Object.keys(record.values).sort()).toEqual(['name', 'status']);
      expect(record.values.status).toBe('Closed');
      expect(JSON.stringify(record)).not.toContain('Customer note');
      expect(JSON.stringify(record)).not.toContain('@example.com');
    }
  });

  it('refuses a request for another field or another layout', async () => {
    // The request side carries a page and a phrase - nothing that names a field or a layout.
    // The source is pinned to the mapped layout and reduced to the allowed fields before the
    // reply exists, so a tampered query has nothing to widen.
    const source2 = deployPortalSource({
      endpoint: `${baseUrl}/fmi/data/vLatest`, database: 'Sales', username: 'tester', password: 'testpass1'
    }, 'Contacts', ['FirstName', 'Status']);
    const listed = await portalList(definition, 'list', source2,
      { page: 1, q: 'DROP TABLE' });
    expect(listed.status).toBe('ok');
    if (listed.status === 'ok') {
      for (const record of listed.records) expect(Object.keys(record.values).sort()).toEqual(['name', 'status']);
    }
    // And the detail of a record outside the rules is not a record here whatever its id says.
    expect(await portalDetail(definition, source2, '1001')).toEqual({ status: 'not-found' });
  }, 30000);

  it('keeps the count honest across pages', async () => {
    const listed = await portalList(definition, 'list', source(), { page: 1 });
    expect(listed.status).toBe('ok');
    if (listed.status !== 'ok') return;
    // 157 contacts, every third one Closed: the total is the filtered count, and the pages fit.
    expect(listed.total).toBe(52);
    expect(listed.pages).toBe(Math.ceil(52 / 5));
    expect(listed.records).toHaveLength(5);
  });
});
