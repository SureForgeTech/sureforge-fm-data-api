// fmweb-managed: runtime template v12. Preview session security; keep this file identical to the shipped template.
// Server only: never import this module from a client component.
import type { IntakeAdapter } from './intake-submission';
import {
  dataApiCreateRecord,
  dataApiEditRecord,
  dataApiGetRecord,
  dataApiListRecords,
  type DataApiConfig
} from './filemaker-data-api';

export interface DeployField {
  fmFieldName: string;
}

export interface DeployRecord {
  recordId: string;
  modId?: string;
  values: Record<string, string>;
}

/**
 * The deployment mode's write seam: the same shape the extension's registration service
 * produces, over the server-side Data API adapter instead of the preview bridge. The intake
 * submission service keeps its own validation and duplicate protection around it.
 */
export function createDeployIntakeAdapter(config: DataApiConfig, layout: string, fetchFn?: typeof fetch): IntakeAdapter {
  return {
    async createRecord(fieldData): Promise<{ status: 'accepted'; receipt: string } | { status: 'rejected' | 'uncertain' }> {
      try {
        const created = await dataApiCreateRecord(config, layout, { ...fieldData }, fetchFn);
        return created ? { status: 'accepted', receipt: `fm-${created.recordId}` } : { status: 'rejected' };
      } catch (error) {
        // A 4xx answer is a definite refusal - the write did not happen. Anything else cannot
        // establish whether it did.
        const status = (error as { status?: number }).status;
        return typeof status === 'number' && status < 500 ? { status: 'rejected' } : { status: 'uncertain' };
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
export async function deployStaffList(
  config: DataApiConfig,
  layout: string,
  fields: ReadonlyArray<DeployField>,
  full = false,
  fetchFn?: typeof fetch
): Promise<{ status: 'ok'; records: DeployRecord[]; truncated?: true } | { status: 'rejected' | 'uncertain' }> {
  try {
    const page = await dataApiListRecords(config, layout, 200, fetchFn);
    const records = page.records.map((record) => shape(fields, record, full ? 10000 : 1024));
    // A capped list says it is capped: the count the server reports is what says there is more.
    return page.foundCount !== undefined && page.foundCount > records.length
      ? { status: 'ok', records, truncated: true }
      : { status: 'ok', records };
  } catch {
    return { status: 'uncertain' };
  }
}

export async function deployStaffGet(
  config: DataApiConfig,
  layout: string,
  fields: ReadonlyArray<DeployField>,
  recordId: string,
  fetchFn?: typeof fetch
): Promise<{ status: 'ok'; record: DeployRecord } | { status: 'rejected' | 'uncertain' | 'invalid' }> {
  try {
    const record = await dataApiGetRecord(config, layout, recordId, fetchFn);
    return record ? { status: 'ok', record: shape(fields, record) } : { status: 'invalid' };
  } catch {
    return { status: 'uncertain' };
  }
}

export async function deployStaffEdit(
  config: DataApiConfig,
  layout: string,
  recordId: string,
  modId: string,
  fieldData: Readonly<Record<string, string | number>>,
  fetchFn?: typeof fetch
): Promise<{ status: 'ok'; modId?: string } | { status: 'conflict' | 'rejected' | 'uncertain' | 'invalid' }> {
  try {
    const result = await dataApiEditRecord(config, layout, recordId, { ...fieldData }, modId, fetchFn);
    if (result === 'conflict') return { status: 'conflict' };
    return result ? { status: 'ok', ...(result.modId !== undefined ? { modId: result.modId } : {}) } : { status: 'invalid' };
  } catch {
    return { status: 'uncertain' };
  }
}
