// Executable specification for #754. One synthetic work order and one pending
// edit per device. This models a transaction boundary, not FileMaker durability.
import { describe, expect, it } from 'vitest';

type Edit = { id: string; base: number; note: string };
type Device = 'north' | 'south';
type Office = {
  assigned: Device[];
  revoked: Device[];
  version: number;
  note: string | null; // null models a retained deletion marker
  receipts: readonly { device: Device; edit: Edit; version: number }[];
};

function initial(): Office {
  return { assigned: ['north', 'south'], revoked: [], version: 1, note: 'Inspect', receipts: [] };
}

// The device identity comes from the authenticated connection, outside the edit.
// Return a new snapshot so a lost response can be simulated after the commit.
function deliver(office: Office, device: Device, edit: Edit) {
  if (office.revoked.includes(device) || !office.assigned.includes(device)) {
    return { office, reply: { status: 'denied' } } as const;
  }
  const prior = office.receipts.find((r) => r.device === device && r.edit.id === edit.id);
  if (prior) {
    const same = prior.edit.base === edit.base && prior.edit.note === edit.note;
    return {
      office,
      reply: same ? { status: 'accepted', version: prior.version } : { status: 'id reused' }
    } as const;
  }
  if (office.note === null) return { office, reply: { status: 'deleted' } } as const;
  if (office.version !== edit.base) {
    return {
      office,
      reply: { status: 'conflict', current: office.note, version: office.version }
    } as const;
  }
  const version = office.version + 1;
  const receipt = { device, edit: { ...edit }, version };
  return {
    office: { ...office, version, note: edit.note, receipts: [...office.receipts, receipt] },
    reply: { status: 'accepted', version }
  } as const;
}

function reconnect(office: Office, device: Device, pending: Edit, loseReply = false) {
  const result = deliver(office, device, pending);
  const reply = loseReply ? undefined : result.reply;
  return {
    office: result.office,
    reply,
    pending: reply?.status === 'accepted' ? undefined : pending
  };
}

describe('offline work order protocol model', () => {
  const edit = { id: 'op-1', base: 1, note: 'Inspected' };

  it('replays a lost acknowledgement after restart without overwriting a later edit', () => {
    const first = reconnect(initial(), 'north', edit, true);
    expect(first.pending).toEqual(edit);
    expect(first.office.note).toBe(edit.note);
    const second = reconnect(first.office, 'south', { ...edit, base: 2, note: 'Repaired' });
    expect(second.reply).toEqual({ status: 'accepted', version: 3 });
    const restarted = JSON.parse(
      JSON.stringify({ office: second.office, pending: first.pending })
    ) as { office: Office; pending: Edit };
    const retry = reconnect(restarted.office, 'north', restarted.pending);
    expect(retry.reply).toEqual({ status: 'accepted', version: 2 });
    expect(retry.pending).toBeUndefined();
    expect(retry.office).toEqual(second.office);
    expect(retry.office.receipts).toHaveLength(2);
  });

  it('preserves both edits when two offline devices started at the same version', () => {
    const first = reconnect(initial(), 'north', edit);
    const other = { ...edit, note: 'Needs parts' };
    const second = reconnect(structuredClone(first.office), 'south', { ...other });
    expect(second.reply).toEqual({ status: 'conflict', current: edit.note, version: 2 });
    expect(second.pending).toEqual(other);
    expect(second.office).toEqual(first.office);
  });

  it('does not resurrect a deleted order', () => {
    const deleted = { ...initial(), note: null, version: 2 };
    expect(reconnect(structuredClone(deleted), 'north', { ...edit })).toEqual({
      office: deleted,
      pending: edit,
      reply: { status: 'deleted' }
    });
  });

  it.each([{ note: 'Changed' }, { base: 2 }])('rejects changed reuse of an ID %o', (patch) => {
    const first = reconnect(initial(), 'north', edit, true);
    const changed = { ...edit, ...patch };
    expect(reconnect(structuredClone(first.office), 'north', { ...changed })).toEqual({
      office: first.office,
      pending: changed,
      reply: { status: 'id reused' }
    });
  });

  it.each(['revoked', 'reassigned'])(
    'checks access before a new write or a receipt lookup when %s',
    (reason) => {
      const { office } = reconnect(initial(), 'north', edit, true);
      if (reason === 'revoked') office.revoked.push('north');
      else office.assigned.splice(0, 1);
      const before = structuredClone(office);
      for (const pending of [edit, { ...edit, id: 'op-2', base: 2 }]) {
        expect(reconnect(office, 'north', { ...pending })).toEqual({
          office: before,
          reply: { status: 'denied' },
          pending
        });
      }
    }
  );
});
