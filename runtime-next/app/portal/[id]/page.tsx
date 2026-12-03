import Link from 'next/link';
import { cookies } from 'next/headers';
import { notFound } from 'next/navigation';
import { previewIntakes } from '../../../lib/intake-registry';
import { portalSourceFor } from '../../../lib/portal-source';
import { portalList, portalView } from '../../../lib/portal-views';
import { staffAccounts, staffIdentityFor } from '../../../lib/staff-session';

export const dynamic = 'force-dynamic';

/** The cookie the staff area set, read server-side: the browser never holds anything else. */
async function staffSignedIn(): Promise<boolean> {
  const jar = await cookies();
  return staffIdentityFor({ headers: { get: (name: string) => name.toLowerCase() === 'cookie' ? jar.toString() : null } },
    staffAccounts()) !== undefined;
}

export default async function PortalRecords({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ page?: string; q?: string }>;
}): Promise<React.JSX.Element> {
  const { id } = await params;
  const query = await searchParams;
  const example = await previewIntakes.load(id);
  if (!example?.definition.views?.list) notFound();
  const view = portalView(example.definition, 'list');
  if (view.access === 'staff' && !(await staffSignedIn())) {
    return <main style={{ maxWidth: 688, margin: '0 auto', padding: 24 }}>
      <h1>Staff sign-in is required</h1>
      <p>These records are for signed-in staff. Sign in at the staff area, then open this page again.</p>
    </main>;
  }
  const source = portalSourceFor(example.definition, example.layout.fmLayoutName ?? '', 'list');
  const parsed = Number(query.page ?? '1');
  const outcome = source ? await portalList(example.definition, 'list', source,
    { page: Number.isInteger(parsed) ? parsed : 1, q: query.q ?? '' }) : { status: 'uncertain' as const };
  return <main style={{ maxWidth: 880, margin: '0 auto', padding: 24 }}>
    <p><Link href={`/intake/${id}`}>{example.definition.title}</Link></p>
    <h1>{example.definition.title} — records</h1>
    {outcome.status === 'uncertain' ? <p role="alert">The records could not be read. Try again shortly.</p>
      : outcome.total === 0 ? <p>No records{outcome.query ? ` match “${outcome.query}”` : ''} yet.</p>
        : <>
          <form method="get" action={`/portal/${id}`}>
            <label htmlFor="q">Search</label>{' '}
            <input id="q" name="q" defaultValue={outcome.query} maxLength={200} />
            {' '}<button type="submit">Search</button>
          </form>
          <p aria-live="polite">{outcome.total} record{outcome.total === 1 ? '' : 's'}{outcome.query ? ` matching “${outcome.query}”` : ''}</p>
          <table>
            <thead><tr>{view.fields.map((field) => <th key={field.id} scope="col">{field.label}</th>)}<th scope="col"><span className="visually-hidden">Open</span></th></tr></thead>
            <tbody>{outcome.records.map((record) => <tr key={record.recordId}>
              {view.fields.map((field) => <td key={field.id}>{record.values[field.id]}</td>)}
              <td><Link href={`/portal/${id}/record/${record.recordId}`}>Open</Link></td>
            </tr>)}</tbody>
          </table>
          {outcome.pages > 1 ? <nav aria-label="Pages">
            {outcome.page > 1 ? <Link rel="prev" href={`/portal/${id}?page=${outcome.page - 1}${outcome.query ? `&q=${encodeURIComponent(outcome.query)}` : ''}`}>Previous</Link> : null}
            {' '}<span>Page {outcome.page} of {outcome.pages}</span>{' '}
            {outcome.page < outcome.pages ? <Link rel="next" href={`/portal/${id}?page=${outcome.page + 1}${outcome.query ? `&q=${encodeURIComponent(outcome.query)}` : ''}`}>Next</Link> : null}
          </nav> : null}
        </>}
  </main>;
}
