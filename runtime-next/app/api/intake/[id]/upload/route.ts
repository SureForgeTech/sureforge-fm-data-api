// fmweb-managed: runtime template v27. Keep this file identical to the shipped template.
import { acceptsNewRecords } from '@fmweb/shared';
import type { NextRequest } from 'next/server';
import { previewIntakes } from '../../../../../lib/intake-registry';
import { fileSizeLimit, stageUpload, stagingFull, UPLOAD_BODY_CAP, uploadReadTimeoutMs } from '../../../../../lib/file-upload';
import { IntakeRateLimiter } from '../../../../../lib/intake-rate-limit';
import { deployConfigIncomplete, deployMode, PORTAL_UNAVAILABLE, portalResponseHeaders, previewHostAllowed, previewSessionAllowed, sameOrigin } from '../../../../../lib/preview-security';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const uploadLimiter = new IntakeRateLimiter();
const MAX_ACTIVE_UPLOADS = 4;
// Content-Length includes the multipart boundaries, headers and field ID as well as the file.
const MULTIPART_ALLOWANCE = 4096;
const WAITING_UPLOADS = 'Too many uploads are waiting. Try again in a few minutes.';
const FIELD_TOO_LARGE = 'That file is larger than this form allows.';
let activeUploads = 0;

/** Read the body under the cap, then parse it: nothing unbounded ever reaches the parser. */
async function cappedForm(request: NextRequest, cap: number): Promise<FormData | undefined | 'too-large' | 'timed-out'> {
  const reader = request.body?.getReader();
  if (!reader) return undefined;
  const chunks: Uint8Array[] = [];
  let length = 0;
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    void reader.cancel().catch(() => undefined);
  }, uploadReadTimeoutMs(cap));
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (timedOut) return 'timed-out';
      if (done) break;
      length += value.byteLength;
      if (length > cap) { void reader.cancel().catch(() => undefined); return 'too-large'; }
      chunks.push(value);
    }
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
  const contentType = request.headers.get('content-type') ?? '';
  const parsed = await new Request('http://upload.invalid/', {
    method: 'POST', headers: { 'content-type': contentType }, body: Buffer.concat(chunks, length)
  }).formData().catch(() => undefined);
  return parsed;
}

/**
 * One file, staged for the submission that follows. The bounds are the field's own - set by the
 * developer and enforced here, never in the browser - and the staged bytes are never served
 * back to the public: they go to the container through the deployment's account.
 */
export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }): Promise<Response> {
  const reply = async (value: object, status: number, headers: Record<string, string> = {}) =>
    Response.json(value, { status, headers: { 'Cache-Control': 'no-store', ...(await portalResponseHeaders(request)), ...headers } });
  if (deployConfigIncomplete()) {
    return reply({ error: PORTAL_UNAVAILABLE }, 503);
  }
  if (!previewHostAllowed(request)) return reply({ error: 'Preview Host is not allowed.' }, 403);
  if (request.nextUrl.searchParams.has('launch')) {
    return reply({ error: 'Preview launch is invalid, expired or already used. Start a new preview from VS Code.' }, 401);
  }
  if (!previewSessionAllowed(request)) return reply({ error: 'Open this preview using the private launch link from VS Code.' }, 401);
  if (!sameOrigin(request)) return reply({ error: 'Origin is not allowed.' }, 403);
  const { id } = await context.params;
  const example = await previewIntakes.load(id);
  if (!example) return reply({ error: 'Unknown or invalid form.' }, 404);
  if (!acceptsNewRecords(example.definition)) return reply({ error: 'This page shows records only. It does not accept new ones.' }, 403);
  const requestedField = request.nextUrl.searchParams.get('field');
  const fields = example.definition.fields.filter((field) => field.kind === 'file'
    && (requestedField === null || field.id === requestedField));
  if (!fields.length) return reply({ error: 'This form has no such file field.' }, 422);
  // Cached clients may only supply the field in the body. Their early bound is the largest
  // file field on this form; after parsing we always enforce the selected field's exact cap.
  const bodyCap = Math.min(UPLOAD_BODY_CAP, Math.max(...fields.map(fileSizeLimit)) + MULTIPART_ALLOWANCE);
  const tooLarge = bodyCap < UPLOAD_BODY_CAP ? FIELD_TOO_LARGE : 'That upload is larger than this portal allows.';
  const declared = Number(request.headers.get('content-length') ?? '0');
  if (declared > bodyCap) return reply({ error: tooLarge }, 413);
  if (activeUploads >= MAX_ACTIVE_UPLOADS) return reply({ error: 'The portal is receiving too many files. Try uploading again shortly.' }, 503);
  if (stagingFull()) return reply({ error: WAITING_UPLOADS }, 429);
  if (deployMode()) {
    const retryAfter = uploadLimiter.admit(id, process.env.FMWEB_INTAKE_MAX_PER_MINUTE);
    if (retryAfter) return reply({ error: 'This form has received too many uploads. Try again in a minute.' }, 429,
      { 'Retry-After': String(retryAfter) });
  }

  activeUploads += 1;
  try {
    const form = await cappedForm(request, bodyCap);
    if (form === 'too-large') return reply({ error: tooLarge }, 413);
    if (form === 'timed-out') return reply({ error: 'The upload took too long. Try again.' }, 408);
    if (!form) return reply({ error: 'Send the file as form data.' }, 415);
    const fieldId = form.get('field');
    // One file, never the first of several: a request that carries two file parts is refused
    // rather than taking one of them and leaving the other in the air. Only the part named
    // "file" is the upload, the way it always was: a file that arrives under another name is
    // not the upload, and a request that carries one is refused too.
    const files = form.getAll('file').filter((value): value is File => typeof value !== 'string');
    if (files.length !== 1) return reply({ error: 'Send one file.' }, 400);
    const file = files[0]!;
    const field = fields.find((candidate) => candidate.id === fieldId);
    if (!field) return reply({ error: 'This form has no such file field.' }, 422);
    // File.size comes from the multipart parser, after the body has been read under the cap.
    if (file.size > fileSizeLimit(field)) return reply({ error: FIELD_TOO_LARGE }, 422);
    const outcome = stageUpload(example.definition, fieldId,
      { name: file.name, type: file.type, bytes: await file.arrayBuffer() });
    if (outcome.status === 'refused') {
      if (outcome.reason === 'full') return reply({ error: WAITING_UPLOADS }, 429);
      const messages = {
        'no-field': 'This form has no such file field.',
        'too-large': FIELD_TOO_LARGE,
        'wrong-type': 'That file type is not one this form allows.',
        'empty': 'The file was empty.',
        'shaped': 'The file could not be accepted.'
      };
      return reply({ error: messages[outcome.reason] }, 422);
    }
    return reply({ status: 'ok', token: outcome.token }, 201);
  } finally {
    activeUploads -= 1;
  }
}
