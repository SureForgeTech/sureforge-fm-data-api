// fmweb-managed: runtime template v27. Preview session security; keep this file identical to the shipped template.
import { NextRequest, NextResponse } from 'next/server';
import { INSECURE_DATA_API } from './lib/filemaker-data-api';
import { previewIntakes } from './lib/intake-registry';
import { validRecordId } from './lib/portal-views';
import { recordReadRetryAfter } from './lib/intake-rate-limit';
import { consumeLaunchCode, deployConfigError, deployMode, PORTAL_UNAVAILABLE, portalResponseHeaders, previewHostAllowed, previewSessionAllowed, SESSION_COOKIE } from './lib/preview-security';

/**
 * Charge only a saved public view that the corresponding page or API can open.
 * Keep counting at the proxy so the pages and API routes use one process budget.
 */
async function classifyRecordRead(request: NextRequest): Promise<boolean | 'capacity'> {
  const match = /^\/(api\/)?portal\/([^/]+)(?:\/record\/([^/]+))?\/?$/.exec(request.nextUrl.pathname);
  if (!match) return false;
  const [, api, formSegment, recordSegment] = match;
  // OPTIONS never reads records. JSON handlers read only on GET/HEAD, while Next
  // can render the dynamic HTML pages on other methods.
  if (request.method === 'OPTIONS' || (api && request.method !== 'GET' && request.method !== 'HEAD')) return false;

  let id: string;
  let kind: 'list' | 'detail' = 'list';
  try {
    id = decodeURIComponent(formSegment!);
    if (recordSegment !== undefined) {
      if (!validRecordId(decodeURIComponent(recordSegment))) return false;
      kind = 'detail';
    }
  } catch {
    return false;
  }
  const form = await previewIntakes.loadForAdmission(id);
  if (form === 'capacity') return form;
  return form?.definition.views?.[kind]?.access === 'public';
}

export const config = {
  // Next buffers request bodies before routing through the proxy. The upload handler checks
  // the same preview gates itself and must see the stream first to enforce its own limits.
  matcher: '/((?!api/intake/[^/]+/upload/?$).*)'
};

/** Requests reaching this proxy require the private preview session.
 * Next dev handles HMR and some /__nextjs_* endpoints before application routing, so they
 * never reach this proxy - preview-server.mjs gates every request and every upgrade, HMR
 * included, before Next sees it. The dev server stays loopback-only.
 */
export async function proxy(request: NextRequest): Promise<NextResponse> {
  let response: NextResponse;
  const pathname = request.nextUrl.pathname;
  const configError = deployConfigError();
  if (request.method === 'GET' && pathname === '/api/health' && !process.env.FMWEB_PREVIEW_SESSION) {
    response = NextResponse.next();
  } else if (configError === INSECURE_DATA_API) {
    if (pathname.startsWith('/api/')) {
      const error = /^\/api\/staff\/[^/]+\/?$/.test(pathname) ? configError : PORTAL_UNAVAILABLE;
      response = NextResponse.json({ error }, { status: 503 });
    } else {
      response = new NextResponse(PORTAL_UNAVAILABLE, { status: 503 });
    }
  } else if (!previewHostAllowed(request)) {
    response = new NextResponse('Preview Host is not allowed.', { status: 403 });
  } else if (request.nextUrl.searchParams.has('launch')) {
    if (await consumeLaunchCode(request)) {
      // Construct from the checked Host, never from forwarded headers.
      response = NextResponse.redirect(new URL('/', `http://${request.headers.get('host')}`), 303);
      response.cookies.set(SESSION_COOKIE, process.env.FMWEB_PREVIEW_SESSION!, {
        httpOnly: true, sameSite: 'strict', path: '/'
      });
    } else {
      response = new NextResponse('Preview launch is invalid, expired or already used. Start a new preview from VS Code.', { status: 401 });
    }
  } else if (!previewSessionAllowed(request)) {
    response = new NextResponse('Open this preview using the private launch link from VS Code.', { status: 401 });
  } else {
    const admission = deployMode() && await classifyRecordRead(request);
    const retryAfter = admission === 'capacity' ? 1 : admission ? recordReadRetryAfter() : 0;
    if (retryAfter > 0) {
      const status = admission === 'capacity' ? 503 : 429;
      const error = status === 503 ? 'Record pages are temporarily busy. Try again shortly.' : 'Too many record requests. Try again shortly.';
      const headers = { 'Retry-After': String(retryAfter) };
      response = pathname.startsWith('/api/')
        ? NextResponse.json({ error }, { status, headers })
        : new NextResponse(error, { status, headers });
    } else {
      response = NextResponse.next();
    }
  }
  response.headers.set('Cache-Control', 'no-store');
  const headers = await portalResponseHeaders(request, response.status === 200);
  for (const [name, value] of Object.entries(headers)) response.headers.set(name, value);
  if (!('X-Frame-Options' in headers)) response.headers.delete('X-Frame-Options');
  return response;
}
