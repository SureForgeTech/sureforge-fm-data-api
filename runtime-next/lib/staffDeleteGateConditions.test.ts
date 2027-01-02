import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { previewIntakes } from './intake-registry';
import { contactsStaffGridExample } from '@fmweb/shared';
import { issueStaffSession, staffSessionCookie } from './staff-session';
import { staffDeleteRefusal } from './filemaker-deploy';
import { POST } from '../app/api/staff/[id]/route';

// Every condition of the delete contract met, so the refusal that comes back names the one
// condition that is not. The gate answers with the reason and the route never reaches an
// adapter, so these are the only words a caller hears.
const enabled = { FMWEB_STAFF_DELETE_ENABLED: '1' };
const met = {
  role: 'edit' as const,
  changesAllowed: true,
  hasDestinationLayout: true,
  recordId: '1',
  modId: '2'
};

describe('the staff delete gate conditions', () => {
  it('refuses a delete when the account may not change records', () => {
    // The form is read-only: the account may read the records and change nothing, so the
    // delete is refused with that reason and not with a later one.
    expect(staffDeleteRefusal({ ...met, changesAllowed: false }, enabled))
      .toBe('These records can be read but not changed here.');
  });

  it('refuses a delete when the form has no FileMaker layout to delete from', () => {
    expect(staffDeleteRefusal({ ...met, hasDestinationLayout: false }, enabled))
      .toBe('This form has no FileMaker layout to delete from.');
  });
});

describe('the staff delete route, read-only form', () => {
  const session = 's'.repeat(64);
  const secret = 'k'.repeat(64);
  const context = () => ({ params: Promise.resolve({ id: 'contacts' }) });
  const editorCookie = () => ({
    cookie: 'fmweb_preview=' + session + '; ' + staffSessionCookie(issueStaffSession({ name: 'staff', secret, role: 'edit' })).split(';')[0]!
  });
  const request = (body: unknown, headers: Record<string, string> = {}) =>
    new NextRequest('http://127.0.0.1:3000/api/staff/contacts', {
      method: 'POST',
      headers: { host: '127.0.0.1:3000', origin: 'http://127.0.0.1:3000', 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body)
    });

  beforeEach(() => {
    vi.stubEnv('FMWEB_PREVIEW_SESSION', session);
    vi.stubEnv('FMWEB_STAFF_SECRET', secret);
    // The host opts in, so the refusal that comes back is the one about the form and not
    // the one about the opt-in.
    vi.stubEnv('FMWEB_STAFF_DELETE_ENABLED', '1');
    const app = contactsStaffGridExample();
    vi.spyOn(previewIntakes, 'load').mockResolvedValue({
      ...app,
      definition: { ...app.definition, recordUse: 'read-only' }
    });
  });
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

  it('refuses the delete because the records may be read but not changed', async () => {
    const response = await POST(request({ action: 'delete', recordId: '1', modId: '2' }, editorCookie()), context());
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: 'These records can be read but not changed here.' });
  });
});
