// fmweb-managed: runtime template v27. Keep this file identical to the shipped template.
import type { Metadata } from 'next';
import Link from 'next/link';
import { cookies } from 'next/headers';
import { notFound } from 'next/navigation';
import { previewIntakes } from '../../../lib/intake-registry';
import { portalSourceFor } from '../../../lib/portal-source';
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
      return <main className="portal-shell">
        <header className="portal-header">
          <h1>Staff sign-in is required</h1>
          <p className="portal-description">These records are for signed-in staff. Sign in at the staff area, then open this page again.</p>
        </header>
      </main>;
    }
  }
  const source = portalSourceFor(example.definition, example.layout.fmLayoutName ?? '', 'list');
  const parsed = Number(query.page ?? '1');
  const outcome = source ? await portalList(example.definition, 'list', source,
    { page: Number.isInteger(parsed) ? parsed : 1, q: query.q ?? '' }) : { status: 'uncertain' as const };
  const search = outcome.status === 'ok' ? outcome.query : typeof query.q === 'string' ? query.q.slice(0, 200) : '';
  return <main className="portal-shell portal-records" style={{ '--portal-accent': example.definition.branding?.accentColor } as React.CSSProperties}>
    <header className="portal-header">
      {example.definition.branding?.organizationName ? <p className="portal-organization">{example.definition.branding.organizationName}</p> : null}
      <h1>{example.definition.title}</h1>
      <p className="portal-description">Browse and search records.</p>
    </header>
    <nav className="portal-shell-nav" aria-label="Form"><Link href={`/intake/${id}`}>{example.definition.submitLabel}</Link></nav>
    {search || (outcome.status === 'ok' && outcome.total > 0) ? <form method="get" action={`/portal/${id}`}>
      <label htmlFor="q">Search
        <input id="q" name="q" defaultValue={search} maxLength={200} />
      </label>
      <button type="submit">Search</button>
    </form> : null}
    {outcome.status === 'uncertain' ? <p role="alert">The records could not be read. Try again shortly.</p>
      : outcome.total === 0 ? <p aria-live="polite">{search ? <>No records match “{search}”. <Link href={`/portal/${id}`}>Show all</Link></> : 'No records yet.'}</p>
        : <>
          <p aria-live="polite">{outcome.total} record{outcome.total === 1 ? '' : 's'}{outcome.query ? ` matching “${outcome.query}”` : ''}</p>
          <div className="portal-panel portal-table-scroll" role="region" aria-label="Records table" tabIndex={0}>
            <table>
              <thead><tr>{view.fields.map((field) => <th key={field.id} scope="col">{field.label}</th>)}<th scope="col">Open</th></tr></thead>
              <tbody>{outcome.records.map((record) => <tr key={record.recordId}>
                {view.fields.map((field) => <td key={field.id}>{record.values[field.id]}</td>)}
                <td><Link href={`/portal/${id}/record/${record.recordId}`}
                  aria-label={`Open ${record.values[view.fields[0]?.id ?? ''] || `record ${record.recordId}`}`}>Open</Link></td>
              </tr>)}</tbody>
            </table>
          </div>
          {outcome.pages > 1 ? <nav aria-label="Pages">
            {outcome.page > 1 ? <Link rel="prev" href={`/portal/${id}?page=${outcome.page - 1}${outcome.query ? `&q=${encodeURIComponent(outcome.query)}` : ''}`}>Previous</Link> : null}
            {' '}<span>Page {outcome.page} of {outcome.pages}</span>{' '}
            {outcome.page < outcome.pages ? <Link rel="next" href={`/portal/${id}?page=${outcome.page + 1}${outcome.query ? `&q=${encodeURIComponent(outcome.query)}` : ''}`}>Next</Link> : null}
          </nav> : null}
        </>}
  </main>;
}
