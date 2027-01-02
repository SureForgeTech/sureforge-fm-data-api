import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as staffAdapter from './filemaker-staff-adapter';
import { previewIntakes } from './intake-registry';
import * as portalSource from './portal-source';
import { eventRegistrationExample } from './registration-example';
import { clearStaffSignInFailures, issueStaffSession, staffSessionCookie, staffSignInScope, staffSignInWait } from './staff-session';
import { staffCalendar, staffDashboard, staffEditCell, staffEditRecord, staffGetRecord, staffList, staffMoveEvent, staffTimeline } from './filemaker-staff-adapter';
import { contactsStaffGridExample, contactsStaffGridRecords } from '@fmweb/shared';
import type * as Deploy from './filemaker-deploy';
import { deployStaffCalendar, deployStaffDashboard, deployStaffEdit, deployStaffGet, deployStaffList, deployStaffTimeline, staffDeleteFeatureEnabled, staffDeleteRefusal } from './filemaker-deploy';
import { POST, GET } from '../app/api/staff/[id]/route';

vi.mock('./filemaker-deploy', async (importOriginal) => ({
  ...(await importOriginal<typeof Deploy>()),
  deployStaffList: vi.fn(),
  deployStaffGet: vi.fn(),
  deployStaffEdit: vi.fn(),
  deployStaffDashboard: vi.fn(),
  deployStaffTimeline: vi.fn(),
  deployStaffCalendar: vi.fn()
}));
vi.mock('./filemaker-staff-adapter', async (importOriginal) => ({
  ...(await importOriginal<typeof staffAdapter>()),
  staffList: vi.fn(),
  staffGetRecord: vi.fn(),
  staffEditRecord: vi.fn(),
  staffEditCell: vi.fn(),
  staffDashboard: vi.fn(),
  staffTimeline: vi.fn(),
  staffCalendar: vi.fn(),
  staffMoveEvent: vi.fn()
}));

const session = 's'.repeat(64);
const secret = 'k'.repeat(64);
const viewerSecret = 'v'.repeat(64);
const account = { name: 'staff', secret, role: 'edit' as const };
const viewerCookie = (): string => staffSessionCookie(issueStaffSession({ name: 'bob', secret: viewerSecret, role: 'view' })).split(';')[0]!;
const staffCookie = (): string => staffSessionCookie(issueStaffSession(account)).split(';')[0]!;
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
  vi.mocked(staffEditCell).mockResolvedValue({ status: 'ok', modId: '3' });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); clearStaffSignInFailures(); });

describe('the named accounts at the door', () => {
  it('signs in the last of several accounts - the compare runs through them all', async () => {
    // The fail-before case: a loop that only looked at the first account turned every other
    // account into a lockout.
    vi.stubEnv('FMWEB_STAFF_SECRET', '');
    vi.stubEnv('FMWEB_STAFF_ACCOUNTS', `alice=${secret}:edit,bob=${viewerSecret}:view`);
    clearStaffSignInFailures('staff');
    const signIn = await POST(request({ action: 'signIn', password: viewerSecret }), context());
    expect(signIn.status).toBe(200);
    const issued = signIn.headers.get('set-cookie')!.split(';')[0]!;
    const listed = await POST(request({ action: 'list' }, { cookie: `fmweb_preview=${session}; ${issued}` }), context());
    expect(listed.status).toBe(200);
    clearStaffSignInFailures('staff');
    vi.stubEnv('FMWEB_STAFF_ACCOUNTS', '');
    vi.stubEnv('FMWEB_STAFF_SECRET', secret);
  });
});

describe('a view-only staff account', () => {
  it('reads the records and changes nothing - through any route', async () => {
    // The acceptance case: a view-only account cannot change a record through any route. Every
    // write goes through the edit action, and this is where it stops.
    vi.stubEnv('FMWEB_STAFF_SECRET', '');
    vi.stubEnv('FMWEB_STAFF_ACCOUNTS', `staff=${secret}:edit,bob=${viewerSecret}:view`);
    const cookie = `fmweb_preview=${session}; ${viewerCookie()}`;
    const listed = await POST(request({ action: 'list' }, { cookie }), context());
    expect(listed.status).toBe(200);
    for (const action of [
      { action: 'edit', recordId: '1', modId: '0', values: { name: 'Changed' } },
      { action: 'edit', recordId: '1', modId: '0', values: {} },
      { action: 'moveEvent', recordId: '1', start: '2026-12-15', end: '2026-12-15', days: 1 }
    ]) {
      const refused = await POST(request(action, { cookie }), context());
      expect(refused.status).toBe(403);
      expect((await refused.json()).error).toContain('read the records but not change them');
    }
    // And the editor account still edits.
    const edited = await POST(request({ action: 'edit', recordId: '1', modId: '0', values: { name: 'Changed' } },
      { cookie: `fmweb_preview=${session}; ${staffCookie()}` }), context());
    expect(edited.status).toBe(200);
    vi.stubEnv('FMWEB_STAFF_ACCOUNTS', '');
    vi.stubEnv('FMWEB_STAFF_SECRET', secret);
  });

  it('is protected by the same sign-in hold-off as every other account', async () => {
    vi.stubEnv('FMWEB_STAFF_SECRET', '');
    vi.stubEnv('FMWEB_STAFF_ACCOUNTS', `alice=${secret}:edit,bob=${viewerSecret}:view`);
    clearStaffSignInFailures('staff');
    for (let attempt = 0; attempt < 10; attempt += 1) {
      await POST(request({ action: 'signIn', password: `wrong-${attempt}` }), context());
    }
    // The eleventh guess is held off whatever account it aims at.
    const held = await POST(request({ action: 'signIn', password: viewerSecret }), context());
    expect(held.status).toBe(429);
    clearStaffSignInFailures('staff');
    vi.stubEnv('FMWEB_STAFF_ACCOUNTS', '');
    vi.stubEnv('FMWEB_STAFF_SECRET', secret);
  });

  it('keeps failed attempts in the shared window after successful viewer sign-ins', async () => {
    vi.stubEnv('FMWEB_STAFF_SECRET', '');
    vi.stubEnv('FMWEB_STAFF_ACCOUNTS', `alice=${secret}:edit,bob=${viewerSecret}:view`);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(60_000);
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const guess = await POST(request({ action: 'signIn', password: 'wrong' }), context());
      expect(guess.status).toBe(401);
      expect(await guess.json()).not.toHaveProperty('fields');
      if (attempt < 9) {
        const signedIn = await POST(request({ action: 'signIn', password: viewerSecret }), context());
        expect(signedIn.status).toBe(200);
        expect(await signedIn.json()).toMatchObject({ status: 'ok', fields: [
          expect.objectContaining({ fmFieldName: ' Full Name ' }),
          ...eventRegistrationExample().definition.fields.slice(1).map(() => expect.any(Object))
        ] });
      }
    }
    expect((await POST(request({ action: 'signIn', password: viewerSecret }), context())).status).toBe(429);
    clock.mockReturnValue(60_000 + 20 * 60_000);
    expect((await POST(request({ action: 'signIn', password: viewerSecret }), context())).status).toBe(200);
  });
});

describe('records nobody may change', () => {
  const use = (recordUse: 'no-new' | 'read-only') => {
    const app = eventRegistrationExample();
    vi.spyOn(previewIntakes, 'load').mockResolvedValue({ ...app, definition: { ...app.definition, recordUse } });
  };
  const cookie = () => ({ cookie: `fmweb_preview=${session}; ${staffCookie()}` });
  const edits = [
    { action: 'edit', recordId: '1', modId: '2', values: { Name: 'Eve' } },
    { action: 'editCell', recordId: '1', modId: '2', fieldId: 'name', value: 'Eve' },
    { action: 'moveEvent', recordId: '1', start: '2026-12-01', end: '2026-12-01', days: 1 }
  ];
  it('refuses every change, even from an account that may edit', async () => {
    use('read-only');
    for (const body of edits) {
      const response = await POST(request(body, cookie()), context());
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({ error: 'These records can be read but not changed here.' });
    }
    expect(staffEditRecord).not.toHaveBeenCalled();
    expect(staffEditCell).not.toHaveBeenCalled();
    expect(staffMoveEvent).not.toHaveBeenCalled();
    expect((await POST(request({ action: 'list' }, cookie()), context())).status).toBe(200);
    const signIn = await POST(request({ action: 'signIn', password: secret }), context());
    expect(await signIn.json()).toMatchObject({ canEdit: false });
  });
  it('still lets staff change records when only new ones are turned off', async () => {
    use('no-new');
    expect((await POST(request(edits[0], cookie()), context())).status).toBe(200);
    expect(staffEditRecord).toHaveBeenCalled();
  });
});

describe('staff record delete (#809)', () => {
  // The synthetic Contacts fixture: the delete boundary is proven against a form whose layout
  // and fields are entirely invented, with every upstream adapter stubbed.
  const contactsContext = () => ({ params: Promise.resolve({ id: 'contacts' }) });
  const editorCookie = () => ({ cookie: `fmweb_preview=${session}; ${staffCookie()}` });
  const viewerOnly = () => {
    vi.stubEnv('FMWEB_STAFF_SECRET', '');
    vi.stubEnv('FMWEB_STAFF_ACCOUNTS', `staff=${secret}:edit,bob=${viewerSecret}:view`);
    return { cookie: `fmweb_preview=${session}; ${viewerCookie()}` };
  };
  const deletePayload = { action: 'delete', recordId: '1', modId: '2' };
  const deployedEnv = () => {
    vi.stubEnv('FMWEB_DATA_API_URL', 'https://fm.example.invalid/fmi/data/vLatest');
    vi.stubEnv('FMWEB_DATA_DATABASE', 'Contacts');
    vi.stubEnv('FMWEB_DATA_USERNAME', 'portal-writer');
    vi.stubEnv('FMWEB_DATA_PASSWORD', 'pw');
  };

  beforeEach(() => {
    vi.spyOn(previewIntakes, 'load').mockImplementation(async (id) => id === 'contacts' ? contactsStaffGridExample() : undefined);
  });

  it('refuses a delete for a signed-in editor while the feature stays off, without calling any adapter', async () => {
    const response = await POST(request(deletePayload, editorCookie()), contactsContext());
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: 'Staff record deletion is not enabled on this deployment.' });
    // No upstream deletion, and no upstream call at all: the refusal happens before any adapter.
    expect(staffGetRecord).not.toHaveBeenCalled();
    expect(staffEditRecord).not.toHaveBeenCalled();
    expect(deployStaffGet).not.toHaveBeenCalled();
    expect(deployStaffEdit).not.toHaveBeenCalled();
  });

  it('refuses a delete even when the host opts in, because no atomic compare-and-delete exists yet', async () => {
    vi.stubEnv('FMWEB_STAFF_DELETE_ENABLED', '1');
    const response = await POST(request(deletePayload, editorCookie()), contactsContext());
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      error: 'Staff record deletion is unavailable: the upstream delete cannot yet compare and delete atomically.'
    });
    expect(staffGetRecord).not.toHaveBeenCalled();
    expect(staffEditRecord).not.toHaveBeenCalled();
    expect(deployStaffGet).not.toHaveBeenCalled();
    expect(deployStaffEdit).not.toHaveBeenCalled();
  });

  it('refuses a delete for a view-only account that probes the opted-in route', async () => {
    vi.stubEnv('FMWEB_STAFF_DELETE_ENABLED', '1');
    const response = await POST(request(deletePayload, viewerOnly()), contactsContext());
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: 'This account can read the records but not delete them.' });
    expect(staffGetRecord).not.toHaveBeenCalled();
    expect(staffEditRecord).not.toHaveBeenCalled();
    expect(deployStaffGet).not.toHaveBeenCalled();
    expect(deployStaffEdit).not.toHaveBeenCalled();
  });

  it('refuses a delete in deployment mode before any Data API adapter call', async () => {
    deployedEnv();
    vi.stubEnv('FMWEB_STAFF_DELETE_ENABLED', '1');
    const response = await POST(request(deletePayload, editorCookie()), contactsContext());
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      error: 'Staff record deletion is unavailable: the upstream delete cannot yet compare and delete atomically.'
    });
    expect(deployStaffGet).not.toHaveBeenCalled();
    expect(deployStaffEdit).not.toHaveBeenCalled();
  });

  it('asks for sign-in before it ever considers the delete contract', async () => {
    const response = await POST(request(deletePayload, { cookie: `fmweb_preview=${session}` }), contactsContext());
    expect(response.status).toBe(401);
    expect(deployStaffGet).not.toHaveBeenCalled();
    expect(deployStaffEdit).not.toHaveBeenCalled();
  });

  it('names the unmet part of the contract, and stays refused even with every other condition met', () => {
    // Direct checks of the gate: the opt-in is read from the host environment and defaults off,
    // and the atomic compare-and-delete condition keeps the gate closed in this template.
    const met = { role: 'edit' as const, changesAllowed: true, hasDestinationLayout: true, recordId: '1', modId: '2' };
    expect(staffDeleteFeatureEnabled({})).toBe(false);
    expect(staffDeleteFeatureEnabled({ FMWEB_STAFF_DELETE_ENABLED: '1' })).toBe(true);
    expect(staffDeleteRefusal(met, {})).toBe('Staff record deletion is not enabled on this deployment.');
    expect(staffDeleteRefusal({ ...met, role: 'view' }, { FMWEB_STAFF_DELETE_ENABLED: '1' }))
      .toBe('This account can read the records but not delete them.');
    expect(staffDeleteRefusal({ ...met, recordId: '1 2' }, { FMWEB_STAFF_DELETE_ENABLED: '1' }))
      .toBe('This record ID is invalid. Return to the list and open the record again.');
    expect(staffDeleteRefusal({ ...met, modId: undefined }, { FMWEB_STAFF_DELETE_ENABLED: '1' }))
      .toBe('The record’s current version could not be confirmed.');
    expect(staffDeleteRefusal(met, { FMWEB_STAFF_DELETE_ENABLED: '1' }))
      .toBe('Staff record deletion is unavailable: the upstream delete cannot yet compare and delete atomically.');
  });
});

describe('the staff review endpoint', () => {
  it('refuses a cookie that is the password, and round-trips the cookie it issues', async () => {
    // The fail-before case of this change: the cookie used to BE the password, so anything that
    // ever saw a cookie held the credential. It must now be refused outright.
    const stolen = await POST(request({ action: 'list' }, { cookie: `fmweb_preview=${session}; fmweb_staff=${secret}` }), context());
    expect(stolen.status).toBe(401);

    const signIn = await POST(request({ action: 'signIn', password: secret }), context());
    const issued = signIn.headers.get('set-cookie')!.split(';')[0]!;
    expect(issued).not.toContain(secret);
    const accepted = await POST(request({ action: 'list' }, { cookie: `fmweb_preview=${session}; ${issued}` }), context());
    expect(accepted.status).toBe(200);
  });

  it('holds off repeated sign-in guesses', async () => {
    for (let i = 0; i < 10; i += 1) {
      const refused = await POST(request({ action: 'signIn', password: 'wrong' }), context());
      expect(refused.status).toBe(401);
    }
    const locked = await POST(request({ action: 'signIn', password: 'wrong' }), context());
    expect(locked.status).toBe(429);
    expect(Number(locked.headers.get('retry-after'))).toBeGreaterThan(0);
    // Even the right password waits out the window: the guesser does not learn which attempt
    // was close.
    const held = await POST(request({ action: 'signIn', password: secret }), context());
    expect(held.status).toBe(429);
    // The hold-off is deployment-wide: every account's guesses count together, and a
    // successful sign-in does not clear the window.
    expect(staffSignInWait(staffSignInScope('staff'))).toBeGreaterThan(0);
    vi.mocked(previewIntakes.load).mockImplementation(async () => eventRegistrationExample());
    const other = await POST(request({ action: 'signIn', password: 'wrong' }), context('application'));
    expect(other.status).toBe(429);
    clearStaffSignInFailures();
    const after = await POST(request({ action: 'signIn', password: secret }), context());
    expect(after.status).toBe(200);
  });

  it('revokes the token at sign-out, so a captured cookie dies with the session', async () => {
    const signIn = await POST(request({ action: 'signIn', password: secret }), context());
    const issued = signIn.headers.get('set-cookie')!.split(';')[0]!;
    const cookie = `fmweb_preview=${session}; ${issued}`;
    expect((await POST(request({ action: 'list' }, { cookie }), context())).status).toBe(200);
    await POST(request({ action: 'signOut' }, { cookie }), context());
    // The fail-before case: the captured cookie verified until its expiry whatever the staff
    // member did.
    expect((await POST(request({ action: 'list' }, { cookie }), context())).status).toBe(401);
  });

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
    const signedIn = await POST(request({ action: 'list' }, { cookie: `fmweb_preview=${session}; ${staffCookie()}` }), context());
    expect(signedIn.status).toBe(200);
    expect(await signedIn.json()).toEqual({ status: 'ok', records: [{ recordId: '1', modId: '2', values: { Name: 'Ada' } }] });
  });

  it('routes reads and edits to the bound handoff and reports conflicts', async () => {
    const cookie = { cookie: `fmweb_preview=${session}; ${staffCookie()}` };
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

  it('says the deployment account is incomplete rather than inventing data', async () => {
    vi.unstubAllEnvs();
    vi.stubEnv('FMWEB_DATA_API_URL', 'https://fm.example.invalid/fmi/data/vLatest');
    vi.stubEnv('FMWEB_STAFF_SECRET', secret);
    const cookie = { cookie: `${staffCookie()}` };

    const response = await POST(request({ action: 'list' }, cookie), context());

    // Half an account is not a deployment: the screens say so instead of showing invented rows.
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: expect.stringContaining('incomplete') });
    vi.unstubAllEnvs();
    vi.stubEnv('FMWEB_PREVIEW_SESSION', session);
    vi.stubEnv('FMWEB_STAFF_SECRET', secret);
  });

  it('marks the sign-out cookie Secure when the portal is deployed too', async () => {
    vi.unstubAllEnvs();
    vi.stubEnv('FMWEB_DATA_API_URL', 'https://fm.example.invalid/fmi/data/vLatest');
    vi.stubEnv('FMWEB_DATA_DATABASE', 'Events');
    vi.stubEnv('FMWEB_DATA_USERNAME', 'portal-writer');
    vi.stubEnv('FMWEB_DATA_PASSWORD', 'pw');
    vi.stubEnv('FMWEB_STAFF_SECRET', secret);

    const response = await POST(request({ action: 'signOut' }), context());

    // The two cookies must agree about how the session travelled, at the call site as well as
    // in the function.
    expect(response.headers.get('set-cookie')).toContain('Secure');
    vi.unstubAllEnvs();
    vi.stubEnv('FMWEB_PREVIEW_SESSION', session);
    vi.stubEnv('FMWEB_STAFF_SECRET', secret);
  });

  it('marks the staff cookie Secure when the portal is deployed', async () => {
    vi.unstubAllEnvs();
    vi.stubEnv('FMWEB_DATA_API_URL', 'https://fm.example.invalid/fmi/data/vLatest');
    vi.stubEnv('FMWEB_DATA_DATABASE', 'Events');
    vi.stubEnv('FMWEB_DATA_USERNAME', 'portal-writer');
    vi.stubEnv('FMWEB_DATA_PASSWORD', 'pw');
    vi.stubEnv('FMWEB_STAFF_SECRET', secret);

    const response = await POST(request({ action: 'signIn', password: secret }), context());

    // The guide serves the deployment over HTTPS; the cookie may not travel over plain HTTP.
    expect(response.headers.get('set-cookie')).toContain('Secure');
    vi.unstubAllEnvs();
    vi.stubEnv('FMWEB_PREVIEW_SESSION', session);
    vi.stubEnv('FMWEB_STAFF_SECRET', secret);
  });

  it('reviews through the deployment adapter when the host configures its own account', async () => {
    // With the server-side account set, the deployed portal works with VS Code closed: the
    // screens go to the Data API adapter, not to the extension bridge.
    vi.unstubAllEnvs();
    vi.stubEnv('FMWEB_DATA_API_URL', 'https://fm.example.invalid/fmi/data/vLatest');
    vi.stubEnv('FMWEB_DATA_DATABASE', 'Events');
    vi.stubEnv('FMWEB_DATA_USERNAME', 'portal-writer');
    vi.stubEnv('FMWEB_DATA_PASSWORD', 'pw');
    vi.stubEnv('FMWEB_STAFF_SECRET', secret);
    const cookie = { cookie: `${staffCookie()}` };
    const forget = vi.spyOn(portalSource, 'forgetPortalRecords');
    vi.mocked(deployStaffList).mockResolvedValue({ status: 'ok', records: [] });
    vi.mocked(deployStaffEdit).mockResolvedValue({ status: 'ok', modId: '9' });

    const listed = await POST(request({ action: 'list' }, cookie), context());
    expect(listed.status).toBe(200);
    expect(vi.mocked(deployStaffList)).toHaveBeenCalled();
    expect(staffList).not.toHaveBeenCalled();

    vi.mocked(deployStaffGet).mockResolvedValue({ status: 'ok', record: { recordId: '1', modId: '2', values: {} } });
    const opened = await POST(request({ action: 'get', recordId: '1' }, cookie), context());
    expect(opened.status).toBe(200);
    expect(vi.mocked(deployStaffGet)).toHaveBeenCalled();

    expect(forget).not.toHaveBeenCalled();
    const edit = {
      action: 'edit', recordId: '1', modId: '2', values: { name: 'Grace', email: 'g@b.test', session: 'Morning', notes: '' }
    };
    vi.mocked(deployStaffEdit).mockResolvedValueOnce({ status: 'conflict' });
    expect((await POST(request(edit, cookie), context())).status).toBe(409);
    expect(forget).not.toHaveBeenCalled();
    const edited = await POST(request(edit, cookie), context());
    expect(edited.status).toBe(200);
    expect(forget).toHaveBeenCalledExactlyOnceWith('event-registration');
    // The deployment write is validated by the form's own rules before it is dispatched.
    expect(vi.mocked(deployStaffEdit)).toHaveBeenCalledWith(
      expect.anything(), ' Registrations ', '1', '2', expect.objectContaining({ ' Full Name ': 'Grace' })
    );
    vi.unstubAllEnvs();
    vi.stubEnv('FMWEB_PREVIEW_SESSION', session);
    vi.stubEnv('FMWEB_STAFF_SECRET', secret);
  });

  it('lets staff edit a deployed record whose form requires a file, and never writes the container', async () => {
    // Staff never re-upload the file, so the required file is not required again on an edit.
    const app = eventRegistrationExample();
    const box = app.layout.objects.find((object) => object.type === 'field')!;
    app.definition.fields.push({ id: 'cv', fmFieldName: 'CV', label: 'CV', kind: 'file', required: true } as never);
    app.layout.objects.push({ ...box, id: 'b1111111-1111-4111-8111-0000000000cc', y: 900, name: 'CV', label: 'CV', accessibleLabel: 'CV', fmFieldName: 'CV', kind: 'container', required: true } as never);
    vi.spyOn(previewIntakes, 'load').mockResolvedValue(app as never);
    vi.unstubAllEnvs();
    vi.stubEnv('FMWEB_DATA_API_URL', 'https://fm.example.invalid/fmi/data/vLatest');
    vi.stubEnv('FMWEB_DATA_DATABASE', 'Events');
    vi.stubEnv('FMWEB_DATA_USERNAME', 'portal-writer');
    vi.stubEnv('FMWEB_DATA_PASSWORD', 'pw');
    vi.stubEnv('FMWEB_STAFF_SECRET', secret);
    vi.mocked(deployStaffEdit).mockClear().mockResolvedValue({ status: 'ok', modId: '9' });
    const values = { name: 'Grace', email: 'g@b.test', session: 'Morning', notes: '' };
    for (const sent of [values, { ...values, cv: 'x' }, { ...values, cv: '' }]) {
      const edited = await POST(request({ action: 'edit', recordId: '1', modId: '2', values: sent }, { cookie: staffCookie() }), context());
      expect(edited.status).toBe(200);
    }
    expect(vi.mocked(deployStaffEdit)).toHaveBeenCalledTimes(3);
    for (const call of vi.mocked(deployStaffEdit).mock.calls) expect(Object.keys(call[4] as object)).not.toContain('CV');
    vi.unstubAllEnvs();
    vi.stubEnv('FMWEB_PREVIEW_SESSION', session);
    vi.stubEnv('FMWEB_STAFF_SECRET', secret);
  });

  it('refuses a change to a read-only staff field while either state is locked', async () => {
    const app = eventRegistrationExample();
    const [name, , sessionField] = app.definition.fields;
    app.definition.fields = app.definition.fields.map((field) =>
      field.id === name!.id
        ? { ...field, readOnly: { fieldId: sessionField!.id, equals: 'Morning' } }
        : field
    );
    vi.spyOn(previewIntakes, 'load').mockResolvedValue(app as never);
    vi.unstubAllEnvs();
    vi.stubEnv('FMWEB_DATA_API_URL', 'https://fm.example.invalid/fmi/data/vLatest');
    vi.stubEnv('FMWEB_DATA_DATABASE', 'Events');
    vi.stubEnv('FMWEB_DATA_USERNAME', 'portal-writer');
    vi.stubEnv('FMWEB_DATA_PASSWORD', 'pw');
    vi.stubEnv('FMWEB_STAFF_SECRET', secret);
    const cookie = { cookie: staffCookie() };
    const values = { name: 'Grace', email: 'g@b.test', session: 'Morning', notes: '' };
    vi.mocked(deployStaffEdit).mockClear().mockResolvedValue({ status: 'ok', modId: '9' });
    // Locked in the stored state, and the protected value changes: refused before any write.
    vi.mocked(deployStaffGet).mockResolvedValue({
      status: 'ok',
      record: { recordId: '1', modId: '2', values: { ' Full Name ': 'Ada', Session: 'Morning' } }
    });
    const refused = await POST(request({ action: 'edit', recordId: '1', modId: '2', values }, cookie), context());
    expect(refused.status).toBe(422);
    expect((await refused.json()).errors[0].message).toMatch(/read-only/);
    expect(deployStaffEdit).not.toHaveBeenCalled();
    // The version comes from the same read: a stale modId is a conflict, not a write.
    vi.mocked(deployStaffGet).mockResolvedValue({
      status: 'ok',
      record: { recordId: '1', modId: '3', values: { ' Full Name ': 'Ada', Session: 'Afternoon' } }
    });
    expect((await POST(request({ action: 'edit', recordId: '1', modId: '2', values }, cookie), context())).status).toBe(409);
    expect(deployStaffEdit).not.toHaveBeenCalled();
    // Unlocked in both states: the edit goes through.
    vi.mocked(deployStaffGet).mockResolvedValue({
      status: 'ok',
      record: { recordId: '1', modId: '2', values: { ' Full Name ': 'Ada', Session: 'Afternoon' } }
    });
    expect((await POST(request({ action: 'edit', recordId: '1', modId: '2', values: { ...values, session: 'Afternoon' } }, cookie), context())).status).toBe(200);
    expect(deployStaffEdit).toHaveBeenCalledOnce();
    vi.unstubAllEnvs();
    vi.stubEnv('FMWEB_PREVIEW_SESSION', session);
    vi.stubEnv('FMWEB_STAFF_SECRET', secret);
  });

  it('leaves an unchanged read-only value out of the staff patch', async () => {
    const app = eventRegistrationExample();
    app.definition.fields = app.definition.fields.map((field, index) =>
      index === 0 ? { ...field, readOnly: 'always' as const } : field
    );
    vi.spyOn(previewIntakes, 'load').mockResolvedValue(app as never);
    vi.unstubAllEnvs();
    vi.stubEnv('FMWEB_DATA_API_URL', 'https://fm.example.invalid/fmi/data/vLatest');
    vi.stubEnv('FMWEB_DATA_DATABASE', 'Events');
    vi.stubEnv('FMWEB_DATA_USERNAME', 'portal-writer');
    vi.stubEnv('FMWEB_DATA_PASSWORD', 'pw');
    vi.stubEnv('FMWEB_STAFF_SECRET', secret);
    const lockedName = app.definition.fields[0]!.fmFieldName;
    vi.mocked(deployStaffGet).mockResolvedValue({
      status: 'ok',
      record: { recordId: '1', modId: '2', values: { [lockedName]: 'Ada', 'Email Address': 'a@b.test' } }
    });
    vi.mocked(deployStaffEdit).mockClear().mockResolvedValue({ status: 'ok', modId: '9' });
    const edited = await POST(
      request({ action: 'edit', recordId: '1', modId: '2', values: { name: 'Ada', email: 'g@b.test', session: 'Morning', notes: '' } },
        { cookie: staffCookie() }),
      context()
    );
    expect(edited.status).toBe(200);
    const patch = vi.mocked(deployStaffEdit).mock.calls[0]![4] as Record<string, unknown>;
    expect(Object.keys(patch)).not.toContain(lockedName);
    expect(patch['Email Address']).toBe('g@b.test');
    vi.unstubAllEnvs();
    vi.stubEnv('FMWEB_PREVIEW_SESSION', session);
    vi.stubEnv('FMWEB_STAFF_SECRET', secret);
  });

  it('refuses a numeric controller change that locks in the stored number', async () => {
    const app = eventRegistrationExample();
    const [name, email] = app.definition.fields;
    app.definition.fields = app.definition.fields.map((field) =>
      field.id === name!.id
        ? { ...field, readOnly: { fieldId: email!.id, equals: '0.12345678901234566' } }
        : field.id === email!.id
          ? { ...field, kind: 'number' as const }
          : field
    );
    vi.spyOn(previewIntakes, 'load').mockResolvedValue(app as never);
    vi.unstubAllEnvs();
    vi.stubEnv('FMWEB_DATA_API_URL', 'https://fm.example.invalid/fmi/data/vLatest');
    vi.stubEnv('FMWEB_DATA_DATABASE', 'Events');
    vi.stubEnv('FMWEB_DATA_USERNAME', 'portal-writer');
    vi.stubEnv('FMWEB_DATA_PASSWORD', 'pw');
    vi.stubEnv('FMWEB_STAFF_SECRET', secret);
    vi.mocked(deployStaffGet).mockResolvedValue({
      status: 'ok',
      record: { recordId: '1', modId: '2', values: { ' Full Name ': 'Ada', 'Email Address': '7' } }
    });
    vi.mocked(deployStaffEdit).mockClear().mockResolvedValue({ status: 'ok', modId: '9' });
    // FileMaker rounds the sent decimal to the rule's value: the same edit locks the name.
    const locked = await POST(
      request({ action: 'edit', recordId: '1', modId: '2',
        values: { name: 'Grace', email: '0.12345678901234567', session: 'Morning', notes: '' } },
        { cookie: staffCookie() }),
      context()
    );
    expect(locked.status).toBe(422);
    expect((await locked.json()).errors[0].message).toMatch(/read-only/);
    expect(deployStaffEdit).not.toHaveBeenCalled();
    vi.unstubAllEnvs();
    vi.stubEnv('FMWEB_PREVIEW_SESSION', session);
    vi.stubEnv('FMWEB_STAFF_SECRET', secret);
  });

  it('answers an all-unchanged locked edit as a no-op and still checks its version', async () => {
    const app = eventRegistrationExample();
    app.definition.fields = app.definition.fields.map((field) => ({ ...field, readOnly: 'always' as const }));
    vi.spyOn(previewIntakes, 'load').mockResolvedValue(app as never);
    vi.unstubAllEnvs();
    vi.stubEnv('FMWEB_DATA_API_URL', 'https://fm.example.invalid/fmi/data/vLatest');
    vi.stubEnv('FMWEB_DATA_DATABASE', 'Events');
    vi.stubEnv('FMWEB_DATA_USERNAME', 'portal-writer');
    vi.stubEnv('FMWEB_DATA_PASSWORD', 'pw');
    vi.stubEnv('FMWEB_STAFF_SECRET', secret);
    vi.mocked(deployStaffGet).mockResolvedValue({
      status: 'ok',
      record: { recordId: '1', modId: '2', values: {
        ' Full Name ': 'Ada', 'Email Address': 'a@b.test', Session: 'Morning', Notes: ''
      } }
    });
    vi.mocked(deployStaffEdit).mockClear().mockResolvedValue({ status: 'ok', modId: '9' });
    const values = { name: 'Ada', email: 'a@b.test', session: 'Morning', notes: '' };
    const noop = await POST(request({ action: 'edit', recordId: '1', modId: '2', values }, { cookie: staffCookie() }), context());
    expect(noop.status).toBe(200);
    expect(await noop.json()).toEqual({ status: 'ok' });
    expect(deployStaffEdit).not.toHaveBeenCalled();
    const stale = await POST(request({ action: 'edit', recordId: '1', modId: '1', values }, { cookie: staffCookie() }), context());
    expect(stale.status).toBe(409);
    expect(deployStaffEdit).not.toHaveBeenCalled();
    vi.unstubAllEnvs();
    vi.stubEnv('FMWEB_PREVIEW_SESSION', session);
    vi.stubEnv('FMWEB_STAFF_SECRET', secret);
  });

  it('refuses a cross-origin post even with both cookies', async () => {
    const response = await POST(request({ action: 'list' }, {
      cookie: `fmweb_preview=${session}; ${staffCookie()}`,
      origin: 'https://attacker.example'
    }), context());
    expect(response.status).toBe(403);
  });

  it('says the deployment account is incomplete on the export too', async () => {
    vi.unstubAllEnvs();
    vi.stubEnv('FMWEB_DATA_API_URL', 'https://fm.example.invalid/fmi/data/vLatest');
    vi.stubEnv('FMWEB_STAFF_SECRET', secret);
    const response = await GET(new NextRequest('http://127.0.0.1:3000/api/staff/event-registration', {
      method: 'GET', headers: { host: 'portal.example.com', cookie: `${staffCookie()}` }
    }), context());
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: expect.stringContaining('incomplete') });
    vi.unstubAllEnvs();
    vi.stubEnv('FMWEB_PREVIEW_SESSION', session);
    vi.stubEnv('FMWEB_STAFF_SECRET', secret);
  });

  it('says the export is too large and nothing else when the reply crosses the bound', async () => {
    vi.mocked(staffList).mockResolvedValueOnce({ status: 'too-large' } as never);
    const response = await GET(new NextRequest('http://127.0.0.1:3000/api/staff/event-registration', {
      method: 'GET', headers: { host: '127.0.0.1:3000', cookie: `fmweb_preview=${session}; ${staffCookie()}` }
    }), context());
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: 'The export is too large to transfer at once.' });
  });

  it('says when the export is capped, and refuses an export without staff sign-in', async () => {
    vi.unstubAllEnvs();
    vi.stubEnv('FMWEB_PREVIEW_SESSION', session);
    vi.stubEnv('FMWEB_STAFF_SECRET', secret);
    const anonymous = await GET(new NextRequest('http://127.0.0.1:3000/api/staff/event-registration', {
      method: 'GET', headers: { host: '127.0.0.1:3000', cookie: `fmweb_preview=${session}` }
    }), context());
    expect(anonymous.status).toBe(401);

    vi.mocked(staffList).mockResolvedValueOnce({ status: 'ok', truncated: true, foundCount: 4312, records: [{ recordId: '1', values: { ' Full Name ': 'Ada' } }] });
    const capped = await GET(new NextRequest('http://127.0.0.1:3000/api/staff/event-registration', {
      method: 'GET', headers: { host: '127.0.0.1:3000', cookie: `fmweb_preview=${session}; ${staffCookie()}` }
    }), context());
    const cappedText = await capped.text();
    expect(cappedText).toContain('This export carries 1 submission of 4312.');
    // A whole export carries no such note: the note means the cap, and nothing else.
    vi.mocked(staffList).mockResolvedValueOnce({ status: 'ok', records: [{ recordId: '1', values: { ' Full Name ': 'Ada' } }] });
    const whole = await GET(new NextRequest('http://127.0.0.1:3000/api/staff/event-registration', {
      method: 'GET', headers: { host: '127.0.0.1:3000', cookie: `fmweb_preview=${session}; ${staffCookie()}` }
    }), context());
    expect(await whole.text()).not.toContain('This export stops');
    // And the export says "not enabled" when the preview carries no staff secret.
    vi.unstubAllEnvs();
    vi.stubEnv('FMWEB_PREVIEW_SESSION', session);
    const unconfigured = await GET(new NextRequest('http://127.0.0.1:3000/api/staff/event-registration', {
      method: 'GET', headers: { host: '127.0.0.1:3000', cookie: `fmweb_preview=${session}; ${staffCookie()}` }
    }), context());
    expect(unconfigured.status).toBe(503);
  });

  it('refuses unknown forms, unknown actions and oversized bodies', async () => {
    const cookie = { cookie: `fmweb_preview=${session}; ${staffCookie()}` };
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
      method: 'GET', headers: { host: '127.0.0.1:3000', cookie: `fmweb_preview=${session}; ${staffCookie()}` }
    }), context());
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toMatch(/^text\/csv/);
    expect(response.headers.get('content-disposition')).toContain('event-registration-submissions.csv');
    const text = await response.text();
    // The file carries whole values: the screen may summarise, the export must not cut.
    const long = 'x'.repeat(5000);
    vi.mocked(staffList).mockResolvedValueOnce({ status: 'ok', records: [{ recordId: '1', values: { ' Full Name ': long } }] });
    const full = await GET(new NextRequest('http://127.0.0.1:3000/api/staff/event-registration', {
      method: 'GET', headers: { host: '127.0.0.1:3000', cookie: `fmweb_preview=${session}; ${staffCookie()}` }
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

it('provides related group labels at sign-in and binds deployed staff get to the saved mappings', async () => {
  const app = eventRegistrationExample();
  app.definition.related = [{ id: 'phones', portal: 'Phones', label: 'Phone Numbers', helpText: '', minRows: 1, maxRows: 5,
    fields: [{ id: 'number', fmFieldName: 'Phones::Number', label: 'Number', kind: 'text', required: true, helpText: '', maxLength: 20 }] }];
  vi.spyOn(previewIntakes, 'load').mockResolvedValue(app);
  const signedIn = await POST(request({ action: 'signIn', password: secret }), context());
  expect(signedIn.status).toBe(200);
  expect((await signedIn.json()).related).toEqual([{ id: 'phones', label: 'Phone Numbers', fields: [{ id: 'number', label: 'Number' }] }]);
  vi.unstubAllEnvs();
  vi.stubEnv('FMWEB_DATA_API_URL', 'https://fm.example.invalid/fmi/data/vLatest');
  vi.stubEnv('FMWEB_DATA_DATABASE', 'Events');vi.stubEnv('FMWEB_DATA_USERNAME', 'portal-writer');vi.stubEnv('FMWEB_DATA_PASSWORD', 'pw');vi.stubEnv('FMWEB_STAFF_SECRET', secret);
  vi.mocked(deployStaffGet).mockResolvedValue({ status: 'ok', record: { recordId: '1', values: {}, related: { phones: [{ recordId: '168', values: { number: '555-0100' } }] } } });
  const cookie = { cookie: staffCookie() };
  const response = await POST(request({ action: 'get', recordId: '1' }, cookie), context());
  expect(response.status).toBe(200);
  expect((await response.json()).record.related.phones[0]).toEqual({ recordId: '168', values: { number: '555-0100' } });
  expect(deployStaffGet).toHaveBeenLastCalledWith(expect.anything(), app.layout.fmLayoutName, app.definition.fields, '1', undefined, app.definition);
  const edit = { action: 'edit', recordId: '1', modId: '2', values: { name: 'Ada', email: 'a@b.test', session: 'Morning' } };
  vi.mocked(deployStaffEdit).mockResolvedValue({ status: 'ok' });
  expect((await POST(request(edit, cookie), context())).status).toBe(200);
  expect((await POST(request({ ...edit, values: { ...edit.values, phones: [] } }, cookie), context())).status).toBe(422);
});

it('hands checkbox display to staff and normalizes their edit before the FileMaker write', async () => {
  vi.unstubAllEnvs();
  vi.stubEnv('FMWEB_DATA_API_URL', 'https://fm.example.invalid/fmi/data/vLatest');
  vi.stubEnv('FMWEB_DATA_DATABASE', 'Events');
  vi.stubEnv('FMWEB_DATA_USERNAME', 'portal-writer');
  vi.stubEnv('FMWEB_DATA_PASSWORD', 'pw');
  vi.stubEnv('FMWEB_STAFF_SECRET', secret);
  const app = eventRegistrationExample();
  const definition = { ...app.definition, fields: app.definition.fields.map((field) => field.id === 'session'
    ? { ...field, display: 'checkbox' as const }
    : field.id === 'notes' ? { ...field, showWhen: { fieldId: 'session', equals: 'Afternoon' } } : field) };
  vi.mocked(previewIntakes.load).mockResolvedValue({ ...app, definition });
  const signed = await POST(request({ action: 'signIn', password: secret }), context());
  expect(signed.status).toBe(200);
  expect(await signed.json()).toMatchObject({ fields: expect.arrayContaining([
    expect.objectContaining({ id: 'session', display: 'checkbox' }),
    expect.objectContaining({ id: 'notes', showWhen: { fieldId: 'session', equals: 'Afternoon' } })
  ]) });
  vi.mocked(deployStaffEdit).mockClear().mockResolvedValue({ status: 'ok', modId: '4' });
  const response = await POST(request({ action: 'edit', recordId: '1', modId: '3', values: {
    name: 'Ada', email: 'a@b.test', session: 'Morning\r\nAfternoon'
  } }, { cookie: staffCookie() }), context());
  expect(response.status).toBe(200);
  expect(deployStaffEdit).toHaveBeenCalledWith(expect.anything(), ' Registrations ', '1', '3', expect.objectContaining({ Session: 'Morning\rAfternoon' }));
});

describe('the opted-in staff grid of one published layout', () => {
  const gridCookie = (): { cookie: string } => ({ cookie: `fmweb_preview=${session}; ${staffCookie()}` });
  const cell = (patch: Record<string, unknown> = {}): Record<string, unknown> =>
    ({ action: 'editCell', recordId: '12', modId: '104', fieldId: 'score', value: '42', ...patch });
  const restorePreview = (): void => {
    vi.unstubAllEnvs();
    vi.stubEnv('FMWEB_PREVIEW_SESSION', session);
    vi.stubEnv('FMWEB_STAFF_SECRET', secret);
  };

  beforeEach(() => {
    vi.spyOn(previewIntakes, 'load').mockImplementation(async (id) =>
      id === 'contacts' ? contactsStaffGridExample()
        : id === 'event-registration' ? eventRegistrationExample() : undefined);
    vi.mocked(deployStaffEdit).mockClear();
    vi.mocked(staffEditCell).mockClear();
    vi.mocked(staffEditRecord).mockClear();
  });

  it('hands the author’s columns and the account’s write flag at sign-in', async () => {
    const signedIn = await POST(request({ action: 'signIn', password: secret }), context('contacts'));
    expect(signedIn.status).toBe(200);
    expect(await signedIn.json()).toMatchObject({
      status: 'ok',
      grid: { columns: ['FirstName', 'Amount', 'Display Name'] },
      canEdit: true
    });

    // A form that never opted in says nothing about a grid: the staff area stays the list.
    const plain = await (await POST(request({ action: 'signIn', password: secret }), context())).json() as Record<string, unknown>;
    expect(plain).not.toHaveProperty('grid');
    expect(plain).toHaveProperty('canEdit', true);
  });

  it('tells a view-only account that the grid is read-only', async () => {
    vi.stubEnv('FMWEB_STAFF_SECRET', '');
    vi.stubEnv('FMWEB_STAFF_ACCOUNTS', `staff=${secret}:edit,bob=${viewerSecret}:view`);
    const viewer = await POST(request({ action: 'signIn', password: viewerSecret }), context('contacts'));
    expect(await viewer.json()).toMatchObject({ canEdit: false, grid: { columns: ['FirstName', 'Amount', 'Display Name'] } });
    restorePreview();
  });

  it('writes exactly the one selected cell, with the record’s version', async () => {
    const response = await POST(request(cell(), gridCookie()), context('contacts'));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: 'ok', modId: '3' });
    // The cell travels by field id and value: no summary of the row goes with it, and the
    // whole-record handoff is not the path a cell takes.
    expect(vi.mocked(staffEditCell)).toHaveBeenCalledWith('contacts', '12', '104', 'score', '42');
    expect(vi.mocked(staffEditRecord)).not.toHaveBeenCalled();
  });

  it('refuses a cell outside the author’s columns and a field the form does not map', async () => {
    // Status is a published input the author did not select; Display Name is a column with no
    // input behind it; the third names nothing at all.
    for (const fieldId of ['status', 'display-name', 'no-such-field']) {
      const refused = await POST(request(cell({ fieldId }), gridCookie()), context('contacts'));
      expect(refused.status, fieldId).toBe(403);
      expect(await refused.json()).toMatchObject({ error: expect.stringContaining('not editable through the grid') });
    }
    expect(vi.mocked(staffEditCell)).not.toHaveBeenCalled();
    expect(vi.mocked(staffEditRecord)).not.toHaveBeenCalled();
  });

  it('refuses a value the field’s own rules refuse, without writing', async () => {
    const cases: Array<[Record<string, unknown>, string]> = [
      [cell({ value: '2.5' }), 'value'],
      [cell({ value: 'abc' }), 'value'],
      [cell({ fieldId: 'name', value: '   ' }), 'required'],
      [cell({ fieldId: 'name', value: 'x'.repeat(121) }), 'length']
    ];
    for (const [payload, code] of cases) {
      const refused = await POST(request(payload, gridCookie()), context('contacts'));
      expect(refused.status, code).toBe(422);
      expect(await refused.json()).toMatchObject({ status: 'invalid', errors: [expect.objectContaining({ code })] });
    }
    expect(vi.mocked(staffEditCell)).not.toHaveBeenCalled();
  });

  it('refuses a payload that carries more than the one cell', async () => {
    const extra = await POST(request(cell({ values: { name: 'Ada' } }), gridCookie()), context('contacts'));
    expect(extra.status).toBe(400);
    expect(vi.mocked(staffEditCell)).not.toHaveBeenCalled();
  });

  it('keeps a view-only account away from the cell', async () => {
    vi.stubEnv('FMWEB_STAFF_SECRET', '');
    vi.stubEnv('FMWEB_STAFF_ACCOUNTS', `staff=${secret}:edit,bob=${viewerSecret}:view`);
    const refused = await POST(request(cell(), { cookie: `fmweb_preview=${session}; ${viewerCookie()}` }), context('contacts'));
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ error: expect.stringContaining('read the records but not change') });
    expect(vi.mocked(staffEditCell)).not.toHaveBeenCalled();
    restorePreview();
  });

  it('passes a stale version through as the conflict the screen keeps its draft for', async () => {
    vi.mocked(staffEditCell).mockResolvedValueOnce({ status: 'conflict' });
    const conflict = await POST(request(cell(), gridCookie()), context('contacts'));
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toEqual({ status: 'conflict' });
  });

  it('writes the selected cell through the deployment adapter when the host configures its own account', async () => {
    vi.unstubAllEnvs();
    vi.stubEnv('FMWEB_DATA_API_URL', 'https://fm.example.invalid/fmi/data/vLatest');
    vi.stubEnv('FMWEB_DATA_DATABASE', 'Events');
    vi.stubEnv('FMWEB_DATA_USERNAME', 'portal-writer');
    vi.stubEnv('FMWEB_DATA_PASSWORD', 'pw');
    vi.stubEnv('FMWEB_STAFF_SECRET', secret);
    const forget = vi.spyOn(portalSource, 'forgetPortalRecords');
    vi.mocked(deployStaffEdit).mockResolvedValue({ status: 'ok', modId: '9' });

    const response = await POST(request(cell(), { cookie: staffCookie() }), context('contacts'));
    expect(response.status).toBe(200);
    // One field reaches the Data API: the cell's own field and checked value, nothing else.
    expect(vi.mocked(deployStaffEdit)).toHaveBeenCalledWith(
      expect.anything(), 'Contacts', '12', '104', { Amount: 42 }
    );
    expect(staffEditCell).not.toHaveBeenCalled();
    expect(forget).toHaveBeenLastCalledWith('contacts');

    vi.mocked(deployStaffEdit).mockResolvedValueOnce({ status: 'conflict' });
    const conflict = await POST(request(cell(), { cookie: staffCookie() }), context('contacts'));
    expect(conflict.status).toBe(409);
    restorePreview();
  });
});

describe('the opted-in staff dashboard of one published layout', () => {
  const dashCookie = (): { cookie: string } => ({ cookie: `fmweb_preview=${session}; ${staffCookie()}` });
  const deployEnv = (): void => {
    vi.stubEnv('FMWEB_DATA_API_URL', 'https://fm.example.invalid/fmi/data/vLatest');
    vi.stubEnv('FMWEB_DATA_DATABASE', 'Events');
    vi.stubEnv('FMWEB_DATA_USERNAME', 'portal-writer');
    vi.stubEnv('FMWEB_DATA_PASSWORD', 'pw');
  };
  const summaryFor = (filter?: string) => {
    const rows = contactsStaffGridRecords().filter((row) => !filter || row.values.Status === filter);
    const groups = ['Lead', 'Active', 'Closed'].filter((status) => rows.some((row) => row.values.Status === status)).map((status) => ({
      key: status,
      label: status,
      count: rows.filter((row) => row.values.Status === status).length,
      total: rows.filter((row) => row.values.Status === status).reduce((sum, row) => sum + Number(row.values.Amount), 0)
    })).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
    return {
      matched: rows.length,
      total: rows.reduce((sum, row) => sum + Number(row.values.Amount), 0),
      missingAmounts: 0,
      invalidAmounts: 0,
      groups
    };
  };

  beforeEach(() => {
    vi.spyOn(previewIntakes, 'load').mockImplementation(async (id) =>
      id === 'contacts' ? contactsStaffGridExample()
        : id === 'event-registration' ? eventRegistrationExample() : undefined);
    vi.mocked(deployStaffDashboard).mockReset().mockResolvedValue({
      status: 'ok', complete: true, rows: contactsStaffGridRecords(), foundCount: 30
    });
    vi.mocked(staffDashboard).mockReset().mockImplementation(async (_id, filter) => ({
      status: 'ok', summary: summaryFor(filter)
    }));
  });

  it('hands the dashboard config at sign-in only to forms that opted in', async () => {
    const signedIn = await POST(request({ action: 'signIn', password: secret }), context('contacts'));
    expect(await signedIn.json()).toMatchObject({
      status: 'ok',
      dashboard: {
        sumFieldId: 'score',
        groupFieldId: 'status',
        filterFieldId: 'status',
        sumLabel: 'Score',
        groupLabel: 'Status',
        filterLabel: 'Status',
        filterMaxLength: 40
      }
    });
    const plain = await (await POST(request({ action: 'signIn', password: secret }), context())).json() as Record<string, unknown>;
    expect(plain).not.toHaveProperty('dashboard');
    const refused = await POST(request({ action: 'dashboard' }, dashCookie()), context());
    expect(refused.status).toBe(404);
    expect(deployStaffDashboard).not.toHaveBeenCalled();
    expect(staffDashboard).not.toHaveBeenCalled();
  });

  it('refuses a signed-out caller before reading anything', async () => {
    const response = await POST(request({ action: 'dashboard' }), context('contacts'));
    expect(response.status).toBe(401);
    expect(deployStaffDashboard).not.toHaveBeenCalled();
    expect(staffDashboard).not.toHaveBeenCalled();
  });

  it('aggregates the complete read on the server and returns only aggregates', async () => {
    deployEnv();
    const response = await POST(request({ action: 'dashboard' }, dashCookie()), context('contacts'));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toEqual({ status: 'ok', summary: summaryFor() });
    expect(body).not.toHaveProperty('records');
    expect(vi.mocked(deployStaffDashboard)).toHaveBeenCalledWith(
      expect.anything(), 'Contacts', [{ fmFieldName: 'Amount' }, { fmFieldName: 'Status' }]
    );
    expect(staffDashboard).not.toHaveBeenCalled();
  });

  it('applies the exact-match filter to all three figures and validates filter bounds', async () => {
    deployEnv();
    vi.mocked(deployStaffDashboard).mockImplementation(async (_config, _layout, _fields) => ({
      status: 'ok', complete: true, rows: contactsStaffGridRecords(), foundCount: 30
    }));
    // The deployed reader returns all rows; the route filters before summarizing.
    const filtered = await POST(request({ action: 'dashboard', filter: 'Lead' }, dashCookie()), context('contacts'));
    expect(await filtered.json()).toEqual({ status: 'ok', summary: summaryFor('Lead') });

    for (const filter of ['x'.repeat(41), 'a\0b']) {
      const bad = await POST(request({ action: 'dashboard', filter }, dashCookie()), context('contacts'));
      expect(bad.status).toBe(422);
    }
    const wrongType = await POST(request({ action: 'dashboard', filter: 42 }, dashCookie()), context('contacts'));
    expect(wrongType.status).toBe(400);
    expect(deployStaffDashboard).toHaveBeenCalledTimes(1);
  });

  it('says unavailable rather than guessing when the read is incomplete or fails', async () => {
    deployEnv();
    vi.mocked(deployStaffDashboard).mockResolvedValueOnce({ status: 'ok', complete: false, rows: [], foundCount: 12000 });
    const incomplete = await POST(request({ action: 'dashboard' }, dashCookie()), context('contacts'));
    expect(incomplete.status).toBe(200);
    expect(await incomplete.json()).toMatchObject({ status: 'unavailable' });

    vi.mocked(deployStaffDashboard).mockResolvedValueOnce({ status: 'uncertain' });
    const failed = await POST(request({ action: 'dashboard' }, dashCookie()), context('contacts'));
    expect(failed.status).toBe(200);
    expect(await failed.json()).toMatchObject({ status: 'unavailable' });
  });

  it('says unavailable rather than sending a total that cannot be a number', async () => {
    deployEnv();
    vi.mocked(deployStaffDashboard).mockResolvedValueOnce({
      status: 'ok',
      complete: true,
      rows: [
        { recordId: '1', values: { Amount: '1e308', Status: 'Active' } },
        { recordId: '2', values: { Amount: '1e308', Status: 'Active' } }
      ],
      foundCount: 2
    });
    const response = await POST(request({ action: 'dashboard' }, dashCookie()), context('contacts'));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: 'unavailable' });
  });

  it('hands the preview bridge the dashboard request and its filter', async () => {
    const response = await POST(request({ action: 'dashboard', filter: 'Closed' }, dashCookie()), context('contacts'));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: 'ok', summary: summaryFor('Closed') });
    expect(vi.mocked(staffDashboard)).toHaveBeenCalledWith('contacts', 'Closed');
    expect(deployStaffDashboard).not.toHaveBeenCalled();
  });
});

it('tells the staff page which question is a signature', async () => {
  const app = eventRegistrationExample();
  const first = app.definition.fields[0]!;
  app.definition = { ...app.definition, fields: [...app.definition.fields, { ...first, id: 'mark', fmFieldName: 'Mark', kind: 'file', required: false, signature: true }] };
  vi.spyOn(previewIntakes, 'load').mockResolvedValue(app);
  const { fields } = await (await POST(request({ action: 'signIn', password: secret }), context('event-registration'))).json() as { fields: Array<{ id: string; signature?: true }> };
  expect(fields.filter((field) => field.signature).map((field) => field.id)).toEqual(['mark']);
});

describe('staff workspaces', () => {
  const aliceSecret = 'a'.repeat(64);
  const bobSecret = 'b'.repeat(64);
  const carolSecret = 'c'.repeat(64);
  const cookieFor = (name: string, secret: string, role: 'edit' | 'view'): { cookie: string } => ({
    cookie: `fmweb_preview=${session}; ${staffSessionCookie(issueStaffSession({ name, secret, role })).split(';')[0]!}`
  });
  const namedApp = (id: string, title: string) => {
    const app = eventRegistrationExample();
    app.definition = { ...app.definition, id, title };
    return app;
  };
  const writeManifest = async (accounts: string[] = ['alice', 'carol']): Promise<string> => {
    const { mkdtemp, writeFile } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const path = await import('node:path');
    const dir = await mkdtemp(path.join(tmpdir(), 'fmweb-ws-route-'));
    const file = path.join(dir, 'workspaces.json');
    await writeFile(file, JSON.stringify({
      version: 1,
      workspaces: [
        { id: 'dispatch', title: 'Dispatch', accounts: ['alice', 'carol'], views: ['dispatch-jobs', 'shared-map'] },
        { id: 'office', title: 'Office', accounts: ['bob'], views: ['office-invoices', 'shared-map'] }
      ]
    }));
    if (accounts.length === 1 && accounts[0] === 'revoke-alice') {
      await writeFile(file, JSON.stringify({
        version: 1,
        workspaces: [
          { id: 'dispatch', title: 'Dispatch', accounts: ['carol'], views: ['dispatch-jobs', 'shared-map'] },
          { id: 'office', title: 'Office', accounts: ['bob'], views: ['office-invoices', 'shared-map'] }
        ]
      }));
    }
    vi.stubEnv('FMWEB_WORKSPACES_FILE', file);
    return file;
  };

  beforeEach(() => {
    vi.stubEnv('FMWEB_STAFF_SECRET', '');
    vi.stubEnv('FMWEB_STAFF_ACCOUNTS', `alice=${aliceSecret}:edit,bob=${bobSecret}:edit,carol=${carolSecret}:view`);
    vi.spyOn(previewIntakes, 'load').mockImplementation(async (id) => {
      if (id === 'dispatch-jobs') return namedApp('dispatch-jobs', 'Dispatch jobs');
      if (id === 'office-invoices') return namedApp('office-invoices', 'Office invoices');
      if (id === 'shared-map') return namedApp('shared-map', 'Shared map');
      if (id === 'event-registration') return eventRegistrationExample();
      return undefined;
    });
    vi.mocked(deployStaffList).mockClear().mockResolvedValue({ status: 'ok', records: [] });
    vi.mocked(deployStaffGet).mockClear().mockResolvedValue({ status: 'ok', record: { recordId: '1', modId: '2', values: { ' Full Name ': 'Ada', Session: 'Morning' } } });
    vi.mocked(deployStaffEdit).mockClear().mockResolvedValue({ status: 'ok', modId: '3' });
    vi.mocked(deployStaffDashboard).mockClear().mockResolvedValue({ status: 'ok', complete: true, rows: [] });
  });

  it('denies a user without the grant across sign-in, list, detail, write, cell, dashboard and CSV', async () => {
    await writeManifest();
    const bob = cookieFor('bob', bobSecret, 'edit');
    const editValues = { name: 'Grace', email: 'g@b.test', session: 'Morning', notes: '' };

    const signIn = await POST(request({ action: 'signIn', password: bobSecret }, bob), context('dispatch-jobs'));
    expect(signIn.status).toBe(403);
    expect(JSON.stringify(await signIn.json())).not.toContain('fields');

    expect((await POST(request({ action: 'list' }, bob), context('dispatch-jobs'))).status).toBe(403);
    expect((await POST(request({ action: 'get', recordId: '1' }, bob), context('dispatch-jobs'))).status).toBe(403);
    expect((await POST(request({ action: 'edit', recordId: '1', modId: '2', values: editValues }, bob), context('dispatch-jobs'))).status).toBe(403);
    expect((await POST(request({ action: 'editCell', recordId: '1', modId: '2', fieldId: 'name', value: 'Grace' }, bob), context('dispatch-jobs'))).status).toBe(403);
    expect((await POST(request({ action: 'dashboard' }, bob), context('dispatch-jobs'))).status).toBe(403);
    expect((await GET(request({}, bob), context('dispatch-jobs'))).status).toBe(403);
    expect(deployStaffList).not.toHaveBeenCalled();
    expect(deployStaffGet).not.toHaveBeenCalled();
    expect(deployStaffEdit).not.toHaveBeenCalled();
    expect(deployStaffDashboard).not.toHaveBeenCalled();
    expect(staffList).not.toHaveBeenCalled();

    // Bob's own private view and a shared view both open for Bob.
    expect((await POST(request({ action: 'list' }, bob), context('office-invoices'))).status).toBe(200);
    expect((await POST(request({ action: 'list' }, bob), context('shared-map'))).status).toBe(200);
    // Alice opens Dispatch and the shared view, and an unrestricted view keeps its old behavior.
    const alice = cookieFor('alice', aliceSecret, 'edit');
    expect((await POST(request({ action: 'list' }, alice), context('dispatch-jobs'))).status).toBe(200);
    expect((await POST(request({ action: 'list' }, alice), context('shared-map'))).status).toBe(200);
    expect((await POST(request({ action: 'list' }, bob), context('event-registration'))).status).toBe(200);
  });

  it('never turns a view-only account into an editor through a workspace grant', async () => {
    await writeManifest();
    const carol = cookieFor('carol', carolSecret, 'view');
    expect((await POST(request({ action: 'list' }, carol), context('dispatch-jobs'))).status).toBe(200);
    const edited = await POST(request({
      action: 'edit', recordId: '1', modId: '2',
      values: { name: 'Grace', email: 'g@b.test', session: 'Morning', notes: '' }
    }, carol), context('dispatch-jobs'));
    expect(edited.status).toBe(403);
    expect(deployStaffEdit).not.toHaveBeenCalled();
  });

  it('applies a removed grant to an existing session on its next request', async () => {
    await writeManifest();
    const alice = cookieFor('alice', aliceSecret, 'edit');
    expect((await POST(request({ action: 'list' }, alice), context('dispatch-jobs'))).status).toBe(200);
    expect((await GET(request({}, alice), context('dispatch-jobs'))).status).toBe(200);

    await writeManifest(['revoke-alice']);
    expect((await POST(request({ action: 'list' }, alice), context('dispatch-jobs'))).status).toBe(403);
    expect((await POST(request({ action: 'get', recordId: '1' }, alice), context('dispatch-jobs'))).status).toBe(403);
    expect((await GET(request({}, alice), context('dispatch-jobs'))).status).toBe(403);
  });

  it('fails closed when the workspace manifest is invalid', async () => {
    const { mkdtemp, writeFile } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const path = await import('node:path');
    const file = path.join(await mkdtemp(path.join(tmpdir(), 'fmweb-ws-bad-')), 'workspaces.json');
    await writeFile(file, '{"version":1,"workspaces":[],"restrictedViews":["orphan"]}');
    vi.stubEnv('FMWEB_WORKSPACES_FILE', file);
    const bob = cookieFor('bob', bobSecret, 'edit');
    expect((await POST(request({ action: 'list' }, bob), context('event-registration'))).status).toBe(503);
    expect((await GET(request({}, bob), context('event-registration'))).status).toBe(503);
    expect(deployStaffList).not.toHaveBeenCalled();
  });
});

describe('the opted-in staff timeline of one published layout', () => {
  const timelineRows = [
    { recordId: '1', values: { ' Full Name ': 'Long project', Starts: '2026-11-20', Ends: '2026-12-05' } },
    { recordId: '2', values: { ' Full Name ': 'Workshop', Starts: '2026-12-03', Ends: '2026-12-04' } },
    { recordId: '3', values: { ' Full Name ': 'Broken', Starts: '2026-12-10', Ends: '2026-12-09' } }
  ];
  const timelineApp = () => {
    const app = eventRegistrationExample();
    app.definition = {
      ...app.definition,
      id: 'projects',
      fields: [
        ...app.definition.fields,
        { id: 'starts', fmFieldName: 'Starts', label: 'Starts', kind: 'date', required: false, helpText: '', maxLength: 10 },
        { id: 'ends', fmFieldName: 'Ends', label: 'Ends', kind: 'date', required: false, helpText: '', maxLength: 10 }
      ],
      staffTimeline: { labelFieldId: 'name', startFieldId: 'starts', endFieldId: 'ends' }
    };
    return app;
  };
  const cookie = { cookie: `fmweb_preview=${session}; ${staffCookie()}` };

  beforeEach(() => {
    vi.spyOn(previewIntakes, 'load').mockImplementation(async (id) =>
      id === 'projects' ? timelineApp() : id === 'event-registration' ? eventRegistrationExample() : undefined);
    vi.mocked(deployStaffTimeline).mockReset().mockResolvedValue({
      status: 'ok', complete: true, rows: timelineRows, foundCount: 3
    });
    vi.mocked(staffTimeline).mockReset().mockResolvedValue({
      status: 'ok',
      timeline: {
        scale: 'month',
        range: { start: '2026-12-01', end: '2026-12-31', days: 31 },
        items: [],
        skipped: 1,
        outsideRange: 0
      }
    });
  });

  it('hands timeline config at sign-in only to opted-in forms and refuses signed-out callers', async () => {
    const signedIn = await POST(request({ action: 'signIn', password: secret }), context('projects'));
    expect(await signedIn.json()).toMatchObject({
      status: 'ok',
      timeline: {
        labelFieldId: 'name',
        startFieldId: 'starts',
        endFieldId: 'ends',
        labelLabel: 'Your name',
        startLabel: 'Starts',
        endLabel: 'Ends'
      }
    });
    const plain = await (await POST(request({ action: 'signIn', password: secret }), context())).json() as Record<string, unknown>;
    expect(plain).not.toHaveProperty('timeline');
    expect((await POST(request({ action: 'timeline' }, cookie), context())).status).toBe(404);
    expect((await POST(request({ action: 'timeline' }), context('projects'))).status).toBe(401);
    expect(deployStaffTimeline).not.toHaveBeenCalled();
    expect(staffTimeline).not.toHaveBeenCalled();
  });

  it('validates scale and anchorDay, clips ranges on the server, and never returns raw rows', async () => {
    vi.stubEnv('FMWEB_DATA_API_URL', 'https://fm.example.invalid/fmi/data/vLatest');
    vi.stubEnv('FMWEB_DATA_DATABASE', 'Events');
    vi.stubEnv('FMWEB_DATA_USERNAME', 'portal-writer');
    vi.stubEnv('FMWEB_DATA_PASSWORD', 'pw');
    const badScale = await POST(request({ action: 'timeline', scale: 'year' }, cookie), context('projects'));
    expect(badScale.status).toBe(422);
    const badDay = await POST(request({ action: 'timeline', anchorDay: '2026-02-30' }, cookie), context('projects'));
    expect(badDay.status).toBe(422);
    expect(deployStaffTimeline).not.toHaveBeenCalled();

    const response = await POST(request({ action: 'timeline', anchorDay: '2026-12-18', scale: 'month' }, cookie), context('projects'));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.status).toBe('ok');
    expect(body).not.toHaveProperty('rows');
    expect(body).not.toHaveProperty('records');
    expect(body.timeline.range).toEqual({ start: '2026-12-01', end: '2026-12-31', days: 31 });
    expect(body.timeline.skipped).toBe(1);
    expect(body.timeline.items.map((item: { recordId: string }) => item.recordId)).toEqual(['1', '2']);
    expect(body.timeline.items[0]).toMatchObject({ clippedStart: true, leftPercent: 0, label: 'Long project' });
    expect(vi.mocked(deployStaffTimeline)).toHaveBeenCalledWith(
      expect.anything(), ' Registrations ',
      [{ fmFieldName: ' Full Name ' }, { fmFieldName: 'Starts' }, { fmFieldName: 'Ends' }]
    );
  });

  it('reports unavailable on an incomplete read and hands the preview bridge its range options', async () => {
    vi.stubEnv('FMWEB_DATA_API_URL', 'https://fm.example.invalid/fmi/data/vLatest');
    vi.stubEnv('FMWEB_DATA_DATABASE', 'Events');
    vi.stubEnv('FMWEB_DATA_USERNAME', 'portal-writer');
    vi.stubEnv('FMWEB_DATA_PASSWORD', 'pw');
    vi.mocked(deployStaffTimeline).mockResolvedValueOnce({ status: 'ok', complete: false, rows: [], foundCount: 12000 });
    const incomplete = await POST(request({ action: 'timeline' }, cookie), context('projects'));
    expect(await incomplete.json()).toMatchObject({ status: 'unavailable' });

    vi.unstubAllEnvs();
    vi.stubEnv('FMWEB_PREVIEW_SESSION', session);
    vi.stubEnv('FMWEB_STAFF_SECRET', secret);
    const preview = await POST(request({ action: 'timeline', anchorDay: '2026-12-14', scale: 'week' }, cookie), context('projects'));
    expect(preview.status).toBe(200);
    expect(vi.mocked(staffTimeline)).toHaveBeenCalledWith('projects', { anchorDay: '2026-12-14', scale: 'week' });
    expect(deployStaffTimeline).toHaveBeenCalledTimes(1);
  });
});

describe('the opted-in staff calendar of one published layout', () => {
  const calendarRows = [
    { recordId: '1', values: { ' Full Name ': 'One day', Starts: '2026-12-15', Ends: '' } },
    { recordId: '2', values: { ' Full Name ': 'Year end close', Starts: '2026-12-30', Ends: '2027-01-02' } },
    { recordId: '3', values: { ' Full Name ': 'Inverted', Starts: '2026-12-12', Ends: '2026-12-11' } }
  ];
  const calendarApp = (withEnd = true) => {
    const app = eventRegistrationExample();
    app.definition = {
      ...app.definition,
      id: 'projects',
      fields: [
        ...app.definition.fields,
        { id: 'starts', fmFieldName: 'Starts', label: 'Starts', kind: 'date', required: false, helpText: '', maxLength: 10 },
        ...(withEnd
          ? [{ id: 'ends', fmFieldName: 'Ends', label: 'Ends', kind: 'date' as const, required: false, helpText: '', maxLength: 10 }]
          : [])
      ],
      staffCalendar: { labelFieldId: 'name', startFieldId: 'starts', ...(withEnd ? { endFieldId: 'ends' } : {}) }
    };
    return app;
  };
  const cookie = { cookie: `fmweb_preview=${session}; ${staffCookie()}` };

  beforeEach(() => {
    vi.spyOn(previewIntakes, 'load').mockImplementation(async (id) =>
      id === 'projects' || id === 'projects-start'
        ? calendarApp(id === 'projects')
        : id === 'event-registration' ? eventRegistrationExample() : undefined);
    vi.mocked(deployStaffCalendar).mockReset().mockResolvedValue({
      status: 'ok', complete: true, rows: calendarRows, foundCount: 3
    });
    vi.mocked(staffCalendar).mockReset().mockResolvedValue({
      status: 'ok',
      calendar: {
        month: { start: '2026-12-01', end: '2026-12-31', days: 31 },
        events: [],
        skipped: 1,
        outsideRange: 1
      }
    });
  });

  it('hands calendar config at sign-in only to opted-in forms, supports an omitted end date, and refuses signed-out callers', async () => {
    const signedIn = await POST(request({ action: 'signIn', password: secret }), context('projects'));
    expect(await signedIn.json()).toMatchObject({
      status: 'ok',
      calendar: {
        labelFieldId: 'name',
        startFieldId: 'starts',
        endFieldId: 'ends',
        labelLabel: 'Your name',
        startLabel: 'Starts',
        endLabel: 'Ends'
      }
    });
    const startOnly = await POST(request({ action: 'signIn', password: secret }), context('projects-start'));
    const startBody = await startOnly.json() as { calendar?: Record<string, unknown> };
    expect(startBody.calendar).toMatchObject({
      labelFieldId: 'name',
      startFieldId: 'starts',
      labelLabel: 'Your name',
      startLabel: 'Starts'
    });
    expect(startBody.calendar).not.toHaveProperty('endFieldId');
    const plain = await (await POST(request({ action: 'signIn', password: secret }), context())).json() as Record<string, unknown>;
    expect(plain).not.toHaveProperty('calendar');
    expect((await POST(request({ action: 'calendar' }, cookie), context())).status).toBe(404);
    expect((await POST(request({ action: 'calendar' }), context('projects'))).status).toBe(401);
    expect(deployStaffCalendar).not.toHaveBeenCalled();
    expect(staffCalendar).not.toHaveBeenCalled();
  });

  it('validates monthAnchor, builds the month on the server, and never returns raw rows', async () => {
    vi.stubEnv('FMWEB_DATA_API_URL', 'https://fm.example.invalid/fmi/data/vLatest');
    vi.stubEnv('FMWEB_DATA_DATABASE', 'Events');
    vi.stubEnv('FMWEB_DATA_USERNAME', 'portal-writer');
    vi.stubEnv('FMWEB_DATA_PASSWORD', 'pw');
    const badDay = await POST(request({ action: 'calendar', monthAnchor: '2026-02-30' }, cookie), context('projects'));
    expect(badDay.status).toBe(422);
    expect(deployStaffCalendar).not.toHaveBeenCalled();

    const response = await POST(request({ action: 'calendar', monthAnchor: '2026-12-18' }, cookie), context('projects'));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.status).toBe('ok');
    expect(body).not.toHaveProperty('rows');
    expect(body).not.toHaveProperty('records');
    expect(body.calendar.month).toEqual({ start: '2026-12-01', end: '2026-12-31', days: 31 });
    expect(body.calendar.skipped).toBe(1);
    expect(body.calendar.events.map((event: { recordId: string }) => event.recordId)).toEqual(['1', '2']);
    expect(body.calendar.events[1]).toMatchObject({ clippedStart: false, clippedEnd: true });
    expect(vi.mocked(deployStaffCalendar)).toHaveBeenCalledWith(
      expect.anything(), ' Registrations ',
      [{ fmFieldName: ' Full Name ' }, { fmFieldName: 'Starts' }, { fmFieldName: 'Ends' }]
    );

    // A start-only calendar never reads an end field and treats events as single days.
    const single = await POST(request({ action: 'calendar', monthAnchor: '2026-12-18' }, cookie), context('projects-start'));
    expect(single.status).toBe(200);
    const singleBody = await single.json();
    expect(singleBody.calendar.events.map((event: { recordId: string }) => event.recordId)).toEqual(['3', '1', '2']);
    expect(singleBody.calendar.skipped).toBe(0);
    expect(singleBody.calendar.events[0]).toMatchObject({ start: '2026-12-12', end: '2026-12-12' });
    expect(vi.mocked(deployStaffCalendar)).toHaveBeenLastCalledWith(
      expect.anything(), ' Registrations ',
      [{ fmFieldName: ' Full Name ' }, { fmFieldName: 'Starts' }]
    );
  });

  it('reports unavailable on an incomplete read, hands the preview bridge its month anchor, and refuses a view-only move', async () => {
    vi.stubEnv('FMWEB_DATA_API_URL', 'https://fm.example.invalid/fmi/data/vLatest');
    vi.stubEnv('FMWEB_DATA_DATABASE', 'Events');
    vi.stubEnv('FMWEB_DATA_USERNAME', 'portal-writer');
    vi.stubEnv('FMWEB_DATA_PASSWORD', 'pw');
    vi.mocked(deployStaffCalendar).mockResolvedValueOnce({ status: 'ok', complete: false, rows: [], foundCount: 12000 });
    const incomplete = await POST(request({ action: 'calendar' }, cookie), context('projects'));
    expect(await incomplete.json()).toMatchObject({ status: 'unavailable' });

    vi.unstubAllEnvs();
    vi.stubEnv('FMWEB_PREVIEW_SESSION', session);
    vi.stubEnv('FMWEB_STAFF_SECRET', secret);
    vi.stubEnv('FMWEB_STAFF_ACCOUNTS', `bob=${viewerSecret}:view`);
    const preview = await POST(request({ action: 'calendar', monthAnchor: '2026-12-18' }, cookie), context('projects'));
    expect(preview.status).toBe(200);
    expect(vi.mocked(staffCalendar)).toHaveBeenCalledWith('projects', { monthAnchor: '2026-12-18' });
    expect(deployStaffCalendar).toHaveBeenCalledTimes(1);

    const move = { action: 'moveEvent', recordId: '1', start: '2026-12-15', end: '2026-12-15', days: 1 };
    vi.mocked(staffMoveEvent).mockReset().mockResolvedValue({ status: 'conflict' });
    const refused = await POST(request(move, { cookie: `fmweb_preview=${session}; ${viewerCookie()}` }), context('projects'));
    expect(staffMoveEvent).not.toHaveBeenCalled();
    expect(refused.status).toBe(403);
    expect(vi.mocked(deployStaffEdit)).not.toHaveBeenCalled();
    expect(vi.mocked(staffEditRecord)).not.toHaveBeenCalled();

    // The preview passes an editor's move to the extension as it came, and its answer back.
    vi.stubEnv('FMWEB_STAFF_ACCOUNTS', '');
    const passed = await POST(request(move, cookie), context('projects'));
    expect(passed.status).toBe(409);
    expect(staffMoveEvent).toHaveBeenCalledWith('projects', '1', { start: '2026-12-15', end: '2026-12-15', days: 1 });
  });

  it('writes only the two dates of a published move, with the version it just read, and refuses a changed record', async () => {
    vi.stubEnv('FMWEB_DATA_API_URL', 'https://fm.example.invalid/fmi/data/vLatest');
    vi.stubEnv('FMWEB_DATA_DATABASE', 'Events');
    vi.stubEnv('FMWEB_DATA_USERNAME', 'portal-writer');
    vi.stubEnv('FMWEB_DATA_PASSWORD', 'pw');
    const stored = (Starts: string, Ends: string) => ({
      status: 'ok' as const, record: { recordId: '1', modId: '9', values: { ' Full Name ': 'Ada', Notes: 'long text', Starts, Ends } }
    });
    vi.mocked(deployStaffEdit).mockReset().mockResolvedValue({ status: 'ok', modId: '10' });
    const move = { action: 'moveEvent', recordId: '1', start: '2026-12-15', end: '2026-12-16', days: 1 };

    vi.mocked(deployStaffGet).mockReset().mockResolvedValueOnce(stored('2026-12-20', '2026-12-21'));
    const changed = await POST(request(move, cookie), context('projects'));
    expect(changed.status).toBe(409);
    expect(await changed.json()).toEqual({ status: 'conflict' });
    vi.mocked(deployStaffGet).mockResolvedValueOnce({ status: 'uncertain' });
    expect((await POST(request(move, cookie), context('projects'))).status).toBe(422);
    expect((await POST(request({ ...move, days: 3 }, cookie), context('projects'))).status).toBe(400);
    expect((await POST(request(move, cookie), context())).status).toBe(404);
    expect(deployStaffEdit).not.toHaveBeenCalled();

    vi.mocked(deployStaffGet).mockResolvedValueOnce(stored('2026-12-15', '2026-12-16'));
    expect((await POST(request(move, cookie), context('projects'))).status).toBe(200);
    expect(deployStaffEdit).toHaveBeenCalledTimes(1);
    expect(deployStaffEdit).toHaveBeenCalledWith(expect.anything(), ' Registrations ', '1', '9',
      { Starts: '2026-12-16', Ends: '2026-12-17' });
  });
});
