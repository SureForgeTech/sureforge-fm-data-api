import { describe, expect, it } from 'vitest';
import { IntakeRateLimiter } from './intake-rate-limit';

describe('the intake submission window', () => {
  it('admits requests per form and reopens the window one submission at a time', () => {
    const limit = new IntakeRateLimiter();
    expect(limit.admit('one', '2', 0)).toBe(0);
    expect(limit.admit('one', '2', 30_000)).toBe(0);
    expect(limit.admit('two', '2', 59_001)).toBe(0);
    expect(limit.admit('one', '2', 59_001)).toBe(1);
    expect(limit.admit('one', '2', 60_000)).toBe(0);
    expect(limit.admit('one', '2', 60_000)).toBe(30);
    expect(limit.admit('one', '2', 120_000)).toBe(0);
  });

  it.each([undefined, '', '0', '-1', '1.5', '1e2', 'NaN', '99999999999999999999'])(
    'defaults to sixty for a missing or invalid limit (%s)', (configured) => {
      const limit = new IntakeRateLimiter();
      for (let i = 0; i < 60; i += 1) expect(limit.admit('form', configured, 0)).toBe(0);
      expect(limit.admit('form', configured, 0)).toBe(60);
    }
  );
});
