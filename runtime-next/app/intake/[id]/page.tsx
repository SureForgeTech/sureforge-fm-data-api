// fmweb-managed: runtime template v27. Keep this file identical to the shipped template.
import { standardFieldsCss } from '@fmweb/shared';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { previewIntakes } from '../../../lib/intake-registry';
import { deployMode } from '../../../lib/preview-security';
import { IntakeForm } from './intake-form';

export const dynamic = 'force-dynamic';

type IntakePageProps = { params: Promise<{ id: string }> };

export async function generateMetadata({ params }: IntakePageProps): Promise<Metadata> {
  const example = await previewIntakes.load((await params).id);
  return { title: example?.definition.title };
}

export default async function IntakePage({ params }: IntakePageProps): Promise<React.JSX.Element> {
  const { id } = await params;
  const example = await previewIntakes.load(id);
  if (!example) notFound();
  const definition = { ...example.definition };
  delete definition.postSubmitScript;
  delete definition.confirmation;
  delete definition.views;
  const layout = { ...example.layout };
  delete layout.fmLayoutName;
  const published = deployMode();
  return <main style={{ maxWidth: 688, margin: '0 auto', padding: 24, boxSizing: 'border-box', width: '100%' }}>
    <style>{standardFieldsCss()}</style>
    <IntakeForm definition={definition} layout={layout} published={published}
      mode={published || process.env.FMWEB_REGISTRATION_MODE === 'filemaker' ? 'filemaker' : 'sample'} />
    {example.definition.views?.list?.access === 'public' ? <p><Link href={`/portal/${id}`}>Browse and search records</Link></p> : null}
  </main>;
}
