// fmweb-managed: runtime template v27. Keep this file identical to the shipped template.
import { deployConfigError, deployMode } from '../../../lib/preview-security';

export const dynamic = 'force-dynamic';

/** The configuration error this process has already told the host log about. */
let reported: string | undefined;

export function GET(): Response {
  // A setting the portal refuses to run with is reported here, so the deployment's own
  // health check says so at start instead of the portal serving something half configured.
  // The answer stays the generic one it has always been: the reason goes to the host log,
  // not to whoever calls the health endpoint.
  const configError = deployConfigError();
  if (configError && configError !== reported) {
    reported = configError;
    console.error('fmweb: ' + configError);
  }
  // Preview requests still have to pass the proxy's private session gate.
  const ok = !configError && (Boolean(process.env.FMWEB_PREVIEW_SESSION) || deployMode());
  return Response.json({ ok, version: process.env.FMWEB_BUILD_RELEASE_VERSION ?? 'unknown' }, {
    status: ok ? 200 : 503,
    headers: { 'Cache-Control': 'no-store' }
  });
}
