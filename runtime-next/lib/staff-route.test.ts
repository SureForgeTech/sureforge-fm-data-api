import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as staffAdapter from './filemaker-staff-adapter';
import { previewIntakes } from './intake-registry';
import { eventRegistrationExample } from './registration-example';
import { staffEditRecord, staffGetRecord, staffList } from './filemaker-staff-adapter';
import { POST, GET } from '../app/api/staff/[id]/route';

vi.mock('./filemaker-staff-adapter', async (importOriginal) => ({
  ...(await importOriginal<typeof staffAdapter>()),
  staffList: vi.fn(),
  staffGetRecord: vi.fn(),
  staffEditRecord: vi.fn()
}));

const session = 's'.repeat(64);
const secret = 'k'.repeat(64);
const context = (id = 'event-registration') => ({ params: Promise.resolve({ id }) });
function request(body: unknown, headers: Record<string, string> = {}) {
  return new NextRequest('http://127.0.0.1:3000/api/staff/event-registration', {
    method: 'POST', headers: { host: '127.0.0.1:3000', origin: 'http://127.0.0.1:3000',
      cookie: `fmweb_preview=${session}`, 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body)
  });
}

beforeEach(() => {
  vi.stubEnv('FMWEB_PREVIEW_SESSION', session);
  vi.stubEnv('FMWEB_STAFF_SECRET', secret);
  vi.spyOn(previewIntakes, 'load').mockImplementation(async (id) => id === 'event-registration' ? eventRegistrationExample() : undefined);
  vi.mocked(staffList).mockResolvedValue({ status: 'ok', records: [{ recordId: '1', modId: '2', values: { Name: 'Ada' } }] });
  vi.mocked(staffGetRecord).mockResolvedValue({ status: 'ok', record: { recordId: '1', modId: '2', values: { Name: 'Ada' } } });
  vi.mocked(staffEditRecord).mockResolvedValue({ status: 'ok', modId: '3' });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

describe('the staff review endpoint', () => {
  it('signs a staff member in with the preview password and sets the session cookie', async () => {
    const response = await POST(request({ action: 'signIn', password: secret }), context());
    expect(response.status).toBe(200);
    expect(response.headers.get('set-cookie')).toMatch(/^fmweb_staff=/);
    expect(response.headers.get('set-cookie')).toContain('HttpOnly');
  });

  it('refuses a wrong password and sets no cookie', async () => {
    const response = await POST(request({ action: 'signIn', password: 'wrong' }), context());
    expect(response.status).toBe(401);
    expect(response.headers.get('set-cookie')).toBeNull();
  });

  it('serves the list only to a signed-in staff cookie', async () => {
    const signedOut = await POST(request({ action: 'list' }), context());
    expect(signedOut.status).toBe(401);
    const signedIn = await POST(request({ action: 'list' }, { cookie: `fmweb_preview=${session}; fmweb_staff=${secret}` }), context());
    expect(signedIn.status).toBe(200);
    expect(await signedIn.json()).toEqual({ status: 'ok', records: [{ recordId: '1', modId: '2', values: { Name: 'Ada' } }] });
  });

  it('routes reads and edits to the bound handoff and reports conflicts', async () => {
    const cookie = { cookie: `fmweb_preview=${session}; fmweb_staff=${secret}` };
    await POST(request({ action: 'get', recordId: '1' }, cookie), context());
    expect(vi.mocked(staffGetRecord)).toHaveBeenCalledWith('event-registration', '1');
    const edited = await POST(request({
      action: 'edit', recordId: '1', modId: '2', values: { name: 'Grace' }
    }, cookie), context());
    expect(vi.mocked(staffEditRecord)).toHaveBeenCalledWith('event-registration', '1', '2', { name: 'Grace' });
    expect(edited.status).toBe(200);
    vi.mocked(staffEditRecord).mockResolvedValueOnce({ status: 'conflict' });
    const conflict = await POST(request({
      action: 'edit', recordId: '1', modId: '2', values: { name: 'Grace' }
    }, cookie), context());
    expect(conflict.status).toBe(409);
  });

  it('refuses a cross-origin post even with both cookies', async () => {
    const response = await POST(request({ action: 'list' }, {
      cookie: `fmweb_preview=${session}; fmweb_staff=${secret}`,
      origin: 'https://attacker.example'
    }), context());
    expect(response.status).toBe(403);
  });

  it('says when the export is capped, and refuses an export without staff sign-in', async () => {
    vi.unstubAllEnvs();
    vi.stubEnv('FMWEB_PREVIEW_SESSION', session);
    vi.stubEnv('FMWEB_STAFF_SECRET', secret);
    const anonymous = await GET(new NextRequest('http://127.0.0.1:3000/api/staff/event-registration', {
      method: 'GET', headers: { host: '127.0.0.1:3000', cookie: `fmweb_preview=${session}` }
    }), context());
    expect(anonymous.status).toBe(401);

    vi.mocked(staffList).mockResolvedValueOnce({ status: 'ok', truncated: true, records: [{ recordId: '1', values: { ' Full Name ': 'Ada' } }] });
    const capped = await GET(new NextRequest('http://127.0.0.1:3000/api/staff/event-registration', {
      method: 'GET', headers: { host: '127.0.0.1:3000', cookie: `fmweb_preview=${session}; fmweb_staff=${secret}` }
    }), context());
    const cappedText = await capped.text();
    expect(cappedText).toContain('This export stops at 1 submission.');
    // A whole export carries no such note: the note means the cap, and nothing else.
    vi.mocked(staffList).mockResolvedValueOnce({ status: 'ok', records: [{ recordId: '1', values: { ' Full Name ': 'Ada' } }] });
    const whole = await GET(new NextRequest('http://127.0.0.1:3000/api/staff/event-registration', {
      method: 'GET', headers: { host: '127.0.0.1:3000', cookie: `fmweb_preview=${session}; fmweb_staff=${secret}` }
    }), context());
    expect(await whole.text()).not.toContain('This export stops');
    // And the export says "not enabled" when the preview carries no staff secret.
    vi.unstubAllEnvs();
    vi.stubEnv('FMWEB_PREVIEW_SESSION', session);
    const unconfigured = await GET(new NextRequest('http://127.0.0.1:3000/api/staff/event-registration', {
      method: 'GET', headers: { host: '127.0.0.1:3000', cookie: `fmweb_preview=${session}; fmweb_staff=${secret}` }
    }), context());
    expect(unconfigured.status).toBe(503);
  });

  it('refuses unknown forms, unknown actions and oversized bodies', async () => {
    const cookie = { cookie: `fmweb_preview=${session}; fmweb_staff=${secret}` };
    expect((await POST(request({ action: 'list' }), { params: Promise.resolve({ id: 'gone' }) })).status).toBe(404);
    expect((await POST(request({ action: 'export' }, cookie), context())).status).toBe(400);
    expect((await POST(request('not json', cookie), context())).status).toBe(400);
    const huge = await POST(request(JSON.stringify({ action: 'list', pad: 'x'.repeat(200000) }), cookie), context());
    expect(huge.status).toBe(413);
  });

  it('exports the submissions as CSV over the form labels, only to staff', async () => {
    const anonymous = await GET(new NextRequest('http://127.0.0.1:3000/api/staff/event-registration', {
      method: 'GET', headers: { host: '127.0.0.1:3000', cookie: `fmweb_preview=${session}` }
    }), context());
    expect(anonymous.status).toBe(401);
    const response = await GET(new NextRequest('http://127.0.0.1:3000/api/staff/event-registration', {
      method: 'GET', headers: { host: '127.0.0.1:3000', cookie: `fmweb_preview=${session}; fmweb_staff=${secret}` }
    }), context());
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toMatch(/^text\/csv/);
    expect(response.headers.get('content-disposition')).toContain('event-registration-submissions.csv');
    const text = await response.text();
    // The file carries whole values: the screen may summarise, the export must not cut.
    const long = 'x'.repeat(5000);
    vi.mocked(staffList).mockResolvedValueOnce({ status: 'ok', records: [{ recordId: '1', values: { ' Full Name ': long } }] });
    const full = await GET(new NextRequest('http://127.0.0.1:3000/api/staff/event-registration', {
      method: 'GET', headers: { host: '127.0.0.1:3000', cookie: `fmweb_preview=${session}; fmweb_staff=${secret}` }
    }), context());
    expect((await full.text())).toContain(long);
    expect(vi.mocked(staffList).mock.calls.at(-1)).toEqual(['event-registration', true]);
    const example = eventRegistrationExample();
    expect(text.split('\r\n')[0]).toBe(['Record ID', ...example.definition.fields.map((field) => field.label)]
      .map((cell) => /[",\r\n]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell).join(','));
    expect(text).toContain('1');
  });

  it('says staff review is not enabled when the preview has no staff secret', async () => {
    vi.unstubAllEnvs();
    vi.stubEnv('FMWEB_PREVIEW_SESSION', session);
    const response = await POST(request({ action: 'signIn', password: secret }), context());
    expect(response.status).toBe(503);
  });
});
