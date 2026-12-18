import type { IntakeDefinition, IntakeField } from '@fmweb/shared';
import {
  designerLayoutMetadata,
  designerPortalMetadata,
  type DesignerFieldMetadata
} from '../fmweb/fieldMetadata';
import type { SchemaMetadataResult, SchemaSnapshot } from '../types/fm';
import { containerAppFields, writableAppFields } from './fmWebAppModel';
import { extractFieldsFromMetadata } from './schemaService';

export type SchemaCheckIssueKind = 'removed-or-renamed' | 'incompatible-type' | 'lost-writability';

export interface SchemaCheckIssue {
  kind: SchemaCheckIssueKind;
  /** Exact FileMaker field (or portal) name as mapped by the form. */
  fieldName: string;
  fieldLabel: string;
  detail: string;
}

export type SchemaCheckEvidence =
  'snapshot-and-live' | 'live-only' | 'missing-snapshot' | 'stale-cache' | 'metadata-unavailable';

export interface PortalSchemaCheck {
  formId: string;
  title: string;
  layoutName: string;
  /**
   * `blocked`: an observed incompatibility on current metadata. `unverified`: no observed break,
   * but the saved snapshot or fresh live metadata needed to prove compatibility is missing or
   * stale. `ok`: fresh live metadata and a saved snapshot both match every dependency.
   */
  status: 'ok' | 'blocked' | 'unverified';
  evidence: SchemaCheckEvidence;
  issues: SchemaCheckIssue[];
  snapshotCapturedAt?: string;
}

export interface SchemaCheckInput {
  definition: IntakeDefinition;
  layoutName: string;
  savedSnapshot?: SchemaSnapshot;
  current: SchemaMetadataResult;
  offlineMode: boolean;
}

function liveType(field: DesignerFieldMetadata): string {
  return (field.type ?? '').trim().toLowerCase() || 'unknown';
}

function scalarTypeCompatible(kind: IntakeField['kind'], live: DesignerFieldMetadata): boolean {
  const type = liveType(live);
  if (type === 'container') return false;
  if (kind === 'number') return type === 'number';
  if (kind === 'date') return type === 'date';
  return true;
}

function checkField(
  fmFieldName: string,
  label: string,
  kind: IntakeField['kind'],
  byName: ReadonlyMap<string, DesignerFieldMetadata>,
  writable: ReadonlySet<string>,
  containers: ReadonlySet<string>,
  savedByName: ReadonlyMap<string, unknown>,
  snapshotCapturedAt: string | undefined,
  issues: SchemaCheckIssue[]
): void {
  const live = byName.get(fmFieldName);
  if (!live) {
    const baseline = savedByName.has(fmFieldName)
      ? `was in the saved snapshot (${snapshotCapturedAt ?? 'unknown date'}) but is missing from the current layout (renamed or removed)`
      : 'is missing from the current layout';
    issues.push({
      kind: 'removed-or-renamed',
      fieldName: fmFieldName,
      fieldLabel: label,
      detail: baseline
    });
    return;
  }
  if (kind === 'file') {
    if (containers.has(fmFieldName)) return;
    if (liveType(live) === 'container') {
      issues.push({
        kind: 'lost-writability',
        fieldName: fmFieldName,
        fieldLabel: label,
        detail: 'is no longer a stored, nonglobal container field on this connection'
      });
    } else {
      issues.push({
        kind: 'incompatible-type',
        fieldName: fmFieldName,
        fieldLabel: label,
        detail: `form expects a container for a file upload, but the FileMaker field is now ${liveType(live)}`
      });
    }
    return;
  }
  if (!scalarTypeCompatible(kind, live)) {
    issues.push({
      kind: 'incompatible-type',
      fieldName: fmFieldName,
      fieldLabel: label,
      detail: `form expects ${kind}, but the FileMaker field is now ${liveType(live)}`
    });
    return;
  }
  if (!writable.has(fmFieldName)) {
    issues.push({
      kind: 'lost-writability',
      fieldName: fmFieldName,
      fieldLabel: label,
      detail: live.global
        ? 'is now a global field and cannot be written on this connection'
        : `is now read-only (${live.kind ?? 'calculation'}) on this connection`
    });
  }
}

/**
 * The publish dry run for one portal: compare its saved mapping and saved schema snapshot with
 * current layout metadata. Never mutates FileMaker; never calls missing or cached evidence a pass.
 */
export function checkPortalAgainstSchema(input: SchemaCheckInput): PortalSchemaCheck {
  const { definition, layoutName, savedSnapshot, current, offlineMode } = input;
  const issues: SchemaCheckIssue[] = [];
  const savedFields = savedSnapshot ? extractFieldsFromMetadata(savedSnapshot.metadata) : [];
  const savedByName = new Map(savedFields.map((field) => [field.name, field]));
  const base = {
    formId: definition.id,
    title: definition.title,
    layoutName,
    issues,
    ...(savedSnapshot ? { snapshotCapturedAt: savedSnapshot.capturedAt } : {})
  };

  if (current.supported && current.metadata) {
    const liveFields = designerLayoutMetadata(layoutName, current.metadata).fields;
    const byName = new Map(liveFields.map((field) => [field.name, field]));
    const writable = new Set(writableAppFields(liveFields).map((field) => field.name));
    const containers = new Set(containerAppFields(liveFields).map((field) => field.name));

    for (const field of definition.fields) {
      checkField(
        field.fmFieldName,
        field.label,
        field.kind,
        byName,
        writable,
        containers,
        savedByName,
        savedSnapshot?.capturedAt,
        issues
      );
    }
    const mappedNames = new Set(definition.fields.map((field) => field.fmFieldName));
    for (const column of definition.staffGrid?.columns ?? []) {
      // An unmapped grid column (such as a FileMaker calculation) may be read-only, but must exist.
      if (!mappedNames.has(column) && !byName.has(column)) {
        issues.push({
          kind: 'removed-or-renamed',
          fieldName: column,
          fieldLabel: column,
          detail: savedByName.has(column)
            ? `staff grid column was in the saved snapshot (${savedSnapshot?.capturedAt ?? 'unknown date'}) but is missing from the current layout`
            : 'staff grid column is missing from the current layout'
        });
      }
    }

    const portals = designerPortalMetadata(current.metadata);
    for (const group of definition.related ?? []) {
      const portal = portals.find((candidate) => candidate.name === group.portal);
      if (!portal) {
        issues.push({
          kind: 'removed-or-renamed',
          fieldName: group.portal,
          fieldLabel: group.label,
          detail: 'related portal is missing from the current layout'
        });
        continue;
      }
      const relatedByName = new Map(portal.fields.map((field) => [field.name, field]));
      const relatedWritable = new Set(writableAppFields(portal.fields).map((field) => field.name));
      const relatedContainers = new Set(
        containerAppFields(portal.fields).map((field) => field.name)
      );
      for (const field of group.fields) {
        checkField(
          field.fmFieldName,
          `${group.label}: ${field.label}`,
          field.kind,
          relatedByName,
          relatedWritable,
          relatedContainers,
          savedByName,
          savedSnapshot?.capturedAt,
          issues
        );
      }
    }
  }

  if (issues.length > 0) {
    return {
      ...base,
      status: 'blocked',
      evidence: savedSnapshot ? 'snapshot-and-live' : 'live-only'
    };
  }
  if (!current.supported || !current.metadata) {
    return { ...base, status: 'unverified', evidence: 'metadata-unavailable' };
  }
  if (!savedSnapshot) {
    return { ...base, status: 'unverified', evidence: 'missing-snapshot' };
  }
  if (offlineMode || current.fromCache) {
    return { ...base, status: 'unverified', evidence: 'stale-cache' };
  }
  return { ...base, status: 'ok', evidence: 'snapshot-and-live' };
}
