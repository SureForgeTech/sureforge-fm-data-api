// fmweb-managed: runtime template v27. Keep this file identical to the shipped template.
import { standardFieldsCss, starterById } from '@fmweb/shared';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { previewIntakes } from '../../../lib/intake-registry';
import { deployMode } from '../../../lib/preview-security';
import { IntakeForm } from './intake-form';

export const dynamic = 'force-dynamic';

const starterStyles = new Map([
  ['feedback-request', 'light'], ['suggestion-box', 'light'],
  ['contact-form', 'gray'], ['support-ticket', 'gray'],
  ['event-registration', 'warm'], ['rsvp', 'warm'],
  ['application', 'slate'], ['membership-signup', 'slate'],
  ['service-inquiry', 'cool'], ['appointment-request', 'cool']
]);

const sampleFieldHelp = new Set([
  'Use invented information in this sample.',
  'Shown publicly. Use invented information in this sample.',
  'Shown publicly.',
  'Optional. Never shown on the public pages.'
]);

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
  const mode = published || process.env.FMWEB_REGISTRATION_MODE === 'filemaker' ? 'filemaker' : 'sample';
  const starter = mode === 'filemaker' ? starterById(id) : undefined;
  if (starter) {
    const sample = starter.example().definition;
    const views = example.definition.views;
    const publicFields = new Set([
      ...(views?.list?.access === 'public' ? views.list.fields : []),
      ...(views?.detail?.access === 'public' ? views.detail.fields : [])
    ]);
    const revisedHelp = new Map<string, string>();
    definition.fields = definition.fields.map((field) => {
      if (!sampleFieldHelp.has(field.helpText)) return field;
      const helpText = publicFields.has(field.id) ? 'Shown publicly.' : '';
      revisedHelp.set(field.fmFieldName, helpText);
      return { ...field, helpText };
    });
    layout.objects = layout.objects.map((object) => object.type === 'field' && revisedHelp.has(object.fmFieldName)
      ? { ...object, helpText: revisedHelp.get(object.fmFieldName) }
      : object);
    if (definition.description === sample.description) definition.description = starter.copy.description;
    if (definition.submitLabel === sample.submitLabel) definition.submitLabel = starter.copy.submitLabel;
    if (definition.successMessage === starter.copy.successMessage
      || definition.successMessage === sample.successMessage) {
      definition.successMessage = 'Thank you. Your submission has been received.';
    }
  }
  const listHref = example.definition.views?.list?.access === 'public' ? `/portal/${id}` : undefined;
  return <main className="portal-shell" data-portal-style={starterStyles.get(definition.id) ?? "light"} style={{ '--portal-accent': definition.branding?.accentColor } as React.CSSProperties}>
    <style>{standardFieldsCss()}</style>
    <IntakeForm definition={definition} layout={layout} published={published} mode={mode}
      sampleListHref={mode === 'sample' ? listHref : undefined} />
    {mode === 'filemaker' && listHref ? <nav className="portal-shell-nav" aria-label="Records">
      <Link href={listHref}>Browse and search records</Link>
    </nav> : null}
  </main>;
}
