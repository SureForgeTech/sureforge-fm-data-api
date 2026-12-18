// The hosted staff dashboard against the repository's own mock FileMaker server over real HTTP:
// the generated route signs in, pages the mock's Contacts layout, aggregates on the server and
// returns only figures - the whole path with VS Code closed and no adapter stubbed.
import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { contactsStaffGridExample, summarizeStaffDashboard, type StaffDashboardRow } from '@fmweb/shared';
import { POST } from '../app/api/staff/[id]/route';
import { dataApiConfig, dataApiListRecords } from './filemaker-data-api';
import { previewIntakes } from './intake-registry';
import { clearStaffSignInFailures, issueStaffSession, staffSessionCookie } from './staff-session';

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

function request(body: unknown, withStaff = true): NextRequest {
  return new NextRequest('http://127.0.0.1:3000/api/staff/contacts', {
    method: 'POST',
    headers: {
      host: '127.0.0.1:3000',
      origin: 'http://127.0.0.1:3000',
      cookie: withStaff ? cookie() : `fmweb_preview=${session}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify(body)
  });
}

let mock: ChildProcess | undefined;
let baseUrl = '';
beforeEach(async () => {
  vi.stubEnv('FMWEB_PREVIEW_SESSION', session);
  vi.stubEnv('FMWEB_STAFF_SECRET', secret);
  vi.spyOn(previewIntakes, 'load').mockResolvedValue(contactsStaffGridExample());
  const child = spawn(process.execPath, [mockServer!], {
    env: { ...process.env, PORT: '0' },
    stdio: ['ignore', 'pipe', 'inherit']
  });
  mock = child;
  baseUrl = await new Promise<string>((resolve, reject) => {
    let buffer = '';
    const timer = setTimeout(() => reject(new Error('the mock did not start')), 20000);
    child.once('exit', (code) => reject(new Error(`the mock exited early (${code})`)));
    child.stdout?.on('data', (chunk: Buffer) => {
      buffer += chunk.toString();
      const line = buffer.split('\n').find((entry) => entry.startsWith('MOCK_READY '));
      if (line) {
        clearTimeout(timer);
        resolve((JSON.parse(line.slice(11)) as { baseUrl: string }).baseUrl);
      }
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

describe.skipIf(!mockServer)('the staff dashboard against the mock FileMaker server', () => {
  it('returns the exact count, sum and groups for every Contacts record, filtered or not', async () => {
    const signedOut = await POST(request({ action: 'dashboard' }, false), context);
    expect(signedOut.status).toBe(401);

    const signedIn = await POST(request({ action: 'signIn', password: secret }), context);
    expect(signedIn.status).toBe(200);
    expect(await signedIn.json()).toMatchObject({
      dashboard: { sumFieldId: 'score', groupFieldId: 'status', filterFieldId: 'status' }
    });

    // Ground truth read straight from the mock's dataset, independent of the dashboard code.
    const config = dataApiConfig()!;
    const listed = await dataApiListRecords(config, 'Contacts', 500);
    expect(listed.foundCount).toBeGreaterThan(100);
    const truth: StaffDashboardRow[] = listed.records.map((record) => ({
      recordId: record.recordId,
      values: Object.fromEntries(['Amount', 'Status'].map((name) => [
        name,
        typeof record.fieldData[name] === 'number' ? String(record.fieldData[name]) : String(record.fieldData[name] ?? '')
      ]))
    }));
    const expectedAll = summarizeStaffDashboard(truth, { sumField: 'Amount', groupField: 'Status' });

    const all = await POST(request({ action: 'dashboard' }), context);
    expect(all.status).toBe(200);
    const allBody = await all.json();
    expect(allBody).toEqual({ status: 'ok', summary: expectedAll });
    expect(allBody).not.toHaveProperty('records');

    const expectedOpen = summarizeStaffDashboard(truth, {
      sumField: 'Amount',
      groupField: 'Status',
      filter: { field: 'Status', equals: 'Open' }
    });
    const open = await POST(request({ action: 'dashboard', filter: 'Open' }), context);
    expect(await open.json()).toEqual({ status: 'ok', summary: expectedOpen });
    expect(expectedOpen.matched).toBeLessThan(expectedAll.matched);
    expect(expectedOpen.groups).toEqual([expect.objectContaining({ key: 'Open', count: expectedOpen.matched })]);
  }, 30000);
});
