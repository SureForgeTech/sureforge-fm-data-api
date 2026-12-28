import { describe, expect, it } from 'vitest';
import { createBlankLayout, layoutDefinitionSchema } from '../src/layout-schema';
import { acceptsNewRecords, allowsStaffChanges, intakeRelatedRecords, intakeRelatedRowLayout, hiddenFieldIds, INTAKE_SCHEMA_VERSION, intakePath, reachableInputIds, staffEditDefinition, intakeDefinitionSchema, intakeLayout, intakePageLayout, intakePages, validateIntakePage, validateIntakeSubmission, type IntakeDefinition, fieldReadOnly, lockedStaffFields } from '../src/intake';
import { eventRegistrationExample } from '../src/intake-starters';

function form(overrides: Record<string, unknown> = {}): IntakeDefinition {
  return intakeDefinitionSchema.parse({ schemaVersion: 1, id: 'registration',
    layoutId: '11111111-1111-4111-8111-111111111111', environmentId: 'development', title: 'Event registration',
    fields: [{ id: 'name', fmFieldName: ' Name ', label: 'Your name', kind: 'text', required: true }], ...overrides });
}
function field(kind: string, extra: Record<string, unknown> = {}): IntakeDefinition {
  return form({ fields: [{ id: 'value', fmFieldName: ' Exact::Field ', label: 'Value', kind, ...extra }] });
}
function source(definition = form()) {
  const layout = createBlankLayout('Source');
  layout.id = definition.layoutId;
  return layoutDefinitionSchema.parse({ ...layout, objects: definition.fields.map((item, index) => ({
    type: 'field', id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`, name: item.fmFieldName,
    fmFieldName: item.fmFieldName, x: 10, y: 10, width: 200, height: 34, kind: 'normal',
    behavior: { type: 'runScript', scriptName: 'Must not run' }
  })) });
}

describe('versioned intake contracts', () => {
  it('preserves exact field names and fills presentation defaults without accepting credentials', () => {
    const definition = form();
    expect(definition.fields[0].fmFieldName).toBe(' Name ');
    expect(definition.submitLabel).toBe('Submit');
    expect(definition.fields[0]).toMatchObject({ helpText: '', maxLength: 2000 });
    // A version the contract does not know stays refused, as does anything credential-shaped.
    for (const extra of [{ schemaVersion: 99 }, { password: 'not-a-real-password' }, { serverUrl: 'https://example.test' }]) {
      expect(() => form(extra)).toThrow();
    }
  });
  it('rejects repeated ids, repeated exact mappings, unusable choices and unbounded definitions', () => {
    const original = form().fields[0];
    for (const fields of [[], [original, { ...original, fmFieldName: 'Other' }], [original, { ...original, id: 'other' }],
      [{ ...original, kind: 'select' }], [{ ...original, options: ['a'] }],
      [{ ...original, kind: 'select', options: ['a', 'a'] }], [{ ...original, maxLength: 10001 }]]) {
      expect(() => form({ fields })).toThrow();
    }
    expect(form({ fields: [original, { ...original, id: 'other', fmFieldName: 'Name' }] }).fields).toHaveLength(2);
  });

  it('allows only supported rules on matching parent fields', () => {
    const original = form().fields[0];
    for (const [kind, validation] of [['text', 'nonnegative-integer'], ['number', 'today-or-later'], ['date', 'unknown']]) {
      expect(() => form({ schemaVersion: INTAKE_SCHEMA_VERSION, fields: [{ ...original, kind, validation }] })).toThrow();
    }
  });

  it('lets staff edit historical records while protecting new submissions and date validity', () => {
    const original = form().fields[0];
    const definition = form({ schemaVersion: INTAKE_SCHEMA_VERSION, fields: [
      original,
      { ...original, id: 'date', label: 'Appointment', fmFieldName: 'Date', kind: 'date', validation: 'today-or-later' }
    ] });
    const now = new Date('2027-01-03T12:00:00Z');
    const updated = { name: 'Updated name', date: '2027-01-01' };
    expect(validateIntakeSubmission(definition, updated, now)).toMatchObject({ valid: false, errors: [{ fieldId: 'date' }] });
    const staff = staffEditDefinition(definition);
    expect(validateIntakeSubmission(staff, updated, now)).toMatchObject({ valid: true });
    expect(validateIntakeSubmission(staff, { ...updated, date: '2027-02-30' }, now)).toMatchObject({ valid: false, errors: [{ fieldId: 'date' }] });
  });

  it('preserves the behavior of older forms when opening them', () => {
    const original = { ...form().fields[0], id: 'date', kind: 'date', validation: 'today-or-later' };
    for (const schemaVersion of [1, 2, 3, 4, 5, 6, 7]) {
      const saved = form({ schemaVersion, fields: [original] });
      expect(saved.fields[0].validation).toBeUndefined();
      expect(validateIntakeSubmission(saved, { date: '2000-01-01' }, new Date('2027-01-01T00:00:00Z')).valid).toBe(true);
    }
  });
});

describe('shared submission validation', () => {
  it.each([null, false, 42, 'text', [], new Date(), Object.create({ inherited: 'value' }), { [Symbol('extra')]: 'x' }])
    ('refuses non-object and non-JSON inputs without echoing their contents', (input) => {
      expect(validateIntakeSubmission(form(), input)).toMatchObject({ valid: false, errors: [{ code: 'shape' }] });
    });
  it('reports required, unknown and invalid types without returning a partial write', () => {
    for (const input of [{}, { name: '' }, { name: ' \t\n' }]) {
      expect(validateIntakeSubmission(form(), input)).toMatchObject({ valid: false, errors: [{ fieldId: 'name', code: 'required' }] });
    }
    for (const value of [null, true, 123, [], {}]) {
      expect(validateIntakeSubmission(form(), { name: value })).toMatchObject({ valid: false, errors: [{ code: 'type' }] });
    }
    const result = validateIntakeSubmission(form(), { name: 'Ada', layout: 'Secret target', token: 'synthetic-secret' });
    expect(result).toMatchObject({ valid: false, errors: [{ code: 'unknown' }] });
    expect(JSON.stringify(result)).not.toMatch(/Secret target|synthetic-secret|fieldData/);
  });
  it('does not invoke input getters or mistake inherited properties for submitted fields', () => {
    let reads = 0;
    const input = Object.defineProperty({}, 'name', { enumerable: true, get() { reads++; return 'Ada'; } });
    expect(validateIntakeSubmission(form(), input)).toMatchObject({ valid: false, errors: [{ code: 'type' }] });
    expect(reads).toBe(0);
    const definition = form({ fields: [{ ...form().fields[0], id: 'constructor', fmFieldName: '__proto__' }] });
    expect(validateIntakeSubmission(definition, {})).toMatchObject({ valid: false });
    const result = validateIntakeSubmission(definition, { constructor: 'safe data' });
    expect(result.valid).toBe(true);
    if (result.valid) {
      expect(Object.getPrototypeOf(result.fieldData)).toBeNull();
      expect(Object.getOwnPropertyDescriptor(result.fieldData, '__proto__')?.value).toBe('safe data');
    }
  });
  it('keeps exact text and supports optional missing or explicitly empty values', () => {
    expect(validateIntakeSubmission(form(), { name: '  Ada\r\nLovelace  ' })).toMatchObject({ valid: true, fieldData: { ' Name ': '  Ada\r\nLovelace  ' } });
    expect(validateIntakeSubmission(field('text'), {})).toMatchObject({ valid: true, fieldData: {} });
    expect(validateIntakeSubmission(field('number'), { value: '' })).toMatchObject({ valid: true, fieldData: { ' Exact::Field ': '' } });
    expect(validateIntakeSubmission(field('text'), Object.assign(Object.create(null), { value: 'yes' }))).toMatchObject({ valid: true });
  });
  it.each([
    ['text', 'abcd', { maxLength: 3 }, 'length'], ['text', 'a\0b', {}, 'value'],
    ['email', 'not-email', {}, 'value'], ['number', '0x10', {}, 'value'], ['number', 'Infinity', {}, 'value'],
    ['number', '9'.repeat(400), {}, 'value'], ['number', '1e3', {}, 'value'],
    ['date', '2026-02-29', {}, 'value'], ['date', '0000-01-01', {}, 'value'], ['date', '01/01/2026', {}, 'value'],
    ['date', '2026-99-99', {}, 'value'], ['select', 'other', { options: ['one'] }, 'value']
  ])('rejects invalid %s input', (kind, value, options, code) => {
    expect(validateIntakeSubmission(field(kind, options), { value })).toMatchObject({ valid: false, errors: [{ fieldId: 'value', code }] });
  });
  it.each([
    ['email', 'ada@example.test', {}], ['number', '12.5', {}], ['number', '-.5', {}], ['date', '2028-02-29', {}],
    ['select', ' One ', { options: [' One ', 'Two'] }], ['textarea', 'one\ntwo', {}]
  ])('accepts valid %s input', (kind, value, options) => {
    expect(validateIntakeSubmission(field(kind, options), { value }).valid).toBe(true);
  });
  it('uses the existing numeric conversion without rounding large FileMaker values', () => {
    expect(validateIntakeSubmission(field('number'), { value: '9007199254740993' })).toMatchObject({ valid: true, fieldData: { ' Exact::Field ': '9007199254740993' } });
    expect(validateIntakeSubmission(field('number'), { value: '12.5' })).toMatchObject({ valid: true, fieldData: { ' Exact::Field ': 12.5 } });
    for (const value of ['12345678901234.567', '0.12345678901234567890', '-9007199254740990.5']) {
      expect(validateIntakeSubmission(field('number'), { value })).toMatchObject({ valid: true, fieldData: { ' Exact::Field ': value } });
    }
  });

  it('rejects unsafe or rounded whole-number inputs when the rule is enabled', () => {
    const number = field('number').fields[0];
    const definition = form({ schemaVersion: INTAKE_SCHEMA_VERSION, fields: [{ ...number, validation: 'nonnegative-integer' }] });
    expect(validateIntakeSubmission(definition, { value: '9007199254740991' })).toMatchObject({
      valid: true, fieldData: { ' Exact::Field ': Number.MAX_SAFE_INTEGER }
    });
    for (const value of ['9007199254740992', '9007199254740990.5', '1.00000000000000001', '-0.00000000000000001']) {
      expect(validateIntakeSubmission(definition, { value })).toMatchObject({
        valid: false, errors: [{ fieldId: 'value', code: 'value' }]
      });
    }
  });
});

describe('reusing the existing layout renderer', () => {
  it('derives field order and presentation while dropping actions and preserving the original layout', () => {
    const definition = form({ fields: [
      { id: 'notes', fmFieldName: 'Notes', label: 'Notes', kind: 'textarea' },
      { id: 'choice', fmFieldName: 'Choice', label: 'Choice', kind: 'select', options: ['one'] },
      { id: 'number', fmFieldName: 'Number', label: 'Number', kind: 'number' },
      { id: 'date', fmFieldName: 'Date', label: 'Date', kind: 'date' }
    ] });
    const original = source(definition); const before = JSON.stringify(original);
    const view = intakeLayout(definition, original);
    expect(JSON.stringify(original)).toBe(before);
    expect(view.name).toBe(definition.title);
    expect(view.fieldOrder).toEqual(['Notes', 'Choice', 'Number', 'Date']);
    expect(view.objects[0]).toMatchObject({ multiline: true, height: 96, labelPosition: 'top' });
    expect(view.objects[1]).toMatchObject({ displayType: 'dropdown', options: ['one'] });
    expect(view.objects[2]).toMatchObject({ format: 'number' });
    expect(view.objects[3]).toMatchObject({ format: 'date' });
    expect(view.objects.every((object) => !object.behavior)).toBe(true);
    expect(view.canvas.height).toBeGreaterThan(view.objects[3].y + view.objects[3].height);
    expect(layoutDefinitionSchema.safeParse(view).success).toBe(true);
  });
  it('refuses the wrong layout and fields missing or unavailable for registration writes', () => {
    const definition = form(); const original = source();
    expect(() => intakeLayout({ ...definition, layoutId: '22222222-2222-4222-8222-222222222222' }, original)).toThrow(/different layout/);
    expect(() => intakeLayout(definition, { ...original, objects: [] })).toThrow(/writable/);
    for (const kind of ['calculation', 'summary', 'container', 'global'] as const) {
      expect(() => intakeLayout(definition, { ...original, objects: original.objects.map((object) => ({ ...object, kind })) })).toThrow(/writable/);
    }
  });
});

describe('conditional questions', () => {
  const two = (): Array<Record<string, unknown>> => [
    { id: 'name', fmFieldName: 'Name', label: 'Your name', kind: 'text', required: true },
    { id: 'note', fmFieldName: 'Note', label: 'A note', kind: 'text', required: true }
  ];
  // Rule cases build a CURRENT-version document: a version 1 one carries no rules by design.
  const withFields = (fields: Array<Record<string, unknown>>): Record<string, unknown> =>
    form({ fields, schemaVersion: INTAKE_SCHEMA_VERSION }) as unknown as Record<string, unknown>;
  const parse = (definition: Record<string, unknown>) => intakeDefinitionSchema.parse(definition) as never as Parameters<typeof validateIntakeSubmission>[0];

  it('a version 1 definition loads unchanged and becomes the current version', () => {
    const v1 = { ...withFields(two()), schemaVersion: 1 };
    const parsed = intakeDefinitionSchema.parse(v1);
    expect(parsed.schemaVersion).toBe(INTAKE_SCHEMA_VERSION);
    expect(parsed.fields.map((field) => field.id)).toEqual(['name', 'note']);
    expect(parsed.fields.some((field) => field.showWhen !== undefined)).toBe(false);
  });

  it('a version 1 document carries no rules, whatever it claims', () => {
    const fields = two().map((field, index) => index === 1 ? { ...field, showWhen: { fieldId: 'name', equals: 'Ada' } } : field);
    const parsed = intakeDefinitionSchema.parse({ ...form({ fields }), fields, schemaVersion: 1 } as unknown as Record<string, unknown>);
    expect(parsed.fields[1]!.showWhen).toBeUndefined();
  });

  it('a visibility rule names another field that is always shown', () => {
    const fields = two();
    expect(() => parse(withFields(fields.map((field, index) =>
      index === 1 ? { ...field, showWhen: { fieldId: 'name', equals: 'Ada' } } : field)))).not.toThrow();
    expect(() => parse(withFields(fields.map((field, index) =>
      index === 1 ? { ...field, showWhen: { fieldId: 'note', equals: '' } } : field)))).toThrow();
    expect(() => parse(withFields(fields.map((field, index) =>
      index === 1 ? { ...field, showWhen: { fieldId: 'not-here', equals: '' } } : field)))).toThrow();
    expect(() => parse(withFields([
      { ...fields[0]!, showWhen: { fieldId: 'note', equals: 'x' } },
      { ...fields[1]!, showWhen: { fieldId: 'name', equals: 'x' } }
    ]))).toThrow();
  });

  it('a hidden field is never required, and an offered value is kept', () => {
    const fields = two();
    const definition = parse(withFields(fields.map((field, index) =>
      index === 1 ? { ...field, required: true, showWhen: { fieldId: 'name', equals: 'Ada' } } : field)));
    const hidden = validateIntakeSubmission(definition, { name: 'Grace' });
    expect(hidden.valid).toBe(true);
    expect(hidden.valid && Object.keys(hidden.fieldData)).not.toContain('Note');
    const offered = validateIntakeSubmission(definition, { name: 'Grace', note: 'kept' });
    expect(offered.valid).toBe(true);
    expect(offered.valid && offered.fieldData.Note).toBe('kept');
    const shown = validateIntakeSubmission(definition, { name: 'Ada' });
    expect(shown.valid).toBe(false);
  });

  it('a hidden field is identified by the answers, not by its presence', () => {
    const fields = two();
    const definition = parse(withFields(fields.map((field, index) =>
      index === 1 ? { ...field, showWhen: { fieldId: 'name', equals: 'Ada' } } : field)));
    expect(hiddenFieldIds(definition, { name: 'Grace' }).has('note')).toBe(true);
    expect(hiddenFieldIds(definition, { name: 'Ada' }).size).toBe(0);
    expect(hiddenFieldIds(definition, {}).has('note')).toBe(true);
  });

  it.each(['\r', '\n', '\r\n'])('matches checkbox visibility against each exact chosen line (%j)', (separator) => {
    const definition = intakeDefinitionSchema.parse({ ...eventRegistrationExample().definition,
      fields: [
        { id: 'choices', fmFieldName: ' Choices ', label: 'Choices', kind: 'select', display: 'checkbox', options: ['One', ' Two ', 'Three'] },
        { id: 'note', fmFieldName: ' Note ', label: 'Note', kind: 'text', required: true, showWhen: { fieldId: 'choices', equals: ' Two ' } }
      ] });
    const values = { choices: `One${separator} Two ${separator}Three` };
    expect(hiddenFieldIds(definition, values).size).toBe(0);
    expect(validateIntakeSubmission(definition, values).valid).toBe(false);
    expect(hiddenFieldIds(definition, { choices: 'One\rTwo' }).has('note')).toBe(true);
    expect(hiddenFieldIds(definition, {}).has('note')).toBe(true);
    const plain = { ...definition, fields: definition.fields.map((field) => field.id === 'choices'
      ? { ...field, kind: 'text' as const, display: undefined, options: undefined } : field) };
    expect(hiddenFieldIds(plain, values).has('note')).toBe(true);
  });
});

describe('pages: a form is one page until it is given more', () => {
  const twoPage = (overrides: Record<string, unknown> = {}): IntakeDefinition => intakeDefinitionSchema.parse({
    schemaVersion: INTAKE_SCHEMA_VERSION, id: 'registration', layoutId: '11111111-1111-4111-8111-111111111111',
    environmentId: 'development', title: 'Event registration',
    fields: [
      { id: 'name', fmFieldName: ' Name ', label: 'Your name', kind: 'text', required: true, pageId: 'page-1' },
      { id: 'email', fmFieldName: ' Email ', label: 'Email', kind: 'email', required: true, pageId: 'page-2' }
    ],
    pages: [{ id: 'page-1', title: 'About you' }, { id: 'page-2', title: 'Contact' }], ...overrides
  });

  it('opens a form from before pages as one page, and saves it back unchanged', () => {
    // The fail-before case of the migration: an existing saved app must open as one page and
    // round-trip without gaining or losing anything but the version number.
    for (const version of [1, 2]) {
      const saved = { schemaVersion: version, id: 'registration', layoutId: '11111111-1111-4111-8111-111111111111',
        environmentId: 'development', title: 'Event registration',
        fields: [{ id: 'name', fmFieldName: ' Name ', label: 'Your name', kind: 'text', required: true }] };
      const opened = intakeDefinitionSchema.parse(saved);
      expect(intakePages(opened)).toEqual([{ id: 'page-1', title: '', description: '', fields: [opened.fields[0]] }]);
      const savedBack = JSON.parse(JSON.stringify(opened)) as Record<string, unknown>;
      expect(savedBack.pages).toBeUndefined();
      expect(savedBack.fields).toEqual(saved.fields.map((field) => ({ ...field, required: true, helpText: '', maxLength: 2000 })));
      expect(savedBack.schemaVersion).toBe(INTAKE_SCHEMA_VERSION);
    }
  });

  it('opens a form saved by the release before this one, and saves it back at the new version', () => {
    // The fail-before case of the version 6 step: the document MUST land on the version it
    // migrates to. It did not, so every app the previous release saved stopped opening - the
    // strict schema refused a version 6 document, and nothing in the product could recover it.
    const saved = { schemaVersion: 6, id: 'registration', layoutId: '11111111-1111-4111-8111-111111111111',
      environmentId: 'development', title: 'Event registration',
      fields: [{ id: 'name', fmFieldName: ' Name ', label: 'Your name', kind: 'text', required: true }] };
    const opened = intakeDefinitionSchema.parse(saved);
    expect(opened.schemaVersion).toBe(INTAKE_SCHEMA_VERSION);
    // And one that carries a post-submission script anyway - version 6 never had that contract,
    // so the script is dropped and the rest still opens.
    const withScript = intakeDefinitionSchema.parse({ ...saved,
      postSubmitScript: { name: 'Not part of version 6' } }) as unknown as { postSubmitScript?: unknown; schemaVersion: number };
    expect(withScript.postSubmitScript).toBeUndefined();
    expect(withScript.schemaVersion).toBe(INTAKE_SCHEMA_VERSION);
  });

  it('keeps the rules story of each version straight', () => {
    // A version 1 document carries no rules; a version 2 one carries them and the migration is
    // otherwise the identity.
    const withRule = { schemaVersion: 2, id: 'registration', layoutId: '11111111-1111-4111-8111-111111111111',
      environmentId: 'development', title: 'Event registration', fields: [
        { id: 'name', fmFieldName: ' Name ', label: 'Your name', kind: 'text', required: true },
        { id: 'note', fmFieldName: ' Note ', label: 'Note', kind: 'text', showWhen: { fieldId: 'name', equals: 'Ada' } }
      ] };
    const parsed = intakeDefinitionSchema.parse(withRule) as unknown as { schemaVersion: number; fields: Array<{ showWhen?: unknown }> };
    expect(parsed.schemaVersion).toBe(INTAKE_SCHEMA_VERSION);
    expect(parsed.fields[1]!.showWhen).toEqual({ fieldId: 'name', equals: 'Ada' });
    const v1 = intakeDefinitionSchema.parse({ ...withRule, schemaVersion: 1 }) as unknown as { fields: Array<{ showWhen?: unknown }> };
    expect(v1.fields[1]!.showWhen).toBeUndefined();
  });

  it('drops a read-only rule from every legacy version and keeps it in version 8', () => {
    const saved = { id: 'registration', layoutId: '11111111-1111-4111-8111-111111111111',
      environmentId: 'development', title: 'Event registration',
      fields: [
        { id: 'name', fmFieldName: ' Name ', label: 'Your name', kind: 'text', required: true, readOnly: 'always' },
        { id: 'note', fmFieldName: ' Note ', label: 'Note', kind: 'text' }
      ] };
    for (const version of [1, 2, 3, 4, 5, 6, 7]) {
      const opened = intakeDefinitionSchema.parse({ ...saved, schemaVersion: version });
      expect(opened.schemaVersion).toBe(INTAKE_SCHEMA_VERSION);
      expect(opened.fields[0]!.readOnly).toBeUndefined();
    }
    const current = intakeDefinitionSchema.parse({ ...saved, schemaVersion: INTAKE_SCHEMA_VERSION });
    expect(current.fields[0]!.readOnly).toBe('always');
  });

  it('refuses pages that do not form a partition of the fields', () => {
    const fields = twoPage().fields;
    for (const overrides of [
      { pages: [{ id: 'page-1' }, { id: 'page-1' }], fields: fields.map((field, index) => ({ ...field, pageId: index ? 'page-1' : 'page-1' })) },
      { pages: [{ id: 'page-1' }, { id: 'page-2' }], fields: fields.map((field) => ({ ...field, pageId: 'page-1' })) },
      { pages: [{ id: 'page-1' }, { id: 'page-2' }], fields: fields.map((field, index) => ({ ...field, pageId: index ? 'page-3' : 'page-1' })) },
      { pages: [{ id: 'page-1' }, { id: 'page-2' }], fields: fields.map((field, index) => ({ ...field, ...(index ? {} : { pageId: undefined }) })) },
      // The rule stands on its own: every page keeps its field here, so only the missing name
      // can refuse this one.
      { pages: [{ id: 'page-1' }, { id: 'page-2' }],
        fields: [{ id: 'name', fmFieldName: ' Name ', label: 'Your name', kind: 'text', pageId: 'page-1' },
          { id: 'email', fmFieldName: ' Email ', label: 'Email', kind: 'email', pageId: 'page-2' },
          { id: 'note', fmFieldName: ' Note ', label: 'Note', kind: 'text' }] },
      { pages: undefined, fields: fields.map((field) => ({ ...field, pageId: 'page-1' })) }
    ]) {
      expect(() => twoPage(overrides), JSON.stringify(overrides)).toThrow();
    }
  });

  it('says WHICH page rule a document breaks', () => {
    // The fail-before case (the review's P2): each branch stood masked behind its sibling, so
    // either could be deleted with every suite green. These cases name each message alone.
    const fields = twoPage().fields;
    // Every declared page keeps its field; one field names a page that does not exist.
    expect(() => twoPage({
      pages: [{ id: 'page-1' }, { id: 'page-2' }],
      fields: [fields[0], { ...fields[1], pageId: 'page-9' }]
    })).toThrow(/must belong to a page this form defines/);
    // No pages at all, and a field claims one.
    expect(() => twoPage({
      pages: undefined,
      fields: fields.map((field) => ({ ...field, pageId: 'page-1' }))
    })).toThrow(/can name a page only when the form has pages/);
  });

  it('lists the pages in display order with their fields in the order of the form', () => {
    const definition = twoPage({ fields: [
      { id: 'email', fmFieldName: ' Email ', label: 'Email', kind: 'email', required: true, pageId: 'page-2' },
      { id: 'name', fmFieldName: ' Name ', label: 'Your name', kind: 'text', required: true, pageId: 'page-1' }
    ] });
    expect(intakePages(definition).map((page) => [page.id, page.fields.map((field) => field.id)]))
      .toEqual([['page-1', ['name']], ['page-2', ['email']]]);
  });

  it('checks one page at a time and ignores the answers to the others', () => {
    const definition = twoPage();
    // The fail-before case: a form moving forward one page at a time must not demand the later
    // pages, and must not call their answers unknown.
    expect(validateIntakePage(definition, {}, 'page-1')).toMatchObject({ valid: false });
    expect(validateIntakePage(definition, { name: 'Ada' }, 'page-1')).toMatchObject({ valid: true });
    expect(validateIntakePage(definition, { name: 'Ada', email: 'not-an-email' }, 'page-1')).toMatchObject({ valid: true });
    const later = validateIntakePage(definition, { name: 'Ada', email: 'not-an-email' }, 'page-2');
    expect(later).toMatchObject({ valid: false });
    expect(later.valid === false && later.errors.map((error) => error.fieldId)).toEqual(['email']);
    expect(validateIntakePage(definition, {}, 'page-9')).toMatchObject({ valid: false });
  });

  it('restacks one page of the layout like the whole form, keeping the empty place of a hidden field', () => {
    const definition = twoPage();
    const layout = intakeLayout(definition, source(definition));
    const first = intakePageLayout(definition, layout, 'page-1');
    expect(first.objects).toHaveLength(1);
    expect(first.fieldOrder).toEqual([' Name ']);
    const second = intakePageLayout(definition, layout, 'page-2');
    expect(second.objects).toHaveLength(1);
    // Both pages start at the same top margin: a page is a reflow.
    expect(second.objects[0]!.y).toBe(first.objects[0]!.y);
    expect(second.canvas.height).toBe(first.canvas.height);
    // A single-page form's page is exactly the form.
    const single = form();
    expect(intakePageLayout(single, intakeLayout(single, source(single)), 'page-1'))
      .toEqual(intakeLayout(single, source(single)));
  });
});

describe('what the review found in pages', () => {
  const base = { id: 'registration', layoutId: '11111111-1111-4111-8111-111111111111',
    environmentId: 'development', title: 'Event registration' };

  it('drops pages that arrive on a version that never had them', () => {
    // The fail-before case: a crafted version 2 document used to open as a multi-page form even
    // though its version says "no pages" - the version pins the shape it names.
    for (const schemaVersion of [1, 2]) {
      const parsed = intakeDefinitionSchema.parse({ ...base, schemaVersion,
        pages: [{ id: 'page-1' }, { id: 'page-2' }],
        fields: [{ id: 'name', fmFieldName: ' Name ', label: 'Your name', kind: 'text', pageId: 'page-1' },
          { id: 'email', fmFieldName: ' Email ', label: 'Email', kind: 'email', pageId: 'page-2' }] });
      expect(intakePages(parsed).map((page) => page.id)).toEqual(['page-1']);
      expect(parsed.fields.map((field) => field.pageId)).toEqual([undefined, undefined]);
    }
  });

  it('counts the answers to other pages when the rules decide what is hidden', () => {
    // The fail-before case: a required field ruled by an answer on another page was not demanded
    // at the page gate, because the gate saw only the page's own answers.
    const definition = intakeDefinitionSchema.parse({ ...base, schemaVersion: INTAKE_SCHEMA_VERSION,
      pages: [{ id: 'page-1' }, { id: 'page-2' }],
      fields: [
        { id: 'name', fmFieldName: ' Name ', label: 'Your name', kind: 'text', required: true, pageId: 'page-1',
          showWhen: { fieldId: 'session', equals: 'Morning' } },
        { id: 'session', fmFieldName: ' Session ', label: 'Session', kind: 'text', pageId: 'page-2' }
      ] });
    // With the controlling answer given on the other page, the field is shown - and required.
    const gate = validateIntakePage(definition, { session: 'Morning' }, 'page-1');
    expect(gate).toMatchObject({ valid: false });
    expect(gate.valid === false && gate.errors.map((error) => error.fieldId)).toEqual(['name']);
    // And when the rule hides it, it is not demanded - same as the final submission.
    expect(validateIntakePage(definition, { session: 'Afternoon' }, 'page-1')).toMatchObject({ valid: true });
  });
});
describe('what the second review found in pages', () => {
  const base = { id: 'registration', layoutId: '11111111-1111-4111-8111-111111111111',
    environmentId: 'development', title: 'Event registration' };

  it('does not hold a page for the leftover value of a field the rules hid', () => {
    // The fail-before case: the gate checked hidden fields too, so a too-long answer left behind
    // in a field the rule has since hidden made the page impossible to leave.
    const definition = intakeDefinitionSchema.parse({ ...base, schemaVersion: INTAKE_SCHEMA_VERSION,
      pages: [{ id: 'page-1' }, { id: 'page-2' }],
      fields: [
        { id: 'name', fmFieldName: ' Name ', label: 'Your name', kind: 'text', pageId: 'page-1' },
        { id: 'note', fmFieldName: ' Note ', label: 'Note', kind: 'text', maxLength: 10, pageId: 'page-1',
          showWhen: { fieldId: 'name', equals: 'Ada' } },
        { id: 'session', fmFieldName: ' Session ', label: 'Session', kind: 'text', pageId: 'page-2' }
      ] });
    expect(validateIntakePage(definition, { name: 'Grace', note: 'far too long for ten', session: 'Morning' }, 'page-1'))
      .toMatchObject({ valid: true });
    // Shown again, the same value is checked again - exactly as the submission checks it.
    expect(validateIntakePage(definition, { name: 'Ada', note: 'far too long for ten' }, 'page-1'))
      .toMatchObject({ valid: false });
    // And a document whose fields are not a list fails validation, not the migration.
    expect(() => intakeDefinitionSchema.safeParse({ ...base, schemaVersion: 1, fields: 'not-a-list' })).not.toThrow();
    expect(intakeDefinitionSchema.safeParse({ ...base, schemaVersion: 1, fields: 'not-a-list' }).success).toBe(false);
  });
});

describe('record views: what a list and a detail page may show', () => {
  const base = { id: 'registration', layoutId: '11111111-1111-4111-8111-111111111111',
    environmentId: 'development', title: 'Event registration' };
  const withViews = (views: unknown, overrides: Record<string, unknown> = {}) =>
    intakeDefinitionSchema.parse({ ...base, schemaVersion: INTAKE_SCHEMA_VERSION,
      fields: [
        { id: 'name', fmFieldName: ' Name ', label: 'Your name', kind: 'text' },
        { id: 'status', fmFieldName: ' Status ', label: 'Status', kind: 'text' },
        { id: 'secret', fmFieldName: ' Secret ', label: 'Secret', kind: 'text' }
      ], views, ...overrides });

  it('allows only fields of the form, once each, and rules that name them', () => {
    const parsed = withViews({ list: { fields: ['name', 'status'], filter: [{ fieldId: 'status', equals: 'Published' }] } });
    expect(parsed.views?.list?.fields).toEqual(['name', 'status']);
    expect(parsed.views?.list?.access).toBe('public');
    for (const bad of [
      { list: { fields: ['name', 'not-a-field'] } },
      { list: { fields: ['name', 'name'] } },
      { list: { fields: ['name'], filter: [{ fieldId: 'not-a-field', equals: '' }] } },
      { list: { fields: [] } },
      { detail: { fields: ['name'], filter: [{ fieldId: 'name', equals: '' }, { fieldId: 'name', equals: '' }, { fieldId: 'name', equals: '' }, { fieldId: 'name', equals: '' }, { fieldId: 'name', equals: '' }, { fieldId: 'name', equals: '' }] } }
    ]) {
      expect(() => withViews(bad), JSON.stringify(bad)).toThrow();
    }
  });

  it('drops views that arrive on a version that never had them', () => {
    // The version pins the shape: a version 3 document carries pages, not record views.
    for (const schemaVersion of [1, 2, 3]) {
      const parsed = intakeDefinitionSchema.parse({ ...base, schemaVersion,
        views: { list: { fields: ['name'] } },
        fields: [{ id: 'name', fmFieldName: ' Name ', label: 'Your name', kind: 'text' }] }) as unknown as { views?: unknown };
      expect(parsed.views).toBeUndefined();
    }
  });
});

describe('the form as a staff edit checks it', () => {
  it('does not ask staff to upload a required file again, and keeps every other rule', () => {
    const app = eventRegistrationExample();
    const definition: IntakeDefinition = { ...app.definition, fields: [...app.definition.fields, { id: 'cv', fmFieldName: 'CV', label: 'CV', kind: 'file', required: true, maxLength: 200 } as IntakeDefinition['fields'][number]] };
    const values = { name: 'Grace', email: 'g@b.test', session: 'Morning', notes: '' };
    expect(validateIntakeSubmission(definition, values).valid).toBe(false);
    const staff = staffEditDefinition(definition);
    expect(validateIntakeSubmission(staff, values).valid).toBe(true);
    expect(validateIntakeSubmission(staff, { ...values, name: '' }).valid).toBe(false);
    expect(definition.fields.at(-1)?.required).toBe(true);
  });
});

describe('related intake rows', () => {
  const group = { id: 'phones', portal: 'Phone Numbers', label: 'Phone Numbers', fields: [
    { id: 'number', fmFieldName: 'Phone Numbers::Number', label: 'Number', kind: 'text', required: true, maxLength: 12 },
    { id: 'type', fmFieldName: 'Phone Numbers::Type', label: 'Type', kind: 'select', options: ['Work', 'Home'] }
  ] };
  const relatedForm = (extra: Record<string, unknown> = {}) => form({ schemaVersion: INTAKE_SCHEMA_VERSION, related: [group], ...extra });
  it.each(['radio', 'checkbox'] as const)('migrates schema 7 while preserving the %s display and exact choices', (display) => {
    const definition = relatedForm({ schemaVersion: 7, fields: [{ id: 'choice', fmFieldName: ' Choice ', label: 'Choice', kind: 'select', display, options: [' One ', 'Two'] }] });
    expect(definition.schemaVersion).toBe(INTAKE_SCHEMA_VERSION);
    expect(definition.related).toBeUndefined();
    expect(definition.fields[0]).toMatchObject({ fmFieldName: ' Choice ', display, options: [' One ', 'Two'] });
    expect(intakeLayout(definition, source(definition)).objects[0]).toMatchObject({ displayType: display });
  });
  it('applies choice display restrictions to related fields too', () => {
    for (const field of [
      { ...group.fields[0], display: 'radio' },
      { ...group.fields[1], display: 'checkbox', options: ['One\nTwo'] },
      { ...group.fields[1], display: 'checkbox', options: ['One\rTwo'] }
    ]) expect(() => relatedForm({ related: [{ ...group, fields: [field] }] })).toThrow();
  });
  it('validates each checkbox line in related rows on submission and page checks', () => {
    const definition = relatedForm({ related: [{ ...group, fields: [{ ...group.fields[1], display: 'checkbox' }] }] });
    for (const check of [validateIntakeSubmission, (form: IntakeDefinition, values: unknown) => validateIntakePage(form, values, 'page-1')]) {
      expect(check(definition, { name: 'Ada', phones: [{ type: 'Work\nHome' }] })).toMatchObject({ valid: true,
        portalData: { 'Phone Numbers': [{ 'Phone Numbers::Type': 'Work\rHome' }] } });
      for (const type of ['Work\rOther', 'Work\rWork', '\n']) {
        expect(check(definition, { name: 'Ada', phones: [{ type }] })).toMatchObject({ valid: false, errors: [{ fieldId: 'phones.0.type', code: 'value' }] });
      }
    }
  });
  it.each(['dropdown', 'radio', 'checkbox'] as const)('keeps a whitespace %s choice when deciding whether a related row is blank', (display) => {
    const definition = relatedForm({ related: [{ ...group, minRows: 1, fields: [{ ...group.fields[1], display, options: [' '], required: true }] }] });
    expect(validateIntakeSubmission(definition, { name: 'Ada', phones: [{ type: ' ' }] })).toMatchObject({ valid: true,
      portalData: { 'Phone Numbers': [{ 'Phone Numbers::Type': ' ' }] } });
  });
  it('adds bounded groups without changing old saved forms or trusting new properties on old versions', () => {
    const definition = relatedForm();
    expect(definition.related?.[0]).toMatchObject({ minRows: 0, maxRows: 5, helpText: '' });
    const old = relatedForm({ schemaVersion: 7 });
    expect(old.schemaVersion).toBe(INTAKE_SCHEMA_VERSION);
    expect(old.related).toBeUndefined();
    expect(validateIntakeSubmission(old, { name: 'Ada' })).toEqual({ valid: true, fieldData: { ' Name ': 'Ada' } });
    const spaced = { ...group, portal: ' Phones ', fields: [{ ...group.fields[0], fmFieldName: ' Phones :: Number ' }] };
    expect(relatedForm({ related: [spaced] }).related?.[0].portal).toBe(' Phones ');
    expect(relatedForm({ related: [spaced] }).related?.[0].fields[0].fmFieldName).toBe(' Phones :: Number ');
    expect(relatedForm({ related: [{ ...group, portal: 'Phones on form', tableOccurrence: 'Phone Numbers' }] }).related?.[0].portal).toBe('Phones on form');
  });
  it('rejects unknown prefixes, duplicate ids and mappings, restricted fields and bad bounds', () => {
    for (const related of [
      [{ ...group, id: 'name' }], [group, { ...group, portal: 'Other' }], [group, group],
      [{ ...group, fields: [{ ...group.fields[0], fmFieldName: 'Unknown::Number' }] }],
      [{ ...group, fields: [group.fields[0], group.fields[0]] }],
      ...[{ minRows: -1 }, { minRows: 11 }, { maxRows: 0 }, { maxRows: 21 }, { minRows: 3, maxRows: 2 }, { fields: [] },
        { fields: Array.from({ length: 11 }, (_, i) => ({ ...group.fields[0], id: `f${i}`, fmFieldName: `Phone Numbers::N${i}` })) },
        { pageId: 'no-page' }, ...['file', 'text'].map((kind) => ({ fields: [{ ...group.fields[0], kind, showWhen: { fieldId: 'name', equals: 'yes' } }] })),
        { fields: [{ ...group.fields[0], pageId: 'no-page' }] }, { fields: [{ ...group.fields[1], options: undefined }] }
      ].map((extra) => [{ ...group, ...extra }]),
      Array.from({ length: 6 }, () => group)
    ]) expect(() => relatedForm({ related })).toThrow();
  });
  it('drops blank rows before counting, preserves exact values, and omits portalData with no rows', () => {
    expect(validateIntakeSubmission(relatedForm(), { name: 'Ada', phones: [{}, { number: ' \t', type: '' }] }))
      .toEqual({ valid: true, fieldData: { ' Name ': 'Ada' } });
    expect(validateIntakeSubmission(relatedForm(), { name: 'Ada', phones: [{}, { number: ' 555-0100 ', type: 'Work' }] }))
      .toEqual({ valid: true, fieldData: { ' Name ': 'Ada' }, portalData: { 'Phone Numbers': [{ 'Phone Numbers::Number': ' 555-0100 ', 'Phone Numbers::Type': 'Work' }] } });
    const required = relatedForm({ related: [{ ...group, minRows: 1, maxRows: 1 }] });
    expect(validateIntakeSubmission(required, { name: 'Ada', phones: [{}, { number: '1' }, { number: ' \t' }] }))
      .toMatchObject({ valid: true, portalData: { 'Phone Numbers': [{ 'Phone Numbers::Number': '1' }] } });
    expect(validateIntakeSubmission(required, { name: 'Ada', phones: Array(21).fill({}) }))
      .toMatchObject({ valid: false, errors: [{ fieldId: 'phones', code: 'length' }] });
    expect(validateIntakeSubmission(required, { name: 'Ada', phones: [{ number: '' }] }))
      .toMatchObject({ valid: false, errors: [{ fieldId: 'phones', code: 'length' }] });
    expect(validateIntakeSubmission(required, { name: 'Ada', phones: [{ number: '1' }, {}, { number: '2' }] }))
      .toMatchObject({ valid: false, errors: [{ fieldId: 'phones', code: 'length' }] });
  });
  it('rejects shapes, unknown keys, accessors and out-of-list choices with submitted row indexes', () => {
    for (const phones of [null, {}, 'text']) expect(validateIntakeSubmission(relatedForm(), { name: 'Ada', phones }))
      .toMatchObject({ valid: false, errors: [{ fieldId: 'phones', code: 'shape' }] });
    for (const row of [null, [], 'text', Object.create({ number: '1' })]) expect(validateIntakeSubmission(relatedForm(), { name: 'Ada', phones: [row] }))
      .toMatchObject({ valid: false, errors: [{ fieldId: 'phones.0', code: 'shape' }] });
    expect(validateIntakeSubmission(relatedForm(), { name: 'Ada', phones: [{}, { type: 'NotAType' }] }))
      .toMatchObject({ valid: false, errors: [{ fieldId: 'phones.1.number', code: 'required' }, { fieldId: 'phones.1.type', code: 'value' }] });
    expect(validateIntakeSubmission(relatedForm(), { name: 'Ada', phones: [{ number: '1234567890123', other: '' }] }))
      .toMatchObject({ valid: false, errors: [{ fieldId: 'phones.0.other', code: 'unknown' }, { fieldId: 'phones.0.number', code: 'length' }] });
    expect(validateIntakeSubmission(relatedForm(), { name: 'Ada', phones: new Array(1) })).toMatchObject({ valid: false, errors: [{ fieldId: 'phones.0', code: 'shape' }] });
    const getter = Object.defineProperty({}, 'number', { enumerable: true, get() { throw new Error('Do not read'); } });
    expect(validateIntakeSubmission(relatedForm(), { name: 'Ada', phones: [getter] }))
      .toMatchObject({ valid: false, errors: [{ fieldId: 'phones.0.number', code: 'type' }] });
  });
  it('refuses oversized groups with one error without inspecting their rows', () => {
    const unreadable = new Proxy({}, { ownKeys() { throw new Error('Do not scan oversized groups'); } });
    for (const phones of [Array(16000).fill(0), Array(21).fill(unreadable)]) {
      const result = validateIntakeSubmission(relatedForm(), { name: 'Ada', phones });
      expect(result.valid).toBe(false);
      if (!result.valid) expect(result.errors).toHaveLength(1);
      expect(result).toEqual({ valid: false,
        errors: [{ fieldId: 'phones', code: 'length', message: 'Enter between 0 and 5 rows.' }] });
    }
  });
  it('caps unknown keys and invalid field errors at twenty per group', () => {
    const unknown = Object.fromEntries(Array.from({ length: 3000 }, (_, index) => [`unknown${index}`, '']));
    const definition = relatedForm({ related: [{ ...group, maxRows: 20 }] });
    for (const phones of [[unknown], Array.from({ length: 20 }, () => ({ number: 'x'.repeat(13), type: 'invalid' }))]) {
      for (const result of [validateIntakeSubmission(definition, { name: 'Ada', phones }), validateIntakePage(definition, { name: 'Ada', phones }, 'page-1')]) {
        expect(result.valid).toBe(false);
        if (!result.valid) expect(result.errors).toHaveLength(20);
      }
    }
  });
  it('caps the whole result at fifty errors for submission and page validation', () => {
    const related = Array.from({ length: 5 }, (_, index) => ({ ...group, id: `group${index}`, portal: `Portal${index}`,
      fields: [{ ...group.fields[0], fmFieldName: `Portal${index}::Number` }], maxRows: 20 }));
    const definition = relatedForm({ related });
    const values = Object.fromEntries(related.map((item) => [item.id, Array(20).fill(null)]));
    const topLevel = relatedForm({ fields: Array.from({ length: 100 }, (_, index) => ({ ...form().fields[0], id: `f${index}`, fmFieldName: `Field${index}` })) });
    for (const [candidate, input] of [[definition, values], [topLevel, {}]] as const) {
      for (const result of [validateIntakeSubmission(candidate, input), validateIntakePage(candidate, input, 'page-1')]) {
        expect(result.valid).toBe(false);
        if (!result.valid) {
          expect(result.errors).toHaveLength(50);
          for (const item of related) expect(result.errors.filter((error) => error.fieldId?.startsWith(`${item.id}.`)).length).toBeLessThanOrEqual(20);
        }
      }
    }
  });
  it('validates number, email and date fields with the parent field rules', () => {
    for (const [kind, value] of [['email', 'bad'], ['number', 'Infinity'], ['date', '2026-02-30']]) {
      const definition = relatedForm({ related: [{ ...group, fields: [{ ...group.fields[0], kind }] }] });
      expect(validateIntakeSubmission(definition, { name: 'Ada', phones: [{ number: value }] }))
        .toMatchObject({ valid: false, errors: [{ fieldId: 'phones.0.number', code: 'value' }] });
    }
  });
  it('follows page rules, checks rows on their page, and keeps them out of staff edits', () => {
    const pages = [{ id: 'first' }, { id: 'rows' }];
    const definition = relatedForm({ pages, fields: [{ ...form().fields[0], pageId: 'first' }], related: [{ ...group, minRows: 1, pageId: 'rows' }] });
    expect(validateIntakePage(definition, { name: 'Ada' }, 'first')).toMatchObject({ valid: true });
    expect(validateIntakeSubmission(staffEditDefinition(definition), { name: 'Ada' })).toMatchObject({ valid: true });
    expect(validateIntakePage(definition, { name: 'Ada' }, 'rows')).toMatchObject({ valid: false, errors: [{ fieldId: 'phones' }] });
    expect(() => relatedForm({ pages, fields: [{ ...form().fields[0], pageId: 'first' }], related: [group] })).toThrow();
    // Staff edit validation must not require minimum related rows again or silently discard offered rows.
    const edit = staffEditDefinition(relatedForm({ related: [{ ...group, minRows: 1 }] }));
    expect(validateIntakeSubmission(edit, { name: 'Ada' })).toMatchObject({ valid: true });
    expect(validateIntakeSubmission(edit, { name: 'Ada', phones: [] })).toMatchObject({ valid: false, errors: [{ code: 'unknown' }] });
  });
});

describe('related row display mapping', () => {
  const definition = () => form({ schemaVersion: INTAKE_SCHEMA_VERSION, related: [{ id: 'phones', portal: 'Phone Numbers', label: 'Phone Numbers', fields: [
    { id: 'number', fmFieldName: 'Phone Numbers::Number', label: 'Number', kind: 'text', required: true },
    { id: 'type', fmFieldName: 'Phone Numbers::Type', label: 'Type', kind: 'select', options: ['Work', 'Home'] },
    { id: 'count', fmFieldName: 'Phone Numbers::Count', label: 'Count', kind: 'number' },
    { id: 'since', fmFieldName: 'Phone Numbers::Since', label: 'Since', kind: 'date' },
    { id: 'notes', fmFieldName: 'Phone Numbers::Notes', label: 'Notes', kind: 'textarea' }
  ] }] });
  it('maps only allowed row fields as text and retains valid record ids', () => {
    const form = definition();
    const related = intakeRelatedRecords(form, { 'Phone Numbers': [
      { recordId: '168', 'Phone Numbers::Number': ' 555-0100 ', 'Phone Numbers::Count': 2, 'Phone Numbers::Type': { secret: 'hidden' }, 'Phone Numbers::Notes': 'x'.repeat(10001), Secret: 'hidden' },
      { recordId: '169', 'Phone Numbers::Count': Infinity }, { recordId: 'not-an-id' }, null, [], { 'Phone Numbers::Number': 'no-id' }
    ], Other: [{ recordId: '1', Secret: 'hidden' }] });
    expect(related).toEqual({ phones: [{ recordId: '168', values: { number: ' 555-0100 ', count: '2', notes: 'x'.repeat(10000) } }, { recordId: '169', values: {} }] });
    expect(intakeRelatedRecords(form)).toEqual({ phones: [] });
    expect(intakeRelatedRecords(form, { 'Phone Numbers': {} })).toEqual({ phones: [] });
    expect(intakeRelatedRecords({ ...form, related: undefined })).toEqual({});
  });
  it('marks fields required only in rows that must exist', () => {
    const form = definition();
    const group = { ...form.related![0], minRows: 1 };
    const first = intakeRelatedRowLayout(form, source(form), group, 0, 0);
    const extra = intakeRelatedRowLayout(form, source(form), group, 0, 1);
    expect(first.objects[0]).toMatchObject({ required: true });
    expect(first.objects[1]).toMatchObject({ required: false });
    expect(extra.objects[0]).toMatchObject({ required: false });
    const started = intakeRelatedRowLayout(form, source(form), group, 0, 1, true);
    expect(started.objects[0]).toMatchObject({ required: true });
    expect(started.objects[1]).toMatchObject({ required: false });
    expect(group.fields[0].required).toBe(true);
  });
  it('reuses the parent renderer layout with stable distinct ids and numbered accessible labels', () => {
    const form = definition();
    const group = form.related![0];
    const layout = source(form);
    const first = intakeRelatedRowLayout(form, layout, group, 0, 0);
    const second = intakeRelatedRowLayout(form, layout, group, 0, 1);
    expect(layoutDefinitionSchema.parse(second)).toEqual(second);
    expect(second.objects[0]).toMatchObject({ accessibleLabel: 'Phone Numbers 2: Number', label: 'Number', required: false });
    expect(second.objects[1]).toMatchObject({ displayType: 'dropdown', options: ['Work', 'Home'] });
    expect(second.objects[2]).toMatchObject({ format: 'number' });
    expect(second.objects[3]).toMatchObject({ format: 'date', dateFormat: 'iso' });
    expect(second.objects[4]).toMatchObject({ multiline: true });
    expect(first.objects[0].id).not.toBe(second.objects[0].id);
    expect(second.objects[0].id).toBe(intakeRelatedRowLayout(form, layout, group, 0, 1).objects[0].id);
    expect(second.fieldOrder).toEqual(group.fields.map((field) => field.fmFieldName));
  });
});

describe('intake choice styles', () => {
  it.each(['\r', '\n', '\r\n'])('normalizes checkbox answers separated by %j without changing option text', (separator) => {
    const definition = field('select', { display: 'checkbox', options: [' One ', 'Two'], required: true });
    expect(validateIntakeSubmission(definition, { value: ` One ${separator}Two` })).toMatchObject({
      valid: true, fieldData: { ' Exact::Field ': ' One \rTwo' }
    });
    expect(validateIntakeSubmission(definition, { value: ' One ' }).valid).toBe(true);
  });
  it.each(['One\rOther', 'One\rOne', 'One\nOne', '\n', 'One\r'])('refuses invalid or repeated checkbox lines %j', (value) => {
    expect(validateIntakeSubmission(field('select', { display: 'checkbox', options: ['One', 'Two'] }), { value }))
      .toMatchObject({ valid: false, errors: [{ fieldId: 'value', code: 'value' }] });
  });
  it.each(['One\nTwo', 'One\rTwo'])('refuses a checkbox choice holding a line break %j, but not a drop-down one', (option) => {
    expect(() => validateIntakeSubmission(field('select', { display: 'checkbox', options: [option] }), { value: '' })).toThrow(/line break/);
    expect(() => validateIntakeSubmission(field('select', { options: [option] }), { value: '' })).not.toThrow();
  });
  it('requires at least one checkbox answer and writes an optional empty selection as empty text', () => {
    const definition = field('select', { display: 'checkbox', options: ['One'], required: true });
    for (const input of [{}, { value: '' }]) {
      expect(validateIntakeSubmission(definition, input)).toMatchObject({ valid: false, errors: [{ code: 'required' }] });
    }
    expect(validateIntakeSubmission(field('select', { display: 'checkbox', options: ['One'] }), { value: '' }))
      .toMatchObject({ valid: true, fieldData: { ' Exact::Field ': '' } });
    expect(validateIntakeSubmission(field('select', { display: 'checkbox', options: [' '] , required: true }), { value: ' ' }).valid).toBe(true);
  });
  it.each([undefined, 'dropdown', 'radio'])('keeps %s choices single-valued and old saved forms readable', (display) => {
    const definition = field('select', { display, options: ['One', 'Two'], required: true });
    expect(definition.schemaVersion).toBe(INTAKE_SCHEMA_VERSION);
    expect(validateIntakeSubmission(definition, { value: 'Two' }).valid).toBe(true);
    for (const value of ['One\rTwo', 'Other', '']) expect(validateIntakeSubmission(definition, { value }).valid).toBe(false);
    expect(intakeLayout(definition, source(definition)).objects[0]).toMatchObject({ displayType: display ?? 'dropdown' });
  });
  it('limits display styles to choice fields', () => {
    expect(() => field('text', { display: 'radio' })).toThrow('Only selections');
    expect(() => field('select', { display: 'password', options: ['One'] })).toThrow();
  });
});

it('allows masked text fields on parent and related forms and rejects masking other kinds', () => {
  expect(field('text', { masked: true }).fields[0]).toMatchObject({ masked: true });
  for (const kind of ['email', 'number', 'date', 'textarea', 'select', 'file']) {
    expect(() => field(kind, { masked: true, ...(kind === 'select' ? { options: ['One'] } : {}) })).toThrow();
  }
  const related = { id: 'children', portal: 'Children', label: 'Children', fields: [{ id: 'secret', fmFieldName: 'Children::Secret', label: 'Secret', kind: 'text', masked: true }] };
  expect(form({ schemaVersion: INTAKE_SCHEMA_VERSION, related: [related] }).related![0].fields[0]).toMatchObject({ masked: true });
  expect(() => form({ schemaVersion: INTAKE_SCHEMA_VERSION, related: [{ ...related, fields: [{ ...related.fields[0], kind: 'textarea' }] }] })).toThrow();
});

describe('page jumps: one answer chooses a later page', () => {
  // The synthetic acceptance journey: Registration type -> Employer details -> Review, where
  // the individual choice jumps straight to Review. The note on Review stays conditional so
  // the reached-page visibility rules are exercised against the walk too.
  const baseFields: Array<Record<string, unknown>> = [
    { id: 'reg-type', fmFieldName: 'Registration Type', label: 'Registration type', kind: 'select', required: true, options: ['Individual', 'Business'], pageId: 'page-1' },
    { id: 'employer', fmFieldName: 'Employer', label: 'Employer name', kind: 'text', required: true, pageId: 'page-2' },
    { id: 'note', fmFieldName: 'Note', label: 'Note', kind: 'text', required: true, pageId: 'page-3',
      showWhen: { fieldId: 'reg-type', equals: 'Business' } }
  ];
  const basePages: Array<Record<string, unknown>> = [
    { id: 'page-1', title: 'Registration type', branch: { fieldId: 'reg-type', equals: 'Individual', targetPageId: 'page-3' } },
    { id: 'page-2', title: 'Employer details' },
    { id: 'page-3', title: 'Review' }
  ];
  const raw = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
    schemaVersion: INTAKE_SCHEMA_VERSION, id: 'registration', layoutId: '11111111-1111-4111-8111-111111111111',
    environmentId: 'development', title: 'Registration', fields: baseFields, pages: basePages, ...overrides
  });
  const branched = (overrides: Record<string, unknown> = {}): IntakeDefinition => intakeDefinitionSchema.parse(raw(overrides));
  const ids = (values: Record<string, unknown>, definition: IntakeDefinition = branched()): string[] =>
    intakePath(definition, values).map((page) => page.id);

  it('validates the controlling input, its choice and its target together', () => {
    const spare = { id: 'spare', fmFieldName: 'Spare', label: 'Spare', kind: 'text', pageId: 'page-1' };
    const rest = baseFields.slice(1);
    // The input must exist, be a single choice, sit on the jumping page and never be hidden.
    expect(() => branched({ fields: [spare, { ...baseFields[0], pageId: 'page-2' }, ...rest] }))
      .toThrow(/The jump on “Registration type” must name a single-choice input of the same page/);
    expect(() => branched({ fields: [{ ...baseFields[0], display: 'checkbox' }, ...rest] }))
      .toThrow(/must name a single-choice input of the same page/);
    expect(() => branched({ fields: [{ ...baseFields[0], showWhen: { fieldId: 'employer', equals: 'x' } }, ...rest] }))
      .toThrow(/that is always shown/);
    expect(() => branched({ fields: [spare, ...rest] }))
      .toThrow(/must name a single-choice input of the same page/);
    // The choice must be one that input actually offers.
    expect(() => branched({ pages: [{ ...basePages[0], branch: { fieldId: 'reg-type', equals: 'Solo', targetPageId: 'page-3' } }, ...basePages.slice(1)] }))
      .toThrow(/must use one of that input’s listed choices/);
    // The target must exist and must be later: only forward jumps are valid.
    expect(() => branched({ pages: [{ ...basePages[0], branch: { fieldId: 'reg-type', equals: 'Individual', targetPageId: 'page-9' } }, ...basePages.slice(1)] }))
      .toThrow(/The jump on “Registration type” must target a later page/);
    expect(() => branched({ pages: [{ ...basePages[0], branch: { fieldId: 'reg-type', equals: 'Individual', targetPageId: 'page-1' } }, ...basePages.slice(1)] }))
      .toThrow(/must target a later page/);
    expect(() => intakeDefinitionSchema.parse(raw({ pages: [
      basePages[0],
      { id: 'page-2', title: 'Employer details', branch: { fieldId: 'employer-type', equals: 'A', targetPageId: 'page-1' } },
      basePages[2]
    ], fields: [baseFields[0], baseFields[1],
      { id: 'employer-type', fmFieldName: 'Employer Type', label: 'Employer type', kind: 'select', options: ['A', 'B'], pageId: 'page-2' },
      baseFields[2]] }))).toThrow(/The jump on “Employer details” must target a later page/);
  });

  it('walks to the page the answer picks, and on in order for every other answer', () => {
    expect(ids({ 'reg-type': 'Individual' })).toEqual(['page-1', 'page-3']);
    expect(ids({ 'reg-type': 'Business' })).toEqual(['page-1', 'page-2', 'page-3']);
    // No answer, or one that matches nothing, keeps the linear walk.
    expect(ids({})).toEqual(['page-1', 'page-2', 'page-3']);
    expect(ids({ 'reg-type': 'Something else' })).toEqual(['page-1', 'page-2', 'page-3']);
    // A form without a jump walks its pages in order, exactly as before.
    const linear = intakeDefinitionSchema.parse(raw({ pages: basePages.map((page) => ({ id: page.id, title: page.title })) }));
    expect(ids({}, linear)).toEqual(['page-1', 'page-2', 'page-3']);
    // A form without pages walks its single page.
    expect(intakePath(form(), {}).map((page) => page.id)).toEqual(['page-1']);
  });

  it('drops what a skipped page would carry and still demands what the walk reaches', () => {
    const definition = branched();
    // The individual choice skips Employer details: its required answer is not demanded...
    expect(validateIntakeSubmission(definition, { 'reg-type': 'Individual' })).toMatchObject({ valid: true });
    // ...an offered value for it never reaches the record...
    const offered = validateIntakeSubmission(definition, { 'reg-type': 'Individual', employer: 'crafted' });
    expect(offered).toMatchObject({ valid: true });
    expect(offered.valid && offered.fieldData).not.toHaveProperty('Employer');
    // ...and a field the rules hide on a reached page keeps its old behavior: not required,
    // and an offered value is still written.
    expect(validateIntakeSubmission(definition, { 'reg-type': 'Individual', note: 'kept' }))
      .toMatchObject({ valid: true, fieldData: expect.objectContaining({ Note: 'kept' }) });
    // The business walk reaches Employer details, so a missing answer still blocks the write...
    const blocked = validateIntakeSubmission(definition, { 'reg-type': 'Business' });
    expect(blocked).toMatchObject({ valid: false });
    expect(blocked.valid === false && blocked.errors.map((error) => error.fieldId)).toEqual(['employer', 'note']);
    // ...and a complete one is written.
    expect(validateIntakeSubmission(definition, { 'reg-type': 'Business', employer: 'Acme', note: 'Confirmed' }))
      .toMatchObject({ valid: true, fieldData: { 'Registration Type': 'Business', Employer: 'Acme', Note: 'Confirmed' } });
  });

  it('ignores skipped answers when applying display rules on a reached page', () => {
    const definition = branched({ fields: [...baseFields.slice(0, 2), {
      ...baseFields[2], showWhen: { fieldId: 'employer', equals: 'Example' }
    }] });
    expect(validateIntakeSubmission(definition, { 'reg-type': 'Individual', employer: 'Example' }).valid).toBe(true);
    expect(validateIntakeSubmission(definition, { 'reg-type': 'Business', employer: 'Example' }).valid).toBe(false);
  });

  it('returns a validation error if the jump input has no choices', () => {
    const result = intakeDefinitionSchema.safeParse(raw({
      fields: [{ ...baseFields[0], options: undefined }, ...baseFields.slice(1)]
    }));
    expect(result.success).toBe(false);
  });

  it('keeps a skipped page’s related rows out of the write and enforces them on a reached page', () => {
    const definition = branched({ related: [{ id: 'contacts', portal: 'Contacts', label: 'Contacts', minRows: 1, maxRows: 2, pageId: 'page-2',
      fields: [{ id: 'contact', fmFieldName: 'Contacts::Name', label: 'Name', kind: 'text', required: true }] }] });
    // Skipped: the minimum never applies, and offered rows are dropped whole.
    expect(validateIntakeSubmission(definition, { 'reg-type': 'Individual' })).toMatchObject({ valid: true });
    const crafted = validateIntakeSubmission(definition, { 'reg-type': 'Individual', contacts: [{ contact: 'crafted' }] });
    expect(crafted).toMatchObject({ valid: true });
    expect(crafted.valid && crafted.portalData).toBeUndefined();
    // Reached: the minimum applies and rows are written as before.
    const complete = { 'reg-type': 'Business', employer: 'Acme', note: 'Confirmed' };
    const missing = validateIntakeSubmission(definition, complete);
    expect(missing).toMatchObject({ valid: false });
    expect(missing.valid === false && missing.errors.map((error) => error.fieldId)).toEqual(['contacts']);
    expect(validateIntakeSubmission(definition, { ...complete, contacts: [{ contact: 'Ada' }] }))
      .toMatchObject({ valid: true, portalData: { Contacts: [{ 'Contacts::Name': 'Ada' }] } });
  });

  it('drops a jump that arrives on a version that never carried one and keeps the pages', () => {
    for (const schemaVersion of [7, 8]) {
      const opened = intakeDefinitionSchema.parse(raw({ schemaVersion }));
      expect(opened.schemaVersion).toBe(INTAKE_SCHEMA_VERSION);
      expect(opened.pages?.map((page) => page.title)).toEqual(['Registration type', 'Employer details', 'Review']);
      expect(opened.pages?.some((page) => page.branch)).toBe(false);
    }
    // An unchanged current-version form round-trips with its jump intact.
    const saved = branched();
    expect(intakeDefinitionSchema.parse(JSON.parse(JSON.stringify(saved)))).toEqual(saved);
  });

  it('names the inputs the walk reaches, and leaves the staff edit linear', () => {
    expect([...reachableInputIds(branched(), { 'reg-type': 'Individual' })].sort()).toEqual(['note', 'reg-type']);
    expect([...reachableInputIds(branched(), { 'reg-type': 'Business' })].sort()).toEqual(['employer', 'note', 'reg-type']);
    // A form without pages reaches every input, as it always did.
    expect([...reachableInputIds(form(), {})]).toEqual(['name']);
    // The staff edit keeps every stored value, including one from a page the public walk skipped.
    const staff = staffEditDefinition(branched());
    expect(validateIntakeSubmission(staff, { 'reg-type': 'Individual', employer: 'Acme', note: 'kept' }))
      .toMatchObject({ valid: true, fieldData: expect.objectContaining({ Employer: 'Acme' }) });
  });
});

describe('read-only rules for staff edits', () => {
  const ruled = (rule: unknown, index = 0) => {
    const { definition } = eventRegistrationExample();
    return intakeDefinitionSchema.parse({
      ...definition,
      fields: definition.fields.map((field, i) => (i === index ? { ...field, readOnly: rule } : field))
    });
  };

  it('locks always, or while the named field equals the value', () => {
    const always = ruled('always');
    const equal = ruled({ fieldId: always.fields[0]!.id, equals: 'Closed' }, 1);
    expect(fieldReadOnly(always.fields[0]!, undefined, undefined)).toBe(true);
    expect(fieldReadOnly(equal.fields[1]!, equal.fields[0], 'Closed')).toBe(true);
    expect(fieldReadOnly(equal.fields[1]!, equal.fields[0], 'Open')).toBe(false);
  });

  it('rejects a rule that names no field of this form or names itself', () => {
    expect(() => ruled({ fieldId: 'missing' })).toThrow(/read-only rule/);
    const { definition } = eventRegistrationExample();
    expect(() => ruled({ fieldId: definition.fields[0]!.id })).toThrow(/read-only rule/);
  });

  it('counts a change as locked in either the stored or the proposed state', () => {
    const locked = ruled('always');
    const [field0] = locked.fields;
    const name = field0!.fmFieldName;
    expect(lockedStaffFields(locked, { [name]: 'kept' }, { [name]: 'kept' })).toEqual([]);
    expect(lockedStaffFields(locked, { [name]: 'kept' }, { [name]: 'changed' }).map((item) => item.id)).toEqual([field0!.id]);

    const byValue = ruled({ fieldId: locked.fields[1]!.id, equals: 'Closed' });
    const [protectedField, controller] = byValue.fields;
    // Locked by the proposed state: the controller is being set to the locking value now.
    expect(lockedStaffFields(byValue,
      { [controller!.fmFieldName]: 'Open' },
      { [protectedField!.fmFieldName]: 'new', [controller!.fmFieldName]: 'Closed' }
    ).map((item) => item.id)).toEqual([protectedField!.id]);
    // Locked by the stored state: the controller is moved away while the protected value changes.
    expect(lockedStaffFields(byValue,
      { [protectedField!.fmFieldName]: 'old', [controller!.fmFieldName]: 'Closed' },
      { [protectedField!.fmFieldName]: 'new', [controller!.fmFieldName]: 'Open' }
    ).map((item) => item.id)).toEqual([protectedField!.id]);
    // Unlocked in both states: the edit is allowed.
    expect(lockedStaffFields(byValue,
      { [protectedField!.fmFieldName]: 'old', [controller!.fmFieldName]: 'Open' },
      { [protectedField!.fmFieldName]: 'new', [controller!.fmFieldName]: 'Open' }
    )).toEqual([]);
  });

  it('lets other fields be edited when an existing required locked value is blank', () => {
    const definition = ruled('always');
    const [locked, editable] = definition.fields;
    const stored = { [locked!.fmFieldName]: '' };
    expect(lockedStaffFields(definition, { [locked!.fmFieldName]: 'preserved' }, {})).toEqual([]);
    const edit = staffEditDefinition({
      ...definition,
      fields: [{ ...locked!, required: true }, { ...editable!, required: false }]
    });
    expect(validateIntakeSubmission(edit, { [locked!.id]: '', [editable!.id]: 'new@example.com' }, null, stored)).toMatchObject({
      valid: true,
      fieldData: { [editable!.fmFieldName]: 'new@example.com' }
    });
  });

  it('compares a numeric controller by its text', () => {
    const { definition } = eventRegistrationExample();
    const [protectedField, controller] = definition.fields;
    const numeric = intakeDefinitionSchema.parse({
      ...definition,
      fields: definition.fields.map((field, index) =>
        index === 0
          ? { ...field, readOnly: { fieldId: controller!.id, equals: '5' } }
          : index === 1
            ? { ...field, kind: 'number' }
            : field
      )
    });
    // Validated field data holds the number as a number; the rule holds text.
    expect(lockedStaffFields(numeric, { [controller!.fmFieldName]: '7' },
      { [controller!.fmFieldName]: 5, [protectedField!.fmFieldName]: 'new' }
    ).map((item) => item.id)).toEqual([protectedField!.id]);
  });

  it('compares a numeric controller by the number FileMaker stores, not its spelling', () => {
    const { definition } = eventRegistrationExample();
    const [protectedField, controller] = definition.fields;
    const withEquals = (equals: string) => intakeDefinitionSchema.parse({
      ...definition,
      fields: definition.fields.map((field, index) =>
        index === 0
          ? { ...field, readOnly: { fieldId: controller!.id, equals } }
          : index === 1
            ? { ...field, kind: 'number' }
            : field
      )
    });
    const protectedName = protectedField!.fmFieldName;
    const count = controller!.fmFieldName;
    // A decimal JSON cannot hold exactly is kept as raw text by validation, but FileMaker rounds
    // it to the same double as the canonical rule value.
    const rounded = withEquals('0.12345678901234566');
    expect(lockedStaffFields(rounded, { [count]: '7' },
      { [count]: '0.12345678901234567', [protectedName]: 'new' }
    ).map((item) => item.id)).toEqual([protectedField!.id]);
    // A tiny nonzero decimal underflows to 0 as a double; an empty answer is still not zero.
    const zero = withEquals('0');
    expect(lockedStaffFields(zero, { [count]: '7' },
      { [count]: `0.${'0'.repeat(329)}1`, [protectedName]: 'new' }
    ).map((item) => item.id)).toEqual([protectedField!.id]);
    expect(lockedStaffFields(zero, { [count]: '7' },
      { [count]: '', [protectedName]: 'new' }
    )).toEqual([]);
    // Equivalent spellings of the same stored number are not a change to the controller.
    expect(lockedStaffFields(withEquals('5.0'), { [count]: '5', [protectedName]: 'old' },
      { [count]: '5.0', [protectedName]: 'old' }
    )).toEqual([]);
    // And the rule's own spelling matches the stored number, so changing the controller while
    // the stored state is locked is still refused.
    expect(lockedStaffFields(withEquals('5.0'), { [count]: '5' },
      { [count]: '6', [protectedName]: 'new' }
    ).map((item) => item.id)).toEqual([protectedField!.id]);
  });

  it('never locks a file field, which a staff edit cannot change', () => {
    const { definition } = eventRegistrationExample();
    const file = intakeDefinitionSchema.parse({
      ...definition,
      fields: definition.fields.map((field, index) =>
        index === 0 ? { ...field, kind: 'file', readOnly: 'always' as const } : field
      )
    });
    const stored = { [file.fields[0]!.fmFieldName]: 'report.pdf' };
    expect(lockedStaffFields(file, stored, {})).toEqual([]);
  });
});

describe('a field left out of the write', () => {
  const omittable = (extra: Record<string, unknown> = {}) => ({
    id: 'code', fmFieldName: 'Access code', label: 'Access code', kind: 'text',
    maxLength: 12, omitFromWrite: true, ...extra
  });
  const saved = (fields: Array<Record<string, unknown>>) => form({
    schemaVersion: INTAKE_SCHEMA_VERSION,
    fields: [{ id: 'name', fmFieldName: 'Name', label: 'Your name', kind: 'text', required: true }, ...fields]
  });

  it('checks the answer and leaves it out of the write', () => {
    const definition = saved([omittable()]);
    // The answer is checked like every other answer: one the field does not accept is refused.
    expect(validateIntakeSubmission(definition, { name: 'Ada', code: 'x'.repeat(40) }))
      .toMatchObject({ valid: false, errors: [{ fieldId: 'code', code: 'length' }] });
    // An accepted answer never reaches the write: the record carries the other fields only.
    const checked = validateIntakeSubmission(definition, { name: 'Ada', code: 'green-room' });
    expect(checked).toMatchObject({ valid: true });
    expect(Object.keys((checked as { fieldData: Record<string, unknown> }).fieldData)).toEqual(['Name']);
  });

  it('refuses the setting on a field the write needs, or on another kind', () => {
    expect(() => saved([omittable({ required: true })])).toThrow();
    expect(() => saved([omittable({ kind: 'email' })])).toThrow();
    expect(() => saved([omittable({ kind: 'textarea' })])).toThrow();
    expect(() => saved([omittable({ kind: 'select', options: ['One'] })])).toThrow();
  });

  it('drops the setting on a form saved before it existed', () => {
    const older = form({ schemaVersion: 9, fields: [omittable()] });
    expect(older.fields[0]!.omitFromWrite).toBeUndefined();
    expect(saved([omittable()]).fields[1]!.omitFromWrite).toBe(true);
  });

  it('leaves a staff edit of the same field alone', () => {
    const definition = saved([omittable()]);
    const edit = staffEditDefinition(definition);
    expect(edit.fields[1]!.omitFromWrite).toBeUndefined();
    const checked = validateIntakeSubmission(edit, { name: 'Ada', code: 'green-room' });
    expect(Object.keys((checked as { fieldData: Record<string, unknown> }).fieldData)).toEqual(['Name', 'Access code']);
  });
});


describe('customer record access contracts', () => {
  const customer = { fields: ['owner'], access: 'customer' };
  const owner = { id: 'owner', kind: 'email', label: 'Email', fmFieldName: ' Exact Email ' };
  const saved = (views: object, fields = [owner], schemaVersion = INTAKE_SCHEMA_VERSION) =>
    form({ schemaVersion, fields, views });

  it('requires an owner field for a customer list', () => {
    expect(() => saved({ list: customer })).toThrow('Choose a customer email field for customer record pages.');
  });
  it('requires an owner field for a customer detail', () => {
    expect(() => saved({ detail: customer })).toThrow('Choose a customer email field for customer record pages.');
  });
  it('rejects an owner field on a staff-only form', () => {
    expect(() => saved({ list: { ...customer, access: 'staff' }, customerEmailFieldId: 'owner' }))
      .toThrow('A customer email field requires a customer record page.');
  });
  it('rejects an owner outside this form', () => {
    expect(() => saved({ list: customer, customerEmailFieldId: 'missing' }))
      .toThrow('Choose an email field of this form that is saved to FileMaker.');
  });
  it('rejects an owner with the wrong type', () => {
    expect(() => saved({ list: customer, customerEmailFieldId: 'owner' }, [{ ...owner, kind: 'text' }]))
      .toThrow('Choose an email field of this form that is saved to FileMaker.');
  });
  it('rejects an owner omitted from writes', () => {
    const omitted = { ...owner, omitFromWrite: true };
    expect(() => saved({ list: customer, customerEmailFieldId: 'owner' }, [omitted]))
      .toThrow('Choose an email field of this form that is saved to FileMaker.');
  });
  it.each(['list', 'detail'])('rejects a public sibling of a customer %s', (kind) => {
    const other = kind === 'list' ? 'detail' : 'list';
    expect(() => saved({ [kind]: customer, [other]: { fields: ['owner'] }, customerEmailFieldId: 'owner' }))
      .toThrow('A customer record page cannot be paired with a public record page.');
  });
  it('round-trips customer and staff settings together', () => {
    const views = { list: customer, detail: { fields: ['owner'], access: 'staff' }, customerEmailFieldId: 'owner' };
    expect(intakeDefinitionSchema.parse(JSON.parse(JSON.stringify(saved(views)))).views).toMatchObject(views);
  });
  it.each([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])('refuses customer settings in version %i even when migration would remove the views', (version) => {
    for (const views of [{ list: customer }, { detail: customer }, { customerEmailFieldId: 'owner' }]) {
      expect(() => saved(views, [owner], version)).toThrow('Customer record settings require form schema version 11.');
    }
  });
  it('continues to read the existing version 10 contract', () => {
    expect(saved({ list: { fields: ['owner'], access: 'staff' } }, [owner], 10)).toMatchObject({
      schemaVersion: 11, views: { list: { access: 'staff', fields: ['owner'] } }
    });
  });
});

describe('a signature question', () => {
  const form = (field: Record<string, unknown>, schemaVersion = INTAKE_SCHEMA_VERSION) => ({
    schemaVersion, id: 'sign', layoutId: '11111111-1111-4111-8111-111111111111', environmentId: 'development', title: 'Sign',
    fields: [{ id: 'name', fmFieldName: 'Name', label: 'Name', kind: 'text' }, { id: 'mark', fmFieldName: 'Mark', label: 'Mark', ...field }]
  });
  it('is a file field with no bounds of its own', () => {
    expect(intakeDefinitionSchema.parse(form({ kind: 'file', signature: true })).fields[1]!.signature).toBe(true);
    for (const field of [{ kind: 'text' }, { kind: 'file', maxBytes: 10 }, { kind: 'file', accept: ['.png'] }]) {
      expect(intakeDefinitionSchema.safeParse(form({ ...field, signature: true })).success).toBe(false);
    }
  });
  it('is not part of an earlier contract', () => {
    for (const version of [6, 8, 9, 10]) {
      const parsed = intakeDefinitionSchema.parse(form({ kind: 'file', signature: true }, version));
      expect(parsed.fields[1], String(version)).not.toHaveProperty('signature');
      expect(parsed.fields[1]!.kind).toBe('file');
    }
  });
});

describe('what a form may do with records', () => {
  const form = (extra: Record<string, unknown>, schemaVersion = INTAKE_SCHEMA_VERSION) => ({
    schemaVersion, id: 'invoices', layoutId: '11111111-1111-4111-8111-111111111111', environmentId: 'development', title: 'Invoices',
    fields: [{ id: 'email', fmFieldName: 'Email', label: 'Email', kind: 'email' }], ...extra
  });
  it('accepts new records and staff changes unless the form says otherwise', () => {
    const uses = [undefined, 'no-new', 'read-only'].map((recordUse) => intakeDefinitionSchema.parse(form({ recordUse })));
    expect(uses.map(acceptsNewRecords)).toEqual([true, false, false]);
    expect(uses.map(allowsStaffChanges)).toEqual([true, true, false]);
    expect(intakeDefinitionSchema.safeParse(form({ recordUse: 'everything' })).success).toBe(false);
  });
  it('refuses follow-ups that only a submission could start', () => {
    for (const extra of [{ postSubmitScript: { name: 'After' } }, { confirmation: { addressFieldId: 'email', subject: 'Hi', body: 'Hi' } }]) {
      expect(intakeDefinitionSchema.safeParse(form(extra)).success).toBe(true);
      expect(intakeDefinitionSchema.safeParse(form({ ...extra, recordUse: 'no-new' })).success).toBe(false);
    }
  });
  it('never drops the limit from an older form', () => {
    for (const version of [1, 5, 8, 10]) {
      expect(intakeDefinitionSchema.parse(form({ recordUse: 'read-only' }, version)).recordUse, String(version)).toBe('read-only');
    }
  });
});
