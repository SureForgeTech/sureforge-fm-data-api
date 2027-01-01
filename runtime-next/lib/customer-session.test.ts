import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Crypto from 'node:crypto';
import type * as CustomerSession from './customer-session';

const { randomInt } = vi.hoisted(() => ({ randomInt: vi.fn<(max: number) => number>() }));
vi.mock('node:crypto', async (original) => {
  const crypto = await original<typeof Crypto>();
  return { ...crypto, randomInt: randomInt.mockImplementation((max) => crypto.randomInt(max)) };
});

const stateKey = Symbol.for('fmweb.customerSessions');
const address = 'alice@example.test';
let session: typeof CustomerSession;

beforeEach(async () => {
  Reflect.deleteProperty(globalThis, stateKey);
  vi.resetModules();
  session = await import('./customer-session');
});
afterEach(() => { vi.useRealTimers(); });

function issue(at = Date.now(), recipient = address) {
  const result = session.requestCustomerCode('form-a', recipient, at);
  if ('retryAfter' in result) throw new Error('Test could not issue a code.');
  return result;
}

describe('customer email syntax', () => {
  it('trims ASCII whitespace and normalizes only a valid address', () => {
    expect(session.normalizeCustomerEmail(" \tO'NEIL_2+tag%1@Example.test ")).toBe("o'neil_2+tag%1@example.test");
  });
  it.each(['', 12, 'alïce@example.test', 'alice@example.test\n', 'alice\r@example.test', '.alice@example.test',
    'alice.@example.test', 'ali..ce@example.test', 'a*ice@example.test', 'alice@example', 'alice@-example.test',
    'alice@example-.test', 'alice@exa_mple.test', 'alice@example..test', 'a'.repeat(242) + '@example.test'])
    ('refuses %j', (value) => {
      expect(session.normalizeCustomerEmail(value)).toBeUndefined();
    });
});

it('keeps codes and tokens in the specified formats and shares sessions across bundles', async () => {
  const { challenge, code } = issue();
  expect(challenge).toMatch(/^[a-f0-9]{64}$/);
  expect(code).toMatch(/^\d{10}$/);
  const result = session.verifyCustomerCode('form-a', challenge, code);
  expect(result).toEqual({ token: expect.stringMatching(/^[a-f0-9]{64}$/) });
  if (!result || !('token' in result)) throw new Error('No session');
  vi.resetModules();
  const other = await import('./customer-session');
  expect(other.customerViewAccess(result.token)).toEqual({ status: 'ok', address });
});

it('draws from the ten-digit range and preserves leading zeros through verification', () => {
  randomInt.mockClear().mockReturnValueOnce(12345);
  const { challenge, code } = issue();
  expect(randomInt).toHaveBeenCalledExactlyOnceWith(10_000_000_000);
  expect(code).toBe('0000012345');
  expect(session.verifyCustomerCode('form-a', challenge, code)).toHaveProperty('token');
});

it('refuses reuse after one redemption', () => {
  const { challenge, code } = issue();
  expect(session.verifyCustomerCode('form-a', challenge, code)).toHaveProperty('token');
  expect(session.verifyCustomerCode('form-a', challenge, code)).toBeUndefined();
});

it('refuses an expired code at ten minutes', () => {
  const { challenge, code } = issue(1000);
  expect(session.verifyCustomerCode('form-a', challenge, code, 601000)).toBeUndefined();
});

it('locks the challenge after five wrong tries, including malformed codes', () => {
  const { challenge, code } = issue();
  const wrong = code === '0000000000' ? '1111111111' : '0000000000';
  for (const input of [wrong, wrong, 'bad', wrong, wrong]) {
    expect(session.verifyCustomerCode('form-a', challenge, input)).toBeUndefined();
  }
  expect(session.verifyCustomerCode('form-a', challenge, code)).toBeUndefined();
});

it('refuses the right code on another form without consuming it', () => {
  const { challenge, code } = issue();
  expect(session.verifyCustomerCode('form-b', challenge, code)).toBeUndefined();
  expect(session.verifyCustomerCode('form-a', challenge, code)).toHaveProperty('token');
});

it('expires a session at eight hours and revokes sessions on sign-out', () => {
  vi.useFakeTimers();
  vi.setSystemTime(1000);
  function redeem() {
    const { challenge, code } = issue();
    const value = session.verifyCustomerCode('form-a', challenge, code);
    if (!value || !('token' in value)) throw new Error('No session');
    return value.token;
  }
  const first = redeem();
  const second = redeem();
  session.signOutCustomer(first);
  expect(session.customerViewAccess(first)).toEqual({ status: 'signed-out' });
  vi.setSystemTime(1000 + 8 * 60 * 60_000 - 1);
  expect(session.customerViewAccess(second)).toEqual({ status: 'ok', address });
  vi.setSystemTime(1000 + 8 * 60 * 60_000);
  expect(session.customerViewAccess(second)).toEqual({ status: 'signed-out' });
});

it('counts all verify requests against one minute-wide process limit', () => {
  const { challenge, code } = issue(1000);
  for (let count = 0; count < 60; count += 1) {
    expect(session.verifyCustomerCode('form-a', 'unknown', code, 1000)).toBeUndefined();
  }
  expect(session.verifyCustomerCode('form-a', challenge, code, 1000)).toEqual({ retryAfter: 60 });
  expect(session.verifyCustomerCode('form-a', challenge, code, 61000)).toHaveProperty('token');
});

it('does not redeem a deployed code until the email has been accepted', () => {
  const result = session.requestCustomerCode('form-a', address, 1000, true);
  if (!('challenge' in result)) throw new Error('No challenge');
  expect(session.verifyCustomerCode('form-a', result.challenge, result.code, 1000)).toBeUndefined();
  session.markCustomerCodeDelivered(result.challenge);
  expect(session.verifyCustomerCode('form-a', result.challenge, result.code, 1000)).toHaveProperty('token');
});

it('never issues a code that was not stored and asks the caller to wait instead', () => {
  // Five codes an hour are allowed for one address. The sixth must not be a code that can never
  // be redeemed: the caller is told to wait.
  for (let count = 0; count < 5; count += 1) {
    const issued = session.requestCustomerCode('form-a', address, 1000);
    expect(issued).toHaveProperty('challenge');
    expect(issued).toHaveProperty('code');
  }
  const limited = session.requestCustomerCode('form-a', address, 1000);
  expect(limited).toEqual({ retryAfter: 3600 });
  expect('code' in limited).toBe(false);
  // Another address keeps its own limit: the wait says nothing about the first address.
  expect(session.requestCustomerCode('form-a', 'bob@example.test', 1000)).toHaveProperty('challenge');
});
