import { INTAKE_SCHEMA_VERSION, intakeDefinitionSchema, intakeLayout } from './intake';
import { createBlankLayout, layoutDefinitionSchema, type LayoutDefinition } from './layout-schema';

/**
 * A synthetic Contacts app with the staff grid opted in for one published layout. The form's
 * Name and Score inputs map to the Contacts layout's own FirstName and Amount fields - the
 * editable text and number the first slice supports - Status is mapped but not a selected
 * column, and Display Name is a column the author selected that the form never maps: a
 * FileMaker calculation shows in it and can only ever show. The names line up with the
 * repository's mock FileMaker server, so the same fixture drives the synthetic tests and a run
 * against the mock. Entirely synthetic: no saved profile, server address or customer data.
 */
export function contactsStaffGridExample(): { definition: ReturnType<typeof intakeDefinitionSchema.parse>; layout: LayoutDefinition } {
  const definition = intakeDefinitionSchema.parse({
    schemaVersion: INTAKE_SCHEMA_VERSION,
    id: 'contacts',
    environmentId: 'sample',
    layoutId: 'c5555555-5555-4333-8222-555555555555',
    title: 'Contacts',
    description: 'A synthetic contact list with a staff grid beside the staff list.',
    submitLabel: 'Add contact',
    successMessage: 'Sample contact accepted. No FileMaker record was created.',
    fields: [
      { id: 'name', fmFieldName: 'FirstName', label: 'Name', kind: 'text', required: true, maxLength: 120 },
      { id: 'score', fmFieldName: 'Amount', label: 'Score', kind: 'number', maxLength: 12, validation: 'nonnegative-integer' },
      { id: 'status', fmFieldName: 'Status', label: 'Status', kind: 'text', maxLength: 40 }
    ],
    staffGrid: { columns: ['FirstName', 'Amount', 'Display Name'] },
    staffDashboard: { sumFieldId: 'score', groupFieldId: 'status', filterFieldId: 'status' }
  });
  const blank = createBlankLayout('Contacts');
  const source = layoutDefinitionSchema.parse({
    ...blank,
    id: definition.layoutId,
    fmLayoutName: 'Contacts',
    objects: definition.fields.map((field, index) => ({
      type: 'field',
      id: `b5555555-0000-4000-8000-${String(index).padStart(12, '0')}`,
      name: field.label,
      fmFieldName: field.fmFieldName,
      x: 24, y: 24 + index * 80, width: 560, height: 34,
      kind: 'normal',
      label: field.label
    })).concat([{
      type: 'field',
      id: 'b5555555-0000-4000-8000-0000000000ff',
      name: 'Display Name',
      fmFieldName: 'Display Name',
      x: 24, y: 24 + definition.fields.length * 80, width: 560, height: 34,
      kind: 'calculation',
      label: 'Display Name'
    }])
  });
  return { definition, layout: intakeLayout(definition, source) };
}

/** One synthetic record of the Contacts grid: ids a read would carry and values it authorized. */
export interface ContactsStaffGridRecord {
  recordId: string;
  modId: string;
  values: Record<string, string>;
}

/**
 * A synthetic read of thirty contacts: two pages at the grid's own page size, scores that tie
 * and order differently as numbers than as text, and one name that only exists on the second
 * page - so sorting and filtering have something beyond the first page to find.
 */
export function contactsStaffGridRecords(): ContactsStaffGridRecord[] {
  const statuses = ['Lead', 'Active', 'Closed'];
  return Array.from({ length: 30 }, (_, index) => {
    const name = index === 27 ? 'Zoe Faro' : `Contact ${String(index + 1).padStart(2, '0')}`;
    const score = String((index * 7) % 11);
    return {
      recordId: String(index + 1),
      modId: String(100 + index),
      values: { FirstName: name, Amount: score, Status: statuses[index % 3]!, 'Display Name': name.toUpperCase() }
    };
  });
}
