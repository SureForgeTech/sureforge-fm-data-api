// fmweb-managed: runtime template v27. Public form rate limit; keep this file identical to the shipped template.
const WINDOW_MS = 60_000;
const DEFAULT_MAX = 60;

export class IntakeRateLimiter {
  // The intake routes key it by form; the record reads key it by the whole deployment.
  private readonly submissions = new Map<string, number[]>();

  /** Count an admitted submission, or return the number of seconds to wait. */
  admit(formId: string, configuredLimit: string | undefined, now = Date.now()): number {
    const configured = /^\d+$/.test(configuredLimit ?? '') ? Number(configuredLimit) : 0;
    const limit = Number.isSafeInteger(configured) && configured > 0 ? configured : DEFAULT_MAX;
    for (const [id, times] of this.submissions) {
      if (times[times.length - 1]! <= now - WINDOW_MS) this.submissions.delete(id);
    }
    const recent = this.submissions.get(formId) ?? [];
    let expired = 0;
    while (expired < recent.length && recent[expired]! <= now - WINDOW_MS) expired += 1;
    if (expired > 0) recent.splice(0, expired);
    if (recent.length >= limit) {
      return Math.ceil((recent[recent.length - limit]! + WINDOW_MS - now) / 1000);
    }
    recent.push(now);
    this.submissions.set(formId, recent);
    return 0;
  }
}

const RECORD_READ_DEFAULT_MAX = 120;
const recordReads = new IntakeRateLimiter();

/**
 * One budget per server process for the public record reads: the record pages and the JSON
 * routes are counted against it, so a loop over many forms cannot multiply the FileMaker reads one
 * request may cause. Returns the seconds the caller must wait, or 0 when the read may proceed.
 */
export function recordReadRetryAfter(now = Date.now()): number {
  // An unusable value falls back to the documented default of this budget, not to the intake
  // limiter's own default: an operator who mistypes the variable must not silently halve it.
  const configured = process.env.FMWEB_LIST_MAX_PER_MINUTE ?? '';
  const parsed = /^\d+$/.test(configured) ? Number(configured) : 0;
  const limit =
    Number.isSafeInteger(parsed) && parsed > 0 ? configured : String(RECORD_READ_DEFAULT_MAX);
  return recordReads.admit('record-reads', limit, now);
}
