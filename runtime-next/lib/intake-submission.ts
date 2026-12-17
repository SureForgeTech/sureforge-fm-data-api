// fmweb-managed: runtime template v27. Submission duplicate protection; keep this file identical to the shipped template.
import { createHash, randomUUID } from 'node:crypto';
import { stableRecordStringify, validateIntakeSubmission, type IntakePortalData, type IntakeDefinition, type IntakeValidationError } from '@fmweb/shared';

import type { HostedIntakeLedger } from './hosted-intake-ledger';

export type IntakeAdapterResult = { status: 'accepted'; receipt: string } | { status: 'rejected' | 'uncertain' | 'unavailable' };
export interface IntakeAdapter {
  createRecord(fieldData: Readonly<Record<string, string | number>>, portalData?: IntakePortalData): Promise<IntakeAdapterResult>;
}
export type IntakeOutcome =
  | { status: 'accepted'; receipt: string; replayed?: true }
  | IntakeAdmissionRefusal
  | { status: 'pending' | 'uncertain' | 'rejected' | 'unavailable' | 'capacity' | 'conflict' };
type IntakeAdmissionRefusal =
  | { status: 'invalid'; errors: IntakeValidationError[] }
  | { status: 'rate-limited'; retryAfter: number };
interface Attempt {
  fingerprint: string;
  outcome: { status: 'pending' | 'uncertain' } | { status: 'accepted'; receipt: string };
}

/**
 * Bounded process-local duplicate protection, not durable exactly-once delivery. At the bound it
 * forgets its OLDEST accepted attempt, so a busy form keeps taking submissions. An attempt still in
 * flight or with an uncertain result (the record may exist) is never forgotten: forgetting it could
 * let a resend create a second record. It refuses only when no accepted attempt is left to forget.
 * Room is made when an attempt is admitted, so the bound counts admitted attempts: an admitted
 * attempt that FileMaker then rejects has still pushed out the oldest accepted one.
 */
export class IntakeSubmissionService {
  private readonly attempts = new Map<string, Attempt>();

  constructor(private readonly definition: IntakeDefinition,
    private readonly adapter: IntakeAdapter | ((submissionId: string, input: unknown, replayOnly?: true) => Promise<IntakeOutcome>),
    private readonly capacity = 1000,
    private readonly hostedLedger?: HostedIntakeLedger) {}

  async submit(submissionId: string, input: unknown, admit?: () => IntakeAdmissionRefusal | undefined): Promise<IntakeOutcome> {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(submissionId)) {
      return { status: 'invalid', errors: [{ code: 'shape', message: 'A submission identifier is required.' }] };
    }
    const prior = this.attempts.get(submissionId);
    // A bridge cache miss can still have a durable receipt. The bridge owns the cutoff.
    const checked = validateIntakeSubmission(this.definition, input, prior || this.hostedLedger || typeof this.adapter === 'function' ? null : undefined);
    if (!checked.valid) return { status: 'invalid', errors: checked.errors };
    const fingerprint = createHash('sha256').update(stableRecordStringify(checked.portalData ? { fieldData: checked.fieldData, portalData: checked.portalData } : checked.fieldData)).digest('hex');
    if (this.hostedLedger && typeof this.adapter !== 'function') {
      const adapter = this.adapter;
      return this.hostedLedger.submit(submissionId, fingerprint, () => {
        const current = validateIntakeSubmission(this.definition, input);
        return current.valid ? admit?.() : { status: 'invalid', errors: current.errors };
      }, () => adapter.createRecord(checked.fieldData, checked.portalData));
    }
    if (prior) {
      if (prior.fingerprint !== fingerprint) return { status: 'conflict' };
      if (prior.outcome.status === 'accepted' && typeof this.adapter === 'function') {
        // Only the bridge can recheck current permission. A replay must never create a record.
        try { return await this.adapter(submissionId, input, true); }
        catch { return { status: 'uncertain' }; }
      }
      return { ...prior.outcome };
    }
    const full = this.attempts.size >= this.capacity;
    const oldest = full ? this.oldestAccepted() : undefined;
    if (full && oldest === undefined) return { status: 'capacity' };
    const refusal = admit?.();
    if (refusal) return refusal;
    if (oldest !== undefined) this.attempts.delete(oldest);
    const attempt: Attempt = { fingerprint, outcome: { status: 'pending' } };
    this.attempts.set(submissionId, attempt);
    try {
      // The local bridge validates the original form answers and owns durable duplicate protection.
      const result = await (typeof this.adapter === 'function'
        ? this.adapter(submissionId, input) : this.adapter.createRecord(checked.fieldData, ...(checked.portalData ? [checked.portalData] : [])));
      if (result.status !== 'accepted' && (typeof this.adapter === 'function' || result.status !== 'uncertain')) {
        this.attempts.delete(submissionId);
        return result;
      }
      attempt.outcome = result.status === 'accepted' && /^[a-z0-9-]{1,80}$/i.test(result.receipt)
        ? { status: 'accepted', receipt: result.receipt } : { status: 'uncertain' };
    } catch {
      // Never retry a write whose result is unknown, and never reflect an upstream error or input.
      attempt.outcome = { status: 'uncertain' };
    }
    return { ...attempt.outcome };
  }

  /** A Map iterates in insertion order, so the first accepted attempt found is the oldest. */
  private oldestAccepted(): string | undefined {
    for (const [id, attempt] of this.attempts) {
      if (attempt.outcome.status === 'accepted') return id;
    }
    return undefined;
  }
}

export function createSyntheticIntakeAdapter(): IntakeAdapter & { records: Map<string, { fieldData: Record<string, string | number>; portalData?: IntakePortalData }> } {
  const records = new Map<string, { fieldData: Record<string, string | number>; portalData?: IntakePortalData }>();
  return { records, async createRecord(fieldData, portalData) {
    const receipt = `sample-${randomUUID()}`;
    if (records.size >= 1000) records.delete(records.keys().next().value!);
    records.set(receipt, structuredClone({ fieldData: { ...fieldData }, ...(portalData ? { portalData } : {}) }));
    return { status: 'accepted', receipt };
  } };
}
