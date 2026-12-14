import type { NextRequest } from 'next/server';
import { previewIntakes } from '../../../../../../lib/intake-registry';
import { portalDetail, portalView } from '../../../../../../lib/portal-views';
import { deployConfigIncomplete, deployMode, PORTAL_UNAVAILABLE, previewHostAllowed, previewSessionAllowed } from '../../../../../../lib/preview-security';
import { recordReadRetryAfter } from '../../../../../../lib/intake-rate-limit';
import { staffSignedIn } from '../../../../../../lib/staff-session';
import { portalSourceFor } from '../../../../../../lib/portal-source';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const reply = (value: object, status: number, headers: Record<string, string> = {}) =>
  Response.json(value, { status, headers: { 'Cache-Control': 'no-store', ...headers } });

/**
 * One record the definition permits. A record outside the rules, or one whose identifier is not
 * an identifier, is absent here whatever the link says.
 */
export async function GET(request: NextRequest,
  context: { params: Promise<{ id: string; recordId: string }> }): Promise<Response> {
  if (deployConfigIncomplete()) {
    return reply({ error: PORTAL_UNAVAILABLE }, 503);
  }
  if (!previewHostAllowed(request)) return reply({ error: 'Preview Host is not allowed.' }, 403);
  if (!previewSessionAllowed(request)) return reply({ error: 'Preview session is required.' }, 401);
  // A deployed portal answers anyone, and each admitted read may walk the form's records in
  // FileMaker. One shared budget keeps a loop from turning public reads into unbounded walks.
  // The preview is loopback-only and is not limited.
  if (deployMode()) {
    const retryAfter = recordReadRetryAfter();
    if (retryAfter > 0) {
      return reply({ error: 'Too many record requests. Try again shortly.' }, 429, {
        'Retry-After': String(retryAfter)
      });
    }
  }
  const { id, recordId } = await context.params;
  const example = await previewIntakes.load(id);
  if (!example) return reply({ error: 'Unknown or invalid form.' }, 404);
  if (!example.definition.views?.detail) return reply({ error: 'No such record.' }, 404);
  const view = portalView(example.definition, 'detail');
  if (view.access === 'staff' && !staffSignedIn(request)) {
    return reply({ error: 'Staff sign-in is required.' }, 401);
  }
  const source = portalSourceFor(example.definition, example.layout.fmLayoutName ?? '', 'detail');
  if (!source) return reply({ error: PORTAL_UNAVAILABLE }, 503);
  const outcome = await portalDetail(example.definition, source, recordId);
  if (outcome.status === 'uncertain') return reply({ error: 'The record could not be read.' }, 502);
  if (outcome.status === 'not-found') return reply({ error: 'No such record.' }, 404);
  return reply(outcome, 200);
}
