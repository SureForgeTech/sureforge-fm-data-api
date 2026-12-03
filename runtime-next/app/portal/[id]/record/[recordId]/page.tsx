import Link from 'next/link';
import { cookies } from 'next/headers';
import { notFound } from 'next/navigation';
import { previewIntakes } from '../../../../../lib/intake-registry';
import { portalSourceFor } from '../../../../../lib/portal-source';
import { portalDetail, portalView } from '../../../../../lib/portal-views';
import { staffAccounts, staffIdentityFor } from '../../../../../lib/staff-session';

export const dynamic = 'force-dynamic';

async function staffSignedIn(): Promise<boolean> {
  const jar = await cookies();
  return staffIdentityFor({ headers: { get: (name: string) => name.toLowerCase() === 'cookie' ? jar.toString() : null } },
    staffAccounts()) !== undefined;
}

export default async function PortalRecord({ params }: {
  params: Promise<{ id: string; recordId: string }>;
}): Promise<React.JSX.Element> {
  const { id, recordId } = await params;
  const example = await previewIntakes.load(id);
  if (!example?.definition.views?.detail) notFound();
  const view = portalView(example.definition, 'detail');
  if (view.access === 'staff' && !(await staffSignedIn())) {
    return <main style={{ maxWidth: 688, margin: '0 auto', padding: 24 }}>
      <h1>Staff sign-in is required</h1>
      <p>These records are for signed-in staff. Sign in at the staff area, then open this page again.</p>
    </main>;
  }
  const source = portalSourceFor(example.definition, example.layout.fmLayoutName ?? '', 'detail');
  const outcome = source ? await portalDetail(example.definition, source, recordId) : { status: 'uncertain' as const };
  const found = outcome.status === 'ok' ? outcome : undefined;
  if (!found) {
    if (outcome.status === 'uncertain') {
      return <main style={{ maxWidth: 688, margin: '0 auto', padding: 24 }}>
        <p><Link href={`/portal/${id}`}>← {example.definition.title}</Link></p>
        <p role="alert">The record could not be read. Try again shortly.</p>
      </main>;
    }
    notFound();
  }
  return <main style={{ maxWidth: 688, margin: '0 auto', padding: 24 }}>
    <p><Link href={`/portal/${id}`}>← {example.definition.title}</Link></p>
    <h1>{view.fields[0] ? found.record.values[view.fields[0].id] : example.definition.title}</h1>
    <dl>{view.fields.map((field) => <div key={field.id}>
      <dt>{field.label}</dt><dd>{found.record.values[field.id]}</dd>
    </div>)}</dl>
  </main>;
}
