// fmweb-managed: runtime template v27. Keep this file identical to the shipped template.
// The portal's record pages: what a list and a detail page may show, decided by the saved
// definition and enforced here on the server. The browser sends a page number and a search
// phrase; it never sends fields, rules or a layout, so there is nothing in a request to widen.
import { normalizeCustomerEmail } from './customer-session';
import {
  intakeDefinitionSchema,
  type IntakeField,
  type IntakeDefinition
} from '@fmweb/shared';

export interface PortalRecord {
  recordId: string;
  /** Only the fields the view allows, keyed by the form's field id - never a FileMaker name. */
  values: Record<string, string>;
}

export type PortalListResult =
  | { status: 'ok'; records: PortalRecord[]; page: number; pages: number; total: number; query: string }
  | { status: 'uncertain' };

/** One record as the source holds it: every mapped field, before the allowlist takes its cut. */
export interface PortalSourceRecord {
  recordId: string;
  values: Record<string, unknown>;
}
export interface PortalSource {
  /** Every record the source will part with, up to its own bound. */
  all(): Promise<PortalSourceRecord[]>;
  get(recordId: string): Promise<PortalSourceRecord | undefined>;
}

const MAX_SEARCH = 200;

/**
 * The view's own mapping: the fields it may show and the rules every record must satisfy, in
 * the form's terms. This is the whole allowlist - the sources read more, this returns less.
 */
export function portalView(definition: IntakeDefinition, kind: 'list' | 'detail'): {
  fields: Array<{ id: string; fmFieldName: string; label: string; display?: IntakeField['display'] }>;
  filter: Array<{ id: string; fmFieldName: string; equals: string }>;
  pageSize: number;
  access: 'public' | 'staff' | 'customer';
  ownerField?: string;
} {
  const form = intakeDefinitionSchema.parse(definition);
  const view = kind === 'list' ? form.views?.list : form.views?.detail ?? form.views?.list;
  if (!view) throw new Error('This portal has no record pages.');
  const byId = new Map(form.fields.map((field) => [field.id, field]));
  return {
    fields: view.fields.map((id) => {
      const field = byId.get(id);
      if (!field) throw new Error('A record view may show only fields of this form.');
      return { id: field.id, fmFieldName: field.fmFieldName, label: field.label, ...(field.kind === 'select' && field.display === 'checkbox' ? { display: field.display } : {}) };
    }),
    filter: view.filter.map((rule) => {
      const field = byId.get(rule.fieldId);
      if (!field) throw new Error('A record rule must name a field of this form.');
      return { id: field.id, fmFieldName: field.fmFieldName, equals: field.kind === 'date' ? isoRuleDate(rule.equals) : rule.equals };
    }),
    pageSize: kind === 'list' && form.views?.list ? form.views.list.pageSize : 20,
    access: view.access,
    ...(view.access === 'customer' ? { ownerField: byId.get(form.views!.customerEmailFieldId!)!.fmFieldName } : {})
  };
}

// Records are read with ISO dates (YYYY-MM-DD). A date rule saved in FileMaker's US order
// (MM/DD/YYYY, how records were read before) is compared in ISO order, so it keeps selecting
// the same records. Anything else is compared as written.
function isoRuleDate(value: string): string {
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value.trim());
  return us ? `${us[3]}-${us[1]!.padStart(2, '0')}-${us[2]!.padStart(2, '0')}` : value;
}

function matches(view: ReturnType<typeof portalView>, record: PortalSourceRecord): boolean {
  return view.filter.every((rule) => {
    const value = record.values[rule.fmFieldName];
    return Object.hasOwn(record.values, rule.fmFieldName) && value != null && String(value) === rule.equals;
  });
}

function requireViewer(view: ReturnType<typeof portalView>, viewer: string | undefined): void {
  if (view.access === 'customer' && (!viewer || normalizeCustomerEmail(viewer) !== viewer)) {
    throw new Error('A customer record page requires a signed-in customer.');
  }
}

function owned(view: ReturnType<typeof portalView>, record: PortalSourceRecord, viewer: string | undefined): boolean {
  if (view.ownerField === undefined) return view.access !== 'customer';
  return Object.hasOwn(record.values, view.ownerField) && normalizeCustomerEmail(record.values[view.ownerField]) === viewer;
}

/** Whether this address has a visible record, including on forms with a customer detail only. */
export async function hasCustomerRecord(definition: IntakeDefinition, kind: 'list' | 'detail',
  source: PortalSource, viewer: string): Promise<boolean> {
  const view = portalView(definition, kind);
  requireViewer(view, viewer);
  return view.access === 'customer' && (await source.all()).some((record) => owned(view, record, viewer) && matches(view, record));
}

function searched(view: ReturnType<typeof portalView>, record: PortalSourceRecord, phrase: string): boolean {
  if (!phrase) return true;
  const needle = phrase.toLowerCase();
  return view.fields.some((field) => String(record.values[field.fmFieldName] ?? '').toLowerCase().includes(needle));
}

function allowed(view: ReturnType<typeof portalView>, record: PortalSourceRecord): PortalRecord {
  return {
    recordId: record.recordId,
    values: Object.fromEntries(view.fields.map((field) => {
      const value = String(record.values[field.fmFieldName] ?? '');
      return [field.id, field.display === 'checkbox' ? value.split(/\r\n|\r|\n/).join(', ') : value];
    }))
  };
}

/**
 * One page of the records the definition permits: the rules decide which records, the allowlist
 * decides which fields, and the paging is the server's own page size. A tampered request has
 * nothing here to tamper with - the query names only a page number and a phrase.
 */
export async function portalList(definition: IntakeDefinition, kind: 'list', source: PortalSource,
  query: { page?: unknown; q?: unknown } = {}, viewer?: string): Promise<PortalListResult> {
  const view = portalView(definition, kind);
  requireViewer(view, viewer);
  let records: PortalSourceRecord[];
  try {
    records = await source.all();
  } catch {
    return { status: 'uncertain' };
  }
  const phrase = typeof query.q === 'string' ? query.q.slice(0, MAX_SEARCH) : '';
  const kept = records.filter((record) => owned(view, record, viewer) && matches(view, record) && searched(view, record, phrase));
  const total = kept.length;
  const pages = Math.max(1, Math.ceil(total / view.pageSize));
  const page = Math.min(Math.max(1, typeof query.page === 'number' && Number.isInteger(query.page) ? query.page : 1), pages);
  return {
    status: 'ok',
    records: kept.slice((page - 1) * view.pageSize, page * view.pageSize).map((record) => allowed(view, record)),
    page, pages, total, query: phrase
  };
}

export function validRecordId(recordId: unknown): recordId is string {
  return typeof recordId === 'string' && /^[a-z0-9-]{1,120}$/i.test(recordId);
}

/** One record the definition permits, or nothing: a record outside the rules is not a record here. */
export async function portalDetail(definition: IntakeDefinition, source: PortalSource,
  recordId: string, viewer?: string): Promise<{ status: 'ok'; record: PortalRecord } | { status: 'not-found' | 'uncertain' }> {
  const view = portalView(definition, 'detail');
  requireViewer(view, viewer);
  if (!validRecordId(recordId)) return { status: 'not-found' };
  let found: PortalSourceRecord | undefined;
  try {
    found = await source.get(recordId);
  } catch {
    return { status: 'uncertain' };
  }
  // A record the rules hide is absent here whatever the link says.
  return found && owned(view, found, viewer) && matches(view, found)
    ? { status: 'ok', record: allowed(view, found) }
    : { status: 'not-found' };
}
