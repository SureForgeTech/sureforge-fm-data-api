import { intakeStarters, starterById, validateIntakeSubmission } from '@fmweb/shared';
import { describe, expect, it } from 'vitest';

import { designerLayoutMetadata, type DesignerFieldMetadata } from '../../src/fmweb/fieldMetadata';
import {
  matchTemplate,
  unfillableRequiredFields,
  missingRequiredFields,
  templateApp
} from '../../src/services/fmWebTemplateMatch';

const field = (
  name: string,
  type = 'text',
  extra: Partial<DesignerFieldMetadata> = {}
): DesignerFieldMetadata => ({ name, type, kind: 'normal', ...extra }) as DesignerFieldMetadata;
const suggestions = (id: string, fields: DesignerFieldMetadata[]) =>
  Object.fromEntries(
    matchTemplate(starterById(id)!, fields).flatMap((question) =>
      question.suggestion ? [[question.id, question.suggestion]] : []
    )
  );

describe('matching a template to FileMaker fields', () => {
  it('recognizes the names FileMaker developers use, and keeps them exactly', () => {
    const fields = [
      field('__pk_ProjectID', 'number', { kind: 'calculation' }),
      field('ProjectName '),
      field('project_status'),
      field('Date Start', 'date'),
      field('DueDate', 'date'),
      field('Project Manager'),
      field('Budget', 'number'),
      field('Comments')
    ];
    expect(suggestions('project-status-tracker', fields)).toEqual({
      project: 'ProjectName ',
      status: 'project_status',
      start: 'Date Start',
      due: 'DueDate',
      owner: 'Project Manager',
      budget: 'Budget',
      notes: 'Comments'
    });
  });

  it('asks for first and last name when the file has no single name field', () => {
    const fields = [field('First Name'), field('Last Name'), field('Email')];
    const questions = matchTemplate(starterById('contact-form')!, fields);
    expect(questions.map((question) => [question.id, question.suggestion]).slice(0, 3)).toEqual([
      ['first-name', 'First Name'],
      ['last-name', 'Last Name'],
      ['email', 'Email']
    ]);
    expect(
      matchTemplate(starterById('contact-form')!, [...fields, field('Full Name')])[0]
    ).toMatchObject({ id: 'name', suggestion: 'Full Name' });
  });

  it('suggests a field once, and never one that cannot hold the answer', () => {
    const matches = suggestions('project-status-tracker', [
      field('Start Date', 'time'),
      field('Due Date', 'timestamp'),
      field('Status', 'number'),
      field('Notes'),
      field('Budget', 'container', { kind: 'container' })
    ]);
    expect(matches).toEqual({ notes: 'Notes' });
    for (const starter of intakeStarters) {
      const found = matchTemplate(starter, [field('Name'), field('Type'), field('Notes')]).flatMap(
        (question) => question.suggestion ?? []
      );
      expect(new Set(found).size).toBe(found.length);
    }
  });

  it('never suggests a private or vague field for a page visitors read', () => {
    const contact = ['Name', 'Notes', 'Medical Notes', 'Home Phone', 'Mobile', 'Marital Status'];
    const fields = contact.map((name) => field(name));
    expect(suggestions('people-directory', fields)).toEqual({ name: 'Name' });
    expect(suggestions('project-status-tracker', fields)).not.toHaveProperty('status');
    expect(suggestions('suggestion-box', [field('Name'), field('Full Name')])).not.toHaveProperty(
      'idea'
    );
    expect(suggestions('people-directory', [field('Work Phone')])).toEqual({ phone: 'Work Phone' });
    const asked = matchTemplate(starterById('people-directory')!, fields);
    expect(asked.filter((item) => item.public).map(({ id }) => id)).toEqual(
      starterById('people-directory')!.example().definition.views!.detail!.fields
    );
    expect(matchTemplate(starterById('contact-form')!, fields).some((q) => q.public)).toBe(false);
  });

  it('never suggests a key, a field FileMaker fills in, or one from another table', () => {
    const suggested = (id: string, fields: DesignerFieldMetadata[]) =>
      matchTemplate(starterById(id)!, fields).flatMap((question) => question.suggestion ?? []);
    expect(
      suggested('contact-form', [
        field('ContactID'),
        field('Contact UUID'),
        field('kp_Contact'),
        field('_kft_Contact'),
        field('__kpt_Contact'),
        field('zk_Contact'),
        field('k_Contact'),
        field('_kContact'),
        field('_kfn_Contact'),
        field('zkp_Contact')
      ])
    ).toEqual([]);
    expect(suggested('event-registration', [field('_fk_EventID')])).toEqual([]);
    expect(
      suggested('support-ticket', [
        field('Issue ID'),
        field('CategoryID'),
        field('OrderID', 'text', { autoEnter: true }),
        field('Customer Email', 'text', { autoEnter: true }),
        field('Customers::Full Name'),
        field('Customers::Email')
      ])
    ).toEqual([]);
    // The one question that asks for a number people do type.
    expect(suggested('support-ticket', [field('Order ID')])).toEqual(['Order ID']);
  });

  it('names a required field that no form can fill in', () => {
    const fields = [
      field('Email'),
      field('Photo', 'container', { required: true }),
      field('Id', 'text', { required: true, autoEnter: true })
    ];
    expect(unfillableRequiredFields(fields)).toEqual(['Photo']);
  });

  it('does not tell visitors an answer is public when only staff see it', () => {
    const starter = starterById('suggestion-box')!;
    const layout = [field('Idea'), field('Area'), field('Details')];
    const matches = { idea: 'Idea', area: 'Area', details: 'Details' };
    const help = (open: boolean) =>
      templateApp(starter, 'Web', layout, matches, undefined, open)
        .definition.fields.map((item) => item.helpText)
        .join('|');
    expect(help(false)).not.toContain('publicly');
    expect(help(true)).toContain('Shown publicly.');
  });

  it('gives customers their own records, never everyone the whole layout', () => {
    const starter = starterById('customer-portal')!;
    const layout = [field('Title'), field('Email'), field('Type'), field('Details')];
    const matches = { subject: 'Title', email: 'Email', details: 'Details' };
    for (const open of [false, true]) {
      const { views } = templateApp(starter, 'Web', layout, matches, undefined, open).definition;
      expect(views).toMatchObject({
        customerEmailFieldId: 'email',
        list: { access: 'customer' },
        detail: { access: 'customer' }
      });
      const staff = templateApp(starter, 'Web', layout, { subject: 'Title' }, undefined, open);
      expect(staff.definition.views).toMatchObject({
        list: { access: 'staff' },
        detail: { access: 'staff' }
      });
      expect(staff.definition.views).not.toHaveProperty('customerEmailFieldId');
    }
    expect(() =>
      templateApp(starter, 'Web', [field('Email', 'text', { options: ['a', 'b'] })], {
        email: 'Email'
      })
    ).toThrow('must be a text field without a value list');
  });

  it('offers customer sign-in only when there are records to sign in to', () => {
    const starter = starterById('customer-portal')!;
    const layout = [field('Title'), field('Email'), field('Details')];
    const app = (matches: Record<string, string>) =>
      templateApp(starter, 'Web', layout, matches).definition;
    // The other ways to create a form use the template's own wording and have no sign-in.
    expect(starter.copy.description).not.toContain('sign in');
    const whole = app({ subject: 'Title', email: 'Email' });
    expect(whole.description).toContain('sign in to see');
    expect(JSON.stringify(whole.fields)).toContain('You sign in with this address');
    // No list question, and no address: neither form has anything to sign in to.
    const without: Array<Record<string, string>> = [
      { email: 'Email', details: 'Details' },
      { subject: 'Title' }
    ];
    for (const matches of without) {
      const form = app(matches);
      expect(form.views?.customerEmailFieldId).toBeUndefined();
      expect(form.description).toBe('Send a request.');
      expect(JSON.stringify(form.fields)).not.toContain('sign in');
    }
  });

  it('never guesses whose address decides which records a customer sees', () => {
    const starter = starterById('customer-portal')!;
    const email = (name: string) =>
      matchTemplate(starter, [field(name)]).find((question) => question.id === 'email')?.suggestion;
    for (const name of ['Sales Rep Email', 'Staff Email', 'Assigned To Email', 'Billing Email']) {
      expect(email(name), name).toBeUndefined();
    }
    expect(
      matchTemplate(starter, [field('Customer Email', 'text', { autoEnter: true })]).find(
        (question) => question.id === 'email'
      )?.suggestion
    ).toBeUndefined();
    for (const name of ['Email', 'Email Address', 'Customer Email', 'Client_Email']) {
      expect(email(name), name).toBe(name);
    }
  });

  it('puts a signature in a container field, and nothing else there', () => {
    const starter = starterById('signed-form')!;
    const container = (name: string) => field(name, 'container', { kind: 'container' });
    const layout = [field('Full Name'), field('Signature'), container('Customer Signature')];
    const found = matchTemplate(starter, layout);
    expect(found.find((question) => question.id === 'signature')).toMatchObject({
      signature: true,
      suggestion: 'Customer Signature'
    });
    const { definition } = templateApp(starter, 'Web', layout, {
      name: 'Full Name',
      signature: 'Customer Signature'
    });
    expect(definition.fields[1]).toMatchObject({
      kind: 'file',
      signature: true,
      fmFieldName: 'Customer Signature',
      required: true
    });
    expect(() => templateApp(starter, 'Web', layout, { signature: 'Signature' })).toThrow(
      'needs a container field'
    );
    expect(() => templateApp(starter, 'Web', layout, { name: 'Customer Signature' })).toThrow(
      'no longer has the writable field'
    );
    // A photo is not a signature, and a text field cannot hold one.
    expect(
      matchTemplate(starter, [container('Photo'), field('Signature')]).find(
        (question) => question.id === 'signature'
      )!.suggestion
    ).toBeUndefined();
  });

  it('never tells the developer that a mapped form creates no record', () => {
    for (const starter of intakeStarters) {
      const { definition } = templateApp(starter, 'Web', [field('Any')], {
        [starter.example().definition.fields[0]!.id]: 'Any'
      });
      expect(definition.successMessage).toBe('Thank you. Your submission has been received.');
    }
  });

  it('leaves unfamiliar names for the developer to choose', () => {
    expect(suggestions('contact-form', [field('zz_misc'), field('Xyzzy')])).toEqual({});
  });
});

describe('the form made from a template and its matches', () => {
  it('fits every template completely onto a layout with its own field names', () => {
    for (const starter of intakeStarters) {
      const example = starter.example().definition;
      const fields = example.fields.map((item) =>
        item.signature
          ? field(item.fmFieldName, 'container', { kind: 'container' })
          : field(
              item.fmFieldName,
              item.kind === 'number' || item.kind === 'date' ? item.kind : 'text'
            )
      );
      const matches = Object.fromEntries(
        matchTemplate(starter, fields).map((question) => [question.id, question.suggestion!])
      );
      expect(Object.values(matches), starter.id).toEqual(example.fields.map((f) => f.fmFieldName));
      const { definition, layout } = templateApp(starter, 'Web', fields, matches, undefined, true);
      expect(definition).toMatchObject({
        id: starter.id,
        title: starter.copy.title,
        branding: { accentColor: example.branding!.accentColor }
      });
      expect(definition.layoutId).toBe(layout.id);
      expect(layout.fmLayoutName).toBe('Web');
      expect(
        definition.fields.map(({ id, label, kind, options, showWhen, pageId }) => ({
          id,
          label,
          kind,
          options,
          showWhen,
          pageId
        }))
      ).toEqual(
        example.fields.map(({ id, label, kind, options, showWhen, pageId }) => ({
          id,
          label,
          kind,
          options,
          showWhen,
          pageId
        }))
      );
      expect(definition.pages).toEqual(example.pages);
      expect(definition.views).toEqual(example.views);
      expect(definition.staffDashboard).toEqual(example.staffDashboard);
      expect(definition.staffTimeline).toEqual(example.staffTimeline);
      expect(JSON.stringify(definition.fields)).not.toContain('invented');
    }
  });

  it('uses the value list of the solution, and drops what lost its field', () => {
    const starter = starterById('project-status-tracker')!;
    const { definition } = templateApp(
      starter,
      'Projects',
      [field('Title'), field('Stage', 'text', { options: ['Lead', 'Won'] }), field('Total')],
      { project: 'Title', status: 'Stage', budget: 'Total' }
    );
    expect(definition.fields.map((item) => item.id)).toEqual(['project', 'status', 'budget']);
    expect(definition.fields[1]!.options).toEqual(['Lead', 'Won']);
    expect(definition.staffTimeline).toBeUndefined();
    expect(definition.views!.list!.fields).toEqual(['project', 'status']);
  });

  it('asks a follow-up question outright when its trigger is gone', () => {
    const starter = intakeStarters.find((item) =>
      item.example().definition.fields.some((question) => question.showWhen)
    )!;
    const question = starter.example().definition.fields.find((item) => item.showWhen)!;
    const { definition } = templateApp(starter, 'Web', [field('Answer')], {
      [question.id]: 'Answer'
    });
    expect(definition.fields[0]!.showWhen).toBeUndefined();
  });

  it('adds the fields FileMaker requires, so a record can be saved', () => {
    const starter = starterById('contact-form')!;
    const fields = [field('Email'), field('Region', 'text', { required: true })];
    expect(missingRequiredFields(fields, { email: 'Email' })).toEqual(['Region']);
    const { definition } = templateApp(starter, 'Web', fields, { email: 'Email' });
    expect(definition.fields.map((item) => [item.fmFieldName, item.required])).toEqual([
      ['Email', true],
      ['Region', true]
    ]);
  });

  it('starts record pages for staff only', () => {
    const starter = starterById('people-directory')!;
    const { definition } = templateApp(starter, 'Web', [field('Name')], { name: 'Name' });
    expect(definition.views).toMatchObject({
      list: { access: 'staff' },
      detail: { access: 'staff' }
    });
  });

  it('does not ask visitors for what FileMaker fills in by itself', () => {
    const { fields } = designerLayoutMetadata('Web', {
      fieldMetaData: [
        { name: 'PrimaryKey', type: 'normal', result: 'text', autoEnter: true, notEmpty: true },
        { name: 'Email', type: 'normal', result: 'text', autoEnter: false, notEmpty: true },
        { name: 'Region', type: 'normal', result: 'text', autoEnter: false, notEmpty: true }
      ]
    });
    expect(missingRequiredFields(fields, { email: 'Email' })).toEqual(['Region']);
  });

  it('fits each question to what its FileMaker field can take', () => {
    const rsvp = templateApp(
      starterById('rsvp')!,
      'Web',
      [
        field('Coming', 'number'),
        field('Guests', 'number', { required: true }),
        field('Diet', 'text', { displayType: 'concealed' })
      ],
      { attending: 'Coming', guests: 'Guests', dietary: 'Diet' }
    ).definition.fields;
    // Nothing waits for a "Yes" that a number field can never give.
    expect(rsvp.map((item) => [item.kind, item.showWhen])).toEqual([
      ['number', undefined],
      ['number', undefined],
      ['text', undefined]
    ]);
    const required = templateApp(
      starterById('rsvp')!,
      'Web',
      [field('Attending'), field('Guests', 'number', { required: true })],
      { attending: 'Attending', guests: 'Guests' }
    ).definition.fields[1]!;
    expect(required).toMatchObject({ required: true });
    expect(required.showWhen).toBeUndefined();
    const [email] = templateApp(
      starterById('contact-form')!,
      'Web',
      [field('Email', 'text', { displayType: 'securetext' })],
      { email: 'Email' }
    ).definition.fields;
    expect(email).toMatchObject({ kind: 'text', masked: true });
    const [time] = templateApp(starterById('appointment-request')!, 'Web', [field('At', 'time')], {
      time: 'At'
    }).definition.fields;
    expect(time).toMatchObject({ kind: 'text', helpText: 'For example 14:30.' });
    expect(time!.options).toBeUndefined();
    const [interests] = templateApp(
      starterById('membership-signup')!,
      'Web',
      [field('Interests', 'text', { options: ['A', 'B'], displayType: 'popupList' })],
      { interests: 'Interests' }
    ).definition.fields;
    expect(interests).toMatchObject({ kind: 'select', options: ['A', 'B'] });
    expect(interests!.display).toBeUndefined();
  });

  it('accepts every answer it offers, however long the FileMaker choices are', () => {
    const accepted = (
      template: string,
      question: string,
      from: DesignerFieldMetadata,
      answer: string
    ) => {
      const { definition } = templateApp(starterById(template)!, 'Web', [from], {
        [question]: from.name
      });
      return validateIntakeSubmission(definition, { [question]: answer });
    };
    const long = 'High - our work has stopped completely';
    expect(
      accepted(
        'support-ticket',
        'priority',
        field('Priority', 'text', { options: ['Low', long] }),
        long
      )
    ).toMatchObject({ valid: true });
    const many = Array.from({ length: 60 }, (_, index) =>
      `${index} ${'long choice '.repeat(5)}`.trim()
    );
    expect(
      accepted(
        'membership-signup',
        'interests',
        field('Interests', 'text', { options: many, displayType: 'checkBox' }),
        many.join('\r')
      )
    ).toMatchObject({ valid: true });
    expect(
      accepted('appointment-request', 'date', field('When', 'timestamp'), '01/15/2027 14:30:00')
    ).toMatchObject({ valid: true });
  });

  it('does not demand an order number when the category list has no order choice', () => {
    const fields = [
      field('Full Name'),
      field('Email'),
      field('Category', 'text', { options: ['Hardware', 'Software'] }),
      field('Order Number', 'number'),
      field('Priority'),
      field('Details')
    ];
    const starter = starterById('support-ticket')!;
    const matches = Object.fromEntries(
      matchTemplate(starter, fields).map((question) => [question.id, question.suggestion!])
    );
    expect(matches.order).toBe('Order Number');
    const ticket = {
      name: 'Pat Example',
      email: 'pat@example.com',
      category: 'Hardware',
      priority: 'Low',
      details: 'It does not start.'
    };
    const { definition } = templateApp(starter, 'Web', fields, matches);
    expect(validateIntakeSubmission(definition, ticket)).toMatchObject({ valid: true });
    expect(definition.fields.find((item) => item.id === 'order')!.helpText).toBe('');
    // FileMaker's own rule still counts.
    fields[3]!.required = true;
    const strict = templateApp(starter, 'Web', fields, matches).definition;
    expect(validateIntakeSubmission(strict, ticket)).toMatchObject({ valid: false });
  });

  it('asks for text when its own choices do not fit the field or are not the real ones', () => {
    const tooMany = Array.from({ length: 120 }, (_, index) => `Team ${index}`);
    for (const starter of intakeStarters) {
      for (const question of starter.example().definition.fields.filter((item) => item.options)) {
        for (const extra of [{ maxLength: 2 }, { options: tooMany }]) {
          const { definition } = templateApp(starter, 'Web', [field('Choice', 'text', extra)], {
            [question.id]: 'Choice'
          });
          expect(definition.fields[0], `${starter.id} ${question.id}`).toMatchObject({
            kind: 'text'
          });
          expect(definition.fields[0]!.options).toBeUndefined();
        }
      }
    }
    const status = templateApp(
      starterById('project-status-tracker')!,
      'Web',
      [field('Status', 'text', { maxLength: 40 })],
      { status: 'Status' }
    ).definition.fields[0]!;
    expect(status.options).toContain('In progress');
  });

  it('does not suggest a related phone field for a page visitors read', () => {
    const phone = matchTemplate(starterById('people-directory')!, [
      field('Name'),
      field('Emergency Contact::Phone')
    ]).find((question) => question.id === 'phone')!;
    expect(phone.suggestion).toBeUndefined();
  });

  it('refuses a field used twice, a field that is gone, and an empty form', () => {
    const starter = starterById('contact-form')!;
    const fields = [field('Email')];
    expect(() => templateApp(starter, 'Web', fields, {})).toThrow('at least one question');
    expect(() => templateApp(starter, 'Web', fields, { email: 'Gone' })).toThrow('no longer has');
    expect(() => templateApp(starter, 'Web', fields, { email: 'Email', message: 'Email' })).toThrow(
      'same FileMaker field'
    );
  });
});

describe('staff calendar template preservation', () => {
  it('keeps the staff calendar only while its label and Date fields remain mapped', () => {
    const base = starterById('project-status-tracker')!;
    const example = base.example();
    example.definition = {
      ...example.definition,
      staffCalendar: { labelFieldId: 'project', startFieldId: 'start', endFieldId: 'due' }
    };
    const starter = { ...base, example: () => example };
    const layoutFields = [
      field('Title'),
      field('Stage', 'text', { options: ['Lead', 'Won'] }),
      field('Start Date', 'date'),
      field('Due Date', 'date'),
      field('Owner'),
      field('Total', 'number'),
      field('Notes')
    ];
    const matches = {
      project: 'Title',
      status: 'Stage',
      start: 'Start Date',
      due: 'Due Date',
      owner: 'Owner',
      budget: 'Total',
      notes: 'Notes'
    };
    const kept = templateApp(starter, 'Projects', layoutFields, matches).definition;
    expect(kept.staffCalendar).toEqual({
      labelFieldId: 'project',
      startFieldId: 'start',
      endFieldId: 'due'
    });

    example.definition = {
      ...example.definition,
      staffCalendar: { labelFieldId: 'project', startFieldId: 'start', endFieldId: 'notes' }
    };
    const dropped = templateApp(starter, 'Projects', layoutFields, matches).definition;
    expect(dropped.staffCalendar).toBeUndefined();
  });
});
