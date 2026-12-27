// The staff picture of a signature, through the real route: who may see it, and what it serves.
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { intakeDefinitionSchema, INTAKE_SCHEMA_VERSION } from '@fmweb/shared';
import { previewIntakes } from './intake-registry';
import type * as DataApi from './filemaker-data-api';
import { dataApiConfig, dataApiReadContainer } from './filemaker-data-api';
import type * as Deploy from './filemaker-deploy';
import { deployStaffGet } from './filemaker-deploy';
import { signaturePng } from './signature-fixture';
import { issueStaffSession, staffSessionCookie } from './staff-session';
import { GET } from '../app/api/staff/[id]/signature/route';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

vi.mock('./filemaker-deploy', async (original) => ({ ...(await original<typeof Deploy>()), deployStaffGet: vi.fn() }));
vi.mock('./filemaker-data-api', async (original) => ({ ...(await original<typeof DataApi>()), dataApiConfig: vi.fn(), dataApiReadContainer: vi.fn() }));

const session = 's'.repeat(64);
const secret = 'k'.repeat(64);
const definition = intakeDefinitionSchema.parse({
  schemaVersion: INTAKE_SCHEMA_VERSION, id: 'signed-form', layoutId: '11111111-1111-4111-8111-111111111111', environmentId: 'development', title: 'Sign',
  fields: [{ id: 'name', fmFieldName: 'Name', label: 'Name', kind: 'text' },
    { id: 'cv', fmFieldName: 'CV', label: 'CV', kind: 'file' },
    { id: 'mark', fmFieldName: 'Mark', label: 'Signature', kind: 'file', signature: true }]
});
const signedIn = () => staffSessionCookie(issueStaffSession({ name: 'staff', secret, role: 'view' })).split(';')[0]!;
const read = (query = 'record=7&field=mark', cookie = `fmweb_preview=${session}; ${signedIn()}`, id = 'signed-form') => GET(
  new NextRequest(`http://127.0.0.1:3000/api/staff/${id}/signature?${query}`, { headers: { host: '127.0.0.1:3000', cookie } }),
  { params: Promise.resolve({ id }) });

beforeEach(() => {
  vi.stubEnv('FMWEB_PREVIEW_SESSION', session);
  vi.stubEnv('FMWEB_STAFF_SECRET', '');
  vi.stubEnv('FMWEB_STAFF_ACCOUNTS', `staff=${secret}:view`);
  vi.spyOn(previewIntakes, 'load').mockImplementation(async (id) => id === 'signed-form'
    ? { definition, layout: { fmLayoutName: 'Signed' } } as never : undefined);
  vi.mocked(dataApiConfig).mockReturnValue({ endpoint: 'https://fm.example.invalid/x', database: 'D', username: 'u', password: 'p' });
  vi.mocked(deployStaffGet).mockResolvedValue({ status: 'ok', record: { recordId: '7', values: { Mark: '/Streaming_SSL/a.png' } } });
  vi.mocked(dataApiReadContainer).mockResolvedValue(signaturePng());
});
afterEach(() => { vi.clearAllMocks();vi.unstubAllEnvs(); });

describe('the staff picture of a signature', () => {
  it('serves the picture to signed-in staff, never to be kept', async () => {
    const response = await read();
    expect(response.status).toBe(200);
    expect(Object.fromEntries(response.headers)).toMatchObject({
      'content-type': 'image/png', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
    expect(Buffer.from(await response.arrayBuffer()).equals(signaturePng())).toBe(true);
    expect(vi.mocked(deployStaffGet).mock.calls[0]!.slice(1, 4)).toEqual(['Signed', [definition.fields[2]], '7']);
  });

  it('reads nothing for anyone else', async () => {
    for (const [status, cookie] of [[401, ''], [401, `fmweb_preview=${session}`], [401, signedIn()]] as const) {
      expect((await read(undefined, cookie)).status).toBe(status);
    }
    expect((await read(undefined, undefined, 'other')).status).toBe(404);
    expect(deployStaffGet).not.toHaveBeenCalled();
    expect(dataApiReadContainer).not.toHaveBeenCalled();
  });

  it('keeps to the views an account was given, and stays closed when that list is broken', async () => {
    const file = path.join(await mkdtemp(path.join(tmpdir(), 'fmweb-signature-')), 'workspaces.json');
    vi.stubEnv('FMWEB_WORKSPACES_FILE', file);
    const other = 'o'.repeat(64);
    vi.stubEnv('FMWEB_STAFF_ACCOUNTS', `staff=${secret}:view,other=${other}:view`);
    const workspace = (account: string) => writeFile(file, JSON.stringify({ version: 1,
      workspaces: [{ id: 'desk', title: 'Desk', accounts: [account], views: ['signed-form'] }] }));
    await workspace('other');
    expect((await read()).status).toBe(403);
    await writeFile(file, '{');
    expect((await read()).status).toBe(503);
    expect(deployStaffGet).not.toHaveBeenCalled();
    await workspace('staff');
    expect((await read()).status).toBe(200);
  });

  it('serves signature questions only', async () => {
    for (const field of ['cv', 'name', 'Mark', '']) expect((await read(`record=7&field=${field}`)).status).toBe(404);
    expect(deployStaffGet).not.toHaveBeenCalled();
  });

  it('says so when there is no signature, or what is stored is not a picture', async () => {
    vi.mocked(dataApiReadContainer).mockResolvedValueOnce(Buffer.from('<script>alert(1)</script>'.repeat(4)));
    expect((await read()).status).toBe(502);
    vi.mocked(dataApiReadContainer).mockResolvedValueOnce(undefined);
    expect((await read()).status).toBe(502);
    vi.mocked(deployStaffGet).mockResolvedValueOnce({ status: 'ok', record: { recordId: '7', values: { Mark: '' } } });
    expect((await read()).status).toBe(404);
    vi.mocked(dataApiConfig).mockReturnValue(undefined);
    expect((await read()).status).toBe(404);
  });
});
