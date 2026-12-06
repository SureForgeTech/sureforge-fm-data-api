import { describe, expect, it } from 'vitest';
import { eventRegistrationExample, intakeLayout, validateIntakeSubmission } from '@fmweb/shared';
import { designerLayoutMetadata } from '../../src/fmweb/fieldMetadata';
import { containerAppFields, editableAppFields, registrationAppFromFields, writableAppFields } from '../../src/services/fmWebAppModel';

describe('FM Web app field selection', () => {
  it('keeps exact FileMaker names and builds editable typed fields', () => {
    const app = registrationAppFromFields(' Registrations ', [
      { name: ' Full Name ', type: 'text', required: true }, { name: 'Email', type: 'text' },
      { name: 'Seats', type: 'number', maxLength: 12 }, { name: 'When', type: 'date' },
      { name: 'Session', options: ['Morning', 'Afternoon'] }, { name: 'Notes', multiline: true }
    ]);
    expect(app.layout.fmLayoutName).toBe(' Registrations ');
    expect(app.definition.fields.map((field) => field.kind)).toEqual(['text', 'email', 'number', 'date', 'select', 'textarea']);
    expect(intakeLayout(app.definition, app.layout).fieldOrder?.[0]).toBe(' Full Name ');
    expect(app.definition.fields[0]).toMatchObject({ required: true, fmFieldName: ' Full Name ' });
    expect(app.definition.environmentId).toBe('sample');
  });
  it('keeps ordinary text fields on one line as a real server reports them (maxCharacters 0)', () => {
    // The shape a real FileMaker Server returned for these fields on 2026-12-05.
    const real = (name: string, maxCharacters = 0) => ({ name, type: 'normal', displayType: 'editText', result: 'text', global: false,
      autoEnter: false, fourDigitYear: false, maxRepeat: 1, maxCharacters, notEmpty: false, numeric: false, timeOfDay: false,
      repetitionStart: 1, repetitionEnd: 1 });
    const fields = designerLayoutMetadata('Contact Details', { fieldMetaData: [
      real('First Name'), real('Last Name'), real('Website'), real('Email Address'), real('IP Address'),
      real('Web Address'), real('Keynote'), real('Order Details Count'), real('Notes'), real('Delivery Address'), real('Essay', 5000)
    ] }).fields;
    const app = registrationAppFromFields('Contact Details', writableAppFields(fields));
    expect(app.definition.fields.map((field) => [field.fmFieldName, field.kind])).toEqual([
      ['First Name', 'text'], ['Last Name', 'text'], ['Website', 'text'],
      ['Email Address', 'email'], ['IP Address', 'text'], ['Web Address', 'text'],
      ['Keynote', 'text'], ['Order Details Count', 'text'],
      ['Notes', 'textarea'], ['Delivery Address', 'textarea'], ['Essay', 'textarea']
    ]);
  });
  it('uses number and date controls even when the field name suggests long text', () => {
    const app = registrationAppFromFields('Contacts', [
      { name: 'Number of Notes', type: 'number', maxLength: 0 },
      { name: 'Message Date', type: 'date', maxLength: 0 }
    ]);
    expect(app.definition.fields.map((field) => field.kind)).toEqual(['number', 'date']);
  });
  it('gives explicit multi-line controls priority over email, URL, number and date inputs', () => {
    const fields = designerLayoutMetadata('Contacts', { fieldMetaData: [
      { name: 'Email Message', type: 'normal', result: 'text', displayType: 'editText', height: 3 },
      { name: 'Email Body', type: 'normal', result: 'text', displayType: 'textarea' },
      { name: 'Email Notes', type: 'normal', result: 'text', multiline: true },
      { name: 'URL Notes', type: 'normal', result: 'text', multiline: true },
      { name: 'Number Notes', type: 'normal', result: 'number', multiline: true },
      { name: 'Date Notes', type: 'normal', result: 'date', multiline: true },
      { name: 'Email Address', type: 'normal', result: 'text', displayType: 'editText', height: 1, maxCharacters: 254 },
      { name: 'Email', type: 'normal', result: 'text', displayType: 'editText', maxCharacters: 0 }
    ] }).fields;

    const app = registrationAppFromFields('Contacts', fields);
    expect(app.definition.fields.map((field) => [field.fmFieldName, field.kind])).toEqual([
      ['Email Message', 'textarea'], ['Email Body', 'textarea'], ['Email Notes', 'textarea'],
      ['URL Notes', 'textarea'], ['Number Notes', 'textarea'], ['Date Notes', 'textarea'],
      ['Email Address', 'email'], ['Email', 'email']
    ]);
    expect(app.layout.objects.find((object) => object.name === 'Email Message')).toMatchObject({ multiline: true });
  });
  it('excludes readonly/global/container fields and duplicate exact names', () => {
    expect(writableAppFields([{ name: 'Writable' }, { name: 'Writable' }, { name: 'Calc', kind: 'calculation' },
      { name: 'Global', kind: 'global' }, { name: 'Photo', type: 'container' }, { name: '' }]).map((field) => field.name)).toEqual(['Writable']);
    expect(() => registrationAppFromFields('Layout', [])).toThrow('1 and 100');
    expect(() => registrationAppFromFields('Layout', [{ name: 'Calc', kind: 'summary' }])).toThrow('writable');
  });
  it('maps a chosen container field to a file field, the way a file upload needs', () => {
    const picked = [{ name: 'Full Name', type: 'text' }, { name: 'Resume', type: 'container' }];
    expect(containerAppFields([...picked, { name: 'Resume', type: 'container' }, { name: 'Calc', kind: 'calculation' }])
      .map((field) => field.name)).toEqual(['Resume']);
    const app = registrationAppFromFields('Applicants', picked);
    expect(app.definition.fields.map((field) => field.kind)).toEqual(['text', 'file']);
    expect(app.layout.objects.find((object) => object.type === 'field' && object.fmFieldName === 'Resume')).toMatchObject({ kind: 'container' });
    // The pairing the runtime requires: a file field on a container, everything else on a normal field.
    expect(() => intakeLayout(app.definition, app.layout)).not.toThrow();
    // Reopened in the editor, the container is offered as a file field again, not as text.
    app.definition.fields = app.definition.fields.slice(0, 1);
    expect(editableAppFields(app.definition, app.layout).find((field) => field.fmFieldName === 'Resume')?.kind).toBe('file');
    // A calculation is still refused.
    expect(() => registrationAppFromFields('Applicants', [...picked, { name: 'Calc', kind: 'calculation' }])).toThrow('writable');
  });
  it('offers only a stored, nonglobal container for a file, as FileMaker reports fields', () => {
    const live = designerLayoutMetadata('Applicants', { response: { fieldMetaData: [
      { name: 'Resume', type: 'normal', result: 'container' },
      { name: 'Photo Calc', type: 'calculation', result: 'container' },
      { name: 'Logo', type: 'normal', result: 'container', global: true },
      { name: 'Full Name', type: 'normal', result: 'text' }
    ] } }).fields;
    expect(containerAppFields(live).map((field) => field.name)).toEqual(['Resume']);
    // A global container cannot be saved with the record either.
    expect(() => registrationAppFromFields('Applicants', live.filter((field) => field.name === 'Logo'))).toThrow();
  });
  it('keeps selected field identities while exposing unchecked source fields for reselection', () => {
    const app = eventRegistrationExample();
    app.definition.fields = app.definition.fields.slice(0, 1);
    const fields = editableAppFields(app.definition, app.layout);
    expect(fields).toHaveLength(4);expect(fields[0]?.id).toBe('name');
    expect(fields.map((field) => field.fmFieldName)).toContain('Email Address');
  });
});

it('removes dividers from inline metadata, named lists and directly supplied form choices', () => {
  const fields = designerLayoutMetadata(' Titles ', { response: {
    fieldMetaData: [
      { name: ' Title ', type: 'normal', result: 'text', valueList: 'Title' },
      { name: 'Inline', type: 'normal', result: 'text', values: ['-', 'A', { value: '-' }, { value: ' B ' }] }
    ], valueLists: [{ name: 'Title', type: 'customList', values: ['Mr.', 'Mrs.', 'Ms.', '-', 'Prof.', '-'].map((value) => ({ value, displayValue: value })) }]
  } }).fields;
  expect(fields.map((field) => field.options)).toEqual([['Mr.', 'Mrs.', 'Ms.', 'Prof.'], ['A', ' B ']]);
  expect(fields.map((field) => field.optionCount)).toEqual([4, 2]);
  const app = registrationAppFromFields(' Titles ', [...fields, { name: 'Direct', options: ['-', ' - ', 'Choice', '-'] }]);
  expect(app.definition.fields.map((field) => field.options)).toEqual([['Mr.', 'Mrs.', 'Ms.', 'Prof.'], ['A', ' B '], [' - ', 'Choice']]);
  expect(app.layout.objects[0]).toMatchObject({ fmFieldName: ' Title ' });
});

it.each([
  ['checkBox', 'text', ['One', 'Two'], 'select', 'checkbox', 'checkbox'],
  ['radioButtons', 'text', ['One', 'Two'], 'select', 'radio', 'radio'],
  ['popupList', 'text', ['One'], 'select', undefined, 'dropdown'],
  ['popupMenu', 'text', ['One'], 'select', undefined, 'dropdown'],
  ['selectionList', 'text', ['One'], 'select', undefined, 'dropdown'],
  ['calendar', 'text', ['One'], 'text', undefined, 'editBox'],
  ['calendar', 'date', undefined, 'date', undefined, 'editBox'],
  ['calendar', 'number', undefined, 'number', undefined, 'editBox'],
  ['secureText', 'text', undefined, 'text', undefined, 'editBox'],
  ['editText', 'text', undefined, 'text', undefined, 'editBox']
] as const)('maps FileMaker %s on %s fields into the intake and layout', (displayType, type, options, kind, display, layoutDisplay) => {
  const app = registrationAppFromFields(' Layout ', [{ name: ' Exact ', type, displayType, options: options ? [...options] : undefined }]);
  expect(app.definition.fields[0]).toMatchObject({ fmFieldName: ' Exact ', kind });
  expect(app.definition.fields[0]?.display).toBe(display);
  expect(app.layout.objects[0]).toMatchObject({ displayType: layoutDisplay });
  expect(intakeLayout(app.definition, app.layout).objects[0]).toMatchObject({ displayType: layoutDisplay });
  expect(editableAppFields({ ...app.definition, fields: [] }, app.layout)[0]?.display).toBe(display);
});

it('keeps text shown with a calendar writable without requiring an ISO date', () => {
  const fields = designerLayoutMetadata(' Dates ', { fieldMetaData: [
    { name: ' Date text ', type: 'normal', result: 'text', displayType: 'calendar' },
    { name: ' Date ', type: 'normal', result: 'date', displayType: 'calendar' },
    { name: ' Timestamp ', type: 'normal', result: 'timestamp', displayType: 'calendar' }
  ] }).fields;
  const { definition } = registrationAppFromFields(' Dates ', fields);
  expect(definition.fields.map((field) => field.kind)).toEqual(['text', 'date', 'text']);
  const checked = validateIntakeSubmission(definition, { 'field-1': ' December 6, 2026 ', 'field-2': '2026-12-06' });
  expect(checked.valid && checked.fieldData[' Date text ']).toBe(' December 6, 2026 ');
});

it('keeps secure text controls as plain text even when the field name suggests another kind', () => {
  const app = registrationAppFromFields('Layout', [
    { name: 'Email', type: 'text', displayType: 'secureText', maxLength: 0 },
    { name: 'Notes', type: 'text', displayType: 'secureText', maxLength: 0 }
  ]);
  expect(app.definition.fields.map((field) => field.kind)).toEqual(['text', 'text']);
});
