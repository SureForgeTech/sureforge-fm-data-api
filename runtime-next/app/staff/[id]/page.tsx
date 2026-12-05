// fmweb-managed: runtime template v25. Keep this file identical to the shipped template.
import { notFound } from 'next/navigation';
import { previewIntakes } from '../../../lib/intake-registry';
import { StaffApp } from './staff-app';

export const dynamic = 'force-dynamic';

export default async function StaffPage({ params }: { params: Promise<{ id: string }> }): Promise<React.JSX.Element> {
  const { id } = await params;
  const example = await previewIntakes.load(id);
  if (!example) notFound();
  return <main style={{ maxWidth: 880, margin: '0 auto', padding: 24, boxSizing: 'border-box', width: '100%' }}>
    <StaffApp intakeId={example.definition.id} title={example.definition.title} />
  </main>;
}
