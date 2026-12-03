import type { NextRequest } from 'next/server';
import { previewIntakes } from '../../../../../../lib/intake-registry';
import { portalDetail, portalView } from '../../../../../../lib/portal-views';
import { deployConfigIncomplete, previewHostAllowed, previewSessionAllowed } from '../../../../../../lib/preview-security';
import { staffSessionAllowed } from '../../../../../../lib/staff-session';
import { portalSourceFor } from '../../../../../../lib/portal-source';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const reply = (value: object, status: number) => Response.json(value, { status, headers: { 'Cache-Control': 'no-store' } });

/**
 * One record the definition permits. A record outside the rules, or one whose identifier is not
 * an identifier, is absent here whatever the link says.
 */
export async function GET(request: NextRequest,
  context: { params: Promise<{ id: string; recordId: string }> }): Promise<Response> {
  if (deployConfigIncomplete()) {
    return reply({ error: 'The deployment account is incomplete. Set every FMWEB_DATA_ name on the host.' }, 503);
  }
  if (!previewHostAllowed(request)) return reply({ error: 'Preview Host is not allowed.' }, 403);
  if (!previewSessionAllowed(request)) return reply({ error: 'Preview session is required.' }, 401);
  const { id, recordId } = await context.params;
  const example = await previewIntakes.load(id);
  if (!example) return reply({ error: 'Unknown or invalid form.' }, 404);
  if (!example.definition.views?.detail) return reply({ error: 'No such record.' }, 404);
  const view = portalView(example.definition, 'detail');
  if (view.access === 'staff' && !staffSessionAllowed(request, process.env.FMWEB_STAFF_SECRET)) {
    return reply({ error: 'Staff sign-in is required.' }, 401);
  }
  const source = portalSourceFor(example.definition, example.layout.fmLayoutName ?? '', 'detail');
  if (!source) return reply({ error: 'The deployment account is incomplete. Set every FMWEB_DATA_ name on the host.' }, 503);
  const outcome = await portalDetail(example.definition, source, recordId);
  if (outcome.status === 'uncertain') return reply({ error: 'The record could not be read.' }, 502);
  if (outcome.status === 'not-found') return reply({ error: 'No such record.' }, 404);
  return reply(outcome, 200);
}
