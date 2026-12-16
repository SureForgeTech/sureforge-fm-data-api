// The hosted grid against the repository's own mock FileMaker server over real HTTP: the
// generated route signs in, lists the mock's records, writes exactly the selected cell and
// refuses a version that went stale - the whole path, with no adapter stubbed.
import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { contactsStaffGridExample } from '@fmweb/shared';
import { POST } from '../app/api/staff/[id]/route';
import { dataApiConfig, dataApiGetRecord } from './filemaker-data-api';
import { previewIntakes } from './intake-registry';
import { clearStaffSignInFailures, issueStaffSession, staffSessionCookie } from './staff-session';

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

const session = 's'.repeat(64);
const secret = 'k'.repeat(64);
const context = { params: Promise.resolve({ id: 'contacts' }) };
const cookie = (): string =>
  `fmweb_preview=${session}; ${staffSessionCookie(issueStaffSession({ name: 'staff', secret, role: 'edit' })).split(';')[0]}`;

function request(body: unknown, headers: Record<string, string> = {}): NextRequest {
  return new NextRequest('http://127.0.0.1:3000/api/staff/contacts', {
    method: 'POST',
    headers: { host: '127.0.0.1:3000', origin: 'http://127.0.0.1:3000', cookie: cookie(), 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body)
  });
}

let mock: ChildProcess | undefined;
let baseUrl = '';
beforeEach(async () => {
  vi.stubEnv('FMWEB_PREVIEW_SESSION', session);
  vi.stubEnv('FMWEB_STAFF_SECRET', secret);
  vi.spyOn(previewIntakes, 'load').mockResolvedValue(contactsStaffGridExample());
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
  vi.stubEnv('FMWEB_DATA_API_URL', `${baseUrl}/fmi/data/vLatest`);
  vi.stubEnv('FMWEB_DATA_DATABASE', 'Sales');
  vi.stubEnv('FMWEB_DATA_USERNAME', 'tester');
  vi.stubEnv('FMWEB_DATA_PASSWORD', 'testpass1');
}, 30000);
afterEach(() => {
  mock?.kill();
  mock = undefined;
  clearStaffSignInFailures();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe.skipIf(!mockServer)('the staff grid against the mock FileMaker server', () => {
  it('writes exactly the selected cell, and refuses a version that went stale', async () => {
    const signedIn = await POST(request({ action: 'signIn', password: secret }), context);
    expect(signedIn.status).toBe(200);
    expect(await signedIn.json()).toMatchObject({
      grid: { columns: ['FirstName', 'Amount', 'Display Name'] },
      canEdit: true
    });

    const listed = await POST(request({ action: 'list' }), context);
    expect(listed.status).toBe(200);
    const body = await listed.json() as { records: Array<{ recordId: string; modId?: string; values: Record<string, string> }> };
    const target = body.records.find((record) => record.values.FirstName);
    expect(target, 'the mock returned no record with a name').toBeTruthy();
    expect(body.records.length).toBeGreaterThan(25);

    const config = dataApiConfig()!;
    const before = await dataApiGetRecord(config, 'Contacts', target!.recordId);
    expect(before).toBeTruthy();

    // One cell, one field: the record's id and the version it was listed at.
    const edited = await POST(request({
      action: 'editCell', recordId: target!.recordId, modId: target!.modId, fieldId: 'name', value: 'Grid Written'
    }), context);
    expect(edited.status).toBe(200);
    expect(await edited.json()).toMatchObject({ status: 'ok' });

    const after = await dataApiGetRecord(config, 'Contacts', target!.recordId);
    expect(after).toBeTruthy();
    // Exactly one field of the record changed - nothing else on the row was written.
    const keys = new Set([...Object.keys(before!.fieldData), ...Object.keys(after!.fieldData)]);
    expect([...keys].filter((key) => before!.fieldData[key] !== after!.fieldData[key])).toEqual(['FirstName']);
    expect(after!.fieldData.FirstName).toBe('Grid Written');
    expect(after!.modId).not.toBe(before!.modId);

    // The version the cell was read at is gone: the write is refused, the record untouched.
    const stale = await POST(request({
      action: 'editCell', recordId: target!.recordId, modId: before!.modId, fieldId: 'name', value: 'Written Again'
    }), context);
    expect(stale.status).toBe(409);
    expect((await dataApiGetRecord(config, 'Contacts', target!.recordId))!.fieldData.FirstName).toBe('Grid Written');

    // A column the author did not select is refused before any request reaches FileMaker.
    const refused = await POST(request({
      action: 'editCell', recordId: target!.recordId, modId: after!.modId, fieldId: 'status', value: 'Closed'
    }), context);
    expect(refused.status).toBe(403);
    expect((await dataApiGetRecord(config, 'Contacts', target!.recordId))!.fieldData.Status)
      .toBe(before!.fieldData.Status);

    // And a value the field's own rules refuse never leaves the route.
    const invalid = await POST(request({
      action: 'editCell', recordId: target!.recordId, modId: after!.modId, fieldId: 'score', value: '2.5'
    }), context);
    expect(invalid.status).toBe(422);
    expect((await dataApiGetRecord(config, 'Contacts', target!.recordId))!.fieldData.Amount)
      .toBe(before!.fieldData.Amount);
  }, 30000);
});
