import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import IntakePage from '../app/intake/[id]/page';
import { IntakeForm } from '../app/intake/[id]/intake-form';
import StaffPage from '../app/staff/[id]/page';
import HomePage from '../app/page';
import { previewIntakes } from './intake-registry';
import { eventRegistrationExample } from './registration-example';

vi.mock('next/navigation', () => ({ notFound: () => { throw new Error('not found'); } }));
beforeEach(() => { vi.spyOn(previewIntakes, 'load').mockResolvedValue(eventRegistrationExample()); });
afterEach(() => { vi.restoreAllMocks();vi.unstubAllEnvs(); });

describe('registration page mode is chosen server-side', () => {
  it.each([['filemaker', 'filemaker'], ['sample', 'sample'], ['', 'sample']])('passes only the chosen mode (%s)', async (configured, expected) => {
    vi.stubEnv('FMWEB_REGISTRATION_MODE', configured);vi.stubEnv('FMWEB_BRIDGE_TOKEN', 'server-private-token-canary');
    const page = await IntakePage({ params: Promise.resolve({ id: 'event-registration' }) });
    const form = React.Children.toArray((page as React.ReactElement<{ children: React.ReactNode }>).props.children)
      .find((child) => React.isValidElement(child) && child.type === IntakeForm) as React.ReactElement<{ mode: string }>;
    expect(form.props.mode).toBe(expected);expect(JSON.stringify(page)).not.toContain('server-private-token-canary');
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
    const serialized = JSON.stringify(page);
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

  it('shows the sample links in preview and a neutral home page in deployment', () => {
    vi.stubEnv('FMWEB_PREVIEW_SESSION', 'local-preview');
    expect(renderToStaticMarkup(HomePage())).toContain('/intake/event-registration');
    vi.stubEnv('FMWEB_PREVIEW_SESSION', '');
    vi.stubEnv('FMWEB_DATA_API_URL', 'https://fm.example.invalid/fmi/data/vLatest');
    vi.stubEnv('FMWEB_DATA_DATABASE', 'Events');
    vi.stubEnv('FMWEB_DATA_USERNAME', 'portal-writer');
    vi.stubEnv('FMWEB_DATA_PASSWORD', 'test-value');
    expect(renderToStaticMarkup(HomePage())).not.toMatch(/\/intake\/|\/layouts\/example/);
  });
});
