// fmweb-managed: runtime template v27. Preview session security; keep this file identical to the shipped template.
import { createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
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
export interface StaffAccount {
  name: string;
  secret: string;
  /** 'edit' changes records; 'view' reads them and nothing else. */
  role: 'edit' | 'view';
  /**
   * The address this named account signs in with, when the deployment gave it one. It belongs
   * to the account: it comes from the host's own settings, never from a request.
   */
  email?: string;
}

/**
 * The staff accounts of this deployment: `FMWEB_STAFF_ACCOUNTS` names them
 * ("alice=<secret>:edit,bob=<secret>:view"), and `FMWEB_STAFF_SECRET` remains the one edit
 * account of an older deployment. An account is revoked by taking it out of the setting and
 * restarting: every session it held dies with its secret, because a session is bound to the
 * secret that issued it.
 */
export function staffAccounts(environment: Readonly<Record<string, string | undefined>> = process.env): StaffAccount[] {
  const accounts: StaffAccount[] = [];
  for (const entry of (environment.FMWEB_STAFF_ACCOUNTS ?? '').split(',')) {
    const match = /^\s*([a-z][a-z0-9_-]{0,63})=(.{1,4096}):(edit|view)\s*$/.exec(entry);
    if (match && !accounts.some((known) => known.name === match[1] || known.secret === match[2])) {
      // A name or a secret twice would make one account answer for another.
      accounts.push({ name: match[1]!, secret: match[2]!, role: match[3] as 'edit' | 'view' });
    }
  }
  const single = environment.FMWEB_STAFF_SECRET;
  if (single && single.length <= 4096 && !accounts.some((account) => account.secret === single)) {
    accounts.push({ name: 'staff', secret: single, role: 'edit' });
  }
  // The address of a named account is part of the account: the deployment says which mailbox
  // belongs to which name, and a request may only say which account it means.
  const addresses = staffAccountEmails(environment);
  for (const account of accounts) {
    const address = addresses.get(account.name);
    if (address) account.email = address;
  }
  return accounts;
}

/**
 * The addresses the deployment gives its named accounts: `FMWEB_STAFF_EMAILS` names them
 * ("alice=alice@example.com"). The address belongs to the account - a request that carries an
 * address may only pick the account it means, never the mailbox a code is written to. Two
 * accounts may not share one address: the second one would be the mailbox the first reads.
 */
function staffAccountEmails(environment: Readonly<Record<string, string | undefined>>): Map<string, string> {
  const addresses = new Map<string, string>();
  for (const entry of (environment.FMWEB_STAFF_EMAILS ?? '').split(',')) {
    const match = /^\s*([a-z][a-z0-9_-]{0,63})=([^\s,@]+@[^\s,@]+\.[^\s,@]+)\s*$/.exec(entry);
    if (match && !addresses.has(match[1]!)) addresses.set(match[1]!, match[2]!.toLowerCase());
  }
  return addresses;
}

/**
 * Whether sign-in by code is on for this deployment. It is off until the operator asks for it,
 * and it can only work when the mail settings are there: a code that cannot be sent is worse
 * than no code at all. The password sign-in is untouched either way.
 */
export function staffEmailSignInEnabled(environment: Readonly<Record<string, string | undefined>> = process.env): boolean {
  const flag = (environment.FMWEB_STAFF_EMAIL_SIGNIN ?? '').trim().toLowerCase();
  if (flag !== '1' && flag !== 'on') return false;
  return Boolean((environment.FMWEB_MAIL_SMTP_URL ?? '').trim() && (environment.FMWEB_MAIL_FROM ?? '').trim());
}

/** The address an account signs in with, as the deployment wrote it. */
export function staffAccountEmail(name: string, environment: Readonly<Record<string, string | undefined>> = process.env): string | undefined {
  return staffAccountEmails(environment).get(name);
}

/** The account an address names, or nothing. The address is the account's own. */
export function staffAccountForEmail(address: string, accounts: StaffAccount[]): StaffAccount | undefined {
  const asked = address.trim().toLowerCase();
  return accounts.find((account) => account.email !== undefined && account.email === asked);
}

/**
 * The staff sessions of this host process: random tokens with their expiry and the account they
 * were issued for. The cookie carries the token alone - nothing an attacker who captures it can
 * test guesses against - and sign-out revokes it server-side.
 */
const sessions = new Map<string, { expiresAt: number; secret: string; name: string; role: 'edit' | 'view'; email: string }>();

export function issueStaffSession(account: StaffAccount, now = Date.now()): string {
  // A long-lived staff area signs in often; sweeping what expired keeps the map from growing
  // with every session ever issued.
  for (const [key, entry] of sessions) {
    if (entry.expiresAt <= now) sessions.delete(key);
  }
  const token = randomBytes(32).toString('hex');
  sessions.set(token, { expiresAt: now + SESSION_SECONDS * 1000, secret: account.secret, name: account.name, role: account.role, email: account.email ?? '' });
  return token;
}

/** How many sessions the store holds - the tests read this to hold the sweep itself. */
export function staffSessionCount(): number {
  return sessions.size;
}

/**
 * Whether a request carries a session for an account the deployment still lists - the gate the
 * staff pages and the record pages share. One helper, so no call site can learn a different rule.
 */
export function staffSignedIn(
  request: { headers: { get(name: string): string | null } },
  accounts: StaffAccount[] = staffAccounts(),
  now = Date.now()
): boolean {
  return staffIdentityFor(request, accounts, now) !== undefined;
}

export function revokeStaffSession(token: string | undefined): void {
  if (token) sessions.delete(token);
}

/**
 * The signed-in account behind a request, or nothing. The session is bound to the secret that
 * issued it, so a rotated or revoked account's sessions die with it.
 */
export function staffIdentityFor(
  request: { headers: { get(name: string): string | null } },
  accounts: StaffAccount[],
  now = Date.now()
): { name: string; role: 'edit' | 'view' } | undefined {
  const cookie = staffCookie(request.headers.get('cookie'));
  if (!cookie || cookie.length > 256 || !/^[0-9a-f]{64}$/.test(cookie)) return undefined;
  const entry = sessions.get(cookie);
  if (!entry) return undefined;
  if (entry.expiresAt <= now) {
    sessions.delete(cookie);
    return undefined;
  }
  // The account behind the session must still be the account the deployment lists - the same
  // name with the same secret. A secret shared with another account cannot borrow its role.
  const account = accounts.find((candidate) => candidate.name === entry.name && equalSecret(entry.secret, candidate.secret));
  if (!account) return undefined;
  // A session opened while the account had an address dies with that address: a changed
  // address retires the sessions that were issued under the old one.
  if (entry.email && entry.email !== (account.email ?? '')) return undefined;
  return { name: account.name, role: account.role };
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
 * answers with a wait, and a successful sign-in does NOT clear it - the window runs to its own
 * end, so traffic cannot flush it. One counter covers the whole deployment (the sign-in route
 * scopes it to a single constant, not to a credential or a form URL) and lives in memory - one
 * host process, as the deployment guide prescribes - so a restart clears it. It deliberately
 * does not identify clients (a proxy would lie about the address). A wrong-guess flood can hold
 * the sign-in off until the window clears; the deployment guide says so.
 */
const failures = new Map<string, { count: number; windowEnds: number }>();

/**
 * The scope the hold-off counts in. The sign-in route passes one constant for the whole
 * deployment, so every account's guesses count together; it is never the form's URL.
 */
export function staffSignInScope(scope: string): string {
  // The counter is keyed by this value; it never leaves this process.
  return scope;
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
/**
 * Sign-in by code: a one-time code the deployment mails to a named account.
 *
 * The code is random, short-lived, usable once and stored only as a digest, so the store never
 * holds the code itself. A new request cancels the older code of the same account, so only the
 * newest code works. The counters below hold off a flood of requests and a flood of guesses;
 * the guesses are counted in the deployment's own sign-in hold-off, one scope per account.
 */

/** How long a code stays usable: ten minutes. */
const CODE_TTL_MS = 600_000;
/** Wrong tries one code allows before it dies. */
const CODE_MAX_TRIES = 5;
/** Code requests one account allows in the window. */
const CODE_MAX_REQUESTS_PER_ACCOUNT = 5;
/** Code requests one address allows in the window. The address limit binds first, so a known
 *  account and an unknown address are held off at the same point. */
const CODE_MAX_REQUESTS_PER_ADDRESS = 3;
/** The window the request counters run in: the same ten minutes as the sign-in hold-off. */
const CODE_WINDOW_MS = WINDOW_MS;

/**
 * The key the digests are made with. It is random per process and never leaves it, so a copy of
 * the store does not give the codes back.
 */
const CODE_KEY = randomBytes(32);

interface StaffCodeEntry {
  /** The named account the code belongs to. */
  name: string;
  /** The address the code was sent to, lower-cased. */
  address: string;
  /** The digest of the code. The code itself is never stored. */
  digest: string;
  expiresAt: number;
  tries: number;
}

/** The codes of this host process, one per named account. */
const codes = new Map<string, StaffCodeEntry>();

function codeDigest(value: string): string {
  return createHmac('sha256', CODE_KEY).update(value).digest('hex');
}

/** Constant time over the digests: nothing about the guess is learned from how long it took. */
function digestMatches(left: string, right: string): boolean {
  const a = Buffer.from(left, 'hex');
  const b = Buffer.from(right, 'hex');
  if (a.length === 0 || a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/** The counter a code request is counted in: one per account and one per address. */
export function staffCodeRequestScope(kind: 'account' | 'address', value: string): string {
  // The address is not kept as it is: the counter key is a digest of it.
  const key = kind === 'address' ? codeDigest(value).slice(0, 32) : value;
  return 'staff-code-' + kind + ':' + key;
}

const codeRequests = new Map<string, { count: number; windowEnds: number }>();

function codeRequestAdmitted(scope: string, limit: number, now: number): boolean {
  const entry = codeRequests.get(scope);
  if (!entry) return true;
  if (entry.windowEnds <= now) {
    codeRequests.delete(scope);
    return true;
  }
  return entry.count < limit;
}

function recordCodeRequest(scope: string, now: number): void {
  const entry = codeRequests.get(scope);
  if (!entry || entry.windowEnds <= now) codeRequests.set(scope, { count: 1, windowEnds: now + CODE_WINDOW_MS });
  else entry.count += 1;
}

/**
 * Whether this address may ask for a code right now. Every address is counted, one that names
 * no account as well, so an unknown address cannot be used to hammer the deployment.
 */
export function staffCodeRequestAllowed(address: string, accountName: string | undefined, now = Date.now()): boolean {
  if (!codeRequestAdmitted(staffCodeRequestScope('address', address.trim().toLowerCase()), CODE_MAX_REQUESTS_PER_ADDRESS, now)) {
    return false;
  }
  if (accountName === undefined) return true;
  return codeRequestAdmitted(staffCodeRequestScope('account', accountName), CODE_MAX_REQUESTS_PER_ACCOUNT, now);
}

/** Count the request, for the address and for the account it names. */
export function recordStaffCodeRequest(address: string, accountName: string | undefined, now = Date.now()): void {
  recordCodeRequest(staffCodeRequestScope('address', address.trim().toLowerCase()), now);
  if (accountName !== undefined) recordCodeRequest(staffCodeRequestScope('account', accountName), now);
}

/** The code and the address it goes to. The code itself is never kept. */
export interface StaffCodeIssue {
  /** The code to put in the email. */
  code: string;
  /** The address to send it to: the account's own address. */
  address: string;
}

/**
 * A fresh code for a named account. It cancels the older code of that account, so only the
 * newest code works, and it lives for ten minutes.
 */
export function issueStaffCode(account: StaffAccount, now = Date.now()): StaffCodeIssue {
  const address = (account.email ?? '').trim().toLowerCase();
  if (!address) throw new Error('This staff account has no address to send a code to.');
  // Sweep what expired, then take the place of the older code.
  for (const [key, entry] of codes) {
    if (entry.expiresAt <= now) codes.delete(key);
  }
  codes.delete(account.name);
  const code = randomInt(0, 1_000_000).toString().padStart(6, '0');
  codes.set(account.name, { name: account.name, address, digest: codeDigest(code), expiresAt: now + CODE_TTL_MS, tries: 0 });
  return { code, address };
}

/**
 * Take a code and say whether it was the right one. The code must be the account's newest,
 * unexpired, and inside its tries; the first right try takes it and it never works again.
 */
export function redeemStaffCode(account: StaffAccount, code: string, now = Date.now()): boolean {
  const entry = codes.get(account.name);
  if (!entry) return false;
  if (entry.expiresAt <= now) {
    codes.delete(account.name);
    return false;
  }
  // The address the account has now decides: a changed address retires the code that was
  // sent to the old one.
  if (entry.address !== (account.email ?? '').trim().toLowerCase()) {
    codes.delete(account.name);
    return false;
  }
  if (entry.tries >= CODE_MAX_TRIES) {
    codes.delete(account.name);
    return false;
  }
  const right = typeof code === 'string' && /^[0-9]{6}$/.test(code) && digestMatches(entry.digest, codeDigest(code));
  if (right) {
    codes.delete(account.name);
    return true;
  }
  entry.tries += 1;
  // Too many wrong tries kill the code outright.
  if (entry.tries >= CODE_MAX_TRIES) codes.delete(account.name);
  return false;
}

/** Throw a code away: it was never sent, or the mail did not go out. */
export function cancelStaffCode(account: StaffAccount): void {
  codes.delete(account.name);
}

/**
 * What the store holds for an account - the tests read this to prove the code itself is not
 * kept. The digest is a digest: it does not give the code back.
 */
export function staffCodeEntry(name: string): { digest: string; address: string; expiresAt: number; tries: number } | undefined {
  const entry = codes.get(name);
  return entry ? { digest: entry.digest, address: entry.address, expiresAt: entry.expiresAt, tries: entry.tries } : undefined;
}

/** The scope the wrong guesses of one account are counted in. */
export function staffCodeScope(name: string): string {
  return staffSignInScope('staff-code:' + name);
}

/** Forget the counters of this process. The tests read this to start from a clean window. */
export function clearStaffCodeState(): void {
  codes.clear();
  codeRequests.clear();
}

