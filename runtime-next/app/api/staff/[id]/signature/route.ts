// fmweb-managed: runtime template v27. Keep this file identical to the shipped template.
// One saved signature, for signed-in staff who may open this view. The portal fetches it with its
// own account, so showing it needs no FileMaker sign-in or token in the browser.
import type { NextRequest } from 'next/server';
import { previewIntakes } from '../../../../../lib/intake-registry';
import { deployConfigError, previewHostAllowed, previewSessionAllowed } from '../../../../../lib/preview-security';
import { staffAccounts } from '../../../../../lib/staff-session';
import { staffViewAccess } from '../../../../../lib/staff-workspaces';
import { dataApiConfig, dataApiReadContainer } from '../../../../../lib/filemaker-data-api';
import { deployStaffGet } from '../../../../../lib/filemaker-deploy';
import { SIGNATURE_BYTES, signaturePicture } from '../../../../../lib/file-upload';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const refuse = (error: string, status: number) =>
  Response.json({ error }, { status, headers: { 'Cache-Control': 'no-store' } });

export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }): Promise<Response> {
  if (deployConfigError()) return refuse('Staff review is temporarily unavailable.', 503);
  if (!previewHostAllowed(request)) return refuse('Preview Host is not allowed.', 403);
  if (!previewSessionAllowed(request)) return refuse('Preview session is required.', 401);
  const { id } = await context.params;
  const example = await previewIntakes.load(id);
  if (!example) return refuse('Unknown or invalid form.', 404);
  const accounts = staffAccounts();
  if (!accounts.length) return refuse('Staff review is not enabled for this preview.', 503);
  const access = await staffViewAccess(request, id, accounts);
  if (access.status === 'unauthenticated') return refuse('Staff sign-in is required.', 401);
  if (access.status === 'invalid') return refuse('Staff review is temporarily unavailable.', 503);
  if (access.status === 'forbidden') return refuse('This account does not have access to this staff view.', 403);
  // Only a signature question is served: any other upload stays a file staff open in FileMaker.
  const field = example.definition.fields.find((candidate) =>
    candidate.id === request.nextUrl.searchParams.get('field') && candidate.signature);
  const deployment = dataApiConfig();
  const layout = example.layout.fmLayoutName;
  if (!field || !deployment || !layout) return refuse('No signature to show.', 404);
  // The link comes from the record just read, never from the request.
  const found = await deployStaffGet(deployment, layout, [field], request.nextUrl.searchParams.get('record') ?? '');
  if (found.status === 'uncertain') return refuse('The signature could not be read.', 502);
  const link = found.status === 'ok' ? found.record.values[field.fmFieldName] : undefined;
  if (!link) return refuse('No signature to show.', 404);
  const bytes = await dataApiReadContainer(deployment, link, SIGNATURE_BYTES);
  if (!bytes || !signaturePicture(bytes)) return refuse('The signature could not be read.', 502);
  return new Response(new Uint8Array(bytes), {
    status: 200,
    headers: {
      'Content-Type': 'image/png',
      'Content-Disposition': 'inline; filename="signature.png"',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store'
    }
  });
}
