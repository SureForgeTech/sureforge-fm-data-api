import { createBlankLayout, layoutDefinitionSchema } from './layout-schema';
import { INTAKE_SCHEMA_VERSION, intakeDefinitionSchema, intakeLayout } from './intake';

/** A starter a user can pick in the first-run wizard: an identifier, a label and a synthetic example. */
export interface IntakeStarter {
  /** The identifier the saved app, its file name and its preview route all use. */
  id: string;
  label: string;
  description: string;
  /**
   * The copy a form built from this starter's FileMaker fields carries. The synthetic
   * example keeps its own demo copy, as the event registration starter always has.
   */
  copy: { title: string; description: string; submitLabel: string; successMessage: string };
  example: () => { definition: ReturnType<typeof intakeDefinitionSchema.parse>; layout: ReturnType<typeof layoutDefinitionSchema.parse> };
}

function starterLayout(
  definition: { layoutId: string; fields: Array<{ label: string; fmFieldName: string }> },
  layoutName: string,
  fmLayoutName: string
) {
  const blank = createBlankLayout(layoutName);
  return layoutDefinitionSchema.parse({ ...blank, id: definition.layoutId,
    fmLayoutName, canvas: { ...blank.canvas, width: 640 },
    objects: definition.fields.map((field, index) => ({ type: 'field',
      id: `b1111111-1111-4111-8111-${String(index).padStart(12, '0')}`, name: field.label,
      fmFieldName: field.fmFieldName, x: 24, y: 24 + index * 80, width: 560, height: 34,
      kind: 'normal', label: field.label
    })) });
}

/** Entirely synthetic: no saved profile, server address or customer data is used. */
export function eventRegistrationExample() {
  const definition = intakeDefinitionSchema.parse({
    schemaVersion: 1, id: 'event-registration', environmentId: 'sample',
    layoutId: 'a1111111-1111-4111-8111-111111111111',
    title: 'FileMaker builder workshop',
    branding: { organizationName: 'Your organization', accentColor: '#215EA6' },
    description: 'Try a registration form with sample data. This private preview does not contact a FileMaker server.',
    submitLabel: 'Register with sample data',
    successMessage: 'Sample registration accepted. No FileMaker record was created.',
    fields: [
      { id: 'name', fmFieldName: ' Full Name ', label: 'Your name', kind: 'text', required: true, maxLength: 120 },
      { id: 'email', fmFieldName: 'Email Address', label: 'Email address', kind: 'email', required: true, maxLength: 254 },
      { id: 'session', fmFieldName: 'Session', label: 'Workshop session', kind: 'select', required: true, options: ['Morning', 'Afternoon'], maxLength: 20 },
      { id: 'notes', fmFieldName: 'Notes', label: 'Anything we should know?', kind: 'textarea', helpText: 'Use invented information in this sample.', maxLength: 1000 }
    ]
  });
  const layout = starterLayout(definition, 'Registration', ' Registrations ');
  return { definition, layout: intakeLayout(definition, layout) };
}

/** Entirely synthetic: no saved profile, server address or customer data is used. */
export function feedbackRequestExample() {
  const definition = intakeDefinitionSchema.parse({
    schemaVersion: 1, id: 'feedback-request', environmentId: 'sample',
    layoutId: 'a2222222-2222-4222-8222-222222222222',
    title: 'Feedback or request form',
    branding: { organizationName: 'Your organization', accentColor: '#215EA6' },
    description: 'Try a feedback or request form with sample data. This private preview does not contact a FileMaker server.',
    submitLabel: 'Send with sample data',
    successMessage: 'Sample feedback accepted. No FileMaker record was created.',
    fields: [
      { id: 'name', fmFieldName: ' Full Name ', label: 'Your name', kind: 'text', required: true, maxLength: 120 },
      { id: 'email', fmFieldName: 'Email Address', label: 'Email address', kind: 'email', required: true, maxLength: 254 },
      { id: 'topic', fmFieldName: 'Topic', label: 'What is this about?', kind: 'select', required: true, options: ['General question', 'Request a call back', 'Report a problem'], maxLength: 40 },
      { id: 'message', fmFieldName: 'Message', label: 'Your message', kind: 'textarea', required: true, helpText: 'Use invented information in this sample.', maxLength: 2000 }
    ]
  });
  const layout = starterLayout(definition, 'Feedback', ' Feedback ');
  return { definition, layout: intakeLayout(definition, layout) };
}

/** Entirely synthetic: no saved profile, server address or customer data is used. */
export function serviceInquiryExample() {
  const definition = intakeDefinitionSchema.parse({
    schemaVersion: 1, id: 'service-inquiry', environmentId: 'sample',
    layoutId: 'a3333333-3333-4333-8333-333333333333',
    title: 'Service inquiry',
    branding: { organizationName: 'Your organization', accentColor: '#215EA6' },
    description: 'Try a service inquiry form with sample data. This private preview does not contact a FileMaker server.',
    submitLabel: 'Send inquiry with sample data',
    successMessage: 'Sample inquiry accepted. No FileMaker record was created.',
    fields: [
      { id: 'name', fmFieldName: ' Full Name ', label: 'Your name', kind: 'text', required: true, maxLength: 120 },
      { id: 'email', fmFieldName: 'Email Address', label: 'Email address', kind: 'email', required: true, maxLength: 254 },
      { id: 'service', fmFieldName: 'Service Needed', label: 'What do you need?', kind: 'select', required: true, options: ['Advice', 'A quote', 'On-site work'], maxLength: 40 },
      { id: 'message', fmFieldName: 'Message', label: 'Tell us what you need', kind: 'textarea', required: true, helpText: 'Use invented information in this sample.', maxLength: 2000 }
    ]
  });
  const layout = starterLayout(definition, 'Inquiry', ' Inquiries ');
  return { definition, layout: intakeLayout(definition, layout) };
}

/** Entirely synthetic: no saved profile, server address or customer data is used. */
export function appointmentRequestExample() {
  const definition = intakeDefinitionSchema.parse({
    schemaVersion: INTAKE_SCHEMA_VERSION, id: 'appointment-request', environmentId: 'sample',
    layoutId: 'a4444444-4444-4444-8444-444444444444',
    title: 'Appointment request',
    branding: { organizationName: 'Your organization', accentColor: '#215EA6' },
    description: 'Try an appointment request form with sample data. This private preview does not contact a FileMaker server.',
    submitLabel: 'Request with sample data',
    successMessage: 'Sample appointment request accepted. No FileMaker record was created.',
    fields: [
      { id: 'name', fmFieldName: ' Full Name ', label: 'Your name', kind: 'text', required: true, maxLength: 120 },
      { id: 'email', fmFieldName: 'Email Address', label: 'Email address', kind: 'email', required: true, maxLength: 254 },
      { id: 'date', fmFieldName: 'Preferred Date', label: 'Which day?', kind: 'date', required: true, maxLength: 10, validation: 'today-or-later', helpText: 'Choose today or a later date (UTC).' },
      { id: 'time', fmFieldName: 'Preferred Time', label: 'What time of day?', kind: 'select', required: true, options: ['Morning', 'Afternoon', 'Evening'], maxLength: 20 },
      { id: 'reason', fmFieldName: 'Reason', label: 'What is it about?', kind: 'textarea', required: false, maxLength: 1000 }
    ]
  });
  const layout = starterLayout(definition, 'Appointment', ' Appointments ');
  return { definition, layout: intakeLayout(definition, layout) };
}

/** Entirely synthetic: no saved profile, server address or customer data is used. */
export function applicationExample() {
  const definition = intakeDefinitionSchema.parse({
    schemaVersion: 1, id: 'application', environmentId: 'sample',
    layoutId: 'a5555555-5555-4555-8555-555555555555',
    title: 'Application',
    branding: { organizationName: 'Your organization', accentColor: '#215EA6' },
    description: 'Try an application form with sample data. This private preview does not contact a FileMaker server.',
    submitLabel: 'Submit with sample data',
    successMessage: 'Sample application accepted. No FileMaker record was created.',
    fields: [
      { id: 'name', fmFieldName: ' Full Name ', label: 'Your name', kind: 'text', required: true, maxLength: 120 },
      { id: 'email', fmFieldName: 'Email Address', label: 'Email address', kind: 'email', required: true, maxLength: 254 },
      { id: 'role', fmFieldName: 'Role or Program', label: 'What are you applying for?', kind: 'text', required: true, maxLength: 120 },
      { id: 'about', fmFieldName: 'About You', label: 'Why are you a good fit?', kind: 'textarea', required: true, helpText: 'Use invented information in this sample.', maxLength: 2000 }
    ]
  });
  const layout = starterLayout(definition, 'Application', ' Applications ');
  return { definition, layout: intakeLayout(definition, layout) };
}

const SAMPLE_BRANDING = { organizationName: 'Your organization', accentColor: '#215EA6' };

/** Entirely synthetic: no saved profile, server address or customer data is used. The shortest form there is. */
export function contactFormExample() {
  const definition = intakeDefinitionSchema.parse({
    schemaVersion: INTAKE_SCHEMA_VERSION, id: 'contact-form', environmentId: 'sample',
    layoutId: 'a6666666-6666-4666-8666-666666666666',
    title: 'Contact us',
    branding: SAMPLE_BRANDING,
    description: 'Try a contact form with sample data. This private preview does not contact a FileMaker server.',
    submitLabel: 'Send with sample data',
    successMessage: 'Sample message accepted. No FileMaker record was created.',
    fields: [
      { id: 'name', fmFieldName: 'Full Name', label: 'Your name', kind: 'text', required: true, maxLength: 120 },
      { id: 'email', fmFieldName: 'Email Address', label: 'Email address', kind: 'email', required: true, maxLength: 254 },
      { id: 'message', fmFieldName: 'Message', label: 'How can we help?', kind: 'textarea', required: true, helpText: 'Use invented information in this sample.', maxLength: 2000 }
    ]
  });
  const layout = starterLayout(definition, 'Contact', 'Contacts');
  return { definition, layout: intakeLayout(definition, layout) };
}

/** Entirely synthetic. Shows radio buttons and a question that appears only when an answer calls for it. */
export function supportTicketExample() {
  const definition = intakeDefinitionSchema.parse({
    schemaVersion: INTAKE_SCHEMA_VERSION, id: 'support-ticket', environmentId: 'sample',
    layoutId: 'a7777777-7777-4777-8777-777777777777',
    title: 'Support ticket',
    branding: SAMPLE_BRANDING,
    description: 'Try a support ticket form with sample data. This private preview does not contact a FileMaker server.',
    submitLabel: 'Open ticket with sample data',
    successMessage: 'Sample ticket accepted. No FileMaker record was created.',
    fields: [
      { id: 'name', fmFieldName: 'Full Name', label: 'Your name', kind: 'text', required: true, maxLength: 120 },
      { id: 'email', fmFieldName: 'Email Address', label: 'Email address', kind: 'email', required: true, maxLength: 254 },
      { id: 'category', fmFieldName: 'Category', label: 'What is the problem about?', kind: 'select', display: 'radio', required: true, options: ['An order', 'My account', 'Something else'], maxLength: 40 },
      { id: 'order', fmFieldName: 'Order Number', label: 'Order number', kind: 'text', required: true, maxLength: 40, helpText: 'Asked only when the problem is about an order.', showWhen: { fieldId: 'category', equals: 'An order' } },
      { id: 'priority', fmFieldName: 'Priority', label: 'How urgent is it?', kind: 'select', display: 'radio', required: true, options: ['Low', 'Normal', 'Urgent'], maxLength: 20 },
      { id: 'details', fmFieldName: 'Details', label: 'What happened?', kind: 'textarea', required: true, helpText: 'Use invented information in this sample.', maxLength: 2000 }
    ]
  });
  const layout = starterLayout(definition, 'Ticket', 'Tickets');
  return { definition, layout: intakeLayout(definition, layout) };
}

/** Entirely synthetic. Shows a form in steps, with checkboxes for several answers. */
export function membershipSignupExample() {
  const definition = intakeDefinitionSchema.parse({
    schemaVersion: INTAKE_SCHEMA_VERSION, id: 'membership-signup', environmentId: 'sample',
    layoutId: 'a8888888-8888-4888-8888-888888888888',
    title: 'Membership sign-up',
    branding: SAMPLE_BRANDING,
    description: 'Try a sign-up form in two steps with sample data. This private preview does not contact a FileMaker server.',
    submitLabel: 'Join with sample data',
    successMessage: 'Sample membership accepted. No FileMaker record was created.',
    pages: [
      { id: 'about', title: 'About you' },
      { id: 'membership', title: 'Your membership' }
    ],
    fields: [
      { id: 'name', fmFieldName: 'Full Name', label: 'Your name', kind: 'text', required: true, maxLength: 120, pageId: 'about' },
      { id: 'email', fmFieldName: 'Email Address', label: 'Email address', kind: 'email', required: true, maxLength: 254, pageId: 'about' },
      { id: 'phone', fmFieldName: 'Phone', label: 'Phone number', kind: 'text', maxLength: 40, pageId: 'about' },
      { id: 'plan', fmFieldName: 'Plan', label: 'Which membership?', kind: 'select', display: 'radio', required: true, options: ['Individual', 'Family', 'Student'], maxLength: 20, pageId: 'membership' },
      { id: 'interests', fmFieldName: 'Interests', label: 'What are you interested in?', kind: 'select', display: 'checkbox', options: ['Events', 'Newsletter', 'Volunteering'], helpText: 'Choose as many as you like.', maxLength: 200, pageId: 'membership' },
      { id: 'start', fmFieldName: 'Start Date', label: 'When would you like to start?', kind: 'date', required: true, maxLength: 10, validation: 'today-or-later', helpText: 'Choose today or a later date (UTC).', pageId: 'membership' }
    ]
  });
  const layout = starterLayout(definition, 'Membership', 'Members');
  return { definition, layout: intakeLayout(definition, layout) };
}

/**
 * Entirely synthetic. Shows record pages: a public list and a detail page over the fields the
 * developer allows. The name and email are collected but never shown on either page.
 */
export function suggestionBoxExample() {
  const definition = intakeDefinitionSchema.parse({
    schemaVersion: INTAKE_SCHEMA_VERSION, id: 'suggestion-box', environmentId: 'sample',
    layoutId: 'a9999999-9999-4999-8999-999999999999',
    title: 'Suggestion box',
    branding: SAMPLE_BRANDING,
    description: 'Try a suggestion form with a public list of what was sent, using sample data. This private preview does not contact a FileMaker server.',
    submitLabel: 'Suggest with sample data',
    successMessage: 'Sample suggestion accepted. No FileMaker record was created.',
    fields: [
      { id: 'idea', fmFieldName: 'Idea', label: 'Your idea in one line', kind: 'text', required: true, helpText: 'Shown publicly.', maxLength: 160 },
      { id: 'area', fmFieldName: 'Area', label: 'What is it about?', kind: 'select', required: true, helpText: 'Shown publicly.', options: ['Products', 'Service', 'Website', 'Something else'], maxLength: 40 },
      { id: 'details', fmFieldName: 'Details', label: 'Tell us more', kind: 'textarea', helpText: 'Shown publicly. Use invented information in this sample.', maxLength: 2000 },
      { id: 'name', fmFieldName: 'Full Name', label: 'Your name', kind: 'text', helpText: 'Optional. Never shown on the public pages.', maxLength: 120 },
      { id: 'email', fmFieldName: 'Email Address', label: 'Email address', kind: 'email', helpText: 'Optional. Never shown on the public pages.', maxLength: 254 }
    ],
    views: {
      list: { fields: ['idea', 'area'], access: 'public', pageSize: 20 },
      detail: { fields: ['idea', 'area', 'details'], access: 'public' }
    }
  });
  const layout = starterLayout(definition, 'Suggestion', 'Suggestions');
  return { definition, layout: intakeLayout(definition, layout) };
}

/** Entirely synthetic. Shows a number field and questions asked only of people who are coming. */
export function rsvpExample() {
  const definition = intakeDefinitionSchema.parse({
    schemaVersion: INTAKE_SCHEMA_VERSION, id: 'rsvp', environmentId: 'sample',
    layoutId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    title: 'RSVP',
    branding: SAMPLE_BRANDING,
    description: 'Try an invitation reply with sample data. This private preview does not contact a FileMaker server.',
    submitLabel: 'Reply with sample data',
    successMessage: 'Sample reply accepted. No FileMaker record was created.',
    fields: [
      { id: 'name', fmFieldName: 'Full Name', label: 'Your name', kind: 'text', required: true, maxLength: 120 },
      { id: 'email', fmFieldName: 'Email Address', label: 'Email address', kind: 'email', required: true, maxLength: 254 },
      { id: 'attending', fmFieldName: 'Attending', label: 'Will you be there?', kind: 'select', display: 'radio', required: true, options: ['Yes', 'No'], maxLength: 10 },
      { id: 'guests', fmFieldName: 'Guests', label: 'How many guests are you bringing?', kind: 'number', maxLength: 2, validation: 'nonnegative-integer', helpText: 'Enter a whole number from 0 to 99, or leave blank.', showWhen: { fieldId: 'attending', equals: 'Yes' } },
      { id: 'dietary', fmFieldName: 'Dietary Needs', label: 'Any dietary needs?', kind: 'textarea', maxLength: 500, showWhen: { fieldId: 'attending', equals: 'Yes' } }
    ]
  });
  const layout = starterLayout(definition, 'RSVP', 'Replies');
  return { definition, layout: intakeLayout(definition, layout) };
}

/** The starters the first-run wizard offers, in the order it offers them. */
export const intakeStarters: readonly IntakeStarter[] = [
  { id: 'event-registration', label: 'Event Registration', description: 'Collect names, email and session choices for an event',
    copy: { title: 'Event registration', description: 'Register for our event.', submitLabel: 'Register', successMessage: 'Sample registration accepted. No FileMaker record was created.' },
    example: eventRegistrationExample },
  { id: 'feedback-request', label: 'Feedback or Request Form', description: 'Collect a message, a topic and contact details',
    copy: { title: 'Feedback or request form', description: 'Send us feedback or a request.', submitLabel: 'Send', successMessage: 'Sample message accepted. No FileMaker record was created.' },
    example: feedbackRequestExample },
  { id: 'service-inquiry', label: 'Service Inquiry', description: 'Collect a request for a service, with contact details',
    copy: { title: 'Service inquiry', description: 'Tell us what you need.', submitLabel: 'Send inquiry', successMessage: 'Sample inquiry accepted. No FileMaker record was created.' },
    example: serviceInquiryExample },
  { id: 'appointment-request', label: 'Appointment Request', description: 'Collect a preferred date and time, with contact details',
    copy: { title: 'Appointment request', description: 'Ask for an appointment.', submitLabel: 'Request appointment', successMessage: 'Sample appointment request accepted. No FileMaker record was created.' },
    example: appointmentRequestExample },
  { id: 'application', label: 'Application', description: 'Collect an application, with contact details and a short statement',
    copy: { title: 'Application', description: 'Tell us why you are applying.', submitLabel: 'Submit application', successMessage: 'Sample application accepted. No FileMaker record was created.' },
    example: applicationExample },
  { id: 'contact-form', label: 'Contact Form', description: 'The shortest form: a name, an email address and a message',
    copy: { title: 'Contact us', description: 'Send us a message.', submitLabel: 'Send message', successMessage: 'Sample message accepted. No FileMaker record was created.' },
    example: contactFormExample },
  { id: 'support-ticket', label: 'Support Ticket', description: 'Collect a problem report, with a follow-up question that appears only when it applies',
    copy: { title: 'Support ticket', description: 'Tell us what went wrong.', submitLabel: 'Open ticket', successMessage: 'Sample ticket accepted. No FileMaker record was created.' },
    example: supportTicketExample },
  { id: 'membership-signup', label: 'Membership Sign-up', description: 'A form in two steps, with checkboxes for several answers',
    copy: { title: 'Membership sign-up', description: 'Join us.', submitLabel: 'Join', successMessage: 'Sample membership accepted. No FileMaker record was created.' },
    example: membershipSignupExample },
  { id: 'suggestion-box', label: 'Suggestion Box', description: 'Collect ideas and show them on a public list and detail page',
    copy: { title: 'Suggestion box', description: 'Share an idea.', submitLabel: 'Send suggestion', successMessage: 'Sample suggestion accepted. No FileMaker record was created.' },
    example: suggestionBoxExample },
  { id: 'rsvp', label: 'RSVP', description: 'Collect replies to an invitation, with guest questions only for people who are coming',
    copy: { title: 'RSVP', description: 'Let us know if you can come.', submitLabel: 'Send reply', successMessage: 'Sample reply accepted. No FileMaker record was created.' },
    example: rsvpExample }
];

/** The starter with this identifier, or undefined when the identifier names no starter. */
export function starterById(id: string): IntakeStarter | undefined {
  return intakeStarters.find((starter) => starter.id === id);
}

// Both saved samples and mapped forms use the sample environment for private previews.
let catalogueLayoutIds: Set<string> | undefined;

export function isCatalogueIntakeLayout(layoutId: string): boolean {
  catalogueLayoutIds ??= new Set(intakeStarters.map((starter) => starter.example().layout.id.toLowerCase()));
  return catalogueLayoutIds.has(layoutId.toLowerCase());
}
