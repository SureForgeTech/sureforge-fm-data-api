import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import type * as NextServer from 'next/server';
import type { POST as SignInPost } from '../app/api/portal/[id]/sign-in/route';
import { intakeDefinitionSchema } from '@fmweb/shared';
import { eventRegistrationExample } from './registration-example';

const mocks = vi.hoisted(() => ({
  after: vi.fn<(job: () => Promise<void>) => void>(),
  send: vi.fn(async () => undefined),
  load: vi.fn(),
  source: vi.fn()
}));
vi.mock('next/server', async (original) => ({ ...await original<typeof NextServer>(), after: mocks.after }));
vi.mock('./mail', () => ({ sendMail: mocks.send }));
vi.mock('./intake-registry', () => ({ previewIntakes: { load: mocks.load } }));
vi.mock('./portal-source', () => ({ portalSourceFor: mocks.source }));

const example = eventRegistrationExample();
const definition = intakeDefinitionSchema.parse({
  ...example.definition, title: 'Customer records\r\nExtra line',
  views: { customerEmailFieldId: 'email', list: { access: 'customer', fields: ['name'] }, detail: { access: 'customer', fields: ['name'] } }
});
const email = 'alice@example.test';
const host = 'localhost:3000';
const origin = `http://${host}`;
const rows = [
  { recordId: 'a', values: { ' Full Name ': 'Alice record', 'Email Address': email } },
  { recordId: 'b', values: { ' Full Name ': 'Bob record', 'Email Address': 'bob@example.test' } }
];
let post: typeof SignInPost;

function request(body: object, formId = definition.id, extra: Record<string, string> = {}) {
  return post(new NextRequest(`${origin}/api/portal/${formId}/sign-in`, {
    method: 'POST', headers: { host, origin, cookie: 'fmweb_preview=private-preview', ...extra },
    body: JSON.stringify(body)
  }), { params: Promise.resolve({ id: formId }) });
}

function deploy() {
  vi.stubEnv('FMWEB_PREVIEW_SESSION', '');
  vi.stubEnv('FMWEB_DATA_API_URL', 'https://fm.example.invalid/fmi/data/vLatest');
  vi.stubEnv('FMWEB_DATA_DATABASE', 'Events');
  vi.stubEnv('FMWEB_DATA_USERNAME', 'portal');
  vi.stubEnv('FMWEB_DATA_PASSWORD', 'test');
}

function heldCode(challenge: string): string {
  const state = Reflect.get(globalThis, Symbol.for('fmweb.customerSessions')) as {
    challenges: Map<string, { code: string }>;
  };
  const code = state.challenges.get(challenge)?.code;
  if (!code) throw new Error('Expected a pending customer code.');
  return code;
}

beforeEach(async () => {
  vi.clearAllMocks();
  Reflect.deleteProperty(globalThis, Symbol.for('fmweb.customerSessions'));
  vi.resetModules();
  vi.stubEnv('FMWEB_PREVIEW_SESSION', 'private-preview');
  vi.stubEnv('FMWEB_MAIL_SMTP_URL', 'smtps://mail.example.test');
  vi.stubEnv('FMWEB_MAIL_FROM', 'portal@example.test');
  vi.stubEnv('FMWEB_MAIL_CA', 'test CA');
  mocks.load.mockResolvedValue({ ...example, definition });
  mocks.source.mockReturnValue({ all: async () => rows, get: async (id: string) => rows.find((row) => row.recordId === id) });
  ({ POST: post } = await import('../app/api/portal/[id]/sign-in/route'));
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

it('returns the same deployed shape for known and unknown addresses and only emails eligible addresses after the reply', async () => {
  deploy();
  const issue = async (email: string) => {
    const response = await request({ action: 'request', email });
    expect(response.status).toBe(202);
    const body = await response.json();
    expect(body).toEqual({ status: 'sent', challenge: expect.stringMatching(/^[a-f0-9]{64}$/), expiresInSeconds: 600 });
    return body;
  };
  await issue(email);
  expect(mocks.source).not.toHaveBeenCalled();
  expect(mocks.send).not.toHaveBeenCalled();
  await mocks.after.mock.calls[0]![0]();
  expect(mocks.send).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ url: 'smtps://mail.example.test', from: 'portal@example.test', tls: { ca: 'test CA' } }),
    { from: 'portal@example.test', to: email, subject: 'Your sign-in code for Customer records  Extra line',
      text: expect.stringMatching(/^Your sign-in code for Customer records {2}Extra line is \d{10}\. It lasts 10 minutes\. If you did not request it, you can ignore this email\.$/) }
  );

  for (let count = 0; count < 4; count += 1) await issue(email);
  const unknown = await issue('unknown@example.test');
  mocks.send.mockClear();
  await mocks.after.mock.calls[5]![0]();
  expect(mocks.send).not.toHaveBeenCalled();
  // The address that has reached its hourly limit is told to wait, and nothing is scheduled for
  // it: there is no code that could be handed out.
  const limited = await request({ action: 'request', email: ' ALICE@EXAMPLE.TEST ' });
  expect(limited.status).toBe(429);
  expect(mocks.after).toHaveBeenCalledTimes(6);
  expect(await limited.json()).toEqual({ error: 'Too many code requests. Try again shortly.' });
  expect((await request({ action: 'verify', challenge: unknown.challenge, code: '0000000000' })).status).toBe(401);
});

it('treats another owner or an own record hidden by the saved rule as ineligible for mail', async () => {
  deploy();
  const blocked = { access: 'customer', fields: ['name'], filter: [{ fieldId: 'name', equals: 'Allowed name' }] };
  mocks.load.mockResolvedValue({ ...example, definition: intakeDefinitionSchema.parse({
    ...definition, views: { customerEmailFieldId: 'email', list: blocked, detail: blocked }
  }) });
  expect((await request({ action: 'request', email })).status).toBe(202);
  await mocks.after.mock.calls[0]![0]();
  expect(mocks.send).not.toHaveBeenCalled();
});

it('uses the customer detail filter when no customer list is configured', async () => {
  deploy();
  mocks.load.mockResolvedValue({ ...example, definition: intakeDefinitionSchema.parse({
    ...definition, views: { customerEmailFieldId: 'email', detail: definition.views!.detail }
  }) });
  expect((await request({ action: 'request', email })).status).toBe(202);
  await mocks.after.mock.calls[0]![0]();
  expect(mocks.source).toHaveBeenCalledWith(expect.anything(), expect.any(String), 'detail', undefined, email);
  expect(mocks.send).toHaveBeenCalledTimes(1);
});

it('holds the per-address delivery limit until an hour has elapsed', async () => {
  deploy();
  const start = Date.UTC(2026, 0, 1);
  const clock = vi.spyOn(Date, 'now').mockReturnValue(start);
  async function issueAndRunDelivery() {
    expect((await request({ action: 'request', email })).status).toBe(202);
    await mocks.after.mock.lastCall![0]();
  }

  for (let count = 0; count < 5; count += 1) await issueAndRunDelivery();
  expect(mocks.send).toHaveBeenCalledTimes(5);
  clock.mockReturnValue(start + 59 * 60_000);
  // The address has reached its limit: the caller is told to wait and no code is handed out.
  const limited = await request({ action: 'request', email });
  expect(limited.status).toBe(429);
  expect(mocks.send).toHaveBeenCalledTimes(5);
  clock.mockReturnValue(start + 60 * 60_000);
  await issueAndRunDelivery();
  expect(mocks.send).toHaveBeenCalledTimes(6);
});

it('refuses the correct deployed code for an address with no matching records', async () => {
  deploy();
  const { challenge } = await (await request({ action: 'request', email: 'unknown@example.test' })).json();
  const code = heldCode(challenge);
  await mocks.after.mock.lastCall![0]();
  expect(mocks.send).not.toHaveBeenCalled();
  const response = await request({ action: 'verify', challenge, code });
  expect(response.status).toBe(401);
  expect(await response.json()).toEqual({ error: 'That code could not be verified. Try again or request a new code.' });
  expect(response.headers.has('Set-Cookie')).toBe(false);
});

it('issues a secure token-only cookie in deployment using the emailed code', async () => {
  deploy();
  const { challenge } = await (await request({ action: 'request', email })).json();
  await mocks.after.mock.calls[0]![0]();
  const message = (mocks.send.mock.calls as unknown as Array<[unknown, { text: string }]>)[0]![1];
  const code = message.text.match(/\b\d{10}\b/)![0];
  const response = await request({ action: 'verify', challenge, code });
  expect(response.status).toBe(200);
  expect(response.headers.get('set-cookie')).toMatch(/^fmweb_customer=[a-f0-9]{64}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=28800; Secure$/);
});

it('includes a preview code without scheduling any email and allows only one overlapping redemption', async () => {
  const response = await request({ action: 'request', email });
  expect(response.status).toBe(202);
  const { challenge, previewCode } = await response.json();
  expect(previewCode).toMatch(/^\d{10}$/);
  expect(mocks.after).not.toHaveBeenCalled();
  expect(mocks.send).not.toHaveBeenCalled();

  const input = { action: 'verify', challenge, code: previewCode };
  const wrongForm = await request(input, 'another-form');
  const [first, second] = await Promise.all([request(input), request(input)]);
  const denied = first.status === 401 ? first : second;
  const accepted = first.status === 200 ? first : second;
  expect([first.status, second.status].sort()).toEqual([200, 401]);
  expect(await wrongForm.json()).toEqual(await denied.json());
  const cookie = accepted.headers.get('set-cookie')!.split(';')[0]!;
  const signedOut = await request({ action: 'sign-out' }, definition.id, { cookie: `fmweb_preview=private-preview; ${cookie}` });
  expect(signedOut.status).toBe(200);
  expect(signedOut.headers.get('set-cookie')).toBe('fmweb_customer=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0');
  const { customerViewAccess } = await import('./customer-session');
  expect(customerViewAccess(cookie.split('=')[1])).toEqual({ status: 'signed-out' });
  expect((await request({ action: 'sign-out' })).status).toBe(200);
});

it('refuses a cross-origin post before loading the form', async () => {
  const response = await request({ action: 'request', email }, definition.id, { origin: 'https://foreign.example.test' });
  expect(response.status).toBe(403);
  expect(await response.json()).toEqual({ error: 'This request must come from the portal.' });
  expect(mocks.load).not.toHaveBeenCalled();
});

it('refuses missing preview credentials before serving a code', async () => {
  const response = await request({ action: 'request', email }, definition.id, { cookie: '' });
  expect(response.status).toBe(401);
  expect(await response.json()).toEqual({ error: 'Preview session is required.' });
});

it('refuses an oversized streamed body even without a content length', async () => {
  const chunks = ['{"action":"sign-out","padding":"', 'a'.repeat(2048), 'b'.repeat(2048), '"}'];
  const body = new ReadableStream({
    pull(controller) {
      const chunk = chunks.shift();
      if (chunk) controller.enqueue(new TextEncoder().encode(chunk));
      else controller.close();
    }
  });
  const input = new NextRequest(`${origin}/api/portal/form/sign-in`, {
    method: 'POST', headers: { host, origin, cookie: 'fmweb_preview=private-preview' },
    body, duplex: 'half'
  });
  const response = await post(input, { params: Promise.resolve({ id: definition.id }) });
  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({ error: 'Send a JSON object of at most 4096 bytes.' });
  expect(mocks.load).not.toHaveBeenCalled();
});

it('refuses a customer sign-in request on a public form', async () => {
  mocks.load.mockResolvedValue(example);
  const response = await request({ action: 'request', email });
  expect(response.status).toBe(404);
  expect(await response.json()).toEqual({ error: 'This form has no customer record pages.' });
});

it('rejects a malformed address', async () => {
  const response = await request({ action: 'request', email: 'a..b@example.test' });
  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({ error: 'Enter a valid email address.' });
});

it('rejects an unknown action', async () => {
  const response = await request({ action: 'other' });
  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({ error: 'Choose a sign-in action.' });
});

it('reports missing SMTP settings for every valid address without logging personal data', async () => {
  deploy();
  vi.stubEnv('FMWEB_MAIL_SMTP_URL', '');
  vi.stubEnv('FMWEB_MAIL_FROM', '');
  const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  for (const address of [email, 'unknown@example.test']) {
    const response = await request({ action: 'request', email: address });
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: 'Sign-in email is temporarily unavailable. Try again later.' });
  }
  expect(log.mock.calls.flat().join(' ')).toContain('FMWEB_MAIL_SMTP_URL and FMWEB_MAIL_FROM');
  expect(log.mock.calls.flat().join(' ')).not.toContain('@');
  expect(mocks.after).not.toHaveBeenCalled();
});

it('rejects the thirty-first process-wide request with Retry-After', async () => {
  for (let index = 0; index < 30; index += 1) {
    expect((await request({ action: 'request', email: `user${index}@example.test` })).status).toBe(202);
  }
  const refused = await request({ action: 'request', email });
  expect(refused.status).toBe(429);
  expect(refused.headers.get('Retry-After')).toMatch(/^[1-9]\d*$/);
  expect(await refused.json()).toEqual({ error: 'Too many code requests. Try again shortly.' });
});

it('rejects a staff token on customer routes and a customer token on staff routes', async () => {
  deploy();
  vi.stubEnv('FMWEB_STAFF_SECRET', 'a'.repeat(64));
  const { issueStaffSession, staffSessionCookie } = await import('./staff-session');
  const { requestCustomerCode, verifyCustomerCode, customerCookie } = await import('./customer-session');
  const { GET: list } = await import('../app/api/portal/[id]/route');
  const { GET: detail } = await import('../app/api/portal/[id]/record/[recordId]/route');
  const staffToken = issueStaffSession({ name: 'staff', secret: 'a'.repeat(64), role: 'edit' });
  const readList = (cookie: string) => list(new NextRequest(`${origin}/api/portal/${definition.id}`, { headers: { cookie } }),
    { params: Promise.resolve({ id: definition.id }) });
  const readDetail = (cookie: string) => detail(new NextRequest(`${origin}/api/portal/${definition.id}/record/a`, { headers: { cookie } }),
    { params: Promise.resolve({ id: definition.id, recordId: 'a' }) });

  for (const read of [readList, readDetail]) {
    const staff = await read(staffSessionCookie(staffToken).split(';')[0]!);
    expect(staff.status).toBe(401);
    expect(await staff.json()).toEqual({ error: 'Customer sign-in is required.' });
    expect((await read(`fmweb_customer=${staffToken}`)).status).toBe(401);
  }
  const challenge = requestCustomerCode(definition.id, email);
  if (!('challenge' in challenge)) throw new Error('No challenge');
  const verified = verifyCustomerCode(definition.id, challenge.challenge, challenge.code);
  if (!verified || !('token' in verified)) throw new Error('No session');
  const cookie = customerCookie(verified.token).split(';')[0]!;
  expect((await readList(cookie)).status).toBe(200);
  expect((await readDetail(cookie)).status).toBe(200);

  const staffViews = intakeDefinitionSchema.parse({ ...definition, views: {
    list: { ...definition.views!.list, access: 'staff' }, detail: { ...definition.views!.detail, access: 'staff' }
  } });
  mocks.load.mockResolvedValue({ ...example, definition: staffViews });
  for (const read of [readList, readDetail]) {
    const refused = await read(cookie);
    expect(refused.status).toBe(401);
    expect(await refused.json()).toEqual({ error: 'Staff sign-in is required.' });
  }
});

it('refuses a partially configured deployment before considering the host or body', async () => {
  deploy();
  vi.stubEnv('FMWEB_DATA_PASSWORD', '');
  const response = await request({ action: 'request', email });
  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({ error: 'This portal is temporarily unavailable. Try again later.' });
  expect(mocks.load).not.toHaveBeenCalled();
});

it('refuses a non-preview host even when the preview cookie is present', async () => {
  const response = await request({ action: 'request', email }, definition.id, {
    host: 'foreign.example.test', origin: 'https://foreign.example.test'
  });
  expect(response.status).toBe(403);
  expect(await response.json()).toEqual({ error: 'Preview Host is not allowed.' });
});

it('refuses the correct deployed code after a failed delivery and logs only a generic error', async () => {
  deploy();
  const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const issued = await request({ action: 'request', email });
  expect(issued.status).toBe(202);
  const { challenge } = await issued.json();
  const code = heldCode(challenge);
  mocks.send.mockRejectedValueOnce(new Error(`${email} ${code}`));
  await mocks.after.mock.calls[0]![0]();
  expect(log).toHaveBeenCalledExactlyOnceWith(
    'fmweb: A customer sign-in email could not be prepared or sent. Check FileMaker and mail settings.'
  );
  const response = await request({ action: 'verify', challenge, code });
  expect(response.status).toBe(401);
  expect(await response.json()).toEqual({ error: 'That code could not be verified. Try again or request a new code.' });
  expect(response.headers.has('Set-Cookie')).toBe(false);
});

it('reports an exhausted verify budget without exposing challenge state', async () => {
  const start = Date.UTC(2026, 0, 1);
  const clock = vi.spyOn(Date, 'now').mockReturnValue(start);
  const { challenge, previewCode: code } = await (await request({ action: 'request', email })).json();
  for (let count = 0; count < 60; count += 1) {
    expect((await request({ action: 'verify', challenge: 'unknown', code })).status).toBe(401);
  }
  for (const candidate of [challenge, 'unknown']) {
    const response = await request({ action: 'verify', challenge: candidate, code });
    expect(response.status).toBe(429);
    expect(response.headers.get('Retry-After')).toBe('60');
    expect(await response.json()).toEqual({ error: 'Too many attempts. Wait a minute and try again.' });
    expect(response.headers.has('Set-Cookie')).toBe(false);
  }
  clock.mockReturnValue(start + 60_000);
  expect((await request({ action: 'verify', challenge, code })).status).toBe(200);
});

it('tells a caller to wait when an address has reached its limit, the same way for every address', async () => {
  deploy();
  const start = Date.UTC(2026, 0, 1);
  const clock = vi.spyOn(Date, 'now').mockReturnValue(start);
  for (let count = 0; count < 5; count += 1) {
    expect((await request({ action: 'request', email })).status).toBe(202);
  }
  const limited = await request({ action: 'request', email });
  expect(limited.status).toBe(429);
  expect(limited.headers.get('Retry-After')).toBe('3600');
  expect(await limited.json()).toEqual({ error: 'Too many code requests. Try again shortly.' });
  expect(mocks.after).toHaveBeenCalledTimes(5);

  // An address that holds no records answers the same way: the limit says nothing about whether
  // the address is registered.
  for (let count = 0; count < 5; count += 1) {
    expect((await request({ action: 'request', email: 'unknown@example.test' })).status).toBe(202);
  }
  const unknown = await request({ action: 'request', email: 'unknown@example.test' });
  expect(unknown.status).toBe(limited.status);
  expect(unknown.headers.get('Retry-After')).toBe(limited.headers.get('Retry-After'));
  expect(await unknown.json()).toEqual({ error: 'Too many code requests. Try again shortly.' });
});

it('never hands out a preview code that was not stored', async () => {
  const start = Date.UTC(2026, 0, 1);
  const clock = vi.spyOn(Date, 'now').mockReturnValue(start);
  for (let count = 0; count < 5; count += 1) {
    const response = await request({ action: 'request', email });
    expect(response.status).toBe(202);
    expect((await response.json()).previewCode).toMatch(/^\d{10}$/);
  }
  const limited = await request({ action: 'request', email });
  expect(limited.status).toBe(429);
  const body = await limited.json();
  expect(body.previewCode).toBeUndefined();
  expect(body.challenge).toBeUndefined();
  expect(mocks.after).not.toHaveBeenCalled();
});
