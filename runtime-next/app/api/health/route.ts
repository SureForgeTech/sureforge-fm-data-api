// fmweb-managed: runtime template v27. Keep this file identical to the shipped template.
import { deployMode } from '../../../lib/preview-security';

export const dynamic = 'force-dynamic';

export function GET(): Response {
  // Preview requests still have to pass the proxy's private session gate.
  const ok = Boolean(process.env.FMWEB_PREVIEW_SESSION) || deployMode();
  return Response.json({ ok, version: process.env.FMWEB_BUILD_RELEASE_VERSION ?? 'unknown' }, {
    status: ok ? 200 : 503,
    headers: { 'Cache-Control': 'no-store' }
  });
}
