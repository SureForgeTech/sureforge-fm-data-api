// fmweb-managed: runtime template v27. Keep this file identical to the shipped template.
import { deployConfigError, deployMode } from '../../../lib/preview-security';

export const dynamic = 'force-dynamic';

export function GET(): Response {
  // A setting the portal refuses to run with is reported here, so the deployment's own
  // health check says so at start instead of the portal serving something half configured.
  const configError = deployConfigError();
  // Preview requests still have to pass the proxy's private session gate.
  const ok = !configError && (Boolean(process.env.FMWEB_PREVIEW_SESSION) || deployMode());
  return Response.json({
    ok,
    version: process.env.FMWEB_BUILD_RELEASE_VERSION ?? 'unknown',
    ...(configError ? { error: configError } : {})
  }, {
    status: ok ? 200 : 503,
    headers: { 'Cache-Control': 'no-store' }
  });
}
