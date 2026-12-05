import { constants } from 'fs';
import { lstat, open } from 'fs/promises';
import { isIP } from 'net';
import { join } from 'path';
import { domainToASCII } from 'url';

export const ADK_PROJECT_FILE = 'adk.json';
export const ADK_MAX_BYTES = 256 * 1024;
const CONTROL = /[\p{Cc}\u2028\u2029]/u;

export type AdkFile = {
  key: string;
  database: string;
  username?: string;
} & ({ kind: 'hosted'; host: string } | { kind: 'local'; host?: never });

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isName(value: string): boolean {
  return value.length > 0 && value.length <= 255 && !CONTROL.test(value);
}

function validHost(host: string): boolean {
  if (host.length > 253) return false;
  if (host.startsWith('[')) return isIP(host.slice(1, -1)) === 6;
  const ascii = domainToASCII(host);
  return ascii.length <= 253 && ascii.replace(/\.$/, '').split('.')
    .every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label));
}

function parseTarget(target: string): Pick<AdkFile, 'database'> &
  ({ kind: 'hosted'; host: string } | { kind: 'local' }) | undefined {
  if (CONTROL.test(target)) return undefined;
  if (/^fmnet:/i.test(target)) {
    // Parse the authority separately so URL path normalization cannot change the FileMaker name.
    const match = /^fmnet:\/\/(\[[\da-f:.]+\]|[^\s%:/?#@\\[\]]+)(?::(\d{1,5}))?\/([^/?#\\]+)$/i.exec(target);
    if (!match) return undefined;
    const [, host = '', port, encoded = ''] = match;
    if (!validHost(host) || (port !== undefined && (+port < 1 || +port > 65535))) return undefined;
    try {
      const database = decodeURIComponent(encoded);
      return isName(database) ? { kind: 'hosted', host, database } : undefined;
    } catch {
      return undefined;
    }
  }
  // Accept either path separator, without resolving the target or opening the FileMaker file.
  if (/^[a-z][a-z0-9+.-]*:/i.test(target) && !/^[a-z]:[\\/]/i.test(target)) return undefined;
  const filename = target.split(/[\\/]/).at(-1) ?? '';
  if (!/\.fmp12$/i.test(filename)) return undefined;
  const database = filename.slice(0, -'.fmp12'.length);
  return isName(database) ? { kind: 'local', database } : undefined;
}

export function parseAdkProject(bytes: Uint8Array): AdkFile[] {
  if (bytes.byteLength > ADK_MAX_BYTES) return [];
  let project: unknown;
  try {
    project = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as unknown;
  } catch {
    return [];
  }
  if (!isObject(project) || project.version !== 1 || !isObject(project.files) || !isObject(project.apps)) return [];
  const entries = Object.entries(project.files);
  if (entries.length > 50) return [];

  const files: AdkFile[] = [];
  for (const [key, entry] of entries) {
    if (!isName(key) || ['__proto__', 'prototype', 'constructor'].includes(key) ||
        !isObject(entry) || typeof entry.target !== 'string') continue;
    const target = parseTarget(entry.target);
    if (!target) continue;
    const username = typeof entry.username === 'string' ? entry.username : undefined;
    if (username && !isName(username)) continue;
    files.push({ key, ...target, username });
  }
  return files;
}

export async function hasAdkProject(root: string): Promise<boolean> {
  // The filename is fixed and the root comes from VS Code's workspace folder list.
  return lstat(join(root, ADK_PROJECT_FILE)).then((info) => info.isFile(), () => false);
}

export async function readAdkProject(root: string): Promise<AdkFile[]> {
  if (!(await hasAdkProject(root))) return [];
  try {
    const handle = await open(join(root, ADK_PROJECT_FILE),
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size > ADK_MAX_BYTES) return [];
      const bytes = Buffer.alloc(ADK_MAX_BYTES + 1);
      let length = 0;
      while (length < bytes.length) {
        const read = await handle.read(bytes, length, bytes.length - length, null);
        if (read.bytesRead === 0) break;
        length += read.bytesRead;
      }
      return parseAdkProject(bytes.subarray(0, length));
    } finally {
      await handle.close();
    }
  } catch {
    return [];
  }
}
