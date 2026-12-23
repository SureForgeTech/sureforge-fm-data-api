import {
  intakeDefinitionSchema,
  type IntakeDefinition,
  type IntakeField,
  type IntakeStarter,
  type LayoutDefinition
} from '@fmweb/shared';

import type { DesignerFieldMetadata } from '../fmweb/fieldMetadata';
import { registrationAppFromFields, writableAppFields } from './fmWebAppModel';

/** One question of a template, with the FileMaker field we think belongs to it. */
export interface TemplateQuestion {
  id: string;
  label: string;
  required: boolean;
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
    'person',
    'contact'
  ],
  'first-name': ['first name', 'name first', 'first', 'given name', 'forename'],
  'last-name': ['last name', 'name last', 'last', 'family name', 'surname'],
  email: ['email address', 'email', 'e mail', 'e mail address', 'work email', 'contact email'],
  phone: ['phone', 'phone number', 'work phone', 'telephone', 'mobile', 'mobile phone', 'cell'],
  session: ['session', 'workshop', 'workshop session', 'class', 'event', 'event name'],
  notes: ['notes', 'note', 'comments', 'comment', 'remarks', 'additional notes'],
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
  idea: ['idea', 'title', 'suggestion', 'summary', 'subject', 'name'],
  area: ['area', 'category', 'topic', 'department', 'type'],
  attending: ['attending', 'rsvp', 'response', 'reply', 'coming'],
  guests: ['guests', 'number of guests', 'guest count', 'party size'],
  dietary: ['dietary needs', 'dietary requirements', 'dietary restrictions', 'diet', 'meal'],
  project: ['project name', 'project', 'name', 'title', 'job name', 'job'],
  status: ['status', 'project status', 'state', 'stage', 'phase'],
  due: ['due date', 'date due', 'due', 'end date', 'date end', 'deadline', 'finish date'],
  owner: ['owner', 'responsible', 'project manager', 'manager', 'assigned to', 'assignee', 'lead'],
  budget: ['budget', 'amount', 'cost', 'estimate', 'total', 'price', 'value'],
  department: ['department', 'team', 'division', 'group', 'category'],
  location: ['location', 'office', 'site', 'city', 'building']
};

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
  if (type === 'date' || type === 'timestamp') return type === 'date' && question.kind === 'date';
  if (type === 'time') return false;
  if (type === 'number') return question.kind === 'number' || question.id === 'order';
  return true;
}

function score(question: { id: string; fmFieldName: string }, field: DesignerFieldMetadata) {
  const name = words(field.name);
  if (!name) return 0;
  // The question's own field name decides first: "Preferred Date" beats any other date.
  if (name === words(question.fmFieldName)) return 1000;
  const names = NAMES[question.id] ?? [];
  const exact = names.indexOf(name);
  if (exact !== -1) return 900 - exact;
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
  const pairs = questions
    .flatMap((question, order) =>
      fields
        .filter((field) => fits(question, field))
        .map((field) => ({ question, order, field, score: score(question, field) }))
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
    ...(suggestions.has(question.id) ? { suggestion: suggestions.get(question.id)! } : {})
  }));
}

/** The fields FileMaker requires that no question fills. The form adds them so a record can save. */
export function missingRequiredFields(
  layoutFields: DesignerFieldMetadata[],
  matches: Readonly<Record<string, string>>
): string[] {
  const used = new Set(Object.values(matches));
  return writableAppFields(layoutFields)
    .filter((field) => field.required === true && !used.has(field.name))
    .map((field) => field.name);
}

/** The question as the template asks it, with what the FileMaker field allows. */
function fitQuestion(question: IntakeField, fromField: IntakeField): IntakeField {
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
  if (fromField.kind === 'select') {
    // The solution's own value list wins over the template's choices.
    return {
      ...fitted,
      kind: 'select',
      options: fromField.options,
      display: fromField.display ?? question.display,
      validation: undefined
    };
  }
  if (fromField.kind === 'number' && question.kind !== 'number') {
    return { ...fitted, kind: 'number', options: undefined, display: undefined };
  }
  return fitted;
}

/**
 * The template as a form over the chosen layout: its questions, steps, record pages and staff
 * views stay, over the exact fields the user confirmed. Whatever loses its field is left out.
 */
export function templateApp(
  starter: IntakeStarter,
  layoutName: string,
  layoutFields: DesignerFieldMetadata[],
  matches: Readonly<Record<string, string>>,
  portals?: Array<{ name: string; fields: DesignerFieldMetadata[] }>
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
  const chosen = all.map((name) => {
    const field = writable.get(name);
    if (!field)
      throw new Error(
        `The layout no longer has the writable field "${name}". Match the fields again.`
      );
    return field;
  });
  const base = registrationAppFromFields(layoutName, chosen, {
    id: starter.id,
    copy: starter.copy,
    ...(portals ? { portals } : {})
  });
  const lastPage = example.pages?.at(-1)?.id;
  const fields = base.definition.fields.map((field, index): IntakeField => {
    const question = questions[index];
    return question
      ? fitQuestion(question, field)
      : { ...field, id: `required-${index + 1}`, ...(lastPage ? { pageId: lastPage } : {}) };
  });
  const byId = new Map(fields.map((field) => [field.id, field]));
  for (const field of fields) {
    const rule = field.showWhen;
    const target = rule && byId.get(rule.fieldId);
    // A follow-up question whose trigger is gone is simply asked.
    if (rule && (!target || (target.options && !target.options.includes(rule.equals)))) {
      delete field.showWhen;
    }
  }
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
  const { staffDashboard, staffTimeline } = example;
  const definition = intakeDefinitionSchema.parse({
    ...base.definition,
    branding: { organizationName: '', accentColor: example.branding!.accentColor },
    fields,
    ...(example.pages
      ? { pages: example.pages.filter((page) => fields.some((field) => field.pageId === page.id)) }
      : {}),
    // The list links to the detail page, so they come together.
    ...(list.length && detail.length
      ? {
          views: {
            list: { ...example.views!.list, fields: list },
            detail: { ...example.views!.detail, fields: detail }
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
      : {})
  });
  return { definition, layout: base.layout };
}
