// fmweb-managed: runtime template v27. Keep this file identical to the shipped template.
// Where a portal's records come from: the deployment's FileMaker account through the server-side
// Data API adapter, or - in the private preview - the submissions this preview accepted. Either
// way the browser never talks to the source: it asks the portal, and the portal decides what it
// may see.
import { starterSampleRecords, type IntakeDefinition } from '@fmweb/shared';
import { dataApiConfig, dataApiFindRecords, dataApiGetRecord, dataApiListRecords, type DataApiConfig, type DataApiRecord } from './filemaker-data-api';
import { normalizeCustomerEmail } from './customer-session';
import { deployMode } from './preview-security';
import { portalView, type PortalSource, type PortalSourceRecord } from './portal-views';

// Next bundles pages and API routes separately, so what they share lives on the process: a page
// must see the record a route just accepted, and a list a route just cleared.
interface SharedRecords {
  submissions: Map<string, PortalSourceRecord[]>;
  walks: Map<string, { records: Promise<PortalSourceRecord[]>; expiresAt?: number }>;
}
const storeKey = Symbol.for('fmweb.portalSource');
const server = globalThis as typeof globalThis & { [storeKey]?: SharedRecords };
const shared: SharedRecords = (server[storeKey] ??= { submissions: new Map(), walks: new Map() });

/** The preview's own accepted submissions, bounded like every other preview store. */
const previewSubmissions = shared.submissions;
const PREVIEW_RECORDS = 200;

export function rememberPreviewSubmission(intakeId: string, recordId: string,
  fieldData: Readonly<Record<string, string | number>>): void {
  const held = previewSubmissions.get(intakeId) ?? [];
  held.push({ recordId, values: { ...fieldData } });
  while (held.length > PREVIEW_RECORDS) held.shift();
  previewSubmissions.set(intakeId, held);
}

export function previewPortalSource(intakeId: string): PortalSource {
  return {
    all: async () => [...(previewSubmissions.get(intakeId) ?? [])],
    get: async (recordId) => previewSubmissions.get(intakeId)?.find((record) => record.recordId === recordId)
  };
}

/** The documented bound of a record walk: the same order of ceiling as the staff export. */
const RECORD_CEILING = 10000;
const WALK_TTL_MS = 30_000;
const MAX_CACHED_WALKS = 16;
const walks = shared.walks;

function cachedWalk(key: string, read: PortalSource['all']): Promise<PortalSourceRecord[]> {
  const now = Date.now();
  for (const [id, entry] of walks) {
    if (entry.expiresAt !== undefined && entry.expiresAt <= now) walks.delete(id);
  }
  const held = walks.get(key);
  if (held) return held.records;
  if (walks.size >= MAX_CACHED_WALKS) {
    const oldestFinished = Array.from(walks).find(([, entry]) => entry.expiresAt !== undefined);
    if (!oldestFinished) return Promise.reject(new Error('Record lists are busy. Try again shortly.'));
    walks.delete(oldestFinished[0]);
  }
  const entry: { records: Promise<PortalSourceRecord[]>; expiresAt?: number } = {
    records: read().then((records) => {
      entry.expiresAt = Date.now() + WALK_TTL_MS;
      return records;
    }, (error: unknown) => {
      if (walks.get(key) === entry) walks.delete(key);
      throw error;
    })
  };
  walks.set(key, entry);
  return entry.records;
}

/** Drop one form's record lists, including in-flight walks that can still finish for their callers. */
export function forgetPortalRecords(intakeId: string): void {
  const prefix = `${JSON.stringify([intakeId]).slice(0, -1)},`;
  for (const key of walks.keys()) {
    if (key.startsWith(prefix)) walks.delete(key);
  }
}

/**
 * The deployment source: the form's own layout through the least-privilege account. It walks the
 * records to the ceiling and reduces each to the fields named here - the allowlist decides those,
 * and the source reads nothing else into the reply.
 */
export function deployPortalSource(config: DataApiConfig, layout: string,
  fieldNames: ReadonlyArray<string>, fetchFn?: typeof fetch,
  owner?: { field: string; address: string }): PortalSource {
  const wanted = new Set(fieldNames);
  const select = (record: DataApiRecord): PortalSourceRecord => ({
    recordId: record.recordId,
    values: Object.fromEntries(Object.entries(record.fieldData).filter(([name]) => wanted.has(name)))
  });
  return {
    async get(recordId) {
      const record = await dataApiGetRecord(config, layout, recordId, fetchFn);
      return record?.recordId === recordId ? select(record) : undefined;
    },
    async all(): Promise<PortalSourceRecord[]> {
      const records: PortalSourceRecord[] = [];
      let offset: number | undefined;
      for (;;) {
        const page = owner
          ? await dataApiFindRecords(config, layout, owner.field, owner.address, 200, offset ?? 1, fetchFn)
          : (await dataApiListRecords(config, layout, 200, offset, fetchFn)).records;
        for (const record of page) {
          if (records.length >= RECORD_CEILING) return records;
          records.push(select(record));
        }
        // Only an empty page ends the walk; a page the server capped must not end it early.
        if (page.length === 0 || records.length >= RECORD_CEILING) return records;
        // FileMaker's offset is 1-based: the next page starts one past the last row read.
        offset = (offset ?? 1) + page.length;
      }
    }
  };
}

/**
 * The source this deployment allows: its own least-privilege account on the form's layout, or -
 * in the private preview - the submissions this preview accepted. The field names come from the
 * allowlist, so the source reads nothing else into the reply.
 */
export function portalSourceFor(definition: IntakeDefinition, layoutName: string,
  kind: 'list' | 'detail', fetchFn?: typeof fetch, viewer?: string): PortalSource | undefined {
  const view = portalView(definition, kind);
  const names = [...new Set([...view.fields, ...view.filter].map((field) => field.fmFieldName))];
  if (view.ownerField !== undefined) names.push(view.ownerField);
  if (view.access === 'customer' && (!viewer || normalizeCustomerEmail(viewer) !== viewer || view.ownerField === undefined)) return undefined;
  if (deployMode()) {
    const config = dataApiConfig();
    if (!config) return undefined;
    if (view.access === 'customer') return deployPortalSource(config, layoutName, names, fetchFn, { field: view.ownerField!, address: viewer! });
    const source = deployPortalSource(config, layoutName, names, fetchFn);
    const key = JSON.stringify([definition.id, kind, config.endpoint, config.database, config.username, layoutName, names]);
    return { get: source.get, all: () => cachedWalk(key, source.all) };
  }
  const accepted = previewPortalSource(definition.id);
  // A sample preview starts with invented records, so its public pages are not empty.
  const samples = process.env.FMWEB_REGISTRATION_MODE === 'filemaker' ? [] : starterSampleRecords(definition);
  return {
    all: async () => [...samples, ...await accepted.all()],
    get: async (recordId) => samples.find((record) => record.recordId === recordId) ?? accepted.get(recordId)
  };
}

/** An invented customer to sign in as while a preview shows sample records, or nothing. */
export function sampleCustomer(definition: IntakeDefinition): string | undefined {
  const owner = definition.fields.find((field) => field.id === definition.views?.customerEmailFieldId);
  if (!owner || deployMode() || process.env.FMWEB_REGISTRATION_MODE === 'filemaker') return undefined;
  return starterSampleRecords(definition)[0]?.values[owner.fmFieldName];
}
