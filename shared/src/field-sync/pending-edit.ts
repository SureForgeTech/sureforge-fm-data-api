/** An edit this device is holding until the server confirms it. */
export interface PendingEdit {
  deviceId: string;
  operationId: string;
  payloadDigest: string;
}

/** The server's answer to one operation. */
export interface EditReply {
  deviceId: string;
  operationId: string;
  payloadDigest: string;
  outcome: 'accepted' | 'rejected' | 'conflict' | 'deleted' | 'denied';
}

/**
 * Decide whether a reply lets this device drop the edit it is holding.
 *
 * Only an accepted reply that names the same device, the same operation and the same payload
 * digest clears the pending edit. No reply, a rejected reply, or a reply for an older operation
 * or an older payload leaves the edit in place - a late answer to an edit the user has since
 * changed must never clear the newer one.
 */
export function shouldClearPending(
  pending: PendingEdit,
  reply: EditReply | null | undefined
): boolean {
  return (
    reply !== null &&
    reply !== undefined &&
    reply.outcome === 'accepted' &&
    reply.deviceId === pending.deviceId &&
    reply.operationId === pending.operationId &&
    reply.payloadDigest === pending.payloadDigest
  );
}
