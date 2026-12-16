/** The category a device's sync health falls into. Never any row content, only this word. */
export type SyncHealth = 'invalid' | 'never' | 'failed' | 'overdue' | 'current';

/**
 * Classify a device's sync health from the clock, the overdue interval and its last two events.
 *
 * Every number is checked before anything is classified: the clock, the interval and each event
 * must be safe integers, the clock and events may not be negative, events may not lie in the future, and the interval
 * must be above zero. `null` means that event has not happened.
 *
 * A failure with no success behind it, or a failure strictly later than the last success, is
 * `failed`; no event at all is `never`; otherwise the age of the last success decides, and it
 * is `overdue` once that age reaches the interval - exactly at the threshold included.
 */
export function classifySync(
  nowMs: number,
  overdueAfterMs: number,
  lastSuccessMs: number | null,
  lastFailureMs: number | null
): SyncHealth {
  if (!Number.isSafeInteger(nowMs) || !Number.isSafeInteger(overdueAfterMs)) return 'invalid';
  if (nowMs < 0 || overdueAfterMs <= 0) return 'invalid';
  for (const event of [lastSuccessMs, lastFailureMs]) {
    if (event === null) continue;
    if (!Number.isSafeInteger(event) || event < 0 || event > nowMs) return 'invalid';
  }
  if (lastFailureMs !== null && (lastSuccessMs === null || lastFailureMs > lastSuccessMs)) {
    return 'failed';
  }
  if (lastSuccessMs === null) return 'never';
  return nowMs - lastSuccessMs >= overdueAfterMs ? 'overdue' : 'current';
}
