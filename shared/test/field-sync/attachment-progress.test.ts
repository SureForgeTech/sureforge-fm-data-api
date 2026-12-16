import { describe, expect, it } from 'vitest';
import { planChunk } from '../../src/field-sync/attachment-progress';

const MAX = Number.MAX_SAFE_INTEGER;

describe('planChunk', () => {
  it('is complete when nothing is left to send', () => {
    expect(planChunk(100, 100, 10)).toStrictEqual({ kind: 'complete' });
  });

  it('sends a full span from the confirmed position', () => {
    expect(planChunk(100, 0, 10)).toStrictEqual({ kind: 'send', start: 0, endExclusive: 10 });
    expect(planChunk(100, 40, 10)).toStrictEqual({ kind: 'send', start: 40, endExclusive: 50 });
  });

  it('truncates the last span to what is left', () => {
    expect(planChunk(100, 95, 10)).toStrictEqual({ kind: 'send', start: 95, endExclusive: 100 });
    expect(planChunk(7, 0, 10)).toStrictEqual({ kind: 'send', start: 0, endExclusive: 7 });
  });

  it('resumes from the confirmed position when a confirmation was lost', () => {
    // The server confirmed 40, the reply never arrived, and the device still holds 40: the next
    // span starts there again rather than skipping ahead to what it had tried to send.
    expect(planChunk(100, 40, 25)).toStrictEqual({ kind: 'send', start: 40, endExclusive: 65 });
  });

  it('retries the same span until confirmation and then sends only the remaining bytes', () => {
    const first = { kind: 'send', start: 4, endExclusive: 8 };
    expect(planChunk(10, 4, 4)).toStrictEqual(first);
    expect(planChunk(10, 4, 4)).toStrictEqual(first);
    expect(planChunk(10, 8, 4)).toStrictEqual({ kind: 'send', start: 8, endExclusive: 10 });
  });

  it('is complete for an empty file', () => {
    expect(planChunk(0, 0, 1)).toStrictEqual({ kind: 'complete' });
    expect(planChunk(0, 0, 1024)).toStrictEqual({ kind: 'complete' });
  });

  it('is invalid for numbers outside the accepted range', () => {
    expect(planChunk(-1, 0, 10)).toStrictEqual({ kind: 'invalid' });
    expect(planChunk(100, -1, 10)).toStrictEqual({ kind: 'invalid' });
    expect(planChunk(100, 101, 10)).toStrictEqual({ kind: 'invalid' });
    expect(planChunk(100, 0, 0)).toStrictEqual({ kind: 'invalid' });
    expect(planChunk(100, 0, -5)).toStrictEqual({ kind: 'invalid' });
  });

  it('checks the limit before it reports an empty file complete', () => {
    expect(planChunk(0, 0, 0)).toStrictEqual({ kind: 'invalid' });
  });

  it('is invalid for anything that is not a safe whole number', () => {
    expect(planChunk(10.5, 0, 5)).toStrictEqual({ kind: 'invalid' });
    expect(planChunk(10, 0.5, 5)).toStrictEqual({ kind: 'invalid' });
    expect(planChunk(10, 0, 5.5)).toStrictEqual({ kind: 'invalid' });
    expect(planChunk(Number.NaN, 0, 5)).toStrictEqual({ kind: 'invalid' });
    expect(planChunk(Number.POSITIVE_INFINITY, 0, 5)).toStrictEqual({ kind: 'invalid' });
    expect(planChunk(MAX + 1, 0, 5)).toStrictEqual({ kind: 'invalid' });
    expect(planChunk(10, MAX + 1, 5)).toStrictEqual({ kind: 'invalid' });
    expect(planChunk(10, 0, MAX + 1)).toStrictEqual({ kind: 'invalid' });
  });

  it('handles the safe integer extremes', () => {
    expect(planChunk(MAX, MAX, 10)).toStrictEqual({ kind: 'complete' });
    expect(planChunk(MAX, MAX - 5, 10)).toStrictEqual({
      kind: 'send',
      start: MAX - 5,
      endExclusive: MAX
    });
    expect(planChunk(MAX, 0, MAX)).toStrictEqual({ kind: 'send', start: 0, endExclusive: MAX });
    expect(planChunk(1, 0, MAX)).toStrictEqual({ kind: 'send', start: 0, endExclusive: 1 });
  });

  it('never plans a span past the end of the file', () => {
    for (const [size, confirmed, limit] of [
      [100, 0, 10],
      [100, 90, 10],
      [100, 99, 1],
      [3, 2, 100],
      [MAX, MAX - 1, MAX]
    ] as const) {
      const plan = planChunk(size, confirmed, limit);
      if (plan.kind !== 'send') continue;
      expect(plan.start).toBe(confirmed);
      expect(plan.endExclusive).toBeLessThanOrEqual(size);
      expect(plan.endExclusive).toBeGreaterThan(plan.start);
    }
  });
});
