// fmweb-managed: runtime template v26. Public form rate limit; keep this file identical to the shipped template.
const WINDOW_MS = 60_000;
const DEFAULT_MAX = 60;

export class IntakeRateLimiter {
  // Only forms loaded by the bounded intake registry may use the limiter.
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
