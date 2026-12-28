// fmweb-managed: runtime template v27. Keep this file identical to the shipped template.
import type { NextRequest } from 'next/server';
import { acceptsNewRecords, intakePages, intakePath, validateIntakePage } from '@fmweb/shared';
import { previewIntakes } from '../../../../../lib/intake-registry';
import { IntakeRateLimiter } from '../../../../../lib/intake-rate-limit';
import { dataApiConfig } from '../../../../../lib/filemaker-data-api';
import { deployConfigIncomplete, PORTAL_UNAVAILABLE, previewHostAllowed, previewSessionAllowed, sameOrigin } from '../../../../../lib/preview-security';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
// The body cap is the submission's own: a page check carries the answers it reads, and the
// limit that keeps a submission small keeps a check small.
const BODY_CAP = 32768;
// The page check reads no record and writes none, so it keeps a budget of its own: the limit
// the operator set guards the FileMaker write, and a visitor who walks through five pages
// must not spend that budget before the submission that matters.
const limiter = new IntakeRateLimiter();

export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }): Promise<Response> {
  const reply = (value: object, status: number, headers: Record<string, string> = {}) =>
    Response.json(value, { status, headers: { 'Cache-Control': 'no-store', ...headers } });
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
        if (length > BODY_CAP) { await reader.cancel().catch(() => undefined); return reply({ error: 'Submission is too large.' }, 413); }
        body += decoder.decode(value, { stream: true });
      }
      body += decoder.decode();
    }
    const input: unknown = JSON.parse(body);
    if (!input || typeof input !== 'object' || Array.isArray(input)) return reply({ error: 'Invalid page check.' }, 400);
    const asked = input as { pageId?: unknown; values?: unknown };
    if (typeof asked.pageId !== 'string') return reply({ error: 'Invalid page check.' }, 400);
    const values = asked.values;
    if (!values || typeof values !== 'object' || Array.isArray(values)) return reply({ error: 'Invalid page check.' }, 400);
    const answers = values as Record<string, unknown>;
    if (dataApiConfig()) {
      const retryAfter = limiter.admit(id, process.env.FMWEB_INTAKE_MAX_PER_MINUTE);
      if (retryAfter) return reply({ error: 'This form is receiving too many requests. Wait a moment and try again.' },
        429, { 'Retry-After': String(retryAfter) });
    }
    // The page the answers reach, not the page the request names. A page the walk skips
    // contributes nothing to the write - the final submission drops it whole, without a word -
    // so there is nothing on it to refuse. A page this form does not have is no page at all.
    const form = example.definition;
    if (!intakePages(form).some((candidate) => candidate.id === asked.pageId)) {
      return reply({ valid: false, errors: [{ code: 'shape', message: 'This form has no such page.' }] }, 422);
    }
    if (!intakePath(form, answers).some((candidate) => candidate.id === asked.pageId)) return reply({ valid: true }, 200);
    // The same validator the final submission runs, over this page alone. What the rules hide
    // is decided here from the definition and the answers: a request that claims a field is
    // hidden does not make it hidden.
    const checked = validateIntakePage(form, answers, asked.pageId);
    if (checked.valid) return reply({ valid: true }, 200);
    return reply({ valid: false, errors: checked.errors }, 422);
  } catch {
    return reply({ error: 'Invalid JSON submission.' }, 400);
  }
}
