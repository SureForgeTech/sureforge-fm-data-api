// fmweb-managed: runtime template v27. Keep this file identical to the shipped template.
import CustomerSignIn, { CustomerSignInPage } from '../../customer-sign-in';
import { CUSTOMER_COOKIE, customerViewAccess } from '../../../../../lib/customer-session';
import type { Metadata } from 'next';
import Link from 'next/link';
import { cookies } from 'next/headers';
import { notFound } from 'next/navigation';
import { previewIntakes } from '../../../../../lib/intake-registry';
import { accentStyle, portalStyle } from '../../../../../lib/portal-style';
import { portalSourceFor, sampleCustomer } from '../../../../../lib/portal-source';
import { portalDetail, portalView } from '../../../../../lib/portal-views';
import { staffViewAccess } from '../../../../../lib/staff-workspaces';

export const dynamic = 'force-dynamic';

/** The cookie the staff area set, read server-side and checked against the current workspace grant. */
async function staffOpen(id: string): Promise<'ok' | 'unauthenticated' | 'denied'> {
  const jar = await cookies();
  const access = await staffViewAccess({ headers: { get: (name: string) => name.toLowerCase() === 'cookie' ? jar.toString() : null } }, id);
  return access.status === 'ok' ? 'ok' : access.status === 'unauthenticated' ? 'unauthenticated' : 'denied';
}

type PortalRecordProps = {
  params: Promise<{ id: string; recordId: string }>;
};

export async function generateMetadata({ params }: PortalRecordProps): Promise<Metadata> {
  const example = await previewIntakes.load((await params).id);
  return { title: example?.definition.title, robots: { index: false } };
}

export default async function PortalRecord({ params }: PortalRecordProps): Promise<React.JSX.Element> {
  const { id, recordId } = await params;
  const example = await previewIntakes.load(id);
  if (!example?.definition.views?.detail) notFound();
  const view = portalView(example.definition, 'detail');
  if (view.access === 'staff') {
    const open = await staffOpen(id);
    if (open === 'denied') notFound();
    if (open === 'unauthenticated') {
      return <main className="portal-shell" data-portal-style={portalStyle(id)}
        style={accentStyle(example.definition.branding?.accentColor)}>
        <header className="portal-header">
          <h1>Staff sign-in is required</h1>
          <p className="portal-description">These records are for signed-in staff. Sign in at the staff area, then open this page again.</p>
          <p><Link href={`/staff/${id}`}>Go to the staff area</Link></p>
        </header>
      </main>;
    }
  }
  let viewer: string | undefined;
  if (view.access === 'customer') {
    const access = customerViewAccess((await cookies()).get(CUSTOMER_COOKIE)?.value);
    if (access.status !== 'ok') return <CustomerSignInPage id={id} title={example.definition.title}
      organization={example.definition.branding?.organizationName} accent={example.definition.branding?.accentColor}
      address={access.status === 'limited' ? access.address : undefined} sampleAddress={sampleCustomer(example.definition)} />;
    viewer = access.address;
  }
  const source = portalSourceFor(example.definition, example.layout.fmLayoutName ?? '', 'detail', undefined, viewer);
  const outcome = source ? await portalDetail(example.definition, source, recordId, viewer) : { status: 'uncertain' as const };
  if (outcome.status === 'not-found') notFound();
  const record = outcome.status === 'ok' ? outcome.record : undefined;
  const title = (view.fields[0] && record?.values[view.fields[0].id]) || example.definition.title;
  return <main className="portal-shell" data-portal-style={portalStyle(id)} style={accentStyle(example.definition.branding?.accentColor)}>
    <header className="portal-header">
      <Link href={`/portal/${id}`}>← {example.definition.title}</Link>
      <h1>{title}</h1>
    </header>
    {viewer ? <CustomerSignIn id={id} address={viewer} /> : null}
    {record ? <dl className="portal-panel portal-record-details">{view.fields.map((field) => <div key={field.id}>
        <dt>{field.label}</dt><dd>{record.values[field.id]}</dd>
      </div>)}</dl>
      : <p className="portal-error" role="alert">The record could not be read. Try again shortly.</p>}
  </main>;
}
