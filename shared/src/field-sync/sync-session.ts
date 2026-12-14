import { planChunk, type AttachmentPlan } from './attachment-progress';
import {
  advanceCheckpoint,
  type CheckpointAttempt,
  type CheckpointResult,
  type Cursor
} from './checkpoint';
import {
  resolveParent,
  type ParentMappingEntry,
  type ParentReference,
  type ParentResolution
} from './map-parent';
import { mergeField, type FieldValue, type MergeFieldResult } from './merge-field';
import { shouldClearPending, type EditReply, type PendingEdit } from './pending-edit';
import { compareSnapshot, type SnapshotDiff } from './snapshot-diff';
import { classifySync, type SyncHealth } from './sync-health';

/** Whether this device may still act on the work it was given. */
export type Assignment = 'assigned' | 'reassigned' | 'revoked';

/** Every version of one field: the common base, the two edits, and what could be merged. */
export interface FieldVersions {
  base: FieldValue;
  local: FieldValue;
  office: FieldValue;
  merged: FieldValue | null;
  conflict: boolean;
}

/** How much of one attachment the server has confirmed. */
export interface AttachmentProgress {
  size: number;
  confirmed: number;
  limit: number;
}

/**
 * Everything one device knows, as plain JSON: no class instances, no dates, no functions.
 * A device may write this out and start again from the same bytes.
 */
export interface SyncSessionState {
  readonly nowMs: number;
  readonly overdueAfterMs: number;
  readonly lastSuccessMs: number | null;
  readonly lastFailureMs: number | null;
  readonly assignment: Assignment;
  readonly cursor: Cursor;
  readonly localIds: readonly string[];
  readonly incomingIds: readonly string[];
  readonly snapshotComplete: boolean;
  readonly fields: Readonly<Record<string, FieldVersions>>;
  readonly parentEntries: readonly ParentMappingEntry[];
  readonly parentResolutions: Readonly<Record<string, ParentResolution>>;
  readonly pending: PendingEdit | null;
  readonly appliedOperations: Readonly<Record<string, string>>;
  readonly attachment: AttachmentProgress;
}

/** Everything that can happen to a session. Time always arrives inside the event. */
export type SyncEvent =
  | { type: 'tick'; nowMs: number }
  | { type: 'assignment'; assignment: Assignment }
  | { type: 'pullAssigned'; ids: readonly string[] }
  | { type: 'localRecord'; id: string }
  | { type: 'snapshotStart' }
  | { type: 'snapshotPage'; ids: readonly string[]; complete: boolean }
  | { type: 'commitPage'; attempt: CheckpointAttempt; nowMs: number }
  | { type: 'mergeField'; field: string; base: FieldValue; local: FieldValue; office: FieldValue }
  | { type: 'parentMappings'; entries: readonly ParentMappingEntry[] }
  | { type: 'resolveParent'; reference: ParentReference }
  | { type: 'queueEdit'; edit: PendingEdit }
  | { type: 'dispatchPending' }
  | { type: 'pushReply'; reply: EditReply | null }
  | { type: 'planAttachment' }
  | { type: 'confirmAttachment'; confirmed: number };

/** What became of the pending edit. */
export type EditOutcome =
  | { kind: 'queued' }
  | { kind: 'rejected'; reason: 'operation-id-reused' }
  | { kind: 'sent' }
  | { kind: 'refused'; reason: 'nothing-pending' | Assignment }
  | { kind: 'cleared' }
  | { kind: 'kept'; reason: 'nothing-pending' | 'no-reply' | 'rejected-reply' | 'stale-reply' };

/** What the event decided. One event, one outcome; no row content ever appears in one. */
export type SyncOutcome =
  | { kind: 'health'; health: SyncHealth }
  | { kind: 'assignment'; assignment: Assignment }
  | { kind: 'records'; ids: readonly string[] }
  | { kind: 'snapshot'; diff: SnapshotDiff }
  | { kind: 'checkpoint'; result: CheckpointResult }
  | { kind: 'field'; field: string; result: MergeFieldResult }
  | { kind: 'parent'; reference: ParentReference; result: ParentResolution }
  | { kind: 'mappings'; entries: readonly ParentMappingEntry[] }
  | { kind: 'edit'; edit: EditOutcome }
  | { kind: 'attachment'; plan: AttachmentPlan; confirmed: number };

const unique = (ids: readonly string[]): string[] => [...new Set(ids)];

const referenceKey = (reference: ParentReference): string =>
  JSON.stringify([reference.sourceId, reference.table, reference.localId]);

const entryKey = (entry: ParentMappingEntry): string =>
  JSON.stringify([entry.sourceId, entry.table, entry.localId, entry.officeId]);

/** A session that knows nothing yet, with the clock and the attachment it starts with. */
export function initialSession(options: {
  nowMs: number;
  overdueAfterMs: number;
  attachment: AttachmentProgress;
}): SyncSessionState {
  return {
    nowMs: options.nowMs,
    overdueAfterMs: options.overdueAfterMs,
    lastSuccessMs: null,
    lastFailureMs: null,
    assignment: 'assigned',
    cursor: null,
    localIds: [],
    incomingIds: [],
    snapshotComplete: false,
    fields: {},
    parentEntries: [],
    parentResolutions: {},
    pending: null,
    appliedOperations: {},
    attachment: { ...options.attachment }
  };
}

/**
 * Apply one event to one session and say what it decided.
 *
 * The reducer is pure: it reads no clock, mutates nothing it is given, and returns a new state
 * built only from the old one and the event. Every rule lives in the seven field-sync modules -
 * this file decides which one to ask, records the answer and keeps the bookkeeping that lets a
 * restart from JSON continue exactly where the session left off.
 *
 * Nothing here talks to a server, and nothing here deletes a record: a snapshot comparison only
 * reports what it found.
 */
export function reduceSession(
  state: SyncSessionState,
  event: SyncEvent
): { state: SyncSessionState; outcome: SyncOutcome } {
  switch (event.type) {
    case 'tick': {
      const health = classifySync(
        event.nowMs,
        state.overdueAfterMs,
        state.lastSuccessMs,
        state.lastFailureMs
      );
      const nowMs = Number.isSafeInteger(event.nowMs) ? event.nowMs : state.nowMs;
      return { state: { ...state, nowMs }, outcome: { kind: 'health', health } };
    }

    case 'assignment':
      return {
        state: { ...state, assignment: event.assignment },
        outcome: { kind: 'assignment', assignment: event.assignment }
      };

    case 'pullAssigned': {
      // Pulling the assigned work adds to what the device already holds. It never drops a
      // record, including one this device created while it was offline: a record that is no
      // longer assigned is reported by a snapshot comparison, not removed here.
      const localIds = unique([...state.localIds, ...event.ids]);
      return { state: { ...state, localIds }, outcome: { kind: 'records', ids: localIds } };
    }

    case 'localRecord': {
      const localIds = unique([...state.localIds, event.id]);
      return { state: { ...state, localIds }, outcome: { kind: 'records', ids: localIds } };
    }

    case 'snapshotStart': {
      // A new download starts from nothing: what an earlier snapshot listed must not decide
      // what this one reports.
      const diff = compareSnapshot(state.localIds, [], false);
      return {
        state: { ...state, incomingIds: [], snapshotComplete: false },
        outcome: { kind: 'snapshot', diff }
      };
    }

    case 'snapshotPage': {
      const incomingIds = unique([...state.incomingIds, ...event.ids]);
      const diff = compareSnapshot(state.localIds, incomingIds, event.complete);
      return {
        state: { ...state, incomingIds, snapshotComplete: event.complete },
        outcome: { kind: 'snapshot', diff }
      };
    }

    case 'commitPage': {
      const result = advanceCheckpoint(state.cursor, event.attempt);
      // Only an attempt that starts at the current cursor describes this device's state. A
      // redelivered attempt from an older cursor is out of order and must not stamp anything -
      // not even a failure, which would undo a recovery the device has already made.
      const current = event.attempt.from === state.cursor;
      const stamped = current && Number.isSafeInteger(event.nowMs) ? event.nowMs : null;
      const advanced = result.kind === 'advance';
      let lastSuccessMs = state.lastSuccessMs;
      let lastFailureMs = state.lastFailureMs;
      if (advanced && stamped !== null && (lastSuccessMs === null || stamped > lastSuccessMs)) {
        lastSuccessMs = stamped;
      }
      if (
        !event.attempt.committed &&
        stamped !== null &&
        (lastFailureMs === null || stamped > lastFailureMs)
      ) {
        lastFailureMs = stamped;
      }
      return {
        state: { ...state, cursor: result.cursor, lastSuccessMs, lastFailureMs },
        outcome: { kind: 'checkpoint', result }
      };
    }

    case 'mergeField': {
      const result = mergeField(event.base, event.local, event.office);
      const versions: FieldVersions = {
        base: event.base,
        local: event.local,
        office: event.office,
        merged: result.kind === 'merged' ? result.value : null,
        conflict: result.kind === 'conflict'
      };
      return {
        state: { ...state, fields: { ...state.fields, [event.field]: versions } },
        outcome: { kind: 'field', field: event.field, result }
      };
    }

    case 'parentMappings': {
      // Mappings accumulate: an office that sends them in several messages must not lose the
      // earlier ones, and a second mapping for the same child has to make it ambiguous rather
      // than silently replace the first.
      const seen = new Set(state.parentEntries.map(entryKey));
      const parentEntries = [...state.parentEntries];
      for (const entry of event.entries) {
        const key = entryKey(entry);
        if (seen.has(key)) continue;
        seen.add(key);
        parentEntries.push(entry);
      }
      return {
        state: { ...state, parentEntries },
        outcome: { kind: 'mappings', entries: parentEntries }
      };
    }

    case 'resolveParent': {
      const result = resolveParent(state.parentEntries, event.reference);
      return {
        state: {
          ...state,
          parentResolutions: { ...state.parentResolutions, [referenceKey(event.reference)]: result }
        },
        outcome: { kind: 'parent', reference: event.reference, result }
      };
    }

    case 'queueEdit': {
      const known = state.appliedOperations[event.edit.operationId];
      if (known !== undefined && known !== event.edit.payloadDigest) {
        return {
          state,
          outcome: { kind: 'edit', edit: { kind: 'rejected', reason: 'operation-id-reused' } }
        };
      }
      return {
        state: { ...state, pending: event.edit },
        outcome: { kind: 'edit', edit: { kind: 'queued' } }
      };
    }

    case 'dispatchPending': {
      if (state.pending === null) {
        return {
          state,
          outcome: { kind: 'edit', edit: { kind: 'refused', reason: 'nothing-pending' } }
        };
      }
      if (state.assignment !== 'assigned') {
        return {
          state,
          outcome: { kind: 'edit', edit: { kind: 'refused', reason: state.assignment } }
        };
      }
      return { state, outcome: { kind: 'edit', edit: { kind: 'sent' } } };
    }

    case 'pushReply': {
      const pending = state.pending;
      if (pending === null) {
        return {
          state,
          outcome: { kind: 'edit', edit: { kind: 'kept', reason: 'nothing-pending' } }
        };
      }
      if (!shouldClearPending(pending, event.reply)) {
        const reason =
          event.reply === null || event.reply === undefined
            ? 'no-reply'
            : event.reply.outcome !== 'accepted'
              ? 'rejected-reply'
              : 'stale-reply';
        return { state, outcome: { kind: 'edit', edit: { kind: 'kept', reason } } };
      }
      return {
        state: {
          ...state,
          pending: null,
          appliedOperations: {
            ...state.appliedOperations,
            [pending.operationId]: pending.payloadDigest
          }
        },
        outcome: { kind: 'edit', edit: { kind: 'cleared' } }
      };
    }

    case 'planAttachment': {
      const plan = planChunk(
        state.attachment.size,
        state.attachment.confirmed,
        state.attachment.limit
      );
      return {
        state,
        outcome: { kind: 'attachment', plan, confirmed: state.attachment.confirmed }
      };
    }

    case 'confirmAttachment': {
      const { size, confirmed } = state.attachment;
      const acceptable =
        Number.isSafeInteger(event.confirmed) &&
        event.confirmed >= confirmed &&
        event.confirmed <= size;
      const next: SyncSessionState = acceptable
        ? { ...state, attachment: { ...state.attachment, confirmed: event.confirmed } }
        : state;
      return {
        state: next,
        outcome: {
          kind: 'attachment',
          plan: planChunk(next.attachment.size, next.attachment.confirmed, next.attachment.limit),
          confirmed: next.attachment.confirmed
        }
      };
    }
  }
}
