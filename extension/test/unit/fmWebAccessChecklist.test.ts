import nock from 'nock';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  INTAKE_SCHEMA_VERSION,
  eventRegistrationExample,
  intakeDefinitionSchema
} from '@fmweb/shared';

import { FMClient } from '../../src/services/fmClient';
import { SecretStore } from '../../src/services/secretStore';
import {
  accessChecklistMarkdown,
  accountScopeSummary,
  compareAccountScope,
  portalAccessNeeds
} from '../../src/services/fmWebAccessChecklist';
import type { ConnectionProfile } from '../../src/types/fm';
import { InMemorySecretStorage } from './mocks';

const base = eventRegistrationExample().definition;

function definition(overrides: Record<string, unknown> = {}) {
  return intakeDefinitionSchema.parse({
    ...base,
    schemaVersion: INTAKE_SCHEMA_VERSION,
    ...overrides
  });
}

const withFileAndScript = definition({
  fields: [
    ...base.fields,
    {
      id: 'receipt',
      fmFieldName: 'Receipt',
      label: 'Receipt',
      kind: 'file',
      required: false,
      maxLength: 2000
    }
  ],
  related: [
    {
      id: 'phones',
      portal: 'Phone Numbers',
      tableOccurrence: 'Contact Phone Numbers',
      label: 'Phones',
      helpText: '',
      minRows: 0,
      maxRows: 5,
      fields: [
        {
          id: 'number',
          fmFieldName: 'Contact Phone Numbers::Number',
          label: 'Number',
          kind: 'text',
          required: false,
          helpText: '',
          maxLength: 20
        }
      ]
    }
  ],
  views: { list: { fields: ['name'], filter: [], access: 'public' } },
  postSubmitScript: { name: 'After Save' }
});

const profile: ConnectionProfile = {
  id: 'portal-scope',
  name: 'Portal scope',
  authMode: 'direct',
  serverUrl: 'https://fm.example.test',
  username: 'portal-user',
  database: 'Quality'
};

const ok = { messages: [{ code: '0', message: 'OK' }] };

function mockServer(baseUrl: string, layouts: string[], scripts: string[]) {
  nock(baseUrl)
    .persist()
    .post(/.*sessions$/)
    .reply(200, { ...ok, response: { token: 'scope-session-token' } });
  nock(baseUrl)
    .persist()
    .get(/.*\/layouts$/)
    .reply(200, { ...ok, response: { layouts: layouts.map((name) => ({ name })) } });
  nock(baseUrl)
    .persist()
    .get(/.*\/scripts$/)
    .reply(200, { ...ok, response: { scripts: scripts.map((name) => ({ name })) } });
}

async function probe() {
  const secrets = new SecretStore(new InMemorySecretStorage() as never);
  await secrets.setPassword(profile.id, 'synthetic-password');
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never;
  const client = new FMClient(secrets, logger, 3000);
  return {
    layouts: await client.listLayouts(profile),
    scripts: await client.listScripts(profile)
  };
}

afterEach(() => {
  nock.cleanAll();
});

describe('the portal access checklist', () => {
  it('lists the layout, the related tables and the exact script a form with a file field uses', () => {
    const checklist = accessChecklistMarkdown(
      portalAccessNeeds([{ definition: withFileAndScript, layoutName: ' Registrations ' }])
    );
    expect(checklist).toContain('Layout: " Registrations "');
    expect(checklist).toContain('Related tables: "Contact Phone Numbers"');
    expect(checklist).toContain('Script: "After Save"');
    expect(checklist).toContain('Edit: needed');
    expect(checklist).toContain('file upload');
    expect(checklist).toContain('record list (public)');
  });

  it('names the table occurrence and points the reader at the base table', () => {
    const checklist = accessChecklistMarkdown(
      portalAccessNeeds([{ definition: withFileAndScript, layoutName: ' Registrations ' }])
    );
    // A privilege set names base tables, not the table occurrences the portal writes through.
    expect(checklist).toContain('Related tables: "Contact Phone Numbers"');
    expect(checklist).toContain('the table occurrence the form creates rows in');
    expect(checklist).toContain('allow create rights on the base table');
    expect(checklist).not.toContain('create records in that related table');
  });

  it('names the staff grid when the form switches it on', () => {
    const checklist = accessChecklistMarkdown(
      portalAccessNeeds([
        {
          definition: definition({ staffGrid: { columns: [' Full Name '] } }),
          layoutName: ' Registrations '
        }
      ])
    );
    expect(checklist).toContain('Enabled features: staff area, staff grid');
  });

  it('names the staff calendar when the form switches it on', () => {
    const features = (more: Parameters<typeof definition>[0]) =>
      accessChecklistMarkdown(
        portalAccessNeeds([{ definition: definition(more), layoutName: ' Registrations ' }])
      );
    const starts = {
      id: 'starts',
      fmFieldName: 'Starts',
      label: 'Starts',
      kind: 'date',
      required: false,
      helpText: '',
      maxLength: 10
    };
    expect(
      features({
        fields: [...base.fields, starts],
        staffCalendar: { labelFieldId: 'name', startFieldId: 'starts' }
      })
    ).toContain('Enabled features: staff area, staff calendar');
    expect(features({})).not.toContain('staff calendar');
  });

  it('lists neither edit rights nor a script for a plain create-only form', () => {
    const checklist = accessChecklistMarkdown(
      portalAccessNeeds([{ definition: definition(), layoutName: ' Registrations ' }])
    );
    expect(checklist).toContain('Layout: " Registrations "');
    expect(checklist).not.toContain('Edit:');
    expect(checklist).not.toContain('Script:');
    expect(checklist).not.toContain('After Save');
    expect(checklist).not.toContain('Related tables:');
  });
});

describe('the portal account scope check', () => {
  it('warns when the account can see layouts and scripts no saved portal uses', async () => {
    mockServer(
      profile.serverUrl,
      [' Registrations ', 'Invoices', 'Payroll'],
      ['After Save', 'Wipe']
    );
    const visible = await probe();
    const report = compareAccountScope(
      [{ layoutName: ' Registrations ', scriptName: 'After Save' }],
      visible
    );
    expect(report.extraLayouts).toEqual(['Invoices', 'Payroll']);
    expect(report.extraScripts).toEqual(['Wipe']);
    expect(report.layouts).toEqual([
      expect.objectContaining({ name: ' Registrations ', outcome: 'allowed' })
    ]);
    expect(report.scripts).toEqual([
      expect.objectContaining({ name: 'After Save', outcome: 'allowed' })
    ]);
    expect(accountScopeSummary(report)).toContain('no saved portal uses');
  });

  it('passes when the account sees only what the saved portals use', async () => {
    mockServer(profile.serverUrl, [' Registrations '], ['After Save']);
    const visible = await probe();
    const report = compareAccountScope(
      [{ layoutName: ' Registrations ', scriptName: 'After Save' }],
      visible
    );
    expect(report.extraLayouts).toEqual([]);
    expect(report.extraScripts).toEqual([]);
    expect(accountScopeSummary(report)).toContain(
      'the account reaches exactly what the saved portals use.'
    );
    expect(accountScopeSummary(report)).toContain('not what it may do with the records it can see');
  });

  it('calls every visible script extra when no saved portal runs one', () => {
    // The saved portal needs no script, so every script the account can see is one no portal
    // uses. The check must not drop them and call the account an exact match.
    const report = compareAccountScope([{ layoutName: ' Registrations ', scriptName: undefined }], {
      layouts: [' Registrations '],
      scripts: ['Wipe']
    });
    expect(report.extraScripts).toEqual(['Wipe']);
    expect(report.allClear).toBe(false);
    const summary = accountScopeSummary(report);
    expect(summary).toContain('1 script ("Wipe")');
    expect(summary).toContain('no saved portal uses');
    expect(summary).not.toContain('reaches exactly');
  });

  it('calls every visible layout extra when no saved portal needs one', () => {
    // Every saved portal was read and none of them needs a layout, so the layout the account
    // can see is one no portal uses.
    const report = compareAccountScope([], { layouts: ['Invoices'], scripts: [] });
    expect(report.extraLayouts).toEqual(['Invoices']);
    expect(report.allClear).toBe(false);
    expect(accountScopeSummary(report)).toContain('1 layout ("Invoices")');
  });

  it('calls nothing extra when the account sees no layout and no script', () => {
    const report = compareAccountScope([{ layoutName: ' Registrations ', scriptName: undefined }], {
      layouts: [],
      scripts: []
    });
    expect(report.extraLayouts).toEqual([]);
    expect(report.extraScripts).toEqual([]);
    // The layout the saved portal needs is not visible: the account cannot use it.
    expect(report.layouts).toEqual([
      expect.objectContaining({ name: ' Registrations ', outcome: 'denied' })
    ]);
    expect(report.allClear).toBe(false);
  });

  it('never reports an all-clear when a probe failed', () => {
    const report = compareAccountScope([{ layoutName: ' Registrations ' }], {
      layouts: [' Registrations '],
      scripts: undefined
    });
    const summary = accountScopeSummary(report);
    expect(summary).not.toContain('reaches exactly');
    expect(summary).toContain('the script list could not be read');
  });

  it('says how many saved portals were left out and claims no exact match', () => {
    const report = compareAccountScope(
      [{ layoutName: ' Registrations ', scriptName: 'After Save' }],
      { layouts: [' Registrations '], scripts: ['After Save'] },
      { skippedPortals: 1 }
    );
    expect(report.skippedPortals).toBe(1);
    expect(report.allClear).toBe(false);
    const summary = accountScopeSummary(report);
    expect(summary).toContain(
      '1 saved portal could not be read and was left out of the comparison'
    );
    expect(summary).not.toContain('reaches exactly');
  });

  it('calls nothing extra when no saved portal layout is known', () => {
    // No saved portal could be read: no layout can be called unused.
    const report = compareAccountScope(
      [{ layoutName: undefined, scriptName: undefined }],
      { layouts: ['Invoices'], scripts: ['Wipe'] },
      { skippedPortals: 1 }
    );
    expect(report.extraLayouts).toEqual([]);
    expect(report.extraScripts).toEqual([]);
    expect(report.allClear).toBe(false);
  });

  it('calls nothing extra while a saved portal was left out, for layouts as well as scripts', () => {
    // A saved portal that could not be read may still use any name, so no visible name can be
    // called extra: not the layout and not the script. The rule is the same for both.
    const report = compareAccountScope(
      [{ layoutName: ' Registrations ', scriptName: undefined }],
      { layouts: [' Registrations ', 'Invoices'], scripts: ['Wipe'] },
      { skippedPortals: 1 }
    );
    expect(report.extraLayouts).toEqual([]);
    expect(report.extraScripts).toEqual([]);
    expect(report.allClear).toBe(false);
  });

  it('separates allowed, denied and unknown, and says what it cannot tell', () => {
    const report = compareAccountScope(
      [{ layoutName: ' Registrations ', scriptName: 'After Save' }, { layoutName: 'Invoices' }],
      { layouts: [' Registrations '] }
    );
    expect(report.layouts).toEqual([
      expect.objectContaining({ name: ' Registrations ', outcome: 'allowed' }),
      expect.objectContaining({ name: 'Invoices', outcome: 'denied' })
    ]);
    expect(report.scripts).toEqual([
      expect.objectContaining({ name: 'After Save', outcome: 'unknown' })
    ]);
    expect(report.cannotTell.join(' ')).toContain('never writes or deletes a record');
    expect(report.cannotTell.join(' ')).toContain('manual step in FileMaker Pro');
  });
});

it('describes each customer view as restricted to the signed-in customer’s own records', () => {
  const definition = {
    ...withFileAndScript,
    views: {
      customerEmailFieldId: 'email',
      list: { fields: ['name'], access: 'customer' as const, pageSize: 20, filter: [] },
      detail: { fields: ['name'], access: 'customer' as const, filter: [] }
    }
  };
  const checklist = accessChecklistMarkdown(
    portalAccessNeeds([{ definition, layoutName: 'Registrations' }])
  );
  expect(checklist).toContain('record list (signed-in customers: their own records)');
  expect(checklist).toContain('record detail (signed-in customers: their own records)');
});

it('leaves out the rights a page that shows records only does not need', () => {
  const text = (recordUse?: 'no-new' | 'read-only') =>
    accessChecklistMarkdown(
      portalAccessNeeds([
        {
          definition: { ...withFileAndScript, postSubmitScript: undefined, recordUse },
          layoutName: 'Invoices'
        }
      ])
    );
  expect(text()).toContain('Create one record for each accepted submission');
  for (const use of ['no-new', 'read-only'] as const) {
    expect(text(use)).toContain(
      'This form never adds a record, so deny Create unless another form here needs it'
    );
    expect(text(use)).not.toContain('Related tables:');
    expect(text(use)).not.toContain('- Edit: needed');
  }
  expect(text('no-new')).not.toContain('The same goes for Edit.');
  expect(text('read-only')).toContain('The same goes for Edit.');
});
