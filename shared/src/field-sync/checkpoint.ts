/** The last page this device confirmed, or null before it confirmed one. */
export type Cursor = string | null;

/** One attempt to move the checkpoint on from the cursor it is known to be at. */
export interface CheckpointAttempt {
  from: Cursor;
  next: string;
  complete: boolean;
  committed: boolean;
}

export type CheckpointResult =
  | { kind: 'advance'; cursor: string }
  | { kind: 'hold'; cursor: Cursor };

/**
 * Decide whether a checkpoint may move on.
 *
 * The cursor advances only for an attempt that starts where the checkpoint actually is, names a
 * next cursor that is nonempty and different, and reports both that the download finished and
 * that the commit succeeded. Anything else - a stale or out-of-order attempt, an interrupted
 * download, a failed commit, a retry of an already-applied attempt - holds the current cursor
 * unchanged, including the null cursor a device starts from.
 */
export function advanceCheckpoint(current: Cursor, attempt: CheckpointAttempt): CheckpointResult {
  const advances =
    attempt.from === current &&
    attempt.next.length > 0 &&
    attempt.next !== current &&
    attempt.complete &&
    attempt.committed;
  return advances ? { kind: 'advance', cursor: attempt.next } : { kind: 'hold', cursor: current };
}
