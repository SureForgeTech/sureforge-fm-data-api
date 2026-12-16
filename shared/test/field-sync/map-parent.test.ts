import { describe, expect, it } from 'vitest';
import { resolveParent, type ParentMappingEntry } from '../../src/field-sync/map-parent';

// Synthetic identifiers only: no real device, table or record from any deployment.
const reference = { sourceId: 'device-a', table: 'Inspection', localId: '17' };

const entry = (overrides: Partial<ParentMappingEntry> = {}): ParentMappingEntry => ({
  sourceId: 'device-a',
  table: 'Inspection',
  localId: '17',
  officeId: 'office-900',
  ...overrides
});

describe('resolveParent', () => {
  it('resolves when exactly one office identifier matches', () => {
    expect(resolveParent([entry()], reference)).toStrictEqual({
      kind: 'resolved',
      officeId: 'office-900'
    });
  });

  it('is pending when nothing matches', () => {
    expect(resolveParent([], reference)).toStrictEqual({ kind: 'pending' });
  });

  it('is pending when the table is missing from the mappings', () => {
    const mappings = [entry({ table: 'Order' })];
    expect(resolveParent(mappings, reference)).toStrictEqual({ kind: 'pending' });
  });

  it('is ambiguous when competing mappings name different office identifiers', () => {
    const mappings = [entry({ officeId: 'office-900' }), entry({ officeId: 'office-901' })];
    expect(resolveParent(mappings, reference)).toStrictEqual({ kind: 'ambiguous' });
  });

  it('still resolves when the same mapping arrives twice', () => {
    const mappings = [entry(), entry({ officeId: 'office-900' })];
    expect(resolveParent(mappings, reference)).toStrictEqual({
      kind: 'resolved',
      officeId: 'office-900'
    });
  });

  it('lets two devices that both created serial 17 keep their own parents', () => {
    // Each device numbered its own child 17; the mappings are told apart by the source.
    const mappings = [
      entry({ sourceId: 'device-a', officeId: 'office-900' }),
      entry({ sourceId: 'device-b', officeId: 'office-950' })
    ];
    expect(resolveParent(mappings, reference)).toStrictEqual({
      kind: 'resolved',
      officeId: 'office-900'
    });
    expect(
      resolveParent(mappings, { sourceId: 'device-b', table: 'Inspection', localId: '17' })
    ).toStrictEqual({ kind: 'resolved', officeId: 'office-950' });
  });

  it('keeps leading zeroes significant', () => {
    const mappings = [entry({ localId: '017' })];
    expect(resolveParent(mappings, reference)).toStrictEqual({ kind: 'pending' });
    expect(resolveParent(mappings, { ...reference, localId: '017' })).toStrictEqual({
      kind: 'resolved',
      officeId: 'office-900'
    });
  });

  it('does not let a delimiter inside one part collide with another part', () => {
    const mappings = [entry({ sourceId: 'a|b', table: 'c', localId: 'd' })];
    expect(resolveParent(mappings, { sourceId: 'a', table: 'b|c', localId: 'd' })).toStrictEqual({
      kind: 'pending'
    });
    expect(resolveParent(mappings, { sourceId: 'a|b', table: 'c', localId: 'd' })).toStrictEqual({
      kind: 'resolved',
      officeId: 'office-900'
    });
  });

  it('compares every part exactly, including case and spaces', () => {
    const mappings = [entry()];
    expect(resolveParent(mappings, { ...reference, sourceId: 'Device-a' })).toStrictEqual({
      kind: 'pending'
    });
    expect(resolveParent(mappings, { ...reference, table: 'Inspection ' })).toStrictEqual({
      kind: 'pending'
    });
    expect(resolveParent(mappings, { ...reference, localId: '17 ' })).toStrictEqual({
      kind: 'pending'
    });
  });

  it('only reads the entries it is given', () => {
    const mappings = [entry(), entry({ officeId: 'office-901' })];
    const before = JSON.stringify(mappings);
    resolveParent(mappings, reference);
    expect(JSON.stringify(mappings)).toBe(before);
  });

  it('resolves the same targets in either order', () => {
    const other = { ...reference, sourceId: 'device-b' };
    const mappings = Object.freeze([
      Object.freeze(entry()),
      Object.freeze(entry({ sourceId: other.sourceId, officeId: 'office-950' })),
      Object.freeze(entry({ sourceId: other.sourceId, officeId: 'office-951' }))
    ]);
    const reversed = [...mappings].reverse();
    for (const ordered of [mappings, reversed]) {
      expect(resolveParent(ordered, reference)).toStrictEqual({
        kind: 'resolved',
        officeId: 'office-900'
      });
      expect(resolveParent(ordered, other)).toStrictEqual({ kind: 'ambiguous' });
    }
  });
});
