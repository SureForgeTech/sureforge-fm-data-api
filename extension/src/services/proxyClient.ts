import { effectiveTimeout, hasOwnDeadline, withRequestLimits } from './requestLimits';
import { noteRequestTimeout } from './tlsAgent';
import { assertFindCriteria } from '../utils/findCriteria';
import axios, { type AxiosInstance } from 'axios';

import type { Logger } from './logger';
import { FMClientError, toFMClientError } from './errors';
import type { SecretStore } from './secretStore';
import { credentialBinding, profileSecretId } from '../utils/credentialBinding';
import type {
  ConnectionProfile,
  ContainerUploadFile,
  EditRecordResult,
  FileMakerRecord,
  FindRecordsRequest,
  FindRecordsResult,
  RunScriptRequest,
  RunScriptResult
} from '../types/fm';
import { extractLayoutNames } from '../utils/layoutParser';
import { extractScriptNames } from '../utils/scriptParser';
import { docsUrlForCode, getFileMakerErrorInfo } from '../utils/fileMakerCodes';
import { normalizeError } from '../utils/normalizeError';
import { redactValue } from '../utils/redact';
import { httpsTransportFor, pinBypassedByHost } from './tlsAgent';
import {
  assertRecord,
  assertRecordList,
  invalidResponseShape,
  isJsonObject,
  isRecordId,
  NOT_DATA_API_CODE
} from './responseGuard';

/**
 * What a proxy answers. On failure (`ok: false`, with HTTP status 200 or an error status) the proxy
 * should also pass on what FileMaker said, so the extension can act on it exactly as in direct
 * mode (a modification-id conflict, "no records match", a rejected password):
 *   - `fmCode`: FileMaker's error code (`"306"` or `306`), from `messages[0].code`;
 *   - `status`: the HTTP status FileMaker answered with.
 * Both are optional; without them the failure still shows the proxy's message.
 */
interface ProxyEnvelope<T> {
  ok?: boolean;
  data?: T;
  error?: unknown;
  message?: unknown;
  details?: unknown;
  fmCode?: string | number;
  status?: number;
}

interface ProxySessionResponse {
  token?: string;
}

interface ProxyListLayoutsResponse {
  layouts?: unknown;
}

interface ProxyListScriptsResponse {
  scripts?: unknown;
}

interface ProxyGetRecordResponse {
  record?: FileMakerRecord;
}

interface ProxyFindResponse {
  result?: Omit<FindRecordsResult, 'data'> & { data?: FindRecordsResult['data'] };
}

interface ProxyRunScriptResponse {
  result?: Omit<RunScriptResult, 'messages'> & { messages?: RunScriptResult['messages'] };
}

type ProxyRecordWriteResult = Omit<EditRecordResult, 'recordId'> & { recordId?: string };
interface ProxyRecordWriteResponse {
  result?: ProxyRecordWriteResult;
}

export interface ProxyUploadContainerOptions {
  signal?: AbortSignal;
  fieldRepetition?: number;
  modId?: string;
}

export class ProxyClient {
  private readonly httpClient: AxiosInstance;
  private readonly logger: Pick<Logger, 'debug' | 'info' | 'warn' | 'error'>;

  public constructor(
    private readonly secretStore: Pick<SecretStore, 'getProxyApiKey'> &
      Partial<Pick<SecretStore, 'assertProfileBinding'>>,
    logger: Pick<Logger, 'debug' | 'info' | 'warn' | 'error'>,
    private readonly timeoutMs: number,
    httpClient?: AxiosInstance
  ) {
    this.logger = logger;
    this.httpClient = httpClient ?? axios.create({ timeout: timeoutMs });
  }

  public async createSession(
    profile: ConnectionProfile,
    signal?: AbortSignal,
    timeoutMs?: number
  ): Promise<string | undefined> {
    const data = await this.invoke<ProxySessionResponse>(
      profile,
      'createSession',
      {},
      signal,
      timeoutMs
    );
    return data.token;
  }

  public async deleteSession(profile: ConnectionProfile, signal?: AbortSignal): Promise<void> {
    await this.invoke<unknown>(profile, 'deleteSession', {}, signal);
  }

  public async listLayouts(profile: ConnectionProfile, signal?: AbortSignal): Promise<string[]> {
    const data = await this.invoke<ProxyListLayoutsResponse>(profile, 'listLayouts', {}, signal);
    return extractLayoutNames(data.layouts ?? []);
  }

  public async listScripts(profile: ConnectionProfile, signal?: AbortSignal): Promise<string[]> {
    const data = await this.invoke<ProxyListScriptsResponse>(profile, 'listScripts', {}, signal);
    return extractScriptNames(data.scripts ?? []);
  }

  public async getRecord(
    profile: ConnectionProfile,
    layout: string,
    recordId: string,
    signal?: AbortSignal
  ): Promise<FileMakerRecord> {
    const data = await this.invoke<ProxyGetRecordResponse>(
      profile,
      'getRecord',
      { layout, recordId },
      signal
    );

    assertRecord(data.record, 'Proxy');
    return data.record;
  }

  public async findRecords(
    profile: ConnectionProfile,
    layout: string,
    body: FindRecordsRequest,
    signal?: AbortSignal
  ): Promise<FindRecordsResult> {
    assertFindCriteria(body.query);
    const data = await this.invoke<ProxyFindResponse>(
      profile,
      'findRecords',
      { layout, body },
      signal
    );

    if (!isJsonObject(data.result)) throw invalidResponseShape('Proxy', 'a find result');
    const records = data.result.data ?? [];
    assertRecordList(records, 'Proxy');
    return { ...data.result, data: records };
  }

  public async getLayoutMetadata(
    profile: ConnectionProfile,
    layout: string,
    signal?: AbortSignal
  ): Promise<Record<string, unknown>> {
    return this.invoke<Record<string, unknown>>(profile, 'getLayoutMetadata', { layout }, signal);
  }

  public async runScript(
    profile: ConnectionProfile,
    request: RunScriptRequest,
    signal?: AbortSignal,
    timeoutMs?: number
  ): Promise<RunScriptResult> {
    const data = await this.invoke<ProxyRunScriptResponse>(
      profile,
      'runScript',
      request as unknown as Record<string, unknown>,
      signal,
      timeoutMs
    );

    if (!isJsonObject(data.result) || !isJsonObject(data.result.response)) {
      throw invalidResponseShape('Proxy', 'a script result with a response');
    }
    const messages = data.result.messages ?? [];
    if (!Array.isArray(messages))
      throw invalidResponseShape('Proxy', 'a valid script message list');
    return { ...data.result, messages };
  }

  public async editRecord(
    profile: ConnectionProfile,
    layout: string,
    recordId: string,
    fieldDataPartial: Record<string, unknown>,
    signal?: AbortSignal,
    modId?: string
  ): Promise<EditRecordResult> {
    const data = await this.invoke<ProxyRecordWriteResponse>(
      profile,
      'editRecord',
      {
        layout,
        recordId,
        fieldData: fieldDataPartial,
        ...(modId !== undefined ? { modId } : {})
      },
      signal
    );

    return recordWriteResult(data.result, recordId);
  }

  public async createRecord(
    profile: ConnectionProfile,
    layout: string,
    fieldData: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<EditRecordResult> {
    const data = await this.invoke<ProxyRecordWriteResponse>(
      profile,
      'createRecord',
      {
        layout,
        fieldData
      },
      signal
    );

    return recordWriteResult(data.result);
  }

  public async deleteRecord(
    profile: ConnectionProfile,
    layout: string,
    recordId: string,
    signal?: AbortSignal
  ): Promise<EditRecordResult> {
    const data = await this.invoke<ProxyRecordWriteResponse>(
      profile,
      'deleteRecord',
      {
        layout,
        recordId
      },
      signal
    );

    return recordWriteResult(data.result, recordId);
  }

  public async uploadContainer(
    profile: ConnectionProfile,
    layout: string,
    recordId: string,
    fieldName: string,
    file: ContainerUploadFile,
    options?: ProxyUploadContainerOptions
  ): Promise<EditRecordResult> {
    const data = await this.invoke<ProxyRecordWriteResponse>(
      profile,
      'uploadContainer',
      {
        layout,
        recordId,
        fieldName,
        fieldRepetition: options?.fieldRepetition ?? 1,
        modId: options?.modId,
        fileName: file.fileName,
        contentType: file.contentType ?? 'application/octet-stream',
        contentBase64: Buffer.from(file.content).toString('base64')
      },
      options?.signal
    );

    return recordWriteResult(data.result, recordId);
  }

  private async invoke<T>(
    profile: ConnectionProfile,
    action: string,
    payload: Record<string, unknown>,
    signal?: AbortSignal,
    timeoutMs?: number
  ): Promise<T> {
    const binding = credentialBinding(profile);
    this.secretStore.assertProfileBinding?.(profileSecretId(profile), binding);
    const endpoint = profile.proxyEndpoint?.trim();
    if (!endpoint) {
      throw new FMClientError('Proxy mode requires a proxy endpoint on the profile.');
    }

    const apiKey = await this.secretStore.getProxyApiKey(profileSecretId(profile));
    this.secretStore.assertProfileBinding?.(profileSecretId(profile), binding);
    const headers: Record<string, string> = {
      'Content-Type': 'application/json'
    };

    if (apiKey) {
      headers.Authorization = `Bearer ${apiKey}`;
    }

    // Trust model: the proxy receives the minimum fields it needs to authenticate
    // against FileMaker on the user's behalf. A compromised proxy has the same
    // FileMaker access as the configured profile. See docs/security.md for the
    // full threat model. The `name` and full server/path metadata are intentionally
    // omitted — proxies are configured per-environment and don't need to display
    // human-readable profile names.
    // The deadline in force: the run's own when it asked for a usable one, the shared timeout
    // otherwise. The advice names it when it is not the shared one.
    const deadline = effectiveTimeout(timeoutMs, this.timeoutMs);
    const ownDeadline = hasOwnDeadline(timeoutMs);
    try {
      const transport = httpsTransportFor(profile, endpoint);
      const body = {
        action,
        profile: buildProxyProfilePayload(profile),
        payload
      };
      // Include the JSON envelope and base64 overhead in the upload budget.
      const uploadBytes =
        action === 'uploadContainer' ? Buffer.byteLength(JSON.stringify(body)) : 0;
      // A hop that may last longer than the shared timeout needs its retired agent to outlive it.
      noteRequestTimeout(deadline);
      const response = await withRequestLimits(
        deadline,
        signal,
        (limits) =>
          this.httpClient.post<ProxyEnvelope<T> | T>(endpoint, body, {
            headers,
            ...transport,
            ...limits,
            maxRedirects: 0
          }),
        undefined,
        action === 'uploadContainer' ? 'upload' : ['getRecord', 'findRecords'].includes(action),
        transport.transport,
        uploadBytes
      );

      const responseData = response.data;
      if (!isJsonObject(responseData)) {
        throw new FMClientError(
          `The proxy did not return JSON (HTTP ${response.status}). A web page, firewall or sign-in page may be answering instead of the proxy: check the proxy endpoint address.`,
          { status: response.status, code: NOT_DATA_API_CODE, kind: 'server', isRetryable: false }
        );
      }

      if (this.isProxyEnvelope<T>(responseData)) {
        if (responseData.ok === false) {
          throw proxyFailure(responseData, response.status);
        }

        if (!isJsonObject(responseData.data)) {
          throw invalidResponseShape('Proxy', 'a data object');
        }

        return responseData.data as T;
      }

      return responseData as T;
    } catch (error) {
      if (error instanceof FMClientError) {
        throw error;
      }

      // A proxy that reports a failure with an error status and an `ok: false` envelope.
      const body = (error as { response?: { status?: number; data?: unknown } })?.response?.data;
      if (this.isProxyEnvelope(body) && body.ok === false) {
        throw proxyFailure(body, (error as { response?: { status?: number } }).response?.status);
      }

      throw this.normalizeProxyError(error, profile, action, payload, ownDeadline);
    }
  }

  private isProxyEnvelope<T>(value: unknown): value is ProxyEnvelope<T> {
    if (!value || typeof value !== 'object') {
      return false;
    }

    return 'ok' in value || 'data' in value || 'error' in value;
  }

  private normalizeProxyError(
    error: unknown,
    profile: ConnectionProfile,
    operation: string,
    payload: Record<string, unknown>,
    timeoutOverride = false
  ): FMClientError {
    const normalized = normalizeError(error, {
      fallbackMessage: 'Proxy request failed.',
      operation,
      requestData: payload.body ?? payload,
      timeoutOverride
    });

    this.logger.error('Proxy request error', {
      kind: normalized.kind,
      status: normalized.status,
      message: normalized.message,
      details: redactValue(normalized.details)
    });

    const failure = toFMClientError(normalized);
    return pinBypassedByHost(profile, failure) ?? failure;
  }
}

function recordWriteResult(
  result: ProxyRecordWriteResult | undefined,
  requestedId?: string
): EditRecordResult {
  if (!isJsonObject(result)) {
    throw invalidResponseShape('Proxy', 'a record write result');
  }
  const recordId = result.recordId ?? requestedId;
  if (recordId === undefined || !isRecordId(recordId)) {
    throw invalidResponseShape('Proxy', 'a record write result with a record ID');
  }
  return { ...result, recordId };
}

/** A failure reported by the proxy, rebuilt as the error direct mode would have raised. */
function proxyFailure(
  envelope: ProxyEnvelope<unknown>,
  httpStatus: number | undefined
): FMClientError {
  const text =
    typeof envelope.error === 'string'
      ? envelope.error
      : typeof envelope.message === 'string'
        ? envelope.message
        : 'The proxy reported an error. Check the proxy endpoint and try again.';
  const fmCode = envelope.fmCode === undefined ? undefined : String(envelope.fmCode);
  const status = typeof envelope.status === 'number' ? envelope.status : httpStatus;
  if (fmCode === undefined) {
    return new FMClientError(text, { status, details: envelope.details });
  }

  const info = getFileMakerErrorInfo(fmCode);
  return new FMClientError(
    `FileMaker API error${status ? ` (HTTP ${status})` : ''} [${fmCode}]: ${text}${info?.advice ? ` ${info.advice}` : ''}`,
    {
      status,
      code: fmCode,
      fmCategory: info?.category,
      docsUrl: docsUrlForCode(fmCode),
      kind: info?.category === 'credentials' ? 'auth' : undefined,
      isRetryable: info?.retryable === true,
      details: envelope.details
    }
  );
}

/**
 * Payload sent to the proxy on every action.
 *
 * Includes only the fields the proxy needs to route + authenticate against
 * FileMaker. The human-readable `name` is intentionally omitted: proxies are
 * configured per-environment and identify profiles by `id`. Trimming the
 * payload reduces what a compromised proxy sees in its logs.
 *
 * Exported for testing.
 */
export interface ProxyProfilePayload {
  id: string;
  database: string;
  serverUrl: string;
  apiBasePath?: string;
  apiVersionPath?: string;
}

export function buildProxyProfilePayload(profile: ConnectionProfile): ProxyProfilePayload {
  const payload: ProxyProfilePayload = {
    id: profile.id,
    database: profile.database,
    serverUrl: profile.serverUrl
  };
  if (profile.apiBasePath !== undefined) {
    payload.apiBasePath = profile.apiBasePath;
  }
  if (profile.apiVersionPath !== undefined) {
    payload.apiVersionPath = profile.apiVersionPath;
  }
  return payload;
}
