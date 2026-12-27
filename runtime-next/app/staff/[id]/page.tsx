// fmweb-managed: runtime template v27. Keep this file identical to the shipped template.
import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { notFound } from 'next/navigation';
import { previewIntakes } from '../../../lib/intake-registry';
import { accentStyle, portalStyle } from '../../../lib/portal-style';
import { staffViewAccess } from '../../../lib/staff-workspaces';
import { staffEmailSignInEnabled } from '../../../lib/staff-session';
import { StaffApp } from './staff-app';

export const dynamic = 'force-dynamic';

type StaffPageProps = { params: Promise<{ id: string }> };

export async function generateMetadata({ params }: StaffPageProps): Promise<Metadata> {
  const example = await previewIntakes.load((await params).id);
  return { title: example ? `${example.definition.title} staff` : undefined, robots: { index: false } };
}

export default async function StaffPage({ params }: StaffPageProps): Promise<React.JSX.Element> {
  const { id } = await params;
  const example = await previewIntakes.load(id);
  if (!example) notFound();
  // An already signed-in account without a current grant for a restricted view gets no page;
  // sign-in itself enforces the same grant for a visitor who has not signed in yet.
  const jar = await cookies();
  if (jar.toString()) {
    const access = await staffViewAccess({
      headers: { get: (name: string) => name.toLowerCase() === 'cookie' ? jar.toString() : null }
    }, id);
    if (access.status === 'forbidden' || access.status === 'invalid') notFound();
  }
  return <main className="portal-shell staff-shell" data-portal-style={portalStyle(id)}
    style={accentStyle(example.definition.branding?.accentColor)}>
    <StaffApp intakeId={example.definition.id} title={example.definition.title} emailSignIn={staffEmailSignInEnabled()} />
  </main>;
}
