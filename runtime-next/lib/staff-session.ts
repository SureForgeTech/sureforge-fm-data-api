// fmweb-managed: runtime template v12. Preview session security; keep this file identical to the shipped template.
import { createHash, timingSafeEqual } from 'node:crypto';

const STAFF_COOKIE = 'fmweb_staff';
const digest = (value: string): Buffer => createHash('sha256').update(value).digest();

function staffCookie(header: string | null | undefined): string | undefined {
  for (const part of String(header ?? '').split(';')) {
    const index = part.indexOf('=');
    if (index !== -1 && part.slice(0, index).trim() === STAFF_COOKIE) return part.slice(index + 1).trim();
  }
  return undefined;
}

/**
 * The staff area's second gate: the preview gate lets a visitor in, and this lets a staff
 * member into the review screens. The cookie carries the staff secret; the comparison is on
 * its digest and constant time, and the secret itself never reaches the browser in any page.
 */
export function staffSessionAllowed(
  request: { headers: { get(name: string): string | null } },
  secret: string | undefined
): boolean {
  if (!secret || secret.length > 4096) return false;
  const cookie = staffCookie(request.headers.get('cookie'));
  if (!cookie || cookie.length > 4096) return false;
  return timingSafeEqual(digest(cookie), digest(secret));
}

/** Set the staff session on sign-in. HttpOnly and SameSite so page scripts never read it. */
export function staffSessionCookie(secret: string, secure = false): string {
  return `${STAFF_COOKIE}=${secret}; Path=/; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}; Max-Age=43200`;
}

export function clearStaffSessionCookie(secure = false): string {
  return `${STAFF_COOKIE}=; Path=/; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}; Max-Age=0`;
}
