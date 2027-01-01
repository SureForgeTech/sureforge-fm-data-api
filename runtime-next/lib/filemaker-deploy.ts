// fmweb-managed: runtime template v27. Preview session security; keep this file identical to the shipped template.
// Server only: never import this module from a client component.
import { intakeRelatedRecords, type IntakeDefinition, type IntakeRelatedRecords, type StaffDashboardRow } from '@fmweb/shared';
import type { IntakeAdapter, IntakeAdapterResult } from './intake-submission';
import { dataApiCreateRecord, dataApiEditRecord, dataApiGetRecord, dataApiListRecords, dataApiUploadContainer, type DataApiConfig } from './filemaker-data-api';
import { validRecordId } from './portal-views';

export interface DeployField {
  fmFieldName: string;
}

export interface DeployRecord {
  recordId: string;
  modId?: string;
  values: Record<string, string>;
  related?: IntakeRelatedRecords;
}

const UNAVAILABLE_CREATE_CODES = new Set([
  '9', '205', // The account cannot create records.
  '210', '211', '212', '213', '214', '952', // The account or session was refused.
  '100', '102', '105', '802', '956', '959', '1701' // The database, layout, fields, or server are unavailable.
]);

/**
 * The deployment mode's write seam: the same shape the extension's registration service
 * produces, over the server-side Data API adapter instead of the preview bridge. The intake
 * submission service keeps its own validation and duplicate protection around it.
 */
export function createDeployIntakeAdapter(config: DataApiConfig, layout: string, fetchFn?: typeof fetch): IntakeAdapter {
  return {
    async createRecord(fieldData, portalData): Promise<IntakeAdapterResult> {
      try {
        const created = await dataApiCreateRecord(config, layout, { ...fieldData }, fetchFn, undefined, portalData);
        return created ? { status: 'accepted', receipt: `fm-${created.recordId}` } : { status: 'uncertain' };
      } catch (error) {
        const code = (error as { code?: string } | null)?.code;
        if (code && UNAVAILABLE_CREATE_CODES.has(code)) return { status: 'unavailable' };
        return typeof code === 'string' && /^\d+$/.test(code) && Number(code) > 0
          ? { status: 'rejected' } : { status: 'uncertain' };
      }
    }
  };
}

function shape(
  fields: ReadonlyArray<DeployField>,
  record: { recordId: string; modId?: string; fieldData: Record<string, unknown> },
  maxChars = 10000
): DeployRecord {
  const values: Record<string, string> = {};
  for (const field of fields) {
    const item = record.fieldData[field.fmFieldName];
    // The full read's cap is the form contract's own maximum, so a value the form accepted is
    // never cut; the summary is a screen-sized view of the same value.
    if (typeof item === 'string') values[field.fmFieldName] = item.slice(0, maxChars);
    else if (typeof item === 'number' && Number.isFinite(item)) values[field.fmFieldName] = String(item);
  }
  return {
    recordId: record.recordId,
    ...(record.modId !== undefined ? { modId: record.modId } : {}),
    values
  };
}

/** Staff reads and writes in deployment: the form's mapped fields only, on the form's own layout. */
const EXPORT_CEILING = 10000;

export async function deployStaffList(
  config: DataApiConfig,
  layout: string,
  fields: ReadonlyArray<DeployField>,
  full = false,
  fetchFn?: typeof fetch
): Promise<{ status: 'ok'; records: DeployRecord[]; truncated?: true; foundCount?: number } | { status: 'rejected' | 'uncertain' }> {
  try {
    const page = await dataApiListRecords(config, layout, 200, undefined, fetchFn);
    const found = page.foundCount;
    let rows = page.records;
    if (full) {
      // The export carries EVERY submission, up to a documented ceiling. A page that cannot be
      // read fails the export loudly rather than cutting the file silently.
      // The ceiling alone bounds the walk: a count that understates must not end it early.
      for (let gathered = rows.length; gathered < EXPORT_CEILING;) {
        const more = (await dataApiListRecords(config, layout, 200, gathered + 1, fetchFn)).records;
        rows = rows.concat(more);
        gathered += more.length;
        // Only an empty page ends the walk: a capped page size must not end the export
        // early. Rows the server sent are kept - only the ceiling cuts.
        if (more.length === 0) break;
      }
      rows = rows.slice(0, EXPORT_CEILING);
    } else if (found !== undefined && found > rows.length) {
      // A table longer than one page shows its NEWEST submissions: what just arrived is what
      // the review is for. The tail is an improvement - a blip keeps the page that arrived.
      try {
        const tail = await dataApiListRecords(config, layout, 200, Math.max(1, found - 200 + 1), fetchFn);
        if (tail.records.length) rows = tail.records;
      } catch {
        /* keep the head page */
      }
    }
    const records = rows.map((record) => shape(fields, record, full ? 10000 : 1024));
    // A capped list says it is capped: the count the server reports is what says how much lies
    // beyond the cap.
    // A ceiling cut is a cut whatever the count says: an understated count must not hide it.
    const truncated = (full && records.length >= EXPORT_CEILING)
      || (found !== undefined ? found > records.length : (!full && rows.length > 200));
    return {
      status: 'ok',
      records,
      ...(truncated ? { truncated: true } : {}),
      ...(found !== undefined ? { foundCount: found } : {})
    };
  } catch {
    return { status: 'uncertain' };
  }
}

/**
 * The staff summary views' bounded read: pages through the complete layout up to EXPORT_CEILING,
 * shaping only the requested fields. `complete` is true only when every record the server reports
 * (or every record before an empty page) is in hand and nothing hit the ceiling.
 */
async function readCompleteStaffRows(
  config: DataApiConfig,
  layout: string,
  fields: ReadonlyArray<DeployField>,
  fetchFn?: typeof fetch
): Promise<
  | { status: 'ok'; rows: StaffDashboardRow[]; complete: boolean; foundCount?: number }
  | { status: 'rejected' | 'uncertain' }
> {
  try {
    const names = [...new Set(fields.map((field) => field.fmFieldName))];
    const first = await dataApiListRecords(config, layout, 200, undefined, fetchFn);
    const found = first.foundCount;
    // More than the ceiling can never be complete, so the rest is not read just to say so.
    if (found !== undefined && found > EXPORT_CEILING) return { status: 'ok', rows: [], complete: false, foundCount: found };
    let raw = first.records;
    let endedOnEmpty = raw.length === 0;
    while (!endedOnEmpty && raw.length < EXPORT_CEILING) {
      const more = (await dataApiListRecords(config, layout, 200, raw.length + 1, fetchFn)).records;
      if (more.length === 0) {
        endedOnEmpty = true;
        break;
      }
      raw = raw.concat(more);
    }
    const capped = raw.slice(0, EXPORT_CEILING);
    // A count that understates does not end the walk early, but it still bounds completeness:
    // fewer rows than reported means the ceiling cut the set off.
    const complete = found !== undefined ? capped.length >= found : endedOnEmpty;
    const rows: StaffDashboardRow[] = capped.map((record) => {
      const values: Record<string, string> = {};
      for (const name of names) {
        const item = record.fieldData[name];
        if (typeof item === 'string') values[name] = item;
        else if (typeof item === 'number' && Number.isFinite(item)) values[name] = String(item);
      }
      return { recordId: record.recordId, values };
    });
    return { status: 'ok', rows, complete, ...(found !== undefined ? { foundCount: found } : {}) };
  } catch {
    return { status: 'uncertain' };
  }
}

export function deployStaffDashboard(
  config: DataApiConfig,
  layout: string,
  fields: ReadonlyArray<DeployField>,
  fetchFn?: typeof fetch
): ReturnType<typeof readCompleteStaffRows> {
  return readCompleteStaffRows(config, layout, fields, fetchFn);
}

export function deployStaffTimeline(
  config: DataApiConfig,
  layout: string,
  fields: ReadonlyArray<DeployField>,
  fetchFn?: typeof fetch
): ReturnType<typeof readCompleteStaffRows> {
  return readCompleteStaffRows(config, layout, fields, fetchFn);
}

export function deployStaffCalendar(
  config: DataApiConfig,
  layout: string,
  fields: ReadonlyArray<DeployField>,
  fetchFn?: typeof fetch
): ReturnType<typeof readCompleteStaffRows> {
  return readCompleteStaffRows(config, layout, fields, fetchFn);
}

export async function deployStaffGet(
  config: DataApiConfig,
  layout: string,
  fields: ReadonlyArray<DeployField>,
  recordId: string,
  fetchFn?: typeof fetch,
  definition?: IntakeDefinition
): Promise<{ status: 'ok'; record: DeployRecord } | { status: 'rejected' | 'uncertain' | 'invalid' }> {
  if (!validRecordId(recordId)) return { status: 'invalid' };
  try {
    const record = await dataApiGetRecord(config, layout, recordId, fetchFn);
    return record ? { status: 'ok', record: { ...shape(fields, record), ...(definition?.related?.length ? { related: intakeRelatedRecords(definition, record.portalData) } : {}) } } : { status: 'invalid' };
  } catch {
    return { status: 'uncertain' };
  }
}

/**
 * Attach staged files to a record that was just created: the record first, the files after.
 * The receipt is this module's own `fm-<recordId>` - the format is read where it is written.
 */
export async function deployIntakeFiles(config: DataApiConfig, layout: string, receipt: string,
  files: ReadonlyArray<{ fieldName: string; name: string; type: string; bytes: Buffer }>,
  fetchFn?: typeof fetch): Promise<boolean> {
  const recordId = receipt.startsWith('fm-') ? receipt.slice(3) : '';
  if (!recordId) return false;
  let all = true;
  for (const file of files) {
    const sent = await dataApiUploadContainer(config, layout, recordId, file.fieldName, file, fetchFn).catch(() => false);
    if (!sent) all = false;
  }
  return all;
}

/**
 * The delete contract the staff route enforces before any adapter runs (SureForgeTech/
 * sureforge-fm-data-api#809, docs/ADR/ADR-0006). `staffDeleteRefusal` returns the reason the
 * contract is unmet, or undefined only when every condition holds: the host opted in, the
 * caller's account may change records in this view, the destination layout exists, a valid
 * record id and the record's current version travel with the request, and an atomic
 * compare-and-delete exists upstream.
 */
export interface StaffDeleteContext {
  role: 'edit' | 'view';
  changesAllowed: boolean;
  hasDestinationLayout: boolean;
  recordId?: unknown;
  modId?: unknown;
}

/**
 * The host's explicit opt-in for staff record deletion. Default off: an unset or any other
 * value leaves the capability disabled.
 */
export function staffDeleteFeatureEnabled(environment: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return environment.FMWEB_STAFF_DELETE_ENABLED === '1';
}

// The deciding condition. The FileMaker Data API's Delete endpoint documents no modId
// precondition, so a read followed by a REST Delete cannot compare and delete atomically: a
// version the caller confirmed can be overtaken by an edit before the delete lands. Until an
// authorized integrator validates an atomic compare-and-delete on a disposable fixture, the
// capability is treated as unavailable whatever the host sets, and no upstream delete ships.
const ATOMIC_DELETE_CONTRACT_MET = false;

/**
 * Why a staff delete must be refused, in the order the contract is checked. The route answers
 * with the refusal before any adapter is called, so a denied delete never reaches FileMaker.
 */
export function staffDeleteRefusal(
  context: StaffDeleteContext,
  environment: Readonly<Record<string, string | undefined>> = process.env
): string | undefined {
  if (!staffDeleteFeatureEnabled(environment)) return 'Staff record deletion is not enabled on this deployment.';
  if (context.role !== 'edit') return 'This account can read the records but not delete them.';
  if (!context.changesAllowed) return 'These records can be read but not changed here.';
  if (!context.hasDestinationLayout) return 'This form has no FileMaker layout to delete from.';
  if (typeof context.recordId !== 'string' || !validRecordId(context.recordId)) {
    return 'This record ID is invalid. Return to the list and open the record again.';
  }
  if (typeof context.modId !== 'string') return 'The record’s current version could not be confirmed.';
  if (!ATOMIC_DELETE_CONTRACT_MET) {
    return 'Staff record deletion is unavailable: the upstream delete cannot yet compare and delete atomically.';
  }
  return undefined;
}

export async function deployStaffEdit(
  config: DataApiConfig,
  layout: string,
  recordId: string,
  modId: string,
  fieldData: Readonly<Record<string, string | number>>,
  fetchFn?: typeof fetch
): Promise<{ status: 'ok'; modId?: string } | { status: 'conflict' | 'uncertain' }
  | { status: 'invalid'; errors: Array<{ message: string }> }> {
  if (!validRecordId(recordId)) {
    return { status: 'invalid', errors: [{ message: 'This record ID is invalid. Return to the list and open the record again.' }] };
  }
  try {
    const result = await dataApiEditRecord(config, layout, recordId, { ...fieldData }, modId, fetchFn);
    if (result === 'conflict') return { status: 'conflict' };
    return result ? { status: 'ok', ...(result.modId !== undefined ? { modId: result.modId } : {}) }
      : { status: 'invalid', errors: [{ message: 'This record no longer exists. Return to the list to see the remaining records.' }] };
  } catch {
    return { status: 'uncertain' };
  }
}
