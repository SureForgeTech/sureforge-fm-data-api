// fmweb-managed: runtime template v12. Preview session security; keep this file identical to the shipped template.
// Server only: never import this module from a client component.

export interface DataApiRecord {
  recordId: string;
  modId?: string;
  fieldData: Record<string, unknown>;
}

/**
 * The deployment mode's server-side adapter: a small Data API client for the same handoff the
 * extension's bridge serves in the preview. It is the piece that lets a deployed portal work
 * with VS Code closed. The account behind it should be a dedicated, least-privilege one: the
 * browser never sees these credentials, and the operations here are deliberately few - create
 * one record, read records of one layout, edit one record with its version.
 *
 * Dates are sent as ISO 8601 (`dateformats: 2`), matching the YYYY-MM-DD the forms validate.
 */
export interface DataApiConfig {
  /** e.g. https://fm.example.invalid/fmi/data/vLatest */
  endpoint: string;
  database: string;
  username: string;
  password: string;
}

export function dataApiConfig(environment: Readonly<Record<string, string | undefined>> = process.env): DataApiConfig | undefined {
  const endpoint = environment.FMWEB_DATA_API_URL ?? '';
  const database = environment.FMWEB_DATA_DATABASE ?? '';
  const username = environment.FMWEB_DATA_USERNAME ?? '';
  const password = environment.FMWEB_DATA_PASSWORD ?? '';
  if (!endpoint || !database || !username || !password) return undefined;
  try {
    const url = new URL(endpoint);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return undefined;
    if (url.username || url.password || url.search || url.hash) return undefined;
  } catch {
    return undefined;
  }
  return { endpoint: endpoint.replace(/\/+$/, ''), database, username, password };
}

type Fetch = typeof fetch;

async function call(
  config: DataApiConfig,
  method: 'GET' | 'POST' | 'PATCH',
  path: string,
  body: unknown,
  fetchFn: Fetch,
  timeoutMs: number
): Promise<Record<string, unknown> | undefined> {
  const authorization = `Basic ${Buffer.from(`${config.username}:${config.password}`, 'utf8').toString('base64')}`;
  const response = await fetchFn(`${config.endpoint}${path}`, {
    method,
    cache: 'no-store',
    redirect: 'error',
    headers: {
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      Authorization: authorization
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (response.status === 401 || response.status === 404) return undefined;
  if (!response.ok) {
    const failure = new Error(`FileMaker answered HTTP ${response.status}.`);
    (failure as { status?: number }).status = response.status;
    throw failure;
  }
  const text = await response.text();
  const parsed: unknown = text.length <= 4 * 1024 * 1024 ? JSON.parse(text) : undefined;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('FileMaker did not answer with Data API JSON.');
  const envelope = parsed as { response?: unknown; messages?: unknown };
  const messages = Array.isArray(envelope.messages) ? envelope.messages as Array<{ code?: unknown }> : [];
  const code = String(messages[0]?.code ?? '');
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
      ? row.fieldData as Record<string, unknown> : {}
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
  fetchFn: Fetch = fetch, timeoutMs = 30000): Promise<{ recordId: string; modId?: string } | undefined> {
  const response = await call(config, 'POST',
    `/databases/${encodeURIComponent(config.database)}/layouts/${encodeURIComponent(layout)}/records`,
    { fieldData, dateformats: 2 }, fetchFn, timeoutMs);
  const recordId = typeof response?.recordId === 'string' ? response.recordId : undefined;
  if (!recordId) return undefined;
  return { recordId, ...(typeof response?.modId === 'string' ? { modId: response.modId } : {}) };
}

export async function dataApiListRecords(config: DataApiConfig, layout: string, limit: number,
  fetchFn: Fetch = fetch, timeoutMs = 30000): Promise<{ records: DataApiRecord[]; foundCount?: number }> {
  const response = await call(config, 'GET',
    `/databases/${encodeURIComponent(config.database)}/layouts/${encodeURIComponent(layout)}/records?_limit=${Math.min(500, Math.max(1, limit))}`,
    undefined, fetchFn, timeoutMs);
  // The found count is what says there is more than the page holds.
  const info = response?.dataInfo && typeof response.dataInfo === 'object' && !Array.isArray(response.dataInfo)
    ? response.dataInfo as Record<string, unknown> : undefined;
  return {
    records: records(response),
    ...(typeof info?.foundCount === 'number' ? { foundCount: info.foundCount } : {})
  };
}

export async function dataApiGetRecord(config: DataApiConfig, layout: string, recordId: string,
  fetchFn: Fetch = fetch, timeoutMs = 30000): Promise<DataApiRecord | undefined> {
  const response = await call(config, 'GET',
    `/databases/${encodeURIComponent(config.database)}/layouts/${encodeURIComponent(layout)}/records/${encodeURIComponent(recordId)}`,
    undefined, fetchFn, timeoutMs);
  return oneRecord(response);
}

export async function dataApiEditRecord(config: DataApiConfig, layout: string, recordId: string,
  fieldData: Record<string, unknown>, modId: string, fetchFn: Fetch = fetch, timeoutMs = 30000):
  Promise<{ recordId: string; modId?: string } | 'conflict' | undefined> {
  const authorization = `Basic ${Buffer.from(`${config.username}:${config.password}`, 'utf8').toString('base64')}`;
  const response = await fetchFn(
    `${config.endpoint}/databases/${encodeURIComponent(config.database)}/layouts/${encodeURIComponent(layout)}/records/${encodeURIComponent(recordId)}`,
    {
      method: 'PATCH', cache: 'no-store', redirect: 'error',
      headers: { 'Content-Type': 'application/json', Authorization: authorization },
      body: JSON.stringify({ fieldData, modId, dateformats: 2 }),
      signal: AbortSignal.timeout(timeoutMs)
    }
  );
  // 306 is FileMaker's refusal to overwrite a record that changed since the version read.
  if (response.status === 400) {
    const text = await response.text();
    if (text.includes('"code":"306"') || text.includes('"code": "306"')) return 'conflict';
  }
  if (response.status === 401 || response.status === 404) return undefined;
  if (!response.ok) {
    const failure = new Error(`FileMaker answered HTTP ${response.status}.`);
    (failure as { status?: number }).status = response.status;
    throw failure;
  }
  const text = await response.text();
  const parsed: unknown = text.length <= 1024 * 1024 ? JSON.parse(text) : undefined;
  const envelope = (parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}) as { response?: unknown };
  const result = envelope.response && typeof envelope.response === 'object' ? envelope.response as Record<string, unknown> : {};
  return {
    recordId,
    ...(typeof result.modId === 'string' ? { modId: result.modId } : {})
  };
}
