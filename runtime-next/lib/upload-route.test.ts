// The upload endpoint, driven through the real route: what it refuses and what it holds.
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { intakeDefinitionSchema } from '@fmweb/shared';
import { previewIntakes } from './intake-registry';
import { eventRegistrationExample } from './registration-example';
import { POST } from '../app/api/intake/[id]/upload/route';
import { stageUpload, stagedFile, takeStaged, UPLOAD_BODY_CAP } from './file-upload';
import * as deployment from './filemaker-deploy';
import { POST as submit } from '../app/api/intake/[id]/route';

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
const context = (id = 'event-registration') => ({ params: Promise.resolve({ id }) });
const definition = () => {
  const app = eventRegistrationExample();
  return intakeDefinitionSchema.parse({
    ...app.definition,
    fields: [{ id: 'cv', fmFieldName: 'CV', label: 'Your CV', kind: 'file', maxBytes: 1024, accept: ['.pdf'] },
      ...app.definition.fields.map((field) => ({ ...field }))]
  });
};
function upload(field: string, name: string, type: string, bytes: Buffer, options: { url?: string; length?: number } = {}): NextRequest {
  const body = new FormData();
  body.append('field', field);
  body.append('file', new File([new Uint8Array(bytes)], name, { type }));
  const url = options.url ?? 'http://127.0.0.1:3000/api/intake/event-registration/upload';
  return new NextRequest(url, {
    method: 'POST', headers: { origin: new URL(url).origin, host: new URL(url).host, cookie: `fmweb_preview=${session}`,
      ...(options.length === undefined ? {} : { 'content-length': String(options.length) }) }, body
  });
}
const pdf = (options?: { url?: string; length?: number }) => upload('cv', 'cv.pdf', 'application/pdf', Buffer.from('test'), options);
beforeEach(() => {
  vi.stubEnv('FMWEB_PREVIEW_SESSION', session);
  vi.stubEnv('FMWEB_REGISTRATION_MODE', 'sample');
  vi.spyOn(previewIntakes, 'load').mockResolvedValue({ definition: definition(), layout: eventRegistrationExample().layout });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

describe('the upload endpoint enforces the field bounds', () => {
  it('refuses what is larger or the wrong type, and accepts what fits', async () => {
    const tooBig = await POST(upload('cv', 'cv.pdf', 'application/pdf', Buffer.alloc(1025)), context());
    expect(tooBig.status).toBe(422);
    expect((await tooBig.json()).error).toContain('larger than this form allows');
    const wrong = await POST(upload('cv', 'cv.exe', 'application/pdf', Buffer.from('x')), context());
    expect(wrong.status).toBe(422);
    expect((await wrong.json()).error).toContain('not one this form allows');
    const shaped = await POST(upload('cv', '../evil.pdf', 'application/pdf', Buffer.from('x')), context());
    expect(shaped.status).toBe(422);
    // A file field that does not exist never takes one.
    const noField = await POST(upload('name', 'cv.pdf', 'application/pdf', Buffer.from('x')), context());
    expect(noField.status).toBe(422);
    expect((await noField.json()).error).toContain('no such file field');
    const ok = await POST(upload('cv', 'cv.pdf', 'application/pdf', Buffer.from('hello')), context());
    expect(ok.status).toBe(201);
    expect((await ok.json()).token).toMatch(/^[0-9a-f]{48}$/);
  });

  it('refuses a request that carries two file parts instead of taking the first', async () => {
    const body = new FormData();
    body.append('field', 'cv');
    body.append('file', new File([new Uint8Array(4)], 'cv.pdf', { type: 'application/pdf' }));
    body.append('file', new File([new Uint8Array(4)], 'other.pdf', { type: 'application/pdf' }));
    const url = 'http://127.0.0.1:3000/api/intake/event-registration/upload';
    const request = new NextRequest(url, {
      method: 'POST',
      headers: { origin: 'http://127.0.0.1:3000', host: '127.0.0.1:3000', cookie: `fmweb_preview=${session}` },
      body
    });
    const response = await POST(request, context());
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'Send one file.' });
  });

  it('refuses a file that arrives under another name, the way it always did', async () => {
    // The name of the part is part of the contract: only the part named "file" is the upload.
    // Counting every file part would have widened the route to take a file under any name.
    const body = new FormData();
    body.append('field', 'cv');
    body.append('attachment', new File([new Uint8Array(4)], 'cv.pdf', { type: 'application/pdf' }));
    const url = 'http://127.0.0.1:3000/api/intake/event-registration/upload';
    const request = new NextRequest(url, {
      method: 'POST',
      headers: { origin: 'http://127.0.0.1:3000', host: '127.0.0.1:3000', cookie: `fmweb_preview=${session}` },
      body
    });
    const response = await POST(request, context());
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'Send one file.' });
    // The part the portal sends is still the one that is taken.
    const ok = await POST(pdf(), context());
    expect(ok.status).toBe(201);
    const { token } = await ok.json() as { token: string };
    takeStaged(token, 'cv', 'event-registration');
  });

  it('refuses a body larger than the cap before holding it', async () => {
    // The fail-before case (the review's P1): the body was buffered without a bound, so a
    // request could make the public portal hold gigabytes.
    const body = new FormData();
    body.append('field', 'cv');
    body.append('file', new File([new Uint8Array(16)], 'cv.pdf', { type: 'application/pdf' }));
    const request = new NextRequest('http://127.0.0.1:3000/api/intake/event-registration/upload', {
      method: 'POST', headers: { host: '127.0.0.1:3000', origin: 'http://127.0.0.1:3000',
        cookie: `fmweb_preview=${session}`, 'content-length': String(UPLOAD_BODY_CAP + 1) }, body
    });
    const response = await POST(request, context());
    expect(response.status).toBe(413);
    expect(UPLOAD_BODY_CAP).toBeGreaterThan(1024 * 1024);
  });

  it('checks the selected field’s multipart length before reading a request', async () => {
    const example = eventRegistrationExample();
    const form = definition();
    vi.mocked(previewIntakes.load).mockResolvedValue({ ...example, definition: intakeDefinitionSchema.parse({ ...form,
      fields: [...form.fields, { id: 'large', fmFieldName: 'Large', label: 'Large file', kind: 'file', maxBytes: 100_000 }] }) });
    const url = 'http://127.0.0.1:3000/api/intake/event-registration/upload?field=cv';
    const request = pdf({ url, length: 6000 });
    const read = vi.spyOn(request.body!, 'getReader');
    const refused = await POST(request, context());
    expect(refused.status).toBe(413);
    expect(await refused.json()).toEqual({ error: 'That file is larger than this form allows.' });
    expect(read).not.toHaveBeenCalled();
    // A file at its exact limit still fits with the multipart overhead.
    const fits = await POST(upload('cv', 'cv.pdf', 'application/pdf', Buffer.alloc(1024), { url, length: 1280 }), context());
    expect(fits.status).toBe(201);
    const mismatch = await POST(upload('large', 'large.pdf', 'application/pdf', Buffer.from('x'), { url }), context());
    expect(mismatch.status).toBe(422);
  });

  it('limits concurrent body reads and frees slots when those reads fail', async () => {
    const controllers: ReadableStreamDefaultController<Uint8Array>[] = [];
    const requests = Array.from({ length: 4 }, () => new NextRequest('http://127.0.0.1:3000/api/intake/event-registration/upload', {
      method: 'POST', headers: { host: '127.0.0.1:3000', origin: 'http://127.0.0.1:3000', cookie: `fmweb_preview=${session}` },
      body: new ReadableStream<Uint8Array>({ start(controller) { controllers.push(controller); } }), duplex: 'half'
    } as never));
    const readers = requests.map((request) => vi.spyOn(request.body!, 'getReader'));
    const pending = requests.map((request) => POST(request, context()));
    try {
      await vi.waitFor(() => { for (const read of readers) expect(read).toHaveBeenCalledOnce(); });
      const request = pdf();
      const read = vi.spyOn(request.body!, 'getReader');
      const refused = await POST(request, context());
      expect(refused.status).toBe(503);
      expect(await refused.json()).toEqual({ error: 'The portal is receiving too many files. Try uploading again shortly.' });
      expect(read).not.toHaveBeenCalled();
    } finally {
      for (const controller of controllers) controller.error(new Error('test upload disconnected'));
      expect((await Promise.all(pending)).map((response) => response.status)).toEqual([415, 415, 415, 415]);
    }
    expect((await POST(pdf(), context())).status).toBe(201);
  });

  it('cancels slow bodies and frees the upload slots once the time for the allowed size is up', async () => {
    vi.useFakeTimers();
    const url = 'http://127.0.0.1:3000/api/intake/event-registration/upload';
    const bodies = Array.from({ length: 4 }, () => {
      let controller!: ReadableStreamDefaultController<Uint8Array>;
      const cancel = vi.fn();
      const body = new ReadableStream<Uint8Array>({ start(stream) { controller = stream; }, cancel });
      const request = new NextRequest(url, {
        method: 'POST', headers: { host: '127.0.0.1:3000', origin: 'http://127.0.0.1:3000',
          cookie: `fmweb_preview=${session}`, 'content-type': 'multipart/form-data; boundary=x' }, body, duplex: 'half'
      } as never);
      return { request, controller, cancel };
    });
    const pending = bodies.map(({ request }) => POST(request, context()));
    try {
      await vi.advanceTimersByTimeAsync(30_000);
      for (const { controller } of bodies) controller.enqueue(new Uint8Array([1]));
      // Every limit is at least 31 seconds, so the slots are still held here.
      await vi.advanceTimersByTimeAsync(500);
      for (const { cancel } of bodies) expect(cancel).not.toHaveBeenCalled();
      expect((await POST(pdf(), context())).status).toBe(503);

      await vi.advanceTimersByTimeAsync(120_000);
      for (const { cancel } of bodies) expect(cancel).toHaveBeenCalledOnce();
      for (const response of await Promise.all(pending)) {
        expect(response.status).toBe(408);
        expect(await response.json()).toEqual({ error: 'The upload took too long. Try again.' });
      }
      expect((await POST(pdf(), context())).status).toBe(201);
    } finally {
      for (const { controller, cancel } of bodies) {
        if (!cancel.mock.calls.length) controller.error(new Error('test upload disconnected'));
      }
      await Promise.all(pending);
      vi.useRealTimers();
    }
  });

  it('shares the form’s configured limit with a separate counter for uploads', async () => {
    vi.stubEnv('FMWEB_PREVIEW_SESSION', undefined);
    vi.stubEnv('FMWEB_DATA_API_URL', 'https://fm.example.test');
    vi.stubEnv('FMWEB_DATA_DATABASE', 'Test');
    vi.stubEnv('FMWEB_DATA_USERNAME', 'writer');
    vi.stubEnv('FMWEB_DATA_PASSWORD', 'test-password');
    vi.stubEnv('FMWEB_INTAKE_MAX_PER_MINUTE', '1');
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now());
    const write = vi.fn(async () => ({ status: 'accepted' as const, receipt: 'fm-42' }));
    vi.spyOn(deployment, 'createDeployIntakeAdapter').mockReturnValue({ createRecord: write });
    const url = 'https://portal.example.test/api/intake/event-registration/upload';
    const first = await POST(pdf({ url }), context());
    expect(first.status).toBe(201);
    expect(first.headers.get('Strict-Transport-Security')).toBe('max-age=31536000');
    const request = pdf({ url });
    const read = vi.spyOn(request.body!, 'getReader');
    const held = await POST(request, context());
    expect(held.status).toBe(429);
    expect(held.headers.get('Retry-After')).toBe('60');
    expect(read).not.toHaveBeenCalled();
    expect((await POST(pdf({ url }), context('other-form'))).status).toBe(201);
    const saved = await submit(new NextRequest('https://portal.example.test/api/intake/event-registration', {
      method: 'POST', headers: { origin: 'https://portal.example.test', 'content-type': 'application/json' }, body: JSON.stringify({ submissionId: randomUUID(),
        values: { name: 'Test Attendee', email: 'test@example.test', session: 'Morning' } })
    }), context());
    expect(saved.status).toBe(201);
    expect(write).toHaveBeenCalledOnce();
    clock.mockReturnValue(Date.now() + 60_000);
    expect((await POST(pdf({ url }), context())).status).toBe(201);
  });

  it('refuses a full waiting store before reading and makes room after a file is used', async () => {
    const now = Date.now() + 20 * 60_000;
    vi.spyOn(Date, 'now').mockReturnValue(now);
    const tokens = Array.from({ length: 50 }, () => {
      const result = stageUpload(definition(), 'cv', { name: 'cv.pdf', bytes: Buffer.from('x') });
      if (result.status !== 'ok') throw new Error('Test upload was refused.');
      return result.token;
    });
    const request = pdf();
    const read = vi.spyOn(request.body!, 'getReader');
    const refused = await POST(request, context());
    expect(refused.status).toBe(429);
    expect(await refused.json()).toEqual({ error: 'Too many uploads are waiting. Try again in a few minutes.' });
    expect(read).not.toHaveBeenCalled();
    expect(stagedFile(tokens[0]!, 'cv', 'event-registration', now)?.name).toBe('cv.pdf');
    takeStaged(tokens[0]!, 'cv', 'event-registration');
    const admitted = await POST(pdf(), context());
    expect(admitted.status).toBe(201);
    for (const token of [...tokens.slice(1), (await admitted.json()).token as string]) takeStaged(token, 'cv', 'event-registration');
  });

  it('refuses a chunked body that runs past the cap, and every malformed part', async () => {
    // The streaming cap is the one that stops a body with no length to declare (the review's
    // P2): the read is cut and cancelled, and nothing unbounded is held.
    let cancelled = false;
    const big = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let index = 0; index < 20; index += 1) controller.enqueue(new Uint8Array(1024 * 1024));
        controller.close();
      },
      cancel() { cancelled = true; }
    });
    const request = new NextRequest('http://127.0.0.1:3000/api/intake/event-registration/upload', {
      method: 'POST', headers: { host: '127.0.0.1:3000', origin: 'http://127.0.0.1:3000', cookie: `fmweb_preview=${session}`,
        'content-type': 'multipart/form-data; boundary=x' }, body: big as unknown as BodyInit, duplex: 'half'
    } as never);
    const response = await POST(request, context());
    expect(response.status).toBe(413);
    // The read is cut AND cancelled: the request cannot keep the stream feeding.
    expect(cancelled).toBe(true);
    // An empty file, a missing one, and a form that is not a form: each says what it is.
    const empty = await POST(upload('cv', 'cv.pdf', 'application/pdf', Buffer.alloc(0)), context());
    expect(empty.status).toBe(422);
    expect((await empty.json()).error).toContain('empty');
    const missing = await POST(new NextRequest('http://127.0.0.1:3000/api/intake/event-registration/upload', {
      method: 'POST', headers: { host: '127.0.0.1:3000', origin: 'http://127.0.0.1:3000', cookie: `fmweb_preview=${session}`,
        'content-type': 'multipart/form-data; boundary=x' }, body: '--x--\r\n', duplex: 'half'
    } as never), context());
    expect([400, 415, 422]).toContain(missing.status);
    const notForm = await POST(new NextRequest('http://127.0.0.1:3000/api/intake/event-registration/upload', {
      method: 'POST', headers: { host: '127.0.0.1:3000', origin: 'http://127.0.0.1:3000', cookie: `fmweb_preview=${session}`,
        'content-type': 'text/plain' }, body: 'not a form', duplex: 'half'
    } as never), context());
    expect(notForm.status).toBe(415);
  });

  it('keeps the gates of the other routes', async () => {
    // The upload carries the same doors as every public write: no session, no entry.
    const body = new FormData();
    body.append('field', 'cv');
    body.append('file', new File([new Uint8Array(4)], 'cv.pdf', { type: 'application/pdf' }));
    const noSession = await POST(new NextRequest('http://127.0.0.1:3000/api/intake/event-registration/upload', {
      method: 'POST', headers: { host: '127.0.0.1:3000', origin: 'http://127.0.0.1:3000' }, body }), context());
    expect(noSession.status).toBe(401);
    const crossOrigin = await POST(new NextRequest('http://127.0.0.1:3000/api/intake/event-registration/upload', {
      method: 'POST', headers: { host: '127.0.0.1:3000', origin: 'https://evil.invalid', cookie: `fmweb_preview=${session}` }, body }), context());
    expect(crossOrigin.status).toBe(403);
    const launch = await POST(pdf({ url: 'http://127.0.0.1:3000/api/intake/event-registration/upload?launch=test' }), context());
    expect(launch.status).toBe(401);
  });
});
