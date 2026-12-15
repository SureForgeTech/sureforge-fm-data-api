import { describe, expect, it } from 'vitest';
import { mergeField, type MergeFieldResult } from '../src/field-sync/merge-field';
import type { EditReply, PendingEdit } from '../src/field-sync/pending-edit';
import {
  initialSession,
  reduceSession,
  type SyncSessionState
} from '../src/field-sync/sync-session';

type DeviceId = 'north' | 'south';
type Edit = { operationId: string; base: { cursor: string; note: string }; note: string };
type AcceptedReply = EditReply & { outcome: 'accepted'; revision: number };
type Rejection =
  | { outcome: 'rejected'; reason: 'denied' | 'operation-id-reused' | 'deleted' }
  | {
      outcome: 'rejected';
      reason: 'conflict';
      conflict: Extract<MergeFieldResult, { kind: 'conflict' }>;
    };
type Reply = AcceptedReply | Rejection;
type Office = {
  assigned: readonly DeviceId[];
  revoked: readonly DeviceId[];
  revision: number;
  note: string | null;
  receipts: readonly AcceptedReply[];
};
type Device = { id: DeviceId; session: SyncSessionState; baseNote: string | null };

const initialOffice: Office = {
  assigned: ['north', 'south'],
  revoked: [],
  revision: 1,
  note: 'Inspect',
  receipts: []
};

function editIdentity(deviceId: DeviceId, { operationId, base, note }: Edit): PendingEdit {
  // For these synthetic strings the JSON tuple stands in for a canonical payload digest.
  return { deviceId, operationId, payloadDigest: JSON.stringify([base.cursor, base.note, note]) };
}

// Office assumptions for one work order: authenticated device identity is supplied by the
// caller, and the edit carries its actual downloaded base. The server checks current access
// before any receipt lookup. An accepted operation ID is owned globally by its original device
// and payload. Its receipt and any row change commit atomically. Receipts survive the retained
// tombstone so a still-authorized device can acknowledge an earlier write without resurrecting
// the row. Equal notes need only a receipt. These are fixture assumptions for the FileMaker trial.
function deliver(office: Office, deviceId: DeviceId, edit: Edit): { office: Office; reply: Reply } {
  if (!office.assigned.includes(deviceId) || office.revoked.includes(deviceId)) {
    return { office, reply: { outcome: 'rejected', reason: 'denied' } };
  }

  const identity = editIdentity(deviceId, edit);
  const prior = office.receipts.find((receipt) => receipt.operationId === identity.operationId);
  if (prior) {
    const same = prior.deviceId === deviceId && prior.payloadDigest === identity.payloadDigest;
    return {
      office,
      reply: same ? prior : { outcome: 'rejected', reason: 'operation-id-reused' }
    };
  }

  if (office.note === null) return { office, reply: { outcome: 'rejected', reason: 'deleted' } };

  const merged = mergeField(edit.base.note, edit.note, office.note);
  if (merged.kind === 'conflict') {
    return { office, reply: { outcome: 'rejected', reason: 'conflict', conflict: merged } };
  }
  if (typeof merged.value !== 'string') throw new Error('Expected a text note');

  const revision = merged.value === office.note ? office.revision : office.revision + 1;
  const reply: AcceptedReply = { ...identity, outcome: 'accepted', revision };
  return {
    office: { ...office, revision, note: merged.value, receipts: [...office.receipts, reply] },
    reply
  };
}

function pullNote(device: Device, office: Office, committed = true): Device {
  const { state, outcome } = reduceSession(device.session, {
    type: 'commitPage',
    attempt: {
      from: device.session.cursor,
      next: String(office.revision),
      complete: true,
      committed
    },
    nowMs: office.revision
  });
  const advanced = outcome.kind === 'checkpoint' && outcome.result.kind === 'advance';
  return { ...device, session: state, baseNote: advanced ? office.note : device.baseNote };
}

function startDevice(id: DeviceId): Device {
  const session = initialSession({
    nowMs: 1,
    overdueAfterMs: 100,
    attachment: { size: 0, confirmed: 0, limit: 1 }
  });
  return pullNote({ id, session, baseNote: null }, initialOffice);
}

function queueNote(device: Device, operationId: string, note: string) {
  if (device.session.cursor === null || device.baseNote === null) {
    throw new Error('Expected a committed base note');
  }
  const edit: Edit = {
    operationId,
    base: { cursor: device.session.cursor, note: device.baseNote },
    note
  };
  return {
    edit,
    device: {
      ...device,
      session: reduceSession(device.session, {
        type: 'queueEdit',
        edit: editIdentity(device.id, edit)
      }).state
    }
  };
}

function receive(device: Device, reply: Reply | null) {
  // The simulated transport correlates a rejection with the pending request.
  const pending = device.session.pending;
  const editReply =
    reply?.outcome === 'rejected' ? pending && { ...pending, outcome: 'rejected' as const } : reply;
  return reduceSession(device.session, { type: 'pushReply', reply: editReply });
}

describe('offline work-order office simulation', () => {
  it('recovers an original receipt after an office and device restart without rewriting a later note', () => {
    const north = queueNote(startDevice('north'), 'op-1', 'Inspected');
    const first = deliver(initialOffice, 'north', north.edit);
    expect(first.office).toMatchObject({ revision: 2, note: 'Inspected' });
    const disconnected = { ...north.device, session: receive(north.device, null).state };
    expect(disconnected.session.pending).toStrictEqual(editIdentity('north', north.edit));

    const south = queueNote(pullNote(startDevice('south'), first.office), 'op-2', 'Repaired');
    const second = deliver(first.office, 'south', south.edit);
    expect(second.office).toMatchObject({ revision: 3, note: 'Repaired' });

    const restarted = JSON.parse(
      JSON.stringify({ office: second.office, north: { ...north, device: disconnected } })
    ) as {
      office: Office;
      north: typeof north;
    };
    const retry = deliver(restarted.office, 'north', restarted.north.edit);
    expect(retry.reply).toStrictEqual({
      ...editIdentity('north', north.edit),
      outcome: 'accepted',
      revision: 2
    });
    expect(retry.office).toStrictEqual(second.office);
    expect(retry.office.receipts).toHaveLength(2);
    expect(receive(restarted.north.device, retry.reply).state.pending).toBeNull();
  });

  it('keeps the three notes in a conflict and accepts a resolution after committing the new base', () => {
    const north = queueNote(startDevice('north'), 'op-1', 'Inspected');
    const south = queueNote(startDevice('south'), 'op-2', 'Needs parts');
    const first = deliver(initialOffice, 'north', north.edit);
    const beforeConflict = structuredClone(first.office);
    const second = deliver(first.office, 'south', south.edit);
    expect(second.office).toStrictEqual(beforeConflict);
    expect(second.reply).toStrictEqual({
      outcome: 'rejected',
      reason: 'conflict',
      conflict: { kind: 'conflict', base: 'Inspect', local: 'Needs parts', office: 'Inspected' }
    });
    const received = receive(south.device, second.reply);
    expect(received.outcome).toStrictEqual({
      kind: 'edit',
      edit: { kind: 'kept', reason: 'rejected-reply' }
    });
    const conflicted = { ...south.device, session: received.state };
    expect(conflicted.session.pending).toStrictEqual(editIdentity('south', south.edit));

    const interrupted = pullNote(conflicted, second.office, false);
    expect(interrupted.session.cursor).toBe('1');
    expect(interrupted.baseNote).toBe('Inspect');
    const refreshed = pullNote(interrupted, second.office);
    const resolution = queueNote(refreshed, 'op-3', 'Inspected, needs parts');
    expect(resolution.edit.base).toStrictEqual({ cursor: '2', note: 'Inspected' });

    const resolved = deliver(second.office, 'south', resolution.edit);
    expect(resolved.office).toMatchObject({ revision: 3, note: 'Inspected, needs parts' });
    expect(resolved.office.receipts.map(({ operationId }) => operationId)).toStrictEqual([
      'op-1',
      'op-3'
    ]);
    expect(receive(resolution.device, resolved.reply).state.pending).toBeNull();
  });

  it('records a receipt for the second equal edit from a stale base without writing another revision', () => {
    const north = queueNote(startDevice('north'), 'op-1', 'Inspected');
    const south = queueNote(startDevice('south'), 'op-2', 'Inspected');
    const first = deliver(initialOffice, 'north', north.edit);
    const second = deliver(first.office, 'south', south.edit);

    expect(second.reply).toStrictEqual({
      ...editIdentity('south', south.edit),
      outcome: 'accepted',
      revision: 2
    });
    expect(second.office).toStrictEqual({
      ...first.office,
      receipts: [first.reply, second.reply]
    });
    expect(receive(south.device, second.reply).state.pending).toBeNull();
  });

  it('replays a receipt across a tombstone and rejects a new edit without resurrection', () => {
    const north = queueNote(startDevice('north'), 'op-1', 'Inspected');
    const south = queueNote(startDevice('south'), 'op-2', 'Needs parts');
    const first = deliver(initialOffice, 'north', north.edit);
    const deleted = { ...first.office, revision: 3, note: null };
    const tombstone = structuredClone(deleted);

    const replay = deliver(deleted, 'north', north.edit);
    expect(replay).toStrictEqual({ office: tombstone, reply: first.reply });
    expect(receive(north.device, replay.reply).state.pending).toBeNull();

    const blocked = deliver(deleted, 'south', south.edit);
    expect(blocked).toStrictEqual({
      office: tombstone,
      reply: { outcome: 'rejected', reason: 'deleted' }
    });
    expect(receive(south.device, blocked.reply).state.pending).toStrictEqual(
      editIdentity('south', south.edit)
    );
  });

  it.each([
    { deviceId: 'south', change: {} },
    { deviceId: 'north', change: { note: 'Changed' } },
    { deviceId: 'north', change: { base: { cursor: '2', note: 'Inspect' } } },
    { deviceId: 'north', change: { base: { cursor: '1', note: 'Different base' } } }
  ] as const)(
    'rejects reuse of a committed operation ID by $deviceId with $change',
    ({ deviceId, change }) => {
      const { edit } = queueNote(startDevice('north'), 'op-1', 'Inspected');
      const { office } = deliver(initialOffice, 'north', edit);
      const before = structuredClone(office);
      expect(deliver(office, deviceId, { ...edit, ...change })).toStrictEqual({
        office: before,
        reply: { outcome: 'rejected', reason: 'operation-id-reused' }
      });
    }
  );

  it.each(['revoked', 'reassigned'] as const)(
    'checks office access before a new write or a receipt lookup when %s',
    (reason) => {
      const north = queueNote(startDevice('north'), 'op-1', 'Inspected');
      const first = deliver(initialOffice, 'north', north.edit);
      const office: Office =
        reason === 'revoked'
          ? { ...first.office, revoked: ['north'] }
          : { ...first.office, assigned: ['south'] };
      const next = queueNote(pullNote(startDevice('north'), first.office), 'op-2', 'Repaired');

      // The offline device still believes it is assigned when the office receives either push.
      for (const { device, edit } of [north, next]) {
        const dispatch = reduceSession(device.session, { type: 'dispatchPending' });
        expect(dispatch.outcome).toStrictEqual({ kind: 'edit', edit: { kind: 'sent' } });
        const before = structuredClone(office);
        const blocked = deliver(office, device.id, edit);
        expect(blocked).toStrictEqual({
          office: before,
          reply: { outcome: 'rejected', reason: 'denied' }
        });
        expect(receive(device, blocked.reply).state.pending).toStrictEqual(
          editIdentity(device.id, edit)
        );
      }
    }
  );
});
