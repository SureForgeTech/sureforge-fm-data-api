import type { NextRequest } from 'next/server';
import { previewIntakes } from '../../../../../lib/intake-registry';
import { stageUpload } from '../../../../../lib/file-upload';
import { deployConfigIncomplete, previewHostAllowed, previewSessionAllowed, sameOrigin } from '../../../../../lib/preview-security';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const reply = (value: object, status: number) => Response.json(value, { status, headers: { 'Cache-Control': 'no-store' } });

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
  const form = await request.formData().catch(() => undefined);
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
