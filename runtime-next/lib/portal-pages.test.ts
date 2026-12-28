// @vitest-environment jsdom
// The record pages, rendered as server components: what they show, and who is let in.
import { readFile } from 'node:fs/promises';
import { describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import CustomerSignIn from '../app/portal/[id]/customer-sign-in';
import { renderToStaticMarkup } from 'react-dom/server';
import { intakeDefinitionSchema, INTAKE_SCHEMA_VERSION, type IntakeDefinition } from '@fmweb/shared';

vi.mock('next/headers', () => ({ cookies: async () => ({ toString: () => '', get: () => state.__customer ? { value: state.__customer } : undefined }) }));
vi.mock('next/navigation', () => ({ notFound: () => { throw new Error('not-found'); }, redirect: (to: string) => { throw new Error('redirect ' + to); } }));
const state = globalThis as unknown as {
  __example?: { definition: unknown; layout: unknown };
  __source?: unknown;
  __customer?: string;
  __sample?: string;
  __staff?: boolean | { name: string; role: 'edit' | 'view' };
};
vi.mock('./intake-registry', () => ({ previewIntakes: { load: async () => state.__example } }));
const { portalSourceFor } = vi.hoisted(() => ({ portalSourceFor: vi.fn((..._args: unknown[]) => state.__source) }));
vi.mock('./portal-source', () => ({ portalSourceFor, sampleCustomer: () => state.__sample }));
vi.mock('./staff-session', () => ({
  staffSignedIn: () => Boolean(state.__staff),
  staffIdentityFor: () => (state.__staff ? (typeof state.__staff === 'object' ? state.__staff : { name: 'staff', role: 'edit' }) : undefined),
  staffAccounts: () => []
}));

import { requestCustomerCode, verifyCustomerCode } from './customer-session';
import PortalRecords, { generateMetadata as listMetadata } from '../app/portal/[id]/page';
import IntakePage from '../app/intake/[id]/page';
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

describe('pages that show records only', () => {
  const only = (views: unknown = definition.views): void => {
    arm();
    state.__example = { definition: { ...definition, views, recordUse: 'read-only' }, layout: { fmLayoutName: 'People' } };
  };
  it('lists the records without a link to add one', async () => {
    only();
    const html = renderToStaticMarkup(await PortalRecords({ params: Promise.resolve({ id: 'directory' }), searchParams: Promise.resolve({}) }));
    expect(html).toContain('Ada');
    expect(html).not.toContain('/intake/directory');
    expect(html).not.toContain('Add contact');
  });
  it('says why an empty preview is empty', async () => {
    only();
    state.__source = { all: async () => [], get: async () => undefined };
    const html = renderToStaticMarkup(await PortalRecords({ params: Promise.resolve({ id: 'directory' }), searchParams: Promise.resolve({}) }));
    expect(html).toContain('This preview has no records to show.');
  });
  it('sends the form address to the list, or to the staff area when visitors have no list', async () => {
    const open = () => IntakePage({ params: Promise.resolve({ id: 'directory' }) });
    only();
    await expect(open()).rejects.toThrow('redirect /portal/directory');
    only({ list: { ...definition.views!.list!, access: 'staff' } });
    await expect(open()).rejects.toThrow('redirect /staff/directory');
    only(null);
    await expect(open()).rejects.toThrow('redirect /staff/directory');
  });
});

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
      expect(cell.padding).toBe('12px 16px');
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
    expect(refused).toContain('href="/staff/directory"');
    state.__example = {
      definition: { ...definition, views: { detail: { fields: ['name'], access: 'staff' } } } as unknown as IntakeDefinition,
      layout: { fmLayoutName: 'People' }
    };
    expect(renderToStaticMarkup(await PortalRecord({ params: Promise.resolve({ id: 'directory', recordId: 'r1' }) })))
      .toContain('href="/staff/directory"');
    state.__example = {
      definition: { ...definition, views: { list: { fields: ['name'], access: 'staff' } } } as unknown as IntakeDefinition,
      layout: { fmLayoutName: 'People' }
    };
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

it('requires customer sign-in on both pages and hides another customer’s record like a missing record', async () => {
  const customer = intakeDefinitionSchema.parse({ ...definition,
    branding: { organizationName: 'Sample organization', accentColor: '#1f5eff' },
    fields: [...definition.fields, { id: 'owner', label: 'Owner', fmFieldName: 'Owner', kind: 'email' }],
    views: {
      customerEmailFieldId: 'owner',
      list: { fields: ['name'], access: 'customer' },
      detail: { fields: ['name'], access: 'customer' }
    }
  });
  const rows = [
    { recordId: '1', values: { ' Full Name ': 'Alice', Owner: 'alice@example.test' } },
    { recordId: '2', values: { ' Full Name ': 'Bob', Owner: 'bob@example.test' } }
  ];
  state.__example = { definition: customer, layout: {} };
  state.__source = { all: async () => rows, get: async (id: string) => rows.find((row) => row.recordId === id) };
  const params = Promise.resolve({ id: customer.id });
  const list = () => PortalRecords({ params, searchParams: Promise.resolve({}) });
  const detail = (recordId: string) => PortalRecord({ params: Promise.resolve({ id: customer.id, recordId }) });
  try {
    for (const page of [await list(), await detail('2')]) {
      const html = renderToStaticMarkup(page);
      expect(html).toMatch(/autocomplete="email"/i);
      expect(html).not.toContain('Bob');
      expect(html).toMatch(/data-portal-style="light" style="--portal-accent:#1f5eff/);
      expect(html).toContain('<p class="portal-organization">Sample organization</p>');
      expect(html).not.toContain('Sample data');
    }
    state.__sample = 'avery@example.com';
    for (const page of [await list(), await detail('2')]) {
      expect(renderToStaticMarkup(page)).toContain('Sample data. Try <strong>avery@example.com</strong>.');
    }
    state.__sample = undefined;
    const issued = requestCustomerCode(customer.id, 'alice@example.test');
    if (!('challenge' in issued)) throw new Error('No challenge');
    const result = verifyCustomerCode(customer.id, issued.challenge, issued.code);
    if (!result || !('token' in result)) throw new Error('No session');
    state.__customer = result.token;
    portalSourceFor.mockClear();
    for (const page of [await list(), await detail('1')]) {
      const html = renderToStaticMarkup(page);
      expect(html).toContain('Alice');
      expect(html).toContain('Signed in as alice@example.test');
      expect(html).toContain('Sign out');
      expect(html).not.toContain('Bob');
    }
    expect(portalSourceFor.mock.calls.map((args) => [args[2], args[4]])).toEqual([
      ['list', 'alice@example.test'], ['detail', 'alice@example.test']
    ]);
    await expect(detail('2')).rejects.toThrow('not-found');
    await expect(detail('absent')).rejects.toThrow('not-found');
  } finally {
    state.__customer = undefined;
    state.__sample = undefined;
    state.__example = undefined;
    state.__source = undefined;
  }
});

it.each(['list', 'detail'] as const)('shows the record read limit on the %s page without calling the source', async (kind) => {
  const customer = intakeDefinitionSchema.parse({ ...definition,
    fields: [...definition.fields, { id: 'owner', label: 'Owner', fmFieldName: 'Owner', kind: 'email' }],
    views: { customerEmailFieldId: 'owner', [kind]: { fields: ['name'], access: 'customer' } }
  });
  const address = `${kind}-limit@example.test`;
  const rows = [{ recordId: '1', values: { ' Full Name ': 'My record', Owner: address } }];
  state.__example = { definition: customer, layout: {} };
  state.__source = { all: async () => rows, get: async () => rows[0] };
  const params = Promise.resolve({ id: customer.id, recordId: '1' });
  const render = kind === 'list'
    ? () => PortalRecords({ params, searchParams: Promise.resolve({}) })
    : () => PortalRecord({ params });
  const clock = vi.spyOn(Date, 'now');
  clock.mockReturnValue(Date.now());
  try {
    const issued = requestCustomerCode(customer.id, address);
    if (!('challenge' in issued)) throw new Error('No challenge');
    const result = verifyCustomerCode(customer.id, issued.challenge, issued.code);
    if (!result || !('token' in result)) throw new Error('No session');
    state.__customer = result.token;
    portalSourceFor.mockClear();
    for (let count = 0; count < 60; count += 1) await render();
    expect(portalSourceFor).toHaveBeenCalledTimes(60);
    portalSourceFor.mockClear();
    const html = renderToStaticMarkup(await render());
    const page = new DOMParser().parseFromString(html, 'text/html');
    expect(page.querySelector('[role="alert"]')?.textContent).toBe('Too many record requests. Try again shortly.');
    expect(portalSourceFor).not.toHaveBeenCalled();
  } finally {
    clock.mockRestore();
    state.__customer = undefined;
    state.__example = undefined;
    state.__source = undefined;
  }
});

it('offers an accessible second step, shows preview guidance, and allows using another address', async () => {
  const host = document.createElement('div');
  document.body.append(host);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const root = createRoot(host);
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json({ challenge: 'challenge', previewCode: '0000012345' }, { status: 202 }))
    .mockResolvedValueOnce(Response.json({ error: 'That code could not be verified.' }, { status: 401 }));
  vi.stubGlobal('fetch', fetch);
  const change = (input: HTMLInputElement, value: string) => act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const submit = () => act(async () => {
    host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
  try {
    act(() => root.render(createElement(CustomerSignIn, { id: 'directory' })));
    const email = host.querySelector<HTMLInputElement>('#customer-email')!;
    expect(email.labels?.[0]?.textContent).toBe('Email address');
    expect(email.autocomplete).toBe('email');
    change(email, 'alice@example.test');
    await submit();
    expect(fetch.mock.calls[0]?.[1]?.body).toBe(JSON.stringify({ action: 'request', email: 'alice@example.test' }));
    expect(host.textContent).toContain('If that address has records here, a code is on its way.');
    expect(host.textContent).toContain('Preview code 0000012345. The published portal emails the code.');
    const code = host.querySelector<HTMLInputElement>('#customer-code')!;
    expect(code.labels?.[0]?.textContent).toBe('Sign-in code');
    expect(code.autocomplete).toBe('one-time-code');
    expect(code.inputMode).toBe('numeric');
    expect(code.pattern).toBe('[0-9]{10}');
    expect(code.maxLength).toBe(10);
    expect(document.activeElement).toBe(code);
    change(code, '0000012345');
    await submit();
    expect(fetch.mock.calls[1]?.[1]?.body).toBe(JSON.stringify({ action: 'verify', challenge: 'challenge', code: '0000012345' }));
    expect(host.querySelector('[role="alert"]')?.textContent).toBe('That code could not be verified.');
    const back = [...host.querySelectorAll('button')].find((button) => button.textContent === 'Use another address');
    expect(back).toBeDefined();
    act(() => back!.click());
    expect(host.querySelector('#customer-email')).toBeTruthy();
    expect(host.querySelector('#customer-code')).toBeNull();
    expect(host.querySelector('[role="alert"]')).toBeNull();
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
