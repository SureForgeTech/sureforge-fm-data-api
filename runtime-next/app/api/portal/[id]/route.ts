import type { NextRequest } from 'next/server';
import { previewIntakes } from '../../../../lib/intake-registry';
import { portalSourceFor } from '../../../../lib/portal-source';
import { portalList, portalView } from '../../../../lib/portal-views';
import { deployConfigIncomplete, deployMode, PORTAL_UNAVAILABLE, previewHostAllowed, previewSessionAllowed } from '../../../../lib/preview-security';
import { recordReadRetryAfter } from '../../../../lib/intake-rate-limit';
import { staffSignedIn } from '../../../../lib/staff-session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const reply = (value: object, status: number, headers: Record<string, string> = {}) =>
  Response.json(value, { status, headers: { 'Cache-Control': 'no-store', ...headers } });

/**
 * The list of records the definition permits. The request names a page and a search phrase -
 * never fields, rules or a layout, so there is nothing here to widen. A staff-only view needs
 * the staff session the staff area hands out.
 */
export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }): Promise<Response> {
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
  const { id } = await context.params;
  const example = await previewIntakes.load(id);
  if (!example) return reply({ error: 'Unknown or invalid form.' }, 404);
  // The page answers 404 for a form without record pages; the API answers the same.
  if (!example.definition.views?.list) return reply({ error: 'Unknown or invalid form.' }, 404);
  const view = portalView(example.definition, 'list');
  if (view.access === 'staff' && !staffSignedIn(request)) {
    return reply({ error: 'Staff sign-in is required.' }, 401);
  }
  const source = portalSourceFor(example.definition, example.layout.fmLayoutName ?? '', 'list');
  if (!source) return reply({ error: PORTAL_UNAVAILABLE }, 503);
  const query = request.nextUrl.searchParams;
  const parsed = Number(query.get('page') ?? '1');
  const outcome = await portalList(example.definition, 'list', source,
    { page: Number.isInteger(parsed) ? parsed : 1, q: query.get('q') ?? '' });
  if (outcome.status === 'uncertain') return reply({ error: 'The records could not be read.' }, 502);
  return reply(outcome, 200);
}
