// The hosted staff timeline against the repository's own mock FileMaker server over real HTTP:
// the generated route signs in, pages the mock's Contacts layout, computes clipped calendar-day
// spans on the server and returns no raw rows - VS Code closed, no adapter stubbed.
import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildStaffTimeline, eventRegistrationExample, type StaffDashboardRow } from '@fmweb/shared';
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
const context = { params: Promise.resolve({ id: 'event-registration' }) };
const cookie = (): string =>
  `fmweb_preview=${session}; ${staffSessionCookie(issueStaffSession({ name: 'staff', secret, role: 'edit' })).split(';')[0]}`;

function timelineExample() {
  const app = eventRegistrationExample();
  return {
    ...app,
    layout: { ...app.layout, fmLayoutName: 'Contacts' },
    definition: {
      ...app.definition,
      fields: [
        { ...app.definition.fields[0]!, fmFieldName: 'FirstName' },
        ...app.definition.fields.slice(1),
        { id: 'starts', fmFieldName: 'Created', label: 'Starts', kind: 'date' as const, required: false, helpText: '', maxLength: 10 },
        { id: 'ends', fmFieldName: 'Created', label: 'Ends', kind: 'date' as const, required: false, helpText: '', maxLength: 10 }
      ],
      staffTimeline: { labelFieldId: 'name', startFieldId: 'starts', endFieldId: 'ends' }
    }
  };
}

function request(body: unknown, withStaff = true): NextRequest {
  return new NextRequest('http://127.0.0.1:3000/api/staff/event-registration', {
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
  vi.spyOn(previewIntakes, 'load').mockResolvedValue(timelineExample());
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

describe.skipIf(!mockServer)('the staff timeline against the mock FileMaker server', () => {
  it('builds October and November ranges for all 157 mock contacts with exact ground-truth parity', async () => {
    expect((await POST(request({ action: 'timeline' }, false), context)).status).toBe(401);
    const signedIn = await POST(request({ action: 'signIn', password: secret }), context);
    expect(await signedIn.json()).toMatchObject({
      timeline: { labelFieldId: 'name', startFieldId: 'starts', endFieldId: 'ends', startLabel: 'Starts' }
    });

    const config = dataApiConfig()!;
    const listed = await dataApiListRecords(config, 'Contacts', 500);
    expect(listed.foundCount).toBe(157);
    const truth: StaffDashboardRow[] = listed.records.map((record) => ({
      recordId: record.recordId,
      values: { FirstName: String(record.fieldData.FirstName ?? ''), Created: String(record.fieldData.Created ?? '') }
    }));
    const query = { labelField: 'FirstName', startField: 'Created', endField: 'Created' };

    const october = await POST(request({ action: 'timeline', anchorDay: '2026-10-15', scale: 'month' }), context);
    expect(october.status).toBe(200);
    const octoberBody = await october.json();
    expect(octoberBody).toEqual({
      status: 'ok',
      timeline: buildStaffTimeline(truth, query, { scale: 'month', anchorDay: '2026-10-15' })
    });
    expect(octoberBody).not.toHaveProperty('rows');
    expect(octoberBody.timeline.skipped).toBe(0);
    expect(octoberBody.timeline.outsideRange).toBe(0);
    expect(octoberBody.timeline.items).toHaveLength(157);

    const november = await POST(request({ action: 'timeline', anchorDay: '2026-11-15', scale: 'week' }), context);
    const novemberBody = await november.json();
    expect(novemberBody.timeline.range.days).toBe(7);
    expect(novemberBody.timeline.outsideRange).toBe(157);
    expect(novemberBody.timeline.items.every((item: { inRange: boolean }) => !item.inRange)).toBe(true);
  }, 30000);
});
