import type { Metadata } from 'next';
import Link from 'next/link';
import { cookies } from 'next/headers';
import { notFound } from 'next/navigation';
import { previewIntakes } from '../../../lib/intake-registry';
import { portalSourceFor } from '../../../lib/portal-source';
import { portalList, portalView } from '../../../lib/portal-views';
import { staffSignedIn } from '../../../lib/staff-session';

export const dynamic = 'force-dynamic';

/** The cookie the staff area set, read server-side: the browser never holds anything else. */
async function staffOpen(): Promise<boolean> {
  const jar = await cookies();
  return staffSignedIn({ headers: { get: (name: string) => name.toLowerCase() === 'cookie' ? jar.toString() : null } });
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
  if (view.access === 'staff' && !(await staffOpen())) {
    return <main style={{ maxWidth: 688, margin: '0 auto', padding: 24 }}>
      <h1>Staff sign-in is required</h1>
      <p>These records are for signed-in staff. Sign in at the staff area, then open this page again.</p>
    </main>;
  }
  const source = portalSourceFor(example.definition, example.layout.fmLayoutName ?? '', 'list');
  const parsed = Number(query.page ?? '1');
  const outcome = source ? await portalList(example.definition, 'list', source,
    { page: Number.isInteger(parsed) ? parsed : 1, q: query.q ?? '' }) : { status: 'uncertain' as const };
  const search = outcome.status === 'ok' ? outcome.query : typeof query.q === 'string' ? query.q.slice(0, 200) : '';
  return <main className="portal-records" style={{ maxWidth: 880, margin: '0 auto', padding: 24 }}>
    <h1>{example.definition.title}</h1>
    <p>Browse and search records.</p>
    <p><Link href={`/intake/${id}`}>{example.definition.submitLabel}</Link></p>
    {search || (outcome.status === 'ok' && outcome.total > 0) ? <form method="get" action={`/portal/${id}`}>
      <label htmlFor="q">Search</label>{' '}
      <input id="q" name="q" defaultValue={search} maxLength={200} />
      {' '}<button type="submit">Search</button>
    </form> : null}
    {outcome.status === 'uncertain' ? <p role="alert">The records could not be read. Try again shortly.</p>
      : outcome.total === 0 ? <p aria-live="polite">{search ? <>No records match “{search}”. <Link href={`/portal/${id}`}>Show all</Link></> : 'No records yet.'}</p>
        : <>
          <p aria-live="polite">{outcome.total} record{outcome.total === 1 ? '' : 's'}{outcome.query ? ` matching “${outcome.query}”` : ''}</p>
          <div className="portal-table-scroll" role="region" aria-label="Records table" tabIndex={0}>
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
