import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { previewIntakes } from './intake-registry';
import { eventRegistrationExample } from './registration-example';
import { sendMail } from './mail';
import {
  clearStaffCodeState,
  clearStaffSignInFailures,
  recordStaffCodeFailure,
  recordStaffCodeGuess,
  recordStaffCodeRequest,
  redeemStaffCode,
  staffAccounts,
  staffCodeCounterCount,
  staffCodeEntry,
  staffCodeGuessAllowed,
  staffCodeRequestAllowed,
  staffCodeWait,
  staffConfigError,
  staffEmailSignInEnabled,
  staffIdentityFor
} from './staff-session';
import { POST } from '../app/api/staff/[id]/route';

vi.mock('./mail', () => ({ sendMail: vi.fn(async () => undefined) }));

const session = 's'.repeat(64);
const secret = 'k'.repeat(64);
const viewerSecret = 'v'.repeat(64);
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
const redeem = (email: string, code: string) =>
  POST(request({ action: 'signInWithCode', email, code }), context());
/** The code as it travelled: the store keeps only its digest, so the mail is where it is. */
const mailedCode = (): string => {
  const sent = vi.mocked(sendMail).mock.calls.at(-1)?.[1];
  const match = /code is (\d{8})/.exec(sent?.text ?? '');
  if (!match) throw new Error('the mail carried no code');
  return match[1]!;
};
const identityOf = (cookie: string) =>
  staffIdentityFor(
    { headers: { get: (name: string) => (name.toLowerCase() === 'cookie' ? cookie : null) } },
    staffAccounts()
  );

beforeEach(() => {
  vi.stubEnv('FMWEB_PREVIEW_SESSION', session);
  vi.stubEnv('FMWEB_STAFF_SECRET', '');
  vi.stubEnv('FMWEB_STAFF_ACCOUNTS', `alice=${secret}:edit,bob=${viewerSecret}:view`);
  vi.stubEnv('FMWEB_STAFF_EMAILS', 'alice=alice@example.com,bob=bob@example.com');
  vi.stubEnv('FMWEB_STAFF_EMAIL_SIGNIN', '1');
  vi.stubEnv('FMWEB_MAIL_SMTP_URL', 'smtp://relay.example.com:587');
  vi.stubEnv('FMWEB_MAIL_FROM', 'portal@example.com');
  vi.spyOn(previewIntakes, 'load').mockImplementation(async (id) =>
    id === 'event-registration' ? eventRegistrationExample() : undefined
  );
  vi.mocked(sendMail).mockClear();
  clearStaffCodeState();
  clearStaffSignInFailures();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  clearStaffCodeState();
  clearStaffSignInFailures();
});

describe('sign-in by code', () => {
  it('is off until the operator switches it on, and the password sign-in keeps working', async () => {
    // The fail-before case: a code path that answers before the operator asked for it.
    vi.stubEnv('FMWEB_STAFF_EMAIL_SIGNIN', '');
    expect(staffEmailSignInEnabled()).toBe(false);
    const off = await askForCode('alice@example.com');
    expect(off.status).toBe(403);
    expect(vi.mocked(sendMail)).not.toHaveBeenCalled();
    // The mail settings alone do not switch it on either: a code that cannot be sent is worse
    // than no code at all.
    vi.stubEnv('FMWEB_STAFF_EMAIL_SIGNIN', '1');
    vi.stubEnv('FMWEB_MAIL_SMTP_URL', '');
    expect(staffEmailSignInEnabled()).toBe(false);
    expect((await askForCode('alice@example.com')).status).toBe(403);
    expect(vi.mocked(sendMail)).not.toHaveBeenCalled();
    // The password sign-in answers exactly as it did before.
    vi.stubEnv('FMWEB_MAIL_SMTP_URL', 'smtp://relay.example.com:587');
    const signedIn = await POST(request({ action: 'signIn', password: secret }), context());
    expect(signedIn.status).toBe(200);
    expect(signedIn.headers.get('set-cookie')).toContain('fmweb_staff=');
  });

  it('answers the same way, and in the same time, for an address that names no account', async () => {
    const knownStart = Date.now();
    const known = await askForCode('alice@example.com');
    const knownMs = Date.now() - knownStart;
    const unknownStart = Date.now();
    const unknown = await askForCode('nobody@example.com');
    const unknownMs = Date.now() - unknownStart;
    expect(unknown.status).toBe(known.status);
    expect(unknown.status).toBe(202);
    expect(await unknown.clone().text()).toBe(await known.clone().text());
    // The mail went to the account that exists, and to nobody else.
    expect(vi.mocked(sendMail)).toHaveBeenCalledTimes(1);
    // The answer does not come faster for an address that names no account.
    expect(Math.abs(knownMs - unknownMs)).toBeLessThan(200);
  });

  it('sends the code to the address the settings give the account', async () => {
    await askForCode('ALICE@example.com');
    const mail = vi.mocked(sendMail).mock.calls[0]!;
    expect(mail[1].to).toBe('alice@example.com');
    expect(mail[1].from).toBe('portal@example.com');
    // The answer itself carries no code, no address and no token.
    const body = await askForCode('alice@example.com').then((answer) => answer.clone().text());
    expect(body).not.toContain(mailedCode());
    expect(body).not.toContain('alice@example.com');
  });

  it('redeems the code for the account, the role and the view the password gives', async () => {
    await askForCode('alice@example.com');
    const code = mailedCode();
    const signedIn = await redeem('alice@example.com', code);
    expect(signedIn.status).toBe(200);
    const cookie = signedIn.headers.get('set-cookie')!.split(';')[0]!;
    expect(identityOf(cookie)).toEqual({ name: 'alice', role: 'edit' });
    expect((await signedIn.json()).canEdit).toBe(true);
    // A view-only account keeps its role through the code as well.
    await askForCode('bob@example.com');
    const viewer = await redeem('bob@example.com', mailedCode());
    expect(viewer.status).toBe(200);
    expect((await viewer.json()).canEdit).toBe(false);
    expect(identityOf(viewer.headers.get('set-cookie')!.split(';')[0]!)).toEqual({
      name: 'bob',
      role: 'view'
    });
  });

  it('keeps only the digest of the code, and takes the code once', async () => {
    await askForCode('alice@example.com');
    const code = mailedCode();
    const entry = staffCodeEntry('alice');
    expect(entry).toBeDefined();
    expect(entry!.digest).not.toContain(code);
    expect(JSON.stringify(entry)).not.toContain(code);
    const first = await redeem('alice@example.com', code);
    expect(first.status).toBe(200);
    // The same code a second time is refused.
    const second = await redeem('alice@example.com', code);
    expect(second.status).toBe(401);
    expect(await second.clone().text()).not.toContain(code);
  });

  it('refuses a code that is too old', async () => {
    await askForCode('alice@example.com');
    const code = mailedCode();
    const account = staffAccounts().find((candidate) => candidate.name === 'alice')!;
    // The code lives for ten minutes and not a minute more.
    expect(redeemStaffCode(account, code, Date.now() + 10 * 60 * 1000)).toBe(false);
    // And through the route: ten minutes later the answer is a refusal.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(Date.now() + 11 * 60 * 1000);
    const late = await redeem('alice@example.com', code);
    vi.useRealTimers();
    expect(late.status).toBe(401);
  });

  it('kills a code after too many wrong tries', async () => {
    await askForCode('alice@example.com');
    const code = mailedCode();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const wrong = await redeem('alice@example.com', '00000000');
      expect(wrong.status).toBe(401);
    }
    // The right code is refused too: the code died with the fifth wrong try.
    const right = await redeem('alice@example.com', code);
    expect(right.status).toBe(401);
  });

  it('holds off a flood of requests for one address', async () => {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      expect((await askForCode('alice@example.com')).status).toBe(202);
    }
    const held = await askForCode('alice@example.com');
    expect(held.status).toBe(429);
    // The hold-off does not touch the password sign-in.
    const signedIn = await POST(request({ action: 'signIn', password: secret }), context());
    expect(signedIn.status).toBe(200);
  });

  it('cancels the older code when a new one is asked for', async () => {
    await askForCode('alice@example.com');
    const first = mailedCode();
    await askForCode('alice@example.com');
    const second = mailedCode();
    expect(first).not.toBe(second);
    const stale = await redeem('alice@example.com', first);
    expect(stale.status).toBe(401);
    const fresh = await redeem('alice@example.com', second);
    expect(fresh.status).toBe(200);
  });

  it('stops working when the account is removed, and its open session with it', async () => {
    await askForCode('alice@example.com');
    const code = mailedCode();
    const signedIn = await redeem('alice@example.com', code);
    const cookie = signedIn.headers.get('set-cookie')!.split(';')[0]!;
    expect(identityOf(cookie)).toEqual({ name: 'alice', role: 'edit' });
    // The account leaves the settings: the code and the session die with it.
    vi.stubEnv('FMWEB_STAFF_ACCOUNTS', `bob=${viewerSecret}:view`);
    const gone = await redeem('alice@example.com', code);
    expect(gone.status).toBe(401);
    expect(identityOf(cookie)).toBeUndefined();
  });

  it('stops working when the address of the account changes', async () => {
    await askForCode('alice@example.com');
    const code = mailedCode();
    const signedIn = await redeem('alice@example.com', code);
    const cookie = signedIn.headers.get('set-cookie')!.split(';')[0]!;
    vi.stubEnv('FMWEB_STAFF_EMAILS', 'alice=alice@new.example.com,bob=bob@example.com');
    const moved = await redeem('alice@example.com', code);
    expect(moved.status).toBe(401);
    // A session opened under the old address does not outlive it either.
    expect(identityOf(cookie)).toBeUndefined();
  });

  it('answers the same way when the mail could not be sent', async () => {
    vi.mocked(sendMail).mockRejectedValueOnce(new Error('the relay said no'));
    const failed = await askForCode('alice@example.com');
    expect(failed.status).toBe(202);
    const unknown = await askForCode('nobody@example.com');
    expect(unknown.status).toBe(failed.status);
    expect(await unknown.clone().text()).toBe(await failed.clone().text());
    // The code that never went out does not work either.
    await vi.waitFor(() => expect(staffCodeEntry('alice')).toBeUndefined());
  });

  it('refuses a request that did not come from the page', async () => {
    // The same protection the password sign-in has: a state-changing request must come from
    // the portal's own origin.
    const crossSite = await POST(
      request(
        { action: 'requestCode', email: 'alice@example.com' },
        { origin: 'https://elsewhere.example.com' }
      ),
      context()
    );
    expect(crossSite.status).toBe(403);
    const noOrigin = await POST(
      request({ action: 'requestCode', email: 'alice@example.com' }, { origin: '' }),
      context()
    );
    expect(noOrigin.status).toBe(403);
    expect(vi.mocked(sendMail)).not.toHaveBeenCalled();
  });

  it('keeps the code out of every answer and out of the mail that carries it', async () => {
    await askForCode('alice@example.com');
    const code = mailedCode();
    const refused = await redeem('alice@example.com', '11111111');
    expect(refused.status).toBe(401);
    expect(await refused.clone().text()).not.toContain(code);
    expect(await refused.clone().text()).not.toContain('alice@example.com');
    // The code travels in the mail and nowhere else.
    const mail = vi.mocked(sendMail).mock.calls[0]!;
    expect(mail[1].text).toContain(code);
    expect(mail[1].subject).not.toContain(code);
  });

  it('mails a code of eight digits', async () => {
    await askForCode('alice@example.com');
    const code = mailedCode();
    expect(code).toMatch(/^\d{8}$/);
    // Six digits are not the code: the shorter guess is refused.
    const short = await redeem('alice@example.com', code.slice(0, 6));
    expect(short.status).toBe(401);
  });

  it('answers before a slow relay does, so a slow relay cannot say which addresses exist', async () => {
    // The relay takes three seconds: longer than any answer may take. The answer goes out
    // before the mail does, so the relay's speed cannot show which addresses are accounts.
    vi.mocked(sendMail).mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 3000));
    });
    const knownStart = Date.now();
    const known = await askForCode('alice@example.com');
    const knownMs = Date.now() - knownStart;
    const unknownStart = Date.now();
    const unknown = await askForCode('nobody@example.com');
    const unknownMs = Date.now() - unknownStart;
    expect(unknown.status).toBe(known.status);
    expect(unknown.status).toBe(202);
    expect(await unknown.clone().text()).toBe(await known.clone().text());
    // Neither answer waited for the relay, and the two answers took the same time.
    expect(knownMs).toBeLessThan(1500);
    expect(unknownMs).toBeLessThan(1500);
    expect(Math.abs(knownMs - unknownMs)).toBeLessThan(200);
    // Let the relay finish, so the test leaves nothing running behind it.
    await vi.mocked(sendMail).mock.results[0]!.value;
  });

  it('gives the mail its own time limit and gives up on a relay that never answers', async () => {
    const errors: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((...parts: unknown[]) => {
      errors.push(parts.map((part) => String(part)).join(' '));
    });
    vi.mocked(sendMail).mockImplementation(() => new Promise(() => undefined));
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const asked = await askForCode('alice@example.com');
    expect(asked.status).toBe(202);
    // Before the limit the code is still there: the send has not been given up on yet.
    expect(staffCodeEntry('alice')).toBeDefined();
    // The relay never answers: the send is given up on at its own limit.
    await vi.advanceTimersByTimeAsync(11_000);
    vi.useRealTimers();
    // The code that never went out does not work, and the failure was logged.
    await vi.waitFor(() => expect(staffCodeEntry('alice')).toBeUndefined());
    expect(errors).toHaveLength(1);
  });

  it('logs a failed send without the address, the code or a token', async () => {
    const errors: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((...parts: unknown[]) => {
      errors.push(parts.map((part) => String(part)).join(' '));
    });
    vi.mocked(sendMail).mockRejectedValueOnce(new Error('the relay said no'));
    await askForCode('alice@example.com');
    await vi.waitFor(() => expect(errors).toHaveLength(1));
    const line = errors[0]!;
    // No address, no code and no token in the log line.
    expect(line).not.toContain('alice@example.com');
    expect(line).not.toContain('@');
    expect(line).not.toMatch(/\d{4,}/);
    expect(line).not.toMatch(/[0-9a-f]{32,}/i);
  });

  it('counts wrong guesses against the address for a day, across every code it was sent', () => {
    const now = Date.now();
    // Two hundred wrong guesses are allowed in a day.
    for (let attempt = 0; attempt < 200; attempt += 1) recordStaffCodeGuess('alice@example.com', now);
    expect(staffCodeGuessAllowed('alice@example.com', now)).toBe(false);
    // They are counted for the address, so a new code does not give them back.
    expect(staffCodeGuessAllowed('alice@example.com', now + 60_000)).toBe(false);
    // Another address keeps its own allowance.
    expect(staffCodeGuessAllowed('bob@example.com', now)).toBe(true);
    // The next day the allowance is there again.
    expect(staffCodeGuessAllowed('alice@example.com', now + 24 * 60 * 60 * 1000 + 1)).toBe(true);
  });

  it('counts the code requests of one address, the same way for every address', () => {
    const now = Date.now();
    // Three requests for one address are allowed in ten minutes...
    for (let attempt = 0; attempt < 3; attempt += 1) recordStaffCodeRequest('alice@example.com', now);
    expect(staffCodeRequestAllowed('alice@example.com', now)).toBe(false);
    // ... and the count belongs to the address, not to the account behind it: an address that
    // names no account is counted the same way and keeps its own allowance.
    expect(staffCodeRequestAllowed('nobody@example.com', now)).toBe(true);
    for (let attempt = 0; attempt < 3; attempt += 1) recordStaffCodeRequest('nobody@example.com', now);
    expect(staffCodeRequestAllowed('nobody@example.com', now)).toBe(false);
  });


describe('the answers stay the same for every address', () => {
  /**
   * The table of answers. For each limit and each of the first fifteen attempts, in both
   * actions, the full answer - status, headers and body - has to be the same for every kind
   * of address: one that names a staff account, one that names none, one whose account was
   * removed, and the address the limit is counted against. The four are driven through the
   * same attempts, so they cross the limit in the same row; from that row on the answers are
   * the over-limit answers, and those have to be alike as well.
   */
  const addressKinds = [
    { kind: 'known', email: 'alice@example.com' },
    { kind: 'unknown', email: 'nobody@example.com' },
    { kind: 'removed', email: 'gone@example.com' },
    { kind: 'over-limit', email: 'bob@example.com' }
  ];

  const goneSecret = 'g'.repeat(64);

  /** The whole answer: the status, the headers and the body. */
  const answerOf = async (action: 'requestCode' | 'signInWithCode', email: string) => {
    const response = action === 'requestCode' ? await askForCode(email) : await redeem(email, '00000000');
    return JSON.stringify({
      status: response.status,
      headers: [...response.headers.entries()].sort(),
      body: await response.clone().text()
    });
  };

  /** The table: one row per attempt, one column per kind of address. */
  const table = async (action: 'requestCode' | 'signInWithCode') => {
    const rows: { attempt: number; answers: Record<string, string> }[] = [];
    for (let attempt = 1; attempt <= 15; attempt += 1) {
      const answers: Record<string, string> = {};
      for (const { kind, email } of addressKinds) {
        answers[kind] = await answerOf(action, email);
      }
      rows.push({ attempt, answers });
    }
    return rows;
  };

  beforeEach(() => {
    // The account of the "removed" address exists at first and is taken out of the settings
    // before the table runs: the address is left behind, the account is not there any more.
    vi.stubEnv('FMWEB_STAFF_ACCOUNTS', 'alice=' + secret + ':edit,bob=' + viewerSecret + ':view,gone=' + goneSecret + ':edit');
    vi.stubEnv('FMWEB_STAFF_EMAILS', 'alice=alice@example.com,bob=bob@example.com,gone=gone@example.com');
  });

  const scenarios = [
    {
      name: 'the request limit',
      action: 'requestCode' as const,
      prepare: async () => undefined
    },
    {
      name: 'the hold-off',
      action: 'signInWithCode' as const,
      prepare: async () => undefined
    },
    {
      name: 'the daily allowance',
      action: 'signInWithCode' as const,
      prepare: async () => {
        // The day's allowance of every address is used up with the same count, so the limit
        // bites for all four from the first attempt.
        for (const { email } of addressKinds) {
          for (let guess = 0; guess < 200; guess += 1) recordStaffCodeGuess(email, Date.now());
        }
      }
    }
  ];

  it.each(scenarios)('answers every address the same when $name bites', async ({ action, prepare }) => {
    // The clock is held still, so the hold-off's own Retry-After is the same for every
    // address: the answers have to be equal down to the header.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-01-01T12:00:00Z'));
    try {
      // The account of the "removed" address is taken out: the address stays in the settings.
      vi.stubEnv('FMWEB_STAFF_ACCOUNTS', 'alice=' + secret + ':edit,bob=' + viewerSecret + ':view');
      await prepare();
      const rows = await table(action);
      for (const row of rows) {
        const answers = Object.values(row.answers);
        for (const answer of answers) {
          expect(answer, 'attempt ' + row.attempt + ': ' + JSON.stringify(row.answers)).toBe(answers[0]);
        }
      }
      // The table really crossed the limit: the last rows are the hold-off answers.
      const last = rows[rows.length - 1]!;
      expect(JSON.parse(last.answers['known']!).status).toBe(429);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('the counters of the code path', () => {
  it('bounds the counters in number: 100,000 addresses do not grow the store without end', () => {
    const now = Date.now();
    for (let index = 0; index < 100_000; index += 1) {
      recordStaffCodeGuess('visitor' + index + '@example.com', now);
      recordStaffCodeFailure('visitor' + index + '@example.com', now);
      recordStaffCodeRequest('visitor' + index + '@example.com', now);
    }
    // Three stores, each with a bound of ten thousand addresses: the store never grows with
    // the number of addresses a visitor asks about.
    expect(staffCodeCounterCount()).toBeLessThanOrEqual(30_000);
    expect(staffCodeCounterCount()).toBeGreaterThan(0);
  });

  it('forgets an old counter without the same address coming back', () => {
    const now = Date.now();
    recordStaffCodeRequest('old@example.com', now);
    recordStaffCodeFailure('old@example.com', now);
    expect(staffCodeCounterCount()).toBe(2);
    // Ten minutes later the entries are gone, even though the address never comes back: the
    // next address the sweep touches takes their place.
    const later = now + 11 * 60 * 1000;
    recordStaffCodeRequest('other@example.com', later);
    expect(staffCodeCounterCount()).toBe(2);
    expect(staffCodeRequestAllowed('old@example.com', later)).toBe(true);
  });

  it('keeps the password sign-in working when the counters are full', async () => {
    const now = Date.now();
    // Fill the counters of the code path to their bound.
    for (let index = 0; index < 10_000; index += 1) recordStaffCodeGuess('flood' + index + '@example.com', now);
    expect(staffCodeCounterCount()).toBeGreaterThanOrEqual(10_000);
    // The code path refuses an address it cannot count...
    expect(staffCodeGuessAllowed('new@example.com', now)).toBe(false);
    // ... and the password sign-in keeps working exactly as before: it counts in its own
    // store, which the code path never touches.
    const signedIn = await POST(request({ action: 'signIn', password: secret }), context());
    expect(signedIn.status).toBe(200);
    expect(signedIn.headers.get('set-cookie')).toContain('fmweb_staff=');
  });

  it('does not let a flood push out the counter of the address that is under attack', () => {
    const now = Date.now();
    // The address under attack has made ten wrong guesses: it is held off for the window.
    for (let guess = 0; guess < 10; guess += 1) recordStaffCodeFailure('alice@example.com', now);
    expect(staffCodeWait('alice@example.com', now)).toBeGreaterThan(0);
    // The attacker floods the store with other addresses, so the store is full.
    for (let index = 0; index < 10_000; index += 1) recordStaffCodeFailure('flood' + index + '@example.com', now);
    expect(staffCodeCounterCount()).toBeGreaterThanOrEqual(10_000);
    // The counter of the address under attack is still there: it is still held off, so the
    // flood did not buy the attacker more guesses.
    expect(staffCodeWait('alice@example.com', now)).toBeGreaterThan(0);
    // And an address that cannot be counted is refused, not left uncounted.
    expect(staffCodeWait('new@example.com', now)).toBeGreaterThan(0);
  });
});

describe('two accounts may not share one address', () => {
  it('refuses the configuration with a clear message', async () => {
    // The same address for two accounts, written the way sign-in compares it: trimmed and
    // lower-cased.
    vi.stubEnv('FMWEB_STAFF_EMAILS', 'alice=ALICE@example.com,bob=alice@example.com');
    expect(staffConfigError()).toMatch(/share one address/);
    // The portal refuses to run with the setting: the staff area says why instead of picking
    // one of the two accounts and leaving the other out.
    const refused = await askForCode('alice@example.com');
    expect(refused.status).toBe(503);
    expect((await refused.clone().json()).error).toMatch(/share one address/);
  });

  it('lets a configuration with one address each run', () => {
    vi.stubEnv('FMWEB_STAFF_EMAILS', 'alice=alice@example.com,bob=bob@example.com');
    expect(staffConfigError()).toBeUndefined();
  });
});

  it('does not let wrong codes hold off the password sign-in', async () => {
    // A stranger who only knows the address can use up the code's own allowance...
    for (let attempt = 0; attempt < 10; attempt += 1) {
      expect((await redeem('alice@example.com', '00000000')).status).toBe(401);
    }
    // ... and the code path is held off for that address...
    expect((await redeem('alice@example.com', '00000000')).status).toBe(429);
    // ... while the password sign-in keeps working exactly as before.
    const signedIn = await POST(request({ action: 'signIn', password: secret }), context());
    expect(signedIn.status).toBe(200);
    expect(signedIn.headers.get('set-cookie')).toContain('fmweb_staff=');
  });
});
