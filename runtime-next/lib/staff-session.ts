// fmweb-managed: runtime template v15. Preview session security; keep this file identical to the shipped template.
import { createHmac, timingSafeEqual } from 'node:crypto';

const STAFF_COOKIE = 'fmweb_staff';
const SESSION_SECONDS = 43200;
const WINDOW_MS = 600_000;
const MAX_FAILURES = 10;

const MAX_SECRET_BYTES = 16384;
/**
 * Constant-time equality over length-tagged fixed buffers. The credential is neither hashed
 * nor stored here - a hash of a password is a guessing target - and the length tag keeps two
 * values that share a prefix from comparing equal through their padding.
 */
function equalSecret(presented: string, secret: string): boolean {
  const left = Buffer.alloc(4 + MAX_SECRET_BYTES);
  const right = Buffer.alloc(4 + MAX_SECRET_BYTES);
  left.writeUInt32BE(Buffer.byteLength(presented), 0);
  right.writeUInt32BE(Buffer.byteLength(secret), 0);
  left.write(presented, 4);
  right.write(secret, 4);
  return timingSafeEqual(left, right);
}
/** The cookie's proof: a keyed digest of its expiry. The password itself never leaves the server. */
const proof = (secret: string, expiry: string): Buffer =>
  createHmac('sha256', secret).update(`fmweb-staff|${expiry}`).digest();

function staffCookie(header: string | null | undefined): string | undefined {
  for (const part of String(header ?? '').split(';')) {
    const index = part.indexOf('=');
    if (index !== -1 && part.slice(0, index).trim() === STAFF_COOKIE) return part.slice(index + 1).trim();
  }
  return undefined;
}

/**
 * The staff area's second gate: the preview gate lets a visitor in, and this lets a staff
 * member into the review screens. The cookie carries an expiry and a keyed digest of it - not
 * the password, so a cookie that leaks (a screenshot, a log, a shared machine) cannot be read
 * back to the secret - and it dies with its expiry. The comparison is on the digest and
 * constant time.
 */
export function staffSessionAllowed(
  request: { headers: { get(name: string): string | null } },
  secret: string | undefined,
  now = Date.now()
): boolean {
  if (!secret || secret.length > 4096) return false;
  const cookie = staffCookie(request.headers.get('cookie'));
  if (!cookie || cookie.length > 256) return false;
  const separator = cookie.indexOf('.');
  if (separator <= 0) return false;
  const expiry = cookie.slice(0, separator);
  const presented = cookie.slice(separator + 1);
  if (!/^\d{10,12}$/.test(expiry) || !/^[0-9a-f]{64}$/.test(presented)) return false;
  if (Number(expiry) * 1000 <= now) return false;
  return timingSafeEqual(Buffer.from(presented, 'hex'), proof(secret, expiry));
}

/** Is this the staff password? Constant time on the digests; nothing else is compared. */
export function staffPasswordAccepted(password: unknown, secret: string | undefined): boolean {
  if (!secret || secret.length > 4096) return false;
  if (typeof password !== 'string' || password.length === 0 || password.length > 4096) return false;
  return equalSecret(password, secret);
}

/** Set the staff session on sign-in. HttpOnly and SameSite so page scripts never read it. */
export function staffSessionCookie(secret: string, secure = false, now = Date.now()): string {
  const expiry = String(Math.floor(now / 1000) + SESSION_SECONDS);
  return `${STAFF_COOKIE}=${expiry}.${proof(secret, expiry).toString('hex')}; Path=/; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}; Max-Age=${SESSION_SECONDS}`;
}

export function clearStaffSessionCookie(secure = false): string {
  return `${STAFF_COOKIE}=; Path=/; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}; Max-Age=0`;
}

/**
 * Repeated sign-in guesses are held off: after MAX_FAILURES refusals in a window the sign-in
 * answers with a wait, and a success starts the count over. The counter is per credential and in
 * memory - one host process, as the deployment guide prescribes - so a restart clears it. It
 * counts the credential, not the form's URL, and deliberately does not identify clients (a
 * proxy would lie about the address). A wrong-guess flood can hold the sign-in off until the
 * window clears; the deployment guide says so.
 */
const failures = new Map<string, { count: number; windowEnds: number }>();

/** The scope the hold-off counts in: the credential, not the form's URL. */
export function staffSignInScope(secret: string): string {
  return proof(secret, 'scope').toString('hex');
}

/** How many seconds this scope must wait, or 0 when it may try now. */
export function staffSignInWait(scope: string, now = Date.now()): number {
  const entry = failures.get(scope);
  if (!entry) return 0;
  if (entry.windowEnds <= now) {
    failures.delete(scope);
    return 0;
  }
  return entry.count >= MAX_FAILURES ? Math.ceil((entry.windowEnds - now) / 1000) : 0;
}

export function recordStaffSignInFailure(scope: string, now = Date.now()): void {
  const entry = failures.get(scope);
  if (!entry || entry.windowEnds <= now) failures.set(scope, { count: 1, windowEnds: now + WINDOW_MS });
  else entry.count += 1;
}

export function clearStaffSignInFailures(scope?: string): void {
  if (scope === undefined) failures.clear();
  else failures.delete(scope);
}
