import { EMPTY_FIND_ADVICE, hasFindCriteria } from './findCriteria';
import { FMClientError } from '../services/errors';

export type JsonObject = Record<string, unknown>;
export type JsonObjectArray = JsonObject[];

export interface JsonValidationResult<T> {
  ok: boolean;
  value?: T;
  error?: string;
}

function isObjectRecord(value: unknown): value is JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function validateObjectArray(
  value: unknown,
  label: string
): JsonValidationResult<JsonObjectArray> {
  if (!Array.isArray(value)) {
    return {
      ok: false,
      error: `${label} must be a JSON array.`
    };
  }

  const invalid = value.find((item) => !isObjectRecord(item));
  if (invalid !== undefined) {
    return {
      ok: false,
      error: `${label} array items must be objects.`
    };
  }

  return {
    ok: true,
    value: value as JsonObjectArray
  };
}

export function parseObjectArrayJson(
  input: string,
  label: string
): JsonValidationResult<JsonObjectArray> {
  let parsed: unknown;

  try {
    parsed = JSON.parse(input);
  } catch {
    return {
      ok: false,
      error: `${label} must be valid JSON.`
    };
  }

  return validateObjectArray(parsed, label);
}

export function parseFindJson(input: string): JsonValidationResult<JsonObjectArray> {
  const parsed = parseObjectArrayJson(input, 'Find JSON');
  if (parsed.ok && !hasFindCriteria(parsed.value))
    return { ok: false, error: `Find criteria are empty. ${EMPTY_FIND_ADVICE}` };
  return parsed;
}

export function parseSortJson(input: string): JsonValidationResult<JsonObjectArray> {
  return parseObjectArrayJson(input, 'Sort JSON');
}

export function assertObjectArray(value: unknown, label: string): JsonObjectArray {
  const validated = validateObjectArray(value, label);
  if (!validated.ok || !validated.value) {
    throw new FMClientError(validated.error ?? `${label} is invalid.`);
  }

  return validated.value;
}

export function parseOptionalPositiveInteger(
  value: string | undefined,
  label: string
): number | undefined {
  if (!value || value.trim().length === 0) {
    return undefined;
  }

  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new FMClientError(`${label} must be an integer and must be at least 1.`);
  }

  return parsed;
}

export function validateServerUrl(
  value: string,
  label = 'Server URL',
  options: {
    allowCredentials?: boolean;
    defaultHttps?: boolean;
    allowFileMakerClientPort?: boolean;
  } = {}
): JsonValidationResult<string> {
  const trimmed = value.trim();
  if (!trimmed) {
    return {
      ok: false,
      error: `${label} is required.`
    };
  }

  const fullAddressError =
    label === 'Server URL'
      ? 'Server URL must be a full address such as https://fm.example.com.'
      : `${label} is invalid.`;
  const address = options.defaultHttps ? addDefaultHttpsScheme(trimmed) : trimmed;
  try {
    const parsed = new URL(address);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return {
        ok: false,
        error:
          label === 'Server URL'
            ? fullAddressError
            : `${label} must start with http:// or https://.`
      };
    }

    if (parsed.port === '5003' && !options.allowFileMakerClientPort) {
      return {
        ok: false,
        error:
          'Port 5003 is the FileMaker client port. The Data API uses HTTPS, usually https://your-server with no port, or the HTTPS port your administrator published.'
      };
    }

    if ((parsed.username || parsed.password) && !options.allowCredentials) {
      return {
        ok: false,
        error: `${label} must not contain a username or password. Enter them in their own fields.`
      };
    }

    if (parsed.search || parsed.hash) {
      return {
        ok: false,
        error: `${label} must not contain a query string or fragment.`
      };
    }

    return {
      ok: true,
      value: parsed.toString().replace(/\/+$/, '')
    };
  } catch {
    return {
      ok: false,
      error: fullAddressError
    };
  }
}

/** Add HTTPS to a bare server address, including a host and port. */
export function addDefaultHttpsScheme(value: string): string {
  const trimmed = value.trim();
  const hasScheme =
    /^https?:/i.test(trimmed) ||
    (/^[a-z][a-z\d+.-]*:/i.test(trimmed) && !/^[^:/]+:\d+(?:[/?#]|$)/.test(trimmed));
  return trimmed && !hasScheme && !trimmed.includes('://') && !/^[/?#\\]/.test(trimmed)
    ? `https://${trimmed}`
    : trimmed;
}

/** True for http://127.0.0.1, http://localhost and http://[::1], where cleartext never leaves the machine. */
export function isLoopbackUrl(value: string): boolean {
  try {
    const host = new URL(value).hostname.toLowerCase();
    return host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1';
  } catch {
    return false;
  }
}

/** True for an http:// address that is not on this machine: credentials sent there travel unencrypted. */
export function isUnencryptedRemoteUrl(value: string): boolean {
  try {
    return new URL(value).protocol === 'http:' && !isLoopbackUrl(value);
  } catch {
    return false;
  }
}

export function validateDatabaseName(value: string): JsonValidationResult<string> {
  const trimmed = value.trim();
  if (/^fmnet:/i.test(trimmed) || trimmed.includes('/') || trimmed.includes('\\')) {
    return {
      ok: false,
      error: 'Database name must be the hosted file name, not a path or an fmnet: address.'
    };
  }
  // Developers paste the file name from FileMaker with its .fmp12 extension; FileMaker hosts the
  // database under the name without that suffix.
  if (/\.fmp12$/i.test(trimmed)) {
    const stripped = trimmed.slice(0, -'.fmp12'.length);
    if (!stripped) {
      return { ok: false, error: 'Database name is required before the .fmp12 suffix.' };
    }
    return validateBasicName(stripped, 'Database name');
  }
  return validateBasicName(trimmed, 'Database name');
}

/**
 * The account name is sent in a Basic authentication header, where a colon separates the name
 * from the password. A colon in the name would silently change the password the server reads,
 * so it is refused when the profile is saved rather than at sign-in. A colon in the password
 * stays valid. Nothing else about the name is changed here: a name that used to save still
 * saves.
 */
export function validateAccountName(value: string): JsonValidationResult<string> {
  const trimmed = value.trim();
  // An empty name is allowed: the wizard saves the profile and the sign-in reports the
  // missing name, as it always has.
  if (!trimmed) {
    return { ok: true, value: trimmed };
  }

  if (trimmed.includes(':')) {
    return {
      ok: false,
      error:
        'Username must not contain a colon. A colon separates the username from the password when the extension signs in.'
    };
  }

  return { ok: true, value: trimmed };
}

export function validateRecordId(value: string): JsonValidationResult<string> {
  const trimmed = value.trim();
  if (!trimmed) {
    return {
      ok: false,
      error: 'Record ID is required.'
    };
  }

  if (!/^[A-Za-z0-9._-]+$/.test(trimmed)) {
    return {
      ok: false,
      error: 'Record ID contains unsupported characters.'
    };
  }

  return {
    ok: true,
    value: trimmed
  };
}

export function validateProfileId(value: string): JsonValidationResult<string> {
  const trimmed = value.trim();
  if (!trimmed) {
    return {
      ok: false,
      error: 'Profile ID is required.'
    };
  }

  if (!/^[A-Za-z0-9._-]{1,120}$/.test(trimmed)) {
    return {
      ok: false,
      error:
        'Profile ID must be 1-120 chars and use only letters, numbers, dots, underscores, or dashes.'
    };
  }

  return {
    ok: true,
    value: trimmed
  };
}

function validateBasicName(value: string, label: string): JsonValidationResult<string> {
  const trimmed = value.trim();
  if (!trimmed) {
    return {
      ok: false,
      error: `${label} is required.`
    };
  }

  if (trimmed.length > 255) {
    return {
      ok: false,
      error: `${label} is too long.`
    };
  }

  if (hasControlCharacters(trimmed)) {
    return {
      ok: false,
      error: `${label} contains invalid control characters.`
    };
  }

  return {
    ok: true,
    value: trimmed
  };
}

function hasControlCharacters(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    if (value.charCodeAt(index) < 32) {
      return true;
    }
  }

  return false;
}
