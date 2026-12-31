// fmweb-managed: runtime template v27. Public form submission; keep this file identical to the shipped template.
import path from 'node:path';
import { HostedIntakeLedger } from '../../../../lib/hosted-intake-ledger';
import type { NextRequest } from 'next/server';
import { acceptsNewRecords, hiddenFieldIds, omittedFieldNames, reachableInputIds, validateIntakeSubmission } from '@fmweb/shared';
import { previewIntakes } from '../../../../lib/intake-registry';
import { createSyntheticIntakeAdapter, IntakeSubmissionService, type IntakeOutcome } from '../../../../lib/intake-submission';
import { submitFileMakerRegistration } from '../../../../lib/filemaker-intake-adapter';
import { dataApiConfig } from '../../../../lib/filemaker-data-api';
import { createDeployIntakeAdapter } from '../../../../lib/filemaker-deploy';
import { deployConfigIncomplete, PORTAL_UNAVAILABLE, previewHostAllowed, previewSessionAllowed, sameOrigin } from '../../../../lib/preview-security';
import { forgetPortalRecords, rememberPreviewSubmission } from '../../../../lib/portal-source';
import { reserveStaged, stagedFile, takeStaged } from '../../../../lib/file-upload';
import { IntakeRateLimiter } from '../../../../lib/intake-rate-limit';
import { BoundedRemember } from '../../../../lib/bounded-store';
import { deployIntakeFiles, deployStaffGet } from '../../../../lib/filemaker-deploy';
import { dataApiRunScript, type DataApiScriptOutcome } from '../../../../lib/filemaker-data-api';
import { sendConfirmation } from '../../../../lib/confirmation';
// A retried submission replays its receipt, its record and its mail outcome; it must not
// mail twice. The key names the form too - one form's submission is never another's. Bounded
// like every other store in this process.
type Followup = { email?: { subject: string; text: string }; emailFailed?: true; filesFailed?: true; scriptFailed?: true; scriptOutcome?: DataApiScriptOutcome };
const mailed = new BoundedRemember<string, Followup>(1000);
const followingUp = new Map<string, Promise<Followup>>();

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const services = new Map<string, IntakeSubmissionService>();
const limiter = new IntakeRateLimiter();
const reply = (value: object, status: number, headers: Record<string, string> = {}) =>
  Response.json(value, { status, headers: { 'Cache-Control': 'no-store', ...headers } });

export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }): Promise<Response> {
  if (deployConfigIncomplete()) {
    // A half-configured deployment must fail loudly: inventing data would be a lie.
    return reply({ error: PORTAL_UNAVAILABLE }, 503);
  }
  if (!previewHostAllowed(request)) return reply({ error: 'Preview Host is not allowed.' }, 403);
  if (!previewSessionAllowed(request)) return reply({ error: 'Preview session is required.' }, 401);
  if (!sameOrigin(request)) return reply({ error: 'Origin is not allowed.' }, 403);
  const { id } = await context.params;
  const example = await previewIntakes.load(id);
  if (!example) return reply({ error: 'Unknown or invalid form.' }, 404);
  if (!acceptsNewRecords(example.definition)) return reply({ error: 'This page shows records only. It does not accept new ones.' }, 403);
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') return reply({ error: 'Use a JSON submission.' }, 415);
  let body = '';
  const reader = request.body?.getReader();
  try {
    if (reader) {
      const decoder = new TextDecoder('utf-8', { fatal: true });
      let length = 0;
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        length += value.byteLength;
        if (length > 32768) { await reader.cancel().catch(() => undefined); return reply({ error: 'Submission is too large.' }, 413); }
        body += decoder.decode(value, { stream: true });
      }
      body += decoder.decode();
    }
    const input: unknown = JSON.parse(body);
    if (!input || typeof input !== 'object' || Array.isArray(input)
      || Object.keys(input).some((key) => !['submissionId', 'values'].includes(key))) return reply({ error: 'Invalid submission.' }, 400);
    const submission = input as { submissionId?: unknown; values?: unknown };
    if (typeof submission.submissionId !== 'string') return reply({ error: 'Invalid submission.' }, 400);
    // The browser omits what the answers hide; a crafted request must not be able to write it.
    // The staff edit keeps its values through its own route. A page the answers skip is dropped
    // the same way, from the same walk the browser navigates: nothing on it reaches the record,
    // the staged-file admission or any follow-up, while the server still validates every page
    // the walk reaches exactly as before.
    const hidden = hiddenFieldIds(example.definition, submission.values as Record<string, unknown>);
    const reached = reachableInputIds(example.definition, submission.values as Record<string, unknown>);
    // A skipped page's own inputs are dropped here. An input this form does NOT know is kept
    // and flows into validation, which refuses the whole submission: a tampered mapping is
    // rejected outright, never silently accepted or written.
    const known = new Set([...example.definition.fields.map((field) => field.id),
      ...(example.definition.related ?? []).map((group) => group.id)]);
    const values = Object.fromEntries(Object.entries(submission.values as Record<string, unknown>)
      .filter(([id]) => !hidden.has(id) && (!known.has(id) || reached.has(id))));
    let outcome: IntakeOutcome;
    const deployment = dataApiConfig();
    const submittedFiles = example.definition.fields.filter((field) => field.kind === 'file' && !hidden.has(field.id)
      && reached.has(field.id)
      && (field.required || (typeof values[field.id] === 'string' && values[field.id] !== '')));
    const reserved = new Map<string, NonNullable<ReturnType<typeof reserveStaged>>>();
    const admit = () => {
      const now = Date.now();
      const errors = submittedFiles.filter((field) => {
        const token = values[field.id];
        return typeof token !== 'string' || !stagedFile(token, field.id, id, now);
      })
        .map((field) => ({ fieldId: field.id, code: 'value' as const, message: field.signature ? 'Sign again before submitting.' : 'Upload this file again before submitting.' }));
      if (errors.length) return { status: 'invalid' as const, errors };
      if (deployment) {
        const retryAfter = limiter.admit(id, process.env.FMWEB_INTAKE_MAX_PER_MINUTE, now);
        if (retryAfter) return { status: 'rate-limited' as const, retryAfter };
      }
      for (const field of submittedFiles) {
        const file = reserveStaged(values[field.id] as string, field.id, id, now);
        if (file) reserved.set(field.id, file);
      }
      return undefined;
    };
    if (deployment) {
      const state = process.env.FMWEB_INTAKE_STATE_DIR || path.resolve(process.cwd(), '..', '.fmweb-intake-state');
      const serviceKey = JSON.stringify([state, deployment.endpoint, deployment.database, id]);
      let service = services.get(serviceKey);
      if (!service) {
        const layout = example.layout.fmLayoutName;
        if (!layout) return reply({ error: 'This form has no FileMaker layout to write to.' }, 503);
        const ledger = new HostedIntakeLedger(state, [deployment.endpoint, deployment.database, id]);
        service = new IntakeSubmissionService(example.definition, createDeployIntakeAdapter(deployment, layout), undefined, ledger);
        services.set(serviceKey, service);
      }
      outcome = await service.submit(submission.submissionId, values, admit);
    } else if (process.env.FMWEB_REGISTRATION_MODE === 'filemaker') {
      let service = services.get(`bridge:${id}`);
      if (!service) {
        service = new IntakeSubmissionService(example.definition, (submissionId, input, replayOnly) => submitFileMakerRegistration(id, submissionId, input, undefined, undefined, replayOnly));
        services.set(`bridge:${id}`, service);
      }
      outcome = await service.submit(submission.submissionId, values, admit);
    } else {
      let service = services.get(id);
      if (!service) {
        service = new IntakeSubmissionService(example.definition, createSyntheticIntakeAdapter());
        services.set(id, service);
      }
      outcome = await service.submit(submission.submissionId, values, admit);
      if (outcome.status === 'accepted') {
        // The preview's record pages show what this preview accepted: no FileMaker, no lies.
        const checked = validateIntakeSubmission(example.definition, values);
        if (checked.valid) rememberPreviewSubmission(id, outcome.receipt, checked.fieldData);
      }
    }
    for (const file of reserved.values()) file.finish(outcome.status === 'accepted');
    // A visitor who just added a record expects to see it: the record pages read it afresh.
    if (outcome.status === 'accepted') forgetPortalRecords(id);
    if (outcome.status === 'rate-limited') {
      return reply({ error: 'This form is receiving too many submissions. Wait a moment and try again.' },
        429, { 'Retry-After': String(outcome.retryAfter) });
    }
    const statuses = { accepted: 201, invalid: 422, pending: 409,
      uncertain: 409, rejected: 422, unavailable: 503, capacity: 503, conflict: 409 };
    if (outcome.status !== 'accepted') return reply(outcome, statuses[outcome.status]);
    // A submission is followed up ONCE. The record stands, and then its files, its one approved
    // script and its confirmation belong to the FIRST attempt - a replay of the same submission
    // id returns that attempt's note and never runs the script again on the record it did not
    // rewrite. The receipt is part of the key: a submission id the duplicate protection has
    // forgotten makes a NEW record, and that record is followed up on its own, never handed the
    // old record's note.
    const key = `${id}:${submission.submissionId.toLowerCase()}:${outcome.receipt}`;
    const receipt = { status: outcome.status, receipt: outcome.receipt };
    const already = mailed.get(key);
    if (already) return reply({ ...receipt, ...already }, statuses[outcome.status]);
    const pending = followingUp.get(key);
    if (pending) return reply({ ...receipt, ...await pending }, statuses[outcome.status]);
    // After a restart the record receipt still stands. Replaying it cannot send mail,
    // attach files or run a script a second time.
    if (outcome.replayed) {
      // Whether the files arrived is no longer known here, so the record is asked: a visitor
      // whose signature is missing must not read a plain success.
      const layout = example.layout.fmLayoutName;
      const found = deployment && layout && submittedFiles.length
        ? await deployStaffGet(deployment, layout, submittedFiles, outcome.receipt.replace(/^fm-/, '')) : undefined;
      const missing = found?.status === 'ok' && submittedFiles.some((field) => !found.record.values[field.fmFieldName]);
      const noted: Followup = missing ? { filesFailed: true } : {};
      // One read answers every further repeat of the same submission.
      if (found?.status === 'ok') mailed.set(key, noted);
      return reply({ ...receipt, ...noted }, statuses.accepted);
    }
    const followup = (async (): Promise<Followup> => {
      // The record stands first; the staged files follow it into their container fields. A file
      // that cannot be attached leaves the record standing and says so - the visitor's answer is
      // never lost to a file problem.
      const staged = example.definition.fields.filter((field) => field.kind === 'file')
        .map((field) => ({ field, file: reserved.get(field.id)?.file ?? takeStaged(values[field.id], field.id, id) }))
        .filter((entry): entry is { field: typeof example.definition.fields[number]; file: NonNullable<ReturnType<typeof takeStaged>> } => !!entry.file);
      let filesFailed = staged.length < example.definition.fields.filter((field) => field.kind === 'file'
        && String((values as Record<string, unknown>)[field.id] ?? '') !== '').length;
      const deployConfig = dataApiConfig();
      const fmLayout = example.layout.fmLayoutName;
      if (staged.length && deployConfig && fmLayout) {
        const attached = await deployIntakeFiles(deployConfig, fmLayout, outcome.receipt,
          staged.map((entry) => ({ fieldName: entry.field.fmFieldName, name: entry.file.name, type: entry.file.type, bytes: entry.file.bytes })))
          .catch(() => false);
        // A partial upload can change the record even if a later attachment fails.
        forgetPortalRecords(id);
        filesFailed ||= !attached;
      } else if (staged.length && process.env.FMWEB_REGISTRATION_MODE === 'filemaker') {
        // The local preview saves the record to FileMaker but has no account to upload the file
        // with: the record stands without it, and the visitor is told so instead of nothing.
        filesFailed = true;
      }
      // The one approved script runs after the record stands, on the host, through the same
      // account - and its outcome is a note on the success, never a failed submission and never a
      // second write. The name comes from the saved definition: no request can name a script.
      let scriptOutcome: DataApiScriptOutcome | undefined;
      const approved = example.definition.postSubmitScript;
      if (approved && deployConfig && fmLayout) {
        scriptOutcome = await dataApiRunScript(deployConfig, fmLayout, approved.name, outcome.receipt)
          .catch((): DataApiScriptOutcome => 'failed');
        forgetPortalRecords(id);
      }
      const scriptFailed = scriptOutcome !== undefined && scriptOutcome !== 'completed';
      // The record is saved; the confirmation is a note on that success. A failure here never
      // fails the submission and never writes again - the same submission id already guards it.
      // A file is not data: its token never rides the record or the confirmation. A field left
      // out of the write carries no value into the mail either: the message is built without it.
      const omitted = omittedFieldNames(example.definition);
      const answers = Object.fromEntries(example.definition.fields
        .filter((field) => field.kind !== 'file' && !omitted.has(field.fmFieldName))
        .map((field) => [field.fmFieldName, String((values as Record<string, unknown>)[field.id] ?? '')])) as Record<string, string>;
      const confirmation = await sendConfirmation(example.definition, answers);
      // The note the first attempt earned is what a replay returns: the mail outcome AND whether
      // its files or its script failed or timed out - a partial success is part of the answer, not only of it.
      const noted = { ...(confirmation.sent ? {}
        : 'shown' in confirmation ? { email: confirmation.shown, emailFailed: true as const }
          : { emailFailed: true as const }),
        ...(filesFailed ? { filesFailed: true as const } : {}),
        ...(scriptOutcome ? { scriptOutcome } : {}),
        ...(scriptFailed ? { scriptFailed: true as const } : {}) };
      return noted;
    })();
    followingUp.set(key, followup);
    try {
      const noted = await followup;
      mailed.set(key, noted);
      return reply({ ...outcome, ...noted }, statuses[outcome.status]);
    } finally {
      followingUp.delete(key);
    }
  } catch {
    return reply({ error: 'Invalid JSON submission.' }, 400);
  }
}
