// fmweb-managed: runtime template v26. Preview session security; keep this file identical to the shipped template.
// Server only: never import this module from a client component.
import { createHash, timingSafeEqual } from 'node:crypto';
import { open } from 'node:fs/promises';
import type { NextRequest } from 'next/server';
import { dataApiConfig, INSECURE_DATA_API, readDataApiConfig } from './filemaker-data-api';
import { protectiveHeaders } from './protective-headers.mjs';

export const SESSION_COOKIE = 'fmweb_preview';
const digest = (value: string) => createHash('sha256').update(value).digest();
const equal = (value: string | undefined, expected: string | undefined) =>
  Boolean(value && expected && timingSafeEqual(digest(value), digest(expected)));

/**
 * A deployed portal has no preview session and no loopback host: it is reached over HTTPS by
 * the people the form serves. The marker is the server-side account being COMPLETE - the same
 * test the adapters use - and without it nothing here changes: the private preview keeps its
 * host and session gates exactly as they were. A half-configured account is not a deployment;
 * the routes say so rather than falling back to invented data.
 */
export function deployMode(environment: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return !environment.FMWEB_PREVIEW_SESSION && dataApiConfig(environment) !== undefined;
}

export function portalResponseHeaders(request: NextRequest): Record<string, string> {
  return request.nextUrl.protocol === 'https:' && deployMode()
    ? { ...protectiveHeaders, 'Strict-Transport-Security': 'max-age=31536000' }
    : { ...protectiveHeaders };
}

/** True when the server-side account is named but incomplete: a deployment half-configured. */
export function deployConfigIncomplete(): boolean {
  return deployConfigError() !== undefined;
}

export const PORTAL_UNAVAILABLE = 'This portal is temporarily unavailable. Try again later.';

/** Safe deployment diagnostics for the staff API and the server log. */
export function deployConfigError(): string | undefined {
  if (process.env.FMWEB_PREVIEW_SESSION) return undefined;
  const named = ['FMWEB_DATA_API_URL', 'FMWEB_DATA_DATABASE', 'FMWEB_DATA_USERNAME', 'FMWEB_DATA_PASSWORD']
    .some((name) => Boolean(process.env[name]));
  if (!named) return undefined;
  const config = readDataApiConfig();
  if (config === 'insecure-http') return INSECURE_DATA_API;
  if (!config) return 'The deployment account is incomplete. Check the FileMaker Data API settings on the host.';
  return undefined;
}

/** A post must come from the page it serves, over whatever scheme the deployment uses. */
export function sameOrigin(request: NextRequest): boolean {
  const origin = request.headers.get('origin') ?? '';
  // The host header, or the request's own host when a caller (or a harness) omits it: both are
  // the host the page was served from.
  const host = request.headers.get('host') ?? new URL(request.url).host;
  try {
    return origin !== '' && new URL(origin).host === host;
  } catch {
    return false;
  }
}

export function previewHostAllowed(request: NextRequest): boolean {
  return deployMode() || ['127.0.0.1:3000', 'localhost:3000'].includes(request.headers.get('host') ?? '');
}

export function previewSessionAllowed(request: NextRequest): boolean {
  return deployMode() || equal(request.cookies.get(SESSION_COOKIE)?.value, process.env.FMWEB_PREVIEW_SESSION);
}

/** Exclusive creation survives dev recompilation and makes redemption atomic across workers. */
export async function consumeLaunchCode(request: NextRequest): Promise<boolean> {
  if (request.method !== 'GET' || request.nextUrl.pathname !== '/' ||
      !equal(request.nextUrl.searchParams.get('launch') ?? undefined, process.env.FMWEB_LAUNCH_CODE) ||
      !Number.isFinite(Number(process.env.FMWEB_LAUNCH_EXPIRES)) ||
      Date.now() >= Number(process.env.FMWEB_LAUNCH_EXPIRES) ||
      !process.env.FMWEB_LAUNCH_STATE || !process.env.FMWEB_PREVIEW_SESSION) return false;
  try {
    const file = await open(process.env.FMWEB_LAUNCH_STATE, 'wx', 0o600);
    await file.close();
    return true;
  } catch {
    return false;
  }
}
