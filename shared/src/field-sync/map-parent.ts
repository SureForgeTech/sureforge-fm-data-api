/** One mapping the office sent: a source's local identifier and the office identifier it means. */
export interface ParentMappingEntry {
  sourceId: string;
  table: string;
  localId: string;
  officeId: string;
}

/** The identifier a device wants to resolve: its source, the table, and the local identifier. */
export interface ParentReference {
  sourceId: string;
  table: string;
  localId: string;
}

export type ParentResolution =
  | { kind: 'resolved'; officeId: string }
  | { kind: 'pending' }
  | { kind: 'ambiguous' };

/**
 * Resolve a local identifier to the office identifier it stands for.
 *
 * The three parts are compared separately and exactly: a source, a table and a local identifier
 * only match an entry that carries all three of the same strings. Joining them first would let
 * a delimiter inside one part collide with another part, and nothing here trims, lowercases or
 * parses a number, so `017` is not `17`.
 *
 * No entry means the mapping has not arrived yet (`pending`); one distinct office identifier
 * means `resolved`; two or more distinct office identifiers mean `ambiguous`, and the caller
 * holds the child rather than guessing which parent it belongs to.
 */
export function resolveParent(
  entries: readonly ParentMappingEntry[],
  reference: ParentReference
): ParentResolution {
  let officeId: string | undefined;
  let competing = false;
  for (const entry of entries) {
    if (entry.sourceId !== reference.sourceId) continue;
    if (entry.table !== reference.table) continue;
    if (entry.localId !== reference.localId) continue;
    if (officeId === undefined) officeId = entry.officeId;
    else if (entry.officeId !== officeId) competing = true;
  }
  if (officeId === undefined) return { kind: 'pending' };
  if (competing) return { kind: 'ambiguous' };
  return { kind: 'resolved', officeId };
}
