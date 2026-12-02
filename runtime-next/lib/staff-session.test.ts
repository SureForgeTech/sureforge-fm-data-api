import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { clearStaffSessionCookie, staffSessionAllowed, staffSessionCookie } from './staff-session';

const secret = 'a'.repeat(64);
const request = (cookie: string | undefined) => ({ headers: { get: () => cookie ?? null } });

describe('the staff session', () => {
  it('lets a signed-in staff cookie through and nothing else', () => {
    expect(staffSessionAllowed(request(`fmweb_staff=${secret}`), secret)).toBe(true);
    // The right cookie under other cookies is still the right cookie.
    expect(staffSessionAllowed(request(`other=1; fmweb_staff=${secret}; more=2`), secret)).toBe(true);
    expect(staffSessionAllowed(request(`fmweb_staff=${'b'.repeat(64)}`), secret)).toBe(false);
    expect(staffSessionAllowed(request('fmweb_staff='), secret)).toBe(false);
    expect(staffSessionAllowed(request(undefined), secret)).toBe(false);
  });

  it('is closed when the preview carries no staff secret', () => {
    expect(staffSessionAllowed(request(`fmweb_staff=${secret}`), undefined)).toBe(false);
    expect(staffSessionAllowed(request(`fmweb_staff=${secret}`), '')).toBe(false);
  });

  it('sets an HttpOnly, SameSite cookie and clears it', () => {
    expect(staffSessionCookie(secret)).toBe(`fmweb_staff=${secret}; Path=/; HttpOnly; SameSite=Lax; Max-Age=43200`);
    expect(staffSessionCookie(secret)).toContain('HttpOnly');
    expect(staffSessionCookie(secret)).toContain('SameSite=Lax');
    expect(clearStaffSessionCookie()).toContain('Max-Age=0');
    // The sign-out cookie agrees with the sign-in one about Secure, or the two disagree about
    // how the session travelled.
    expect(clearStaffSessionCookie(true)).toContain('Secure');
    expect(clearStaffSessionCookie()).not.toContain('Secure');
  });

  it('compares digests, never the secret in the clear', () => {
    // A cookie that matches the digest shape but not the value is refused.
    const wrong = createHash('sha256').update('nope').digest('hex');
    expect(staffSessionAllowed(request(`fmweb_staff=${wrong}`), secret)).toBe(false);
  });
});
