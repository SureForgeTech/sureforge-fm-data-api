// fmweb-managed: runtime template v25. Keep this file identical to the shipped template.
import { standardFieldsCss } from '@fmweb/shared';
import { notFound } from 'next/navigation';
import { previewIntakes } from '../../../lib/intake-registry';
import { deployMode } from '../../../lib/preview-security';
import { IntakeForm } from './intake-form';

export const dynamic = 'force-dynamic';

export default async function IntakePage({ params }: { params: Promise<{ id: string }> }): Promise<React.JSX.Element> {
  const { id } = await params;
  const example = await previewIntakes.load(id);
  if (!example) notFound();
  const definition = { ...example.definition };
  delete definition.postSubmitScript;
  delete definition.confirmation;
  delete definition.views;
  const layout = { ...example.layout };
  delete layout.fmLayoutName;
  return <main style={{ maxWidth: 688, margin: '0 auto', padding: 24, boxSizing: 'border-box', width: '100%' }}>
    <style>{standardFieldsCss()}</style>
    <IntakeForm definition={definition} layout={layout} mode={deployMode() || process.env.FMWEB_REGISTRATION_MODE === 'filemaker' ? 'filemaker' : 'sample'} />
  </main>;
}
