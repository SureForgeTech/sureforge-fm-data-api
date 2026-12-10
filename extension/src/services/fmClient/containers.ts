import { randomUUID } from 'crypto';
import type { ConnectionProfile, ContainerUploadFile, EditRecordResult } from '../../types/fm';
import { isProxyProfile } from '../../types/fm';
import { FMClientError, toFMClientError } from '../errors';
import { normalizeError } from '../../utils/normalizeError';
import { assertUsableRecordId, assertUsableUrlName } from '../../utils/urlSegment';
import type { ClientRequestControl, FMClientContainerUploadOptions, RequestTrace } from './types';
import {
  DEFAULT_MAX_RESPONSE_BYTES,
  effectiveTimeout,
  hasOwnDeadline,
  withRequestLimits
} from '../requestLimits';
import { httpsTransportFor, noteRequestTimeout } from '../tlsAgent';
import type { ClientContext } from './context';
import { scriptErrorsOf } from './response';

export async function uploadContainer(
  client: ClientContext,
  profile: ConnectionProfile,
  layout: string,
  recordId: string,
  fieldName: string,
  file: ContainerUploadFile,
  options?: FMClientContainerUploadOptions
): Promise<EditRecordResult> {
  // Layout and field names are used exactly as given: a leading or trailing space is part of the name, and
  // trimming it would send the upload to a different layout or field (`Sales` instead of ` Sales`).
  const normalizedLayout = layout;
  const normalizedRecordId = recordId.trim();
  const normalizedFieldName = fieldName;
  assertUsableUrlName(normalizedLayout, 'layout');
  assertUsableUrlName(normalizedFieldName, 'field');
  assertUsableRecordId(normalizedRecordId);
  const normalizedFileName = file.fileName.trim();
  const content = normalizeUploadContent(file.content);

  if (!normalizedLayout.trim()) {
    throw new FMClientError('Layout is required to upload container data.');
  }
  if (!normalizedRecordId) {
    throw new FMClientError('Record ID is required to upload container data.');
  }
  if (!normalizedFieldName.trim()) {
    throw new FMClientError('Container field name is required.');
  }
  if (!normalizedFileName) {
    throw new FMClientError('Upload file name is required.');
  }
  if (content.byteLength === 0) {
    throw new FMClientError('Upload file is empty.');
  }
  if (options?.maxBytes !== undefined && content.byteLength > options.maxBytes) {
    throw new FMClientError(
      `Container upload exceeds the configured limit (${content.byteLength} > ${options.maxBytes} bytes).`,
      {
        code: 'CONTAINER_UPLOAD_TOO_LARGE',
        details: {
          actualBytes: content.byteLength,
          maxBytes: options.maxBytes
        }
      }
    );
  }

  const fieldRepetition = normalizeContainerFieldRepetition(options?.fieldRepetition);
  const uploadFile = {
    ...file,
    fileName: normalizedFileName,
    content
  };

  return client.withHistory(
    {
      profileId: profile.id,
      operation: 'uploadContainer',
      layout: normalizedLayout,
      endpoint: `POST /layouts/${normalizedLayout}/records/${normalizedRecordId}/containers/${normalizedFieldName}/${fieldRepetition}`
    },
    async (trace) => {
      if (isProxyProfile(profile)) {
        return client.proxyClient.uploadContainer(
          profile,
          normalizedLayout,
          normalizedRecordId,
          normalizedFieldName,
          uploadFile,
          {
            fieldRepetition,
            modId: options?.modId,
            signal: options?.signal
          }
        );
      }

      const multipart = buildContainerUploadMultipart(uploadFile);
      const envelope = await client.requestWithAuth<Record<string, unknown>>(
        profile,
        {
          method: 'POST',
          path:
            `/layouts/${encodeURIComponent(normalizedLayout)}` +
            `/records/${encodeURIComponent(normalizedRecordId)}` +
            `/containers/${encodeURIComponent(normalizedFieldName)}/${fieldRepetition}`,
          data: multipart.body,
          transfer: 'upload',
          uploadBytes: multipart.body.byteLength,
          headers: {
            'Content-Type': multipart.contentType,
            'Content-Length': String(multipart.body.byteLength)
          },
          params: options?.modId ? { modId: options.modId } : undefined,
          signal: options?.signal
        },
        true,
        trace
      );

      return {
        recordId: normalizedRecordId,
        messages: envelope.messages,
        response: envelope.response,
        ...scriptErrorsOf(envelope.response)
      };
    }
  );
}

function normalizeUploadContent(content: Buffer | Uint8Array): Buffer {
  return Buffer.isBuffer(content) ? content : Buffer.from(content);
}

function normalizeContainerFieldRepetition(fieldRepetition: number | undefined): number {
  if (fieldRepetition === undefined) {
    return 1;
  }

  if (!Number.isInteger(fieldRepetition) || fieldRepetition < 1) {
    throw new FMClientError('Container field repetition must be a positive integer.');
  }

  return fieldRepetition;
}

function buildContainerUploadMultipart(file: ContainerUploadFile & { content: Buffer }): {
  body: Buffer;
  contentType: string;
} {
  const boundary = `----filemaker-data-api-tools-${randomUUID()}`;
  const contentType = sanitizeMultipartHeaderValue(file.contentType ?? 'application/octet-stream');
  const fileName = sanitizeMultipartHeaderValue(file.fileName);

  const header = Buffer.from(
    `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="upload"; filename="${fileName}"\r\n` +
      `Content-Type: ${contentType}\r\n\r\n`,
    'utf8'
  );
  const footer = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');

  return {
    body: Buffer.concat([header, file.content, footer]),
    contentType: `multipart/form-data; boundary=${boundary}`
  };
}

function sanitizeMultipartHeaderValue(value: string): string {
  const normalized = value
    .replace(/[\r\n"]/g, '_')
    .replace(/\\/g, '\\\\')
    .trim();
  return normalized.length > 0 ? normalized : 'application/octet-stream';
}

/** What a container download produced: the bytes, their type, and a name to save them under. */
export interface ContainerDownload {
  fileName: string;
  contentType: string;
  content: Buffer;
}

const NOT_A_CONTAINER_LINK = 'CONTAINER_LINK_NOT_DOWNLOADABLE';

/**
 * The suggested file name of a container link: the last path segment, decoded and made safe
 * for a file name. A link that carries no usable name gets a neutral one.
 */
export function containerFileNameFromUrl(containerUrl: string): string {
  const segment = (String(containerUrl).split(/[?#]/)[0] ?? '').split('/').pop() ?? '';
  let decoded = segment;
  try {
    decoded = decodeURIComponent(segment);
  } catch {
    /* a malformed escape keeps its literal text */
  }
  const safe = decoded
    .replace(/[^\w.\- ()]/g, '_')
    .replace(/^\.+/, '_')
    .trim();
  return safe.length > 0 && !/^[_.\- ]+$/.test(safe) ? safe : 'container-file';
}

/**
 * Resolve a container value into a download URL, refusing anything that is not a container
 * link on the profile's own server. The value arrives from record data through a webview and
 * is treated as untrusted: no other host, no embedded credentials, no parent segments and no
 * link outside the streaming route.
 */
export function resolveContainerDownloadUrl(serverUrl: string, containerUrl: string): URL {
  const raw = typeof containerUrl === 'string' ? containerUrl.trim() : '';
  const refuse = (reason: string): never => {
    throw new FMClientError(
      `This value is not a container file link the extension can save: ${reason}`,
      { code: NOT_A_CONTAINER_LINK }
    );
  };
  if (!raw) refuse('the field is empty.');
  if (raw.includes('\0') || raw.includes('\\')) {
    refuse('the link contains control characters or backslashes.');
  }

  let base: URL;
  try {
    base = new URL(serverUrl);
  } catch {
    throw new FMClientError('The profile has no usable server address.');
  }

  let target: URL;
  try {
    target = new URL(raw, base);
  } catch {
    return refuse('it is not a URL.');
  }
  if (target.username || target.password) refuse('the link embeds credentials.');
  if (target.protocol !== 'http:' && target.protocol !== 'https:') {
    refuse('only http and https links are read.');
  }
  if (target.protocol !== base.protocol) {
    refuse("it does not use the server's own protocol.");
  }
  if (target.host !== base.host) refuse('it points at another server.');
  if (!/\/Streaming_SSL\//i.test(target.pathname)) {
    refuse('it is not on the container streaming route.');
  }
  return target;
}

/**
 * Download a container file's bytes through the session's own cookie. The streaming route is
 * not a Data API call: it answers with the file itself and authenticates with the
 * X-FM-Data-Access-Token cookie the sign-in established. An invalid or expired link answers
 * 401, 404 or a redirect (which is refused rather than followed), which the caller reports as a
 * link to re-read rather than a failed save.
 */
export async function downloadContainer(
  client: ClientContext,
  profile: ConnectionProfile,
  containerUrl: string,
  trace: RequestTrace,
  control?: ClientRequestControl,
  options?: { maxBytes?: number }
): Promise<ContainerDownload> {
  trace.requestStarted = false;
  if (isProxyProfile(profile)) {
    throw new FMClientError(
      'Saving a container file is not available through a proxy connection yet. Use a direct connection to save it.',
      { code: 'CONTAINER_DOWNLOAD_PROXY' }
    );
  }
  const target = resolveContainerDownloadUrl(profile.serverUrl, containerUrl);
  const maxBytes = options?.maxBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
  const deadline = effectiveTimeout(control?.timeoutMs, client.timeoutMs);
  // A download may run for minutes: note the deadline so a retired TLS agent keeps its socket,
  // and let a transfer renew the deadline only when the caller did not name one of its own.
  noteRequestTimeout(deadline);
  try {
    const token = await client.ensureSessionToken(profile, control);
    const response = await withRequestLimits(
      deadline,
      control?.signal,
      (limits) => {
        const transport = httpsTransportFor(profile, target.href);
        trace.requestStarted = true;
        return client.httpClient.request({
          method: 'GET',
          url: target.href,
          responseType: 'arraybuffer',
          headers: { Cookie: `X-FM-Data-Access-Token=${token}` },
          ...limits,
          // The streaming route never redirects. Following one could send the session cookie
          // to another server or save a sign-in page as the file.
          maxRedirects: 0,
          ...transport
        });
      },
      maxBytes,
      // A large file on a slow link keeps its deadline alive while bytes flow, unless the
      // caller named a deadline of its own.
      !hasOwnDeadline(control?.timeoutMs)
    );
    const data = response.data as ArrayBuffer | Buffer | Uint8Array;
    const content = Buffer.isBuffer(data)
      ? data
      : Buffer.from(data instanceof ArrayBuffer ? new Uint8Array(data) : data);
    return {
      fileName: containerFileNameFromUrl(target.href),
      contentType: String(response.headers?.['content-type'] ?? 'application/octet-stream'),
      content
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    if (message.includes('maxContentLength')) {
      throw new FMClientError(
        `The container file is larger than the saving budget (${maxBytes} bytes).`,
        { code: 'CONTAINER_DOWNLOAD_TOO_LARGE', details: { maxBytes } }
      );
    }
    const status = (error as { response?: { status?: number } }).response?.status;
    if (status === 401 || status === 404 || status === 302) {
      throw new FMClientError(
        `The container link is no longer valid (HTTP ${status}). Re-read the record to get a current link, then save again.`,
        { code: 'CONTAINER_LINK_EXPIRED', details: { status } }
      );
    }
    const fallbackMessage = 'Could not download the container file';
    const failure = normalizeError(error, {
      fallbackMessage,
      operation: trace.operation,
      requestId: trace.requestId,
      endpoint: trace.endpoint,
      timeoutOverride: hasOwnDeadline(control?.timeoutMs)
    });
    // A streaming URL can hold credentials in its path, and a server can echo it in its answer.
    throw client.explainPinnedFailure(
      profile,
      toFMClientError({
        ...failure,
        message: /\/Streaming_SSL\//i.test(failure.message)
          ? `${fallbackMessage}. Try again or re-read the record for a current link.`
          : failure.message,
        details: undefined,
        safeHeaders: undefined
      })
    );
  }
}
