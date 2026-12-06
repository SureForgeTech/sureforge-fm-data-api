import { randomUUID } from 'crypto';
import { createBlankLayout, intakeDefinitionSchema, readOnlyFieldKind, runtimeFieldKind, type IntakeDefinition, type IntakeField, type LayoutDefinition } from '@fmweb/shared';
import { standardControlFor } from '@fmweb/shared/dist/field-standards';
import type { DesignerFieldMetadata } from '../fmweb/fieldMetadata';

export function writableAppFields(fields: DesignerFieldMetadata[]): DesignerFieldMetadata[] {
  const names = new Set<string>();
  return fields.filter((field) => {
    if (!field.name || names.has(field.name) || (field.kind && field.kind !== 'normal') || standardControlFor(field).readOnly) return false;
    names.add(field.name);return true;
  });
}

/**
 * The container fields a file field can map to, once each by exact name. Only a stored container
 * takes a file: a calculation whose result is a container cannot be written, and a global one does
 * not stay with the record.
 */
export function containerAppFields(fields: DesignerFieldMetadata[]): DesignerFieldMetadata[] {
  const names = new Set<string>();
  return fields.filter((field) => {
    if (!field.name || names.has(field.name) || field.global || readOnlyFieldKind(field) !== 'container'
      || (field.kind !== undefined && field.kind !== 'container')) return false;
    names.add(field.name);return true;
  });
}

export interface RegistrationAppOptions {
  /** The starter identifier the saved app and its preview route use. */
  id?: string;
  /** The title, description and button text the starter's forms carry. */
  copy?: { title: string; description: string; submitLabel: string; successMessage: string };
}

/** The copy the event registration starter's forms carry. */
const EVENT_REGISTRATION_COPY = {
  title: 'Event registration', description: 'Register for our event.',
  submitLabel: 'Register', successMessage: 'Sample registration accepted. No FileMaker record was created.'
};

/** Field names that read like free, multi-line text. */
const LONG_TEXT_NAME = /\b(?:notes?|comments?|descriptions?|messages?|details?|remarks?|address(?:es)?|instructions?|summar(?:y|ies)|feedback|bio|body)\b/i;
const ONE_LINE_ADDRESS = /\b(?:(?:web|ip)[ -]+address|url)\b/i;

export function registrationAppFromFields(layoutName: string, fields: DesignerFieldMetadata[], options: RegistrationAppOptions = {}): { definition: IntakeDefinition; layout: LayoutDefinition } {
  // A container is chosen for a file field: the visitor's file goes into it.
  const containers = new Set(containerAppFields(fields).map((field) => field.name));
  if (!fields.length || fields.length > 100
    || writableAppFields(fields).length + containers.size !== fields.length) throw new Error('Choose between 1 and 100 writable, nonglobal fields.');
  const copy = options.copy ?? EVENT_REGISTRATION_COPY;
  const layout = createBlankLayout(copy.title, layoutName);
  layout.canvas.width = 640;
  const inputs = fields.map((field, index) => {
    // A real FileMaker Server reports `maxCharacters: 0` (no limit) for every ordinary text field,
    // so "no limit" alone must not turn First Name into a multi-line box on a public form. A form
    // field is multi-line when something else says so, or when its name reads like long text.
    const control = standardControlFor(field.maxLength === 0 ? { ...field, maxLength: undefined } : field);
    const explicitlyMultiline = standardControlFor({ ...field, maxLength: undefined, value: undefined }).kind === 'textarea';
    const choiceOptions = field.options?.filter((value) => value !== '-');
    const options = choiceOptions && choiceOptions.length <= 100 && choiceOptions.every((item) => item.length > 0 && item.length <= 200)
      ? [...new Set(choiceOptions)] : undefined;
    const type = (field.type ?? '').trim().toLowerCase();
    const container = containers.has(field.name);
    const kind: IntakeField['kind'] = container ? 'file' : field.displayType === 'secureText' ? 'text'
      : field.displayType === 'calendar' && ['', 'text', 'date'].includes(type) ? type === 'date' ? 'date' : 'text'
      : options?.length ? 'select'
      : explicitlyMultiline ? 'textarea'
      : type === 'number' || type === 'date' ? type : /email/i.test(field.name) ? 'email'
      : ONE_LINE_ADDRESS.test(field.name) ? 'text'
      : control.kind === 'textarea' || (field.maxLength === 0 && !/\bcount\s*$/i.test(field.name) && LONG_TEXT_NAME.test(field.name))
        ? 'textarea' : 'text';
    const display: IntakeField['display'] = kind === 'select'
      ? field.displayType === 'checkBox' ? 'checkbox' : field.displayType === 'radioButtons' ? 'radio' : undefined : undefined;
    const input = { id: `field-${index + 1}`, fmFieldName: field.name, label: field.name.slice(0, 200), kind,
      required: field.required === true, helpText: '', maxLength: field.maxLength && field.maxLength > 0 ? Math.min(10000, field.maxLength) : 2000,
      display, options: kind === 'select' ? options : undefined };
    layout.objects.push({ type: 'field', id: randomUUID(), name: input.label, fmFieldName: field.name,
      x: 24, y: 24 + index * 80, width: 560, height: 34, zIndex: index,
      anchors: { top: true, left: true, right: false, bottom: false }, kind: container ? 'container' : 'normal',
      format: kind === 'number' ? 'number' : kind === 'date' ? 'date' : 'text', label: input.label,
      labelPosition: 'top', required: input.required, multiline: kind === 'textarea',
      displayType: kind === 'select' ? display ?? 'dropdown' : 'editBox', options: input.options });
    return input;
  });
  layout.canvas.height = 80 * fields.length + 48;
  const definition = intakeDefinitionSchema.parse({ schemaVersion: 1, id: options.id ?? 'event-registration', environmentId: 'sample',
    layoutId: layout.id, title: copy.title, description: copy.description,
    submitLabel: copy.submitLabel, successMessage: copy.successMessage,
    branding: { organizationName: '', accentColor: '#215EA6' }, fields: inputs });
  return { definition, layout };
}

/** Include previously unchecked source fields so users can select them again without editing JSON. */
export function editableAppFields(definition: IntakeDefinition, layout: LayoutDefinition): IntakeField[] {
  const existing = new Map(definition.fields.map((field) => [field.fmFieldName, field]));
  const fields: IntakeField[] = [...definition.fields];
  const seen = new Set(existing.keys());
  for (const object of layout.objects) {
    // A container is offered too: a file field maps to one.
    if (object.type !== 'field' || seen.has(object.fmFieldName) || !['normal', 'container'].includes(runtimeFieldKind(object))) continue;
    seen.add(object.fmFieldName);
    fields.push({ id: `field-${object.id.replace(/-/g, '')}`, fmFieldName: object.fmFieldName,
      label: (object.label || object.fmFieldName).slice(0, 200), required: object.required, helpText: object.helpText ?? '',
      maxLength: 2000, kind: runtimeFieldKind(object) === 'container' ? 'file' : object.options?.length ? 'select' : object.multiline ? 'textarea' : object.format === 'number' ? 'number' : object.format === 'date' ? 'date' : 'text',
      display: object.options?.length && (object.displayType === 'checkbox' || object.displayType === 'radio') ? object.displayType : undefined,
      options: object.options?.length ? object.options : undefined });
  }
  return fields;
}
