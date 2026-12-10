import { constants } from 'fs';
import { lstat, open } from 'fs/promises';
import { join } from 'path';

export const ADK_PROJECT_FILE = 'adk.json';
export const ADK_MAX_BYTES = 256 * 1024;
const CONTROL = /[\p{Cc}\u2028\u2029]/u;
// Keep joiners used in writing systems and emoji, and reject blank Hangul fillers.
const INVISIBLE_NAME_CHARACTER = /(?![\u200c\u200d])[\p{Cf}\u115f\u1160\u3164\uffa0]/u;
const HOST_CHARACTERS_ISSUE = 'A server name in adk.json contains characters that are not allowed.';
const NAME_ISSUE =
  'A FileMaker file name in adk.json must contain 1 to 255 characters with no control or invisible format characters.';
const TARGET_ISSUE = 'Use an fmnet address or a local .fmp12 path for each FileMaker file.';

type AdkTarget = { database: string } & (
  { kind: 'hosted'; host: string; writtenHost?: string } | { kind: 'local'; host?: never }
);

export type AdkFile = AdkTarget & {
  key: string;
  username?: string;
};

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isName(value: string): boolean {
  return (
    value.length > 0 &&
    value.length <= 255 &&
    !CONTROL.test(value) &&
    !INVISIBLE_NAME_CHARACTER.test(value)
  );
}

function canonicalHost(writtenHost: string): string | undefined {
  if (writtenHost.length > 253) return undefined;
  try {
    const { hostname } = new URL('https://' + writtenHost);
    if (hostname.startsWith('[')) return hostname;
    if (
      hostname.length <= 253 &&
      hostname
        .replace(/\.$/, '')
        .split('.')
        .every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))
    )
      return hostname;
  } catch {
    return undefined;
  }
  return undefined;
}

function parseTarget(target: string): AdkTarget | string {
  if (/^fmnet:/i.test(target)) {
    // Parse the authority separately so URL path normalization cannot change the FileMaker name.
    const match = /^fmnet:\/{1,2}([^/]*)(?:\/(.*))?$/is.exec(target);
    if (!match) return TARGET_ISSUE;
    const [, authority = '', encoded = ''] = match;
    if (!authority) return 'An fmnet address in adk.json is missing its server name.';
    if (CONTROL.test(authority)) return HOST_CHARACTERS_ISSUE;
    const hostMatch = /^(\[[\da-f:.]+\]|[^\s%:/?#@\\[\]]+)(?::(\d+))?$/i.exec(authority);
    if (!hostMatch) return HOST_CHARACTERS_ISSUE;
    const [, writtenHost = '', port] = hostMatch;
    if (port !== undefined && (port.length > 5 || +port < 1 || +port > 65535)) {
      return 'A server port in adk.json must be between 1 and 65535.';
    }
    const host = canonicalHost(writtenHost);
    if (!host) return 'A server name in adk.json is not a valid host name or IP address.';
    if (CONTROL.test(encoded)) return NAME_ISSUE;
    if (/[?#]/.test(encoded))
      return 'Write question marks and number signs in an fmnet file name as %3F and %23.';
    let database: string;
    try {
      database = decodeURIComponent(encoded.replace(/%(?![\da-f]{2})/gi, '%25')).replace(
        /\.fmp12$/i,
        ''
      );
    } catch {
      return 'A FileMaker file name in adk.json contains invalid percent-encoded text.';
    }
    if (/[\\/]/.test(database))
      return 'A FileMaker file name in an fmnet address cannot contain a slash or backslash.';
    if (!isName(database)) return NAME_ISSUE;
    return { kind: 'hosted', host, database, ...(host !== writtenHost ? { writtenHost } : {}) };
  }
  // Accept either path separator, without resolving the target or opening the FileMaker file.
  if (CONTROL.test(target))
    return 'A local FileMaker file path in adk.json contains control characters.';
  if (/^[a-z][a-z0-9+.-]*:/i.test(target) && !/^[a-z]:[\\/]/i.test(target)) return TARGET_ISSUE;
  const filename = target.split(/[\\/]/).at(-1) ?? '';
  if (!/\.fmp12$/i.test(filename)) return TARGET_ISSUE;
  const database = filename.slice(0, -'.fmp12'.length);
  return isName(database) ? { kind: 'local', database } : NAME_ISSUE;
}

export function parseAdkProject(
  bytes: Uint8Array,
  reportIssue?: (message: string) => void
): AdkFile[] {
  if (bytes.byteLength > ADK_MAX_BYTES) return [];
  let project: unknown;
  try {
    project = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as unknown;
  } catch {
    return [];
  }
  if (
    !isObject(project) ||
    project.version !== 1 ||
    !isObject(project.files) ||
    (project.apps !== undefined && !isObject(project.apps))
  )
    return [];
  const entries = Object.entries(project.files);
  if (entries.length > 50) return [];

  const files: AdkFile[] = [];
  for (const [key, entry] of entries) {
    if (!isName(key) || ['__proto__', 'prototype', 'constructor'].includes(key)) {
      reportIssue?.(
        'A file entry in adk.json has a name that is too long, empty, or contains characters or words that are not allowed.'
      );
      continue;
    }
    if (!isObject(entry) || typeof entry.target !== 'string') continue;
    const target = parseTarget(entry.target);
    if (typeof target === 'string') {
      reportIssue?.(target);
      continue;
    }
    const username = typeof entry.username === 'string' ? entry.username : undefined;
    if (username && !isName(username)) {
      reportIssue?.(
        'A user name in adk.json must have at most 255 characters and no control or invisible format characters.'
      );
      continue;
    }
    files.push({ key, ...target, username });
  }
  return files;
}

export async function hasAdkProject(root: string): Promise<boolean> {
  // The filename is fixed and the root comes from VS Code's workspace folder list.
  return lstat(join(root, ADK_PROJECT_FILE)).then(
    (info) => info.isFile(),
    () => false
  );
}

export async function readAdkProject(
  root: string
): Promise<{ files: AdkFile[]; issues: string[] } | undefined> {
  const path = join(root, ADK_PROJECT_FILE);
  try {
    if (!(await lstat(path)).isFile()) {
      return { files: [], issues: ['Use a regular adk.json file at the workspace folder root.'] };
    }
    const handle = await open(
      path,
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
    );
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size > ADK_MAX_BYTES) return { files: [], issues: [] };
      const bytes = Buffer.alloc(ADK_MAX_BYTES + 1);
      let length = 0;
      while (length < bytes.length) {
        const read = await handle.read(bytes, length, bytes.length - length, null);
        if (read.bytesRead === 0) break;
        length += read.bytesRead;
      }
      const issues = new Set<string>();
      const files = parseAdkProject(bytes.subarray(0, length), (issue) => issues.add(issue));
      return { files, issues: [...issues] };
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined;
    return { files: [], issues: ['Check that adk.json is readable.'] };
  }
}
