// The hosted staff calendar against the repository's own mock FileMaker server over real HTTP:
// the generated route signs in, pages the mock's Contacts layout, builds the month on the server
// with no raw rows, and moves one event through the existing edit handler - VS Code closed.
import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildStaffCalendar, contactsStaffGridExample, type StaffDashboardRow } from '@fmweb/shared';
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
const viewerSecret = 'v'.repeat(64);
const context = { params: Promise.resolve({ id: 'contacts' }) };
const cookie = (): string =>
  `fmweb_preview=${session}; ${staffSessionCookie(issueStaffSession({ name: 'staff', secret, role: 'edit' })).split(';')[0]}`;
const viewerCookie = (): string =>
  `fmweb_preview=${session}; ${staffSessionCookie(issueStaffSession({ name: 'viewer', secret: viewerSecret, role: 'view' })).split(';')[0]}`;

function calendarExample() {
  const base = contactsStaffGridExample();
  return {
    ...base,
    layout: { ...base.layout, fmLayoutName: 'Contacts' },
    definition: {
      ...base.definition,
      fields: [
        ...base.definition.fields,
        {
          id: 'starts',
          fmFieldName: 'Created',
          label: 'Created',
          kind: 'date' as const,
          required: false,
          helpText: '',
          maxLength: 10
        }
      ],
      staffCalendar: { labelFieldId: 'name', startFieldId: 'starts' }
    }
  };
}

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
beforeEach(async () => {
  vi.stubEnv('FMWEB_PREVIEW_SESSION', session);
  vi.stubEnv('FMWEB_STAFF_SECRET', secret);
  vi.spyOn(previewIntakes, 'load').mockResolvedValue(calendarExample());
  const child = spawn(process.execPath, [mockServer!], {
    env: { ...process.env, PORT: '0' },
    stdio: ['ignore', 'pipe', 'inherit']
  });
  mock = child;
  const baseUrl = await new Promise<string>((resolve, reject) => {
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

describe.skipIf(!mockServer)('the staff calendar against the mock FileMaker server', () => {
  it('builds October for all 157 mock contacts, moves one event through edit across reloads, and refuses bad or view-only moves', async () => {
    expect((await POST(request({ action: 'calendar' }, false), context)).status).toBe(401);

    const signedIn = await POST(request({ action: 'signIn', password: secret }), context);
    expect(await signedIn.json()).toMatchObject({
      calendar: { labelFieldId: 'name', startFieldId: 'starts', labelLabel: 'Name', startLabel: 'Created' }
    });

    const config = dataApiConfig()!;
    const listed = await dataApiListRecords(config, 'Contacts', 200);
    expect(listed.foundCount).toBe(157);
    const truth: StaffDashboardRow[] = listed.records.map((record) => ({
      recordId: record.recordId,
      values: {
        FirstName: String(record.fieldData.FirstName ?? ''),
        Created: String(record.fieldData.Created ?? '')
      }
    }));
    const query = { labelField: 'FirstName', startField: 'Created' };

    const october = await POST(request({ action: 'calendar', monthAnchor: '2026-10-15' }), context);
    expect(october.status).toBe(200);
    const octoberBody = await october.json();
    expect(octoberBody).not.toHaveProperty('rows');
    expect(octoberBody).not.toHaveProperty('records');
    expect(octoberBody).toEqual({
      status: 'ok',
      calendar: buildStaffCalendar(truth, query, { monthAnchor: '2026-10-15' })
    });
    expect(octoberBody.calendar.month).toEqual({ start: '2026-10-01', end: '2026-10-31', days: 31 });
    expect(octoberBody.calendar.events).toHaveLength(157);
    expect(octoberBody.calendar.skipped).toBe(0);
    expect(octoberBody.calendar.outsideRange).toBe(0);

    const moving = octoberBody.calendar.events.find((event: { start: string }) => event.start === '2026-10-28');
    expect(moving).toBeDefined();
    const got = await (await POST(request({ action: 'get', recordId: moving.recordId }), context)).json();
    const record = got.record as { recordId: string; modId: string; values: Record<string, string> };
    expect(record.modId).toBeDefined();
    const movedValues = {
      name: String(record.values.FirstName ?? ''),
      score: String(record.values.Amount ?? ''),
      status: String(record.values.Status ?? ''),
      starts: '2026-10-29'
    };

    const editResponse = await POST(request({
      action: 'edit', recordId: record.recordId, modId: record.modId, values: movedValues
    }), context);
    expect(editResponse.status).toBe(200);
    const editBody = await editResponse.json();
    expect(editBody.status).toBe('ok');

    const reloaded = await (await POST(request({ action: 'calendar', monthAnchor: '2026-10-15' }), context)).json();
    expect(reloaded.calendar.events.find((event: { recordId: string }) => event.recordId === record.recordId))
      .toMatchObject({ start: '2026-10-29', end: '2026-10-29' });
    const again = await (await POST(request({ action: 'calendar', monthAnchor: '2026-10-15' }), context)).json();
    expect(again.calendar.events.find((event: { recordId: string }) => event.recordId === record.recordId))
      .toMatchObject({ start: '2026-10-29', end: '2026-10-29' });

    const conflict = await POST(request({
      action: 'edit', recordId: record.recordId, modId: record.modId, values: movedValues
    }), context);
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toMatchObject({ status: 'conflict' });

    const invalid = await POST(request({
      action: 'edit', recordId: record.recordId, modId: String(editBody.modId), values: { ...movedValues, starts: '2026-13-99' }
    }), context);
    expect(invalid.status).toBe(422);
    const still = await (await POST(request({ action: 'calendar', monthAnchor: '2026-10-15' }), context)).json();
    expect(still.calendar.events.find((event: { recordId: string }) => event.recordId === record.recordId))
      .toMatchObject({ start: '2026-10-29', end: '2026-10-29' });

    vi.stubEnv('FMWEB_STAFF_ACCOUNTS', `viewer=${viewerSecret}:view`);
    const viewerRead = await POST(new NextRequest('http://127.0.0.1:3000/api/staff/contacts', {
      method: 'POST',
      headers: {
        host: '127.0.0.1:3000',
        origin: 'http://127.0.0.1:3000',
        cookie: viewerCookie(),
        'content-type': 'application/json'
      },
      body: JSON.stringify({ action: 'calendar', monthAnchor: '2026-10-15' })
    }), context);
    expect(viewerRead.status).toBe(200);
    const viewBody = await viewerRead.json();
    expect(viewBody.status).toBe('ok');
    const viewerEdit = await POST(new NextRequest('http://127.0.0.1:3000/api/staff/contacts', {
      method: 'POST',
      headers: {
        host: '127.0.0.1:3000',
        origin: 'http://127.0.0.1:3000',
        cookie: viewerCookie(),
        'content-type': 'application/json'
      },
      body: JSON.stringify({
        action: 'edit', recordId: record.recordId, modId: String(editBody.modId), values: movedValues
      })
    }), context);
    expect(viewerEdit.status).toBe(403);
  }, 30000);
});
