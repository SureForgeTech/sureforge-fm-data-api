/** What the uploader may do next with one attachment. */
export type AttachmentPlan =
  | { kind: 'complete' }
  | { kind: 'send'; start: number; endExclusive: number }
  | { kind: 'invalid' };

/**
 * Plan the next span of an attachment from its size, the bytes the server has confirmed, and
 * the span limit.
 *
 * Only whole safe numbers are accepted: `size` at or above zero, `confirmed` between zero and
 * `size`, and `limit` above zero. Anything else is `invalid` - including an empty file with a
 * zero limit, because the limit is checked first. The upload is `complete` when nothing is
 * left, and otherwise the span starts exactly at `confirmed`, so a confirmation that was lost
 * sends those bytes again and never skips them. The last span is truncated to what is left.
 */
export function planChunk(size: number, confirmed: number, limit: number): AttachmentPlan {
  if (
    !Number.isSafeInteger(size) ||
    !Number.isSafeInteger(confirmed) ||
    !Number.isSafeInteger(limit)
  ) {
    return { kind: 'invalid' };
  }
  if (size < 0 || confirmed < 0 || confirmed > size || limit <= 0) return { kind: 'invalid' };
  if (confirmed === size) return { kind: 'complete' };
  const span = Math.min(limit, size - confirmed);
  return { kind: 'send', start: confirmed, endExclusive: confirmed + span };
}
