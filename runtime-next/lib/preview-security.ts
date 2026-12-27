// fmweb-managed: runtime template v27. Preview session security; keep this file identical to the shipped template.
// Server only: never import this module from a client component.
import { createHash, timingSafeEqual } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import type { NextRequest } from 'next/server';
import { dataApiConfig, INSECURE_DATA_API, readDataApiConfig } from './filemaker-data-api';
import { staffConfigError } from './staff-session';
import {
  frameAncestorsCsp,
  intakeEmbeddingsFile,
  MAX_EMBEDDING_BYTES,
  parseIntakeEmbeddingConfig,
  protectiveHeaders
} from './protective-headers.mjs';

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

async function readIntakeEmbeddingOrigins(intakeId: string): Promise<string[] | undefined> {
  try {
    const filename = intakeEmbeddingsFile();
    const info = await lstat(filename);
    if (!info.isFile() || info.isSymbolicLink() || info.size > MAX_EMBEDDING_BYTES) return undefined;
    const handle = await open(
      filename,
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
    );
    try {
      const opened = await handle.stat();
      if (!opened.isFile() || opened.size > MAX_EMBEDDING_BYTES) return undefined;
      const buffer = Buffer.alloc(MAX_EMBEDDING_BYTES + 1);
      let length = 0;
      while (length < buffer.length) {
        const { bytesRead } = await handle.read(buffer, length, buffer.length - length, null);
        if (!bytesRead) break;
        length += bytesRead;
      }
      if (length > MAX_EMBEDDING_BYTES) return undefined;
      const parsed = parseIntakeEmbeddingConfig(buffer.subarray(0, length).toString('utf8'), {
        allowLoopbackHttp: process.env.FMWEB_ALLOW_LOOPBACK_EMBED === '1'
      });
      return parsed.ok && Object.hasOwn(parsed.intakes, intakeId) ? parsed.intakes[intakeId] : undefined;
    } finally {
      await handle.close();
    }
  } catch {
    return undefined;
  }
}

/**
 * One framing policy for every response. Only a published (never private-preview) GET/HEAD of an
 * opted-in /intake/<id> document omits X-Frame-Options and names its exact configured HTTPS
 * parents in frame-ancestors; every other route and error keeps DENY and frame-ancestors 'none'.
 */
export async function portalResponseHeaders(
  request: NextRequest,
  allowEmbedding = false
): Promise<Record<string, string>> {
  const deployed = deployMode();
  const base = request.nextUrl.protocol === 'https:' && deployed
    ? { ...protectiveHeaders, 'Strict-Transport-Security': 'max-age=31536000' }
    : { ...protectiveHeaders };
  if (!allowEmbedding || !deployed || (request.method !== 'GET' && request.method !== 'HEAD')) return base;
  const match = /^\/intake\/([a-z][a-z0-9_-]{0,63})\/?$/.exec(request.nextUrl.pathname);
  if (!match) return base;
  const origins = await readIntakeEmbeddingOrigins(match[1]!);
  if (!origins) return base;
  const headers: Record<string, string> = {
    ...base,
    'Content-Security-Policy': frameAncestorsCsp(origins)
  };
  delete headers['X-Frame-Options'];
  return headers;
}

/** True when the server-side account is named but incomplete: a deployment half-configured. */
export function deployConfigIncomplete(): boolean {
  return deployConfigError() !== undefined;
}

export const PORTAL_UNAVAILABLE = 'This portal is temporarily unavailable. Try again later.';

/** Safe deployment diagnostics for the staff API and the server log. */
export function deployConfigError(): string | undefined {
  // The staff addresses come first: two accounts that share one address is a setting the
  // portal refuses to run with, and the operator has to be told why before anything else.
  const staffError = staffConfigError();
  if (staffError) return staffError;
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
