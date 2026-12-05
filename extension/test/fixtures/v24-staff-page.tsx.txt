import { notFound } from 'next/navigation';
import { previewIntakes } from '../../../lib/intake-registry';
import { StaffApp, type StaffField } from './staff-app';

export const dynamic = 'force-dynamic';

export default async function StaffPage({ params }: { params: Promise<{ id: string }> }): Promise<React.JSX.Element> {
  const { id } = await params;
  const example = await previewIntakes.load(id);
  if (!example) notFound();
  const fields: StaffField[] = example.definition.fields.map((field) => ({
    id: field.id,
    fmFieldName: field.fmFieldName,
    label: field.label,
    kind: field.kind,
    required: field.required,
    maxLength: field.maxLength,
    options: field.options ?? []
  }));
  return <main style={{ maxWidth: 880, margin: '0 auto', padding: 24, boxSizing: 'border-box', width: '100%' }}>
    <StaffApp intakeId={example.definition.id} title={example.definition.title} fields={fields} />
  </main>;
}
