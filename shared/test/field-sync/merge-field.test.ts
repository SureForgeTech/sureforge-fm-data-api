import { describe, expect, it } from 'vitest';
import { mergeField } from '../../src/field-sync/merge-field';

// Synthetic fixtures only: no real record, name or date from any deployment.
const A = '2026-01-05';
const B = '2026-02-09';
const C = '2026-03-17';

describe('mergeField', () => {
  it('keeps the local edit when the office never left the base (A/B/A → B)', () => {
    expect(mergeField(A, B, A)).toStrictEqual({ kind: 'merged', value: B });
  });

  it('keeps the office edit when the local side still holds the base (A/A/C → C)', () => {
    expect(mergeField(A, A, C)).toStrictEqual({ kind: 'merged', value: C });
  });

  it('keeps the value both sides reached (A/B/B → B)', () => {
    expect(mergeField(A, B, B)).toStrictEqual({ kind: 'merged', value: B });
  });

  it('reports a conflict and keeps every original value when the edits differ (A/B/C)', () => {
    const values = Object.freeze({ base: A, local: B, office: C });
    expect(mergeField(values.base, values.local, values.office)).toStrictEqual({
      kind: 'conflict',
      ...values
    });
  });

  it('leaves a field alone when neither side edited it', () => {
    expect(mergeField(A, A, A)).toStrictEqual({ kind: 'merged', value: A });
    expect(mergeField(42, 42, 42)).toStrictEqual({ kind: 'merged', value: 42 });
    expect(mergeField(true, true, true)).toStrictEqual({ kind: 'merged', value: true });
    expect(mergeField(null, null, null)).toStrictEqual({ kind: 'merged', value: null });
  });

  it('keeps null and empty text apart', () => {
    // The local side typed something into a field the base left empty.
    expect(mergeField(null, '', null)).toStrictEqual({ kind: 'merged', value: '' });
    // The local side cleared a field that held empty text; that is an edit, not the base.
    expect(mergeField('', null, '')).toStrictEqual({ kind: 'merged', value: null });
    // Different values on both sides: nothing may be collapsed to null or ''.
    expect(mergeField(null, '', 'Called')).toStrictEqual({
      kind: 'conflict',
      base: null,
      local: '',
      office: 'Called'
    });
  });

  it('keeps zero and false apart', () => {
    expect(mergeField(0, false, 0)).toStrictEqual({ kind: 'merged', value: false });
    expect(mergeField(false, 0, false)).toStrictEqual({ kind: 'merged', value: 0 });
    expect(mergeField(0, false, '')).toStrictEqual({
      kind: 'conflict',
      base: 0,
      local: false,
      office: ''
    });
  });

  it('does not convert between text and number', () => {
    // The local side stored text where the base held a number; the office never touched it.
    expect(mergeField(1, '1', 1)).toStrictEqual({ kind: 'merged', value: '1' });
    expect(mergeField('1', 1, '1')).toStrictEqual({ kind: 'merged', value: 1 });
  });

  it('treats significant spaces as a difference and returns them untouched', () => {
    expect(mergeField('Ada Lovelace', ' Ada Lovelace', 'Ada Lovelace')).toStrictEqual({
      kind: 'merged',
      value: ' Ada Lovelace'
    });
    expect(mergeField('a b', 'a  b', 'a b')).toStrictEqual({ kind: 'merged', value: 'a  b' });
    expect(mergeField('note', 'note ', ' note')).toStrictEqual({
      kind: 'conflict',
      base: 'note',
      local: 'note ',
      office: ' note'
    });
  });

  it('lets an office due-date change and an offline note change both survive', () => {
    // The office moved the due date while the local side was offline; the local side wrote a
    // note the office never saw. Neither edit may be dropped by the other.
    const dueDate = mergeField(A, A, B);
    const note = mergeField(null, 'Called, left voicemail', null);
    expect(dueDate).toStrictEqual({ kind: 'merged', value: B });
    expect(note).toStrictEqual({ kind: 'merged', value: 'Called, left voicemail' });
  });
});
