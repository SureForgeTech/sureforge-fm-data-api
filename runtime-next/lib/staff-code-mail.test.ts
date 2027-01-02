import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { previewIntakes } from './intake-registry';
import { eventRegistrationExample } from './registration-example';
import { startStubRelay, stubCert } from './stub-relay';
import {
  clearStaffCodeState,
  clearStaffSignInFailures,
  redeemStaffCode,
  staffAccounts,
  staffCodeEntry
} from './staff-session';
import { POST } from '../app/api/staff/[id]/route';

const session = 's'.repeat(64);
const secret = 'k'.repeat(64);
const context = (id = 'event-registration') => ({ params: Promise.resolve({ id }) });

function request(body: unknown, headers: Record<string, string> = {}) {
  return new NextRequest('http://127.0.0.1:3000/api/staff/event-registration', {
    method: 'POST',
    headers: {
      host: '127.0.0.1:3000',
      origin: 'http://127.0.0.1:3000',
      cookie: `fmweb_preview=${session}`,
      'content-type': 'application/json',
      ...headers
    },
    body: typeof body === 'string' ? body : JSON.stringify(body)
  });
}

const askForCode = (email: string) => POST(request({ action: 'requestCode', email }), context());

/**
 * Whether the relay sees the connection close within the time given - real time, so the
 * held clock cannot walk the send's own 30 second timeout into the answer.
 */
const closedWithin = async (relay: { closed: () => boolean }, ms: number): Promise<boolean> => {
  const until = Date.now() + ms;
  while (!relay.closed() && Date.now() < until) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  return relay.closed();
};

beforeEach(() => {
  vi.stubEnv('FMWEB_PREVIEW_SESSION', session);
  vi.stubEnv('FMWEB_STAFF_SECRET', '');
  vi.stubEnv('FMWEB_STAFF_ACCOUNTS', `alice=${secret}:edit`);
  vi.stubEnv('FMWEB_STAFF_EMAILS', 'alice=alice@example.com');
  vi.stubEnv('FMWEB_STAFF_EMAIL_SIGNIN', '1');
  vi.stubEnv('FMWEB_MAIL_FROM', 'portal@example.com');
  vi.stubEnv('FMWEB_MAIL_CA', stubCert);
  vi.spyOn(previewIntakes, 'load').mockImplementation(async (id) =>
    id === 'event-registration' ? eventRegistrationExample() : undefined
  );
  clearStaffCodeState();
  clearStaffSignInFailures();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  clearStaffCodeState();
  clearStaffSignInFailures();
});

describe('the mail that carries the sign-in code', () => {
  it('closes the connection and drops the code when the relay answers after the limit', async () => {
    // The fail-before case (the review's finding): the send was given up on but the relay
    // went on, so a mail with a code that is no longer valid could still arrive.
    const relay = await startStubRelay({ answerAfterMs: 12_000 });
    const errors: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((...parts: unknown[]) => {
      errors.push(parts.map((part) => String(part)).join(' '));
    });
    try {
      vi.stubEnv('FMWEB_MAIL_SMTP_URL', `smtp://127.0.0.1:${relay.port}`);
      // The clock of the send is held, so the limit passes without waiting for it.
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const asked = await askForCode('alice@example.com');
      expect(asked.status).toBe(202);
      // Before the limit the code is still there: the send has not been given up on yet.
      expect(staffCodeEntry('alice')).toBeDefined();
      // The limit passes: the connection to the relay is closed. The relay's own 30 second
      // timeout is far away, so a closed connection here is the send giving up, not the
      // socket running out of patience.
      await vi.advanceTimersByTimeAsync(11_000);
      expect(await closedWithin(relay, 2_000)).toBe(true);
      // The code that never went out does not work.
      await vi.waitFor(() => expect(staffCodeEntry('alice')).toBeUndefined());
      // The relay answers after the limit, on a connection that is closed: the message was
      // never accepted.
      await vi.advanceTimersByTimeAsync(3_000);
      expect(relay.dialogue.some((line) => line.startsWith('MAIL FROM'))).toBe(false);
      expect(relay.dataCount()).toBe(0);
      // The answer to the person is the one an address that names no account gets, in the
      // same words and with the same status.
      const unknown = await askForCode('nobody@example.com');
      expect(unknown.status).toBe(asked.status);
      expect(unknown.status).toBe(202);
      expect(await unknown.clone().text()).toBe(await asked.clone().text());
      // And the failure is logged without the address, the code or a token.
      expect(errors).toHaveLength(1);
      expect(errors[0]).not.toContain('alice@example.com');
      expect(errors[0]).not.toMatch(/\d{4,}/);
    } finally {
      vi.useRealTimers();
      await relay.close();
    }
  }, 20_000);

  it('keeps the code when the relay accepted the message before the limit', async () => {
    const relay = await startStubRelay();
    try {
      vi.stubEnv('FMWEB_MAIL_SMTP_URL', `smtp://127.0.0.1:${relay.port}`);
      const asked = await askForCode('alice@example.com');
      expect(asked.status).toBe(202);
      // The relay took the message: the code it carries is good. Wait for the body itself,
      // not the DATA command: the body follows the relay's 354 on the same connection and
      // can still be on its way when the command has already been counted.
      await vi.waitFor(() => expect(relay.messages.join('\n')).toMatch(/code is \d{8}/));
      const mailed = /code is (\d{8})/.exec(relay.messages.join('\n'));
      expect(mailed).toBeTruthy();
      const account = staffAccounts().find((candidate) => candidate.name === 'alice')!;
      expect(redeemStaffCode(account, mailed![1]!)).toBe(true);
    } finally {
      await relay.close();
    }
  }, 20_000);
});
