import {
  intakeDefinitionSchema,
  type IntakeDefinition,
  type IntakeField,
  type IntakeStarter,
  type LayoutDefinition
} from '@fmweb/shared';

import type { DesignerFieldMetadata } from '../fmweb/fieldMetadata';
import {
  containerAppFields,
  RECEIVED_MESSAGE,
  registrationAppFromFields,
  writableAppFields
} from './fmWebAppModel';

/** One question of a template, with the FileMaker field we think belongs to it. */
export interface TemplateQuestion {
  id: string;
  label: string;
  required: boolean;
  /** Whether the answer can appear on a page visitors read. */
  public?: true;
  /** Whether the answer appears in the record list. Record pages need at least one of these. */
  listed?: true;
  /** Whether the answer is a signature, which only a container field can hold. */
  signature?: true;
  /** The exact FileMaker field name, or undefined when nothing fits. */
  suggestion?: string;
}

/** Other names people give the field a question asks for. The first ones fit best. */
const NAMES: Record<string, string[]> = {
  name: [
    'full name',
    'name',
    'name full',
    'contact name',
    'customer name',
    'client name',
    'attendee name',
    'member name',
    'applicant name',
    'display name',
    'signer name',
    'signed by',
    'person',
    'contact'
  ],
  'first-name': ['first name', 'name first', 'first', 'given name', 'forename'],
  'last-name': ['last name', 'name last', 'last', 'family name', 'surname'],
  email: ['email address', 'email', 'e mail', 'e mail address', 'work email', 'contact email'],
  phone: ['phone', 'phone number', 'work phone', 'telephone', 'mobile', 'mobile phone', 'cell'],
  session: ['session', 'workshop', 'workshop session', 'class', 'event', 'event name'],
  notes: ['notes', 'note', 'comments', 'comment', 'remarks', 'additional notes'],
  subject: ['subject', 'title', 'request', 'summary', 'request title'],
  topic: ['topic', 'subject', 'category', 'type', 'request type'],
  message: ['message', 'details', 'comments', 'description', 'request', 'notes', 'inquiry'],
  service: ['service needed', 'service', 'service type', 'request type', 'type', 'category'],
  date: ['preferred date', 'appointment date', 'date', 'requested date', 'date requested'],
  time: ['preferred time', 'time of day', 'appointment time', 'time', 'time slot'],
  reason: ['reason', 'purpose', 'notes', 'comments', 'description', 'details'],
  role: ['job title', 'role', 'role or program', 'position', 'title', 'program'],
  about: ['about', 'about you', 'bio', 'biography', 'statement', 'summary', 'description', 'notes'],
  category: ['category', 'problem type', 'issue type', 'type', 'topic', 'subject'],
  order: ['order number', 'order no', 'order id', 'invoice number', 'order'],
  priority: ['priority', 'urgency', 'severity'],
  details: ['details', 'description', 'problem', 'issue', 'message', 'comments', 'notes'],
  plan: ['plan', 'membership type', 'membership', 'level', 'membership level', 'type'],
  interests: ['interests', 'interest', 'topics'],
  start: ['start date', 'date start', 'start', 'begin date', 'date started', 'join date'],
  idea: ['idea', 'title', 'suggestion', 'summary', 'subject'],
  area: ['area', 'category', 'topic', 'department', 'type'],
  attending: ['attending', 'rsvp', 'response', 'reply', 'coming'],
  guests: ['guests', 'number of guests', 'guest count', 'party size'],
  dietary: ['dietary needs', 'dietary requirements', 'dietary restrictions', 'diet', 'meal'],
  project: ['project name', 'project', 'name', 'title', 'job name', 'job'],
  status: ['status', 'project status', 'stage', 'phase'],
  due: ['due date', 'date due', 'due', 'end date', 'date end', 'deadline', 'finish date'],
  owner: ['owner', 'responsible', 'project manager', 'manager', 'assigned to', 'assignee', 'lead'],
  budget: ['budget', 'amount', 'cost', 'estimate', 'total', 'price', 'value'],
  department: ['department', 'team', 'division', 'group', 'category'],
  purpose: ['subject', 'purpose', 'document', 'title', 'work order', 'reference', 'description'],
  agree: ['agreement', 'agreed', 'agree', 'consent', 'terms accepted', 'accepted', 'terms'],
  'signed-on': ['signed on', 'date signed', 'signed date', 'signature date', 'date'],
  signature: ['signature', 'customer signature', 'client signature', 'signature image', 'signed'],
  location: ['location', 'office', 'site', 'city', 'building']
};

/** Names too private or too vague to suggest for something visitors can read. */
const NOT_FOR_VISITORS = new Set([
  'mobile',
  'mobile phone',
  'cell',
  'phone',
  'phone number',
  'telephone',
  'note',
  'notes',
  'comment',
  'comments',
  'statement',
  'summary',
  'description'
]);

/** Also the usual FileMaker prefixes, such as `__kpt_Contact`, `_kft_Contact`, `zkp_Contact` and `_kContact`. */
const KEY = /(?:^| )(?:id|ids|pk|fk|z{0,2}k(?:[pf][ntkgu]?)?|key|uuid|guid)(?: |$)/;

/** The questions whose answers a template shows on its record pages, or in the list only. */
function visitorQuestions(starter: IntakeStarter, listOnly = false): Set<string> {
  const { views } = starter.example().definition;
  const ids = new Set([
    ...(views?.list?.fields ?? []),
    ...(listOnly ? [] : (views?.detail?.fields ?? []))
  ]);
  if (ids.has('name')) ids.add('first-name').add('last-name');
  return ids;
}

/** For comparing names only. The exact field name is what gets saved. */
function words(value: string): string {
  return value
    .slice(value.lastIndexOf('::') === -1 ? 0 : value.lastIndexOf('::') + 2)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/([\p{Ll}\d])(\p{Lu})/gu, '$1 $2')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** Whether a FileMaker field can hold what the question collects. */
function fits(question: IntakeField, field: DesignerFieldMetadata): boolean {
  const type = (field.type ?? '').toLowerCase();
  // Its candidates are container fields only.
  if (question.signature) return true;
  if (type === 'date' || type === 'timestamp') return type === 'date' && question.kind === 'date';
  if (type === 'time') return false;
  if (type === 'number') return question.kind === 'number' || question.id === 'order';
  return true;
}

function score(
  question: { id: string; fmFieldName: string },
  field: DesignerFieldMetadata,
  forVisitors = false
) {
  const name = words(field.name);
  if (!name) return 0;
  // The table can change what a field means: "Emergency Contact::Phone" is not a work phone. It can
  // also belong to a record that does not exist yet. The developer can still choose it by hand.
  if (field.name.includes('::')) return 0;
  // The question's own field name decides first: "Preferred Date" beats any other date.
  if (name === words(question.fmFieldName)) return 1000;
  if (forVisitors && NOT_FOR_VISITORS.has(name)) return 0;
  const names = NAMES[question.id] ?? [];
  const exact = names.indexOf(name);
  // Keys link records together. Nobody types one, unless the question asks for exactly that.
  if (KEY.test(name) && (exact === -1 || field.autoEnter)) return 0;
  if (exact !== -1) return 900 - exact;
  // Nor is a near match good enough for a field strangers can read, or that decides whose record
  // it is. A customer's own address is the usual name for that one.
  if (
    forVisitors &&
    question.id === 'email' &&
    !field.autoEnter &&
    /^(?:customer|client) email(?: address)?$/.test(name)
  )
    return 400;
  if (forVisitors || field.autoEnter) return 0;
  // A table prefix or suffix is common: "Customer Email", "Email Work".
  const inside = names.findIndex(
    (item) => item.length > 4 && ` ${name} `.includes(` ${item} `) && name.length < item.length + 14
  );
  return inside === -1 ? 0 : 500 - inside;
}

/** FileMaker solutions often keep the name in two fields; the template then asks for both. */
function questionsFor(starter: IntakeStarter, fields: DesignerFieldMetadata[]): IntakeField[] {
  const questions = starter.example().definition.fields;
  const name = questions.find((question) => question.id === 'name');
  if (!name || fields.some((field) => score(name, field) >= 800)) return questions;
  const split = [
    { ...name, id: 'first-name', label: 'First name', fmFieldName: 'First Name' },
    { ...name, id: 'last-name', label: 'Last name', fmFieldName: 'Last Name' }
  ];
  if (!split.every((part) => fields.some((field) => score(part, field) >= 800))) return questions;
  return questions.flatMap((question) => (question === name ? split : [question]));
}

/** Suggest one field for each question. A field is suggested once, for the question it fits best. */
export function matchTemplate(
  starter: IntakeStarter,
  layoutFields: DesignerFieldMetadata[]
): TemplateQuestion[] {
  const fields = writableAppFields(layoutFields);
  const questions = questionsFor(starter, fields);
  const visitors = visitorQuestions(starter);
  const listed = visitorQuestions(starter, true);
  // The address that decides whose record it is: "Sales Rep Email" must never be a guess for it.
  const owner = starter.example().definition.views?.customerEmailFieldId;
  const pairs = questions
    .flatMap((question, order) =>
      (question.signature ? containerAppFields(layoutFields) : fields)
        .filter((field) => fits(question, field))
        .map((field) => ({
          question,
          order,
          field,
          score: score(question, field, visitors.has(question.id) || question.id === owner)
        }))
    )
    .filter((pair) => pair.score > 0)
    .sort((a, b) => b.score - a.score || a.order - b.order);
  const suggestions = new Map<string, string>();
  const used = new Set<string>();
  for (const { question, field } of pairs) {
    if (suggestions.has(question.id) || used.has(field.name)) continue;
    suggestions.set(question.id, field.name);
    used.add(field.name);
  }
  return questions.map((question) => ({
    id: question.id,
    label: question.label,
    required: question.required,
    ...(question.signature ? { signature: true as const } : {}),
    ...(visitors.has(question.id) ? { public: true as const } : {}),
    ...(listed.has(question.id) ? { listed: true as const } : {}),
    ...(suggestions.has(question.id) ? { suggestion: suggestions.get(question.id)! } : {})
  }));
}

/**
 * The fields FileMaker requires that no question fills. The form adds them so a record can save.
 * A field FileMaker fills in by itself (a primary key, a creation date) is not asked for.
 */
export function missingRequiredFields(
  layoutFields: DesignerFieldMetadata[],
  matches: Readonly<Record<string, string>>
): string[] {
  const used = new Set(Object.values(matches));
  return writableAppFields(layoutFields)
    .filter((field) => field.required === true && field.autoEnter !== true && !used.has(field.name))
    .map((field) => field.name);
}

/** Fields FileMaker requires that no form can fill, so it would refuse every new record. */
export function unfillableRequiredFields(layoutFields: DesignerFieldMetadata[]): string[] {
  const writable = new Set(writableAppFields(layoutFields).map((field) => field.name));
  const names = layoutFields
    .filter((field) => field.required === true && field.autoEnter !== true)
    .map((field) => field.name)
    .filter((name) => name && !writable.has(name) && !name.includes('::'));
  return [...new Set(names)];
}

/** The question as the template asks it, with what the FileMaker field allows. */
function fitQuestion(
  question: IntakeField,
  fromField: IntakeField,
  field: DesignerFieldMetadata
): IntakeField {
  const fitted: IntakeField = {
    ...question,
    fmFieldName: fromField.fmFieldName,
    required: question.required || fromField.required,
    maxLength: Math.min(question.maxLength, fromField.maxLength),
    ...(fromField.masked ? { masked: true as const } : {}),
    helpText:
      question.helpText === 'Use invented information in this sample.'
        ? ''
        : question.helpText.replace(' Use invented information in this sample.', '')
  };
  // FileMaker refuses the record without it, so it cannot wait for another answer.
  if (fromField.required) delete fitted.showWhen;
  if (question.signature) return fitted;
  // From here on the field, not the template, says what an answer looks like, so its limit counts.
  const plain = {
    options: undefined,
    display: undefined,
    validation: undefined,
    maxLength: fromField.maxLength
  };
  if (fromField.masked) return { ...fitted, ...plain, kind: 'text' };
  const type = (field.type ?? '').toLowerCase();
  if (type === 'time' || type === 'timestamp') {
    return {
      ...fitted,
      ...plain,
      kind: 'text',
      helpText: type === 'time' ? 'For example 14:30.' : 'A date and time, as FileMaker shows them.'
    };
  }
  if (fromField.kind === 'select') {
    // The solution's own value list wins over the template's choices.
    return {
      ...fitted,
      kind: 'select',
      options: fromField.options,
      // Room for every choice, and for all of them together when several can be ticked.
      maxLength: field.maxLength
        ? fromField.maxLength
        : Math.min(10000, Math.max(2000, (fromField.options ?? []).join('\n').length)),
      // Checkboxes store several values, so only the layout itself may ask for them.
      display: fromField.display ?? (question.display === 'radio' ? 'radio' : undefined),
      validation: undefined
    };
  }
  if (
    (fromField.kind === 'number' || fromField.kind === 'date') &&
    question.kind !== fromField.kind
  ) {
    return { ...fitted, ...plain, kind: fromField.kind };
  }
  // The template's own choices are offered only when the field can hold them, and never in place
  // of a value list that is too long for a form.
  const choices = fitted.options ?? [];
  const longest =
    fitted.display === 'checkbox'
      ? choices.join('\n').length
      : Math.max(0, ...choices.map((choice) => choice.length));
  if (choices.length && (field.options?.length || longest > fitted.maxLength)) {
    return { ...fitted, ...plain, kind: 'text' };
  }
  return fitted;
}

/**
 * The template as a form over the chosen layout: its questions, steps, record pages and staff
 * views stay, over the exact fields the user confirmed. Whatever loses its field is left out.
 * Record pages start for staff only, because they show every record already on the layout. The
 * developer turns them public by choosing so.
 */
export function templateApp(
  starter: IntakeStarter,
  layoutName: string,
  layoutFields: DesignerFieldMetadata[],
  matches: Readonly<Record<string, string>>,
  portals?: Array<{ name: string; fields: DesignerFieldMetadata[] }>,
  publicRecords = false
): { definition: IntakeDefinition; layout: LayoutDefinition } {
  const writable = new Map(writableAppFields(layoutFields).map((field) => [field.name, field]));
  const example = starter.example().definition;
  const questions = questionsFor(starter, [...writable.values()]).filter(
    (question) => matches[question.id] !== undefined
  );
  const names = questions.map((question) => matches[question.id]!);
  if (!names.length) throw new Error('Choose a FileMaker field for at least one question.');
  if (new Set(names).size !== names.length)
    throw new Error(
      'Two questions use the same FileMaker field. Choose a different field for one.'
    );
  const all = [...names, ...missingRequiredFields(layoutFields, matches)];
  const containers = new Map(containerAppFields(layoutFields).map((field) => [field.name, field]));
  const chosen = all.map((name, index) => {
    const field = (questions[index]?.signature ? containers : writable).get(name);
    if (!field)
      throw new Error(
        questions[index]?.signature
          ? `A signature needs a container field, and "${name}" is not one on this layout. Match the fields again.`
          : `The layout no longer has the writable field "${name}". Match the fields again.`
      );
    return field;
  });
  const base = registrationAppFromFields(layoutName, chosen, {
    id: starter.id,
    copy: { ...starter.copy, successMessage: RECEIVED_MESSAGE },
    ...(portals ? { portals } : {})
  });
  const lastPage = example.pages?.at(-1)?.id;
  const fields = base.definition.fields.map((field, index): IntakeField => {
    const question = questions[index];
    return question
      ? fitQuestion(question, field, chosen[index]!)
      : { ...field, id: `required-${index + 1}`, ...(lastPage ? { pageId: lastPage } : {}) };
  });
  const byId = new Map(fields.map((field) => [field.id, field]));
  for (const field of fields) {
    const rule = field.showWhen;
    const target = rule && byId.get(rule.fieldId);
    // A follow-up question whose trigger is gone is asked of everyone.
    if (rule && (!target || !target.options?.includes(rule.equals))) {
      delete field.showWhen;
    }
  }
  fields.forEach((field, index) => {
    if (!questions[index]?.showWhen || field.showWhen) return;
    // It no longer applies to everyone who sees it, so only FileMaker can still require it.
    field.required = base.definition.fields[index]!.required;
    field.helpText = field.helpText.replace(/^Asked only when [^.]*\.\s*/, '');
  });
  const shown = (ids: readonly string[]): string[] =>
    ids.flatMap((id) =>
      id === 'name' && !byId.has('name')
        ? ['first-name', 'last-name'].filter((part) => byId.has(part))
        : byId.has(id)
          ? [id]
          : []
    );
  const list = shown(example.views?.list?.fields ?? []);
  const detail = shown(example.views?.detail?.fields ?? []);
  // Customers can be told apart only by an address the form saves. Without one, staff see the records.
  const owner = byId.get(example.views?.customerEmailFieldId ?? '');
  if (owner && owner.kind !== 'email') {
    throw new Error(
      `Customers sign in with "${owner.fmFieldName}", so it must be a text field without a value list. Choose another field for "${owner.label}".`
    );
  }
  const access = owner
    ? ('customer' as const)
    : publicRecords && !example.views?.customerEmailFieldId
      ? ('public' as const)
      : ('staff' as const);
  if (access !== 'public') {
    // Only staff see the records, so the form must not say otherwise.
    for (const field of fields) {
      field.helpText = field.helpText.replace(/^Shown publicly\.\s*/, '');
    }
  }
  const signIn = access === 'customer' && list.length > 0 && detail.length > 0;
  if (!signIn) {
    // Without record pages there is nothing to sign in to, so the form must not offer it.
    for (const field of fields) {
      field.helpText = field.helpText.replace(/\s*You sign in with this address[^.]*\./, '').trim();
    }
  }
  const { staffDashboard, staffTimeline, staffCalendar } = example;
  const definition = intakeDefinitionSchema.parse({
    ...base.definition,
    ...(signIn ? { description: 'Send a request, or sign in to see the ones you sent.' } : {}),
    branding: { organizationName: '', accentColor: example.branding!.accentColor },
    fields,
    ...(example.pages
      ? { pages: example.pages.filter((page) => fields.some((field) => field.pageId === page.id)) }
      : {}),
    // The list links to the detail page, so they come together.
    ...(list.length && detail.length
      ? {
          views: {
            list: { ...example.views!.list, fields: list, access },
            detail: { ...example.views!.detail, fields: detail, access },
            ...(owner ? { customerEmailFieldId: owner.id } : {})
          }
        }
      : {}),
    ...(staffDashboard &&
    byId.get(staffDashboard.sumFieldId)?.kind === 'number' &&
    byId.has(staffDashboard.groupFieldId)
      ? { staffDashboard }
      : {}),
    ...(staffTimeline &&
    byId.has(staffTimeline.labelFieldId) &&
    byId.get(staffTimeline.startFieldId)?.kind === 'date' &&
    byId.get(staffTimeline.endFieldId)?.kind === 'date'
      ? { staffTimeline }
      : {}),
    ...(staffCalendar &&
    byId.has(staffCalendar.labelFieldId) &&
    byId.get(staffCalendar.startFieldId)?.kind === 'date' &&
    (staffCalendar.endFieldId === undefined ||
      (byId.get(staffCalendar.endFieldId)?.kind === 'date' &&
        staffCalendar.endFieldId !== staffCalendar.startFieldId))
      ? { staffCalendar }
      : {})
  });
  return { definition, layout: base.layout };
}
