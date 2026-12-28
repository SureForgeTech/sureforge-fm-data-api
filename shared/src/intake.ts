import { z } from 'zod';
import { FIELD_LAYOUT } from './field-standards';
import { migrateLayoutDefinition, layoutDefinitionSchema, type LayoutDefinition } from './layout-schema';
import { layoutFieldKind, numericText, runtimeFieldKind } from './record-edit';

export const INTAKE_SCHEMA_VERSION = 11;
/**
 * Versions 1 and 2 carried no pages: a form from either opens unchanged as one page. Version 1
 * also carried no visibility rules, so a rule that arrives on one is dropped, and the version
 * continues to pin the shape it names. Version 9 adds the page jump; one that arrives on an
 * earlier version is dropped like every other rule those versions never carried. Version 10 adds
 * the omit setting; one that arrives on an earlier version is dropped the same way.
 */
function migrateLegacyIntake(input: unknown): unknown {
  const withoutPages = (document: Record<string, unknown>): Record<string, unknown> => {
    const fields = Array.isArray(document.fields)
      ? (document.fields as Array<Record<string, unknown>>).map((field) => {
        const plain: Record<string, unknown> = { ...field };
        delete plain.pageId;
        return plain;
      })
      : document.fields;
    const plain: Record<string, unknown> = { ...document, fields };
    delete plain.pages;
    return plain;
  };
  const withoutViews = (document: Record<string, unknown>): Record<string, unknown> => {
    const plain: Record<string, unknown> = { ...document };
    delete plain.views;
    return plain;
  };
  const withoutConfirmation = (document: Record<string, unknown>): Record<string, unknown> => {
    const plain: Record<string, unknown> = { ...document };
    delete plain.confirmation;
    return plain;
  };
  const withoutPostSubmit = (document: Record<string, unknown>): Record<string, unknown> => {
    const plain: Record<string, unknown> = { ...document };
    delete plain.postSubmitScript;
    return plain;
  };
  if (input && typeof input === 'object' && !Array.isArray(input)
    && (input as Record<string, unknown>).schemaVersion === 6) {
    // Version 6 carried no post-submission script: one that arrives on it is not part of that
    // contract. The document lands on the version it migrates to, like every other step - a
    // saved app of version 6 must keep opening.
    const plain: Record<string, unknown> = { ...(input as Record<string, unknown>) };
    delete plain.postSubmitScript;
    return { ...plain, schemaVersion: INTAKE_SCHEMA_VERSION };
  }
  if (input && typeof input === 'object' && !Array.isArray(input)
    && (input as Record<string, unknown>).schemaVersion === 5) {
    // Version 5 carried no file field: one that arrives on it is not part of that contract.
    const fields = Array.isArray((input as Record<string, unknown>).fields)
      ? (input as { fields: Array<Record<string, unknown>> }).fields.map((field) => {
        const plain: Record<string, unknown> = { ...field };
        if (plain.kind === 'file') plain.kind = 'text';
        delete plain.maxBytes;
        delete plain.accept;
        return plain;
      })
      : (input as Record<string, unknown>).fields;
    const stripped = withoutPostSubmit(input as Record<string, unknown>);
    return { ...stripped, fields, schemaVersion: INTAKE_SCHEMA_VERSION };
  }
  if (input && typeof input === 'object' && !Array.isArray(input)
    && (input as Record<string, unknown>).schemaVersion === 4) {
    // Version 4 carried no confirmation: one that arrives on it is not part of that contract.
    return { ...withoutConfirmation(input as Record<string, unknown>), schemaVersion: INTAKE_SCHEMA_VERSION };
  }
  if (input && typeof input === 'object' && !Array.isArray(input)
    && (input as Record<string, unknown>).schemaVersion === 3) {
    // Version 3 carried no views: a view that arrives on one is not part of that contract.
    return { ...withoutPostSubmit(withoutConfirmation(withoutViews(input as Record<string, unknown>))), schemaVersion: INTAKE_SCHEMA_VERSION };
  }
  if (input && typeof input === 'object' && !Array.isArray(input)
    && (input as Record<string, unknown>).schemaVersion === 2) {
    // Version 2 carried no pages either: a page that arrives on one is not part of that contract.
    return { ...withoutConfirmation(withoutViews(withoutPages(input as Record<string, unknown>))), schemaVersion: INTAKE_SCHEMA_VERSION };
  }
  if (input && typeof input === 'object' && !Array.isArray(input)
    && (input as Record<string, unknown>).schemaVersion === 1) {
    const dropped = withoutConfirmation(withoutViews(withoutPages(input as Record<string, unknown>)));
    const fields = Array.isArray(dropped.fields)
      ? (dropped.fields as Array<Record<string, unknown>>).map((field) => {
        const plain: Record<string, unknown> = { ...field };
        delete plain.showWhen;
        return plain;
      })
      : dropped.fields;
    return { ...dropped, fields, schemaVersion: INTAKE_SCHEMA_VERSION };
  }
  return input;
}
/** Older contracts cannot carry related groups, input validation rules or page jumps. */
function migrateIntake(input: unknown, context: z.core.$RefinementCtx): unknown {
  if (input && typeof input === 'object' && !Array.isArray(input)) {
    const document = input as Record<string, unknown>;
    if (typeof document.schemaVersion === 'number' && document.schemaVersion <= 10) {
      const views = document.views as { list?: { access?: unknown }; detail?: { access?: unknown } } | undefined;
      // Never strip newer customer settings: defaulting access to public would expose private records.
      if (views && (Object.hasOwn(views, 'customerEmailFieldId') || views.list?.access === 'customer' || views.detail?.access === 'customer')) {
        context.addIssue({ code: 'custom', path: ['schemaVersion'], message: 'Customer record settings require form schema version 11.' });
        return input;
      }
      // Version 11 adds the signature: on an earlier version the field stays the file upload it was.
      const fields = Array.isArray(document.fields) ? (document.fields as unknown[]).map((field) => {
        if (!field || typeof field !== 'object' || Array.isArray(field) || !('signature' in field)) return field;
        const clean = { ...(field as Record<string, unknown>) };
        delete clean.signature;
        return clean;
      }) : document.fields;
      if (document.schemaVersion === 10) return { ...document, fields, schemaVersion: INTAKE_SCHEMA_VERSION };
      input = { ...document, fields };
    }
    if (typeof document.schemaVersion === 'number' && document.schemaVersion >= 1 && document.schemaVersion <= 9) {
      const plain = { ...(input as Record<string, unknown>) };
      // Version 10 adds the omit setting: one that arrives on an earlier version is not part of
      // that contract, so it is dropped while the field itself stays as it was saved.
      if (Array.isArray(plain.fields)) {
        plain.fields = (plain.fields as Array<unknown>).map((field) => {
          if (!field || typeof field !== 'object' || Array.isArray(field)) return field;
          const clean = { ...(field as Record<string, unknown>) };
          delete clean.omitFromWrite;
          return clean;
        });
      }
      // Version 9 adds the page jump: one that arrives on an earlier version is not part of
      // that contract, so it is dropped while the pages themselves stay as they were saved.
      if (document.schemaVersion <= 8 && Array.isArray(plain.pages)) {
        plain.pages = (plain.pages as Array<unknown>).map((page) => {
          if (!page || typeof page !== 'object' || Array.isArray(page) || !('branch' in page)) return page;
          const clean = { ...(page as Record<string, unknown>) };
          delete clean.branch;
          return clean;
        });
      }
      // A staff dashboard is newer than every contract through version 8, a staff timeline
      // with it, and a staff calendar is newer than version 9.
      if (document.schemaVersion <= 8) delete plain.staffDashboard;
      if (document.schemaVersion <= 8) delete plain.staffTimeline;
      if (document.schemaVersion <= 9) delete plain.staffCalendar;
      if (document.schemaVersion <= 7) {
        delete plain.related;
        if (Array.isArray(plain.fields)) {
          plain.fields = plain.fields.map((field: unknown) => {
            if (!field || typeof field !== 'object' || Array.isArray(field)) return field;
            const legacyField = { ...field } as Record<string, unknown>;
            delete legacyField.validation;
            delete legacyField.readOnly;
            return legacyField;
          });
        }
      }
      return document.schemaVersion >= 7 ? { ...plain, schemaVersion: INTAKE_SCHEMA_VERSION } : migrateLegacyIntake(plain);
    }
  }
  return input;
}
const inputId = z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/);
const email = z.email();
const intakeFieldBase = z.strictObject({
  id: inputId,
  fmFieldName: z.string().min(1).max(1024),
  label: z.string().min(1).max(200),
  kind: z.enum(['text', 'email', 'number', 'date', 'textarea', 'select', 'file']),
  required: z.boolean().default(false),
  masked: z.literal(true).optional(),
  helpText: z.string().max(1000).default(''),
  maxLength: z.number().int().min(1).max(10000).default(2000),
  display: z.enum(['dropdown', 'radio', 'checkbox']).optional(),
  options: z.array(z.string().min(1).max(200)).min(1).max(100).optional(),
  /**
   * Show this field only while another field equals a value - one dependency level, no cycles.
   * The comparison is exact, whitespace included: the rule and the answer must match as typed.
   */
  showWhen: z.strictObject({
    fieldId: inputId,
    equals: z.string().max(200).default('')
  }).optional(),
  /** The page this field is on. Absent when the form has no pages: the form is one page. */
  pageId: inputId.optional(),
  /** A file field's bounds, set by the developer and enforced on the server. */
  maxBytes: z.number().int().min(1).max(10 * 1024 * 1024).optional(),
  accept: z.array(z.string().min(1).max(32)).max(20).optional()
});
const intakeFieldSchema = intakeFieldBase.extend({
  /**
   * Ask for a signature instead of a file. It is a file field in every other way: the picture
   * goes to a container field, and it never appears on a public or customer page.
   */
  signature: z.literal(true).optional(),
  validation: z.enum(['nonnegative-integer', 'today-or-later']).optional(),
  /**
   * Check this answer, then leave it out of the write. The value is validated like every other
   * answer, but the FileMaker field never receives it, and no mail or script follow-up carries
   * it. Only a text field may be left out, and never a required one: the record needs it.
   */
  omitFromWrite: z.literal(true).optional(),
  /**
   * Lock this field in the staff editor: always, or while another field of the form equals a
   * value. The server refuses a change while the stored or the proposed state is locked. This is
   * an editor rule; it does not change what the FileMaker account is allowed to do.
   */
  readOnly: z
    .union([
      z.literal('always'),
      z.strictObject({ fieldId: inputId, equals: z.string().max(200).default('') })
    ])
    .optional()
}).superRefine((field, context) => {
  if ((field.validation === 'nonnegative-integer' && field.kind !== 'number')
    || (field.validation === 'today-or-later' && field.kind !== 'date')) {
    context.addIssue({ code: 'custom', path: ['validation'], message: 'The validation rule must match the input type.' });
  }
  if (field.masked && field.kind !== 'text') {
    context.addIssue({ code: 'custom', path: ['masked'], message: 'Only text fields can be masked.' });
  }
  if (field.omitFromWrite && field.kind !== 'text') {
    context.addIssue({ code: 'custom', path: ['omitFromWrite'], message: 'Only a text field can be left out of the write.' });
  }
  if (field.omitFromWrite && field.required) {
    context.addIssue({ code: 'custom', path: ['omitFromWrite'], message: 'A required field cannot be left out of the write: the record needs it.' });
  }
  if (field.display === 'checkbox' && field.options?.some((option) => /[\r\n]/.test(option))) {
    context.addIssue({ code: 'custom', path: ['options'], message: 'A checkbox choice cannot contain a line break.' });
  }
  if (field.display !== undefined && field.kind !== 'select') {
    context.addIssue({ code: 'custom', path: ['display'], message: 'Only selections have a choice display style.' });
  }
  if (field.kind === 'select' && !field.options) {
    context.addIssue({ code: 'custom', path: ['options'], message: 'A selection needs allowed options.' });
  }
  if (field.options && (field.kind !== 'select' || new Set(field.options).size !== field.options.length)) {
    context.addIssue({ code: 'custom', path: ['options'], message: 'Only selections have options, and each option must be unique.' });
  }
  if (field.kind === 'file' && field.options) {
    context.addIssue({ code: 'custom', path: ['options'], message: 'A file field has no choices.' });
  }
  if (field.kind !== 'file' && (field.maxBytes !== undefined || field.accept !== undefined)) {
    context.addIssue({ code: 'custom', path: ['maxBytes'], message: 'Only a file field carries size and type bounds.' });
  }
  if (field.signature && (field.kind !== 'file' || field.maxBytes !== undefined || field.accept !== undefined)) {
    context.addIssue({ code: 'custom', path: ['signature'], message: 'A signature is a file field without size or type bounds of its own.' });
  }
});

const relatedFieldSchema = intakeFieldBase.omit({ showWhen: true, pageId: true, maxBytes: true, accept: true }).extend({
  kind: z.enum(['text', 'email', 'number', 'date', 'textarea', 'select'])
}).superRefine((field, context) => {
  if (field.masked && field.kind !== 'text') {
    context.addIssue({ code: 'custom', path: ['masked'], message: 'Only text fields can be masked.' });
  }
  if (field.display === 'checkbox' && field.options?.some((option) => /[\r\n]/.test(option))) {
    context.addIssue({ code: 'custom', path: ['options'], message: 'A checkbox choice cannot contain a line break.' });
  }
  if (field.display !== undefined && field.kind !== 'select') {
    context.addIssue({ code: 'custom', path: ['display'], message: 'Only selections have a choice display style.' });
  }
  if (field.kind === 'select' && !field.options) context.addIssue({ code: 'custom', path: ['options'], message: 'A selection needs allowed options.' });
  if (field.options && (field.kind !== 'select' || new Set(field.options).size !== field.options.length)) {
    context.addIssue({ code: 'custom', path: ['options'], message: 'Only selections have options, and each option must be unique.' });
  }
});
const relatedGroupSchema = z.strictObject({
  id: inputId,
  portal: z.string().min(1).max(1024),
  /** Named portal objects may differ from their related table occurrence. Keep both exact names. */
  tableOccurrence: z.string().min(1).max(1024).optional(),
  label: z.string().min(1).max(200),
  helpText: z.string().max(1000).default(''),
  minRows: z.number().int().min(0).max(10).default(0),
  maxRows: z.number().int().min(1).max(20).default(5),
  pageId: inputId.optional(),
  fields: z.array(relatedFieldSchema).min(1).max(10)
}).superRefine((group, context) => {
  if (group.maxRows < group.minRows) context.addIssue({ code: 'custom', path: ['maxRows'], message: 'The maximum must allow the minimum number of rows.' });
  const ids = new Set<string>();
  const names = new Set<string>();
  group.fields.forEach((field, index) => {
    const prefix = `${group.tableOccurrence ?? group.portal}::`;
    if (!field.fmFieldName.startsWith(prefix) || field.fmFieldName.length === prefix.length) {
      context.addIssue({ code: 'custom', path: ['fields', index, 'fmFieldName'], message: 'A related field must belong to this portal.' });
    }
    if (ids.has(field.id) || names.has(field.fmFieldName)) context.addIssue({ code: 'custom', path: ['fields', index], message: 'Map each related input and field once.' });
    ids.add(field.id); names.add(field.fmFieldName);
  });
});

/**
 * One record rule: a mapped field must equal a value. The server applies these to every record
 * it returns - the browser cannot widen them.
 */
const recordRuleSchema = z.strictObject({
  fieldId: inputId,
  equals: z.string().max(200).default('')
});

const portalViewSchema = z.strictObject({
  /** The fields the page may show: a subset of the form's own mapping, and nothing else. */
  fields: z.array(inputId).min(1).max(20),
  /** Only records matching every rule are read or shown. */
  filter: z.array(recordRuleSchema).max(5).default([]),
  /** Who may open the page: anyone with the link, staff, or customers viewing their own records. */
  access: z.enum(['public', 'staff', 'customer']).default('public')
});

const intakePageSchema = z.strictObject({
  id: inputId,
  title: z.string().max(120).default(''),
  description: z.string().max(1000).default(''),
  /**
   * One optional answer-based jump: when this page's own single-choice input equals the
   * configured choice, the visitor continues at a later page instead of the next one. Any
   * other answer - or none - walks on in order, so a form without a jump behaves exactly as
   * it did before this field existed. The three parts are validated together: a rule whose
   * input, choice or target page is moved or deleted is refused at save with the part that
   * broke.
   */
  branch: z.strictObject({
    /** The single-choice input that decides, always shown on this same page. */
    fieldId: inputId,
    /** The exact choice that triggers the jump; one of that input's listed choices. */
    equals: z.string().max(200),
    /** A later page of this form: only forward jumps are valid, so the walk always ends. */
    targetPageId: inputId
  }).optional()
});

/** Additive form contract: references an existing FM Web layout, with no credentials or upstream URL. */
export const intakeDefinitionSchema = z.preprocess(migrateIntake, z.strictObject({
  schemaVersion: z.literal(INTAKE_SCHEMA_VERSION),
  id: inputId,
  layoutId: z.uuid(),
  environmentId: inputId,
  title: z.string().min(1).max(160),
  description: z.string().max(2000).default(''),
  submitLabel: z.string().min(1).max(80).default('Submit'),
  successMessage: z.string().min(1).max(1000).default('Your submission was received.'),
  branding: z.strictObject({
    organizationName: z.string().max(120).default(''),
    accentColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).default('#215EA6')
  }).optional(),
  fields: z.array(intakeFieldSchema).min(1).max(100),
  related: z.array(relatedGroupSchema).max(5).optional(),
  /**
   * The form's pages in display order; a field belongs to one of them and keeps its place in
   * `fields`, which stays the order of the answers. Omitted, the form is one page.
   */
  pages: z.array(intakePageSchema).min(1).max(20).optional(),
  /**
   * What the pages may do with records. Omitted, visitors add records and staff change them.
   * 'no-new' turns the public form off: the pages show the records FileMaker already holds, and
   * staff who may edit still can. 'read-only' turns off staff changes as well. The server refuses
   * both on every route; hiding a button is never the only guard.
   */
  recordUse: z.enum(['no-new', 'read-only']).optional(),
  /**
   * The portal's record pages: a list of records and one record's detail, over the fields the
   * developer allows. Omitted, the portal is the form alone.
   */
  views: z.strictObject({
    list: portalViewSchema.extend({ pageSize: z.number().int().min(1).max(100).default(20) }).optional(),
    detail: portalViewSchema.optional(),
    customerEmailFieldId: inputId.optional()
  }).optional(),
  /**
   * The staff grid: an opt-in spreadsheet beside the staff list, for this form alone. The author
   * picks the columns by their exact FileMaker field names, in display order. A column may name a
   * field the form does not map - a FileMaker calculation shows in it and can only ever show.
   * Omitted, the staff area is the list it has always been.
   */
  staffGrid: z.strictObject({
    columns: z.array(z.string().min(1).max(1024)).min(1).max(20)
      .refine((columns) => new Set(columns).size === columns.length, { message: 'Each column may be chosen once.' })
  }).optional(),
  /**
   * An opt-in staff dashboard over this form's layout: one mapped Number field to sum and one
   * mapped field to group by, plus an optional exact-match filter on a mapped field. The server
   * aggregates the complete authorized read and returns only the totals and groups. Omitted, no
   * dashboard is offered.
   */
  staffDashboard: z.strictObject({
    sumFieldId: inputId,
    groupFieldId: inputId,
    filterFieldId: inputId.optional()
  }).optional(),
  /**
   * An opt-in read-only staff timeline over this form's layout: a mapped label field and two
   * distinct mapped Date fields for the start and end of each span. Omitted, no timeline is shown.
   */
  staffTimeline: z.strictObject({
    labelFieldId: inputId,
    startFieldId: inputId,
    endFieldId: inputId
  }).optional(),
  /**
   * An opt-in staff month calendar over this form's layout: a mapped label field, a mapped Date
   * field for the event start and an optional different mapped Date field for the end. Omitted,
   * no calendar is offered. An event without an end occupies its start day.
   */
  staffCalendar: z.strictObject({
    labelFieldId: inputId,
    startFieldId: inputId,
    endFieldId: inputId.optional()
  }).optional(),
  /**
   * The confirmation email to the visitor: which field carries their address, and what the
   * message says. {fieldId} in either line is replaced with the submitted value. Omitted, no
   * email is sent.
   */
  confirmation: z.strictObject({
    addressFieldId: inputId,
    subject: z.string().min(1).max(200),
    body: z.string().min(1).max(5000)
  }).optional(),
  /**
   * The one approved FileMaker script the deployment runs after an accepted submission. The
   * name lives here and nowhere else: no request can name a script. Omitted, nothing runs.
   */
  postSubmitScript: z.strictObject({
    name: z.string().min(1).max(100).regex(/^[^\r\n\0]+$/, 'A script name may not contain a line break.')
  }).optional()
}).superRefine((definition, context) => {
  const ids = new Set<string>();
  const views = definition.views;
  if (definition.recordUse) {
    if (definition.confirmation) {
      context.addIssue({ code: 'custom', path: ['confirmation'], message: 'A page that does not accept new records cannot send a confirmation email.' });
    }
    if (definition.postSubmitScript) {
      context.addIssue({ code: 'custom', path: ['postSubmitScript'], message: 'A page that does not accept new records cannot run a script after a submission.' });
    }
  }
  const accesses = [views?.list?.access, views?.detail?.access];
  const customer = accesses.includes('customer');
  const ownerId = views?.customerEmailFieldId;
  if (customer && !ownerId) {
    context.addIssue({ code: 'custom', path: ['views', 'customerEmailFieldId'], message: 'Choose a customer email field for customer record pages.' });
  }
  if (!customer && ownerId !== undefined) {
    context.addIssue({ code: 'custom', path: ['views', 'customerEmailFieldId'], message: 'A customer email field requires a customer record page.' });
  }
  if (ownerId !== undefined) {
    const owner = definition.fields.find((field) => field.id === ownerId);
    if (owner?.kind !== 'email' || owner.omitFromWrite) {
      context.addIssue({ code: 'custom', path: ['views', 'customerEmailFieldId'], message: 'Choose an email field of this form that is saved to FileMaker.' });
    }
  }
  if (customer && accesses.includes('public')) {
    context.addIssue({ code: 'custom', path: ['views'], message: 'A customer record page cannot be paired with a public record page.' });
  }
  const names = new Set<string>();
  definition.fields.forEach((field, index) => {
    if (ids.has(field.id) || names.has(field.fmFieldName)) {
      context.addIssue({ code: 'custom', path: ['fields', index], message: 'Each input and FileMaker field must be mapped once.' });
    }
    ids.add(field.id);
    names.add(field.fmFieldName);
  });
  const portals = new Set<string>();
  (definition.related ?? []).forEach((group, index) => {
    if (ids.has(group.id) || portals.has(group.portal)) context.addIssue({ code: 'custom', path: ['related', index], message: 'Each input and portal must be mapped once.' });
    ids.add(group.id); portals.add(group.portal);
    group.fields.forEach((field, fieldIndex) => {
      if (names.has(field.fmFieldName)) context.addIssue({ code: 'custom', path: ['related', index, 'fields', fieldIndex], message: 'Each FileMaker field must be mapped once.' });
      names.add(field.fmFieldName);
    });
  });
  const pageIds = new Set<string>();
  (definition.pages ?? []).forEach((page, index) => {
    if (pageIds.has(page.id)) {
      context.addIssue({ code: 'custom', path: ['pages', index], message: 'Each page needs its own identifier.' });
    }
    pageIds.add(page.id);
  });
  definition.fields.forEach((field, index) => {
    if (!definition.pages && field.pageId) {
      context.addIssue({ code: 'custom', path: ['fields', index, 'pageId'], message: 'A field can name a page only when the form has pages.' });
    } else if (definition.pages && !field.pageId) {
      context.addIssue({ code: 'custom', path: ['fields', index, 'pageId'], message: 'A field must name the page it is on.' });
    } else if (field.pageId && !pageIds.has(field.pageId)) {
      context.addIssue({ code: 'custom', path: ['fields', index, 'pageId'], message: 'A field must belong to a page this form defines.' });
    }
  });
  (definition.related ?? []).forEach((group, index) => {
    if (definition.pages ? !group.pageId || !pageIds.has(group.pageId) : group.pageId !== undefined) {
      context.addIssue({ code: 'custom', path: ['related', index, 'pageId'], message: 'A related group must follow the form’s page rules.' });
    }
  });
  (definition.pages ?? []).forEach((page, index) => {
    if (!(definition.related ?? []).some((group) => group.pageId === page.id) && !definition.fields.some((field) => field.pageId === page.id)) {
      context.addIssue({ code: 'custom', path: ['pages', index], message: 'Every page needs at least one field.' });
    }
  });
  // A page's jump is validated as a whole: the controlling input, the choice that triggers it
  // and the later page it lands on must all still hold together. Moving or deleting any one of
  // them refuses the save and names the part that broke, so the rule can never be saved in a
  // shape the walk could not follow.
  const pageOrder = new Map<string, number>();
  (definition.pages ?? []).forEach((page, index) => pageOrder.set(page.id, index));
  (definition.pages ?? []).forEach((page, index) => {
    const jump = page.branch;
    if (!jump) return;
    const name = page.title.trim() || `Page ${index + 1}`;
    const controller = definition.fields.find((field) => field.id === jump.fieldId);
    if (!controller || controller.kind !== 'select' || controller.display === 'checkbox'
      || controller.pageId !== page.id || controller.showWhen) {
      context.addIssue({ code: 'custom', path: ['pages', index, 'branch', 'fieldId'],
        message: `The jump on “${name}” must name a single-choice input of the same page that is always shown.` });
    } else if (!controller.options?.includes(jump.equals)) {
      context.addIssue({ code: 'custom', path: ['pages', index, 'branch', 'equals'],
        message: `The jump on “${name}” must use one of that input’s listed choices.` });
    }
    const target = pageOrder.get(jump.targetPageId);
    if (target === undefined || target <= index) {
      context.addIssue({ code: 'custom', path: ['pages', index, 'branch', 'targetPageId'],
        message: `The jump on “${name}” must target a later page of this form.` });
    }
  });
  // The confirmation writes to the address a field of this form carries - never to an address
  // named anywhere else.
  if (definition.confirmation && !definition.fields.some((field) => field.id === definition.confirmation!.addressFieldId)) {
    context.addIssue({ code: 'custom', path: ['confirmation', 'addressFieldId'], message: 'The confirmation address must come from a field of this form.' });
  }
  // An address that is left out of the write is no address: the confirmation would stop
  // without ever saying why.
  if (definition.confirmation && definition.fields.some((field) => field.id === definition.confirmation!.addressFieldId && field.omitFromWrite)) {
    context.addIssue({ code: 'custom', path: ['confirmation', 'addressFieldId'], message: 'The confirmation address cannot be left out of the write.' });
  }
  // A record view shows fields of this form's mapping and nothing else, and its rules point at
  // them too: the allowlist is decided here, and the server enforces it.
  for (const name of ['list', 'detail'] as const) {
    const view = definition.views?.[name];
    if (!view) continue;
    const path = `views.${name}` as const;
    view.fields.forEach((fieldId, index) => {
      const named = definition.fields.find((field) => field.id === fieldId);
      if (!named) {
        context.addIssue({ code: 'custom', path: [path, 'fields', index], message: 'A record view may show only fields of this form.' });
      } else if (named.kind === 'file') {
        // A file is never on a public page: the view may not show it, whatever is ticked.
        // Staff reach it through the staff area alone.
        context.addIssue({ code: 'custom', path: [path, 'fields', index], message: 'A file field cannot be shown on a record page.' });
      }
      if (view.fields.indexOf(fieldId) !== index) {
        context.addIssue({ code: 'custom', path: [path, 'fields', index], message: 'Each field may be shown once.' });
      }
    });
    view.filter.forEach((rule, index) => {
      if (!definition.fields.some((field) => field.id === rule.fieldId)) {
        context.addIssue({ code: 'custom', path: [path, 'filter', index], message: 'A record rule must name a field of this form.' });
      }
    });
  }
  // Visibility rules point at a plain field: one dependency level keeps the form's shape
  // decidable without walking a graph, and rules cannot reference themselves or each other.
  definition.fields.forEach((field, index) => {
    const rule = field.showWhen;
    if (!rule) return;
    const target = definition.fields.find((candidate) => candidate.id === rule.fieldId);
    if (!target || target.id === field.id) {
      context.addIssue({ code: 'custom', path: ['fields', index, 'showWhen', 'fieldId'], message: 'A visibility rule must name another field of this form.' });
    } else if (target.showWhen) {
      context.addIssue({ code: 'custom', path: ['fields', index, 'showWhen', 'fieldId'], message: 'A visibility rule must name a field that is always shown.' });
    }
  });
  // A read-only rule names another field of this form: it can never lock a field by itself.
  definition.fields.forEach((field, index) => {
    const rule = field.readOnly;
    if (!rule || rule === 'always') return;
    const target = definition.fields.find((candidate) => candidate.id === rule.fieldId);
    if (!target || target.id === field.id) {
      context.addIssue({ code: 'custom', path: ['fields', index, 'readOnly', 'fieldId'], message: 'A read-only rule must name another field of this form.' });
    }
  });
  // A staff dashboard sums a mapped Number field and groups and filters by mapped non-file fields.
  if (definition.staffDashboard) {
    const dashboard = definition.staffDashboard;
    const sum = definition.fields.find((field) => field.id === dashboard.sumFieldId);
    if (!sum || sum.kind !== 'number') {
      context.addIssue({ code: 'custom', path: ['staffDashboard', 'sumFieldId'], message: 'A staff dashboard must sum a Number field of this form.' });
    }
    const group = definition.fields.find((field) => field.id === dashboard.groupFieldId);
    if (!group || group.kind === 'file') {
      context.addIssue({ code: 'custom', path: ['staffDashboard', 'groupFieldId'], message: 'A staff dashboard must group by a non-file field of this form.' });
    }
    if (dashboard.filterFieldId !== undefined) {
      const filter = definition.fields.find((field) => field.id === dashboard.filterFieldId);
      if (!filter || filter.kind === 'file') {
        context.addIssue({ code: 'custom', path: ['staffDashboard', 'filterFieldId'], message: 'A staff dashboard filter must name a non-file field of this form.' });
      }
    }
  }
  // A staff timeline labels each span with a mapped non-file field and two distinct Date fields.
  if (definition.staffTimeline) {
    const timeline = definition.staffTimeline;
    const label = definition.fields.find((field) => field.id === timeline.labelFieldId);
    if (!label || label.kind === 'file') {
      context.addIssue({ code: 'custom', path: ['staffTimeline', 'labelFieldId'], message: 'A staff timeline must label spans with a non-file field of this form.' });
    }
    const start = definition.fields.find((field) => field.id === timeline.startFieldId);
    if (!start || start.kind !== 'date') {
      context.addIssue({ code: 'custom', path: ['staffTimeline', 'startFieldId'], message: 'A staff timeline must start on a Date field of this form.' });
    }
    const end = definition.fields.find((field) => field.id === timeline.endFieldId);
    if (!end || end.kind !== 'date' || end.id === timeline.startFieldId) {
      context.addIssue({ code: 'custom', path: ['staffTimeline', 'endFieldId'], message: 'A staff timeline must end on a different Date field of this form.' });
    }
  }
  // A staff calendar labels events with a mapped non-file field, starts on a Date field and
  // optionally ends on a different Date field.
  if (definition.staffCalendar) {
    const calendar = definition.staffCalendar;
    const label = definition.fields.find((field) => field.id === calendar.labelFieldId);
    if (!label || label.kind === 'file') {
      context.addIssue({ code: 'custom', path: ['staffCalendar', 'labelFieldId'], message: 'A staff calendar must label events with a non-file field of this form.' });
    }
    const start = definition.fields.find((field) => field.id === calendar.startFieldId);
    if (!start || start.kind !== 'date') {
      context.addIssue({ code: 'custom', path: ['staffCalendar', 'startFieldId'], message: 'A staff calendar must start events on a Date field of this form.' });
    }
    if (calendar.endFieldId !== undefined) {
      const end = definition.fields.find((field) => field.id === calendar.endFieldId);
      if (!end || end.kind !== 'date' || end.id === calendar.startFieldId) {
        context.addIssue({ code: 'custom', path: ['staffCalendar', 'endFieldId'], message: 'A staff calendar must end events on a different Date field of this form.' });
      }
    }
  }
}));

export type IntakeDefinition = z.infer<typeof intakeDefinitionSchema>;

/** Whether a visitor may add a record through this form. */
export function acceptsNewRecords(definition: Pick<IntakeDefinition, 'recordUse'>): boolean {
  return definition.recordUse === undefined;
}

/** Whether staff who may edit can change a record through this form. */
export function allowsStaffChanges(definition: Pick<IntakeDefinition, 'recordUse'>): boolean {
  return definition.recordUse !== 'read-only';
}
export type IntakeField = IntakeDefinition['fields'][number];
export type IntakeRelatedGroup = NonNullable<IntakeDefinition['related']>[number];
export type IntakePortalData = Record<string, Array<Record<string, string | number>>>;
export type IntakeRelatedRecords = Record<string, Array<{ recordId: string; values: Record<string, string> }>>;
export interface IntakeValidationError {
  fieldId?: string;
  code: 'shape' | 'unknown' | 'required' | 'type' | 'length' | 'value';
  message: string;
}
export type IntakeValidationResult =
  | { valid: true; fieldData: Record<string, string | number>; portalData?: IntakePortalData }
  | { valid: false; errors: IntakeValidationError[] };

export interface IntakePage {
  id: string;
  title: string;
  description: string;
  fields: IntakeField[];
}

/**
 * The form's pages in display order. A form that carries no pages - every saved app before
 * version 3, and any single-page form since - is one page holding every field in order.
 */
export function intakePages(definition: IntakeDefinition): IntakePage[] {
  const form = intakeDefinitionSchema.parse(definition);
  if (!form.pages) return [{ id: 'page-1', title: '', description: '', fields: form.fields }];
  return form.pages.map((page) => ({ ...page, fields: form.fields.filter((field) => field.pageId === page.id) }));
}

/**
 * The pages these answers reach, in display order. The walk starts at the first page; a page
 * whose jump matches continues at its target instead of the next page, and every other answer
 * walks on in order. Targets are validated as later pages, so the walk always ends.
 *
 * This is the ONE path calculation. The browser shows these pages in this order and moves Back
 * through them, and the final submission validates and writes only what they reach - so a page
 * one skips is a page the other refuses, and they cannot disagree. A form without pages walks
 * its single page, exactly as it did before jumps existed.
 */
export function intakePath(definition: IntakeDefinition, values: Record<string, unknown>): IntakePage[] {
  const form = intakeDefinitionSchema.parse(definition);
  const pages = intakePages(form);
  const path: IntakePage[] = [];
  for (let index = 0; index < pages.length;) {
    const page = pages[index]!;
    path.push(page);
    const jump = form.pages?.[index]?.branch;
    const target = jump ? pages.findIndex((candidate) => candidate.id === jump.targetPageId) : -1;
    const controller = jump ? form.fields.find((field) => field.id === jump.fieldId) : undefined;
    index = jump && controller && target > index
      && intakeValueMatches(controller, values[jump.fieldId], jump.equals) ? target : index + 1;
  }
  return path;
}

/**
 * The fields a set of answers hides: a rule whose controlling field does not equal its value.
 * A hidden field is never required and the form omits it from the submission; a value offered
 * for it anyway (the staff edit keeps what was stored) is validated and written like any other.
 */
export function hiddenFieldIds(definition: IntakeDefinition, values: Record<string, unknown>): Set<string> {
  const form = intakeDefinitionSchema.parse(definition);
  const hidden = new Set<string>();
  const reached = form.pages?.some((page) => page.branch) ? reachableInputIds(form, values) : undefined;
  for (const field of form.fields) {
    const rule = field.showWhen;
    if (rule && ((reached && !reached.has(rule.fieldId))
      || !intakeValueMatches(form.fields.find((candidate) => candidate.id === rule.fieldId),
        values[rule.fieldId], rule.equals))) hidden.add(field.id);
  }
  return hidden;
}

/**
 * A number field is stored as a double, so its readback is the canonical decimal text of that
 * double. Validated field data can still hold raw text when JSON cannot keep the exact decimal
 * value, so both sides compare by that stored text. An empty answer is not zero.
 */
function canonicalNumberText(value: unknown): unknown {
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : value;
  if (typeof value !== 'string' || value.trim() === '') return value;
  const number = Number(value);
  return Number.isFinite(number) ? String(number) : value;
}

/** Checkbox answers hold exact choices on separate lines; every other answer matches as a whole. */
export function intakeValueMatches(field: Pick<IntakeField, 'kind' | 'display'> | undefined, value: unknown, equals: string): boolean {
  return field?.kind === 'select' && field.display === 'checkbox' && typeof value === 'string'
    ? value.split(/\r\n|\r|\n/).includes(equals) : value === equals;
}

/**
 * The inputs - fields and related groups - these answers reach: only what the path walk
 * visits. A skipped page's inputs are absent, so the browser leaves them out of the write and
 * a crafted request cannot smuggle them back in. A form without pages reaches all of them,
 * exactly as before.
 */
export function reachableInputIds(definition: IntakeDefinition, values: Record<string, unknown>): Set<string> {
  const form = intakeDefinitionSchema.parse(definition);
  if (!form.pages) {
    return new Set([...form.fields.map((field) => field.id), ...(form.related ?? []).map((group) => group.id)]);
  }
  const reached = new Set(intakePath(form, values).map((page) => page.id));
  return new Set([
    ...form.fields.filter((field) => field.pageId !== undefined && reached.has(field.pageId)).map((field) => field.id),
    ...(form.related ?? []).filter((group) => group.pageId !== undefined && reached.has(group.pageId)).map((group) => group.id)
  ]);
}

/**
 * Whether a staff field is locked by its own read-only rule in one state of a record. The
 * renderer marks the field and the server decides; both call this.
 */
export function fieldReadOnly(
  field: Pick<IntakeField, 'readOnly'>,
  controller: Pick<IntakeField, 'kind' | 'display'> | undefined,
  controllerValue: unknown
): boolean {
  const rule = field.readOnly;
  if (!rule) return false;
  if (rule === 'always') return true;
  if (controller?.kind === 'number') return canonicalNumberText(controllerValue) === canonicalNumberText(rule.equals);
  return intakeValueMatches(controller, controllerValue, rule.equals);
}

/**
 * The staff-edit fields that are locked in the stored or the proposed state and would change.
 * A caller refuses those changes; an unchanged locked value is left out of the patch.
 */
export function lockedStaffFields(
  definition: IntakeDefinition,
  stored: Readonly<Record<string, unknown>>,
  proposed: Readonly<Record<string, unknown>>
): IntakeField[] {
  const byId = new Map(definition.fields.map((field) => [field.id, field]));
  const next = { ...stored, ...proposed };
  return definition.fields.filter((field) => {
    const rule = field.readOnly;
    // A file is not data in a staff edit: it cannot change through this path.
    if (!rule || field.kind === 'file' || !Object.hasOwn(proposed, field.fmFieldName)) return false;
    const controller = rule === 'always' ? undefined : byId.get(rule.fieldId);
    const locked = (values: Readonly<Record<string, unknown>>) =>
      fieldReadOnly(field, controller, controller ? values[controller.fmFieldName] : undefined);
    const changed =
      String(proposed[field.fmFieldName] ?? '') !== String(stored[field.fmFieldName] ?? '');
    return changed && (locked(stored) || locked(next));
  });
}

/** Migrate an authored source while keeping its referenced identity and legacy access hints. */
export function migrateIntakeSource(definition: IntakeDefinition, input: unknown): LayoutDefinition {
  const form = intakeDefinitionSchema.parse(definition);
  const layout = migrateLayoutDefinition(input);
  const raw = input && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : {};
  if (raw.schemaVersion === undefined || raw.schemaVersion === 0) {
    if (raw.id !== undefined && raw.id !== form.layoutId) throw new Error('The legacy source belongs to a different layout.');
    // The legacy migration creates an id; the confined source filename already supplies the stable reference here.
    layout.id = form.layoutId;
    const fields = Array.isArray(raw.objects) ? raw.objects : [];
    const access = new Map<string, ReturnType<typeof runtimeFieldKind>>();
    const text = (value: unknown): string | undefined => typeof value === 'string' ? value : undefined;
    for (const entry of fields) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
      const original = entry as Record<string, unknown>;
      if (typeof original.fmFieldName !== 'string') continue;
      const metadata = original.metadata && typeof original.metadata === 'object' ? original.metadata as Record<string, unknown> : {};
      const hinted = runtimeFieldKind({ fmFieldName: original.fmFieldName, kind: text(original.kind), result: text(original.result),
        metadata: { type: text(metadata.type), result: text(metadata.result) } });
      const global = layoutFieldKind({ name: original.fmFieldName, global: original.global ?? metadata.global, type: text(metadata.type) });
      const kind = hinted === 'normal' ? global : hinted;
      // Any read-only hint wins when legacy data repeats a field. Normal entries never erase it.
      if (kind !== 'normal' || !access.has(original.fmFieldName)) access.set(original.fmFieldName, kind);
    }
    layout.objects = layout.objects.map((object) => object.type === 'field'
      ? { ...object, kind: access.get(object.fmFieldName) ?? runtimeFieldKind(object) } : object);
  }
  return layout;
}

/**
 * Staff edit existing records. They can keep saved files and record historical dates.
 * Date values still have to be valid calendar dates.
 */
export function staffEditDefinition(definition: IntakeDefinition): IntakeDefinition {
  const fields = definition.fields.map((field) => ({
    ...field,
    pageId: undefined,
    // The staff editor writes an existing record on purpose: the omit setting belongs to the
    // public form's write, so it never silences a deliberate staff change.
    omitFromWrite: undefined,
    ...(field.kind === 'file' ? { required: false } : {}),
    validation: field.validation === 'today-or-later' ? undefined : field.validation
  }));
  return { ...definition, related: undefined, pages: undefined, fields };
}

/**
 * The FileMaker fields an omitted answer never reaches: the mapped name of every field the
 * author left out of the write. The answer itself is still checked - only the write skips it.
 */
export function omittedFieldNames(definition: IntakeDefinition): Set<string> {
  const form = intakeDefinitionSchema.parse(definition);
  return new Set(form.fields.filter((field) => field.omitFromWrite).map((field) => field.fmFieldName));
}

/** The checked values of every field but the omitted ones: what the record is written with. */
function withoutOmittedFields(form: IntakeDefinition, fieldData: Record<string, string | number>): Record<string, string | number> {
  const omitted = new Set(form.fields.filter((field) => field.omitFromWrite).map((field) => field.fmFieldName));
  if (!omitted.size) return fieldData;
  const kept = Object.create(null) as Record<string, string | number>;
  for (const [name, value] of Object.entries(fieldData)) if (!omitted.has(name)) kept[name] = value;
  return kept;
}

/**
 * Check only the named fields of an existing record, with the rules a staff edit uses. The rest of
 * the record is neither read nor returned, so a caller writes these fields and nothing else.
 */
export function validateStaffValues(
  definition: IntakeDefinition, values: Readonly<Record<string, string>>, now: Date | null = new Date()
): { errors: IntakeValidationError[]; fieldData: Record<string, string | number> } {
  const form = intakeDefinitionSchema.parse(staffEditDefinition(definition));
  return checkFields(Object.getOwnPropertyDescriptors(values), form.fields.filter((field) => Object.hasOwn(values, field.id)), new Set(), now);
}

/** The outcome of one grid cell's write: whether the cell may be written at all, and how. */
export interface StaffCellValidation {
  /**
   * The cell is a column the author selected AND the form maps it to an editable input (text or
   * number). Anything else - a field outside the grid, a calculation the form never maps, a
   * selection, a file - is refused here, before any value travels.
   */
  editable: boolean;
  /** The value satisfies that field's own rules. Meaningful only when `editable`. */
  valid: boolean;
  errors: IntakeValidationError[];
  /** Exactly one entry: the FileMaker field this cell names, and its checked value. */
  fieldData: Record<string, string | number>;
}

/**
 * The staff grid's one-cell write, checked against the published config and the field's own
 * rules: the same `required`, length and value checks the whole-form edit applies, run for the
 * one input the cell names. Exactly one field comes back, so the caller writes the selected cell
 * and nothing else on the row - never a display value, never a neighbouring cell, never the
 * whole record the list summary carries.
 */
export function validateStaffCell(
  definition: IntakeDefinition,
  fieldId: unknown,
  value: unknown,
  now: Date | null = new Date()
): StaffCellValidation {
  const form = intakeDefinitionSchema.parse(definition);
  const refused: StaffCellValidation = { editable: false, valid: false, errors: [], fieldData: {} };
  const field = typeof fieldId === 'string' ? form.fields.find((candidate) => candidate.id === fieldId) : undefined;
  const columns = form.staffGrid?.columns;
  if (!field || !columns || !columns.includes(field.fmFieldName)) return refused;
  // The first slice edits one text or number field at a time: every other kind stays protected.
  if (field.kind !== 'text' && field.kind !== 'number') return refused;
  // The same descriptors `Object.getOwnPropertyDescriptors` would produce for a whole form:
  // one entry, carrying exactly the value the cell holds.
  const checked = checkFields({ [field.id]: { value } } as PropertyDescriptorMap, [field], new Set(), now);
  if (checked.errors.length) return { editable: true, valid: false, errors: checked.errors, fieldData: {} };
  return { editable: true, valid: true, errors: [], fieldData: checked.fieldData };
}

/**
 * The same validation runs in the browser and at the trusted server adapter.
 * Pass an instant as `now` to evaluate date rules against a specific UTC calendar day.
 * Pass null when comparing a submission to an existing attempt, or when the bridge owns admission.
 */
export function validateIntakeSubmission(
  definition: IntakeDefinition, input: unknown, now: Date | null = new Date(),
  storedStaffValues?: Readonly<Record<string, unknown>>
): IntakeValidationResult {
  const form = intakeDefinitionSchema.parse(definition);
  if (!input || typeof input !== 'object' || Array.isArray(input)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(input)) || Object.getOwnPropertySymbols(input).length) {
    return { valid: false, errors: [{ code: 'shape', message: 'Submit an object containing the form inputs.' }] };
  }
  const descriptors = Object.getOwnPropertyDescriptors(input);
  const allowed = new Set([...form.fields.map((field) => field.id), ...(form.related ?? []).map((group) => group.id)]);
  const errors: IntakeValidationError[] = [];
  if (Object.keys(descriptors).some((key) => !allowed.has(key))) {
    errors.push({ code: 'unknown', message: 'The submission contains an input this form does not accept.' });
  }
  const hidden = hiddenFieldIds(form, input as Record<string, unknown>);
  // A page these answers skip is not part of the write: its inputs are dropped whole, before
  // any required, type or value check sees them - the same walk that decides which pages the
  // browser shows. A skipped required answer, related row or file token therefore never reaches
  // the record or its follow-up, while a missing answer on a page the walk reaches still
  // blocks, exactly as before. Known-but-unreachable inputs are dropped silently, the way the
  // answers hide fields: a crafted request cannot write them, and cannot fail on them either.
  const reached = reachableInputIds(form, input as Record<string, unknown>);
  const reachedDescriptors = Object.fromEntries(Object.entries(descriptors).filter(([id]) => reached.has(id)));
  const reachedFields = form.fields.filter((field) => reached.has(field.id));
  const fields = storedStaffValues ? reachedFields.filter((field) => {
    if (!field.readOnly || field.kind === 'file') return true;
    const descriptor = Object.getOwnPropertyDescriptor(descriptors, field.id)?.value as PropertyDescriptor | undefined;
    const stored = String(storedStaffValues[field.fmFieldName] ?? '');
    if (descriptor) return !('value' in descriptor && descriptor.value === stored);
    const rule = field.readOnly;
    const controller = rule === 'always' ? undefined : form.fields.find((candidate) => candidate.id === rule.fieldId);
    return !fieldReadOnly(field, controller, controller ? storedStaffValues[controller.fmFieldName] : undefined);
  }) : reachedFields;
  const checked = checkFields(reachedDescriptors, fields, hidden, now);
  errors.push(...checked.errors);
  const related = checkRelated((form.related ?? []).filter((group) => reached.has(group.id)), reachedDescriptors, now);
  errors.push(...related.errors);
  // The answer of an omitted field was checked like every other answer; only the write leaves
  // it out, so the record never carries it and no follow-up is built from it.
  return errors.length ? { valid: false, errors: errors.slice(0, 50) }
    : { valid: true, fieldData: withoutOmittedFields(form, checked.fieldData), ...related.data };
}

/**
 * The same check for one page: the answers to other pages are not checked here - so the form can
 * move forward one page at a time while keeping every answer it has - but they are counted when
 * deciding what the rules hide, exactly as the final submission counts them. Date rules use the
 * UTC calendar day of `now`, just as they do on final submission.
 */
export function validateIntakePage(definition: IntakeDefinition, input: unknown, pageId: string, now?: Date): IntakeValidationResult {
  const form = intakeDefinitionSchema.parse(definition);
  if (!input || typeof input !== 'object' || Array.isArray(input)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(input)) || Object.getOwnPropertySymbols(input).length) {
    return { valid: false, errors: [{ code: 'shape', message: 'Submit an object containing the form inputs.' }] };
  }
  const page = intakePages(form).find((candidate) => candidate.id === pageId);
  if (!page) return { valid: false, errors: [{ code: 'shape', message: 'This form has no such page.' }] };
  const descriptors = Object.getOwnPropertyDescriptors(input);
  const hidden = hiddenFieldIds(form, input as Record<string, unknown>);
  // Every answer counts when the rules decide what is hidden; only what the page actually shows
  // is checked. A hidden field's leftover value must not hold the page - the submission leaves it
  // out too.
  const checked = checkFields(descriptors, page.fields.filter((field) => !hidden.has(field.id)), hidden, now);
  const related = checkRelated((form.related ?? []).filter((group) => !form.pages || group.pageId === pageId), descriptors);
  const errors = [...checked.errors, ...related.errors];
  return errors.length ? { valid: false, errors: errors.slice(0, 50) } : { valid: true, fieldData: checked.fieldData, ...related.data };
}

function plainRow(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
    && [Object.prototype, null].includes(Object.getPrototypeOf(value)) && !Object.getOwnPropertySymbols(value).length;
}

function checkRelated(groups: IntakeRelatedGroup[], descriptors: PropertyDescriptorMap, now: Date | null = new Date()): { errors: IntakeValidationError[]; data: { portalData?: IntakePortalData } } {
  const errors: IntakeValidationError[] = [];
  const portalData: IntakePortalData = Object.create(null) as IntakePortalData;
  for (const group of groups) {
    if (errors.length >= 50) break;
    const errorLimit = Math.min(errors.length + 20, 50);
    const descriptor = Object.getOwnPropertyDescriptor(descriptors, group.id)?.value as PropertyDescriptor | undefined;
    const rows: unknown = descriptor ? ('value' in descriptor ? descriptor.value : null) : [];
    if (!Array.isArray(rows)) {
      errors.push({ fieldId: group.id, code: 'shape', message: 'Submit related rows as an array.' }); continue;
    }
    if (rows.length > 20) {
      errors.push({ fieldId: group.id, code: 'length', message: `Enter between ${group.minRows} and ${group.maxRows} rows.` }); continue;
    }
    let count = 0;
    const kept: Array<Record<string, string | number>> = [];
    for (let index = 0; index < rows.length && errors.length < errorLimit; index++) {
      const entry = Object.getOwnPropertyDescriptor(rows, String(index));
      const row: unknown = entry && 'value' in entry ? entry.value : undefined;
      if (!plainRow(row)) { errors.push({ fieldId: `${group.id}.${index}`, code: 'shape', message: 'Submit a row containing field values.' }); continue; }
      const entries = Object.getOwnPropertyDescriptors(row);
      const allowed = new Set(group.fields.map((field) => field.id));
      for (const key of Object.keys(entries)) if (!allowed.has(key)) {
        errors.push({ fieldId: `${group.id}.${index}.${key}`, code: 'unknown', message: 'This row contains an input the form does not accept.' });
        if (errors.length >= errorLimit) break;
      }
      if (errors.length >= errorLimit) break;
      // Only plain empty text counts as blank. Invalid values and accessors still need validation.
      if (Object.entries(entries).every(([id, entry]) => 'value' in entry && typeof entry.value === 'string'
        && (group.fields.find((field) => field.id === id)?.kind === 'select' ? entry.value === '' : entry.value.trim() === ''))) continue;
      count++;
      if (count > group.maxRows) {
        errors.push({ fieldId: group.id, code: 'length', message: `Enter between ${group.minRows} and ${group.maxRows} rows.` }); break;
      }
      const checked = checkFields(entries, group.fields, new Set(), now);
      errors.push(...checked.errors.slice(0, errorLimit - errors.length).map((error) => ({ ...error, fieldId: `${group.id}.${index}.${error.fieldId}` })));
      kept.push(checked.fieldData);
    }
    if (count < group.minRows && errors.length < errorLimit) errors.push({ fieldId: group.id, code: 'length', message: `Enter between ${group.minRows} and ${group.maxRows} rows.` });
    if (kept.length) portalData[group.portal] = kept;
  }
  return { errors, data: Object.keys(portalData).length ? { portalData } : {} };
}

/** Staff see only fields the form maps, with each related row's FileMaker id. */
export function intakeRelatedRecords(definition: IntakeDefinition, portalData: Record<string, unknown> = {}): IntakeRelatedRecords {
  const related: IntakeRelatedRecords = Object.create(null) as IntakeRelatedRecords;
  for (const group of definition.related ?? []) {
    const rows = Object.getOwnPropertyDescriptor(portalData, group.portal)?.value as unknown;
    related[group.id] = !Array.isArray(rows) ? [] : rows.filter((row: unknown) => plainRow(row) && typeof row.recordId === 'string' && /^\d{1,80}$/.test(row.recordId)).map((row: Record<string, unknown>) => ({
      recordId: row.recordId as string,
      values: Object.fromEntries(group.fields.flatMap((field) => {
        const value = Object.getOwnPropertyDescriptor(row, field.fmFieldName)?.value as unknown;
        return typeof value === 'string' ? [[field.id, value.slice(0, 10000)]] : typeof value === 'number' && Number.isFinite(value) ? [[field.id, String(value)]] : [];
      }))
    }));
  }
  return related;
}

function checkFields(
  descriptors: PropertyDescriptorMap,
  fields: IntakeField[],
  hidden: Set<string>,
  now: Date | null = new Date()
): { errors: IntakeValidationError[]; fieldData: Record<string, string | number> } {
  const errors: IntakeValidationError[] = [];
  const fieldData: Record<string, string | number> = Object.create(null) as Record<string, string | number>;
  for (const field of fields) {
    const descriptor = Object.getOwnPropertyDescriptor(descriptors, field.id)?.value as PropertyDescriptor | undefined;
    const value: unknown = descriptor && 'value' in descriptor ? descriptor.value : undefined;
    const error = (code: IntakeValidationError['code'], message: string): void => {
      errors.push({ fieldId: field.id, code, message });
    };
    const checkbox = field.kind === 'select' && field.display === 'checkbox';
    if (descriptor && (!('value' in descriptor) || typeof value !== 'string')) {
      error('type', 'Enter a text value.');
    } else if (field.required && !hidden.has(field.id) && (value === undefined || (field.kind === 'select' ? value === '' : (value as string).trim() === ''))) {
      error('required', 'This field is required.');
    } else if (value !== undefined) {
      const text = checkbox ? (value as string).replace(/\r\n|\n/g, '\r') : value as string;
      const choices = checkbox && text !== '' ? text.split('\r') : [];
      if (text.length > field.maxLength) error('length', `Use at most ${field.maxLength} characters.`);
      else if (text.includes('\0')) error('value', 'Remove the NUL character before submitting.');
      else if (text !== '' && field.kind === 'email' && !email.safeParse(text).success) error('value', 'Enter a valid email address.');
      else if (text !== '' && field.kind === 'number'
        && (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(text) || !Number.isFinite(Number(text)))) error('value', 'Enter a finite decimal number.');
      else if (text !== '' && field.kind === 'date' && !validIsoDate(text)) error('value', 'Enter a real date in YYYY-MM-DD format.');
      else if (checkbox && (choices.some((choice) => !field.options!.includes(choice)) || new Set(choices).size !== choices.length))
        error('value', 'Choose each listed option at most once.');
      else if (!checkbox && text !== '' && field.kind === 'select' && !field.options!.includes(text)) error('value', 'Choose one of the listed options.');
      // A file is not data: its value is a staging token and the container gets the bytes
      // separately, so it never rides the record.
      else if (field.kind !== 'file') {
        const stored = field.kind === 'number' ? numericText(text) : text;
        // numericText keeps decimals that would lose precision as strings. Validated ISO
        // date strings sort chronologically, so comparing them to the UTC day needs no conversion.
        if (text !== '' && field.validation === 'nonnegative-integer'
          && (typeof stored !== 'number' || !Number.isSafeInteger(stored) || stored < 0)) {
          error('value', 'Enter a whole number of zero or more within the allowed limit.');
        } else if (text !== '' && field.validation === 'today-or-later' && now && text < now.toISOString().slice(0, 10)) {
          error('value', 'Choose today or a later date (UTC).');
        } else {
          fieldData[field.fmFieldName] = stored;
        }
      }
    }
  }
  return { errors, fieldData };
}

function validIsoDate(value: string): boolean {
  if (!/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** Derive a form view using the existing renderer; never carry scripts or other field behaviors into it. */
export function intakeLayout(definition: IntakeDefinition, source: LayoutDefinition): LayoutDefinition {
  const form = intakeDefinitionSchema.parse(definition);
  const layout = layoutDefinitionSchema.parse(source);
  if (form.layoutId !== layout.id) throw new Error('The intake definition belongs to a different layout.');
  let y = FIELD_LAYOUT.pageMargin;
  const objects = form.fields.map((field) => {
    const sourceField = layout.objects.find((object) => object.type === 'field' && object.fmFieldName === field.fmFieldName);
    // A file maps to a container; everything else maps to a writable, nonglobal field. The
    // pairing is part of the contract - the file's bytes need somewhere to land.
    const wanted = field.kind === 'file' ? 'container' : 'normal';
    if (!sourceField || sourceField.type !== 'field' || runtimeFieldKind(sourceField) !== wanted) {
      throw new Error(field.kind === 'file'
        ? 'A file field must map to a container field on its source layout.'
        : 'An intake mapping must name a writable, nonglobal field on its source layout.');
    }
    const height = fieldHeight(field);
    const object = {
      ...sourceField, x: FIELD_LAYOUT.pageMargin, y,
      width: Math.max(1, Math.min(560, layout.canvas.width - FIELD_LAYOUT.pageMargin * 2)), height,
      zIndex: 0, behavior: undefined, kind: 'normal' as const,
      format: field.kind === 'number' ? 'number' as const : field.kind === 'date' ? 'date' as const : 'text' as const,
      dateFormat: field.kind === 'date' ? 'iso' as const : undefined,
      label: field.label, accessibleLabel: field.label, helpText: field.helpText, labelPosition: 'top' as const, required: field.required,
      displayType: field.kind === 'select' ? (field.display ?? 'dropdown') : 'editBox' as const,
      options: field.options, multiline: field.kind === 'textarea',
      intake: { kind: field.kind, maxLength: field.maxLength, masked: field.masked }
    };
    y += stackStep(field);
    return object;
  });
  return { ...layout, name: form.title, objects, fieldOrder: form.fields.map((field) => field.fmFieldName),
    canvas: { ...layout.canvas, height: y + FIELD_LAYOUT.pageMargin } };
}

const fieldHeight = (field: IntakeField): number =>
  field.kind === 'textarea' ? FIELD_LAYOUT.multilineHeight
    : field.kind === 'select' && (field.display === 'checkbox' || field.display === 'radio')
      ? Math.max(FIELD_LAYOUT.inputHeight, ((field.options?.length ?? 1) + (field.display === 'radio' && !field.required ? 1 : 0)) * FIELD_LAYOUT.optionHeight) : FIELD_LAYOUT.inputHeight;
/** How far one stacked field advances the next, in the shared designer's spacing. */
const stackStep = (field: IntakeField): number => fieldHeight(field) + FIELD_LAYOUT.labelSpace + FIELD_LAYOUT.rowGap;

/**
 * One page of the derived intake layout: the page's fields, restacked from the top in the same
 * spacing as the whole form. A hidden field keeps its place empty (a rule is a visibility rule,
 * not a reflow); moving between pages is a reflow, because a page is a page.
 */
export function intakePageLayout(definition: IntakeDefinition, layout: LayoutDefinition, pageId: string): LayoutDefinition {
  const form = intakeDefinitionSchema.parse(definition);
  const full = layoutDefinitionSchema.parse(layout);
  const page = intakePages(form).find((candidate) => candidate.id === pageId);
  if (!page) throw new Error('The intake form has no such page.');
  let y = FIELD_LAYOUT.pageMargin;
  const objects = page.fields.map((field) => {
    const object = full.objects.find((item) => item.type === 'field' && item.fmFieldName === field.fmFieldName);
    if (!object || object.type !== 'field') throw new Error('The page names a field the layout does not carry.');
    const placed = { ...object, y, zIndex: 0 };
    y += stackStep(field);
    return placed;
  });
  return { ...full, objects, fieldOrder: page.fields.map((field) => field.fmFieldName),
    canvas: { ...full.canvas, height: y + FIELD_LAYOUT.pageMargin } };
}


/** Related row inputs use the same renderer, controls and spacing as the parent form. */
export function intakeRelatedRowLayout(definition: IntakeDefinition, layout: LayoutDefinition, group: IntakeRelatedGroup, groupIndex: number, rowIndex: number, rowHasValues = false): LayoutDefinition {
  const fields = group.fields.map((field) => ({ ...field, required: field.required && (rowIndex < group.minRows || rowHasValues) }));
  const source: LayoutDefinition = { ...layout, objects: fields.map((field, index) => ({
    type: 'field' as const, id: `00000000-0000-4000-8000-${String(groupIndex * 10000 + rowIndex * 100 + index).padStart(12, '0')}`,
    name: field.label, fmFieldName: field.fmFieldName, x: 24, y: 24, width: 560, height: 34, zIndex: index,
    anchors: { top: true, left: true, right: false, bottom: false }, kind: 'normal' as const,
    label: field.label, labelPosition: 'top' as const, required: field.required, multiline: field.kind === 'textarea',
    format: field.kind === 'number' ? 'number' as const : field.kind === 'date' ? 'date' as const : 'text' as const,
    displayType: field.kind === 'select' ? 'dropdown' as const : 'editBox' as const, options: field.options
  })) };
  const row = intakeLayout({ ...definition, fields, related: undefined, pages: undefined, views: undefined, confirmation: undefined }, source);
  return { ...row, objects: row.objects.map((object, index) => ({ ...object, accessibleLabel: `${group.label} ${rowIndex + 1}: ${group.fields[index].label}` })) };
}
