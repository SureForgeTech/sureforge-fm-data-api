// fmweb-managed: runtime template v27. Preview session security; keep this file identical to the shipped template.
import type { IntakePortalData } from '@fmweb/shared';
// Server only: never import this module from a client component.

export interface DataApiRecord {
  recordId: string;
  modId?: string;
  fieldData: Record<string, unknown>;
  portalData?: Record<string, unknown>;
}

/**
 * The deployment mode's server-side adapter: a small Data API client for the same handoff the
 * extension's bridge serves in the preview. It is the piece that lets a deployed portal work
 * with VS Code closed. The account behind it should be a dedicated, least-privilege one: the
 * browser never sees these credentials, and the operations here are deliberately few - create
 * one record, read records of one layout, edit one record with its version.
 *
 * Dates are sent and read as ISO 8601 (`dateformats` 2), matching the YYYY-MM-DD the forms validate.
 */
export interface DataApiConfig {
  /** e.g. https://fm.example.invalid/fmi/data/vLatest */
  endpoint: string;
  database: string;
  username: string;
  password: string;
}

let reportedInsecureEndpoint = false;
export const INSECURE_DATA_API = 'FileMaker Data API connection refused because FMWEB_DATA_API_URL uses plain HTTP. Use HTTPS, or set FMWEB_ALLOW_INSECURE_DATA_API=1 for a private network.';

export function dataApiConfig(environment: Readonly<Record<string, string | undefined>> = process.env): DataApiConfig | undefined {
  const result = readDataApiConfig(environment);
  return result === 'insecure-http' ? undefined : result;
}

export function readDataApiConfig(environment: Readonly<Record<string, string | undefined>> = process.env): DataApiConfig | 'insecure-http' | undefined {
  const endpoint = environment.FMWEB_DATA_API_URL ?? '';
  const database = environment.FMWEB_DATA_DATABASE ?? '';
  const username = environment.FMWEB_DATA_USERNAME ?? '';
  const password = environment.FMWEB_DATA_PASSWORD ?? '';
  if (!endpoint || !database || !username || !password) return undefined;
  // Request paths are appended to this root. Reject even empty query/fragment delimiters.
  if (endpoint !== endpoint.trim() || /[?#]/.test(endpoint)) return undefined;
  try {
    const url = new URL(endpoint);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return undefined;
    if (url.username || url.password) return undefined;
    if (url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
      && environment.FMWEB_ALLOW_INSECURE_DATA_API !== '1') {
      if (!reportedInsecureEndpoint) {
        console.error(INSECURE_DATA_API);
        reportedInsecureEndpoint = true;
      }
      return 'insecure-http';
    }
  } catch {
    return undefined;
  }
  return { endpoint: endpoint.replace(/\/+$/, ''), database, username, password };
}

type Fetch = typeof fetch;

const sessions = new Map<string, Promise<string>>();

/** Forget held sessions (the sign-in cache). Tests start from a signed-out client. */
export function resetDataApiSessions(): void {
  sessions.clear();
}

function sessionFor(key: string, config: DataApiConfig, fetchFn: Fetch, timeoutMs: number): Promise<string> {
  const held = sessions.get(key);
  if (held) return held;
  const opening = openSession(config, fetchFn, timeoutMs).catch((error: unknown) => {
    if (sessions.get(key) === opening) sessions.delete(key);
    throw error;
  });
  sessions.set(key, opening);
  return opening;
}

/** The Data API takes Basic only on the sign-in route; every other call spends the Bearer token. */
async function openSession(config: DataApiConfig, fetchFn: Fetch, timeoutMs: number): Promise<string> {
  const response = await fetchFn(
    `${config.endpoint}/databases/${encodeURIComponent(config.database)}/sessions`,
    {
      method: 'POST', cache: 'no-store', redirect: 'error',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Basic ${Buffer.from(`${config.username}:${config.password}`, 'utf8').toString('base64')}`
      },
      body: '{}',
      signal: AbortSignal.timeout(timeoutMs)
    }
  );
  const text = await response.text();
  if (!response.ok) {
    const failure = statusFailure(response);
    failure.code = messageCode(text);
    throw failure;
  }
  const parsed: unknown = text.length <= 65536 ? JSON.parse(text) : undefined;
  const token = parsed && typeof parsed === 'object' && !Array.isArray(parsed)
    ? (parsed as { response?: { token?: unknown } }).response?.token : undefined;
  if (typeof token !== 'string' || !token) {
    const failure = statusFailure(response);
    failure.message = 'FileMaker did not issue a session token.';
    if (parsed) failure.code = messageCode(text);
    throw failure;
  }
  return token;
}

function statusFailure(response: Response): Error & { status?: number; code?: string } {
  const failure = new Error(`FileMaker answered HTTP ${response.status}.`) as Error & { status?: number; code?: string };
  failure.status = response.status;
  return failure;
}

const REFUSAL_HELP: Record<string, [reason: string, nextStep: string]> = {
  '101': ['record missing', 'Refresh the record list.'],
  '102': ['field missing', 'Check whether a field was renamed and regenerate the portal if needed.'],
  '105': ['layout missing', 'Check whether the layout was renamed and regenerate the portal.'],
  '212': ['wrong account name or password', 'Check FMWEB_DATA_USERNAME and FMWEB_DATA_PASSWORD on the host.'],
  '306': ['record changed', 'Reload the record before editing it again.'],
  '401': ['no records found', 'Refresh the record list.'],
  '802': ['file closed or fmrest privilege missing', 'Open the file and check that the account’s privilege set includes fmrest.'],
  '952': ['session expired', 'Try again. The portal renews the session once when FileMaker returns HTTP 401.'],
  '956': ['no free Data API sessions', 'Free a Data API session on FileMaker Server and try again.']
};

function reportDataApiFailure(operation: string, error: unknown): void {
  // Only the short numeric code is safe to include. Upstream messages can contain record data.
  const code = (error as { code?: unknown } | null)?.code;
  const check = 'Check FileMaker Server and the portal’s Data API settings.';
  if (typeof code !== 'string' || !/^-?\d{1,4}$/.test(code) || code === '0') {
    console.error(`fmweb: The FileMaker request for ${operation} failed. ${check}`);
    return;
  }
  const help = REFUSAL_HELP[code];
  console.error(`fmweb: FileMaker refused ${operation} (code ${code}${help ? `: ${help[0]}` : ''}). ${help?.[1] ?? check}`);
}

/** The code in the body is what names a FileMaker refusal, whatever HTTP status carried it. */
function messageCode(text: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(text);
    const messages = parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as { messages?: unknown }).messages : undefined;
    const code = Array.isArray(messages) ? (messages[0] as { code?: unknown } | undefined)?.code : undefined;
    if (typeof code === 'number' && Number.isSafeInteger(code)) return String(code);
    return typeof code === 'string' && /^-?\d+$/.test(code) ? code : undefined;
  } catch {
    return undefined;
  }
}

async function send(
  config: DataApiConfig,
  method: 'GET' | 'POST' | 'PATCH',
  path: string,
  body: unknown,
  fetchFn: Fetch,
  timeoutMs: number,
  token: string
): Promise<Response> {
  // A file upload carries its own multipart framing: it travels as itself, never through JSON.
  const form = body instanceof FormData;
  return fetchFn(`${config.endpoint}${path}`, {
    method,
    cache: 'no-store',
    redirect: 'error',
    headers: {
      ...(body === undefined || form ? {} : { 'Content-Type': 'application/json' }),
      Authorization: `Bearer ${token}`
    },
    ...(body === undefined ? {} : { body: form ? body : JSON.stringify(body) }),
    signal: AbortSignal.timeout(timeoutMs)
  });
}

async function sendWithRetry(
  config: DataApiConfig,
  method: 'GET' | 'POST' | 'PATCH',
  path: string,
  body: unknown,
  fetchFn: Fetch,
  timeoutMs: number
): Promise<Response> {
  // One retry on a rejected token: the session may simply have aged off the server. A 401
  // proves the request was not authorised, so nothing was written and the retry is safe for a
  // write as much as for a read.
  const key = JSON.stringify([config.endpoint, config.database, config.username]);
  const session = sessionFor(key, config, fetchFn, timeoutMs);
  let response = await send(config, method, path, body, fetchFn, timeoutMs, await session);
  if (response.status === 401) {
    if (sessions.get(key) === session) sessions.delete(key);
    response = await send(config, method, path, body, fetchFn, timeoutMs, await sessionFor(key, config, fetchFn, timeoutMs));
  }
  return response;
}

async function call(
  config: DataApiConfig,
  method: 'GET' | 'POST' | 'PATCH',
  path: string,
  body: unknown,
  fetchFn: Fetch,
  timeoutMs: number,
  missing?: 'list' | 'record'
): Promise<Record<string, unknown> | undefined> {
  return read(await sendWithRetry(config, method, path, body, fetchFn, timeoutMs), missing);
}

async function read(response: Response, missing?: 'list' | 'record'): Promise<Record<string, unknown> | undefined> {
  const text = await response.text();
  const code = messageCode(text);
  // An uncoded 404 and a list with no matches are both empty results. A FileMaker code
  // otherwise takes precedence over the HTTP status.
  if (missing && response.status === 404 && (!code || code === '0')) return undefined;
  if (missing === 'list' && code === '401') return {};
  if (!response.ok) {
    const failure = statusFailure(response);
    failure.code = code;
    throw failure;
  }
  const parsed: unknown = text.length <= 4 * 1024 * 1024 ? JSON.parse(text) : undefined;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('FileMaker did not answer with Data API JSON.');
  const envelope = parsed as { response?: unknown };
  if (code !== '0') {
    const failure = new Error(`FileMaker refused the request (code ${code}).`);
    (failure as { code?: string }).code = code;
    throw failure;
  }
  return envelope.response && typeof envelope.response === 'object' && !Array.isArray(envelope.response)
    ? envelope.response as Record<string, unknown> : {};
}

function oneRecord(response: Record<string, unknown> | undefined): DataApiRecord | undefined {
  const rows = Array.isArray(response?.data) ? response.data as Array<Record<string, unknown>> : [];
  const row = rows[0];
  if (!row || typeof row.recordId !== 'string') return undefined;
  return {
    recordId: row.recordId,
    ...(typeof row.modId === 'string' ? { modId: row.modId } : {}),
    fieldData: row.fieldData && typeof row.fieldData === 'object' && !Array.isArray(row.fieldData)
      ? row.fieldData as Record<string, unknown> : {},
    ...(row.portalData && typeof row.portalData === 'object' && !Array.isArray(row.portalData) ? { portalData: row.portalData as Record<string, unknown> } : {})
  };
}

function records(response: Record<string, unknown> | undefined): DataApiRecord[] {
  const rows = Array.isArray(response?.data) ? response.data as Array<Record<string, unknown>> : [];
  const out: DataApiRecord[] = [];
  for (const row of rows.slice(0, 500)) {
    const record = oneRecord({ data: [row] });
    if (record) out.push(record);
  }
  return out;
}

export async function dataApiCreateRecord(config: DataApiConfig, layout: string, fieldData: Record<string, unknown>,
  fetchFn: Fetch = fetch, timeoutMs = 30000, portalData?: IntakePortalData): Promise<{ recordId: string; modId?: string } | undefined> {
  const response = await call(config, 'POST',
    `/databases/${encodeURIComponent(config.database)}/layouts/${encodeURIComponent(layout)}/records`,
    { fieldData, ...(portalData ? { portalData } : {}), dateformats: 2 }, fetchFn, timeoutMs).catch((error: unknown) => {
    reportDataApiFailure('the new record', error);
    throw error;
  });
  const recordId = typeof response?.recordId === 'string' ? response.recordId : undefined;
  if (!recordId) return undefined;
  return { recordId, ...(typeof response?.modId === 'string' ? { modId: response.modId } : {}) };
}

export async function dataApiListRecords(config: DataApiConfig, layout: string, limit: number, offset?: number,
  fetchFn: Fetch = fetch, timeoutMs = 30000): Promise<{ records: DataApiRecord[]; foundCount?: number }> {
  // Dates come back as ISO 8601 (dateformats=2), the same YYYY-MM-DD the app writes and validates:
  // a staff edit of a dated record would otherwise be refused, or blank the date.
  const page = `_limit=${Math.min(500, Math.max(1, limit))}` + (offset !== undefined ? `&_offset=${Math.max(1, Math.floor(offset))}` : '') + '&dateformats=2';
  let response: Record<string, unknown> | undefined;
  try {
    response = await call(config, 'GET',
      `/databases/${encodeURIComponent(config.database)}/layouts/${encodeURIComponent(layout)}/records?${page}`,
      undefined, fetchFn, timeoutMs, 'list');
  } catch (error) {
    // A real FileMaker Server answers a page that starts after the last record with HTTP 500 and
    // code 101 ("Record is missing"), not with an empty page (seen on a real server, 2026-12-05).
    // Past the end is an empty page; the first page keeps the error.
    if (!(offset !== undefined && offset > 1 && (error as { code?: string } | null)?.code === '101')) {
      reportDataApiFailure('the record list', error);
      throw error;
    }
    response = {};
  }
  // The found count is what says there is more than the page holds.
  const info = response?.dataInfo && typeof response.dataInfo === 'object' && !Array.isArray(response.dataInfo)
    ? response.dataInfo as Record<string, unknown> : undefined;
  return {
    records: records(response),
    ...(typeof info?.foundCount === 'number' ? { foundCount: info.foundCount } : {})
  };
}

export async function dataApiFindRecords(config: DataApiConfig, layout: string, ownerField: string,
  address: string, limit: number, offset: number, fetchFn: Fetch = fetch, timeoutMs = 30000): Promise<DataApiRecord[]> {
  try {
    // In the accepted email pattern only @ is a FileMaker find operator (any single character).
    // It can broaden the find. The portal still checks the normalized owner for exact equality.
    return records(await call(config, 'POST',
      `/databases/${encodeURIComponent(config.database)}/layouts/${encodeURIComponent(layout)}/_find`,
      { query: [{ [ownerField]: '==' + address }], limit, offset, dateformats: 2 }, fetchFn, timeoutMs, 'list'));
  } catch (error) {
    if (offset > 1 && (error as { code?: string } | null)?.code === '101') return [];
    reportDataApiFailure('the customer record search', error);
    throw error;
  }
}

export async function dataApiGetRecord(config: DataApiConfig, layout: string, recordId: string,
  fetchFn: Fetch = fetch, timeoutMs = 30000): Promise<DataApiRecord | undefined> {
  try {
    const response = await call(config, 'GET',
      `/databases/${encodeURIComponent(config.database)}/layouts/${encodeURIComponent(layout)}/records/${encodeURIComponent(recordId)}?dateformats=2`,
      undefined, fetchFn, timeoutMs, 'record');
    return oneRecord(response);
  } catch (error) {
    // A real FileMaker Server answers an unknown record id with HTTP 500 and code 101, not 404
    // (seen on a real server, 2026-12-05): that is "no such record", not a failed read.
    const code = (error as { code?: string } | null)?.code;
    if (code === '101' || code === '401') return undefined;
    reportDataApiFailure('the record read', error);
    throw error;
  }
}

/**
 * Put one file into a container field. The bytes travel here, through the deployment's own
 * account - never through the browser and never through a public page.
 */
export async function dataApiUploadContainer(config: DataApiConfig, layout: string, recordId: string, fieldName: string,
  file: { name: string; type: string; bytes: Buffer }, fetchFn: Fetch = fetch, timeoutMs = 60000): Promise<boolean> {
  const form = new FormData();
  form.append('upload', new Blob([new Uint8Array(file.bytes)], { type: file.type || 'application/octet-stream' }), file.name);
  const response = await sendWithRetry(config, 'POST',
    `/databases/${encodeURIComponent(config.database)}/layouts/${encodeURIComponent(layout)}/records/${encodeURIComponent(recordId)}/containers/${encodeURIComponent(fieldName)}`,
    form, fetchFn, timeoutMs).catch(() => undefined);
  if (!response?.ok) return false;
  const payload = await response.json().catch(() => undefined) as { messages?: Array<{ code?: string }> } | undefined;
  return payload?.messages?.[0]?.code === '0';
}

const CONTAINER_PATH = /^\/Streaming(?:_SSL)?\//i;

/**
 * Read one stored container file. FileMaker answers a record read with a link; only its path is
 * used, on the configured server, so the session token cannot be sent anywhere else. Anything
 * unexpected - another route, another server, a larger file - reads as nothing.
 *
 * FileMaker Server may answer the first request with a cookie and a redirect to the file. That one
 * step is taken by hand, to the same server and the same kind of path only.
 */
export async function dataApiReadContainer(config: DataApiConfig, link: string, maxBytes: number,
  fetchFn: Fetch = fetch, timeoutMs = 30000): Promise<Buffer | undefined> {
  try {
    const home = new URL(config.endpoint);
    const named = new URL(link, home);
    if (!CONTAINER_PATH.test(named.pathname)) return undefined;
    const token = await sessionFor(JSON.stringify([config.endpoint, config.database, config.username]), config, fetchFn, timeoutMs);
    const file = `${home.origin}${named.pathname}${named.search}`;
    const ask = (url: string, cookie: string): Promise<Response> => fetchFn(url, {
      method: 'GET', cache: 'no-store', redirect: 'manual', headers: { Cookie: cookie }, signal: AbortSignal.timeout(timeoutMs)
    });
    let response = await ask(file, `X-FM-Data-Access-Token=${token}`);
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const next = new URL(response.headers.get('location') || file, file);
      const cookie = response.headers.getSetCookie().map((line) => line.split(';')[0]!.trim()).filter(Boolean).join('; ');
      void response.body?.cancel().catch(() => undefined);
      if (next.origin !== home.origin || !CONTAINER_PATH.test(next.pathname) || !cookie) return undefined;
      response = await ask(`${next.origin}${next.pathname}${next.search}`, cookie);
    }
    if (!response.ok || !response.body) return undefined;
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let length = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > maxBytes) { void reader.cancel().catch(() => undefined); return undefined; }
      chunks.push(value);
    }
    return Buffer.concat(chunks, length);
  } catch (error) {
    reportDataApiFailure('the signature read', error);
    return undefined;
  }
}

export type DataApiScriptOutcome = 'completed' | 'failed' | 'timed_out';

function isTimeoutError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { name?: unknown }).name === 'TimeoutError';
}

/**
 * Run the approved script on the record the write just created. The name comes from the saved
 * definition - never from a request - and the call is made with the deployment's own account.
 */
export async function dataApiRunScript(config: DataApiConfig, layout: string, scriptName: string, param: string,
  fetchFn: Fetch = fetch, timeoutMs = 60000): Promise<DataApiScriptOutcome> {
  try {
    const path = `/databases/${encodeURIComponent(config.database)}/layouts/${encodeURIComponent(layout)}/script/${encodeURIComponent(scriptName)}?script.param=${encodeURIComponent(param)}`;
    const response = await sendWithRetry(config, 'GET', path, undefined, fetchFn, timeoutMs);
    if (!response.ok) return 'failed';
    const payload = await response.json() as {
      messages?: Array<{ code?: string }>;
      response?: { scriptError?: unknown };
    } | undefined;
    const scriptError = payload?.response?.scriptError;
    const scriptSucceeded = scriptError === undefined || scriptError === '0' || scriptError === 0;
    return payload?.messages?.[0]?.code === '0' && scriptSucceeded ? 'completed' : 'failed';
  } catch (error) {
    return isTimeoutError(error) ? 'timed_out' : 'failed';
  }
}

export async function dataApiEditRecord(config: DataApiConfig, layout: string, recordId: string,
  fieldData: Record<string, unknown>, modId: string, fetchFn: Fetch = fetch, timeoutMs = 30000):
  Promise<{ recordId: string; modId?: string } | 'conflict' | undefined> {
  try {
    const response = await call(config, 'PATCH',
      `/databases/${encodeURIComponent(config.database)}/layouts/${encodeURIComponent(layout)}/records/${encodeURIComponent(recordId)}`,
      { fieldData, modId, dateformats: 2 }, fetchFn, timeoutMs, 'record');
    if (!response) return undefined;
    return {
      recordId,
      ...(typeof response.modId === 'string' ? { modId: response.modId } : {})
    };
  } catch (error) {
    const code = (error as { code?: string } | null)?.code;
    if (code === '306') return 'conflict';
    if (code === '401' || code === '101') return undefined;
    reportDataApiFailure('the record edit', error);
    throw error;
  }
}
