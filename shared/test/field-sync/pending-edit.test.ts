import { describe, expect, it } from 'vitest';
import { shouldClearPending, type PendingEdit } from '../../src/field-sync/pending-edit';

// Synthetic identifiers only: no real device, operation or payload from any deployment.
const pending: PendingEdit = Object.freeze({
  deviceId: 'device-1',
  operationId: 'op-2',
  payloadDigest: 'sha256:aaaa'
});

const accepted = Object.freeze({
  deviceId: 'device-1',
  operationId: 'op-2',
  payloadDigest: 'sha256:aaaa',
  outcome: 'accepted' as const
});

describe('shouldClearPending', () => {
  it('clears the pending edit for an accepted reply that matches it exactly', () => {
    expect(shouldClearPending(pending, accepted)).toBe(true);
  });

  it('preserves the edit when no reply has arrived', () => {
    expect(shouldClearPending(pending, undefined)).toBe(false);
    expect(shouldClearPending(pending, null)).toBe(false);
  });

  it.each(['rejected', 'conflict', 'deleted', 'denied'] as const)(
    'preserves the edit for a %s reply',
    (outcome) => {
      expect(shouldClearPending(pending, Object.freeze({ ...accepted, outcome }))).toBe(false);
    }
  );

  it('preserves the edit when the reply names another device', () => {
    expect(shouldClearPending(pending, { ...accepted, deviceId: 'device-2' })).toBe(false);
  });

  it('preserves the edit when the reply names another operation', () => {
    expect(shouldClearPending(pending, { ...accepted, operationId: 'op-1' })).toBe(false);
  });

  it('preserves the edit when the reply carries another payload digest', () => {
    expect(shouldClearPending(pending, { ...accepted, payloadDigest: 'sha256:bbbb' })).toBe(false);
  });

  it('compares the strings exactly, including case and spaces', () => {
    expect(shouldClearPending(pending, { ...accepted, payloadDigest: 'SHA256:aaaa' })).toBe(false);
    expect(shouldClearPending(pending, { ...accepted, payloadDigest: 'sha256:aaaa ' })).toBe(false);
    expect(shouldClearPending(pending, { ...accepted, operationId: 'op-2 ' })).toBe(false);
  });

  it('does not clear a newer edit when the reply to the older one arrives late', () => {
    // The user changed the record again while the first operation was in flight, so the
    // pending edit now names op-3 and a new digest. The late answer to op-2 must not clear it.
    const newer: PendingEdit = {
      deviceId: 'device-1',
      operationId: 'op-3',
      payloadDigest: 'sha256:cccc'
    };
    const late = {
      deviceId: 'device-1',
      operationId: 'op-2',
      payloadDigest: 'sha256:bbbb',
      outcome: 'accepted' as const
    };
    expect(shouldClearPending(newer, late)).toBe(false);
    // The reply that does match the newer edit clears it.
    expect(
      shouldClearPending(newer, { ...late, operationId: 'op-3', payloadDigest: 'sha256:cccc' })
    ).toBe(true);
  });

  it('clears once for every copy of a reply that is delivered again', () => {
    // A retry of the same accepted reply is still an accepted reply for this exact edit.
    expect(shouldClearPending(pending, accepted)).toBe(true);
    expect(shouldClearPending(pending, accepted)).toBe(true);
  });
});
