// fmweb-managed: runtime template v27. Keep this file identical to the shipped template.
// Server only: reads the publisher-owned workspaces.json on every check, so an activated grant
// change applies to an existing session on its very next request.
import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import path from 'node:path';
import {
  EMPTY_STAFF_WORKSPACES,
  canAccessStaffView,
  parseStaffWorkspaceManifest,
  type StaffWorkspaceManifest
} from '@fmweb/shared';
import { staffAccounts, staffIdentityFor, type StaffAccount } from './staff-session';

const MAX_WORKSPACE_BYTES = 65536;

export type StaffWorkspacesLoad =
  | { status: 'ok'; manifest: StaffWorkspaceManifest }
  | { status: 'invalid' };

export function workspacesFile(
  environment: Readonly<Record<string, string | undefined>> = process.env
): string {
  const configured = environment.FMWEB_WORKSPACES_FILE?.trim();
  return configured || path.resolve(process.cwd(), '..', 'workspaces.json');
}

/**
 * Read and validate workspaces.json without following links. A missing file means no workspace
 * restriction; an unreadable, oversized, linked or invalid file fails closed.
 */
export async function loadStaffWorkspaces(filename = workspacesFile()): Promise<StaffWorkspacesLoad> {
  try {
    const info = await lstat(filename).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return undefined;
      throw error;
    });
    if (!info) return { status: 'ok', manifest: EMPTY_STAFF_WORKSPACES };
    if (!info.isFile() || info.isSymbolicLink() || info.size > MAX_WORKSPACE_BYTES) return { status: 'invalid' };
    const handle = await open(
      filename,
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
    );
    try {
      const opened = await handle.stat();
      if (!opened.isFile() || opened.size > MAX_WORKSPACE_BYTES) return { status: 'invalid' };
      const buffer = Buffer.alloc(MAX_WORKSPACE_BYTES + 1);
      let length = 0;
      while (length < buffer.length) {
        const read = await handle.read(buffer, length, buffer.length - length, null);
        if (!read.bytesRead) break;
        length += read.bytesRead;
      }
      if (length > MAX_WORKSPACE_BYTES) return { status: 'invalid' };
      const parsed = parseStaffWorkspaceManifest(buffer.subarray(0, length).toString('utf8'));
      return parsed.ok ? { status: 'ok', manifest: parsed.manifest } : { status: 'invalid' };
    } finally {
      await handle.close();
    }
  } catch {
    return { status: 'invalid' };
  }
}

export type StaffViewAccess =
  | { status: 'ok'; identity: { name: string; role: 'edit' | 'view' }; manifest: StaffWorkspaceManifest }
  | { status: 'unauthenticated' }
  | { status: 'forbidden' }
  | { status: 'invalid' };

/**
 * The one resolver every staff and staff-only portal surface calls. Identity comes from the
 * server-side session bound to the account's current secret; grants are resolved from the active
 * manifest on each request, and the account's role is never widened.
 */
export async function staffViewAccess(
  request: { headers: { get(name: string): string | null } },
  formId: string,
  accounts: StaffAccount[] = staffAccounts(),
  filename = workspacesFile()
): Promise<StaffViewAccess> {
  const identity = staffIdentityFor(request, accounts);
  if (!identity) return { status: 'unauthenticated' };
  const loaded = await loadStaffWorkspaces(filename);
  if (loaded.status === 'invalid') return { status: 'invalid' };
  return canAccessStaffView(loaded.manifest, identity.name, formId)
    ? { status: 'ok', identity, manifest: loaded.manifest }
    : { status: 'forbidden' };
}
