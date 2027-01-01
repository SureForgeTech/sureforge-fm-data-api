import { describe, expect, it } from 'vitest';
import { appointmentRequestExample, applicationExample, contactFormExample, eventRegistrationExample, feedbackRequestExample, hiddenFieldIds, intakeDefinitionSchema, intakeLayout, intakePages, intakeStarters, INTAKE_SCHEMA_VERSION, membershipSignupExample, migrateIntakeSource, rsvpExample, serviceInquiryExample, starterById, starterSampleRecords, suggestionBoxExample, supportTicketExample, validateIntakePage, validateIntakeSubmission } from '../src';
describe('reusable portal starter and branding', () => {
  it('migrates legacy sources with a stable reference and exact names', () => {
    const { definition, layout } = eventRegistrationExample();
    const migrated = migrateIntakeSource(definition, { ...layout, schemaVersion: 0 });
    expect(migrated.id).toBe(definition.layoutId);
    expect(intakeLayout(definition, migrated).objects[0]).toMatchObject({ fmFieldName: ' Full Name ' });
    expect(() => migrateIntakeSource(definition, { ...layout, schemaVersion: 0, id: 'another' })).toThrow('different');
    expect(() => migrateIntakeSource(definition, { ...layout, schemaVersion: 99 })).toThrow('newer');
  });
  it.each([{ kind: 'calculation' }, { result: 'summary' }, { result: 'container' }, { kind: 'global' }, { global: true }, { metadata: { type: 'calculation' } }, { metadata: { type: 'global' } }, { metadata: { global: true } }])('does not erase legacy readonly/global hints %j', (hint) => {
    const { definition, layout } = eventRegistrationExample();
    const source = { ...layout, schemaVersion: 0, objects: layout.objects.map((object, index) => index ? object : { ...object, ...hint }) };
    expect(() => intakeLayout(definition, migrateIntakeSource(definition, source))).toThrow('writable');
  });

  it('keeps current sources intact, handles missing legacy ids and rejects unmapped legacy shapes', () => {
    const { definition, layout } = eventRegistrationExample();
    expect(migrateIntakeSource(definition, layout)).toEqual(layout);
    const withoutId: Record<string, unknown> = { ...layout };
    delete withoutId.id;
    const migrated = migrateIntakeSource(definition, { ...withoutId, schemaVersion: 0, objects: [null, [], 7, { type: 'text', text: 'Instructions' }, ...layout.objects] });
    expect(migrated.id).toBe(definition.layoutId);
    expect(intakeLayout(definition, migrated).objects).toHaveLength(definition.fields.length);
    expect(() => intakeLayout(definition, migrateIntakeSource(definition, null))).toThrow('writable');
  });
  it('keeps a readonly hint when legacy data repeats a field with later normal entries', () => {
    const { definition, layout } = eventRegistrationExample();
    const first = layout.objects[0];
    const source = { ...layout, schemaVersion: 0, objects: [{ ...first, kind: 'calculation' }, ...layout.objects] };
    expect(() => intakeLayout(definition, migrateIntakeSource(definition, source))).toThrow('writable');
  });
  it('has exact stable mappings and validates only invented sample values', () => {
    const sample = eventRegistrationExample();
    expect(sample.layout.fmLayoutName).toBe(' Registrations ');
    expect(sample.definition.fields[0].fmFieldName).toBe(' Full Name ');
    expect(validateIntakeSubmission(sample.definition, { name: 'Sample', email: 'sample@example.test', session: 'Morning' }).valid).toBe(true);
    expect(eventRegistrationExample()).toEqual(sample);
  });
  it('accepts legacy definitions and refuses CSS, URLs, credentials or unknown branding options', () => {
    const { definition } = eventRegistrationExample();
    expect(intakeDefinitionSchema.safeParse({ ...definition, branding: undefined }).success).toBe(true);
    expect(intakeDefinitionSchema.parse({ ...definition, branding: {} }).branding).toEqual({ organizationName: '', accentColor: '#215EA6' });
    for (const branding of [{ accentColor: 'url(https://example.test)' }, { accentColor: '#000;display:none' }, { logoUrl: 'https://example.test' }, { password: 'synthetic' }]) {
      expect(intakeDefinitionSchema.safeParse({ ...definition, branding }).success).toBe(false);
    }
  });
});

describe('the starter catalogue the first-run wizard offers', () => {
  it('offers the web activities a FileMaker solution is asked for most', () => {
    expect(intakeStarters.map((starter) => starter.id)).toEqual(['event-registration', 'feedback-request', 'service-inquiry', 'appointment-request', 'application', 'contact-form', 'support-ticket', 'membership-signup', 'suggestion-box', 'rsvp', 'project-status-tracker', 'people-directory', 'customer-portal', 'signed-form']);
    expect(intakeStarters.map((starter) => starter.label)).toEqual(['Event Registration', 'Feedback or Request Form', 'Service Inquiry', 'Appointment Request', 'Application', 'Contact Form', 'Support Ticket', 'Membership Sign-up', 'Suggestion Box', 'RSVP', 'Project Tracker', 'Directory', 'Customer Portal', 'Signed Form']);
    expect(intakeStarters.every((starter) => starter.description.length > 0)).toBe(true);
  });
  it('gives public record pages invented records that fit the form, and none to a mapped form', () => {
    for (const { example } of intakeStarters) {
      const { definition } = example();
      const records = starterSampleRecords(definition);
      expect(records.length > 0).toBe(definition.views !== undefined);
      expect(starterSampleRecords({ ...definition, layoutId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd' })).toEqual([]);
      for (const record of records) {
        for (const view of [definition.views!.list!, definition.views!.detail!]) for (const id of view.fields) {
          const field = definition.fields.find((item) => item.id === id)!;
          const value = record.values[field.fmFieldName];
          expect(value, `${definition.id} ${id}`).toBeTruthy();
          if (field.options) expect(field.options).toContain(value);
        }
      }
    }
  });
  it('keeps private answers of the public templates off their public pages', () => {
    const shown = (id: string) => { const { views } = starterById(id)!.example().definition; return new Set([...views!.list!.fields, ...views!.detail!.fields]); };
    for (const id of ['owner', 'budget', 'notes']) expect(shown('project-status-tracker').has(id)).toBe(false);
    expect(shown('people-directory').has('email')).toBe(false);
  });
  it('lets a customer see their own invented requests, and nobody else\'s', () => {
    const { definition } = starterById('customer-portal')!.example();
    expect(definition.views).toMatchObject({ customerEmailFieldId: 'email', list: { access: 'customer' }, detail: { access: 'customer' } });
    const owners = starterSampleRecords(definition).map((record) => record.values['Email Address']);
    expect(owners).toEqual(['avery@example.com', 'avery@example.com', 'blake@example.com']);
  });
  it('resolves a starter by identifier and refuses an unknown one', () => {
    expect(starterById('feedback-request')?.label).toBe('Feedback or Request Form');
    expect(starterById('event-registration')?.label).toBe('Event Registration');
    expect(starterById('service-inquiry')?.label).toBe('Service Inquiry');
    expect(starterById('appointment-request')?.label).toBe('Appointment Request');
    expect(starterById('application')?.label).toBe('Application');
    expect(starterById('other')).toBeUndefined();
    expect(starterById('')).toBeUndefined();
  });
  it('gives every starter its own copy for a form built from its fields', () => {
    expect(intakeStarters.map((starter) => starter.copy.title)).toEqual(['Event registration', 'Feedback or request form', 'Service inquiry', 'Appointment request', 'Application', 'Contact us', 'Support ticket', 'Membership sign-up', 'Suggestion box', 'RSVP', 'Project tracker', 'Directory', 'My requests', 'Sign and send']);
    expect(intakeStarters.map((starter) => starter.copy.submitLabel)).toEqual(['Register', 'Send', 'Send inquiry', 'Request appointment', 'Submit application', 'Send message', 'Open ticket', 'Join', 'Send suggestion', 'Send reply', 'Add project', 'Add entry', 'New request', 'Sign and send']);
    expect(intakeStarters.every((starter) => starter.copy.description.length > 0 && starter.copy.successMessage.length > 0)).toBe(true);
    expect(new Set(intakeStarters.map((starter) => starter.copy.title)).size).toBe(intakeStarters.length);
  });
  it('gives every starter a layout its own form can be saved with', () => {
    for (const starter of intakeStarters) {
      const { definition, layout } = starter.example();
      expect(intakeLayout(definition, layout).objects, starter.id).toHaveLength(definition.fields.length);
    }
  });
  it('gives every starter its own identifier, layout and exact field names', () => {
    const ids = new Set<string>();
    for (const starter of intakeStarters) {
      const { definition, layout } = starter.example();
      expect(definition.id).toBe(starter.id);
      expect(definition.environmentId).toBe('sample');
      expect(definition.id).toMatch(/^[a-z][a-z0-9_-]{0,63}$/);
      expect(ids.has(definition.id)).toBe(false);ids.add(definition.id);
      expect(layout.id).toBe(definition.layoutId);
      expect(layout.objects).toHaveLength(definition.fields.length);
      for (const object of layout.objects) {
        if (object.type !== 'field') continue;
        expect(object.fmFieldName.trim().length).toBeGreaterThan(0);
      }
    }
  });
  it('builds a feedback form that validates only invented sample values', () => {
    const sample = feedbackRequestExample();
    expect(sample.definition.title).toBe('Feedback or request form');
    expect(sample.definition.fields.map((field) => field.fmFieldName)).toEqual([' Full Name ', 'Email Address', 'Topic', 'Message']);
    expect(sample.layout.fmLayoutName).toBe(' Feedback ');
    expect(validateIntakeSubmission(sample.definition, { name: 'Sample', email: 'sample@example.test', topic: 'General question', message: 'Invented' }).valid).toBe(true);
    expect(validateIntakeSubmission(sample.definition, { name: 'Sample', email: 'sample@example.test', topic: 'General question' }).valid).toBe(false);
    expect(feedbackRequestExample()).toEqual(sample);
  });
  it('builds an appointment request that asks for a real date on or after the UTC calendar day', () => {
    const sample = appointmentRequestExample();
    expect(sample.definition.fields.map((field) => field.fmFieldName)).toEqual([' Full Name ', 'Email Address', 'Preferred Date', 'Preferred Time', 'Reason']);
    expect(sample.definition.fields.find((field) => field.id === 'date')?.kind).toBe('date');
    expect(sample.layout.fmLayoutName).toBe(' Appointments ');
    const values = { name: 'Sample', email: 'sample@example.test', time: 'Morning', reason: 'Invented' };
    const beforeMidnight = new Date('2026-12-31T23:59:59.999Z');
    const midnight = new Date('2027-01-01T00:00:00.000Z');
    const yesterday = { ...values, date: '2026-12-31' };
    expect(validateIntakeSubmission(sample.definition, yesterday, beforeMidnight).valid).toBe(true);
    expect(validateIntakeSubmission(sample.definition, yesterday, midnight)).toMatchObject({
      valid: false, errors: [{ fieldId: 'date', code: 'value', message: 'Choose today or a later date (UTC).' }]
    });
    for (const date of ['2027-01-01', '2027-01-02']) {
      expect(validateIntakeSubmission(sample.definition, { ...values, date }, midnight).valid).toBe(true);
    }
    for (const date of ['2027-02-29', 'next Tuesday', '2027-1-01']) {
      expect(validateIntakeSubmission(sample.definition, { ...values, date }, midnight).valid).toBe(false);
    }
    expect(validateIntakePage(sample.definition, yesterday, intakePages(sample.definition)[0].id, midnight).valid).toBe(false);
    const saved = { ...sample.definition, fields: sample.definition.fields.map((field) => ({ ...field, validation: undefined })) };
    expect(validateIntakeSubmission(saved, yesterday, midnight).valid).toBe(true);
    expect(appointmentRequestExample()).toEqual(sample);
  });
  it('builds a service inquiry and an application with their own fields', () => {
    const inquiry = serviceInquiryExample();
    expect(inquiry.definition.fields.map((field) => field.fmFieldName)).toEqual([' Full Name ', 'Email Address', 'Service Needed', 'Message']);
    expect(inquiry.layout.fmLayoutName).toBe(' Inquiries ');
    expect(validateIntakeSubmission(inquiry.definition, { name: 'Sample', email: 'sample@example.test', service: 'Advice', message: 'Invented' }).valid).toBe(true);
    const application = applicationExample();
    expect(application.definition.fields.map((field) => field.fmFieldName)).toEqual([' Full Name ', 'Email Address', 'Role or Program', 'About You']);
    expect(application.layout.fmLayoutName).toBe(' Applications ');
    expect(validateIntakeSubmission(application.definition, { name: 'Sample', email: 'sample@example.test', role: 'Support', about: 'Invented' }).valid).toBe(true);
    expect(serviceInquiryExample()).toEqual(inquiry);
    expect(applicationExample()).toEqual(application);
  });
  it('gives every starter its own layout, FileMaker layout name and label, and builds the same thing twice', () => {
    const examples = intakeStarters.map((starter) => starter.example());
    expect(new Set(examples.map((example) => example.definition.layoutId)).size).toBe(intakeStarters.length);
    expect(new Set(intakeStarters.map((starter) => starter.label)).size).toBe(intakeStarters.length);
    for (const [index, starter] of intakeStarters.entries()) {
      expect(starter.example()).toEqual(examples[index]);
      // A starter round-trips through the schema it will be saved and reopened with.
      expect(intakeDefinitionSchema.parse(JSON.parse(JSON.stringify(examples[index]!.definition)))).toEqual(examples[index]!.definition);
      expect(examples[index]!.definition.schemaVersion).toBe(INTAKE_SCHEMA_VERSION);
    }
  });
  it('builds the shortest form: a contact form of three fields', () => {
    const sample = contactFormExample();
    expect(sample.definition.fields.map((field) => field.fmFieldName)).toEqual(['Full Name', 'Email Address', 'Message']);
    expect(sample.layout.fmLayoutName).toBe('Contacts');
    expect(validateIntakeSubmission(sample.definition, { name: 'Sample', email: 'sample@example.test', message: 'Invented' }).valid).toBe(true);
    expect(validateIntakeSubmission(sample.definition, { name: 'Sample', email: 'not an address', message: 'Invented' }).valid).toBe(false);
  });
  it('builds a support ticket that asks for the order number only when the problem is about an order', () => {
    const { definition } = supportTicketExample();
    const base = { name: 'Sample', email: 'sample@example.test', priority: 'Normal', details: 'Invented' };
    expect(definition.fields.filter((field) => field.display === 'radio').map((field) => field.id)).toEqual(['category', 'priority']);
    expect(hiddenFieldIds(definition, { ...base, category: 'My account' })).toEqual(new Set(['order']));
    expect(hiddenFieldIds(definition, { ...base, category: 'An order' })).toEqual(new Set());
    expect(validateIntakeSubmission(definition, { ...base, category: 'My account' }).valid).toBe(true);
    expect(validateIntakeSubmission(definition, { ...base, category: 'An order' }).valid).toBe(false);
    expect(validateIntakeSubmission(definition, { ...base, category: 'An order', order: 'A-1001' }).valid).toBe(true);
    expect(validateIntakeSubmission(definition, { ...base, category: 'Billing' }).valid).toBe(false);
  });
  it('builds a membership sign-up in two steps, with checkboxes for several answers', () => {
    const { definition, layout } = membershipSignupExample();
    expect(intakePages(definition).map((page) => [page.title, page.fields.map((field) => field.id)])).toEqual([
      ['About you', ['name', 'email', 'phone']], ['Your membership', ['plan', 'interests', 'start']]]);
    expect(layout.objects).toHaveLength(6);
    const first = { name: 'Sample', email: 'sample@example.test' };
    // The first step moves on without the second step's answers, and holds until its own are given.
    expect(validateIntakePage(definition, first, 'about').valid).toBe(true);
    expect(validateIntakePage(definition, { name: 'Sample' }, 'about').valid).toBe(false);
    expect(validateIntakePage(definition, first, 'membership').valid).toBe(false);
    // The start date answers a today-or-later rule, so the check runs against a fixed UTC day.
    const joinDay = new Date('2027-01-04T00:00:00.000Z');
    const whole = { ...first, plan: 'Family', interests: 'Events\rVolunteering', start: '2027-01-04' };
    const checked = validateIntakeSubmission(definition, whole, joinDay);
    expect(checked.valid).toBe(true);
    if (checked.valid) expect(checked.fieldData.Interests).toBe('Events\rVolunteering');
    expect(validateIntakeSubmission(definition, { ...whole, interests: 'Events\rSailing' }, joinDay).valid).toBe(false);
    expect(validateIntakeSubmission(definition, { ...first, plan: 'Family', start: '2027-01-04' }, joinDay).valid).toBe(true);
  });
  it('builds a suggestion box whose public pages never show who sent the idea', () => {
    const { definition } = suggestionBoxExample();
    expect(definition.views?.list).toMatchObject({ fields: ['idea', 'area'], access: 'public', filter: [] });
    expect(definition.views?.detail).toMatchObject({ fields: ['idea', 'area', 'details'], access: 'public', filter: [] });
    for (const view of [definition.views!.list!, definition.views!.detail!]) {
      expect(view.fields).not.toContain('name');
      expect(view.fields).not.toContain('email');
    }
    expect(validateIntakeSubmission(definition, { idea: 'Invented', area: 'Website' }).valid).toBe(true);
    expect(validateIntakeSubmission(definition, { area: 'Website' }).valid).toBe(false);
  });
  it('builds an RSVP that asks about guests only when the visitor is coming', () => {
    const { definition } = rsvpExample();
    const base = { name: 'Sample', email: 'sample@example.test' };
    expect(hiddenFieldIds(definition, { ...base, attending: 'No' })).toEqual(new Set(['guests', 'dietary']));
    expect(hiddenFieldIds(definition, { ...base, attending: 'Yes' })).toEqual(new Set());
    expect(validateIntakeSubmission(definition, { ...base, attending: 'No' }).valid).toBe(true);
    expect(validateIntakeSubmission(definition, { ...base, attending: 'Yes' }).valid).toBe(true);
    const checked = validateIntakeSubmission(definition, { ...base, attending: 'Yes', guests: '2', dietary: 'Invented' });
    expect(checked.valid).toBe(true);
    expect(validateIntakeSubmission(definition, { ...base, attending: 'Yes', guests: 'two' }).valid).toBe(false);
    expect(validateIntakeSubmission(definition, { ...base, attending: 'Maybe' }).valid).toBe(false);
  });

  it('accepts only whole, non-negative RSVP counts within the starter’s two-digit limit', () => {
    const { definition } = rsvpExample();
    const reply = { name: 'Sample', email: 'sample@example.test', attending: 'Yes' };
    for (const [guests, stored] of [['', ''], ['0', 0], ['7', 7], ['99', 99]]) {
      expect(validateIntakeSubmission(definition, { ...reply, guests })).toMatchObject({
        valid: true, fieldData: { Guests: stored }
      });
    }
    for (const guests of ['-1', '.5']) {
      expect(validateIntakeSubmission(definition, { ...reply, guests })).toMatchObject({
        valid: false, errors: [{ fieldId: 'guests', code: 'value' }]
      });
    }
    expect(validateIntakeSubmission(definition, { ...reply, guests: '100' })).toMatchObject({
      valid: false, errors: [{ fieldId: 'guests', code: 'length' }]
    });
  });
});
