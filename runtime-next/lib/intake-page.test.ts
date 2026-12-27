import { intakeStarters } from '@fmweb/shared';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import IntakePage, { generateMetadata as intakeMetadata } from '../app/intake/[id]/page';
import { IntakeForm } from '../app/intake/[id]/intake-form';
import StaffPage, { generateMetadata as staffMetadata } from '../app/staff/[id]/page';
import { generateMetadata as rootMetadata } from '../app/layout';
import HomePage from '../app/page';
import { previewIntakes } from './intake-registry';
import { eventRegistrationExample } from './registration-example';

vi.mock('next/navigation', () => ({ notFound: () => { throw new Error('not found'); } }));
const staffCookieJar = { value: '' };
vi.mock('next/headers', () => ({ cookies: async () => ({ toString: () => staffCookieJar.value }) }));
beforeEach(() => { vi.spyOn(previewIntakes, 'load').mockResolvedValue(eventRegistrationExample()); });
afterEach(() => { staffCookieJar.value = ''; vi.restoreAllMocks();vi.unstubAllEnvs(); });

function formProps(page: React.ReactElement<{ children: React.ReactNode }>): React.ComponentProps<typeof IntakeForm> {
  const form = React.Children.toArray(page.props.children)
    .find((child) => React.isValidElement(child) && child.type === IntakeForm) as React.ReactElement<React.ComponentProps<typeof IntakeForm>>;
  return form.props;
}

describe('registration page mode is chosen server-side', () => {
  it.each([['filemaker', 'filemaker'], ['sample', 'sample'], ['', 'sample']])('passes only the chosen mode (%s)', async (configured, expected) => {
    vi.stubEnv('FMWEB_REGISTRATION_MODE', configured);vi.stubEnv('FMWEB_BRIDGE_TOKEN', 'server-private-token-canary');
    const page = await IntakePage({ params: Promise.resolve({ id: 'event-registration' }) });
    expect(formProps(page)).toMatchObject({ mode: expected, published: false });
    expect(JSON.stringify(page)).not.toContain('server-private-token-canary');
  });
  it('gives the thirteen functional starters five styles and defaults a custom form to light', async () => {
    const styles = new Map<string, number>();
    for (const starter of intakeStarters) {
      const example = starter.example();
      vi.mocked(previewIntakes.load).mockResolvedValueOnce(example);
      const page = await IntakePage({ params: Promise.resolve({ id: example.definition.id }) });
      const style = renderToStaticMarkup(page).match(/data-portal-style="([^"]+)"/)?.[1];
      expect(style).toBeDefined();
      styles.set(style!, (styles.get(style!) ?? 0) + 1);
    }
    expect([...styles.values()]).toEqual([2, 2, 4, 3, 2]);
    const example = eventRegistrationExample();
    vi.mocked(previewIntakes.load).mockResolvedValueOnce({
      ...example, definition: { ...example.definition, id: 'custom-form', branding: { organizationName: 'Sample organization', accentColor: '#ffee55' } }
    });
    const custom = await IntakePage({ params: Promise.resolve({ id: 'custom-form' }) });
    expect(renderToStaticMarkup(custom)).toMatch(/data-portal-style="light" style="--portal-accent:#ffee55;--portal-accent-share:\d+%"/);
  });

  it.each([
    ['sample', 'public', '/portal/event-registration'],
    ['sample', 'staff', undefined],
    ['sample', undefined, undefined],
    ['filemaker', 'public', undefined]
  ] as const)('only supplies receipt navigation for a public list in sample mode (%s, %s)', async (mode, access, href) => {
    vi.stubEnv('FMWEB_PREVIEW_SESSION', 'local-preview');
    vi.stubEnv('FMWEB_REGISTRATION_MODE', mode);
    const example = eventRegistrationExample();
    vi.mocked(previewIntakes.load).mockResolvedValueOnce({
      ...example, definition: { ...example.definition, views: access
        ? { list: { fields: ['name'], pageSize: 20, filter: [], access } } : undefined }
    });
    const page = await IntakePage({ params: Promise.resolve({ id: example.definition.id }) });
    expect(formProps(page).sampleListHref).toBe(href);
  });
  it('does not render a missing saved form', async () => {
    vi.mocked(previewIntakes.load).mockResolvedValueOnce(undefined);
    await expect(IntakePage({ params: Promise.resolve({ id: 'missing' }) })).rejects.toThrow('not found');
  });
  it('passes the form its rendering data without FileMaker layout, follow-up or record-view settings', async () => {
    const { definition, layout } = eventRegistrationExample();
    vi.mocked(previewIntakes.load).mockResolvedValue({
      definition: {
        ...definition, postSubmitScript: { name: ' Private follow-up ' },
        confirmation: { addressFieldId: 'email', subject: 'Private subject', body: 'Private template' },
        views: { list: { fields: ['name'], pageSize: 20, access: 'public', filter: [{ fieldId: 'name', equals: 'Private filter' }] } }
      },
      layout
    });
    const page = await IntakePage({ params: Promise.resolve({ id: definition.id }) });
    const serialized = JSON.stringify(formProps(page));
    expect(serialized).not.toMatch(/Private follow-up|Private subject|Private template|Private filter|fmLayoutName/);
    expect(serialized).toContain(' Full Name ');
    expect(serialized).toContain(definition.title);
  });

  it('does not send staff fields in the sign-in page', async () => {
    const page = await StaffPage({ params: Promise.resolve({ id: 'event-registration' }) });
    const serialized = JSON.stringify(page);
    expect(serialized).toContain('event-registration');
    expect(serialized).not.toMatch(/"fields"| Full Name /);
  });

  it('turns an already signed-in account without a workspace grant away from a restricted staff page', async () => {
    const { mkdtemp, writeFile } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const path = await import('node:path');
    const { issueStaffSession, staffSessionCookie } = await import('./staff-session');
    const secret = 'a'.repeat(64);
    vi.stubEnv('FMWEB_STAFF_SECRET', secret);
    const file = path.join(await mkdtemp(path.join(tmpdir(), 'fmweb-ws-intake-page-')), 'workspaces.json');
    await writeFile(file, JSON.stringify({
      version: 1,
      workspaces: [{ id: 'dispatch', title: 'Dispatch', accounts: ['alice'], views: ['event-registration'] }]
    }));
    vi.stubEnv('FMWEB_WORKSPACES_FILE', file);
    staffCookieJar.value = staffSessionCookie(issueStaffSession({ name: 'staff', secret, role: 'edit' })).split(';')[0]!;
    await expect(StaffPage({ params: Promise.resolve({ id: 'event-registration' }) })).rejects.toThrow('not found');
  });

  it.each(['public', 'staff', undefined] as const)('links to the list from a published form only when access is public (%s)', async (access) => {
    vi.stubEnv('FMWEB_PREVIEW_SESSION', '');
    vi.stubEnv('FMWEB_DATA_API_URL', 'https://fm.example.invalid/fmi/data/vLatest');
    vi.stubEnv('FMWEB_DATA_DATABASE', 'Events');
    vi.stubEnv('FMWEB_DATA_USERNAME', 'portal-writer');
    vi.stubEnv('FMWEB_DATA_PASSWORD', 'test-value');
    const example = eventRegistrationExample();
    const params = Promise.resolve({ id: example.definition.id });
    vi.mocked(previewIntakes.load).mockResolvedValue({
      ...example, definition: { ...example.definition, views: access
        ? { list: { fields: ['name'], pageSize: 20, filter: [], access } } : undefined }
    });
    const page = await IntakePage({ params });
    expect(formProps(page)).toMatchObject({ published: true, mode: 'filemaker' });
    expect(formProps(page).sampleListHref).toBeUndefined();
    const link = '<a href="/portal/event-registration">Browse and search records</a>';
    const html = renderToStaticMarkup(page);
    if (access === 'public') expect(html).toContain(link);
    else expect(html).not.toContain(link);
  });

  it('uses the form title in both tabs and keeps the form indexable', async () => {
    const { definition } = eventRegistrationExample();
    const params = Promise.resolve({ id: definition.id });
    expect(await intakeMetadata({ params })).toEqual({ title: definition.title });
    expect(await staffMetadata({ params })).toEqual({ title: `${definition.title} staff`, robots: { index: false } });
  });

  it('shows the sample links in preview and a neutral home page in deployment', () => {
    vi.stubEnv('FMWEB_PREVIEW_SESSION', 'local-preview');
    expect(renderToStaticMarkup(HomePage())).toContain('/intake/event-registration');
    expect(rootMetadata().title).toBe('FM Web Runtime');
    vi.stubEnv('FMWEB_PREVIEW_SESSION', '');
    vi.stubEnv('FMWEB_DATA_API_URL', 'https://fm.example.invalid/fmi/data/vLatest');
    vi.stubEnv('FMWEB_DATA_DATABASE', 'Events');
    vi.stubEnv('FMWEB_DATA_USERNAME', 'portal-writer');
    vi.stubEnv('FMWEB_DATA_PASSWORD', 'test-value');
    expect(renderToStaticMarkup(HomePage())).not.toMatch(/\/intake\/|\/layouts\/example/);
    expect(rootMetadata()).toEqual({ title: 'Portal' });
  });
});

it('links to customer sign-in from the form without giving the form the owner settings', async () => {
  const example = eventRegistrationExample();
  vi.mocked(previewIntakes.load).mockResolvedValueOnce({
    ...example, definition: { ...example.definition, views: {
      customerEmailFieldId: 'email', list: { fields: ['name'], access: 'customer', pageSize: 20, filter: [] }
    } }
  });
  const page = await IntakePage({ params: Promise.resolve({ id: example.definition.id }) });
  expect(renderToStaticMarkup(page)).toContain('<a href="/portal/event-registration">Sign in to see your records</a>');
  expect(formProps(page).sampleListHref).toBeUndefined();
  expect(formProps(page).definition.views).toBeUndefined();
});
