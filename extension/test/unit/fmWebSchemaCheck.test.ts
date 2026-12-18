import { describe, expect, it } from 'vitest';
import { eventRegistrationExample, type IntakeDefinition } from '@fmweb/shared';
import type {
  FileMakerFieldMetadata,
  SchemaMetadataResult,
  SchemaSnapshot
} from '../../src/types/fm';
import { checkPortalAgainstSchema } from '../../src/services/fmWebSchemaCheck';

function snapshotOf(
  fields: FileMakerFieldMetadata[],
  capturedAt = '2026-12-18T00:00:00.000Z'
): SchemaSnapshot {
  return {
    id: 'snap-1',
    profileId: 'profile-1',
    layout: ' Registrations ',
    capturedAt,
    source: 'auto',
    metadata: { fieldMetaData: fields },
    schemaVersion: 1
  };
}

function liveResult(fields: FileMakerFieldMetadata[], fromCache = false): SchemaMetadataResult {
  return {
    supported: true,
    fromCache,
    metadata: { fieldMetaData: fields },
    fields
  };
}

const baseFields: FileMakerFieldMetadata[] = [
  { name: ' Full Name ', type: 'text', result: 'text' },
  { name: 'Email Address', type: 'text', result: 'text' },
  { name: 'Guests', type: 'number', result: 'number' },
  { name: 'Session', type: 'text', result: 'text' },
  { name: 'Notes', type: 'text', result: 'text' }
];

function mappedForm(id: string, title: string): IntakeDefinition {
  const base = eventRegistrationExample().definition;
  return {
    ...base,
    id,
    title,
    fields: [
      ...base.fields,
      {
        id: 'guests',
        fmFieldName: 'Guests',
        label: 'Guests',
        kind: 'number',
        required: false,
        helpText: '',
        maxLength: 12
      }
    ],
    staffGrid: { columns: [' Full Name ', 'Guests', 'Display Name'] }
  };
}

const saved = snapshotOf([
  ...baseFields,
  { name: 'Display Name', type: 'calculation', result: 'text' }
]);

describe('pre-publish schema dry run', () => {
  it('passes only when fresh live metadata and a saved snapshot both agree with the mapping', () => {
    const live = liveResult([
      ...baseFields,
      { name: 'Display Name', type: 'calculation', result: 'text' }
    ]);
    const result = checkPortalAgainstSchema({
      definition: mappedForm('portal-a', 'Portal A'),
      layoutName: ' Registrations ',
      savedSnapshot: saved,
      current: live,
      offlineMode: false
    });
    expect(result).toMatchObject({
      formId: 'portal-a',
      status: 'ok',
      evidence: 'snapshot-and-live',
      issues: []
    });
  });

  it('catches a rename and a removal across both portals sharing the layout while keeping the control publishable', () => {
    // Full Name renamed to Attendee Name, and Notes removed.
    const live = liveResult([
      { name: 'Attendee Name', type: 'text', result: 'text' },
      { name: 'Email Address', type: 'text', result: 'text' },
      { name: 'Guests', type: 'number', result: 'number' },
      { name: 'Session', type: 'text', result: 'text' },
      { name: 'Display Name', type: 'calculation', result: 'text' }
    ]);
    const a = checkPortalAgainstSchema({
      definition: mappedForm('portal-a', 'Portal A'),
      layoutName: ' Registrations ',
      savedSnapshot: saved,
      current: live,
      offlineMode: false
    });
    const b = checkPortalAgainstSchema({
      definition: mappedForm('portal-b', 'Portal B'),
      layoutName: ' Registrations ',
      savedSnapshot: saved,
      current: live,
      offlineMode: false
    });
    for (const [check, id] of [
      [a, 'portal-a'],
      [b, 'portal-b']
    ] as const) {
      expect(check.status).toBe('blocked');
      expect(check.formId).toBe(id);
      expect(check.issues.map((issue) => [issue.fieldName, issue.kind])).toEqual([
        [' Full Name ', 'removed-or-renamed'],
        ['Notes', 'removed-or-renamed']
      ]);
    }

    // Unaffected control on its own layout with its own matching snapshot and live metadata.
    const controlForm: IntakeDefinition = {
      ...eventRegistrationExample().definition,
      id: 'portal-c',
      title: 'Control',
      fields: [
        {
          id: 'first',
          fmFieldName: 'FirstName',
          label: 'First name',
          kind: 'text',
          required: true,
          helpText: '',
          maxLength: 80
        }
      ]
    };
    const controlFields = [{ name: 'FirstName', type: 'text', result: 'text' }];
    const intactControl = checkPortalAgainstSchema({
      definition: controlForm,
      layoutName: ' Contacts ',
      savedSnapshot: { ...saved, layout: ' Contacts ', metadata: { fieldMetaData: controlFields } },
      current: liveResult(controlFields),
      offlineMode: false
    });
    expect(intactControl).toMatchObject({ formId: 'portal-c', status: 'ok', issues: [] });
  });

  it('flags an incompatible type change separately from an observed loss of writability', () => {
    const live = liveResult([
      { name: ' Full Name ', type: 'text', result: 'text' },
      { name: 'Email Address', type: 'text', result: 'text' },
      // Guests changed from number to text; Notes became a calculation (read-only).
      { name: 'Guests', type: 'text', result: 'text' },
      { name: 'Session', type: 'text', result: 'text' },
      { name: 'Notes', type: 'calculation', result: 'text' },
      { name: 'Display Name', type: 'calculation', result: 'text' }
    ]);
    const result = checkPortalAgainstSchema({
      definition: mappedForm('portal-a', 'Portal A'),
      layoutName: ' Registrations ',
      savedSnapshot: saved,
      current: live,
      offlineMode: false
    });
    expect(result.status).toBe('blocked');
    expect(result.issues.map((issue) => [issue.fieldName, issue.kind])).toEqual([
      ['Notes', 'lost-writability'],
      ['Guests', 'incompatible-type']
    ]);
    expect(result.issues[1]!.detail).toMatch(/number/i);
    expect(result.issues[0]!.detail).toMatch(/read-only|calculation/i);
  });

  it('distinguishes missing, stale, and unavailable evidence from a successful check', () => {
    const liveFields = [
      ...baseFields,
      { name: 'Display Name', type: 'calculation', result: 'text' }
    ];
    const live = liveResult(liveFields);
    // 1. No saved snapshot: live check ran, but there is no baseline to call verified.
    expect(
      checkPortalAgainstSchema({
        definition: mappedForm('portal-a', 'Portal A'),
        layoutName: ' Registrations ',
        savedSnapshot: undefined,
        current: live,
        offlineMode: false
      })
    ).toMatchObject({ status: 'unverified', evidence: 'missing-snapshot', issues: [] });

    // 2. Cached or offline metadata: never a fresh pass.
    expect(
      checkPortalAgainstSchema({
        definition: mappedForm('portal-a', 'Portal A'),
        layoutName: ' Registrations ',
        savedSnapshot: saved,
        current: liveResult(liveFields, true),
        offlineMode: false
      })
    ).toMatchObject({ status: 'unverified', evidence: 'stale-cache' });
    expect(
      checkPortalAgainstSchema({
        definition: mappedForm('portal-a', 'Portal A'),
        layoutName: ' Registrations ',
        savedSnapshot: saved,
        current: live,
        offlineMode: true
      })
    ).toMatchObject({ status: 'unverified', evidence: 'stale-cache' });

    // 3. Server/account does not share field details: unverified permissions, not an observed break.
    expect(
      checkPortalAgainstSchema({
        definition: mappedForm('portal-a', 'Portal A'),
        layoutName: ' Registrations ',
        savedSnapshot: saved,
        current: {
          supported: false,
          fromCache: false,
          fields: [],
          unavailableReason: 'server',
          message: 'No metadata access'
        },
        offlineMode: false
      })
    ).toMatchObject({ status: 'unverified', evidence: 'metadata-unavailable', issues: [] });

    // 4. Even without a saved snapshot, an observed live break still blocks.
    expect(
      checkPortalAgainstSchema({
        definition: mappedForm('portal-a', 'Portal A'),
        layoutName: ' Registrations ',
        savedSnapshot: undefined,
        current: liveResult(liveFields.filter((field) => field.name !== 'Notes')),
        offlineMode: false
      })
    ).toMatchObject({ status: 'blocked', evidence: 'live-only' });
  });

  it('clears only the remapped portal when it is repaired against current metadata', () => {
    const live = liveResult([
      { name: 'Attendee Name', type: 'text', result: 'text' },
      { name: 'Email Address', type: 'text', result: 'text' },
      { name: 'Guests', type: 'number', result: 'number' },
      { name: 'Session', type: 'text', result: 'text' },
      { name: 'Display Name', type: 'calculation', result: 'text' }
    ]);
    const broken = mappedForm('portal-a', 'Portal A');
    expect(
      checkPortalAgainstSchema({
        definition: broken,
        layoutName: ' Registrations ',
        savedSnapshot: saved,
        current: live,
        offlineMode: false
      }).status
    ).toBe('blocked');

    // Remap Portal A: Full Name -> Attendee Name, Notes omitted, and a fresh snapshot captured.
    const remapped: IntakeDefinition = {
      ...broken,
      fields: broken.fields
        .filter((field) => field.fmFieldName !== 'Notes')
        .map((field) =>
          field.fmFieldName === ' Full Name ' ? { ...field, fmFieldName: 'Attendee Name' } : field
        ),
      staffGrid: { columns: ['Attendee Name', 'Guests', 'Display Name'] }
    };
    const freshSnapshot = snapshotOf(live.fields, '2026-12-18T01:00:00.000Z');
    expect(
      checkPortalAgainstSchema({
        definition: remapped,
        layoutName: ' Registrations ',
        savedSnapshot: freshSnapshot,
        current: live,
        offlineMode: false
      })
    ).toMatchObject({ formId: 'portal-a', status: 'ok', issues: [] });

    // Portal B was not remapped: it stays blocked until repaired itself.
    expect(
      checkPortalAgainstSchema({
        definition: mappedForm('portal-b', 'Portal B'),
        layoutName: ' Registrations ',
        savedSnapshot: saved,
        current: live,
        offlineMode: false
      }).status
    ).toBe('blocked');
  });
});
