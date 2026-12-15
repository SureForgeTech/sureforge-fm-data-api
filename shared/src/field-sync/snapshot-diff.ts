/** The identifiers a snapshot comparison reports, each sorted and without duplicates. */
export interface SnapshotDiff {
  added: string[];
  absent: string[];
  uncertain: string[];
}

const sorted = (ids: Iterable<string>): string[] => [...ids].sort();

/**
 * Compare the record identifiers this device holds with the ones a downloaded snapshot lists.
 *
 * An identifier the snapshot has and this device lacks was added. An identifier this device has
 * and the snapshot lacks stays `uncertain` while the download is incomplete - a page may still
 * be on its way - and becomes `absent` only once the snapshot is complete. The result reports
 * only: nothing here removes a record.
 */
export function compareSnapshot(
  localIds: readonly string[],
  incomingIds: readonly string[],
  complete: boolean
): SnapshotDiff {
  const local = new Set(localIds);
  const incoming = new Set(incomingIds);
  const added = new Set<string>();
  const absent = new Set<string>();
  const uncertain = new Set<string>();
  for (const id of incoming) {
    if (!local.has(id)) added.add(id);
  }
  for (const id of local) {
    if (incoming.has(id)) continue;
    (complete ? absent : uncertain).add(id);
  }
  return { added: sorted(added), absent: sorted(absent), uncertain: sorted(uncertain) };
}
