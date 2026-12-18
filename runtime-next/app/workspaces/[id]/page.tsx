// fmweb-managed: runtime template v27. Keep this file identical to the shipped template.
import type { Metadata } from 'next';
import Link from 'next/link';
import { cookies } from 'next/headers';
import { notFound } from 'next/navigation';
import { canAccessStaffView } from '@fmweb/shared';
import { previewIntakes } from '../../../lib/intake-registry';
import { staffViewAccess } from '../../../lib/staff-workspaces';

export const dynamic = 'force-dynamic';

type WorkspacePageProps = { params: Promise<{ id: string }> };

export async function generateMetadata({ params }: WorkspacePageProps): Promise<Metadata> {
  const { id } = await params;
  return { title: `Workspace ${id}`, robots: { index: false } };
}

export default async function WorkspacePage({ params }: WorkspacePageProps): Promise<React.JSX.Element> {
  const { id } = await params;
  const jar = await cookies();
  const access = await staffViewAccess({
    headers: { get: (name: string) => name.toLowerCase() === 'cookie' ? jar.toString() : null }
  }, '');
  if (access.status === 'invalid') {
    return <main className="portal-shell"><h1>Staff workspaces</h1><p className="portal-description">Staff workspaces are not available right now.</p></main>;
  }
  if (access.status === 'unauthenticated') {
    return <main className="portal-shell"><h1>Staff workspaces</h1><p className="portal-description">Sign in at a staff view first, then open this page again.</p></main>;
  }
  if (access.status === 'forbidden') notFound();
  const workspace = access.manifest.workspaces.find((candidate) => candidate.id === id);
  // Unknown workspaces and workspaces this account does not belong to are not found.
  if (!workspace || !workspace.accounts.includes(access.identity.name)) notFound();
  const views = workspace.views.filter((viewId) => canAccessStaffView(access.manifest, access.identity.name, viewId));
  const forms = (await Promise.all(views.map(async (viewId) => ({ viewId, example: await previewIntakes.load(viewId) }))))
    .filter((entry) => entry.example !== undefined);
  return <main className="portal-shell">
    <header className="portal-header">
      <p><Link href="/workspaces">← Staff workspaces</Link></p>
      <h1>{workspace.title}</h1>
    </header>
    {forms.length === 0 ? <p className="portal-description">No published views are available in this workspace.</p> : <ul>
      {forms.map(({ viewId, example }) => <li key={viewId}>
        <Link href={`/staff/${encodeURIComponent(viewId)}`}>{example!.definition.title}</Link>
      </li>)}
    </ul>}
  </main>;
}
