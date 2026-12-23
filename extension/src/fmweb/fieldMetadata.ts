import { fieldType, layoutFieldKind, recordFieldRequired } from '@fmweb/shared/dist/record-edit';
import type { StandardFieldMetadata } from '@fmweb/shared/dist/field-standards';
import { extractValueLists } from '../utils/valueListParser';
import { extractFieldsFromMetadata } from '../services/schemaService';

export interface DesignerFieldMetadata extends StandardFieldMetadata {
  kind?: ReturnType<typeof layoutFieldKind>;
  /** A global field: the kind of a global container reads 'container', so the flag is kept apart. */
  global?: boolean;
  required?: boolean;
  /** FileMaker fills the field in when a record is created. */
  autoEnter?: boolean;
  options?: string[];
}

export interface DesignerLayoutMetadata {
  layoutName: string;
  fields: DesignerFieldMetadata[];
  portals: Array<{ name: string; fields: string[] }>;
}

/** Preserve metadata order and exact identifiers; never alphabetize or normalize names. */
export function designerLayoutMetadata(
  layoutName: string,
  metadata: Record<string, unknown>
): DesignerLayoutMetadata {
  const response =
    metadata.response && typeof metadata.response === 'object'
      ? (metadata.response as Record<string, unknown>)
      : {};
  const valueLists = extractValueLists({ valueLists: metadata.valueLists ?? response.valueLists });
  const fields = extractFieldsFromMetadata(metadata)
    .filter((field) => field.name.length > 0)
    .map((field) => ({
      name: field.name,
      type: field.result ?? field.type,
      kind: layoutFieldKind(field),
      global:
        field.global === true ||
        fieldType(field.global) === 'true' ||
        fieldType(field.type) === 'global' ||
        undefined,
      required: recordFieldRequired(field),
      autoEnter: field.autoEnter === true || undefined,
      options: Array.isArray(field.values)
        ? field.values
            .map((value) =>
              value && typeof value === 'object'
                ? String((value as Record<string, unknown>).value ?? '')
                : String(value)
            )
            .filter((value) => value !== '-')
        : valueLists
            .find((list) => list.name === field.valueList)
            ?.values.map((item) => item.value),
      maxLength:
        typeof field.maxLength === 'number'
          ? field.maxLength
          : typeof field.maxCharacters === 'number'
            ? field.maxCharacters
            : undefined,
      height: typeof field.height === 'number' ? field.height : undefined,
      displayType: typeof field.displayType === 'string' ? field.displayType : undefined,
      multiline:
        field.multiline === true ||
        ['textarea', 'multiline'].includes(
          String(field.displayType ?? '')
            .toLowerCase()
            .replace(/[ -]/g, '')
        ) ||
        ['longtext', 'multilinetext', 'multiline'].includes(
          String(field.result ?? field.type ?? '')
            .toLowerCase()
            .replace(/[ -]/g, '')
        ),
      optionCount: Array.isArray(field.values)
        ? field.values.filter(
            (value) =>
              (value && typeof value === 'object'
                ? String((value as Record<string, unknown>).value ?? '')
                : String(value)) !== '-'
          ).length
        : (valueLists.find((list) => list.name === field.valueList)?.values.length ??
          (typeof field.optionCount === 'number' ? field.optionCount : undefined))
    }));
  const rawPortals = metadata.portalMetaData ?? response.portalMetaData;
  const portals =
    rawPortals && typeof rawPortals === 'object' && !Array.isArray(rawPortals)
      ? Object.entries(rawPortals).map(([name, entries]) => ({
          name,
          fields: Array.isArray(entries)
            ? extractFieldsFromMetadata({ fields: entries }).map((field) => field.name)
            : []
        }))
      : [];
  return { layoutName, fields, portals };
}

/** Source-less layouts have a cross-layout palette. Bound its compact descriptors, not identifiers. */
export function boundedDesignerFields(
  layouts: DesignerLayoutMetadata[],
  maxBytes = 256 * 1024
): DesignerFieldMetadata[] {
  const fields: DesignerFieldMetadata[] = [];
  const seen = new Set<string>();
  let bytes = 2;
  for (const layout of layouts)
    for (const field of layout.fields) {
      if (seen.has(field.name)) continue;
      const size = Buffer.byteLength(JSON.stringify(field), 'utf8') + (fields.length ? 1 : 0);
      if (bytes + size > maxBytes) continue;
      bytes += size;
      seen.add(field.name);
      fields.push(field);
    }
  return fields;
}

/** Full portal field descriptors, including the portal field's own value list. */
export function designerPortalMetadata(
  metadata: Record<string, unknown>
): Array<{ name: string; fields: DesignerFieldMetadata[] }> {
  const response =
    metadata.response && typeof metadata.response === 'object'
      ? (metadata.response as Record<string, unknown>)
      : {};
  const portals = metadata.portalMetaData ?? response.portalMetaData;
  if (!portals || typeof portals !== 'object' || Array.isArray(portals)) return [];
  return Object.entries(portals).map(([name, entries]) => ({
    name,
    fields: designerLayoutMetadata(name, {
      fieldMetaData: Array.isArray(entries) ? entries : [],
      valueLists: metadata.valueLists ?? response.valueLists
    }).fields.map((field) => ({
      ...field,
      options: field.options?.filter((value) => value !== '-')
    }))
  }));
}
