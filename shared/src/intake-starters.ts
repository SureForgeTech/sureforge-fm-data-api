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
  definition: { layoutId: string; fields: Array<{ label: string; fmFieldName: string; kind: string }> },
  layoutName: string,
  fmLayoutName: string
) {
  const blank = createBlankLayout(layoutName);
  return layoutDefinitionSchema.parse({ ...blank, id: definition.layoutId,
    fmLayoutName, canvas: { ...blank.canvas, width: 640 },
    objects: definition.fields.map((field, index) => ({ type: 'field',
      id: `b1111111-1111-4111-8111-${String(index).padStart(12, '0')}`, name: field.label,
      fmFieldName: field.fmFieldName, x: 24, y: 24 + index * 80, width: 560, height: 34,
      kind: field.kind === 'file' ? 'container' : 'normal', label: field.label
    })) });
}

function sampleBranding(accentColor: string): { organizationName: string; accentColor: string } {
  return { organizationName: 'Your organization', accentColor };
}

/** Entirely synthetic: no saved profile, server address or customer data is used. */
export function eventRegistrationExample() {
  const definition = intakeDefinitionSchema.parse({
    schemaVersion: 1, id: 'event-registration', environmentId: 'sample',
    layoutId: 'a1111111-1111-4111-8111-111111111111',
    title: 'FileMaker builder workshop',
    branding: sampleBranding('#B4532A'),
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
    branding: sampleBranding('#215EA6'),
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
    branding: sampleBranding('#0F6E78'),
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
    branding: sampleBranding('#2B6CB0'),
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
    branding: sampleBranding('#4A3F8F'),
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

/** Entirely synthetic: no saved profile, server address or customer data is used. The shortest form there is. */
export function contactFormExample() {
  const definition = intakeDefinitionSchema.parse({
    schemaVersion: INTAKE_SCHEMA_VERSION, id: 'contact-form', environmentId: 'sample',
    layoutId: 'a6666666-6666-4666-8666-666666666666',
    title: 'Contact us',
    branding: sampleBranding('#3D5A80'),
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
    branding: sampleBranding('#A8323E'),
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
    branding: sampleBranding('#1F6F4A'),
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
    branding: sampleBranding('#8A6100'),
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
    branding: sampleBranding('#9B2C5E'),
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

/**
 * Entirely synthetic. Shows projects with dates and money: a public status page, and a staff
 * timeline and budget dashboard. Only the project, status and dates are ever public.
 */
export function projectTrackerExample() {
  const definition = intakeDefinitionSchema.parse({
    schemaVersion: INTAKE_SCHEMA_VERSION, id: 'project-status-tracker', environmentId: 'sample',
    layoutId: 'abababab-abab-4bab-8bab-abababababab',
    title: 'Project tracker',
    branding: sampleBranding('#30507A'),
    description: 'Try a project tracker with sample data. This private preview does not contact a FileMaker server.',
    submitLabel: 'Add project with sample data',
    successMessage: 'Sample project accepted. No FileMaker record was created.',
    fields: [
      { id: 'project', fmFieldName: 'Project Name', label: 'Project name', kind: 'text', required: true, helpText: 'Shown publicly.', maxLength: 160 },
      { id: 'status', fmFieldName: 'Status', label: 'Where does it stand?', kind: 'select', display: 'radio', required: true, helpText: 'Shown publicly.', options: ['Planned', 'In progress', 'On hold', 'Done'], maxLength: 40 },
      { id: 'start', fmFieldName: 'Start Date', label: 'Start date', kind: 'date', required: true, helpText: 'Shown publicly.', maxLength: 10 },
      { id: 'due', fmFieldName: 'Due Date', label: 'Due date', kind: 'date', required: true, helpText: 'Shown publicly.', maxLength: 10 },
      { id: 'owner', fmFieldName: 'Owner', label: 'Who is responsible?', kind: 'text', maxLength: 120 },
      { id: 'budget', fmFieldName: 'Budget', label: 'Budget', kind: 'number', maxLength: 20 },
      { id: 'notes', fmFieldName: 'Notes', label: 'Notes', kind: 'textarea', maxLength: 2000 }
    ],
    views: {
      list: { fields: ['project', 'status', 'due'], access: 'public', pageSize: 20 },
      detail: { fields: ['project', 'status', 'start', 'due'], access: 'public' }
    },
    staffDashboard: { sumFieldId: 'budget', groupFieldId: 'status' },
    staffTimeline: { labelFieldId: 'project', startFieldId: 'start', endFieldId: 'due' }
  });
  const layout = starterLayout(definition, 'Project', 'Projects');
  return { definition, layout: intakeLayout(definition, layout) };
}

/** Entirely synthetic. Shows a searchable public list of people, with one page for each person. */
export function directoryExample() {
  const definition = intakeDefinitionSchema.parse({
    schemaVersion: INTAKE_SCHEMA_VERSION, id: 'people-directory', environmentId: 'sample',
    layoutId: 'acacacac-acac-4cac-8cac-acacacacacac',
    title: 'Directory',
    branding: sampleBranding('#5B4B8A'),
    description: 'Try a searchable directory with sample data. This private preview does not contact a FileMaker server.',
    submitLabel: 'Add entry with sample data',
    successMessage: 'Sample entry accepted. No FileMaker record was created.',
    fields: [
      { id: 'name', fmFieldName: 'Full Name', label: 'Name', kind: 'text', required: true, helpText: 'Shown publicly.', maxLength: 120 },
      { id: 'role', fmFieldName: 'Job Title', label: 'Role', kind: 'text', required: true, helpText: 'Shown publicly.', maxLength: 120 },
      { id: 'department', fmFieldName: 'Department', label: 'Department', kind: 'select', required: true, helpText: 'Shown publicly.', options: ['Administration', 'Customer service', 'Operations', 'Sales'], maxLength: 60 },
      { id: 'location', fmFieldName: 'Location', label: 'Location', kind: 'text', helpText: 'Shown publicly.', maxLength: 120 },
      { id: 'phone', fmFieldName: 'Phone', label: 'Work phone', kind: 'text', helpText: 'Shown publicly.', maxLength: 40 },
      { id: 'email', fmFieldName: 'Email Address', label: 'Work email', kind: 'email', helpText: 'Optional. Never shown on the public pages.', maxLength: 254 },
      { id: 'about', fmFieldName: 'About', label: 'How can this person help?', kind: 'textarea', helpText: 'Shown publicly.', maxLength: 1000 }
    ],
    views: {
      list: { fields: ['name', 'role', 'department', 'location'], access: 'public', pageSize: 24 },
      detail: { fields: ['name', 'role', 'department', 'location', 'phone', 'about'], access: 'public' }
    }
  });
  const layout = starterLayout(definition, 'Directory entry', 'People');
  return { definition, layout: intakeLayout(definition, layout) };
}

/**
 * Entirely synthetic. Shows customer sign-in: a customer sends a request, then signs in with an
 * emailed code and sees only the requests that carry their own address.
 */
export function customerPortalExample() {
  const definition = intakeDefinitionSchema.parse({
    schemaVersion: INTAKE_SCHEMA_VERSION, id: 'customer-portal', environmentId: 'sample',
    layoutId: 'adadadad-adad-4dad-8dad-adadadadadad',
    title: 'My requests',
    branding: sampleBranding('#3B5BB5'),
    description: 'Try a request form with customer sign-in, using sample data. This private preview does not contact a FileMaker server.',
    submitLabel: 'New request with sample data',
    successMessage: 'Sample request accepted. No FileMaker record was created.',
    fields: [
      { id: 'name', fmFieldName: 'Full Name', label: 'Your name', kind: 'text', required: true, maxLength: 120 },
      { id: 'email', fmFieldName: 'Email Address', label: 'Email address', kind: 'email', required: true, helpText: 'You sign in with this address to see your requests.', maxLength: 254 },
      { id: 'subject', fmFieldName: 'Subject', label: 'What do you need?', kind: 'text', required: true, maxLength: 160 },
      { id: 'topic', fmFieldName: 'Request Type', label: 'What kind of request is it?', kind: 'select', required: true, options: ['Order', 'Repair', 'Question', 'Something else'], maxLength: 40 },
      { id: 'date', fmFieldName: 'Needed By', label: 'When do you need it?', kind: 'date', maxLength: 10 },
      { id: 'details', fmFieldName: 'Details', label: 'Tell us more', kind: 'textarea', helpText: 'Use invented information in this sample.', maxLength: 2000 }
    ],
    views: {
      list: { fields: ['subject', 'topic', 'date'], access: 'customer', pageSize: 20 },
      detail: { fields: ['subject', 'topic', 'date', 'details'], access: 'customer' },
      customerEmailFieldId: 'email'
    }
  });
  const layout = starterLayout(definition, 'Customer request', 'Requests');
  return { definition, layout: intakeLayout(definition, layout) };
}

/** Entirely synthetic. Shows a signature: drawn or typed, and saved as a picture in a container field. */
export function signedFormExample() {
  const definition = intakeDefinitionSchema.parse({
    schemaVersion: INTAKE_SCHEMA_VERSION, id: 'signed-form', environmentId: 'sample',
    layoutId: 'aeaeaeae-aeae-4eae-8eae-aeaeaeaeaeae',
    title: 'Sign and send',
    branding: sampleBranding('#6A4C93'),
    description: 'Try a form with a signature, using sample data. This private preview does not contact a FileMaker server.',
    submitLabel: 'Sign with sample data',
    successMessage: 'Sample signature accepted. No FileMaker record was created.',
    fields: [
      { id: 'name', fmFieldName: 'Full Name', label: 'Your name', kind: 'text', required: true, maxLength: 120 },
      { id: 'email', fmFieldName: 'Email Address', label: 'Email address', kind: 'email', required: true, maxLength: 254 },
      { id: 'purpose', fmFieldName: 'Subject', label: 'What are you signing for?', kind: 'text', required: true, helpText: 'For example a work order, a delivery or a permission slip.', maxLength: 200 },
      { id: 'agree', fmFieldName: 'Agreement', label: 'Do you agree?', kind: 'select', required: true, options: ['Yes, I have read it and agree'], display: 'checkbox', maxLength: 40 },
      { id: 'signed-on', fmFieldName: 'Signed On', label: 'Date', kind: 'date', required: true, maxLength: 10 },
      { id: 'signature', fmFieldName: 'Signature', label: 'Your signature', kind: 'file', signature: true, required: true, helpText: 'Draw with a finger, pen or mouse, or type your name.' }
    ]
  });
  const layout = intakeLayout(definition, starterLayout(definition, 'Signed form', 'Signed Forms'));
  // The derived form shows every field as an ordinary one. Saving the sample needs to know which is the container.
  return { definition, layout: { ...layout, objects: layout.objects.map((object) =>
    object.type === 'field' && object.fmFieldName === 'Signature' ? { ...object, kind: 'container' as const } : object) } };
}

/** Invented records, so a starter's public pages show something before anyone submits. */
const SAMPLE_RECORDS: Readonly<Record<string, ReadonlyArray<Readonly<Record<string, string>>>>> = {
  'suggestion-box': [
    { idea: 'Open an hour earlier on Saturdays', area: 'Service', details: 'Many of us could stop by before noon.' },
    { idea: 'Add a map to the visit page', area: 'Website', details: 'Show the parking entrance as well.' },
    { idea: 'Offer a smaller starter pack', area: 'Products', details: 'Good for people who want to try it first.' }
  ],
  'project-status-tracker': [
    { project: 'Website refresh', status: 'In progress', start: '2027-01-04', due: '2027-02-26' },
    { project: 'Warehouse labels', status: 'Planned', start: '2027-02-01', due: '2027-03-12' },
    { project: 'Customer survey', status: 'On hold', start: '2027-01-11', due: '2027-03-31' },
    { project: 'Price list update', status: 'Done', start: '2026-12-01', due: '2026-12-18' }
  ],
  'people-directory': [
    { name: 'Avery Sample', role: 'Office manager', department: 'Administration', location: 'Main office', phone: '555-0101', about: 'Room bookings, deliveries and visitor passes.' },
    { name: 'Blake Example', role: 'Account manager', department: 'Sales', location: 'Main office', phone: '555-0102', about: 'Quotes and new accounts.' },
    { name: 'Casey Placeholder', role: 'Support lead', department: 'Customer service', location: 'Remote', phone: '555-0103', about: 'Open tickets and returns.' },
    { name: 'Devon Demo', role: 'Warehouse supervisor', department: 'Operations', location: 'Warehouse', phone: '555-0104', about: 'Stock levels and shipping dates.' },
    { name: 'Emery Invented', role: 'Bookkeeper', department: 'Administration', location: 'Main office', phone: '555-0105', about: 'Invoices and payments.' },
    { name: 'Finley Fictional', role: 'Technician', department: 'Operations', location: 'Field', phone: '555-0106', about: 'Installations and repairs.' }
  ],
  'customer-portal': [
    { name: 'Avery Sample', email: 'avery@example.com', subject: 'Replace the front desk printer', topic: 'Repair', date: '2027-01-15', details: 'It jams on every second page.' },
    { name: 'Avery Sample', email: 'avery@example.com', subject: 'Twenty more name badges', topic: 'Order', date: '2027-01-29', details: 'Same style as the last order.' },
    { name: 'Blake Example', email: 'blake@example.com', subject: 'Change our delivery day', topic: 'Question', date: '2027-02-05', details: 'Could Tuesday work instead of Friday?' }
  ]
};

/** Invented records keyed by FileMaker field name. Empty for a form the user has mapped. */
export function starterSampleRecords(
  definition: { id: string; layoutId: string; fields: ReadonlyArray<{ id: string; fmFieldName: string }> }
): Array<{ recordId: string; values: Record<string, string> }> {
  if (!isCatalogueIntakeLayout(definition.layoutId)) return [];
  const names = new Map(definition.fields.map((field) => [field.id, field.fmFieldName]));
  return (SAMPLE_RECORDS[definition.id] ?? []).map((record, index) => ({
    recordId: `sample-${index + 1}`,
    values: Object.fromEntries(Object.entries(record).flatMap(([id, value]) => {
      const name = names.get(id);
      return name === undefined ? [] : [[name, value]];
    }))
  }));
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
    example: rsvpExample },
  { id: 'project-status-tracker', label: 'Project Tracker', description: 'Follow projects on a public status page, with a timeline and budget totals for staff',
    copy: { title: 'Project tracker', description: 'Add a project and follow its progress.', submitLabel: 'Add project', successMessage: 'Sample project accepted. No FileMaker record was created.' },
    example: projectTrackerExample },
  { id: 'people-directory', label: 'Directory', description: 'A searchable public list of people, with a page for each one',
    copy: { title: 'Directory', description: 'Find the right person.', submitLabel: 'Add entry', successMessage: 'Sample entry accepted. No FileMaker record was created.' },
    example: directoryExample },
  { id: 'customer-portal', label: 'Customer Portal', description: 'Customers send a request, then sign in with an emailed code to see only their own',
    copy: { title: 'My requests', description: 'Send a request.', submitLabel: 'New request', successMessage: 'Sample request accepted. No FileMaker record was created.' },
    example: customerPortalExample },
  { id: 'signed-form', label: 'Signed Form', description: 'Collect a signature by finger, pen, mouse or typed name, saved as a picture in FileMaker',
    copy: { title: 'Sign and send', description: 'Fill in the form and sign it.', submitLabel: 'Sign and send', successMessage: 'Sample signature accepted. No FileMaker record was created.' },
    example: signedFormExample }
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
