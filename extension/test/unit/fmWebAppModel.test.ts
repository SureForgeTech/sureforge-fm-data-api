import { describe, expect, it } from 'vitest';
import {
  eventRegistrationExample,
  intakeDefinitionSchema,
  layoutDefinitionSchema,
  intakeLayout,
  validateIntakeSubmission
} from '@fmweb/shared';
import { designerLayoutMetadata, designerPortalMetadata } from '../../src/fmweb/fieldMetadata';
import {
  containerAppFields,
  editableAppFields,
  editableRelatedGroups,
  registrationAppFromFields,
  writableAppFields
} from '../../src/services/fmWebAppModel';

describe('FM Web app field selection', () => {
  it('keeps exact FileMaker names and builds editable typed fields', () => {
    const app = registrationAppFromFields(' Registrations ', [
      { name: ' Full Name ', type: 'text', required: true },
      { name: 'Email', type: 'text' },
      { name: 'Seats', type: 'number', maxLength: 12 },
      { name: 'When', type: 'date' },
      { name: 'Session', options: ['Morning', 'Afternoon'] },
      { name: 'Notes', multiline: true }
    ]);
    expect(app.layout.fmLayoutName).toBe(' Registrations ');
    expect(app.definition.fields.map((field) => field.kind)).toEqual([
      'text',
      'email',
      'number',
      'date',
      'select',
      'textarea'
    ]);
    expect(intakeLayout(app.definition, app.layout).fieldOrder?.[0]).toBe(' Full Name ');
    expect(app.definition.fields[0]).toMatchObject({ required: true, fmFieldName: ' Full Name ' });
    expect(app.definition.environmentId).toBe('sample');
  });
  it('keeps ordinary text fields on one line as a real server reports them (maxCharacters 0)', () => {
    // The shape a real FileMaker Server returned for these fields on 2026-12-05.
    const real = (name: string, maxCharacters = 0) => ({
      name,
      type: 'normal',
      displayType: 'editText',
      result: 'text',
      global: false,
      autoEnter: false,
      fourDigitYear: false,
      maxRepeat: 1,
      maxCharacters,
      notEmpty: false,
      numeric: false,
      timeOfDay: false,
      repetitionStart: 1,
      repetitionEnd: 1
    });
    const fields = designerLayoutMetadata('Contact Details', {
      fieldMetaData: [
        real('First Name'),
        real('Last Name'),
        real('Website'),
        real('Email Address'),
        real('IP Address'),
        real('Web Address'),
        real('Keynote'),
        real('Order Details Count'),
        real('Notes'),
        real('Delivery Address'),
        real('Essay', 5000)
      ]
    }).fields;
    const app = registrationAppFromFields('Contact Details', writableAppFields(fields));
    expect(app.definition.fields.map((field) => [field.fmFieldName, field.kind])).toEqual([
      ['First Name', 'text'],
      ['Last Name', 'text'],
      ['Website', 'text'],
      ['Email Address', 'email'],
      ['IP Address', 'text'],
      ['Web Address', 'text'],
      ['Keynote', 'text'],
      ['Order Details Count', 'text'],
      ['Notes', 'textarea'],
      ['Delivery Address', 'textarea'],
      ['Essay', 'textarea']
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
    const fields = designerLayoutMetadata('Contacts', {
      fieldMetaData: [
        {
          name: 'Email Message',
          type: 'normal',
          result: 'text',
          displayType: 'editText',
          height: 3
        },
        { name: 'Email Body', type: 'normal', result: 'text', displayType: 'textarea' },
        { name: 'Email Notes', type: 'normal', result: 'text', multiline: true },
        { name: 'URL Notes', type: 'normal', result: 'text', multiline: true },
        { name: 'Number Notes', type: 'normal', result: 'number', multiline: true },
        { name: 'Date Notes', type: 'normal', result: 'date', multiline: true },
        {
          name: 'Email Address',
          type: 'normal',
          result: 'text',
          displayType: 'editText',
          height: 1,
          maxCharacters: 254
        },
        { name: 'Email', type: 'normal', result: 'text', displayType: 'editText', maxCharacters: 0 }
      ]
    }).fields;

    const app = registrationAppFromFields('Contacts', fields);
    expect(app.definition.fields.map((field) => [field.fmFieldName, field.kind])).toEqual([
      ['Email Message', 'textarea'],
      ['Email Body', 'textarea'],
      ['Email Notes', 'textarea'],
      ['URL Notes', 'textarea'],
      ['Number Notes', 'textarea'],
      ['Date Notes', 'textarea'],
      ['Email Address', 'email'],
      ['Email', 'email']
    ]);
    expect(app.layout.objects.find((object) => object.name === 'Email Message')).toMatchObject({
      multiline: true
    });
  });
  it('excludes readonly/global/container fields and duplicate exact names', () => {
    expect(
      writableAppFields([
        { name: 'Writable' },
        { name: 'Writable' },
        { name: 'Calc', kind: 'calculation' },
        { name: 'Global', kind: 'global' },
        { name: 'Photo', type: 'container' },
        { name: '' }
      ]).map((field) => field.name)
    ).toEqual(['Writable']);
    expect(() => registrationAppFromFields('Layout', [])).toThrow('1 and 100');
    expect(() => registrationAppFromFields('Layout', [{ name: 'Calc', kind: 'summary' }])).toThrow(
      'writable'
    );
  });
  it('maps a chosen container field to a file field, the way a file upload needs', () => {
    const picked = [
      { name: 'Full Name', type: 'text' },
      { name: 'Resume', type: 'container' }
    ];
    expect(
      containerAppFields([
        ...picked,
        { name: 'Resume', type: 'container' },
        { name: 'Calc', kind: 'calculation' }
      ]).map((field) => field.name)
    ).toEqual(['Resume']);
    const app = registrationAppFromFields('Applicants', picked);
    expect(app.definition.fields.map((field) => field.kind)).toEqual(['text', 'file']);
    expect(
      app.layout.objects.find(
        (object) => object.type === 'field' && object.fmFieldName === 'Resume'
      )
    ).toMatchObject({ kind: 'container' });
    // The pairing the runtime requires: a file field on a container, everything else on a normal field.
    expect(() => intakeLayout(app.definition, app.layout)).not.toThrow();
    // Reopened in the editor, the container is offered as a file field again, not as text.
    app.definition.fields = app.definition.fields.slice(0, 1);
    expect(
      editableAppFields(app.definition, app.layout).find((field) => field.fmFieldName === 'Resume')
        ?.kind
    ).toBe('file');
    // A calculation is still refused.
    expect(() =>
      registrationAppFromFields('Applicants', [...picked, { name: 'Calc', kind: 'calculation' }])
    ).toThrow('writable');
  });
  it('offers only a stored, nonglobal container for a file, as FileMaker reports fields', () => {
    const live = designerLayoutMetadata('Applicants', {
      response: {
        fieldMetaData: [
          { name: 'Resume', type: 'normal', result: 'container' },
          { name: 'Photo Calc', type: 'calculation', result: 'container' },
          { name: 'Logo', type: 'normal', result: 'container', global: true },
          { name: 'Full Name', type: 'normal', result: 'text' }
        ]
      }
    }).fields;
    expect(containerAppFields(live).map((field) => field.name)).toEqual(['Resume']);
    // A global container cannot be saved with the record either.
    expect(() =>
      registrationAppFromFields(
        'Applicants',
        live.filter((field) => field.name === 'Logo')
      )
    ).toThrow();
  });
  it('keeps selected field identities while exposing unchecked source fields for reselection', () => {
    const app = eventRegistrationExample();
    app.definition.fields = app.definition.fields.slice(0, 1);
    const fields = editableAppFields(app.definition, app.layout);
    expect(fields).toHaveLength(4);
    expect(fields[0]?.id).toBe('name');
    expect(fields.map((field) => field.fmFieldName)).toContain('Email Address');
  });
});

it('builds related group choices from portal metadata, preserving mappings and value lists', async () => {
  const { designerPortalMetadata } = await import('../../src/fmweb/fieldMetadata');
  const { editableRelatedGroups } = await import('../../src/services/fmWebAppModel');
  const portals = designerPortalMetadata({
    portalMetaData: {
      'Phone Numbers': [
        { name: 'Phone Numbers::Number', type: 'normal', result: 'text' },
        {
          name: 'Phone Numbers::Type',
          type: 'normal',
          result: 'text',
          displayType: 'popupMenu',
          valueList: 'Phone Type'
        },
        { name: 'Phone Numbers::Global', type: 'normal', result: 'text', global: true },
        { name: 'Phone Numbers::Calculated', type: 'calculation', result: 'text' },
        { name: 'Phone Numbers::Photo', type: 'normal', result: 'container' }
      ]
    },
    valueLists: [
      { name: 'Phone Type', values: [{ value: 'Work' }, { value: '-' }, { value: 'Home' }] }
    ]
  });
  const app = registrationAppFromFields(' Contact Details ', [{ name: ' Name ', type: 'text' }], {
    portals
  });
  expect(app.definition.related).toBeUndefined();
  expect(editableAppFields(app.definition, app.layout)).toHaveLength(1);
  const groups = editableRelatedGroups(app.definition, app.layout);
  expect(groups).toHaveLength(1);
  expect(groups[0]!.portal).toBe('Phone Numbers');
  expect(groups[0]!.fields.map((field) => field.fmFieldName)).toEqual([
    'Phone Numbers::Number',
    'Phone Numbers::Type'
  ]);
  expect(groups[0]!.fields[1]).toMatchObject({
    kind: 'select',
    label: 'Type',
    options: ['Work', 'Home']
  });
});

it('keeps a named portal object separate from its table occurrence', async () => {
  const { editableRelatedGroups } = await import('../../src/services/fmWebAppModel');
  const { intakeDefinitionSchema } = await import('@fmweb/shared');
  const app = registrationAppFromFields('Contact Details', [{ name: 'Name' }], {
    portals: [{ name: 'Phone entry portal ', fields: [{ name: 'Phone Numbers::Number' }] }]
  });
  const related = editableRelatedGroups(app.definition, app.layout);
  expect(related[0]).toMatchObject({
    portal: 'Phone entry portal ',
    tableOccurrence: 'Phone Numbers',
    fields: [{ fmFieldName: 'Phone Numbers::Number' }]
  });
  expect(intakeDefinitionSchema.parse({ ...app.definition, related }).related?.[0]?.portal).toBe(
    'Phone entry portal '
  );
});

it('preserves the previous writable-field rule for saved mappings with a global flag', () => {
  const fields = [{ name: ' Global Name ', global: true, kind: 'normal' as const }];
  expect(writableAppFields(fields)).toEqual(fields);
  expect(registrationAppFromFields('Contacts', fields).definition.fields[0]!.fmFieldName).toBe(
    ' Global Name '
  );
});

it('does not offer global fields in new related groups', () => {
  const app = registrationAppFromFields('Contacts', [{ name: 'Name' }], {
    portals: [
      {
        name: 'Phones',
        fields: [
          { name: 'Phones::Number' },
          { name: 'Phones::Global', global: true, kind: 'normal' }
        ]
      }
    ]
  });
  expect(
    editableRelatedGroups(app.definition, app.layout)[0]!.fields.map((field) => field.fmFieldName)
  ).toEqual(['Phones::Number']);
});

it('keeps related radio, checkbox and calendar controls when the builder offers portal fields', () => {
  const app = registrationAppFromFields(' Contacts ', [{ name: ' Name ' }], {
    portals: [
      {
        name: ' Phones ',
        fields: [
          {
            name: ' Phones ::Choices ',
            type: 'text',
            displayType: 'checkBox',
            options: [' Work ', '-', 'Home']
          },
          {
            name: ' Phones ::Type ',
            type: 'text',
            displayType: 'radioButtons',
            options: ['Work', 'Home']
          },
          { name: ' Phones ::Since ', type: 'date', displayType: 'calendar' }
        ]
      }
    ]
  });
  const group = editableRelatedGroups(app.definition, app.layout)[0]!;
  expect(group.portal).toBe(' Phones ');
  expect(group.fields).toMatchObject([
    {
      fmFieldName: ' Phones ::Choices ',
      kind: 'select',
      display: 'checkbox',
      options: [' Work ', 'Home']
    },
    { fmFieldName: ' Phones ::Type ', kind: 'select', display: 'radio' },
    { fmFieldName: ' Phones ::Since ', kind: 'date' }
  ]);
});

it('keeps the Contact Details portal field kinds through layout objects', () => {
  const text = (name: string) => ({
    name,
    type: 'normal',
    result: 'text',
    displayType: 'editText',
    maxCharacters: 0
  });
  const choice = (name: string, valueList: string) => ({
    ...text(name),
    displayType: 'popupMenu',
    valueList
  });
  const metadata = {
    portalMetaData: {
      Addresses: [
        text('Addresses::Country'),
        { ...text('Addresses::Postal Code'), result: 'number' },
        text('Addresses::State'),
        text('Addresses::City'),
        text('Addresses::Address Line 2'),
        text('Addresses::Address Line 1'),
        choice('Addresses::Type', 'Address Type')
      ],
      'Email Addresses': [
        text('Email Addresses::Address'),
        choice('Email Addresses::Type', 'Email Type')
      ],
      'Phone Numbers': [text('Phone Numbers::Number'), choice('Phone Numbers::Type', 'Phone Type')]
    },
    valueLists: ['Address Type', 'Email Type', 'Phone Type'].map((name) => ({
      name,
      values: [{ value: 'Work' }, { value: 'Home' }]
    }))
  };
  const topLevel = designerLayoutMetadata('Contact Details', {
    fieldMetaData: [
      text('Country'),
      { ...text('Postal Code'), result: 'number' },
      text('State'),
      text('City'),
      text('Address Line 2'),
      text('Address Line 1'),
      text('Email Address'),
      text('Number')
    ]
  }).fields;
  const app = registrationAppFromFields('Contact Details', topLevel, {
    portals: designerPortalMetadata(metadata)
  });
  const expected = [
    ['Country', 'text'],
    ['Postal Code', 'number'],
    ['State', 'text'],
    ['City', 'text'],
    ['Address Line 2', 'text'],
    ['Address Line 1', 'text'],
    ['Email Address', 'email'],
    ['Number', 'text']
  ];
  expect(app.definition.fields.map((field) => [field.fmFieldName, field.kind])).toEqual(expected);
  const groups = editableRelatedGroups(app.definition, app.layout);
  expect(
    groups.flatMap((group) => group.fields.map((field) => [field.fmFieldName, field.kind]))
  ).toEqual([
    ['Addresses::Country', 'text'],
    ['Addresses::Postal Code', 'number'],
    ['Addresses::State', 'text'],
    ['Addresses::City', 'text'],
    ['Addresses::Address Line 2', 'text'],
    ['Addresses::Address Line 1', 'text'],
    ['Addresses::Type', 'select'],
    ['Email Addresses::Address', 'email'],
    ['Email Addresses::Type', 'select'],
    ['Phone Numbers::Number', 'text'],
    ['Phone Numbers::Type', 'select']
  ]);
  for (const group of groups)
    expect(group.fields.find((field) => field.label === 'Type')?.options).toEqual(['Work', 'Home']);
  app.definition.fields = [];
  expect(
    editableAppFields(app.definition, app.layout).map((field) => [field.fmFieldName, field.kind])
  ).toEqual(expected);
});

it('uses the field name for address, long-text and count hints while preserving exact mappings', () => {
  const names = [
    'City',
    'Address Line 1',
    'Notes',
    'Delivery Address',
    'Order Details Count',
    'IP Address',
    ' Count '
  ];
  const fields = (prefix: string) =>
    names.map((name) => ({
      name: `${prefix}${name}`,
      type: 'text',
      displayType: 'editText',
      maxLength: 0
    }));
  const topLevel = registrationAppFromFields('Contact Details', fields(''));
  expect(topLevel.definition.fields.map((field) => field.kind)).toEqual([
    'text',
    'text',
    'textarea',
    'textarea',
    'text',
    'text',
    'text'
  ]);
  for (const table of ['Addresses', 'Notes']) {
    const app = registrationAppFromFields('Contact Details', [{ name: 'Name' }], {
      portals: [{ name: table, fields: fields(`${table}::`) }]
    });
    const related = editableRelatedGroups(app.definition, app.layout)[0]!.fields;
    expect(related.map((field) => field.kind)).toEqual(
      topLevel.definition.fields.map((field) => field.kind)
    );
    expect(related.map((field) => field.fmFieldName)).toEqual(
      names.map((name) => `${table}::${name}`)
    );
  }
});

it('removes dividers from inline metadata, named lists and directly supplied form choices', () => {
  const fields = designerLayoutMetadata(' Titles ', {
    response: {
      fieldMetaData: [
        { name: ' Title ', type: 'normal', result: 'text', valueList: 'Title' },
        {
          name: 'Inline',
          type: 'normal',
          result: 'text',
          values: ['-', 'A', { value: '-' }, { value: ' B ' }]
        }
      ],
      valueLists: [
        {
          name: 'Title',
          type: 'customList',
          values: ['Mr.', 'Mrs.', 'Ms.', '-', 'Prof.', '-'].map((value) => ({
            value,
            displayValue: value
          }))
        }
      ]
    }
  }).fields;
  expect(fields.map((field) => field.options)).toEqual([
    ['Mr.', 'Mrs.', 'Ms.', 'Prof.'],
    ['A', ' B ']
  ]);
  expect(fields.map((field) => field.optionCount)).toEqual([4, 2]);
  const app = registrationAppFromFields(' Titles ', [
    ...fields,
    { name: 'Direct', options: ['-', ' - ', 'Choice', '-'] }
  ]);
  expect(app.definition.fields.map((field) => field.options)).toEqual([
    ['Mr.', 'Mrs.', 'Ms.', 'Prof.'],
    ['A', ' B '],
    [' - ', 'Choice']
  ]);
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
] as const)(
  'maps FileMaker %s on %s fields into the intake and layout',
  (displayType, type, options, kind, display, layoutDisplay) => {
    const app = registrationAppFromFields(' Layout ', [
      { name: ' Exact ', type, displayType, options: options ? [...options] : undefined }
    ]);
    expect(app.definition.fields[0]).toMatchObject({ fmFieldName: ' Exact ', kind });
    expect(app.definition.fields[0]?.display).toBe(display);
    expect(app.layout.objects[0]).toMatchObject({ displayType: layoutDisplay });
    expect(intakeLayout(app.definition, app.layout).objects[0]).toMatchObject({
      displayType: layoutDisplay
    });
    expect(editableAppFields({ ...app.definition, fields: [] }, app.layout)[0]?.display).toBe(
      display
    );
  }
);

it('keeps text shown with a calendar writable without requiring an ISO date', () => {
  const fields = designerLayoutMetadata(' Dates ', {
    fieldMetaData: [
      { name: ' Date text ', type: 'normal', result: 'text', displayType: 'calendar' },
      { name: ' Date ', type: 'normal', result: 'date', displayType: 'calendar' },
      { name: ' Timestamp ', type: 'normal', result: 'timestamp', displayType: 'calendar' }
    ]
  }).fields;
  const { definition } = registrationAppFromFields(' Dates ', fields);
  expect(definition.fields.map((field) => field.kind)).toEqual(['text', 'date', 'text']);
  const checked = validateIntakeSubmission(definition, {
    'field-1': ' December 6, 2026 ',
    'field-2': '2026-12-06'
  });
  expect(checked.valid && checked.fieldData[' Date text ']).toBe(' December 6, 2026 ');
});

it('keeps secure text controls as text fields even when the field name suggests another kind', () => {
  const app = registrationAppFromFields('Layout', [
    { name: 'Email', type: 'text', displayType: 'secureText', maxLength: 0 },
    { name: 'Notes', type: 'text', displayType: 'secureText', maxLength: 0 }
  ]);
  expect(app.definition.fields.map((field) => field.kind)).toEqual(['text', 'text']);
});

it('offers every field in large portals without applying the parent selection limit', () => {
  const app = registrationAppFromFields('Contacts', [{ name: 'Name' }], {
    portals: [
      {
        name: 'Children',
        fields: Array.from({ length: 101 }, (_, index) => ({ name: `Children::Field ${index}` }))
      }
    ]
  });
  const related = editableRelatedGroups(
    app.definition,
    layoutDefinitionSchema.parse(JSON.parse(JSON.stringify(app.layout)))
  );
  expect(related[0]!.fields).toHaveLength(101);
  expect(intakeDefinitionSchema.safeParse({ ...app.definition, related }).success).toBe(false);
  expect(
    intakeDefinitionSchema.safeParse({
      ...app.definition,
      related: [{ ...related[0]!, fields: related[0]!.fields.slice(0, 10) }]
    }).success
  ).toBe(true);
  expect(() =>
    registrationAppFromFields(
      'Contacts',
      Array.from({ length: 101 }, (_, index) => ({ name: `Field ${index}` }))
    )
  ).toThrow('1 and 100');
});

it('keeps inferred portal kinds through layout JSON', () => {
  const app = registrationAppFromFields('Contacts', [{ name: 'Name' }], {
    portals: [
      {
        name: 'Children',
        fields: [
          { name: 'Children::Email', displayType: 'secureText', type: 'text', maxLength: 5000 },
          { name: 'Children::Email Message', multiline: true, type: 'text', maxLength: 5000 }
        ]
      }
    ]
  });
  const layout = layoutDefinitionSchema.parse(JSON.parse(JSON.stringify(app.layout)));
  const related = editableRelatedGroups(app.definition, layout);
  expect(related[0]!.fields[0]).toMatchObject({ kind: 'text' });
  expect(related[0]!.fields[1]).toMatchObject({ kind: 'textarea' });
});

it('retains inferred related field settings and saved overrides through layout JSON', () => {
  const app = registrationAppFromFields('Contacts', [{ name: 'Name' }], {
    portals: [
      {
        name: 'Children',
        fields: [{ name: 'Children::Notes', type: 'text', maxLength: 5000, required: true }]
      }
    ]
  });
  const layout = layoutDefinitionSchema.parse(JSON.parse(JSON.stringify(app.layout)));
  const related = editableRelatedGroups(app.definition, layout);
  expect(related[0]!.fields[0]).toMatchObject({
    kind: 'textarea',
    maxLength: 5000,
    required: true
  });
  related[0]!.fields[0] = {
    ...related[0]!.fields[0]!,
    maxLength: 123,
    helpText: 'Saved help',
    required: true
  };
  const saved = intakeDefinitionSchema.parse({ ...app.definition, related });
  expect(editableRelatedGroups(saved, layout)[0]!.fields[0]).toEqual(saved.related![0]!.fields[0]);
});

it.each(['secureText', 'concealed'])(
  'masks %s fields and retains ordinary edit box inference',
  (displayType) => {
    const app = registrationAppFromFields('Contacts', [
      { name: 'Email Password', type: 'text', displayType, maxLength: 5000 },
      { name: 'Email', type: 'text', displayType: 'editText' },
      { name: 'Notes', type: 'text', displayType: 'editText', maxLength: 5000 }
    ]);
    expect(app.definition.fields[0]).toMatchObject({ kind: 'text', masked: true });
    expect(app.definition.fields.slice(1).map((field) => field.kind)).toEqual([
      'email',
      'textarea'
    ]);
    const layout = layoutDefinitionSchema.parse(JSON.parse(JSON.stringify(app.layout)));
    expect(editableAppFields({ ...app.definition, fields: [] }, layout)[0]).toMatchObject({
      kind: 'text',
      masked: true
    });
  }
);
