import { describe, expect, it } from 'vitest';
import {
  INTAKE_SCHEMA_VERSION,
  contactsStaffGridExample,
  contactsStaffGridRecords,
  eventRegistrationExample,
  intakeDefinitionSchema,
  parseStaffDashboardFilter,
  summarizeStaffDashboard,
  type StaffDashboardRow
} from '../src/index';

describe('staff dashboard configuration', () => {
  it('is opt-in, validates both field mappings on the form, and keeps old forms unchanged', () => {
    const { definition } = contactsStaffGridExample();
    expect(definition.staffDashboard).toEqual({
      sumFieldId: 'score',
      groupFieldId: 'status',
      filterFieldId: 'status'
    });
    expect(eventRegistrationExample().definition.staffDashboard).toBeUndefined();

    const base = contactsStaffGridExample().definition;
    // The sum must name a mapped Number field of this form.
    for (const sumFieldId of ['name', 'status', 'missing']) {
      expect(() => intakeDefinitionSchema.parse({
        ...base,
        staffDashboard: { sumFieldId, groupFieldId: 'status' }
      }), sumFieldId).toThrow();
    }
    // Group and filter must name mapped fields of this form, never a file or an unknown id.
    const withFile = {
      ...base,
      fields: [...base.fields, { id: 'doc', fmFieldName: 'Doc', label: 'Doc', kind: 'file' as const }]
    };
    for (const staffDashboard of [
      { sumFieldId: 'score', groupFieldId: 'doc' },
      { sumFieldId: 'score', groupFieldId: 'missing' },
      { sumFieldId: 'score', groupFieldId: 'status', filterFieldId: 'doc' },
      { sumFieldId: 'score', groupFieldId: 'status', filterFieldId: 'missing' }
    ]) {
      expect(() => intakeDefinitionSchema.parse({ ...withFile, staffDashboard })).toThrow();
    }
    expect(() => intakeDefinitionSchema.parse({
      ...base,
      staffDashboard: { sumFieldId: 'score', groupFieldId: 'status', extra: true }
    })).toThrow();
  });

  it('drops a dashboard rule from legacy versions 1-8 and keeps it in version 9', () => {
    const saved = {
      id: 'registration',
      layoutId: '11111111-1111-4111-8111-111111111111',
      environmentId: 'development',
      title: 'Event registration',
      staffDashboard: { sumFieldId: 'guests', groupFieldId: 'session' },
      fields: [
        { id: 'guests', fmFieldName: 'Guests', label: 'Guests', kind: 'number', required: true },
        { id: 'session', fmFieldName: 'Session', label: 'Session', kind: 'text' }
      ]
    };
    for (const version of [1, 2, 3, 4, 5, 6, 7, 8]) {
      const opened = intakeDefinitionSchema.parse({ ...saved, schemaVersion: version });
      expect(opened.schemaVersion).toBe(INTAKE_SCHEMA_VERSION);
      expect(opened.staffDashboard).toBeUndefined();
    }
    const current = intakeDefinitionSchema.parse({ ...saved, schemaVersion: INTAKE_SCHEMA_VERSION });
    expect(current.staffDashboard).toEqual({ sumFieldId: 'guests', groupFieldId: 'session' });
  });
});

describe('staff dashboard aggregation', () => {
  const rows: StaffDashboardRow[] = [
    { recordId: '1', values: { Amount: '10', Status: 'Active', Name: 'Ada' } },
    { recordId: '2', values: { Amount: '2.5', Status: 'Lead', Name: 'Grace' } },
    { recordId: '3', values: { Amount: '', Status: 'Active', Name: 'Lin' } },
    { recordId: '4', values: { Amount: '7', Status: '', Name: 'Unspecified' } },
    { recordId: '5', values: { Amount: 'not-a-number', Status: 'Active', Name: 'Mo' } },
    { recordId: '6', values: { Amount: '5', Status: 'Unspecified', Name: 'Pat' } },
    { recordId: '7', values: { Amount: '0', Status: 'Lead', Name: 'Sam' } }
  ];
  const query = { sumField: 'Amount', groupField: 'Status' };

  it('counts every matched record, sums valid amounts, and reports missing and invalid amounts', () => {
    const summary = summarizeStaffDashboard(rows, query);
    expect(summary.matched).toBe(7);
    expect(summary.total).toBe(24.5);
    expect(summary.missingAmounts).toBe(1);
    expect(summary.invalidAmounts).toBe(1);
    expect(summary.groups).toEqual([
      { key: 'Active', label: 'Active', count: 3, total: 10 },
      { key: 'Lead', label: 'Lead', count: 2, total: 2.5 },
      { key: 'Unspecified', label: 'Unspecified', count: 1, total: 5 },
      { key: null, label: 'Unspecified (blank)', count: 1, total: 7 }
    ]);
  });

  it('applies an exact-match filter before computing count, sum and groups', () => {
    const active = summarizeStaffDashboard(rows, {
      ...query,
      filter: { field: 'Status', equals: 'Active' }
    });
    expect(active).toMatchObject({ matched: 3, total: 10, missingAmounts: 1, invalidAmounts: 1 });
    expect(active.groups).toEqual([{ key: 'Active', label: 'Active', count: 3, total: 10 }]);

    // Exact means exact: case and partial matches do not leak into the figures.
    expect(summarizeStaffDashboard(rows, { ...query, filter: { field: 'Status', equals: 'active' } }).matched).toBe(0);
    expect(summarizeStaffDashboard(rows, { ...query, filter: { field: 'Name', equals: 'Unspecified' } })).toMatchObject({
      matched: 1,
      total: 7
    });
    expect(summarizeStaffDashboard(rows, { ...query, filter: { field: 'Name', equals: 'Unspec' } }).matched).toBe(0);
  });

  it('handles an empty dataset and aggregates known totals across multiple pages', () => {
    expect(summarizeStaffDashboard([], query)).toEqual({
      matched: 0,
      total: 0,
      missingAmounts: 0,
      invalidAmounts: 0,
      groups: []
    });

    // 401 synthetic contacts: three full pages of 200 plus one, with ties and blanks beyond page 1.
    const many: StaffDashboardRow[] = Array.from({ length: 401 }, (_, index) => ({
      recordId: String(index + 1),
      values: {
        Amount: index % 17 === 0 ? '' : String((index % 9) + 1),
        Status: index % 3 === 0 ? 'Lead' : index % 3 === 1 ? 'Active' : 'Closed'
      }
    }));
    const all = summarizeStaffDashboard(many, query);
    const expectedSum = many.reduce((sum, row) => sum + Number(row.values.Amount || 0), 0);
    expect(all.matched).toBe(401);
    expect(all.total).toBe(expectedSum);
    expect(all.missingAmounts).toBe(24);
    expect(all.groups.reduce((sum, group) => sum + group.count, 0)).toBe(401);
    expect(all.groups.reduce((sum, group) => sum + (group.total ?? 0), 0)).toBe(expectedSum);

    const filtered = summarizeStaffDashboard(many, { ...query, filter: { field: 'Status', equals: 'Closed' } });
    expect(filtered.matched).toBe(133);
    expect(filtered.groups).toHaveLength(1);
    expect(filtered.groups[0]).toMatchObject({ key: 'Closed', count: 133 });
  });

  it('aggregates the synthetic Contacts fixture and never merges blank with a literal Unspecified label', () => {
    const contacts = contactsStaffGridRecords();
    const summary = summarizeStaffDashboard(contacts, { sumField: 'Amount', groupField: 'Status' });
    const expected = contacts.reduce((sum, row) => sum + Number(row.values.Amount), 0);
    expect(summary.matched).toBe(30);
    expect(summary.total).toBe(expected);
    expect(summary.groups.map((group) => group.key).sort()).toEqual(['Active', 'Closed', 'Lead']);

    const blankAndLiteral = summarizeStaffDashboard([
      { recordId: '1', values: { Amount: '1', Status: '' } },
      { recordId: '2', values: { Amount: '2', Status: '   ' } },
      { recordId: '3', values: { Amount: '4', Status: 'Unspecified' } }
    ], query);
    expect(blankAndLiteral.groups).toHaveLength(2);
    expect(blankAndLiteral.groups.find((group) => group.key === null)).toMatchObject({ count: 2, total: 3 });
    expect(blankAndLiteral.groups.find((group) => group.key === 'Unspecified')).toMatchObject({ count: 1, total: 4 });
  });

  it('reports a sum that cannot be represented as unavailable instead of a figure that arrives as null', () => {
    const huge: StaffDashboardRow[] = [
      { recordId: '1', values: { Amount: '1e308', Status: 'Big' } },
      { recordId: '2', values: { Amount: '1e308', Status: 'Big' } }
    ];
    const summary = summarizeStaffDashboard(huge, query);
    expect(summary.matched).toBe(2);
    expect(summary.total).toBeNull();
    expect(summary.groups[0]!.total).toBeNull();

    // A group can overflow while the whole sum stays a number: the group is unavailable too.
    const mixed: StaffDashboardRow[] = [
      { recordId: '1', values: { Amount: '1e308', Status: 'Big' } },
      { recordId: '2', values: { Amount: '-1e308', Status: 'Small' } },
      { recordId: '3', values: { Amount: '1e308', Status: 'Big' } }
    ];
    const mixedSummary = summarizeStaffDashboard(mixed, query);
    expect(mixedSummary.total).toBe(1e308);
    expect(mixedSummary.groups.find((group) => group.key === 'Big')!.total).toBeNull();
    expect(mixedSummary.groups.find((group) => group.key === 'Small')!.total).toBe(-1e308);
  });

  it('validates filter input bounds and refuses a filter when none is configured', () => {
    expect(parseStaffDashboardFilter(undefined, 40)).toEqual({ ok: true, equals: undefined });
    expect(parseStaffDashboardFilter('Active', 40)).toEqual({ ok: true, equals: 'Active' });
    expect(parseStaffDashboardFilter('x'.repeat(41), 40).ok).toBe(false);
    expect(parseStaffDashboardFilter('a\0b', 40).ok).toBe(false);
    expect(parseStaffDashboardFilter(42, 40).ok).toBe(false);
    expect(parseStaffDashboardFilter('Active', undefined).ok).toBe(false);
    expect(parseStaffDashboardFilter('', undefined)).toEqual({ ok: true, equals: undefined });
  });
});
