import { describe, expect, it } from 'vitest';
import { compareSnapshot } from '../../src/field-sync/snapshot-diff';

// Synthetic identifiers only: no real record from any deployment.
describe('compareSnapshot', () => {
  it('reports identifiers the snapshot has and the device lacks as added', () => {
    expect(compareSnapshot(['r1'], ['r1', 'r2'], true)).toStrictEqual({
      added: ['r2'],
      absent: [],
      uncertain: []
    });
  });

  it('keeps device-only identifiers uncertain while the download is incomplete', () => {
    expect(compareSnapshot(['r1', 'r2'], ['r1'], false)).toStrictEqual({
      added: [],
      absent: [],
      uncertain: ['r2']
    });
  });

  it('reports device-only identifiers absent once the snapshot is complete', () => {
    expect(compareSnapshot(['r1', 'r2'], ['r1'], true)).toStrictEqual({
      added: [],
      absent: ['r2'],
      uncertain: []
    });
  });

  it('reports nothing for identifiers both sides hold', () => {
    expect(compareSnapshot(['r1', 'r2'], ['r2', 'r1'], true)).toStrictEqual({
      added: [],
      absent: [],
      uncertain: []
    });
  });

  it('collapses duplicate pages and returns every list sorted', () => {
    const local = ['r3', 'r1', 'r3', 'r2'];
    const incoming = ['r2', 'r4', 'r2', 'r1', 'r4'];
    expect(compareSnapshot(local, incoming, true)).toStrictEqual({
      added: ['r4'],
      absent: ['r3'],
      uncertain: []
    });
    // The inputs are only read.
    expect(local).toStrictEqual(['r3', 'r1', 'r3', 'r2']);
    expect(incoming).toStrictEqual(['r2', 'r4', 'r2', 'r1', 'r4']);
  });

  it('never calls a record absent while a page is still missing', () => {
    // An interrupted download that happened to deliver every identifier it has so far: the
    // device-only identifier must stay uncertain, because the missing page may still carry it.
    expect(compareSnapshot(['r1', 'r2', 'r3'], ['r1', 'r2'], false)).toStrictEqual({
      added: [],
      absent: [],
      uncertain: ['r3']
    });
  });

  it('never reports one identifier in two lists', () => {
    const diff = compareSnapshot(['r1', 'r2'], ['r2', 'r3'], true);
    const all = [...diff.added, ...diff.absent, ...diff.uncertain];
    expect(new Set(all).size).toBe(all.length);
    expect(diff).toStrictEqual({ added: ['r3'], absent: ['r1'], uncertain: [] });
  });

  it('handles an empty side', () => {
    expect(compareSnapshot([], ['r2', 'r1'], true)).toStrictEqual({
      added: ['r1', 'r2'],
      absent: [],
      uncertain: []
    });
    expect(compareSnapshot(['r2', 'r1'], [], false)).toStrictEqual({
      added: [],
      absent: [],
      uncertain: ['r1', 'r2']
    });
    expect(compareSnapshot([], [], true)).toStrictEqual({ added: [], absent: [], uncertain: [] });
  });

  it('keeps case significant and accepts frozen inputs', () => {
    const local = Object.freeze(['a', 'b', 'c']);
    const incoming = Object.freeze(['A', 'b', 'd']);
    expect(compareSnapshot(local, incoming, false)).toStrictEqual({
      added: ['A', 'd'],
      absent: [],
      uncertain: ['a', 'c']
    });
    expect(compareSnapshot(local, incoming, true)).toStrictEqual({
      added: ['A', 'd'],
      absent: ['a', 'c'],
      uncertain: []
    });
  });
});
