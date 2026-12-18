// @vitest-environment jsdom
// The record pages, rendered as server components: what they show, and who is let in.
import { readFile } from 'node:fs/promises';
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { intakeDefinitionSchema, INTAKE_SCHEMA_VERSION, type IntakeDefinition } from '@fmweb/shared';

vi.mock('next/headers', () => ({ cookies: async () => ({ toString: () => '' }) }));
vi.mock('next/navigation', () => ({ notFound: () => { throw new Error('not-found'); } }));
const state = globalThis as unknown as {
  __example?: { definition: unknown; layout: unknown };
  __source?: unknown;
  __staff?: boolean | { name: string; role: 'edit' | 'view' };
};
vi.mock('./intake-registry', () => ({ previewIntakes: { load: async () => state.__example } }));
vi.mock('./portal-source', () => ({ portalSourceFor: () => state.__source }));
vi.mock('./staff-session', () => ({
  staffSignedIn: () => Boolean(state.__staff),
  staffIdentityFor: () => (state.__staff ? (typeof state.__staff === 'object' ? state.__staff : { name: 'staff', role: 'edit' }) : undefined),
  staffAccounts: () => []
}));

import PortalRecords, { generateMetadata as listMetadata } from '../app/portal/[id]/page';
import PortalRecord, { generateMetadata as recordMetadata } from '../app/portal/[id]/record/[recordId]/page';

const definition = intakeDefinitionSchema.parse({
  schemaVersion: INTAKE_SCHEMA_VERSION, id: 'directory', layoutId: '11111111-1111-4111-8111-111111111111',
  environmentId: 'development', title: 'People', submitLabel: 'Add contact',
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
    expect(html).toContain('<h1>People</h1>');
    expect(html).toContain('<a href="/intake/directory">Add contact</a>');
    expect(html).toContain('<input id="q"');
    // The file field is never on the page, and neither is the value it holds: the records carry
    // container references, and a removed allowlist cut would leak them here.
    expect(html).not.toContain('CV');
    expect(html).not.toContain('cv-token');
    const second = renderToStaticMarkup(await PortalRecords({
      params: Promise.resolve({ id: 'directory' }), searchParams: Promise.resolve({ page: '2' })
    }));
    expect(second).toContain('Alan');
  });

  it('keeps search available after a no-match search and offers a link to reset it', async () => {
    arm();
    const page = await PortalRecords({
      params: Promise.resolve({ id: 'directory' }), searchParams: Promise.resolve({ q: 'Nobody' })
    });
    const doc = new DOMParser().parseFromString(renderToStaticMarkup(page), 'text/html');
    expect(doc.querySelector('form')?.getAttribute('action')).toBe('/portal/directory');
    expect(doc.querySelector<HTMLInputElement>('input[name="q"]')?.value).toBe('Nobody');
    expect(doc.body.textContent).toContain('No records match “Nobody”.');
    expect(doc.querySelector('a[href="/portal/directory"]')?.textContent).toBe('Show all');
  });

  it('uses only the form title and noindex for record data, without looking up a record for metadata', async () => {
    arm();
    const get = vi.fn();
    state.__source = { ...source, get };
    const params = Promise.resolve({ id: 'directory', recordId: 'r1' });
    expect(await listMetadata({ params })).toEqual({ title: 'People', robots: { index: false } });
    expect(await recordMetadata({ params })).toEqual({ title: 'People', robots: { index: false } });
    expect(get).not.toHaveBeenCalled();
  });

  it('renders a keyboard-scrollable table with named links and a styled label/value detail view', async () => {
    arm();
    const params = Promise.resolve({ id: 'directory', recordId: 'r1' });
    const list = await PortalRecords({ params, searchParams: Promise.resolve({}) });
    const detail = await PortalRecord({ params });
    const style = document.createElement('style');
    style.textContent = await readFile('app/styles.css', 'utf8');
    const container = document.createElement('div');
    container.innerHTML = renderToStaticMarkup(list) + renderToStaticMarkup(detail);
    document.head.append(style);
    document.body.append(container);
    try {
      const region = container.querySelector<HTMLElement>('[role="region"][aria-label="Records table"]')!;
      expect(region.tabIndex).toBe(0);
      expect(getComputedStyle(region).overflowX).toBe('auto');
      expect(getComputedStyle(region.querySelector('table')!).width).toBe('100%');
      expect(getComputedStyle(region.querySelector('th')!).textAlign).toBe('start');
      const cell = getComputedStyle(region.querySelector('td')!);
      expect(cell.padding).toBe('10px 14px');
      expect(cell.borderBlockEnd).toContain('solid');
      expect(Array.from(region.querySelectorAll('td a'), (link) => link.getAttribute('aria-label'))).toEqual(['Open Ada', 'Open Grace']);
      expect(container.querySelector('dl dt')?.textContent).toBe('Name');
      expect(container.querySelector('dl dd')?.textContent).toBe('Ada');
      expect(getComputedStyle(container.querySelector('dl > div')!).display).toBe('grid');
      const focusRule = Array.from(style.sheet!.cssRules)
        .find((rule): rule is CSSStyleRule => 'selectorText' in rule && String(rule.selectorText).includes('.portal-shell :focus-visible'));
      expect(focusRule?.style.getPropertyValue('outline')).toContain('2px solid');
    } finally {
      style.remove();
      container.remove();
    }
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
    // A signed-in account without a workspace grant for a restricted view gets not-found.
    const { mkdtemp, writeFile } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const path = await import('node:path');
    const file = path.join(await mkdtemp(path.join(tmpdir(), 'fmweb-ws-page-')), 'workspaces.json');
    await writeFile(file, JSON.stringify({
      version: 1,
      workspaces: [{ id: 'dispatch', title: 'Dispatch', accounts: ['alice'], views: ['directory'] }]
    }));
    vi.stubEnv('FMWEB_WORKSPACES_FILE', file);
    state.__staff = { name: 'bob', role: 'edit' };
    await expect(PortalRecords({
      params: Promise.resolve({ id: 'directory' }), searchParams: Promise.resolve({})
    })).rejects.toThrow('not-found');
    state.__staff = { name: 'alice', role: 'edit' };
    expect(renderToStaticMarkup(await PortalRecords({
      params: Promise.resolve({ id: 'directory' }), searchParams: Promise.resolve({})
    }))).toContain('Ada');
    vi.unstubAllEnvs();
  });
});
