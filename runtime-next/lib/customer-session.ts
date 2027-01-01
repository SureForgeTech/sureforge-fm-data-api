// fmweb-managed: runtime template v27. Keep this file identical to the shipped template.
import { randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { deployMode } from './preview-security';

export const CUSTOMER_COOKIE = 'fmweb_customer';
export const CODE_LIFE_SECONDS = 600;
const SESSION_SECONDS = 8 * 60 * 60;
const MINUTE_MS = 60_000;
const MAX_ADDRESSES = 2_000;
const MAX_CHALLENGES = 300;
const MAX_SESSIONS = 14_400;

interface Challenge {
  formId: string;
  address: string;
  code: string;
  wrong: number;
  redeemable: boolean;
  expiresAt: number;
}

interface Session {
  address: string;
  expiresAt: number;
}

interface CustomerState {
  challenges: Map<string, Challenge>;
  sessions: Map<string, Session>;
  requests: number[];
  verifications: number[];
  addressRequests: Map<string, number[]>;
  reads: Map<string, number[]>;
}

// A page and an API route may be bundled separately but must read the same sessions.
const stateKey = Symbol.for('fmweb.customerSessions');
const server = globalThis as typeof globalThis & { [stateKey]?: CustomerState };
const state = (server[stateKey] ??= {
  challenges: new Map(), sessions: new Map(), requests: [], verifications: [],
  addressRequests: new Map(), reads: new Map()
});

const addressPattern = /^[a-zA-Z0-9_%+'-]+(?:\.[a-zA-Z0-9_%+'-]+)*@(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,63}$/;

export function normalizeCustomerEmail(value: unknown): string | undefined {
  if (typeof value !== 'string' || /[^\t\x20-\x7e]/.test(value)) return undefined;
  const address = value.trim();
  return address.length <= 254 && addressPattern.test(address) ? address.toLowerCase() : undefined;
}

function sweep(map: Map<string, { expiresAt: number }>, now: number): void {
  // These maps are insertion-ordered and all entries in each have the same lifetime.
  for (const [key, entry] of map) {
    if (entry.expiresAt > now) break;
    map.delete(key);
  }
}

function admit(times: number[], maximum: number, window: number, now: number): number {
  while (times.length && times[0]! <= now - window) times.shift();
  if (times.length >= maximum) return Math.ceil((times[0]! + window - now) / 1000);
  times.push(now);
  return 0;
}

function addressLimit(map: Map<string, number[]>, address: string, maximum: number,
  window: number, now: number): number {
  for (const [key, times] of map) {
    if (times[times.length - 1]! > now - window) break;
    map.delete(key);
  }
  const held = map.get(address);
  if (!held && map.size >= MAX_ADDRESSES) return Math.ceil(window / 1000);
  const times = held ?? [];
  const retryAfter = admit(times, maximum, window, now);
  if (!retryAfter) {
    map.delete(address);
    map.set(address, times);
  }
  return retryAfter;
}

const token = () => randomBytes(32).toString('hex');

export function requestCustomerCode(formId: string, address: string, now = Date.now(), awaitDelivery = false):
  { retryAfter: number } | { challenge: string; code: string } {
  const retryAfter = admit(state.requests, 30, MINUTE_MS, now);
  if (retryAfter) return { retryAfter };
  sweep(state.challenges, now);
  // A code that is not stored can never be redeemed. When the address has reached its limit the
  // caller is told to wait, and the answer is the same for every address, whether it holds
  // records or not: the limit says nothing about the address itself.
  const addressRetryAfter = addressLimit(state.addressRequests, address, 5, 60 * MINUTE_MS, now);
  if (addressRetryAfter) return { retryAfter: addressRetryAfter };
  if (state.challenges.size >= MAX_CHALLENGES) return { retryAfter: CODE_LIFE_SECONDS };
  const challenge = token();
  const code = String(randomInt(10_000_000_000)).padStart(10, '0');
  state.challenges.set(challenge, { formId, address, code, wrong: 0, redeemable: !awaitDelivery, expiresAt: now + CODE_LIFE_SECONDS * 1000 });
  return { challenge, code };
}

/** A deployed code can be redeemed only after the relay accepts the email. */
export function markCustomerCodeDelivered(challenge: string): void {
  const held = state.challenges.get(challenge);
  if (held) held.redeemable = true;
}

export function verifyCustomerCode(formId: string, challenge: unknown, code: unknown, now = Date.now()):
  { retryAfter: number } | { token: string } | undefined {
  const retryAfter = admit(state.verifications, 60, MINUTE_MS, now);
  if (retryAfter) return { retryAfter };
  sweep(state.challenges, now);
  if (typeof challenge !== 'string') return undefined;
  const held = state.challenges.get(challenge);
  if (!held || held.expiresAt <= now || !held.redeemable || held.formId !== formId) return undefined;
  const supplied = typeof code === 'string' && /^[0-9]{10}$/.test(code) ? code : 'invalid!!!';
  if (!timingSafeEqual(Buffer.from(supplied), Buffer.from(held.code))) {
    held.wrong += 1;
    if (held.wrong >= 5) state.challenges.delete(challenge);
    return undefined;
  }
  // The delete and session creation are synchronous, so even overlapping requests redeem once.
  state.challenges.delete(challenge);
  sweep(state.sessions, now);
  if (state.sessions.size >= MAX_SESSIONS) state.sessions.delete(state.sessions.keys().next().value!);
  const sessionToken = token();
  state.sessions.set(sessionToken, { address: held.address, expiresAt: now + SESSION_SECONDS * 1000 });
  return { token: sessionToken };
}

export function customerCookie(sessionToken = ''): string {
  return `${CUSTOMER_COOKIE}=${sessionToken}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${sessionToken ? SESSION_SECONDS : 0}${deployMode() ? '; Secure' : ''}`;
}

export function signOutCustomer(sessionToken: string | undefined): void {
  sweep(state.sessions, Date.now());
  if (sessionToken) state.sessions.delete(sessionToken);
}

export function customerViewAccess(sessionToken: string | undefined, now = Date.now()):
  { status: 'signed-out' } | { status: 'limited'; address: string; retryAfter: number } | { status: 'ok'; address: string } {
  sweep(state.sessions, now);
  const session = sessionToken ? state.sessions.get(sessionToken) : undefined;
  if (!session || session.expiresAt <= now) return { status: 'signed-out' };
  const { address } = session;
  const retryAfter = addressLimit(state.reads, address, 60, MINUTE_MS, now);
  return retryAfter ? { status: 'limited', address, retryAfter } : { status: 'ok', address };
}
