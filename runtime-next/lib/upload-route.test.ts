// The upload endpoint, driven through the real route: what it refuses and what it holds.
import { randomUUID } from 'node:crypto';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { previewIntakes } from './intake-registry';
import { eventRegistrationExample } from './registration-example';
import { POST } from '../app/api/intake/[id]/upload/route';
import { UPLOAD_BODY_CAP } from './file-upload';

const session = 's'.repeat(64);
const context = (id = 'event-registration') => ({ params: Promise.resolve({ id }) });
const definition = () => {
  const app = eventRegistrationExample();
  return {
    ...app.definition,
    fields: [{ id: 'cv', fmFieldName: 'CV', label: 'Your CV', kind: 'file', maxBytes: 1024, accept: ['.pdf'] },
      ...app.definition.fields.map((field) => ({ ...field }))]
  } as never;
};
function upload(field: string, name: string, type: string, bytes: Buffer): NextRequest {
  const body = new FormData();
  body.append('field', field);
  body.append('file', new File([new Uint8Array(bytes)], name, { type }));
  return new NextRequest('http://127.0.0.1:3000/api/intake/event-registration/upload', {
    method: 'POST', headers: { host: '127.0.0.1:3000', origin: 'http://127.0.0.1:3000', cookie: `fmweb_preview=${session}` }, body
  });
}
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
    expect(randomUUID()).toMatch(/^[0-9a-f-]{36}$/);
  });
});
