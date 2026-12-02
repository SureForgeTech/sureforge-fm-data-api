import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  clearStaffSessionCookie,
  clearStaffSignInFailures,
  recordStaffSignInFailure,
  staffPasswordAccepted,
  staffSessionAllowed,
  staffSessionCookie,
  staffSignInWait
} from './staff-session';

const secret = 'a'.repeat(64);
const request = (cookie: string | undefined) => ({ headers: { get: () => cookie ?? null } });
const valueOf = (setCookie: string): string => setCookie.split(';')[0]!;

describe('the staff session', () => {
  it('carries a derived token, never the password', () => {
    // The fail-before case of this change: the cookie used to BE the password, so a leaked
    // cookie leaked the credential itself.
    expect(staffSessionAllowed(request(`fmweb_staff=${secret}`), secret)).toBe(false);
    const issued = staffSessionCookie(secret);
    expect(issued).not.toContain(secret);
    // The proof is keyed by the secret: computed independently here, so an unkeyed digest or a
    // constant key cannot stand in for it.
    const [expiry, proof] = issued.slice('fmweb_staff='.length).split(';')[0]!.split('.');
    const expected = createHmac('sha256', secret).update(`fmweb-staff|${expiry}`).digest('hex');
    expect(proof).toBe(expected);
    expect(createHmac('sha256', 'another-secret').update(`fmweb-staff|${expiry}`).digest('hex')).not.toBe(proof);
    const cookie = valueOf(issued);
    expect(staffSessionAllowed(request(cookie), secret)).toBe(true);
    // The right cookie under other cookies is still the right cookie.
    expect(staffSessionAllowed(request(`other=1; ${cookie}; more=2`), secret)).toBe(true);
  });

  it('refuses a forged, tampered, malformed or expired token', () => {
    const now = Date.now();
    const cookie = valueOf(staffSessionCookie(secret, false, now)).slice('fmweb_staff='.length);
    const [expiry, proof] = cookie.split('.');
    expect(staffSessionAllowed(request(`fmweb_staff=${expiry}.${'0'.repeat(64)}`), secret, now)).toBe(false);
    expect(staffSessionAllowed(request(`fmweb_staff=${expiry}.${proof!.slice(0, 63)}`), secret, now)).toBe(false);
    expect(staffSessionAllowed(request(`fmweb_staff=${'9'.repeat(10)}.${proof}`), secret, now)).toBe(false);
    expect(staffSessionAllowed(request('fmweb_staff=not-a-token'), secret, now)).toBe(false);
    expect(staffSessionAllowed(request('fmweb_staff='), secret, now)).toBe(false);
    expect(staffSessionAllowed(request(undefined), secret, now)).toBe(false);
    // The token lives for its twelve hours and not a day more.
    expect(staffSessionAllowed(request(`fmweb_staff=${cookie}`), secret, now + 11 * 3600 * 1000)).toBe(true);
    expect(staffSessionAllowed(request(`fmweb_staff=${cookie}`), secret, now + 13 * 3600 * 1000)).toBe(false);
  });

  it('is closed when the preview carries no staff secret', () => {
    const cookie = valueOf(staffSessionCookie(secret));
    expect(staffSessionAllowed(request(cookie), undefined)).toBe(false);
    expect(staffSessionAllowed(request(cookie), '')).toBe(false);
  });

  it('never hashes the credential', () => {
    // CodeQL refuses a hashed password; this tripwire keeps the comparison buffer-based even
    // where no scanner runs. The proof HMAC is a message authentication code, not a password
    // hash, and is pinned to the secret by the case above.
    const source = readFileSync(new URL('./staff-session.ts', import.meta.url), 'utf8');
    expect(source).not.toContain('createHash(');
    expect(source).not.toMatch(/scrypt|pbkdf|argon|bcrypt/i);
  });

  it('accepts the password only as the password', () => {
    expect(staffPasswordAccepted(secret, secret)).toBe(true);
    expect(staffPasswordAccepted('wrong', secret)).toBe(false);
    expect(staffPasswordAccepted('', secret)).toBe(false);
    expect(staffPasswordAccepted(undefined, secret)).toBe(false);
    expect(staffPasswordAccepted(secret, undefined)).toBe(false);
  });

  it('sets an HttpOnly, SameSite cookie and clears it', () => {
    const issued = staffSessionCookie(secret);
    expect(issued).toContain('HttpOnly');
    expect(issued).toContain('SameSite=Lax');
    expect(issued).toContain('Max-Age=43200');
    // The sign-in cookie carries Secure wherever the sign-out cookie does.
    expect(staffSessionCookie(secret, true)).toContain('Secure');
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
