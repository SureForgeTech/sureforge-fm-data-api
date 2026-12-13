/**
 * One field value exactly as it is stored: text, a finite number, true/false, or empty.
 *
 * The types are distinct on purpose. An empty field is `null`, not `''`; a numeric zero is not
 * `false`; and text keeps its whitespace.
 */
export type FieldValue = string | number | boolean | null;

/** A value both sides can keep, or the two edits that cannot be merged without losing one. */
export type MergeFieldResult =
  | { kind: 'merged'; value: FieldValue }
  | { kind: 'conflict'; base: FieldValue; local: FieldValue; office: FieldValue };

/**
 * Merge one field value from a known common base and two edits of it.
 *
 * Values are compared with strict equality and returned exactly as they came in: no trimming,
 * no text/number conversion, no clock and no I/O. Two sides that agree win outright; a side
 * that still holds the base yields to the side that changed it; and when both sides changed
 * the field differently, the result keeps all three values so the person resolving it can see
 * what was lost either way.
 */
export function mergeField(
  base: FieldValue,
  local: FieldValue,
  office: FieldValue
): MergeFieldResult {
  // Both sides hold the same value, changed or not.
  if (local === office) return { kind: 'merged', value: local };
  // Only the office changed the field.
  if (local === base) return { kind: 'merged', value: office };
  // Only the local side changed the field.
  if (office === base) return { kind: 'merged', value: local };
  // Both changed it, and differently: nothing may be dropped silently.
  return { kind: 'conflict', base, local, office };
}
