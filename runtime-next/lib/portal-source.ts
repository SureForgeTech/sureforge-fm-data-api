// Where a portal's records come from: the deployment's FileMaker account through the server-side
// Data API adapter, or - in the private preview - the submissions this preview accepted. Either
// way the browser never talks to the source: it asks the portal, and the portal decides what it
// may see.
import type { IntakeDefinition } from '@fmweb/shared';
import { dataApiConfig, dataApiListRecords, type DataApiConfig } from './filemaker-data-api';
import { deployMode } from './preview-security';
import { portalView, type PortalSource, type PortalSourceRecord } from './portal-views';

/** The preview's own accepted submissions, bounded like every other preview store. */
const previewSubmissions = new Map<string, PortalSourceRecord[]>();
const PREVIEW_RECORDS = 200;

export function rememberPreviewSubmission(intakeId: string, recordId: string,
  fieldData: Readonly<Record<string, string | number>>): void {
  const held = previewSubmissions.get(intakeId) ?? [];
  held.push({ recordId, values: { ...fieldData } });
  while (held.length > PREVIEW_RECORDS) held.shift();
  previewSubmissions.set(intakeId, held);
}

export function previewPortalSource(intakeId: string): PortalSource {
  return { all: async () => [...(previewSubmissions.get(intakeId) ?? [])] };
}

/** The documented bound of a record walk: the same order of ceiling as the staff export. */
const RECORD_CEILING = 10000;

/**
 * The deployment source: the form's own layout through the least-privilege account. It walks the
 * records to the ceiling and reduces each to the fields named here - the allowlist decides those,
 * and the source reads nothing else into the reply.
 */
export function deployPortalSource(config: DataApiConfig, layout: string,
  fieldNames: ReadonlyArray<string>, fetchFn?: typeof fetch): PortalSource {
  return {
    async all(): Promise<PortalSourceRecord[]> {
      const wanted = new Set(fieldNames);
      const records: PortalSourceRecord[] = [];
      let offset: number | undefined;
      for (;;) {
        const page = await dataApiListRecords(config, layout, 200, offset, fetchFn);
        for (const record of page.records) {
          if (records.length >= RECORD_CEILING) return records;
          const values: Record<string, unknown> = {};
          for (const [name, value] of Object.entries(record.fieldData ?? {})) {
            if (wanted.has(name)) values[name] = value;
          }
          records.push({ recordId: record.recordId, values });
        }
        // Only an empty page ends the walk; a page the server capped must not end it early.
        if (page.records.length === 0 || records.length >= RECORD_CEILING) return records;
        // FileMaker's offset is 1-based: the next page starts one past the last row read.
        offset = (offset ?? 1) + page.records.length;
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
  kind: 'list' | 'detail', fetchFn?: typeof fetch): PortalSource | undefined {
  const view = portalView(definition, kind);
  const names = [...new Set([...view.fields, ...view.filter].map((field) => field.fmFieldName))];
  if (deployMode()) {
    const config = dataApiConfig();
    if (!config) return undefined;
    return deployPortalSource(config, layoutName, names, fetchFn);
  }
  return previewPortalSource(definition.id);
}
