import { z } from 'zod';

/**
 * The publisher-owned staff workspace manifest (`workspaces.json` beside `portal.meta.json`).
 * Workspaces group existing staff views for named staff accounts. A view named in any workspace
 * is restricted to those workspaces' accounts unless `restrictedViews` narrows the set; a view in
 * no workspace keeps its existing behavior. Grants constrain access and never change an account's
 * role.
 */
const workspaceId = z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/);
const accountName = z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/);
const unique = (items: string[]): boolean => new Set(items).size === items.length;

export const staffWorkspaceSchema = z.strictObject({
  id: workspaceId,
  title: z.string().min(1).max(120),
  accounts: z.array(accountName).min(1).max(100)
    .refine(unique, { message: 'Each account may be listed once per workspace.' }),
  views: z.array(workspaceId).min(1).max(50)
    .refine(unique, { message: 'Each view may be listed once per workspace.' })
});

export const staffWorkspaceManifestSchema = z.strictObject({
  version: z.literal(1),
  workspaces: z.array(staffWorkspaceSchema).max(50),
  /**
   * Optional subset of workspace views whose access is restricted. Omitted, every view named in a
   * workspace is restricted. Every entry must appear in at least one workspace.
   */
  restrictedViews: z.array(workspaceId).max(100)
    .refine(unique, { message: 'Each restricted view may be listed once.' })
    .optional()
}).superRefine((manifest, context) => {
  const ids = new Set<string>();
  manifest.workspaces.forEach((workspace, index) => {
    if (ids.has(workspace.id)) {
      context.addIssue({ code: 'custom', path: ['workspaces', index, 'id'], message: 'Each workspace id must be unique.' });
    }
    ids.add(workspace.id);
  });
  if (manifest.restrictedViews) {
    const linked = new Set(manifest.workspaces.flatMap((workspace) => workspace.views));
    manifest.restrictedViews.forEach((view, index) => {
      if (!linked.has(view)) {
        context.addIssue({ code: 'custom', path: ['restrictedViews', index], message: 'A restricted view must appear in at least one workspace.' });
      }
    });
  }
});

export type StaffWorkspace = z.infer<typeof staffWorkspaceSchema>;
export type StaffWorkspaceManifest = z.infer<typeof staffWorkspaceManifestSchema>;

export const EMPTY_STAFF_WORKSPACES: StaffWorkspaceManifest = { version: 1, workspaces: [] };

/** Parse and validate manifest JSON text with a byte bound before parsing. */
export function parseStaffWorkspaceManifest(
  text: string,
  maxBytes = 65536
): { ok: true; manifest: StaffWorkspaceManifest } | { ok: false } {
  if (new TextEncoder().encode(text).byteLength > maxBytes) return { ok: false };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false };
  }
  const parsed = staffWorkspaceManifestSchema.safeParse(raw);
  return parsed.success ? { ok: true, manifest: parsed.data } : { ok: false };
}

/** The form IDs whose staff and staff-only portal surfaces require a workspace grant. */
export function restrictedStaffViews(manifest: StaffWorkspaceManifest): Set<string> {
  return new Set(manifest.restrictedViews ?? manifest.workspaces.flatMap((workspace) => workspace.views));
}

/**
 * Whether this exact account name may open one view right now. Unlisted views keep their existing
 * behavior; a restricted view allows any current workspace grant to that view.
 */
export function canAccessStaffView(
  manifest: StaffWorkspaceManifest,
  accountName: string,
  formId: string
): boolean {
  if (!restrictedStaffViews(manifest).has(formId)) return true;
  return manifest.workspaces.some(
    (workspace) => workspace.views.includes(formId) && workspace.accounts.includes(accountName)
  );
}

/** The workspaces this exact account name currently belongs to, in manifest order. */
export function workspacesForAccount(
  manifest: StaffWorkspaceManifest,
  accountName: string
): StaffWorkspace[] {
  return manifest.workspaces.filter((workspace) => workspace.accounts.includes(accountName));
}
