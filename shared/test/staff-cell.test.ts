import { describe, expect, it } from 'vitest';
import { contactsStaffGridExample, contactsStaffGridRecords } from '../src/contacts-example';
import { intakeDefinitionSchema, validateStaffCell } from '../src/intake';
import { eventRegistrationExample } from '../src/intake-starters';

const example = contactsStaffGridExample();

describe('the opted-in staff grid of one published layout', () => {
  it('carries the author’s columns beside the published fields', () => {
    expect(example.definition.staffGrid).toEqual({ columns: ['FirstName', 'Amount', 'Display Name'] });
    // Status is mapped but not selected; Display Name is selected but never mapped.
    expect(example.definition.fields.map((field) => field.fmFieldName)).toEqual(['FirstName', 'Amount', 'Status']);
    expect(example.definition.fields.some((field) => field.fmFieldName === 'Display Name')).toBe(false);
    expect(example.layout.fmLayoutName).toBe('Contacts');
    // A form that never opted in still opens unchanged: the grid is additive.
    expect(eventRegistrationExample().definition.staffGrid).toBeUndefined();
  });

  it('refuses a column chosen twice or an option the contract does not define', () => {
    const base = example.definition;
    expect(() => intakeDefinitionSchema.parse({ ...base, staffGrid: { columns: ['FirstName', 'FirstName'] } }))
      .toThrow(/chosen once/);
    expect(() => intakeDefinitionSchema.parse({ ...base, staffGrid: { columns: [] } })).toThrow();
    expect(() => intakeDefinitionSchema.parse({ ...base, staffGrid: { columns: ['FirstName'], readOnly: true } })).toThrow();
  });

  it('reads a second page of synthetic rows out of the fixture', () => {
    const records = contactsStaffGridRecords();
    expect(records).toHaveLength(30);
    expect(records[27]?.values.FirstName).toBe('Zoe Faro');
    expect(records.every((record) => record.values['Display Name'] === record.values.FirstName?.toUpperCase())).toBe(true);
    expect(records.every((record) => /^\d{1,80}$/.test(record.recordId) && /^\d{1,80}$/.test(record.modId))).toBe(true);
  });
});

describe('one cell of the staff grid', () => {
  it('writes exactly the selected field, checked against its own rules', () => {
    const name = validateStaffCell(example.definition, 'name', 'Ada Lovelace');
    expect(name).toMatchObject({ editable: true, valid: true, fieldData: { FirstName: 'Ada Lovelace' } });
    // One field comes back, so a cell write can never carry the rest of the row.
    expect(Object.keys(name.fieldData)).toEqual(['FirstName']);

    expect(validateStaffCell(example.definition, 'score', '42'))
      .toMatchObject({ editable: true, valid: true, fieldData: { Amount: 42 } });
    // Clearing an optional cell is a value the same rules accept.
    expect(validateStaffCell(example.definition, 'score', ''))
      .toMatchObject({ editable: true, valid: true, fieldData: { Amount: '' } });
  });

  it('refuses a cell the author did not select and a field the form does not map', () => {
    // Status is a published input but not a column: outside the allowlist, it is not writable.
    expect(validateStaffCell(example.definition, 'status', 'Active')).toMatchObject({ editable: false, fieldData: {} });
    // Display Name is a column with no input behind it - a calculation the form never maps.
    expect(validateStaffCell(example.definition, 'display-name', 'ANYONE')).toMatchObject({ editable: false });
    expect(validateStaffCell(example.definition, 'no-such-field', 'x')).toMatchObject({ editable: false });
    expect(validateStaffCell(example.definition, 42, 'x')).toMatchObject({ editable: false });
    expect(validateStaffCell(example.definition, undefined, 'x')).toMatchObject({ editable: false });
    expect(validateStaffCell({ ...example.definition, staffGrid: undefined }, 'name', 'Ada')).toMatchObject({ editable: false });
  });

  it('refuses a value that breaks the field’s own rules', () => {
    expect(validateStaffCell(example.definition, 'name', '   '))
      .toMatchObject({ editable: true, valid: false, errors: [expect.objectContaining({ code: 'required' })] });
    expect(validateStaffCell(example.definition, 'name', 'x'.repeat(121)))
      .toMatchObject({ editable: true, valid: false, errors: [expect.objectContaining({ code: 'length' })] });
    expect(validateStaffCell(example.definition, 'score', 'abc')).toMatchObject({ editable: true, valid: false });
    expect(validateStaffCell(example.definition, 'score', '2.5')).toMatchObject({ editable: true, valid: false });
    expect(validateStaffCell(example.definition, 'score', '-4')).toMatchObject({ editable: true, valid: false });
    // A number arrives as text from the cell; anything else is not this contract's input.
    expect(validateStaffCell(example.definition, 'score', 42 as unknown)).toMatchObject({ editable: true, valid: false });
    expect(validateStaffCell(example.definition, 'name', null as unknown)).toMatchObject({ editable: true, valid: false });
    // An invalid cell never carries a value to write.
    expect(validateStaffCell(example.definition, 'score', 'abc').fieldData).toEqual({});
  });

  it('edits one text or number field at a time, never another kind', () => {
    const withSelection = intakeDefinitionSchema.parse({
      ...example.definition,
      fields: [...example.definition.fields,
        { id: 'tier', fmFieldName: 'Tier', label: 'Tier', kind: 'select', options: ['Gold', 'Silver'] }],
      staffGrid: { columns: ['FirstName', 'Amount', 'Display Name', 'Tier'] }
    });
    expect(validateStaffCell(withSelection, 'tier', 'Gold')).toMatchObject({ editable: false, fieldData: {} });
    // The supported kinds still write.
    expect(validateStaffCell(withSelection, 'name', 'Grace')).toMatchObject({ editable: true, valid: true });
    expect(validateStaffCell(withSelection, 'score', '7')).toMatchObject({ editable: true, valid: true });
  });
});
