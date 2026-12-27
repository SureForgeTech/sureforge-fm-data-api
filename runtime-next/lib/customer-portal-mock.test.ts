import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { intakeDefinitionSchema, INTAKE_SCHEMA_VERSION } from '@fmweb/shared';
import { requestCustomerCode, verifyCustomerCode } from './customer-session';
import { GET as list } from '../app/api/portal/[id]/route';
import { GET as detail } from '../app/api/portal/[id]/record/[recordId]/route';

const mocks = vi.hoisted(() => ({ load: vi.fn() }));
vi.mock('./intake-registry', () => ({ previewIntakes: { load: mocks.load } }));

const server = path.resolve(__dirname, '../../extension/test/mock-server/server.mjs');
afterEach(() => vi.unstubAllEnvs());

it.skipIf(!existsSync(server))('enforces customer list, search, count and detail ownership over the mock FileMaker Data API', async () => {
  const child = spawn(process.execPath, [server], { env: { ...process.env, PORT: '0' }, stdio: ['ignore', 'pipe', 'inherit'] });
  try {
    const baseUrl = await new Promise<string>((resolve, reject) => {
      let output = '';
      const timeout = setTimeout(() => reject(new Error('Mock FileMaker did not start.')), 10000);
      child.once('error', (error) => { clearTimeout(timeout); reject(error); });
      child.once('exit', (code) => { clearTimeout(timeout); reject(new Error(`Mock FileMaker exited with code ${code}.`)); });
      child.stdout.on('data', (bytes: Buffer) => {
        output += bytes.toString();
        const ready = output.split('\n').find((line) => line.startsWith('MOCK_READY '));
        if (!ready) return;
        clearTimeout(timeout);
        resolve(JSON.parse(ready.slice(11)).baseUrl);
      });
    });
    vi.stubEnv('FMWEB_PREVIEW_SESSION', '');
    vi.stubEnv('FMWEB_DATA_API_URL', `${baseUrl}/fmi/data/vLatest`);
    vi.stubEnv('FMWEB_DATA_DATABASE', 'Sales');
    vi.stubEnv('FMWEB_DATA_USERNAME', 'tester');
    vi.stubEnv('FMWEB_DATA_PASSWORD', 'testpass1');
    const id = 'contacts';
    const view = { access: 'customer', fields: ['name', 'status'] };
    const definition = intakeDefinitionSchema.parse({
      schemaVersion: INTAKE_SCHEMA_VERSION, id, layoutId: '11111111-1111-4111-8111-111111111111', environmentId: 'development',
      title: 'Contacts', views: { customerEmailFieldId: 'email', list: view, detail: view },
      fields: [
        { id: 'name', kind: 'text', fmFieldName: 'FirstName', label: 'Name' },
        { id: 'status', kind: 'text', fmFieldName: 'Status', label: 'Status' },
        { id: 'email', kind: 'email', fmFieldName: 'Email', label: 'Email' }
      ]
    });
    mocks.load.mockResolvedValue({ definition, layout: { fmLayoutName: 'Contacts' } });

    function signIn(address: string) {
      const issued = requestCustomerCode(id, address);
      if (!('challenge' in issued)) throw new Error('No challenge');
      const verified = verifyCustomerCode(id, issued.challenge, issued.code);
      if (!verified || !('token' in verified)) throw new Error('No customer session');
      return `fmweb_customer=${verified.token}`;
    }
    const a = signIn('user1@example.com');
    const b = signIn('user2@example.com');
    const input = (cookie: string, suffix = '') => new NextRequest(`https://portal.example.test/api/portal/${id}${suffix}`, { headers: { cookie } });
    const fetchList = (cookie: string, suffix = '') => list(input(cookie, suffix), { params: Promise.resolve({ id }) });
    const fetchRecord = (cookie: string, recordId: string) => detail(input(cookie, `/record/${recordId}`), { params: Promise.resolve({ id, recordId }) });

    const listA = await fetchList(a, '?page=999&owner=user2@example.com');
    const listB = await fetchList(b);
    expect(listA.status).toBe(200);
    expect(listB.status).toBe(200);
    const own = await listA.json();
    const other = await listB.json();
    expect(own).toMatchObject({ total: 1, pages: 1, page: 1, records: [{ recordId: '1001', values: { name: expect.any(String), status: 'Open' } }] });
    expect(other).toMatchObject({ total: 1, records: [{ recordId: '1002' }] });
    expect(own.records[0].values).not.toHaveProperty('email');
    const searched = await fetchList(a, `?q=${encodeURIComponent(other.records[0].values.name)}`);
    expect(await searched.json()).toMatchObject({ status: 'ok', total: 0, records: [] });
    expect((await fetchRecord(a, '1001')).status).toBe(200);
    const forbidden = await fetchRecord(a, '1002');
    const missing = await fetchRecord(a, '99999999');
    expect(forbidden.status).toBe(404);
    expect(missing.status).toBe(404);
    expect(await forbidden.json()).toEqual(await missing.json());
  } finally {
    child.kill();
  }
}, 15000);
