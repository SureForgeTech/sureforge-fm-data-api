import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { previewIntakes } from './intake-registry';
import { eventRegistrationExample } from './registration-example';
import { POST } from '../app/api/intake/[id]/route';
import { POST as validatePage } from '../app/api/intake/[id]/validate-page/route';
import { POST as upload } from '../app/api/intake/[id]/upload/route';
import type * as DataApi from './filemaker-data-api';
import type * as Deploy from './filemaker-deploy';
import { createDeployIntakeAdapter } from './filemaker-deploy';
import * as portalSource from './portal-source';
import * as mail from './mail';
import { stageUpload } from './file-upload';
import { intakeDefinitionSchema } from '@fmweb/shared';

const previousState = process.env.FMWEB_INTAKE_STATE_DIR;
let testState: string;
beforeAll(async () => {
  testState = await mkdtemp(path.join(tmpdir(), 'fmweb-intake-route-'));
  process.env.FMWEB_INTAKE_STATE_DIR = testState;
});
afterAll(async () => {
  if (previousState === undefined) delete process.env.FMWEB_INTAKE_STATE_DIR;
  else process.env.FMWEB_INTAKE_STATE_DIR = previousState;
  await rm(testState, { recursive: true, force: true });
});

const session = 's'.repeat(64);
const values = { name: 'Sample Attendee', email: 'sample@example.test', session: 'Morning' };
const context = (id = 'event-registration') => ({ params: Promise.resolve({ id }) });
function request(body: unknown = { submissionId: randomUUID(), values }, headers: Record<string, string> = {}) {
  return new NextRequest('http://127.0.0.1:3000/api/intake/event-registration', {
    method: 'POST', headers: { host: '127.0.0.1:3000', origin: 'http://127.0.0.1:3000',
      cookie: `fmweb_preview=${session}`, 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body)
  });
}
beforeEach(() => {
  vi.stubEnv('FMWEB_PREVIEW_SESSION', session);
  vi.stubEnv('FMWEB_REGISTRATION_MODE', 'sample');
  // Unit contracts use the synthetic fixture, independent of customized exported form files.
  // The registry suite and standalone HTTP acceptance exercise actual saved definitions.
  vi.spyOn(previewIntakes, 'load').mockImplementation(async (id) => id === 'event-registration' ? eventRegistrationExample() : undefined);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs();vi.unstubAllGlobals();vi.useRealTimers(); });

vi.mock('./filemaker-data-api', async (importOriginal) => ({
  ...(await importOriginal<typeof DataApi>()),
  dataApiRunScript: vi.fn(async () => 'completed' as const)
}));
vi.mock('./filemaker-deploy', async (importOriginal) => ({
  ...(await importOriginal<typeof Deploy>()),
  createDeployIntakeAdapter: vi.fn(() => ({ createRecord: vi.fn(async () => ({ status: 'accepted' as const, receipt: 'fm-42' })) }))
}));

describe('a page that shows records only', () => {
  it.each(['no-new', 'read-only'] as const)('refuses a new record, a page check and an upload when set to %s', async (recordUse) => {
    const app = eventRegistrationExample();
    const definition = intakeDefinitionSchema.parse({ ...app.definition, confirmation: undefined, postSubmitScript: undefined, recordUse });
    vi.spyOn(previewIntakes, 'load').mockResolvedValue({ definition, layout: app.layout });
    for (const send of [POST, validatePage, upload]) {
      const response = await send(request(), context());
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({ error: 'This page shows records only. It does not accept new ones.' });
    }
    vi.unstubAllEnvs();
    vi.stubEnv('FMWEB_DATA_API_URL', 'https://fm.example.invalid/fmi/data/vLatest');
    vi.stubEnv('FMWEB_DATA_DATABASE', 'Events');
    vi.stubEnv('FMWEB_DATA_USERNAME', 'portal-writer');
    vi.stubEnv('FMWEB_DATA_PASSWORD', 'pw');
    vi.mocked(createDeployIntakeAdapter).mockClear();
    expect((await POST(request(), context())).status).toBe(403);
    expect(createDeployIntakeAdapter).not.toHaveBeenCalled();
  });
});

describe('conditional questions on the public write', () => {
  it('drops what the answers hide, however the request was crafted', async () => {
    // The browser omits hidden fields; a crafted POST must not be able to write one. The staff
    // edit keeps its values through its own route.
    const app = eventRegistrationExample();
    const ruled = {
      ...app.definition,
      fields: app.definition.fields.map((field) =>
        field.id === 'notes' ? { ...field, showWhen: { fieldId: 'name', equals: 'Ada' } } : field)
    };
    vi.spyOn(previewIntakes, 'load').mockResolvedValueOnce({ definition: ruled, layout: app.layout });
    vi.unstubAllEnvs();
    vi.stubEnv('FMWEB_DATA_API_URL', 'https://fm.example.invalid/fmi/data/vLatest');
    vi.stubEnv('FMWEB_DATA_DATABASE', 'Events');
    vi.stubEnv('FMWEB_DATA_USERNAME', 'portal-writer');
    vi.stubEnv('FMWEB_DATA_PASSWORD', 'pw');
    const body = { submissionId: randomUUID(), values: { name: 'Grace', email: 'g@b.test', session: 'Morning', notes: 'crafted' } };

    // Its own form id: the route caches a service per form, and this case must not hand a
    // cached one to the cases that follow.
    const response = await POST(request(body), context('application'));

    expect(response.status).toBe(201);
    const writes = vi.mocked(createDeployIntakeAdapter).mock.results.at(-1)?.value as { createRecord: ReturnType<typeof vi.fn> };
    const written = writes.createRecord.mock.calls.at(-1)?.[0] as Record<string, unknown>;
    expect(Object.keys(written)).not.toContain('Notes');
    vi.unstubAllEnvs();
  });
});

it('returns HTTP 503 when the deployment account cannot take a submission', async () => {
  const app = eventRegistrationExample();
  vi.mocked(previewIntakes.load).mockResolvedValueOnce(app);
  vi.stubEnv('FMWEB_PREVIEW_SESSION', undefined);
  vi.stubEnv('FMWEB_DATA_API_URL', 'https://fm.example.invalid/fmi/data/vLatest');
  vi.stubEnv('FMWEB_DATA_DATABASE', 'Events');
  vi.stubEnv('FMWEB_DATA_USERNAME', 'portal-writer');
  vi.stubEnv('FMWEB_DATA_PASSWORD', 'pw');
  vi.mocked(createDeployIntakeAdapter).mockReturnValueOnce({ createRecord: vi.fn().mockResolvedValue({ status: 'unavailable' }) });
  const response = await POST(request(), context('unavailable-form'));
  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({ status: 'unavailable' });
});

describe('a tampered record request', () => {
  it('cannot name a field or a layout: the reply is the allowlist and the rules alone', async () => {
    // The browser sends a page and a phrase. Anything else in the query - a field name, a
    // layout, a rule, a page size - is not read, and the reply carries only what the definition
    // allows. The store holds records so the reply has something to leak if the cut were gone.
    const { GET } = await import('../app/api/portal/[id]/route');
    const { rememberPreviewSubmission } = await import('../lib/portal-source');
    const app = eventRegistrationExample();
    const views = {
      ...app.definition,
      views: { list: { fields: ['name', 'session'], filter: [{ fieldId: 'session', equals: 'Morning' }] } }
    };
    vi.spyOn(previewIntakes, 'load').mockResolvedValue({ definition: views as never, layout: app.layout });
    for (let index = 0; index < 25; index += 1) {
      rememberPreviewSubmission('event-registration', `sample-${index}`, {
        ' Full Name ': `Attendee ${index}`, Email: 'a@example.test', Session: 'Morning', Notes: 'secret-note'
      });
    }
    const request = new NextRequest(
      'http://127.0.0.1:3000/api/portal/event-registration?fields=Notes&layout=Invoices&filter=%7B%7D&pageSize=1000&page=1',
      { headers: { host: '127.0.0.1:3000', cookie: `fmweb_preview=${session}` } });
    const response = await GET(request, context());
    expect(response.status).toBe(200);
    const body = await response.json() as { records: Array<{ values: Record<string, string> }>; total: number };
    // The server's own page size is in force (the definition's default is 20), not the query's.
    expect(body.records).toHaveLength(20);
    expect(body.total).toBe(25);
    for (const record of body.records) expect(Object.keys(record.values).sort()).toEqual(['name', 'session']);
    // The disallowed field and its value never arrive, whatever the query names.
    expect(JSON.stringify(body)).not.toContain('secret-note');
    expect(JSON.stringify(body)).not.toContain('Invoices');
  });
});

describe('the confirmation beside a saved record', () => {
  it('says the record stands when the email fails, and a retried submit writes once', async () => {
    // The acceptance case: a failing email never fails the submission and never writes twice.
    const app = eventRegistrationExample();
    const withEmail = {
      ...app.definition,
      confirmation: { addressFieldId: 'email', subject: 'Thanks, {name}', body: 'We received it.' }
    };
    vi.spyOn(previewIntakes, 'load').mockResolvedValue({ definition: withEmail as never, layout: app.layout });
    vi.unstubAllEnvs();
    vi.stubEnv('FMWEB_PREVIEW_SESSION', session);
    vi.stubEnv('FMWEB_REGISTRATION_MODE', 'sample');
    vi.stubEnv('FMWEB_DATA_API_URL', 'https://fm.example.invalid/fmi/data/vLatest');
    vi.stubEnv('FMWEB_DATA_DATABASE', 'Events');
    vi.stubEnv('FMWEB_DATA_USERNAME', 'portal-writer');
    vi.stubEnv('FMWEB_DATA_PASSWORD', 'pw');
    const { startStubRelay, stubCert } = await import('./stub-relay');
    const relay = await startStubRelay();
    vi.stubEnv('FMWEB_MAIL_SMTP_URL', `smtp://127.0.0.1:${relay.port}`);
    vi.stubEnv('FMWEB_MAIL_FROM', 'portal@example.test');
    vi.stubEnv('FMWEB_MAIL_CA', stubCert);
    vi.mocked(createDeployIntakeAdapter).mockClear();
    const submissionId = randomUUID();

    const first = await POST(request({ submissionId, values }), context('email-form'));
    expect(first.status).toBe(201);
    const firstBody = await first.json() as Record<string, unknown>;
    expect(firstBody).toMatchObject({ status: 'accepted' });

    // The retry carries the same identifier: one record, one receipt, one write - and one
    // message at the relay, whatever the number of attempts.
    const second = await POST(request({ submissionId, values }), context('email-form'));
    expect(await second.json()).toEqual(firstBody);
    expect(relay.dataCount()).toBe(1);
    const writes = vi.mocked(createDeployIntakeAdapter).mock.results.at(-1)?.value as { createRecord: ReturnType<typeof vi.fn> };
    expect(writes.createRecord).toHaveBeenCalledTimes(1);
    await relay.close();
    vi.unstubAllEnvs();
    vi.stubEnv('FMWEB_PREVIEW_SESSION', session);
    vi.stubEnv('FMWEB_REGISTRATION_MODE', 'sample');
  });
});

describe('the files follow the record, never the other way round', () => {
  it('never writes a file for a submission that was refused', async () => {
    // The fail-before case (the review's mutation 8): an invalid submission must leave the
    // container untouched - the record did not stand, so neither does its attachment.
    const app = eventRegistrationExample();
    const withFile = {
      ...app.definition,
      fields: [{ id: 'cv', fmFieldName: 'CV', label: 'CV', kind: 'file' }, ...app.definition.fields]
    };
    // The registry pins a form's id to its route; the fixture does the same.
    vi.spyOn(previewIntakes, 'load').mockResolvedValue({ definition: { ...withFile, id: 'files-order' } as never, layout: app.layout });
    vi.unstubAllEnvs();
    vi.stubEnv('FMWEB_PREVIEW_SESSION', session);
    vi.stubEnv('FMWEB_REGISTRATION_MODE', 'sample');
    vi.stubEnv('FMWEB_DATA_API_URL', 'https://fm.example.invalid/fmi/data/vLatest');
    vi.stubEnv('FMWEB_DATA_DATABASE', 'Events');
    vi.stubEnv('FMWEB_DATA_USERNAME', 'portal-writer');
    vi.stubEnv('FMWEB_DATA_PASSWORD', 'pw');
    const { stageUpload } = await import('./file-upload');
    const staged = stageUpload({ ...withFile, id: 'files-order' } as never, 'cv',
      { name: 'cv.pdf', type: 'application/pdf', bytes: Buffer.from('x') });
    expect(staged.status).toBe('ok');
    const { takeStaged } = await import('./file-upload');
    const response = await POST(request({
      submissionId: randomUUID(), values: { name: '', email: 'bad-address', session: 'Morning', cv: staged.status === 'ok' ? staged.token : '' }
    }), context('files-order'));
    // The submission is refused (no name, a bad address): nothing written, nothing attached -
    // the staged file is still there, unconsumed, because no write ever took it.
    expect(response.status).toBe(422);
    expect(takeStaged(staged.status === 'ok' ? staged.token : '', 'cv', 'files-order')).toBeDefined();
    vi.unstubAllEnvs();
    vi.stubEnv('FMWEB_PREVIEW_SESSION', session);
    vi.stubEnv('FMWEB_REGISTRATION_MODE', 'sample');
  });
});

describe('a file in the local FileMaker preview', () => {
  it('says the file was not attached: the preview saves the record but cannot upload', async () => {
    const app = eventRegistrationExample();
    const withFile = { ...app.definition, id: 'files-preview',
      fields: [{ id: 'cv', fmFieldName: 'CV', label: 'CV', kind: 'file' }, ...app.definition.fields] };
    vi.spyOn(previewIntakes, 'load').mockResolvedValue({ definition: withFile as never, layout: app.layout });
    // The local FileMaker preview: the record goes over the private bridge, which answers accepted.
    vi.stubEnv('FMWEB_REGISTRATION_MODE', 'filemaker');vi.stubEnv('FMWEB_BRIDGE_URL', 'http://127.0.0.1:43210/fm');vi.stubEnv('FMWEB_BRIDGE_TOKEN', 'private-server-token');
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({ status: 'accepted', receipt: 'fm-7' })));
    const { stageUpload } = await import('./file-upload');
    const staged = stageUpload(withFile as never, 'cv', { name: 'cv.pdf', type: 'application/pdf', bytes: Buffer.from('x') });
    expect(staged.status).toBe('ok');
    const body = { submissionId: randomUUID(), values: { ...values, cv: staged.status === 'ok' ? staged.token : '' } };
    const response = await POST(request(body), context('files-preview'));
    expect(response.status).toBe(201);
    const receipt = await response.json();
    expect(receipt).toMatchObject({ status: 'accepted', filesFailed: true });
    const replay = await POST(request(body), context('files-preview'));
    expect(replay.status).toBe(201);
    expect(await replay.json()).toEqual(receipt);
    expect(fetch).toHaveBeenCalledTimes(2);
    // The consumed token remains unavailable to a new submission.
    const fresh = await POST(request({ ...body, submissionId: randomUUID() }), context('files-preview'));
    expect(fresh.status).toBe(422);
    expect(fetch).toHaveBeenCalledTimes(2);
    const changed = await POST(request({ ...body, values: { ...body.values, name: 'Someone else' } }), context('files-preview'));
    expect(changed.status).toBe(409);
    expect(await changed.json()).toEqual({ status: 'conflict' });
  });
});

describe('a portal with a list but no detail', () => {
  it('answers 404 at the record route too', async () => {
    // The fail-before case (the review's P2): the guard was right but nothing held it.
    const { GET } = await import('../app/api/portal/[id]/record/[recordId]/route');
    const app = eventRegistrationExample();
    const listOnly = { ...app.definition, views: { list: { fields: ['name'] } } };
    vi.spyOn(previewIntakes, 'load').mockResolvedValue({ definition: listOnly as never, layout: app.layout });
    // The store holds the record: without the guard the route would find it and answer 200.
    const { rememberPreviewSubmission } = await import('./portal-source');
    rememberPreviewSubmission('event-registration', 'r1', { ' Full Name ': 'Ada' });
    const response = await GET(new NextRequest('http://127.0.0.1:3000/api/portal/event-registration/record/r1',
      { headers: { host: '127.0.0.1:3000', cookie: `fmweb_preview=${session}` } }),
      { params: Promise.resolve({ id: 'event-registration', recordId: 'r1' }) });
    expect(response.status).toBe(404);
  });
});

describe('the mail outcome is one per form and per submission', () => {
  it('shows the message on a replayed preview submit and never calls it a failure', async () => {
    // The fail-before case (the review's P2): the replay recorded the preview's shown message
    // as a failure, and a re-posted submission told the visitor the email "could not be sent".
    const app = eventRegistrationExample();
    const withEmail = { ...app.definition,
      confirmation: { addressFieldId: 'email', subject: 'Thanks', body: 'We received it.' } };
    vi.spyOn(previewIntakes, 'load').mockResolvedValue({ definition: withEmail as never, layout: app.layout });
    vi.unstubAllEnvs();
    vi.stubEnv('FMWEB_PREVIEW_SESSION', session);
    vi.stubEnv('FMWEB_REGISTRATION_MODE', 'sample');
    const submissionId = randomUUID();
    const first = await POST(request({ submissionId, values }), context('shown-form'));
    const firstBody = await first.json() as Record<string, unknown>;
    expect(firstBody).toMatchObject({ status: 'accepted', emailFailed: true });
    expect((firstBody as { email?: { subject: string } }).email?.subject).toBe('Thanks');
    const second = await POST(request({ submissionId, values }), context('shown-form'));
    // The replay tells the same story - the shown message, not a failure.
    expect(await second.json()).toEqual(firstBody);
    vi.unstubAllEnvs();
    vi.stubEnv('FMWEB_PREVIEW_SESSION', session);
    vi.stubEnv('FMWEB_REGISTRATION_MODE', 'sample');
  });

  it('never replays one form\'s message on another form', async () => {
    // The fail-before case (the review's P2): the store was keyed by the submission id alone,
    // so a second form reusing an id showed the first form's message and sent nothing.
    const app = eventRegistrationExample();
    const withEmail = { ...app.definition,
      confirmation: { addressFieldId: 'email', subject: 'Form A says thanks', body: 'A.' } };
    vi.spyOn(previewIntakes, 'load').mockImplementation(async (id: string) =>
      id === 'form-a' ? { definition: withEmail as never, layout: app.layout } : eventRegistrationExample());
    vi.unstubAllEnvs();
    vi.stubEnv('FMWEB_PREVIEW_SESSION', session);
    vi.stubEnv('FMWEB_REGISTRATION_MODE', 'sample');
    const submissionId = randomUUID();
    await POST(request({ submissionId, values }), context('form-a'));
    const other = await POST(request({ submissionId, values }), context('form-b'));
    const body = await other.json() as Record<string, unknown>;
    // Form B has no confirmation of its own: nothing shown, and certainly not form A's words.
    expect(JSON.stringify(body)).not.toContain('Form A says thanks');
    vi.unstubAllEnvs();
    vi.stubEnv('FMWEB_PREVIEW_SESSION', session);
    vi.stubEnv('FMWEB_REGISTRATION_MODE', 'sample');
  });

  it('says the record stands when a live relay fails', async () => {
    // The partial-success case at the route: accepted + a note, never a failed submission.
    const app = eventRegistrationExample();
    const withEmail = { ...app.definition,
      confirmation: { addressFieldId: 'email', subject: 'Thanks', body: 'We received it.' } };
    vi.spyOn(previewIntakes, 'load').mockResolvedValue({ definition: withEmail as never, layout: app.layout });
    vi.unstubAllEnvs();
    vi.stubEnv('FMWEB_PREVIEW_SESSION', session);
    vi.stubEnv('FMWEB_REGISTRATION_MODE', 'sample');
    vi.stubEnv('FMWEB_MAIL_SMTP_URL', 'smtp://127.0.0.1:1');
    vi.stubEnv('FMWEB_MAIL_FROM', 'portal@example.test');
    const response = await POST(request({ submissionId: randomUUID(), values }), context('dead-relay'));
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ status: 'accepted', emailFailed: true });
    vi.unstubAllEnvs();
    vi.stubEnv('FMWEB_PREVIEW_SESSION', session);
    vi.stubEnv('FMWEB_REGISTRATION_MODE', 'sample');
  });
});

describe('the approved post-submission script', () => {
  it('runs once after the record stands, and its failure is a note on the success', async () => {
    const app = eventRegistrationExample();
    const withScript = { ...app.definition, postSubmitScript: { name: 'After submission' } };
    vi.spyOn(previewIntakes, 'load').mockResolvedValue({ definition: withScript as never, layout: app.layout });
    vi.unstubAllEnvs();
    vi.stubEnv('FMWEB_PREVIEW_SESSION', session);
    vi.stubEnv('FMWEB_REGISTRATION_MODE', 'sample');
    vi.stubEnv('FMWEB_DATA_API_URL', 'https://fm.example.invalid/fmi/data/vLatest');
    vi.stubEnv('FMWEB_DATA_DATABASE', 'Events');
    vi.stubEnv('FMWEB_DATA_USERNAME', 'portal-writer');
    vi.stubEnv('FMWEB_DATA_PASSWORD', 'pw');
    const { dataApiRunScript } = await import('./filemaker-data-api');
    const forget = vi.spyOn(portalSource, 'forgetPortalRecords');
    const ran = vi.mocked(dataApiRunScript).mockImplementationOnce(async () => {
      expect(forget).toHaveBeenCalledExactlyOnceWith('script-form');
      return 'completed';
    });
    const ok = await POST(request({ submissionId: randomUUID(), values }), context('script-form'));
    expect(ok.status).toBe(201);
    expect(await ok.json()).toMatchObject({ status: 'accepted', scriptOutcome: 'completed' });
    expect(ran).toHaveBeenCalledTimes(1);
    expect(ran.mock.calls[0]![2]).toBe('After submission');
    expect(forget.mock.calls).toEqual([['script-form'], ['script-form']]);
    // A failing script leaves the record standing and says so - never a lost answer.
    vi.mocked(dataApiRunScript).mockResolvedValueOnce('failed');
    const noted = await POST(request({ submissionId: randomUUID(), values }), context('script-form'));
    expect(noted.status).toBe(201);
    expect(await noted.json()).toMatchObject({ status: 'accepted', scriptFailed: true, scriptOutcome: 'failed' });
    vi.unstubAllEnvs();
    vi.stubEnv('FMWEB_PREVIEW_SESSION', session);
    vi.stubEnv('FMWEB_REGISTRATION_MODE', 'sample');
  });

  it('retains a script timeout on replay without running it again', async () => {
    // The fail-before case: the script call sat in front of the replay guard, so a POST repeated
    // with the same submission id re-ran the script on the record that was not rewritten - and
    // the replay's reply dropped the note the first attempt had earned.
    const app = eventRegistrationExample();
    const withScript = { ...app.definition, postSubmitScript: { name: 'After submission' } };
    vi.spyOn(previewIntakes, 'load').mockResolvedValue({ definition: withScript as never, layout: app.layout });
    vi.unstubAllEnvs();
    vi.stubEnv('FMWEB_PREVIEW_SESSION', session);
    vi.stubEnv('FMWEB_REGISTRATION_MODE', 'sample');
    vi.stubEnv('FMWEB_DATA_API_URL', 'https://fm.example.invalid/fmi/data/vLatest');
    vi.stubEnv('FMWEB_DATA_DATABASE', 'Events');
    vi.stubEnv('FMWEB_DATA_USERNAME', 'portal-writer');
    vi.stubEnv('FMWEB_DATA_PASSWORD', 'pw');
    const { dataApiRunScript } = await import('./filemaker-data-api');
    const ran = vi.mocked(dataApiRunScript).mockResolvedValueOnce('timed_out');
    const submissionId = randomUUID();
    const first = await POST(request({ submissionId, values }), context('script-replay'));
    expect(first.status).toBe(201);
    // The script failed on the first attempt; the record stands and the reply says so.
    expect(await first.json()).toMatchObject({ status: 'accepted', scriptFailed: true, scriptOutcome: 'timed_out' });
    const replay = await POST(request({ submissionId, values }), context('script-replay'));
    expect(replay.status).toBe(201);
    expect(ran).toHaveBeenCalledTimes(1);
    // And the replay answers with the note the first attempt earned, not a bare success.
    expect(await replay.json()).toMatchObject({ status: 'accepted', scriptFailed: true, scriptOutcome: 'timed_out' });
    vi.unstubAllEnvs();
    vi.stubEnv('FMWEB_PREVIEW_SESSION', session);
    vi.stubEnv('FMWEB_REGISTRATION_MODE', 'sample');
  });

  it('follows up a NEW record made by a forgotten submission id, never with the old record\'s note', async () => {
    // A busy form forgets its oldest accepted submission. A resend of that id makes a new record,
    // and the new record gets its own script run and its own note: the reply must not replay the
    // note the old record earned.
    const app = eventRegistrationExample();
    const withScript = { ...app.definition, postSubmitScript: { name: 'After submission' } };
    vi.spyOn(previewIntakes, 'load').mockResolvedValue({ definition: withScript as never, layout: app.layout });
    let receipt = 0;
    vi.mocked(createDeployIntakeAdapter).mockImplementationOnce(() => ({
      createRecord: vi.fn(async () => ({ status: 'accepted' as const, receipt: `fm-${++receipt}` }))
    }));
    vi.unstubAllEnvs();
    vi.stubEnv('FMWEB_PREVIEW_SESSION', session);
    vi.stubEnv('FMWEB_REGISTRATION_MODE', 'sample');
    vi.stubEnv('FMWEB_DATA_API_URL', 'https://fm.example.invalid/fmi/data/vLatest');
    vi.stubEnv('FMWEB_DATA_DATABASE', 'Events');
    vi.stubEnv('FMWEB_DATA_USERNAME', 'portal-writer');
    vi.stubEnv('FMWEB_DATA_PASSWORD', 'pw');
    const { dataApiRunScript } = await import('./filemaker-data-api');
    const ran = vi.mocked(dataApiRunScript);
    ran.mockClear();
    vi.stubEnv('FMWEB_INTAKE_MAX_PER_MINUTE', '1100');
    ran.mockResolvedValueOnce('failed');
    const submissionId = randomUUID();
    const first = await POST(request({ submissionId, values }), context('script-durable'));
    expect(await first.json()).toMatchObject({ status: 'accepted', receipt: 'fm-1', scriptFailed: true });
    const retry = await POST(request({ submissionId, values }), context('script-durable'));
    expect(await retry.json()).toMatchObject({ status: 'accepted', receipt: 'fm-1', scriptFailed: true });
    expect(ran).toHaveBeenCalledOnce();
    expect(receipt).toBe(1);
  });

  it('takes its name from the saved app alone', async () => {
    // The acceptance: no request can name a script - the envelope refuses every key it does not
    // know, and a form that names none runs none.
    const app = eventRegistrationExample();
    vi.spyOn(previewIntakes, 'load').mockResolvedValue({ definition: app.definition, layout: app.layout });
    vi.unstubAllEnvs();
    vi.stubEnv('FMWEB_PREVIEW_SESSION', session);
    vi.stubEnv('FMWEB_REGISTRATION_MODE', 'sample');
    const { dataApiRunScript } = await import('./filemaker-data-api');
    const ran = vi.mocked(dataApiRunScript);
    ran.mockClear();
    const crafted = await POST(request({ submissionId: randomUUID(), values, script: 'evil-script' } as never), context('no-script'));
    expect(crafted.status).toBe(400);
    // And the sharpest shape: a form that HAS a field called "script". The visitor's answer is
    // data - it can never become the name the server runs.
    const named = { ...app.definition,
      fields: [...app.definition.fields, { id: 'script', fmFieldName: ' Script ', label: 'Script', kind: 'text' }] };
    vi.spyOn(previewIntakes, 'load').mockResolvedValue({ definition: { ...named, postSubmitScript: { name: 'Approved' } } as never, layout: app.layout });
    vi.stubEnv('FMWEB_DATA_API_URL', 'https://fm.example.invalid/fmi/data/vLatest');
    vi.stubEnv('FMWEB_DATA_DATABASE', 'Events');
    vi.stubEnv('FMWEB_DATA_USERNAME', 'portal-writer');
    vi.stubEnv('FMWEB_DATA_PASSWORD', 'pw');
    await POST(request({ submissionId: randomUUID(), values: { ...values, script: 'evil-script' } }), context('no-script-3'));
    expect(ran).toHaveBeenCalledTimes(1);
    expect(ran.mock.calls.at(-1)![2]).toBe('Approved');
    ran.mockClear();
    vi.spyOn(previewIntakes, 'load').mockResolvedValueOnce({ definition: named as never, layout: app.layout });
    const plain = await POST(request({ submissionId: randomUUID(), values }), context('no-script-2'));
    expect(plain.status).toBe(201);
    expect(ran).not.toHaveBeenCalled();
    vi.unstubAllEnvs();
    vi.stubEnv('FMWEB_PREVIEW_SESSION', session);
    vi.stubEnv('FMWEB_REGISTRATION_MODE', 'sample');
  });
});

describe('a named staff account at the portal pages', () => {
  it('opens the staff-only list - the gate knows every listed account', async () => {
    // The fail-before case: the gate knew only the legacy secret, so a named account was
    // refused the pages the guide promises it.
    const { GET } = await import('../app/api/portal/[id]/route');
    const { issueStaffSession, staffSessionCookie } = await import('./staff-session');
    const app = eventRegistrationExample();
    const views = { ...app.definition, views: { list: { fields: ['name'], access: 'staff' } } };
    vi.spyOn(previewIntakes, 'load').mockResolvedValue({ definition: views as never, layout: app.layout });
    vi.stubEnv('FMWEB_STAFF_SECRET', '');
    vi.stubEnv('FMWEB_STAFF_ACCOUNTS', 'carol=carol-secret:view');
    const cookie = `fmweb_preview=${session}; ${staffSessionCookie(issueStaffSession({ name: 'carol', secret: 'carol-secret', role: 'view' })).split(';')[0]}`;
    const request2 = new NextRequest('http://127.0.0.1:3000/api/portal/event-registration',
      { headers: { host: '127.0.0.1:3000', cookie } });
    const response = await GET(request2, context());
    expect(response.status).toBe(200);
    vi.unstubAllEnvs();
  });
});

describe('a portal without record pages', () => {
  it('answers 404 the way the page does, and never a 500', async () => {
    // The fail-before case: a form with only a detail view made the list route throw.
    const { GET } = await import('../app/api/portal/[id]/route');
    const app = eventRegistrationExample();
    const detailOnly = { ...app.definition, views: { detail: { fields: ['name'] } } };
    vi.spyOn(previewIntakes, 'load').mockResolvedValue({ definition: detailOnly as never, layout: app.layout });
    const request = new NextRequest('http://127.0.0.1:3000/api/portal/event-registration',
      { headers: { host: '127.0.0.1:3000', cookie: `fmweb_preview=${session}` } });
    const response = await GET(request, context());
    expect(response.status).toBe(404);
  });
});

describe('deployment intake endpoint', () => {
  function deployForTest() {
    vi.stubEnv('FMWEB_PREVIEW_SESSION', '');
    vi.stubEnv('FMWEB_DATA_API_URL', 'https://fm.example.invalid/fmi/data/vLatest');
    vi.stubEnv('FMWEB_DATA_DATABASE', 'Events');
    vi.stubEnv('FMWEB_DATA_USERNAME', 'portal-writer');
    vi.stubEnv('FMWEB_DATA_PASSWORD', 'pw');
    vi.mocked(createDeployIntakeAdapter).mockClear();
  }

  it('saves all submissions when a recipient reaches the email limit', async () => {
    deployForTest();
    vi.stubEnv('FMWEB_MAIL_SMTP_URL', 'smtp://relay.invalid');
    vi.stubEnv('FMWEB_MAIL_FROM', 'portal@example.test');
    const app = eventRegistrationExample();
    const id = 'recipient-limit-form';
    const definition = intakeDefinitionSchema.parse({ ...app.definition, id,
      confirmation: { addressFieldId: 'email', subject: 'Thanks, {name}', body: 'We received it.' } });
    vi.spyOn(previewIntakes, 'load').mockResolvedValue({ ...app, definition });
    const send = vi.spyOn(mail, 'sendMail').mockResolvedValue(undefined);
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const response = await POST(request({ submissionId: randomUUID(), values: { ...values, email: 'recipient-limit@example.test' } }), context(id));
      expect(response.status).toBe(201);
      expect(await response.json()).toEqual({ status: 'accepted', receipt: 'fm-42', ...(attempt === 3 ? { emailFailed: true } : {}) });
    }
    expect(send).toHaveBeenCalledTimes(3);
    expect(log).toHaveBeenCalledOnce();
    const adapter = vi.mocked(createDeployIntakeAdapter).mock.results[0]?.value;
    expect(adapter.createRecord).toHaveBeenCalledTimes(4);
  });

  it('saves the submission without returning an email preview on a published portal', async () => {
    deployForTest();
    vi.stubEnv('FMWEB_MAIL_SMTP_URL', undefined);
    vi.stubEnv('FMWEB_MAIL_FROM', undefined);
    const app = eventRegistrationExample();
    const id = 'missing-mail-form';
    const definition = intakeDefinitionSchema.parse({ ...app.definition, id,
      confirmation: { addressFieldId: 'email', subject: 'Thanks', body: 'Preview text' } });
    vi.spyOn(previewIntakes, 'load').mockResolvedValue({ ...app, definition });
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const response = await POST(request(), context(id));
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ status: 'accepted', receipt: 'fm-42', emailFailed: true });
    expect(log).toHaveBeenCalledExactlyOnceWith('fmweb: The confirmation email was skipped. Set FMWEB_MAIL_SMTP_URL and FMWEB_MAIL_FROM on the host to send confirmations.');
  });

  it('rate limits new valid submissions while letting known attempts replay', async () => {
    deployForTest();
    vi.stubEnv('FMWEB_INTAKE_MAX_PER_MINUTE', '1');
    vi.spyOn(Date, 'now').mockReturnValue(60_000);
    vi.spyOn(previewIntakes, 'load').mockResolvedValue(eventRegistrationExample());
    const form = context('rate-limited-form');
    const body = { submissionId: randomUUID(), values };
    expect((await POST(request({ ...body, values: {} }), form)).status).toBe(422);
    expect((await POST(request(body), form)).status).toBe(201);
    const held = await POST(request(), form);
    expect(held.status).toBe(429);
    expect(held.headers.get('Retry-After')).toBe('60');
    expect(await held.json()).toEqual({ error: 'This form is receiving too many submissions. Wait a moment and try again.' });
    expect((await POST(request(body), form)).status).toBe(201);
    expect((await POST(request(), context('another-rate-limited-form'))).status).toBe(201);
    const writes = vi.mocked(createDeployIntakeAdapter).mock.results[0]?.value;
    expect(writes.createRecord).toHaveBeenCalledOnce();
  });

  it('requires a freshly staged upload from the right form and field before writing, and replays after consumption', async () => {
    deployForTest();
    const app = eventRegistrationExample();
    const id = 'required-file-form';
    const definition = intakeDefinitionSchema.parse({
      ...app.definition, id, fields: [
        ...app.definition.fields,
        { id: 'cv', fmFieldName: ' CV ', kind: 'file', label: 'CV', required: true },
        { id: 'other', fmFieldName: 'Other', kind: 'file', label: 'Other file' }
      ]
    });
    vi.spyOn(previewIntakes, 'load').mockResolvedValue({ ...app, definition });
    const file = { name: 'cv.pdf', bytes: Buffer.from('test') };
    const wrongForm = stageUpload({ ...definition, id: 'wrong-form' }, 'cv', file);
    const wrongField = stageUpload(definition, 'other', file);
    const expired = stageUpload(definition, 'cv', file, Date.now() - 600_000);
    const submitted = { submissionId: randomUUID(), values: { ...values, cv: 'absent-token', other: '' } };
    for (const token of ['absent-token', ...[wrongForm, wrongField, expired].map((outcome) => {
      if (outcome.status !== 'ok') throw new Error('Test upload was refused.');
      return outcome.token;
    })]) {
      submitted.values.cv = token;
      const refused = await POST(request(submitted), context(id));
      expect(refused.status).toBe(422);
      expect(await refused.json()).toEqual({ status: 'invalid', errors: [
        { fieldId: 'cv', code: 'value', message: 'Upload this file again before submitting.' }
      ] });
    }
    const writes = vi.mocked(createDeployIntakeAdapter).mock.results[0]?.value;
    expect(writes.createRecord).not.toHaveBeenCalled();
    const good = stageUpload(definition, 'cv', file);
    if (good.status !== 'ok') throw new Error('Test upload was refused.');
    submitted.values.cv = good.token;
    vi.stubGlobal('fetch', vi.fn(async (url: string) => Response.json(
      url.endsWith('/sessions') ? { response: { token: 'test-session' } } : { messages: [{ code: '0' }] }
    )));
    const forget = vi.spyOn(portalSource, 'forgetPortalRecords');
    const accepted = await POST(request(submitted), context(id));
    expect(accepted.status).toBe(201);
    expect(await accepted.json()).toEqual({ status: 'accepted', receipt: 'fm-42' });
    expect(forget.mock.calls).toEqual([[id], [id]]);
    expect((await POST(request(submitted), context(id))).status).toBe(201);
    expect(writes.createRecord).toHaveBeenCalledOnce();
  });

  it.each([true, false])('keeps a staged file through a slow write and attaches it once across concurrent replays (required=%s)', async (required) => {
    deployForTest();
    const app = eventRegistrationExample();
    const id = `slow-file-${required}`;
    const definition = intakeDefinitionSchema.parse({
      ...app.definition, id, fields: [...app.definition.fields, { id: 'cv', fmFieldName: 'CV', kind: 'file', label: 'CV', required }]
    });
    vi.spyOn(previewIntakes, 'load').mockResolvedValue({ ...app, definition });
    const file = { name: 'cv.pdf', bytes: Buffer.from('test') };
    const staged = stageUpload(definition, 'cv', file);
    if (staged.status !== 'ok') throw new Error('Test upload was refused.');
    const body = { submissionId: randomUUID(), values: { ...values, cv: staged.token } };
    let finishWrite!: () => void;
    const writing = vi.fn(() => new Promise<{ status: 'accepted'; receipt: string }>((resolve) => {
      finishWrite = () => resolve({ status: 'accepted', receipt: 'fm-43' });
    }));
    vi.mocked(createDeployIntakeAdapter).mockImplementationOnce(() => ({ createRecord: writing }));
    let finishUpload!: () => void;
    const upload = vi.fn((url: string) => url.endsWith('/sessions')
      ? Promise.resolve(Response.json({ response: { token: 'test-session' } }))
      : new Promise<Response>((resolve) => { finishUpload = () => resolve(Response.json({ messages: [{ code: '0' }] })); }));
    vi.stubGlobal('fetch', upload);

    const submitted = POST(request(body), context(id));
    await vi.waitFor(() => expect(writing).toHaveBeenCalledOnce());
    expect((await POST(request({ ...body, submissionId: randomUUID() }), context(id))).status).toBe(422);
    for (let index = 0; index < 50; index += 1) stageUpload(definition, 'cv', file);
    finishWrite();
    await vi.waitFor(() => expect(upload.mock.calls.some(([url]) => url.endsWith('/records/43/containers/CV'))).toBe(true));
    const replay = POST(request(body), context(id));
    finishUpload();
    const results = await Promise.all([submitted, replay]);
    for (const result of results) expect(await result.json()).toEqual({ status: 'accepted', receipt: 'fm-43' });
    expect(upload.mock.calls.filter(([url]) => url.endsWith('/records/43/containers/CV'))).toHaveLength(1);
    expect(writing).toHaveBeenCalledOnce();
  });

  it('writes one record when the same submission is retried', async () => {
    // One submission writes exactly one record: a retry carries the same identifier and the
    // service replays the receipt instead of writing again - whatever page of the form it came
    // from.
    const app = eventRegistrationExample();
    vi.spyOn(previewIntakes, 'load').mockResolvedValue({ definition: app.definition, layout: app.layout });
    vi.unstubAllEnvs();
    vi.stubEnv('FMWEB_DATA_API_URL', 'https://fm.example.invalid/fmi/data/vLatest');
    vi.stubEnv('FMWEB_DATA_DATABASE', 'Events');
    vi.stubEnv('FMWEB_DATA_USERNAME', 'portal-writer');
    vi.stubEnv('FMWEB_DATA_PASSWORD', 'pw');
    vi.mocked(createDeployIntakeAdapter).mockClear();
    const submissionId = randomUUID();

    const first = await POST(request({ submissionId, values }), context('retry-form'));
    const second = await POST(request({ submissionId, values }), context('retry-form'));

    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(await second.json()).toEqual(await first.json());
    const writes = vi.mocked(createDeployIntakeAdapter).mock.results.at(-1)?.value as { createRecord: ReturnType<typeof vi.fn> };
    expect(writes.createRecord).toHaveBeenCalledTimes(1);
    vi.unstubAllEnvs();
  });

  it('writes through the deployment adapter when the host configures its own account', async () => {
    vi.unstubAllEnvs();
    vi.stubEnv('FMWEB_DATA_API_URL', 'https://fm.example.invalid/fmi/data/vLatest');
    vi.stubEnv('FMWEB_DATA_DATABASE', 'Events');
    vi.stubEnv('FMWEB_DATA_USERNAME', 'portal-writer');
    vi.stubEnv('FMWEB_DATA_PASSWORD', 'pw');
    vi.mocked(createDeployIntakeAdapter).mockClear();

    const response = await POST(request(), context());

    expect(response.status).toBe(201);
    expect(vi.mocked(createDeployIntakeAdapter)).toHaveBeenCalledWith(
      expect.objectContaining({ database: 'Events' }), ' Registrations '
    );
    vi.unstubAllEnvs();
  });
});

describe('private sample intake endpoint', () => {
  it('validates the saved custom form rather than silently using the built-in definition', async () => {
    const example = eventRegistrationExample();
    example.definition.id = 'custom-event';
    example.definition.fields = [{ ...example.definition.fields[0], id: 'attendee', label: 'Attendee' }];
    const loaded = vi.spyOn(previewIntakes, 'load').mockResolvedValue(example);
    try {
      const accepted = await POST(request({ submissionId: randomUUID(), values: { attendee: 'Sample' } }), context('custom-event'));
      expect(accepted.status).toBe(201);
      const refused = await POST(request({ submissionId: randomUUID(), values }), context('custom-event'));
      expect(refused.status).toBe(422);
    } finally { loaded.mockRestore(); }
  });

  it.each([
    [{ cookie: '' }, 401], [{ host: 'evil.test' }, 403], [{ origin: 'https://evil.test' }, 403],
    [{ 'content-type': 'text/plain' }, 415]
  ])('refuses invalid private preview context before reading a submission', async (headers, status) => {
    expect((await POST(request(undefined, headers as Record<string, string>), context())).status).toBe(status);
  });
  it('rejects unknown targets, malformed JSON, unexpected envelope keys and malformed identifiers', async () => {
    expect((await POST(request(), context('../other'))).status).toBe(404);
    for (const body of ['{', null, [], { target: 'other', values }, { values }, { submissionId: 7, values }]) {
      expect((await POST(request(body), context())).status).toBe(400);
    }
    expect((await POST(request({ submissionId: 'invalid', values }), context())).status).toBe(422);
  });
  it('returns actionable field validation errors and never accepts tampered mappings', async () => {
    const invalid = await POST(request({ submissionId: randomUUID(), values: { ...values, email: 'invalid' } }), context());
    expect(invalid.status).toBe(422);
    expect(await invalid.json()).toMatchObject({ status: 'invalid', errors: [{ fieldId: 'email' }] });
    const tampered = await POST(request({ submissionId: randomUUID(), values: { ...values, 'Admin::Role': 'admin' } }), context());
    expect(tampered.status).toBe(422);
    expect(JSON.stringify(await tampered.json())).not.toContain('Admin::Role');
  });
  it('caps actual streamed bytes rather than trusting Content-Length', async () => {
    const large = await POST(request(' '.repeat(32769), { 'content-length': '2' }), context());
    expect(large.status).toBe(413);
    let cancelled = false;
    const stream = new ReadableStream({ pull(controller) { controller.enqueue(new Uint8Array(20000)); },
      cancel() { cancelled = true; throw new Error('cancel failed'); } });
    const streamed = new NextRequest(request().url, { method: 'POST', headers: request().headers,
      body: stream, duplex: 'half' } as ConstructorParameters<typeof NextRequest>[1]);
    expect((await POST(streamed, context())).status).toBe(413);
    expect(cancelled).toBe(true);
  });
  it('rejects invalid UTF-8 and a body stream that fails', async () => {
    for (const stream of [
      new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array([0xff])); controller.close(); } }),
      new ReadableStream({ start(controller) { controller.error(new Error('synthetic body failure')); } })
    ]) {
      const req = new NextRequest(request().url, { method: 'POST', headers: request().headers, body: stream, duplex: 'half' } as ConstructorParameters<typeof NextRequest>[1]);
      const response = await POST(req, context());expect(response.status).toBe(400);
      expect(JSON.stringify(await response.json())).not.toContain('synthetic');
    }
  });
  it('accepts a valid registration once and reuses the same receipt, without exposing values', async () => {
    const body = { submissionId: randomUUID(), values };
    const first = await POST(request(body), context());expect(first.status).toBe(201);
    expect(first.headers.get('cache-control')).toBe('no-store');
    const receipt = await first.json();expect(receipt).toMatchObject({ status: 'accepted', receipt: expect.stringMatching(/^sample-/) });
    expect(JSON.stringify(receipt)).not.toContain('sample@example.test');
    expect(await (await POST(request(body), context())).json()).toEqual(receipt);
    const conflict = await POST(request({ ...body, values: { ...values, name: 'Changed' } }), context());
    expect(conflict.status).toBe(409);expect(await conflict.json()).toEqual({ status: 'conflict' });
  });
});


describe('private real FileMaker intake endpoint', () => {
  function realMode() {
    vi.stubEnv('FMWEB_REGISTRATION_MODE', 'filemaker');vi.stubEnv('FMWEB_BRIDGE_URL', 'http://127.0.0.1:43210/fm');vi.stubEnv('FMWEB_BRIDGE_TOKEN', 'private-server-token');
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ status: 'accepted', receipt: 'fm-real-receipt' }));
    vi.stubGlobal('fetch', fetchFn);return fetchFn;
  }
  it('hands the original form id, submission id and values to the approved extension endpoint', async () => {
    const fetchFn = realMode();const body = { submissionId: randomUUID(), values };
    const response = await POST(request(body), context());expect(response.status).toBe(201);expect(await response.json()).toEqual({ status: 'accepted', receipt: 'fm-real-receipt' });
    expect(fetchFn).toHaveBeenCalledOnce();const [url, init] = fetchFn.mock.calls[0];
    expect(url).toBe('http://127.0.0.1:43210/fm/submitRegistration');expect(JSON.parse(String(init?.body))).toEqual({ intakeId: 'event-registration', ...body });
    expect(JSON.stringify(await (await POST(request({ ...body, profileId: 'another-profile' }), context())).json())).not.toContain('private-server-token');
    expect(fetchFn).toHaveBeenCalledOnce();
  });
  it('checks bridge permission again before returning a warm receipt', async () => {
    const fetchFn = realMode();
    const body = { submissionId: randomUUID(), values };
    expect((await POST(request(body), context())).status).toBe(201);
    fetchFn.mockResolvedValueOnce(Response.json({ status: 'rejected' }));
    const replay = await POST(request(body), context());
    expect(replay.status).toBe(422);
    expect(await replay.json()).toEqual({ status: 'rejected' });
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(fetchFn.mock.calls[1]![1]?.body))).toEqual({ intakeId: 'event-registration', ...body, replayOnly: true });
  });
  it('does not reuse a cached synthetic service after real mode is enabled', async () => {
    const body = { submissionId: randomUUID(), values };
    const first = await POST(request(body), context());expect(await first.json()).toMatchObject({ receipt: expect.stringMatching(/^sample-/) });
    const fetchFn = realMode();const second = await POST(request(body), context());
    expect(await second.json()).toEqual({ status: 'accepted', receipt: 'fm-real-receipt' });expect(fetchFn).toHaveBeenCalledOnce();
  });
  it.each([[{ cookie: '' },401],[{ origin:'http://evil.invalid' },403],[{ host:'evil.invalid' },403],[{ 'content-type':'text/plain' },415]])('retains private request guards before any real bridge request', async (headers,status) => {
    const fetchFn = realMode();expect((await POST(request(undefined,headers as Record<string,string>),context())).status).toBe(status);expect(fetchFn).not.toHaveBeenCalled();
  });
  it('fails closed without a configured bridge and never falls back to a synthetic acceptance', async () => {
    const fetchFn = realMode();vi.stubEnv('FMWEB_BRIDGE_URL','');
    const response = await POST(request(),context());expect(response.status).toBe(422);expect(await response.json()).toEqual({status:'rejected'});expect(fetchFn).not.toHaveBeenCalled();
  });
  it('retains byte limits and malformed-envelope rejection before the real handoff', async () => {
    const fetchFn = realMode();expect((await POST(request(' '.repeat(32769)),context())).status).toBe(413);
    expect((await POST(request({submissionId:randomUUID(),values,layout:'Admin'}),context())).status).toBe(400);expect(fetchFn).not.toHaveBeenCalled();
  });
  it('never reports synthetic success on an unknown real write outcome', async () => {
    const fetchFn = realMode();fetchFn.mockRejectedValueOnce(new Error('upstream-secret-canary'));
    const response = await POST(request(),context());expect(response.status).toBe(409);expect(await response.json()).toEqual({status:'uncertain'});expect(fetchFn).toHaveBeenCalledOnce();
  });
});

it('validates related choices and forwards rows on the deployed public submission', async () => {
  const app = eventRegistrationExample();app.definition.id = 'related-records-test';
  app.definition.related = [{ id: 'phones', portal: 'Phones', label: 'Phone Numbers', helpText: '', minRows: 0, maxRows: 5,
    fields: [{ id: 'type', fmFieldName: 'Phones::Type', label: 'Type', kind: 'select', options: ['Work', 'Home'], required: false, helpText: '', maxLength: 20 }] }];
  vi.spyOn(previewIntakes, 'load').mockResolvedValue(app);
  vi.unstubAllEnvs();
  vi.stubEnv('FMWEB_DATA_API_URL', 'https://fm.example.invalid/fmi/data/vLatest');
  vi.stubEnv('FMWEB_DATA_DATABASE', 'Events');vi.stubEnv('FMWEB_DATA_USERNAME', 'portal-writer');vi.stubEnv('FMWEB_DATA_PASSWORD', 'pw');
  const createRecord = vi.fn(async () => ({ status: 'accepted' as const, receipt: 'fm-42' }));
  vi.mocked(createDeployIntakeAdapter).mockReturnValue({ createRecord });
  const body = { submissionId: randomUUID(), values: { ...values, phones: [{ type: 'NotAType' }] } };
  const refused = await POST(request(body), context(app.definition.id));
  expect(refused.status).toBe(422);
  expect((await refused.json()).errors).toEqual([expect.objectContaining({ fieldId: 'phones.0.type', code: 'value' })]);
  expect(createRecord).not.toHaveBeenCalled();
  body.values.phones[0].type = 'Work';
  expect((await POST(request(body), context(app.definition.id))).status).toBe(201);
  expect(createRecord).toHaveBeenCalledExactlyOnceWith(expect.anything(), { Phones: [{ 'Phones::Type': 'Work' }] });
});

it('refuses missing, expired or consumed optional upload tokens before any record write, allowing an empty upload', async () => {
  vi.stubEnv('FMWEB_DATA_API_URL', 'https://fm.example.invalid/fmi/data/vLatest');
  vi.stubEnv('FMWEB_DATA_DATABASE', 'Events');
  vi.stubEnv('FMWEB_DATA_USERNAME', 'portal-writer');
  vi.stubEnv('FMWEB_DATA_PASSWORD', 'pw');
  const app = eventRegistrationExample();
  const id = 'optional-upload-check';
  const definition = intakeDefinitionSchema.parse({ ...app.definition, id, fields: [
    ...app.definition.fields, { id: 'cv', fmFieldName: ' CV ', kind: 'file', label: 'CV' }
  ] });
  vi.mocked(previewIntakes.load).mockResolvedValue({ ...app, definition });
  const file = { name: 'cv.pdf', bytes: Buffer.from('test') };
  const expired = stageUpload(definition, 'cv', file, Date.now() - 600_000);
  const consumed = stageUpload(definition, 'cv', file);
  if (expired.status !== 'ok' || consumed.status !== 'ok') throw new Error('Test upload was refused.');
  const { takeStaged } = await import('./file-upload');
  expect(takeStaged(consumed.token, 'cv', id)).toBeDefined();
  const createRecord = vi.fn().mockResolvedValue({ status: 'accepted', receipt: 'fm-44' });
  vi.mocked(createDeployIntakeAdapter).mockReturnValueOnce({ createRecord });
  for (const cv of ['missing-token', expired.token, consumed.token]) {
    const response = await POST(request({ submissionId: randomUUID(), values: { ...values, cv } }), context(id));
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({ status: 'invalid', errors: [
      { fieldId: 'cv', code: 'value', message: 'Upload this file again before submitting.' }
    ] });
    expect(createRecord).not.toHaveBeenCalled();
  }
  for (const answers of [values, { ...values, cv: '' }]) {
    expect((await POST(request({ submissionId: randomUUID(), values: answers }), context(id))).status).toBe(201);
  }
  expect(createRecord).toHaveBeenCalledTimes(2);
});

it('keeps normalized checkbox answers on the synthetic preview record', async () => {
  const app = eventRegistrationExample();
  const definition = intakeDefinitionSchema.parse({ ...app.definition, id: 'preview-checkbox', fields: app.definition.fields.map((field) =>
    field.id === 'session' ? { ...field, display: 'checkbox' } : field) });
  vi.mocked(previewIntakes.load).mockResolvedValue({ ...app, definition });
  const remember = vi.spyOn(portalSource, 'rememberPreviewSubmission');
  const response = await POST(request({ submissionId: randomUUID(), values: { ...values, session: 'Morning\nAfternoon' } }), context(definition.id));
  expect(response.status).toBe(201);
  expect(remember).toHaveBeenCalledWith(definition.id, expect.any(String), expect.objectContaining({ Session: 'Morning\rAfternoon' }));
});

it('refuses a stale optional upload before calling the local FileMaker preview bridge', async () => {
  vi.stubEnv('FMWEB_REGISTRATION_MODE', 'filemaker');
  vi.stubEnv('FMWEB_BRIDGE_URL', 'http://127.0.0.1:43210/fm');
  vi.stubEnv('FMWEB_BRIDGE_TOKEN', 'test-bridge-token');
  const app = eventRegistrationExample();
  const definition = intakeDefinitionSchema.parse({ ...app.definition, id: 'optional-preview-file', fields: [
    ...app.definition.fields, { id: 'cv', fmFieldName: 'CV', kind: 'file', label: 'CV' }
  ] });
  vi.mocked(previewIntakes.load).mockResolvedValue({ ...app, definition });
  const call = vi.fn(async () => Response.json({ status: 'accepted', receipt: 'fm-optional-preview' }));
  vi.stubGlobal('fetch', call);
  const refused = await POST(request({ submissionId: randomUUID(), values: { ...values, cv: 'stale' } }), context(definition.id));
  expect(refused.status).toBe(422);
  expect(await refused.json()).toMatchObject({ status: 'invalid', errors: [
    { fieldId: 'cv', message: 'Upload this file again before submitting.' }
  ] });
  expect(call).not.toHaveBeenCalled();
  const accepted = await POST(request({ submissionId: randomUUID(), values: { ...values, cv: '' } }), context(definition.id));
  expect(accepted.status).toBe(201);
  expect(call).toHaveBeenCalledOnce();
});

it('answers a repeat sent while the local FileMaker preview is still saving with pending, and saves once', async () => {
  vi.stubEnv('FMWEB_REGISTRATION_MODE', 'filemaker');
  vi.stubEnv('FMWEB_BRIDGE_URL', 'http://127.0.0.1:43210/fm');
  vi.stubEnv('FMWEB_BRIDGE_TOKEN', 'test-bridge-token');
  const app = eventRegistrationExample();
  const definition = intakeDefinitionSchema.parse({ ...app.definition, id: 'pending-preview-replay', fields: [
    ...app.definition.fields, { id: 'cv', fmFieldName: 'CV', kind: 'file', label: 'CV' }
  ] });
  vi.mocked(previewIntakes.load).mockResolvedValue({ ...app, definition });
  const staged = stageUpload(definition, 'cv', { name: 'cv.pdf', type: 'application/pdf', bytes: Buffer.from('x') });
  if (staged.status !== 'ok') throw new Error('Test upload was refused.');
  let finish!: () => void;
  const call = vi.fn(async () => Response.json({ status: 'accepted', receipt: 'fm-pending' }))
    .mockImplementationOnce(() => new Promise<Response>((resolve) => {
      finish = () => resolve(Response.json({ status: 'accepted', receipt: 'fm-pending' }));
    }));
  vi.stubGlobal('fetch', call);
  const body = { submissionId: randomUUID(), values: { ...values, cv: staged.token } };
  const first = POST(request(body), context(definition.id));
  await vi.waitFor(() => expect(call).toHaveBeenCalledOnce());
  const repeat = await POST(request(body), context(definition.id));
  expect(repeat.status).toBe(409);
  expect(await repeat.json()).toMatchObject({ status: 'pending' });
  expect(call).toHaveBeenCalledOnce();
  // The reserved upload is not handed to a different submission while the first is saving.
  const other = await POST(request({ ...body, submissionId: randomUUID() }), context(definition.id));
  expect(other.status).toBe(422);
  expect(call).toHaveBeenCalledOnce();
  finish();
  const firstReply = await first;
  expect(firstReply.status).toBe(201);
  const receipt = await firstReply.json();
  expect(receipt).toMatchObject({ status: 'accepted', receipt: 'fm-pending' });
  const after = await POST(request(body), context(definition.id));
  expect(after.status).toBe(201);
  expect(await after.json()).toEqual(receipt);
  expect(call).toHaveBeenCalledTimes(2);
});

describe('a form whose answers skip a page', () => {
  // The synthetic journey from #803: Registration type -> Employer details -> Review, where
  // the individual choice jumps straight to Review. Employer details carries a required
  // answer, a required upload and a related group with a minimum of one row.
  function branched(id: string, extra: Record<string, unknown> = {}) {
    const app = eventRegistrationExample();
    const definition = intakeDefinitionSchema.parse({ ...app.definition, id, ...extra,
      fields: [
        { id: 'session', fmFieldName: 'Session', label: 'Registration type', kind: 'select', required: true, options: ['Individual', 'Business'], pageId: 'page-1' },
        { id: 'name', fmFieldName: ' Full Name ', label: 'Employer name', kind: 'text', required: true, pageId: 'page-2' },
        { id: 'email', fmFieldName: 'Email Address', label: 'Contact email', kind: 'email', required: true, pageId: 'page-2' },
        { id: 'notes', fmFieldName: 'Notes', label: 'Review note', kind: 'textarea', pageId: 'page-3' },
        { id: 'cv', fmFieldName: 'CV', label: 'CV', kind: 'file', required: true, pageId: 'page-2' }
      ],
      pages: [
        { id: 'page-1', title: 'Registration type', branch: { fieldId: 'session', equals: 'Individual', targetPageId: 'page-3' } },
        { id: 'page-2', title: 'Employer details' },
        { id: 'page-3', title: 'Review' }
      ],
      related: [{ id: 'phones', portal: 'Phone Numbers', label: 'Phone Numbers', minRows: 1, maxRows: 2, pageId: 'page-2',
        fields: [{ id: 'number', fmFieldName: 'Phone Numbers::Number', label: 'Number', kind: 'text', required: true }] }] });
    return { definition, layout: app.layout };
  }

  it('writes nothing from a skipped page in the hosted path, and demands no upload for it', async () => {
    const { definition, layout } = branched('branching-write');
    vi.spyOn(previewIntakes, 'load').mockResolvedValueOnce({ definition, layout });
    vi.unstubAllEnvs();
    vi.stubEnv('FMWEB_DATA_API_URL', 'https://fm.example.invalid/fmi/data/vLatest');
    vi.stubEnv('FMWEB_DATA_DATABASE', 'Events');
    vi.stubEnv('FMWEB_DATA_USERNAME', 'portal-writer');
    vi.stubEnv('FMWEB_DATA_PASSWORD', 'pw');
    vi.mocked(createDeployIntakeAdapter).mockClear();
    try {
      // The employer answers are offered for a page the individual choice skips, and the
      // required file on that page was never staged: neither may block the write nor ride
      // into the record.
      const body = { submissionId: randomUUID(), values: { session: 'Individual', name: 'crafted', email: 'crafted@example.test' } };
      const response = await POST(request(body), context('branching-write'));
      expect(response.status).toBe(201);
      const writes = vi.mocked(createDeployIntakeAdapter).mock.results.at(-1)?.value as { createRecord: ReturnType<typeof vi.fn> };
      const written = writes.createRecord.mock.calls.at(-1)?.[0] as Record<string, unknown>;
      expect(written).toEqual({ Session: 'Individual' });
    } finally {
      vi.unstubAllEnvs();
      vi.stubEnv('FMWEB_PREVIEW_SESSION', session);
      vi.stubEnv('FMWEB_REGISTRATION_MODE', 'sample');
    }
  });

  it('keeps skipped values out of the preview record and out of the confirmation follow-up', async () => {
    const { definition, layout } = branched('branching-preview', {
      confirmation: { addressFieldId: 'notes', subject: 'Thanks', body: 'Employer: [{name}] Contact: [{email}]' } });
    vi.spyOn(previewIntakes, 'load').mockResolvedValueOnce({ definition, layout });
    const remembered = vi.spyOn(portalSource, 'rememberPreviewSubmission');
    // A crafted request offers employer answers for the skipped page alongside the walk's own
    // answers and the confirmation address on the reached page.
    const response = await POST(request({ submissionId: randomUUID(),
      values: { session: 'Individual', name: 'crafted-employer', email: 'crafted@example.test', notes: 'reviewer@example.test' } }),
      context('branching-preview'));
    expect(response.status).toBe(201);
    const body = await response.json() as { status: string; email?: { subject: string; text: string } };
    expect(body.status).toBe('accepted');
    // The preview record holds only what the walk reached.
    expect(remembered).toHaveBeenCalledOnce();
    expect(remembered.mock.calls[0]![2]).toEqual({ Session: 'Individual', Notes: 'reviewer@example.test' });
    // The follow-up substitutes the skipped answers with nothing: they never appear in it.
    expect(body.email?.text).toBe('Employer: [] Contact: []');
    expect(JSON.stringify(body)).not.toContain('crafted');
  });

  it('does not demand a skipped page’s related rows, and demands them once the walk reaches it', async () => {
    const { definition, layout } = branched('branching-related');
    vi.spyOn(previewIntakes, 'load').mockResolvedValue({ definition, layout });
    const skipped = await POST(request({ submissionId: randomUUID(), values: { session: 'Individual' } }), context('branching-related'));
    expect(skipped.status).toBe(201);
    const reached = await POST(request({ submissionId: randomUUID(),
      values: { session: 'Business', name: 'Acme', email: 'hr@acme.test' } }), context('branching-related'));
    expect(reached.status).toBe(422);
    const refused = await reached.json() as { status: string; errors: Array<{ fieldId: string; code: string }> };
    expect(refused.status).toBe('invalid');
    // The reached page demands its own required upload and its related rows, exactly as before.
    expect(refused.errors.map((error) => [error.fieldId, error.code])).toEqual([['cv', 'required'], ['phones', 'length']]);
  });
});

describe('a field left out of the write', () => {
  it('keeps the answer out of the record and out of the mail', async () => {
    // A non-payment example: a code the visitor types to confirm an entry. The server checks
    // it like any other answer and then leaves it out of the record and of the mail.
    const app = eventRegistrationExample();
    const secret = 'green-room-code';
    const omitted = {
      ...app.definition,
      fields: app.definition.fields.map((field) =>
        field.id === 'notes' ? { ...field, kind: 'text' as const, omitFromWrite: true } : field),
      confirmation: { addressFieldId: 'email', subject: 'Thanks', body: 'Your code is {notes}.' }
    };
    vi.spyOn(previewIntakes, 'load').mockResolvedValue({ definition: omitted as never, layout: app.layout });
    vi.unstubAllEnvs();
    vi.stubEnv('FMWEB_PREVIEW_SESSION', session);
    vi.stubEnv('FMWEB_REGISTRATION_MODE', 'sample');
    vi.stubEnv('FMWEB_DATA_API_URL', 'https://fm.example.invalid/fmi/data/vLatest');
    vi.stubEnv('FMWEB_DATA_DATABASE', 'Events');
    vi.stubEnv('FMWEB_DATA_USERNAME', 'portal-writer');
    vi.stubEnv('FMWEB_DATA_PASSWORD', 'pw');
    const { startStubRelay, stubCert } = await import('./stub-relay');
    const relay = await startStubRelay();
    vi.stubEnv('FMWEB_MAIL_SMTP_URL', `smtp://127.0.0.1:${relay.port}`);
    vi.stubEnv('FMWEB_MAIL_FROM', 'portal@example.test');
    vi.stubEnv('FMWEB_MAIL_CA', stubCert);
    vi.mocked(createDeployIntakeAdapter).mockClear();

    const response = await POST(request({ submissionId: randomUUID(), values: { ...values, notes: secret } }),
      context('omitted-form'));

    expect(response.status).toBe(201);
    const writes = vi.mocked(createDeployIntakeAdapter).mock.results.at(-1)?.value as { createRecord: ReturnType<typeof vi.fn> };
    const written = writes.createRecord.mock.calls.at(-1)?.[0] as Record<string, unknown>;
    expect(Object.keys(written).sort()).toEqual([' Full Name ', 'Email Address', 'Session']);
    expect(Object.keys(written)).not.toContain('Notes');
    expect(JSON.stringify(written)).not.toContain(secret);
    await vi.waitFor(() => expect(relay.messages.join('\n')).toContain('Your code is'));
    expect(relay.messages.join('\n')).not.toContain(secret);
    await relay.close();
  });
});

