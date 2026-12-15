import { describe, expect, it } from 'vitest';
import {
  initialSession,
  reduceSession,
  type SyncEvent,
  type SyncSessionState
} from '../../src/field-sync/sync-session';
import type { PendingEdit } from '../../src/field-sync/pending-edit';

// Synthetic fixtures only: no real device, record, operation or photo from any deployment.
const NOW = 1_000_000;
const OVERDUE_AFTER = 300_000;
const PHOTO = Array.from({ length: 12 }, (_, index) => 100 + index);

const drive = (state: SyncSessionState, event: SyncEvent) => reduceSession(state, event);

/** The office, as a fixture. It applies an operation once per operation id and refuses a changed reuse. */
function createOffice() {
  const applied = new Map<string, string>();
  const effects: string[] = [];
  return {
    receive(edit: PendingEdit): 'applied' | 'duplicate' | 'changed-reuse' {
      const known = applied.get(edit.operationId);
      if (known === undefined) {
        applied.set(edit.operationId, edit.payloadDigest);
        effects.push(edit.operationId);
        return 'applied';
      }
      return known === edit.payloadDigest ? 'duplicate' : 'changed-reuse';
    },
    get effects(): string[] {
      return [...effects];
    }
  };
}

/** The transport, as a fixture: it stores the bytes it is handed at the offset it was told. */
function createTransport() {
  const bytes = new Map<number, number>();
  return {
    accept(start: number, endExclusive: number, source: readonly number[]): void {
      for (let offset = start; offset < endExclusive; offset += 1) {
        const value = source[offset];
        if (value !== undefined) bytes.set(offset, value);
      }
    },
    get ordered(): number[] {
      return [...bytes.entries()].sort((a, b) => a[0] - b[0]).map(([, value]) => value);
    }
  };
}

/** The device's own storage, as a fixture: plain JSON in, plain JSON out. */
const storage = {
  write: (state: SyncSessionState): string => JSON.stringify(state),
  read: (json: string): SyncSessionState => JSON.parse(json) as SyncSessionState
};

interface RoundTripOptions {
  interruptDownload: boolean;
  loseConfirmation: boolean;
  loseReply: boolean;
}

/**
 * One whole round trip: two technicians, one offline, an office edit, a reconnect, an
 * interrupted download, a lost reply, a restart, a revocation and a photo. Every interruption
 * is asserted where it happens, and the run ends in the same place whichever interruptions
 * occurred.
 */
function runRoundTrip(options: RoundTripOptions) {
  const office = createOffice();
  const transport = createTransport();
  let device = initialSession({
    nowMs: NOW,
    overdueAfterMs: OVERDUE_AFTER,
    attachment: { size: PHOTO.length, confirmed: 0, limit: 5 }
  });
  let other = initialSession({
    nowMs: NOW,
    overdueAfterMs: OVERDUE_AFTER,
    attachment: { size: 0, confirmed: 0, limit: 5 }
  });

  // Both technicians pull the work assigned to them.
  const pulled = drive(device, { type: 'pullAssigned', ids: ['work-1', 'work-2'] });
  expect(pulled.outcome).toStrictEqual({ kind: 'records', ids: ['work-1', 'work-2'] });
  device = pulled.state;
  other = drive(other, { type: 'pullAssigned', ids: ['work-1', 'work-2'] }).state;
  expect(other.localIds).toStrictEqual(['work-1', 'work-2']);

  // The offline technician edits a note, creates a child inspection and queues a photo.
  device = drive(device, { type: 'localRecord', id: 'child-17' }).state;
  const note = drive(device, {
    type: 'mergeField',
    field: 'note',
    base: 'Call customer',
    local: 'Called, left voicemail',
    office: 'Call customer'
  });
  expect(note.outcome).toStrictEqual({
    kind: 'field',
    field: 'note',
    result: { kind: 'merged', value: 'Called, left voicemail' }
  });
  device = note.state;
  const firstSpan = drive(device, { type: 'planAttachment' }).outcome;
  expect(firstSpan).toStrictEqual({
    kind: 'attachment',
    plan: { kind: 'send', start: 0, endExclusive: 5 },
    confirmed: 0
  });

  // The office changes another field while the technician is offline; the two edits merge.
  const dueDate = drive(device, {
    type: 'mergeField',
    field: 'dueDate',
    base: '2026-01-05',
    local: '2026-01-05',
    office: '2026-02-09'
  });
  expect(dueDate.outcome).toStrictEqual({
    kind: 'field',
    field: 'dueDate',
    result: { kind: 'merged', value: '2026-02-09' }
  });
  device = dueDate.state;

  // Two technicians reused the same parent serial; the mappings tell them apart by source.
  device = drive(device, {
    type: 'parentMappings',
    entries: [
      { sourceId: 'device-a', table: 'Inspection', localId: '17', officeId: 'office-900' },
      { sourceId: 'device-b', table: 'Inspection', localId: '17', officeId: 'office-950' },
      { sourceId: 'device-a', table: 'Inspection', localId: '18', officeId: 'office-960' },
      { sourceId: 'device-a', table: 'Inspection', localId: '18', officeId: 'office-961' }
    ]
  }).state;
  const ownParent = drive(device, {
    type: 'resolveParent',
    reference: { sourceId: 'device-a', table: 'Inspection', localId: '17' }
  });
  expect(ownParent.outcome).toStrictEqual({
    kind: 'parent',
    reference: { sourceId: 'device-a', table: 'Inspection', localId: '17' },
    result: { kind: 'resolved', officeId: 'office-900' }
  });
  device = ownParent.state;
  // Competing mappings: the child is held, and no office identifier is handed out.
  const held = drive(device, {
    type: 'resolveParent',
    reference: { sourceId: 'device-a', table: 'Inspection', localId: '18' }
  });
  expect(held.outcome).toStrictEqual({
    kind: 'parent',
    reference: { sourceId: 'device-a', table: 'Inspection', localId: '18' },
    result: { kind: 'ambiguous' }
  });
  if (held.outcome.kind !== 'parent') throw new Error('expected a parent outcome');
  expect('officeId' in held.outcome.result).toBe(false);
  device = held.state;

  // Reconnect: a partial snapshot cannot imply a deletion.
  const partial = drive(device, { type: 'snapshotPage', ids: ['work-1'], complete: false });
  expect(partial.outcome).toStrictEqual({
    kind: 'snapshot',
    diff: { added: [], absent: [], uncertain: ['child-17', 'work-2'] }
  });
  device = partial.state;

  // The download is interrupted before the commit, and the page is retried.
  if (options.interruptDownload) {
    const interrupted = drive(device, {
      type: 'commitPage',
      attempt: { from: null, next: 'page-1', complete: false, committed: true },
      // A different instant from the retry below, so a stamp this hold must not make would
      // show up when the interrupted and uninterrupted runs are compared.
      nowMs: NOW + 1
    });
    expect(interrupted.outcome).toStrictEqual({
      kind: 'checkpoint',
      result: { kind: 'hold', cursor: null }
    });
    device = interrupted.state;
  }
  const committed = drive(device, {
    type: 'commitPage',
    attempt: { from: null, next: 'page-1', complete: true, committed: true },
    nowMs: NOW
  });
  expect(committed.outcome).toStrictEqual({
    kind: 'checkpoint',
    result: { kind: 'advance', cursor: 'page-1' }
  });
  device = committed.state;
  // A page built against another cursor never moves the checkpoint.
  const stale = drive(device, {
    type: 'commitPage',
    attempt: { from: null, next: 'page-2', complete: true, committed: true },
    nowMs: NOW
  });
  expect(stale.outcome).toStrictEqual({
    kind: 'checkpoint',
    result: { kind: 'hold', cursor: 'page-1' }
  });
  device = stale.state;

  // The complete snapshot reports the device-only child as absent, and still deletes nothing.
  const complete = drive(device, { type: 'snapshotPage', ids: ['work-2'], complete: true });
  expect(complete.outcome).toStrictEqual({
    kind: 'snapshot',
    diff: { added: [], absent: ['child-17'], uncertain: [] }
  });
  device = complete.state;
  expect(device.localIds).toStrictEqual(['work-1', 'work-2', 'child-17']);

  // Conflicting edits keep every version, and a delete is never silently overwritten.
  const priority = drive(device, {
    type: 'mergeField',
    field: 'priority',
    base: 'normal',
    local: 'high',
    office: 'low'
  });
  expect(priority.outcome).toStrictEqual({
    kind: 'field',
    field: 'priority',
    result: { kind: 'conflict', base: 'normal', local: 'high', office: 'low' }
  });
  device = priority.state;
  expect(device.fields.priority).toStrictEqual({
    base: 'normal',
    local: 'high',
    office: 'low',
    merged: null,
    conflict: true
  });
  const clearedByTech = drive(device, {
    type: 'mergeField',
    field: 'assignee',
    base: 'tech-1',
    local: null,
    office: 'tech-2'
  });
  expect(clearedByTech.outcome).toStrictEqual({
    kind: 'field',
    field: 'assignee',
    result: { kind: 'conflict', base: 'tech-1', local: null, office: 'tech-2' }
  });
  device = clearedByTech.state;
  expect(device.fields.assignee.local).toBeNull();

  // The queued edit is pushed; the office applies it once.
  const firstEdit: PendingEdit = {
    deviceId: 'device-a',
    operationId: 'op-1',
    payloadDigest: 'sha256:aaaa'
  };
  device = drive(device, { type: 'queueEdit', edit: firstEdit }).state;
  const sent = drive(device, { type: 'dispatchPending' });
  expect(sent.outcome).toStrictEqual({ kind: 'edit', edit: { kind: 'sent' } });
  device = sent.state;
  expect(office.receive(firstEdit)).toBe('applied');

  if (options.loseReply) {
    // The reply never arrives: the edit stays pending, and the device restarts from its bytes.
    expect(device.pending).toStrictEqual(firstEdit);
    const json = storage.write(device);
    const restarted = storage.read(json);
    expect(restarted).toStrictEqual(device);
    device = restarted;
    const replay = drive(device, { type: 'dispatchPending' });
    expect(replay.outcome).toStrictEqual({ kind: 'edit', edit: { kind: 'sent' } });
    device = replay.state;
    // Replaying an applied operation has no second business effect.
    expect(office.receive(firstEdit)).toBe('duplicate');
    expect(office.effects).toStrictEqual(['op-1']);
  }

  const cleared = drive(device, {
    type: 'pushReply',
    reply: { ...firstEdit, outcome: 'accepted' }
  });
  expect(cleared.outcome).toStrictEqual({ kind: 'edit', edit: { kind: 'cleared' } });
  device = cleared.state;
  expect(device.pending).toBeNull();
  expect(device.appliedOperations).toStrictEqual({ 'op-1': 'sha256:aaaa' });
  expect(office.effects).toStrictEqual(['op-1']);

  // A changed reuse of an operation id fails, on the device and at the office.
  const reuse = drive(device, {
    type: 'queueEdit',
    edit: { deviceId: 'device-a', operationId: 'op-1', payloadDigest: 'sha256:bbbb' }
  });
  expect(reuse.outcome).toStrictEqual({
    kind: 'edit',
    edit: { kind: 'rejected', reason: 'operation-id-reused' }
  });
  device = reuse.state;
  expect(
    office.receive({ deviceId: 'device-a', operationId: 'op-1', payloadDigest: 'sha256:bbbb' })
  ).toBe('changed-reuse');
  expect(office.effects).toStrictEqual(['op-1']);

  // A delayed receipt for the older operation cannot clear the newer edit.
  const newerEdit: PendingEdit = {
    deviceId: 'device-a',
    operationId: 'op-2',
    payloadDigest: 'sha256:cccc'
  };
  device = drive(device, { type: 'queueEdit', edit: newerEdit }).state;
  const late = drive(device, { type: 'pushReply', reply: { ...firstEdit, outcome: 'accepted' } });
  expect(late.outcome).toStrictEqual({
    kind: 'edit',
    edit: { kind: 'kept', reason: 'stale-reply' }
  });
  device = late.state;
  expect(device.pending).toStrictEqual(newerEdit);

  // The work is revoked before the retry: unresolved work is kept, nothing is applied.
  device = drive(device, { type: 'assignment', assignment: 'revoked' }).state;
  const refused = drive(device, { type: 'dispatchPending' });
  expect(refused.outcome).toStrictEqual({
    kind: 'edit',
    edit: { kind: 'refused', reason: 'revoked' }
  });
  device = refused.state;
  expect(device.pending).toStrictEqual(newerEdit);
  expect(office.effects).toStrictEqual(['op-1']);

  // The photo resumes only from confirmed progress.
  let lostConfirmation = false;
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const planned = drive(device, { type: 'planAttachment' }).outcome;
    if (planned.kind !== 'attachment' || planned.plan.kind !== 'send') break;
    const { start, endExclusive } = planned.plan;
    transport.accept(start, endExclusive, PHOTO);
    if (options.loseConfirmation && !lostConfirmation) {
      // The confirmation is lost: the same span is planned again, and nothing is skipped.
      lostConfirmation = true;
      const again = drive(device, { type: 'planAttachment' }).outcome;
      expect(again).toStrictEqual(planned);
      continue;
    }
    const confirmed = drive(device, { type: 'confirmAttachment', confirmed: endExclusive });
    expect(confirmed.outcome).toStrictEqual({
      kind: 'attachment',
      plan:
        endExclusive === PHOTO.length
          ? { kind: 'complete' }
          : {
              kind: 'send',
              start: endExclusive,
              endExclusive: Math.min(endExclusive + 5, PHOTO.length)
            },
      confirmed: endExclusive
    });
    device = confirmed.state;
  }
  expect(device.attachment.confirmed).toBe(PHOTO.length);
  expect(transport.ordered).toStrictEqual(PHOTO);

  return {
    fields: device.fields,
    cursor: device.cursor,
    lastSuccessMs: device.lastSuccessMs,
    lastFailureMs: device.lastFailureMs,
    localIds: device.localIds,
    pending: device.pending,
    appliedOperations: device.appliedOperations,
    confirmed: device.attachment.confirmed,
    bytes: transport.ordered,
    effects: office.effects
  };
}

describe('sync session round trip', () => {
  it('runs the whole offline round trip and asserts after every interruption', () => {
    const outcome = runRoundTrip({
      interruptDownload: true,
      loseConfirmation: true,
      loseReply: true
    });
    expect(outcome.cursor).toBe('page-1');
    expect(outcome.pending).toStrictEqual({
      deviceId: 'device-a',
      operationId: 'op-2',
      payloadDigest: 'sha256:cccc'
    });
    expect(outcome.bytes).toStrictEqual(PHOTO);
    expect(outcome.effects).toStrictEqual(['op-1']);
  });

  it('ends the same way whether or not the run was interrupted', () => {
    const interrupted = runRoundTrip({
      interruptDownload: true,
      loseConfirmation: true,
      loseReply: true
    });
    const uninterrupted = runRoundTrip({
      interruptDownload: false,
      loseConfirmation: false,
      loseReply: false
    });
    expect(interrupted).toStrictEqual(uninterrupted);
  });
});

describe('sync session guards', () => {
  const session = () =>
    initialSession({
      nowMs: NOW,
      overdueAfterMs: OVERDUE_AFTER,
      attachment: { size: PHOTO.length, confirmed: 0, limit: 5 }
    });

  it('refuses to send a queued edit after reassignment, and keeps it', () => {
    const edit: PendingEdit = {
      deviceId: 'device-a',
      operationId: 'op-9',
      payloadDigest: 'sha256:dddd'
    };
    let device = drive(session(), { type: 'queueEdit', edit }).state;
    device = drive(device, { type: 'assignment', assignment: 'reassigned' }).state;
    const refused = drive(device, { type: 'dispatchPending' });
    expect(refused.outcome).toStrictEqual({
      kind: 'edit',
      edit: { kind: 'refused', reason: 'reassigned' }
    });
    expect(refused.state.pending).toStrictEqual(edit);
  });

  it('reports a missing reply, a rejected reply and a stale reply as kept', () => {
    const edit: PendingEdit = {
      deviceId: 'device-a',
      operationId: 'op-1',
      payloadDigest: 'sha256:aaaa'
    };
    const device = drive(session(), { type: 'queueEdit', edit }).state;
    expect(drive(device, { type: 'pushReply', reply: null }).outcome).toStrictEqual({
      kind: 'edit',
      edit: { kind: 'kept', reason: 'no-reply' }
    });
    expect(
      drive(device, { type: 'pushReply', reply: { ...edit, outcome: 'rejected' } }).outcome
    ).toStrictEqual({
      kind: 'edit',
      edit: { kind: 'kept', reason: 'rejected-reply' }
    });
    expect(
      drive(device, {
        type: 'pushReply',
        reply: { ...edit, operationId: 'op-0', outcome: 'accepted' }
      }).outcome
    ).toStrictEqual({ kind: 'edit', edit: { kind: 'kept', reason: 'stale-reply' } });
  });

  it('refuses a confirmation that would move the attachment backwards or past its end', () => {
    const device = drive(session(), { type: 'confirmAttachment', confirmed: 5 }).state;
    const backwards = drive(device, { type: 'confirmAttachment', confirmed: 4 });
    expect(backwards.outcome).toStrictEqual({
      kind: 'attachment',
      plan: { kind: 'send', start: 5, endExclusive: 10 },
      confirmed: 5
    });
    const past = drive(device, { type: 'confirmAttachment', confirmed: PHOTO.length + 1 }).outcome;
    if (past.kind !== 'attachment') throw new Error('expected an attachment outcome');
    expect(past.plan).toStrictEqual({ kind: 'send', start: 5, endExclusive: 10 });
    expect(past.confirmed).toBe(5);
    const fractional = drive(device, { type: 'confirmAttachment', confirmed: 5.5 }).outcome;
    if (fractional.kind !== 'attachment') throw new Error('expected an attachment outcome');
    expect(fractional.plan).toStrictEqual({ kind: 'send', start: 5, endExclusive: 10 });
    expect(fractional.confirmed).toBe(5);
  });

  it('reports health as a category and never exposes row content', () => {
    let device = session();
    expect(drive(device, { type: 'tick', nowMs: NOW }).outcome).toStrictEqual({
      kind: 'health',
      health: 'never'
    });
    device = drive(device, { type: 'tick', nowMs: NOW }).state;
    device = drive(device, {
      type: 'mergeField',
      field: 'note',
      base: 'Call customer',
      local: 'Called, left voicemail',
      office: 'Call customer'
    }).state;
    device = drive(device, {
      type: 'commitPage',
      attempt: { from: null, next: 'page-1', complete: true, committed: true },
      nowMs: NOW
    }).state;

    const current = drive(device, { type: 'tick', nowMs: NOW + 1 }).outcome;
    expect(current).toStrictEqual({ kind: 'health', health: 'current' });
    expect(Object.keys(current)).toStrictEqual(['kind', 'health']);
    expect(JSON.stringify(current)).not.toContain('Called');

    const overdue = drive(device, { type: 'tick', nowMs: NOW + OVERDUE_AFTER }).outcome;
    expect(overdue).toStrictEqual({ kind: 'health', health: 'overdue' });

    device = drive(device, { type: 'tick', nowMs: NOW + OVERDUE_AFTER }).state;
    const failed = drive(device, {
      type: 'commitPage',
      attempt: { from: 'page-1', next: 'page-2', complete: true, committed: false },
      nowMs: NOW + OVERDUE_AFTER
    });
    expect(failed.outcome).toStrictEqual({
      kind: 'checkpoint',
      result: { kind: 'hold', cursor: 'page-1' }
    });
    const afterFailure = drive(failed.state, { type: 'tick', nowMs: NOW + OVERDUE_AFTER + 1 });
    expect(afterFailure.outcome).toStrictEqual({ kind: 'health', health: 'failed' });

    const recovered = drive(afterFailure.state, {
      type: 'commitPage',
      attempt: { from: 'page-1', next: 'page-2', complete: true, committed: true },
      nowMs: NOW + OVERDUE_AFTER + 1
    });
    expect(recovered.outcome).toStrictEqual({
      kind: 'checkpoint',
      result: { kind: 'advance', cursor: 'page-2' }
    });
    expect(
      drive(recovered.state, { type: 'tick', nowMs: NOW + OVERDUE_AFTER + 2 }).outcome
    ).toStrictEqual({
      kind: 'health',
      health: 'current'
    });
  });

  it('keeps a record it created when it pulls the assigned work again', () => {
    // The child inspection was created offline. A later pull must add to what the device
    // holds, never drop it: nothing in the reducer deletes a record.
    let device = drive(session(), { type: 'pullAssigned', ids: ['work-1', 'work-2'] }).state;
    device = drive(device, { type: 'localRecord', id: 'child-17' }).state;
    const pulled = drive(device, { type: 'pullAssigned', ids: ['work-1', 'work-2'] });
    expect(pulled.outcome).toStrictEqual({
      kind: 'records',
      ids: ['work-1', 'work-2', 'child-17']
    });
    expect(pulled.state.localIds).toStrictEqual(['work-1', 'work-2', 'child-17']);
  });

  it('reports a record the office deleted only in the snapshot run that saw the deletion', () => {
    let device = drive(session(), { type: 'pullAssigned', ids: ['r1', 'r2'] }).state;
    device = drive(device, { type: 'snapshotPage', ids: ['r1', 'r2'], complete: true }).state;
    // A new download starts from nothing, so what the earlier snapshot listed cannot hide a
    // record the office has since removed.
    const started = drive(device, { type: 'snapshotStart' });
    expect(started.outcome).toStrictEqual({
      kind: 'snapshot',
      diff: { added: [], absent: [], uncertain: ['r1', 'r2'] }
    });
    const afterDeletion = drive(started.state, {
      type: 'snapshotPage',
      ids: ['r1'],
      complete: true
    });
    expect(afterDeletion.outcome).toStrictEqual({
      kind: 'snapshot',
      diff: { added: [], absent: ['r2'], uncertain: [] }
    });
  });

  it('does not re-arm a failure when an old failed attempt is redelivered after a recovery', () => {
    let device = drive(session(), {
      type: 'commitPage',
      attempt: { from: null, next: 'page-1', complete: true, committed: false },
      nowMs: NOW
    }).state;
    expect(drive(device, { type: 'tick', nowMs: NOW + 100 }).outcome).toStrictEqual({
      kind: 'health',
      health: 'failed'
    });
    // The retry commits and the device recovers.
    device = drive(device, {
      type: 'commitPage',
      attempt: { from: null, next: 'page-1', complete: true, committed: true },
      nowMs: NOW + 100
    }).state;
    expect(drive(device, { type: 'tick', nowMs: NOW + 101 }).outcome).toStrictEqual({
      kind: 'health',
      health: 'current'
    });
    // The transport redelivers the old failure; it starts behind the cursor, so it says
    // nothing about this device and must not stamp a new failure.
    const redelivered = drive(device, {
      type: 'commitPage',
      attempt: { from: null, next: 'page-1', complete: true, committed: false },
      nowMs: NOW + 200
    });
    expect(redelivered.outcome).toStrictEqual({
      kind: 'checkpoint',
      result: { kind: 'hold', cursor: 'page-1' }
    });
    expect(redelivered.state.lastFailureMs).toBe(NOW);
    expect(drive(redelivered.state, { type: 'tick', nowMs: NOW + 201 }).outcome).toStrictEqual({
      kind: 'health',
      health: 'current'
    });
  });

  it('never moves a failure stamp backwards when the same cursor fails twice', () => {
    const first = drive(session(), {
      type: 'commitPage',
      attempt: { from: null, next: 'page-1', complete: true, committed: false },
      nowMs: NOW + 1000
    });
    expect(first.state.lastFailureMs).toBe(NOW + 1000);
    // The clock stepped back and the same cursor failed again: the stamp must not regress,
    // or a later success would leave the device reporting itself current while it is behind.
    const backwards = drive(first.state, {
      type: 'commitPage',
      attempt: { from: null, next: 'page-1', complete: true, committed: false },
      nowMs: NOW + 500
    });
    expect(backwards.outcome).toStrictEqual({
      kind: 'checkpoint',
      result: { kind: 'hold', cursor: null }
    });
    expect(backwards.state.lastFailureMs).toBe(NOW + 1000);
    // A failure that is genuinely later does move it forward.
    const forwards = drive(backwards.state, {
      type: 'commitPage',
      attempt: { from: null, next: 'page-1', complete: true, committed: false },
      nowMs: NOW + 2000
    });
    expect(forwards.state.lastFailureMs).toBe(NOW + 2000);
  });

  it('stamps a commit with the time in the event, and ignores an unsafe time', () => {
    let device = drive(session(), { type: 'tick', nowMs: NOW }).state;
    const advanced = drive(device, {
      type: 'commitPage',
      attempt: { from: null, next: 'page-1', complete: true, committed: true },
      nowMs: NOW + 50
    });
    expect(advanced.state.lastSuccessMs).toBe(NOW + 50);
    // An unsafe time stamps nothing, and the state stays JSON-safe.
    const unsafe = drive(advanced.state, {
      type: 'commitPage',
      attempt: { from: 'page-1', next: 'page-2', complete: true, committed: true },
      nowMs: Number.NaN
    });
    expect(unsafe.outcome).toStrictEqual({
      kind: 'checkpoint',
      result: { kind: 'advance', cursor: 'page-2' }
    });
    expect(unsafe.state.lastSuccessMs).toBe(NOW + 50);
    expect(JSON.parse(JSON.stringify(unsafe.state))).toStrictEqual(unsafe.state);
    device = unsafe.state;
    expect(device.cursor).toBe('page-2');
  });

  it('does not stamp a failure for a download that was interrupted before it committed', () => {
    const held = drive(session(), {
      type: 'commitPage',
      attempt: { from: null, next: 'page-1', complete: false, committed: true },
      nowMs: NOW
    });
    expect(held.outcome).toStrictEqual({
      kind: 'checkpoint',
      result: { kind: 'hold', cursor: null }
    });
    expect(held.state.lastSuccessMs).toBeNull();
    expect(held.state.lastFailureMs).toBeNull();
    expect(drive(held.state, { type: 'tick', nowMs: NOW + 1 }).outcome).toStrictEqual({
      kind: 'health',
      health: 'never'
    });
  });

  it('never moves a success stamp backwards either', () => {
    const first = drive(session(), {
      type: 'commitPage',
      attempt: { from: null, next: 'page-1', complete: true, committed: true },
      nowMs: NOW + 1000
    });
    expect(first.state.lastSuccessMs).toBe(NOW + 1000);
    const backwards = drive(first.state, {
      type: 'commitPage',
      attempt: { from: 'page-1', next: 'page-2', complete: true, committed: true },
      nowMs: NOW + 500
    });
    expect(backwards.outcome).toStrictEqual({
      kind: 'checkpoint',
      result: { kind: 'advance', cursor: 'page-2' }
    });
    expect(backwards.state.lastSuccessMs).toBe(NOW + 1000);
    const forwards = drive(backwards.state, {
      type: 'commitPage',
      attempt: { from: 'page-2', next: 'page-3', complete: true, committed: true },
      nowMs: NOW + 2000
    });
    expect(forwards.state.lastSuccessMs).toBe(NOW + 2000);
  });

  it('ignores an unsafe clock and keeps the state JSON-safe', () => {
    const device = drive(session(), { type: 'tick', nowMs: NOW }).state;
    const unsafe = drive(device, { type: 'tick', nowMs: Number.NaN });
    expect(unsafe.outcome).toStrictEqual({ kind: 'health', health: 'invalid' });
    expect(unsafe.state.nowMs).toBe(NOW);
    expect(JSON.parse(JSON.stringify(unsafe.state))).toStrictEqual(unsafe.state);
  });

  it('says so when there is nothing pending to send or to clear', () => {
    const device = session();
    expect(drive(device, { type: 'dispatchPending' }).outcome).toStrictEqual({
      kind: 'edit',
      edit: { kind: 'refused', reason: 'nothing-pending' }
    });
    expect(drive(device, { type: 'pushReply', reply: null }).outcome).toStrictEqual({
      kind: 'edit',
      edit: { kind: 'kept', reason: 'nothing-pending' }
    });
  });

  it('accumulates parent mappings across messages', () => {
    const first = drive(session(), {
      type: 'parentMappings',
      entries: [
        { sourceId: 'device-a', table: 'Inspection', localId: '17', officeId: 'office-900' }
      ]
    });
    // The same entry again adds nothing.
    const repeated = drive(first.state, {
      type: 'parentMappings',
      entries: [
        { sourceId: 'device-a', table: 'Inspection', localId: '17', officeId: 'office-900' }
      ]
    });
    expect(repeated.outcome).toStrictEqual({
      kind: 'mappings',
      entries: [
        { sourceId: 'device-a', table: 'Inspection', localId: '17', officeId: 'office-900' }
      ]
    });
    const second = drive(repeated.state, {
      type: 'parentMappings',
      entries: [
        { sourceId: 'device-a', table: 'Inspection', localId: '18', officeId: 'office-901' }
      ]
    });
    expect(second.outcome).toStrictEqual({
      kind: 'mappings',
      entries: [
        { sourceId: 'device-a', table: 'Inspection', localId: '17', officeId: 'office-900' },
        { sourceId: 'device-a', table: 'Inspection', localId: '18', officeId: 'office-901' }
      ]
    });
    // The earlier mapping still resolves.
    const resolved = drive(second.state, {
      type: 'resolveParent',
      reference: { sourceId: 'device-a', table: 'Inspection', localId: '17' }
    }).outcome;
    if (resolved.kind !== 'parent') throw new Error('expected a parent outcome');
    expect(resolved.result).toStrictEqual({ kind: 'resolved', officeId: 'office-900' });
    // A second mapping for the same child makes it ambiguous rather than replacing the first.
    const competing = drive(second.state, {
      type: 'parentMappings',
      entries: [
        { sourceId: 'device-a', table: 'Inspection', localId: '17', officeId: 'office-999' }
      ]
    }).state;
    const held = drive(competing, {
      type: 'resolveParent',
      reference: { sourceId: 'device-a', table: 'Inspection', localId: '17' }
    }).outcome;
    if (held.kind !== 'parent') throw new Error('expected a parent outcome');
    expect(held.result).toStrictEqual({ kind: 'ambiguous' });
  });

  it('is pure: it mutates nothing, and the same events give the same result', () => {
    const start = session();
    const before = JSON.stringify(start);
    const events: SyncEvent[] = [
      { type: 'pullAssigned', ids: ['work-1', 'work-2'] },
      { type: 'snapshotPage', ids: ['work-1'], complete: false },
      {
        type: 'parentMappings',
        entries: [
          { sourceId: 'device-a', table: 'Inspection', localId: '17', officeId: 'office-900' }
        ]
      },
      {
        type: 'commitPage',
        attempt: { from: null, next: 'page-1', complete: true, committed: true },
        nowMs: NOW
      }
    ];
    const first = events.reduce((state, event) => drive(state, event).state, start);
    const second = events.reduce((state, event) => drive(state, event).state, start);
    expect(JSON.stringify(start)).toBe(before);
    expect(second).toStrictEqual(first);
  });

  it('survives a restart from JSON without losing anything', () => {
    const device = drive(session(), { type: 'pullAssigned', ids: ['work-1', 'work-2'] }).state;
    expect(storage.read(storage.write(device))).toStrictEqual(device);
    expect(JSON.parse(JSON.stringify(device))).toStrictEqual(device);
  });

  it('is simulated atomicity, not a database guarantee', () => {
    // The reducer applies one event at a time, in memory, with no concurrency, no partial
    // writes and no crash recovery: the office fixture applies an operation in one step
    // because nothing can interleave here. A real database would have to earn that with its
    // own transactions, locks and durability; these tests prove the rules, not that.
    const device = session();
    const one = drive(device, {
      type: 'commitPage',
      attempt: { from: null, next: 'page-1', complete: true, committed: true },
      nowMs: NOW
    });
    const two = drive(device, {
      type: 'commitPage',
      attempt: { from: null, next: 'page-1', complete: true, committed: true },
      nowMs: NOW
    });
    expect(one).toStrictEqual(two);
  });
});
