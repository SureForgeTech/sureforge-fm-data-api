// fmweb-managed: runtime template v27. Keep this file identical to the shipped template.
import { acceptsNewRecords, standardFieldsCss, starterById } from '@fmweb/shared';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { GET as getHealth } from '../../api/health/route';
import { previewIntakes } from '../../../lib/intake-registry';
import { accentStyle, portalStyle } from '../../../lib/portal-style';
import { deployMode } from '../../../lib/preview-security';
import { IntakeForm } from './intake-form';

export const dynamic = 'force-dynamic';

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
  if (!acceptsNewRecords(example.definition)) {
    // There is no form to show: visitors go to the records, or staff to the staff area.
    const access = example.definition.views?.list?.access;
    redirect(access === 'public' || access === 'customer' ? `/portal/${id}` : `/staff/${id}`);
  }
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
  const listAccess = example.definition.views?.list?.access;
  const listHref = listAccess === 'public' || listAccess === 'customer' ? `/portal/${id}` : undefined;
  // The release this page is served with, read from the portal's own no-store health response.
  const health = await (await getHealth()).json() as { version?: unknown };
  const initialRelease = typeof health.version === 'string' ? health.version : undefined;
  return <main className="portal-shell" data-portal-style={portalStyle(definition.id)} style={accentStyle(definition.branding?.accentColor)}>
    <style>{standardFieldsCss()}</style>
    <IntakeForm definition={definition} layout={layout} published={published} mode={mode}
      sampleListHref={mode === 'sample' && listAccess !== 'customer' ? listHref : undefined} initialRelease={initialRelease} />
    {(mode === 'filemaker' || listAccess === 'customer') && listHref ? <nav className="portal-shell-nav" aria-label="Records">
      <Link href={listHref}>{listAccess === 'customer' ? 'Sign in to see your records' : 'Browse and search records'}</Link>
    </nav> : null}
  </main>;
}
