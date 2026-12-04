import type { NextRequest } from 'next/server';
import { previewIntakes } from '../../../../../lib/intake-registry';
import { stageUpload, UPLOAD_BODY_CAP } from '../../../../../lib/file-upload';
import { deployConfigIncomplete, previewHostAllowed, previewSessionAllowed, sameOrigin } from '../../../../../lib/preview-security';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const reply = (value: object, status: number) => Response.json(value, { status, headers: { 'Cache-Control': 'no-store' } });

/** Read the body under the cap, then parse it: nothing unbounded ever reaches the parser. */
async function cappedForm(request: NextRequest): Promise<FormData | undefined | 'too-large'> {
  const reader = request.body?.getReader();
  if (!reader) return undefined;
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > UPLOAD_BODY_CAP) { await reader.cancel().catch(() => undefined); return 'too-large'; }
      chunks.push(value);
    }
  } catch {
    return undefined;
  }
  const contentType = request.headers.get('content-type') ?? '';
  const parsed = await new Request('http://upload.invalid/', {
    method: 'POST', headers: { 'content-type': contentType }, body: Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)))
  }).formData().catch(() => undefined);
  return parsed;
}

/**
 * One file, staged for the submission that follows. The bounds are the field's own - set by the
 * developer and enforced here, never in the browser - and the staged bytes are never served
 * back to the public: they go to the container through the deployment's account.
 */
export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }): Promise<Response> {
  if (deployConfigIncomplete()) {
    return reply({ error: 'The deployment account is incomplete. Set every FMWEB_DATA_ names on the host.' }, 503);
  }
  if (!previewHostAllowed(request)) return reply({ error: 'Preview Host is not allowed.' }, 403);
  if (!previewSessionAllowed(request)) return reply({ error: 'Preview session is required.' }, 401);
  if (!sameOrigin(request)) return reply({ error: 'Origin is not allowed.' }, 403);
  const { id } = await context.params;
  const example = await previewIntakes.load(id);
  if (!example) return reply({ error: 'Unknown or invalid form.' }, 404);
  // The body is read under a cap before anything is held: a request cannot ask this process
  // to buffer more than the largest file any form allows.
  const declared = Number(request.headers.get('content-length') ?? '0');
  if (declared > UPLOAD_BODY_CAP) return reply({ error: 'That upload is larger than this portal allows.' }, 413);
  const form = await cappedForm(request);
  if (form === 'too-large') return reply({ error: 'That upload is larger than this portal allows.' }, 413);
  if (!form) return reply({ error: 'Send the file as form data.' }, 415);
  const fieldId = form.get('field');
  const file = form.get('file');
  if (!file || typeof file === 'string') return reply({ error: 'Send one file.' }, 400);
  // The size is read from the bytes themselves: a declared size is not a size.
  const bytes = Buffer.from(await file.arrayBuffer());
  const outcome = stageUpload(example.definition, fieldId,
    { name: file.name, type: file.type, size: bytes.length, bytes });
  if (outcome.status === 'refused') {
    const messages: Record<string, string> = {
      'no-field': 'This form has no such file field.',
      'too-large': 'That file is larger than this form allows.',
      'wrong-type': 'That file type is not one this form allows.',
      'empty': 'The file was empty.',
      'shaped': 'The file could not be accepted.'
    };
    return reply({ error: messages[outcome.reason] }, 422);
  }
  return reply({ status: 'ok', token: outcome.token }, 201);
}
