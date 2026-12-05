// fmweb-managed: runtime template v25. Preview session security; keep this file identical to the shipped template.
import { NextRequest, NextResponse } from 'next/server';
import { INSECURE_DATA_API } from './lib/filemaker-data-api';
import { previewIntakes } from './lib/intake-registry';
import { consumeLaunchCode, deployConfigError, PORTAL_UNAVAILABLE, previewHostAllowed, previewSessionAllowed, SESSION_COOKIE } from './lib/preview-security';

async function staffPortalPage(pathname: string): Promise<boolean> {
  const match = /^\/portal\/([^/]+)(\/record\/[^/]+)?\/?$/.exec(pathname);
  if (!match) return false;
  let id: string;
  try { id = decodeURIComponent(match[1]!); }
  catch { return false; } // An invalid route parameter cannot name a form.
  const views = (await previewIntakes.load(id))?.definition.views;
  return (match[2] ? views?.detail : views?.list)?.access === 'staff';
}

/** Requests reaching this proxy require the private preview session.
 * Next dev handles HMR and some /__nextjs_* endpoints before application routing;
 * those endpoints are outside this cookie gate. The dev server stays loopback-only.
 */
export async function proxy(request: NextRequest): Promise<NextResponse> {
  let response: NextResponse;
  const pathname = request.nextUrl.pathname;
  let denyFraming = pathname === '/staff' || pathname.startsWith('/staff/');
  const configError = deployConfigError();
  if (configError === INSECURE_DATA_API) {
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
    response = NextResponse.next();
    denyFraming ||= await staffPortalPage(pathname);
  }
  response.headers.set('Cache-Control', 'no-store');
  response.headers.set('Referrer-Policy', 'no-referrer');
  if (denyFraming) {
    response.headers.set('X-Frame-Options', 'DENY');
    response.headers.set('Content-Security-Policy', "frame-ancestors 'none'");
  }
  return response;
}
