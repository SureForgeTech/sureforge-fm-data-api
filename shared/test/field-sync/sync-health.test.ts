import { describe, expect, it } from 'vitest';
import { classifySync } from '../../src/field-sync/sync-health';

const NOW = 1_000_000;
const INTERVAL = 300_000;

describe('classifySync', () => {
  it('is never when no event has happened', () => {
    expect(classifySync(NOW, INTERVAL, null, null)).toBe('never');
  });

  it('is failed when a failure stands alone', () => {
    expect(classifySync(NOW, INTERVAL, null, NOW - 1_000)).toBe('failed');
  });

  it('is failed when the failure is strictly later than the last success', () => {
    expect(classifySync(NOW, INTERVAL, NOW - 10_000, NOW - 5_000)).toBe('failed');
  });

  it('is not failed when the failure and the success are the same instant', () => {
    expect(classifySync(NOW, INTERVAL, NOW - 10_000, NOW - 10_000)).toBe('current');
  });

  it('is current while the last success is younger than the interval', () => {
    expect(classifySync(NOW, INTERVAL, NOW - (INTERVAL - 1), null)).toBe('current');
  });

  it('is overdue exactly at the threshold and after it', () => {
    expect(classifySync(NOW, INTERVAL, NOW - INTERVAL, null)).toBe('overdue');
    expect(classifySync(NOW, INTERVAL, NOW - INTERVAL - 1, null)).toBe('overdue');
  });

  it('measures the age from the success that recovered after a failure', () => {
    expect(classifySync(NOW, INTERVAL, NOW - 1_000, NOW - 50_000)).toBe('current');
    expect(classifySync(NOW, INTERVAL, NOW - INTERVAL, NOW - INTERVAL - 1)).toBe('overdue');
  });

  it('treats a null event as absent', () => {
    expect(classifySync(NOW, INTERVAL, NOW, null)).toBe('current');
    expect(classifySync(NOW, INTERVAL, null, null)).toBe('never');
  });

  it('is invalid for an unsafe clock or interval', () => {
    expect(classifySync(1.5, INTERVAL, NOW, null)).toBe('invalid');
    expect(classifySync(Number.NaN, INTERVAL, NOW, null)).toBe('invalid');
    expect(classifySync(Number.MAX_SAFE_INTEGER + 1, INTERVAL, NOW, null)).toBe('invalid');
    expect(classifySync(NOW, 1.5, NOW, null)).toBe('invalid');
    expect(classifySync(NOW, Number.MAX_SAFE_INTEGER + 1, NOW, null)).toBe('invalid');
  });

  it('rejects a negative clock and accepts time zero', () => {
    expect(classifySync(-1, INTERVAL, null, null)).toBe('invalid');
    expect(classifySync(0, INTERVAL, null, null)).toBe('never');
    expect(classifySync(0, INTERVAL, 0, null)).toBe('current');
  });

  it('is invalid for a nonpositive interval', () => {
    expect(classifySync(NOW, 0, NOW, null)).toBe('invalid');
    expect(classifySync(NOW, -1, NOW, null)).toBe('invalid');
  });

  it('is invalid for a negative or future event', () => {
    expect(classifySync(NOW, INTERVAL, -1, null)).toBe('invalid');
    expect(classifySync(NOW, INTERVAL, null, -1)).toBe('invalid');
    expect(classifySync(NOW, INTERVAL, NOW + 1, null)).toBe('invalid');
    expect(classifySync(NOW, INTERVAL, null, NOW + 1)).toBe('invalid');
    expect(classifySync(NOW, INTERVAL, NOW, 0)).toBe('current');
    expect(classifySync(NOW, INTERVAL, 0, null)).toBe('overdue');
  });

  it('is invalid for an unsafe event', () => {
    expect(classifySync(NOW, INTERVAL, 1.5, null)).toBe('invalid');
    expect(classifySync(NOW, INTERVAL, null, Number.MAX_SAFE_INTEGER + 1)).toBe('invalid');
  });

  it('checks the inputs before it reports a failure', () => {
    // A future failure would be 'failed' if it were accepted; it is not.
    expect(classifySync(NOW, INTERVAL, NOW - 10_000, NOW + 1)).toBe('invalid');
  });

  it('returns the category and nothing else', () => {
    const health = classifySync(NOW, INTERVAL, NOW - 1_000, null);
    expect(typeof health).toBe('string');
    expect(['invalid', 'never', 'failed', 'overdue', 'current']).toContain(health);
  });
});
