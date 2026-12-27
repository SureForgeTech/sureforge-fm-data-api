import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { afterEach, expect, it, vi } from 'vitest';
import type * as Deploy from './filemaker-deploy';
import { eventRegistrationExample } from './registration-example';
import { signaturePng } from './signature-fixture';

const { held } = vi.hoisted(() => ({ held: { link: '', reads: 0 } }));
vi.mock('./filemaker-deploy', async (importOriginal) => ({
  ...(await importOriginal<typeof Deploy>()),
  createDeployIntakeAdapter: () => ({ createRecord: async () => ({ status: 'accepted', receipt: 'fm-42' }) }),
  deployIntakeFiles: async () => true,
  deployStaffGet: async (_config: unknown, _layout: unknown, _fields: unknown, recordId: string) => {
    held.reads += 1;
    return { status: 'ok', record: { recordId, modId: '1', values: { Mark: held.link } } };
  }
}));

let state = '';
afterEach(async () => { vi.restoreAllMocks();vi.unstubAllEnvs();await rm(state, { recursive: true, force: true }); });

it('says a signature is missing when the same submission is sent again after a restart', async () => {
  state = await mkdtemp(path.join(tmpdir(), 'fmweb-replay-'));
  const session = 's'.repeat(64);
  for (const [name, value] of Object.entries({ FMWEB_PREVIEW_SESSION: session, FMWEB_INTAKE_STATE_DIR: state,
    FMWEB_DATA_API_URL: 'https://fm.example.invalid/fmi/data/vLatest', FMWEB_DATA_DATABASE: 'Events',
    FMWEB_DATA_USERNAME: 'portal-writer', FMWEB_DATA_PASSWORD: 'pw' })) vi.stubEnv(name, value);
  const app = eventRegistrationExample();
  const definition = { ...app.definition, fields: [...app.definition.fields,
    { id: 'mark', fmFieldName: 'Mark', label: 'Signature', kind: 'file', signature: true, required: true }] } as never;
  // Loading the modules again is what a restart leaves: only what was written to disk.
  const start = async () => {
    vi.resetModules();
    const { previewIntakes } = await import('./intake-registry');
    vi.spyOn(previewIntakes, 'load').mockResolvedValue({ definition, layout: app.layout });
    const { stageUpload } = await import('./file-upload');
    const { POST } = await import('../app/api/intake/[id]/route');
    return { stageUpload, POST };
  };
  const first = await start();
  const staged = first.stageUpload(definition, 'mark', { name: 'signature.png', type: 'image/png', bytes: signaturePng() });
  if (staged.status !== 'ok') throw new Error(staged.reason);
  const body = JSON.stringify({ submissionId: randomUUID(),
    values: { name: 'Sample Attendee', email: 'sample@example.test', session: 'Morning', mark: staged.token } });
  const send = async (route: typeof first.POST) => (await route(new NextRequest('http://127.0.0.1:3000/api/intake/event-registration', {
    method: 'POST', body, headers: { host: '127.0.0.1:3000', origin: 'http://127.0.0.1:3000',
      cookie: `fmweb_preview=${session}`, 'content-type': 'application/json' }
  }), { params: Promise.resolve({ id: 'event-registration' }) })).json() as Promise<unknown>;

  expect(await send(first.POST)).not.toHaveProperty('filesFailed');
  const restarted = await start();
  for (let time = 0; time < 3; time++) {
    expect(await send(restarted.POST)).toEqual({ status: 'accepted', receipt: 'fm-42', filesFailed: true });
  }
  expect(held.reads).toBe(1);
  held.link = 'https://fm.example.invalid/Streaming_SSL/a.png';
  expect(await send((await start()).POST)).toEqual({ status: 'accepted', receipt: 'fm-42' });
});
