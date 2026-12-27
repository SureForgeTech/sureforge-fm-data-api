import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { previewIntakes } from './intake-registry';
import { eventRegistrationExample } from './registration-example';
import { sendMail } from './mail';
import { clearStaffCodeState, clearStaffSignInFailures, staffCodeCounterCount } from './staff-session';
import { POST } from '../app/api/staff/[id]/route';

vi.mock('./mail', () => ({ sendMail: vi.fn(async () => undefined) }));

const session = 's'.repeat(64);
const secret = 'k'.repeat(64);
const context = () => ({ params: Promise.resolve({ id: 'event-registration' }) });
const request = (body: unknown) =>
  new NextRequest('http://127.0.0.1:3000/api/staff/event-registration', {
    method: 'POST',
    headers: {
      host: '127.0.0.1:3000',
      origin: 'http://127.0.0.1:3000',
      cookie: `fmweb_preview=${session}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify(body)
  });

beforeEach(() => {
  vi.stubEnv('FMWEB_PREVIEW_SESSION', session);
  vi.stubEnv('FMWEB_STAFF_SECRET', '');
  vi.stubEnv('FMWEB_STAFF_ACCOUNTS', `alice=${secret}:edit`);
  vi.stubEnv('FMWEB_STAFF_EMAILS', 'alice=alice@example.com');
  vi.stubEnv('FMWEB_STAFF_EMAIL_SIGNIN', '1');
  vi.stubEnv('FMWEB_MAIL_SMTP_URL', 'smtp://relay.example.com:587');
  vi.stubEnv('FMWEB_MAIL_FROM', 'portal@example.com');
  vi.spyOn(previewIntakes, 'load').mockImplementation(async (id) =>
    id === 'event-registration' ? eventRegistrationExample() : undefined
  );
  clearStaffCodeState();
  clearStaffSignInFailures();
});

describe('the memory of the code counters', () => {
  it('measures 100,000 addresses', async () => {
    const gc = (globalThis as unknown as { gc?: () => void }).gc;
    if (gc) gc();
    const before = process.memoryUsage().heapUsed;
    const started = Date.now();
    for (let index = 0; index < 100_000; index += 1) {
      await POST(request({ action: 'requestCode', email: `visitor${index}@example.com` }), context());
      await POST(request({ action: 'signInWithCode', email: `visitor${index}@example.com`, code: '00000000' }), context());
    }
    if (gc) gc();
    const after = process.memoryUsage().heapUsed;
    const counters = staffCodeCounterCount();
    const mb = (bytes: number) => (bytes / 1024 / 1024).toFixed(2);
    console.log('MEASURE counters=' + counters + ' heapDeltaMiB=' + mb(after - before) + ' seconds=' + Math.round((Date.now() - started) / 1000));
    expect(counters).toBeLessThanOrEqual(30_000);
  }, 600_000);
});
