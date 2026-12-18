// fmweb-managed: runtime template v27. Keep this file identical to the shipped template.
import type { Metadata } from 'next';
import Link from 'next/link';
import { cookies } from 'next/headers';
import { workspacesForAccount } from '@fmweb/shared';
import { staffViewAccess } from '../../lib/staff-workspaces';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = { title: 'Staff workspaces', robots: { index: false } };

export default async function WorkspacesPage(): Promise<React.JSX.Element> {
  const jar = await cookies();
  const access = await staffViewAccess({
    headers: { get: (name: string) => name.toLowerCase() === 'cookie' ? jar.toString() : null }
  }, '');
  return <main className="portal-shell">
    <header className="portal-header">
      <h1>Staff workspaces</h1>
    </header>
    {access.status === 'unauthenticated' ? <p className="portal-description">Sign in at a staff view first, then open this page again.</p>
      : access.status !== 'ok' ? <p className="portal-description">Staff workspaces are not available right now.</p>
        : workspacesForAccount(access.manifest, access.identity.name).length === 0 ? <p className="portal-description">No workspaces are assigned to this account.</p>
          : <ul>
            {workspacesForAccount(access.manifest, access.identity.name).map((workspace) => <li key={workspace.id}>
              <Link href={`/workspaces/${encodeURIComponent(workspace.id)}`}>{workspace.title}</Link>
            </li>)}
          </ul>}
  </main>;
}
