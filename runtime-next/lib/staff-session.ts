// fmweb-managed: runtime template v19. Preview session security; keep this file identical to the shipped template.
import { randomBytes, timingSafeEqual } from 'node:crypto';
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

/** The session token a request carries, if any. */
export function staffToken(request: { headers: { get(name: string): string | null } }): string | undefined {
  return staffCookie(request.headers.get('cookie'));
}

function staffCookie(header: string | null | undefined): string | undefined {
  for (const part of String(header ?? '').split(';')) {
    const index = part.indexOf('=');
    if (index !== -1 && part.slice(0, index).trim() === STAFF_COOKIE) return part.slice(index + 1).trim();
  }
  return undefined;
}

/**
 * The staff area's second gate: the preview gate lets a visitor in, and this lets a staff
 * member into the review screens. The cookie carries a random token and nothing else: a cookie
 * that leaks (a screenshot, a log, a shared machine) can be revoked at sign-out and dies with
 * its expiry, and there is nothing in it to test guesses against.
 */
/**
 * The staff sessions of this host process: random tokens with their expiry and the secret they
 * were issued under. The cookie carries the token alone - nothing an attacker who captures it
 * can test guesses against - and sign-out revokes it server-side.
 */
const sessions = new Map<string, { expiresAt: number; secret: string }>();

export function issueStaffSession(secret: string, now = Date.now()): string {
  // A long-lived staff area signs in often; sweeping what expired keeps the map from growing
  // with every session ever issued.
  for (const [key, entry] of sessions) {
    if (entry.expiresAt <= now) sessions.delete(key);
  }
  const token = randomBytes(32).toString('hex');
  sessions.set(token, { expiresAt: now + SESSION_SECONDS * 1000, secret });
  return token;
}

/** How many sessions the store holds - the tests read this to hold the sweep itself. */
export function staffSessionCount(): number {
  return sessions.size;
}

export function revokeStaffSession(token: string | undefined): void {
  if (token) sessions.delete(token);
}

export function staffSessionAllowed(
  request: { headers: { get(name: string): string | null } },
  secret: string | undefined,
  now = Date.now()
): boolean {
  if (!secret || secret.length > 4096) return false;
  const cookie = staffCookie(request.headers.get('cookie'));
  if (!cookie || cookie.length > 256 || !/^[0-9a-f]{64}$/.test(cookie)) return false;
  const entry = sessions.get(cookie);
  if (!entry) return false;
  if (entry.expiresAt <= now) {
    sessions.delete(cookie);
    return false;
  }
  // A rotation of the secret retires the sessions issued under the old one.
  return equalSecret(entry.secret, secret);
}

/** Is this the staff password? Constant time on the digests; nothing else is compared. */
export function staffPasswordAccepted(password: unknown, secret: string | undefined): boolean {
  if (!secret || secret.length > 4096) return false;
  if (typeof password !== 'string' || password.length === 0 || password.length > 4096) return false;
  return equalSecret(password, secret);
}

/** Set the staff session on sign-in. HttpOnly and SameSite so page scripts never read it. */
export function staffSessionCookie(token: string, secure = false): string {
  return `${STAFF_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}; Max-Age=${SESSION_SECONDS}`;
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
  // The counter is keyed by the credential itself; it never leaves this process.
  return secret;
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
