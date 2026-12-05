// The record pages, rendered as server components: what they show, and who is let in.
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { intakeDefinitionSchema, INTAKE_SCHEMA_VERSION, type IntakeDefinition } from '@fmweb/shared';

vi.mock('next/headers', () => ({ cookies: async () => ({ toString: () => '' }) }));
vi.mock('next/navigation', () => ({ notFound: () => { throw new Error('not-found'); } }));
const state = globalThis as unknown as {
  __example?: { definition: unknown; layout: unknown };
  __source?: unknown;
  __staff?: boolean;
};
vi.mock('./intake-registry', () => ({ previewIntakes: { load: async () => state.__example } }));
vi.mock('./portal-source', () => ({ portalSourceFor: () => state.__source }));
vi.mock('./staff-session', () => ({ staffSignedIn: () => state.__staff === true }));

import PortalRecords from '../app/portal/[id]/page';
import PortalRecord from '../app/portal/[id]/record/[recordId]/page';

const definition = intakeDefinitionSchema.parse({
  schemaVersion: INTAKE_SCHEMA_VERSION, id: 'directory', layoutId: '11111111-1111-4111-8111-111111111111',
  environmentId: 'development', title: 'People',
  fields: [
    { id: 'name', fmFieldName: ' Full Name ', label: 'Name', kind: 'text' },
    { id: 'cv', fmFieldName: 'CV', label: 'CV', kind: 'file' }
  ],
  views: {
    list: { fields: ['name'], pageSize: 2 },
    detail: { fields: ['name'] }
  }
}) as IntakeDefinition;
const rows = [
    { recordId: 'r1', values: { ' Full Name ': 'Ada', CV: 'cv-token-1' } },
    { recordId: 'r2', values: { ' Full Name ': 'Grace', CV: 'cv-token-2' } },
    { recordId: 'r3', values: { ' Full Name ': 'Alan', CV: 'cv-token-3' } }
];
const source = {
  all: async () => rows,
  get: async (id: string) => rows.find((row) => row.recordId === id)
};

function arm(staff = false): void {
  state.__example = { definition, layout: { fmLayoutName: 'People' } };
  state.__source = source;
  state.__staff = staff;
}

describe('the record pages', () => {
  it('lists what the definition allows and pages it', async () => {
    arm();
    const html = renderToStaticMarkup(await PortalRecords({
      params: Promise.resolve({ id: 'directory' }), searchParams: Promise.resolve({ page: '1' })
    }));
    expect(html).toContain('Page 1 of 2');
    expect(html).toContain('Ada');
    expect(html).toContain('3 records');
    // The file field is never on the page, and neither is the value it holds: the records carry
    // container references, and a removed allowlist cut would leak them here.
    expect(html).not.toContain('CV');
    expect(html).not.toContain('cv-token');
    const second = renderToStaticMarkup(await PortalRecords({
      params: Promise.resolve({ id: 'directory' }), searchParams: Promise.resolve({ page: '2' })
    }));
    expect(second).toContain('Alan');
  });

  it('says when there is nothing, and when the records cannot be read', async () => {
    arm();
    state.__source = { all: async () => [] };
    const empty = renderToStaticMarkup(await PortalRecords({
      params: Promise.resolve({ id: 'directory' }), searchParams: Promise.resolve({})
    }));
    expect(empty).toContain('No records');
    state.__source = { all: async () => { throw new Error('down'); } };
    const broken = renderToStaticMarkup(await PortalRecords({
      params: Promise.resolve({ id: 'directory' }), searchParams: Promise.resolve({})
    }));
    expect(broken).toContain('could not be read');
  });

  it('opens one record, and turns a staff-only page away at the door', async () => {
    arm();
    const html = renderToStaticMarkup(await PortalRecord({ params: Promise.resolve({ id: 'directory', recordId: 'r1' }) }));
    expect(html).toContain('Ada');
    // A record outside the rules is not found.
    await expect(PortalRecord({ params: Promise.resolve({ id: 'directory', recordId: 'missing' }) })).rejects.toThrow('not-found');
    state.__example = {
      definition: { ...definition, views: { list: { fields: ['name'], access: 'staff' } } } as unknown as IntakeDefinition,
      layout: { fmLayoutName: 'People' }
    };
    state.__staff = false;
    const refused = renderToStaticMarkup(await PortalRecords({
      params: Promise.resolve({ id: 'directory' }), searchParams: Promise.resolve({})
    }));
    expect(refused).toContain('Staff sign-in is required');
  });
});
