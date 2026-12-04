import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  clearStaffSessionCookie,
  staffSessionCount,
  clearStaffSignInFailures,
  issueStaffSession,
  recordStaffSignInFailure,
  revokeStaffSession,
  staffPasswordAccepted,
  staffSessionAllowed,
  staffSessionCookie,
  staffSignInWait,
  staffAccounts,
  staffIdentityFor,
  BoundedRemember
} from './staff-session';

const secret = 'a'.repeat(64);
const account = { name: 'alice', secret, role: 'edit' as const };
const viewer = { name: 'bob', secret: 'b'.repeat(64), role: 'view' as const };
const request = (cookie: string | undefined) => ({ headers: { get: () => cookie ?? null } });
const valueOf = (setCookie: string): string => setCookie.split(';')[0]!;

describe('the staff session', () => {
  it('carries a random token, never the password', () => {
    // The fail-before case of this change: the cookie used to BE the password, so a leaked
    // cookie leaked the credential itself - and a derived token still let an attacker test
    // guesses against it offline. A server-side token carries nothing to test against.
    expect(staffSessionAllowed(request(`fmweb_staff=${secret}`), secret)).toBe(false);
    const issued = staffSessionCookie(issueStaffSession(account));
    expect(issued).not.toContain(secret);
    const cookie = valueOf(issued);
    expect(staffSessionAllowed(request(cookie), secret)).toBe(true);
    // The right cookie under other cookies is still the right cookie.
    expect(staffSessionAllowed(request(`other=1; ${cookie}; more=2`), secret)).toBe(true);
    // Two sign-ins never share a token.
    expect(issueStaffSession(account)).not.toBe(issueStaffSession(account));
  });

  it('refuses a token the server never issued, an expired one, or one from a rotated secret', () => {
    const now = Date.now();
    expect(staffSessionAllowed(request(`fmweb_staff=${'0'.repeat(64)}`), secret, now)).toBe(false);
    expect(staffSessionAllowed(request('fmweb_staff=not-a-token'), secret, now)).toBe(false);
    expect(staffSessionAllowed(request('fmweb_staff='), secret, now)).toBe(false);
    expect(staffSessionAllowed(request(undefined), secret, now)).toBe(false);
    // The token lives for its twelve hours and not a day more.
    const cookie = valueOf(staffSessionCookie(issueStaffSession(account, now)));
    expect(staffSessionAllowed(request(cookie), secret, now + 11 * 3600 * 1000)).toBe(true);
    expect(staffSessionAllowed(request(cookie), secret, now + 13 * 3600 * 1000)).toBe(false);
    // A rotation of the secret retires what was issued under the old one.
    const underOld = valueOf(staffSessionCookie(issueStaffSession({ ...viewer, secret: 'b'.repeat(64) }, now)));
    expect(staffSessionAllowed(request(underOld), secret, now)).toBe(false);
  });

  it('sweeps what expired when a new session is issued', () => {
    const now = Date.now();
    clearStaffSignInFailures();
    for (const session of ['stale-1', 'stale-2']) void session;
    const stale1 = issueStaffSession(account, now - 13 * 3600 * 1000);
    const stale2 = issueStaffSession(account, now - 13 * 3600 * 1000);
    void [stale1, stale2];
    // The fail-before case: the map grew with every session ever issued, for the life of the
    // process. The count is the observable: issuing sweeps what is already dead.
    const before = staffSessionCount();
    issueStaffSession(account, now);
    expect(staffSessionCount()).toBe(before - 1);
  });

  it('sign-out revokes the token server-side', () => {
    const token = issueStaffSession(account);
    const cookie = valueOf(staffSessionCookie(token));
    expect(staffSessionAllowed(request(cookie), secret)).toBe(true);
    // The fail-before case: a captured cookie used to verify until its expiry whatever the
    // staff member did. Revocation is the server forgetting, not the browser.
    revokeStaffSession(token);
    expect(staffSessionAllowed(request(cookie), secret)).toBe(false);
  });

  it('is closed when the preview carries no staff secret', () => {
    const cookie = valueOf(staffSessionCookie(issueStaffSession(account)));
    expect(staffSessionAllowed(request(cookie), undefined)).toBe(false);
    expect(staffSessionAllowed(request(cookie), '')).toBe(false);
  });

  it('accepts the password only as the password', () => {
    expect(staffPasswordAccepted(secret, secret)).toBe(true);
    expect(staffPasswordAccepted('wrong', secret)).toBe(false);
    expect(staffPasswordAccepted('', secret)).toBe(false);
    expect(staffPasswordAccepted(undefined, secret)).toBe(false);
    expect(staffPasswordAccepted(secret, undefined)).toBe(false);
  });

  it('never hashes the credential', () => {
    // CodeQL refuses a hashed password; this tripwire keeps the comparison buffer-based even
    // where no scanner runs.
    const source = readFileSync(new URL('./staff-session.ts', import.meta.url), 'utf8');
    expect(source).not.toContain('createHash(');
    expect(source).not.toMatch(/scrypt|pbkdf|argon|bcrypt/i);
  });

  it('sets an HttpOnly, SameSite cookie and clears it', () => {
    const issued = staffSessionCookie(issueStaffSession(account));
    expect(issued).toContain('HttpOnly');
    expect(issued).toContain('SameSite=Lax');
    expect(issued).toContain('Max-Age=43200');
    // The sign-in cookie carries Secure wherever the sign-out cookie does.
    expect(staffSessionCookie(issueStaffSession(account), true)).toContain('Secure');
    expect(issued).not.toContain('Secure');
    expect(clearStaffSessionCookie()).toContain('Max-Age=0');
    expect(clearStaffSessionCookie(true)).toContain('Secure');
    expect(clearStaffSessionCookie()).not.toContain('Secure');
  });

  it('holds off repeated sign-in guesses for a window', () => {
    const now = Date.now();
    clearStaffSignInFailures();
    expect(staffSignInWait('form', now)).toBe(0);
    for (let i = 0; i < 9; i += 1) recordStaffSignInFailure('form', now);
    expect(staffSignInWait('form', now)).toBe(0);
    recordStaffSignInFailure('form', now);
    const wait = staffSignInWait('form', now);
    expect(wait).toBeGreaterThan(0);
    expect(wait).toBeLessThanOrEqual(600);
    // The window expires on its own, and one scope's refusals never lock another.
    expect(staffSignInWait('form', now + 601_000)).toBe(0);
    expect(staffSignInWait('other', now)).toBe(0);
  });

  it('starts the count over after a success', () => {
    const now = Date.now();
    clearStaffSignInFailures();
    for (let i = 0; i < 10; i += 1) recordStaffSignInFailure('form', now);
    expect(staffSignInWait('form', now)).toBeGreaterThan(0);
    // What a successful sign-in does.
    clearStaffSignInFailures('form');
    expect(staffSignInWait('form', now)).toBe(0);
  });
});

describe('the staff accounts', () => {
  it('lists the named accounts with their roles, and the one secret of an older deployment', () => {
    expect(staffAccounts({ FMWEB_STAFF_ACCOUNTS: 'alice=secret-a:edit,bob=secret-b:view' })).toEqual([
      { name: 'alice', secret: 'secret-a', role: 'edit' }, { name: 'bob', secret: 'secret-b', role: 'view' }
    ]);
    // The setting of an older deployment still opens one edit account.
    expect(staffAccounts({ FMWEB_STAFF_SECRET: 'solo' })).toEqual([{ name: 'staff', secret: 'solo', role: 'edit' }]);
    // Malformed entries are refused rather than half-read.
    expect(staffAccounts({ FMWEB_STAFF_ACCOUNTS: 'alice=secret:root,=x:edit,bob=view,nobody' })).toEqual([]);
    expect(staffAccounts({})).toEqual([]);
  });

  it('carries the role with the session, and a revoked account takes its sessions with it', () => {
    // The fail-before case: without the binding, a revoked account's cookie kept working.
    const accounts = [{ name: 'alice', secret, role: 'edit' as const }, { name: 'bob', secret: viewer.secret, role: 'view' as const }];
    const editCookie = valueOf(staffSessionCookie(issueStaffSession(accounts[0]!)));
    const viewCookie = valueOf(staffSessionCookie(issueStaffSession(accounts[1]!)));
    expect(staffIdentityFor(request(editCookie), accounts)).toEqual({ name: 'alice', role: 'edit' });
    expect(staffIdentityFor(request(viewCookie), accounts)).toEqual({ name: 'bob', role: 'view' });
    // Revoke bob: the account leaves the setting, and his session dies with it.
    const without = accounts.filter((account) => account.name !== 'bob');
    expect(staffIdentityFor(request(viewCookie), without)).toBeUndefined();
    expect(staffIdentityFor(request(editCookie), without)).toEqual({ name: 'alice', role: 'edit' });
  });
});

describe('what the review found in the accounts', () => {
  it('resolves an identity by name and secret together', () => {
    // The fail-before case: a secret shared with another account borrowed its role, and
    // removing one account left the other carrying the secret.
    const accounts = [{ name: 'alice', secret: 'shared', role: 'edit' as const }];
    const bobSession = valueOf(staffSessionCookie(issueStaffSession({ name: 'bob', secret: 'shared', role: 'view' })));
    // Bob is not listed: his session answers for nobody, whatever the secret matches.
    expect(staffIdentityFor(request(bobSession), accounts)).toBeUndefined();
    const aliceSession = valueOf(staffSessionCookie(issueStaffSession(accounts[0]!)));
    expect(staffIdentityFor(request(aliceSession), accounts)).toEqual({ name: 'alice', role: 'edit' });
    // And a listed name whose secret changed keeps nothing.
    expect(staffIdentityFor(request(aliceSession), [{ name: 'alice', secret: 'rotated', role: 'edit' }])).toBeUndefined();
  });

  it('refuses a name or a secret twice', () => {
    expect(staffAccounts({ FMWEB_STAFF_ACCOUNTS: 'alice=one:edit,bob=one:view' })).toEqual([{ name: 'alice', secret: 'one', role: 'edit' }]);
    expect(staffAccounts({ FMWEB_STAFF_ACCOUNTS: 'alice=one:edit,alice=two:view' })).toEqual([{ name: 'alice', secret: 'one', role: 'edit' }]);
  });
});

describe('the bounded store', () => {
  it('forgets its oldest entry at the bound and keeps the rest', () => {
    // The fail-before case (the review's P2): the rule was right but nothing reached the bound,
    // so the order it depends on could regress with every suite green. A store of three says the
    // same thing a store of a thousand does.
    const held = new BoundedRemember<string, number>(3);
    held.set('a', 1);held.set('b', 2);held.set('c', 3);
    // A replay of the oldest entry AT the bound keeps it: the store forgets only for a NEW key.
    // This is the case that holds the order the route depends on - a replay that evicts what it
    // is replaying hands that submission a second answer later.
    held.set('a', 1);
    expect(held.get('a')).toBe(1);
    expect(held.get('b')).toBe(2);
    expect(held.get('c')).toBe(3);
    // A NEW key at the bound forgets the oldest and keeps the rest.
    held.set('d', 4);
    expect(held.get('a')).toBeUndefined();
    expect(held.get('b')).toBe(2);
    expect(held.get('c')).toBe(3);
    expect(held.get('d')).toBe(4);
  });
});
