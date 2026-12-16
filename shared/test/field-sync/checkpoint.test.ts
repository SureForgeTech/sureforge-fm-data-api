import { describe, expect, it } from 'vitest';
import { advanceCheckpoint } from '../../src/field-sync/checkpoint';

const attempt = (overrides: Partial<Parameters<typeof advanceCheckpoint>[1]> = {}) => ({
  from: 'c1',
  next: 'c2',
  complete: true,
  committed: true,
  ...overrides
});

describe('advanceCheckpoint', () => {
  it('advances when the attempt starts at the cursor, names a new one, and both flags hold', () => {
    expect(advanceCheckpoint('c1', attempt())).toStrictEqual({ kind: 'advance', cursor: 'c2' });
  });

  it('holds when the attempt starts anywhere but the current cursor', () => {
    // Out-of-order delivery: an attempt built against an older or a newer cursor.
    expect(advanceCheckpoint('c2', attempt({ from: 'c1' }))).toStrictEqual({
      kind: 'hold',
      cursor: 'c2'
    });
    expect(advanceCheckpoint('c1', attempt({ from: 'c3' }))).toStrictEqual({
      kind: 'hold',
      cursor: 'c1'
    });
  });

  it('holds for an empty or unchanged next cursor', () => {
    expect(advanceCheckpoint('c1', attempt({ next: '' }))).toStrictEqual({
      kind: 'hold',
      cursor: 'c1'
    });
    expect(advanceCheckpoint('c1', attempt({ next: 'c1' }))).toStrictEqual({
      kind: 'hold',
      cursor: 'c1'
    });
  });

  it('holds when the download was interrupted', () => {
    expect(advanceCheckpoint('c1', attempt({ complete: false }))).toStrictEqual({
      kind: 'hold',
      cursor: 'c1'
    });
  });

  it('holds when the commit failed', () => {
    expect(advanceCheckpoint('c1', attempt({ committed: false }))).toStrictEqual({
      kind: 'hold',
      cursor: 'c1'
    });
  });

  it('holds when both flags are missing', () => {
    expect(advanceCheckpoint('c1', attempt({ complete: false, committed: false }))).toStrictEqual({
      kind: 'hold',
      cursor: 'c1'
    });
  });

  it('advances from the null cursor a device starts at', () => {
    expect(advanceCheckpoint(null, attempt({ from: null, next: 'c1' }))).toStrictEqual({
      kind: 'advance',
      cursor: 'c1'
    });
  });

  it('holds at the null cursor for anything that does not start there', () => {
    expect(advanceCheckpoint(null, attempt({ from: 'c1' }))).toStrictEqual({
      kind: 'hold',
      cursor: null
    });
    expect(
      advanceCheckpoint(null, attempt({ from: null, next: '', complete: true, committed: true }))
    ).toStrictEqual({ kind: 'hold', cursor: null });
  });

  it('keeps holding across retries of an attempt that failed its commit', () => {
    const failed = attempt({ committed: false });
    expect(advanceCheckpoint('c1', failed)).toStrictEqual({ kind: 'hold', cursor: 'c1' });
    expect(advanceCheckpoint('c1', failed)).toStrictEqual({ kind: 'hold', cursor: 'c1' });
    // The retry that does commit moves it on.
    expect(advanceCheckpoint('c1', attempt())).toStrictEqual({ kind: 'advance', cursor: 'c2' });
  });

  it('holds a retry of an attempt the checkpoint already applied', () => {
    expect(advanceCheckpoint('c1', attempt())).toStrictEqual({ kind: 'advance', cursor: 'c2' });
    // The same attempt delivered again now starts behind the cursor.
    expect(advanceCheckpoint('c2', attempt())).toStrictEqual({ kind: 'hold', cursor: 'c2' });
  });

  it('compares and returns opaque cursors without trimming them', () => {
    const page = Object.freeze(attempt({ from: ' cursor one ', next: ' cursor two ' }));
    expect(advanceCheckpoint('cursor one', page)).toStrictEqual({
      kind: 'hold',
      cursor: 'cursor one'
    });
    expect(advanceCheckpoint(' cursor one ', page)).toStrictEqual({
      kind: 'advance',
      cursor: ' cursor two '
    });
  });
});
