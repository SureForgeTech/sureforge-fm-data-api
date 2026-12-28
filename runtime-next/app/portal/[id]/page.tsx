// fmweb-managed: runtime template v27. Keep this file identical to the shipped template.
import { acceptsNewRecords } from '@fmweb/shared';
import CustomerSignIn, { CustomerSignInPage } from './customer-sign-in';
import { CUSTOMER_COOKIE, customerViewAccess } from '../../../lib/customer-session';
import type { Metadata } from 'next';
import Link from 'next/link';
import { cookies } from 'next/headers';
import { notFound } from 'next/navigation';
import { previewIntakes } from '../../../lib/intake-registry';
import { portalSourceFor, sampleCustomer } from '../../../lib/portal-source';
import { accentStyle, portalStyle } from '../../../lib/portal-style';
import { deployMode } from '../../../lib/preview-security';
import { portalList, portalView } from '../../../lib/portal-views';
import { staffViewAccess } from '../../../lib/staff-workspaces';

export const dynamic = 'force-dynamic';

/** The cookie the staff area set, read server-side and checked against the current workspace grant. */
async function staffOpen(id: string): Promise<'ok' | 'unauthenticated' | 'denied'> {
  const jar = await cookies();
  const access = await staffViewAccess({ headers: { get: (name: string) => name.toLowerCase() === 'cookie' ? jar.toString() : null } }, id);
  return access.status === 'ok' ? 'ok' : access.status === 'unauthenticated' ? 'unauthenticated' : 'denied';
}

type PortalRecordsProps = {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ page?: string; q?: string }>;
};

export async function generateMetadata({ params }: Pick<PortalRecordsProps, 'params'>): Promise<Metadata> {
  const example = await previewIntakes.load((await params).id);
  return { title: example?.definition.title, robots: { index: false } };
}

export default async function PortalRecords({ params, searchParams }: PortalRecordsProps): Promise<React.JSX.Element> {
  const { id } = await params;
  const query = await searchParams;
  const example = await previewIntakes.load(id);
  if (!example?.definition.views?.list) notFound();
  const view = portalView(example.definition, 'list');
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
  const source = portalSourceFor(example.definition, example.layout.fmLayoutName ?? '', 'list', undefined, viewer);
  const parsed = Number(query.page ?? '1');
  const outcome = source ? await portalList(example.definition, 'list', source,
    { page: Number.isInteger(parsed) ? parsed : 1, q: query.q ?? '' }, viewer) : { status: 'uncertain' as const };
  const search = outcome.status === 'ok' ? outcome.query : typeof query.q === 'string' ? query.q.slice(0, 200) : '';
  const choices = new Set(example.definition.fields.filter((field) => field.kind === 'select' && field.display !== 'checkbox').map((field) => field.id));
  const adds = acceptsNewRecords(example.definition);
  const searchable = search || (outcome.status === 'ok' && outcome.total > 0);
  return <main className="portal-shell portal-records" data-portal-style={portalStyle(id)}
    data-portal-view={id === 'people-directory' ? 'cards' : undefined}
    style={accentStyle(example.definition.branding?.accentColor)}>
    <header className="portal-header">
      {example.definition.branding?.organizationName ? <p className="portal-organization">{example.definition.branding.organizationName}</p> : null}
      <h1>{example.definition.title}</h1>
      <p className="portal-description">{viewer ? 'The records we have for you.' : 'Browse and search records.'}</p>
    </header>
    {viewer ? <CustomerSignIn id={id} address={viewer} /> : null}
    {searchable || adds ? <div className="portal-panel portal-toolbar">
      {searchable ? <form method="get" action={`/portal/${id}`} role="search">
        <label htmlFor="q">Search
          <input id="q" name="q" type="search" defaultValue={search} maxLength={200} />
        </label>
        <button type="submit">Search</button>
      </form> : null}
      {adds ? <nav className="portal-shell-nav" aria-label="Form"><Link href={`/intake/${id}`}>{example.definition.submitLabel}</Link></nav> : null}
    </div> : null}
    {outcome.status === 'uncertain' ? <p className="portal-error" role="alert">The records could not be read. Try again shortly.</p>
      : outcome.total === 0 ? <p className="portal-empty" aria-live="polite">{search ? <>No records match “{search}”. <Link href={`/portal/${id}`}>Show all</Link></> : adds || deployMode() ? 'No records yet.' : 'This preview has no records to show. The published page shows the records in FileMaker.'}</p>
        : <>
          <p className="portal-count" aria-live="polite">{outcome.total} record{outcome.total === 1 ? '' : 's'}{outcome.query ? ` matching “${outcome.query}”` : ''}</p>
          <div className="portal-panel portal-table-scroll" role="region" aria-label="Records table" tabIndex={0}>
            <table role="table">
              <thead role="rowgroup"><tr role="row">{view.fields.map((field) => <th role="columnheader" key={field.id} scope="col">{field.label}</th>)}<th role="columnheader" scope="col">Open</th></tr></thead>
              <tbody role="rowgroup">{outcome.records.map((record) => <tr role="row" key={record.recordId}>
                {view.fields.map((field) => <td role="cell" key={field.id} data-label={field.label} data-kind={choices.has(field.id) ? 'select' : undefined}>
                  {choices.has(field.id) && record.values[field.id] ? <span className="portal-tag">{record.values[field.id]}</span> : record.values[field.id]}
                </td>)}
                <td role="cell"><Link href={`/portal/${id}/record/${record.recordId}`}
                  aria-label={`Open ${record.values[view.fields[0]?.id ?? ''] || `record ${record.recordId}`}`}>Open</Link></td>
              </tr>)}</tbody>
            </table>
          </div>
          {outcome.pages > 1 ? <nav className="portal-pages" aria-label="Pages">
            {outcome.page > 1 ? <Link rel="prev" href={`/portal/${id}?page=${outcome.page - 1}${outcome.query ? `&q=${encodeURIComponent(outcome.query)}` : ''}`}>Previous</Link> : null}
            {' '}<span>Page {outcome.page} of {outcome.pages}</span>{' '}
            {outcome.page < outcome.pages ? <Link rel="next" href={`/portal/${id}?page=${outcome.page + 1}${outcome.query ? `&q=${encodeURIComponent(outcome.query)}` : ''}`}>Next</Link> : null}
          </nav> : null}
        </>}
  </main>;
}
