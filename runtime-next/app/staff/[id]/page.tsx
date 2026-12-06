// fmweb-managed: runtime template v27. Keep this file identical to the shipped template.
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { previewIntakes } from '../../../lib/intake-registry';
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
  return <main style={{ maxWidth: 880, margin: '0 auto', padding: 24, boxSizing: 'border-box', width: '100%' }}>
    <StaffApp intakeId={example.definition.id} title={example.definition.title} />
  </main>;
}
