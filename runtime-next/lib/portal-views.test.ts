import { describe, expect, it, vi } from 'vitest';
import { intakeDefinitionSchema, INTAKE_SCHEMA_VERSION } from '@fmweb/shared';
import { portalDetail, portalList, portalView, type PortalSourceRecord } from './portal-views';

const definition = intakeDefinitionSchema.parse({
  schemaVersion: INTAKE_SCHEMA_VERSION, id: 'directory', layoutId: '11111111-1111-4111-8111-111111111111',
  environmentId: 'development', title: 'People',
  fields: [
    { id: 'name', fmFieldName: ' Full Name ', label: 'Name', kind: 'text' },
    { id: 'bio', fmFieldName: ' Biography ', label: 'Biography', kind: 'textarea' },
    { id: 'status', fmFieldName: ' Status ', label: 'Status', kind: 'text' },
    { id: 'secret', fmFieldName: ' Internal Note ', label: 'Internal note', kind: 'text' }
  ],
  views: {
    list: { fields: ['name', 'status'], filter: [{ fieldId: 'status', equals: 'Published' }], pageSize: 2 },
    detail: { fields: ['name', 'bio'], filter: [{ fieldId: 'status', equals: 'Published' }] }
  }
});
const records: PortalSourceRecord[] = [
  { recordId: 'r1', values: { ' Full Name ': 'Ada', ' Biography ': 'first', ' Status ': 'Published', ' Internal Note ': 'x' } },
  { recordId: 'r2', values: { ' Full Name ': 'Grace', ' Biography ': 'second', ' Status ': 'Draft', ' Internal Note ': 'y' } },
  { recordId: 'r3', values: { ' Full Name ': 'Alan', ' Biography ': 'third', ' Status ': 'Published', ' Internal Note ': 'z' } },
  { recordId: 'r4', values: { ' Full Name ': 'Kate', ' Biography ': 'fourth', ' Status ': 'Published', ' Internal Note ': 'w' } }
];
const source = { all: async () => records, get: async (id: string) => records.find((record) => record.recordId === id) };

describe('what a record page may show', () => {
  it('shows only the allowed fields and only the records the rules permit', async () => {
    const listed = await portalList(definition, 'list', source);
    expect(listed.status).toBe('ok');
    if (listed.status !== 'ok') return;
    // r2 is a Draft: the rule hid it. The allowlist names two fields - and the note is not one.
    expect(listed.records.map((record) => record.recordId)).toEqual(['r1', 'r3']);
    expect(Object.keys(listed.records[0]!.values).sort()).toEqual(['name', 'status']);
    expect(JSON.stringify(listed)).not.toContain('Internal');
    expect(JSON.stringify(listed)).not.toContain('Biography');
  });

  it('a blank filter matches only an explicit blank value on list and detail routes', async () => {
    const filtered = intakeDefinitionSchema.parse({
      ...definition,
      views: {
        list: { fields: ['name'], filter: [{ fieldId: 'status', equals: '' }] },
        detail: { fields: ['name'], filter: [{ fieldId: 'status', equals: '' }] }
      }
    });
    const rows: PortalSourceRecord[] = [
      { recordId: 'blank', values: { ' Full Name ': 'Blank', ' Status ': '' } },
      { recordId: 'missing', values: { ' Full Name ': 'Missing' } },
      { recordId: 'null', values: { ' Full Name ': 'Null', ' Status ': null } },
      { recordId: 'other', values: { ' Full Name ': 'Other', ' Status ': 'Published' } }
    ];
    const input = { all: async () => rows, get: async (id: string) => rows.find((row) => row.recordId === id) };
    expect(await portalList(filtered, 'list', input)).toMatchObject({
      status: 'ok', records: [{ recordId: 'blank', values: { name: 'Blank' } }]
    });
    expect(await portalDetail(filtered, input, 'blank')).toMatchObject({ status: 'ok' });
    for (const id of ['missing', 'null', 'other']) {
      expect(await portalDetail(filtered, input, id)).toEqual({ status: 'not-found' });
    }
  });

  it('pages over the kept records with the server own page size', async () => {
    const first = await portalList(definition, 'list', source, { page: 1 });
    const second = await portalList(definition, 'list', source, { page: 2 });
    expect(first.status === 'ok' && first.records.map((r) => r.recordId)).toEqual(['r1', 'r3']);
    expect(second.status === 'ok' && second.records.map((r) => r.recordId)).toEqual(['r4']);
    expect(first.status === 'ok' && [first.page, first.pages, first.total]).toEqual([1, 2, 3]);
    // A page beyond the end clamps to the last page; a hostile page shape is just page one.
    const beyond = await portalList(definition, 'list', source, { page: 99 });
    expect(beyond.status === 'ok' && [beyond.page, beyond.records.map((r) => r.recordId)]).toEqual([2, ['r4']]);
    for (const page of ['1', -1, 1.5, 'DROP TABLE', {}]) {
      const result = await portalList(definition, 'list', source, { page });
      expect(result.status).toBe('ok');
    }
  });

  it('searches the allowed fields only, and keeps the rules in front', async () => {
    const found = await portalList(definition, 'list', source, { q: 'ada' });
    expect(found.status === 'ok' && found.records.map((r) => r.recordId)).toEqual(['r1']);
    // The hidden Draft's name matches too - the rule is in front of the search.
    const draft = await portalList(definition, 'list', source, { q: 'Grace' });
    expect(draft.status === 'ok' && draft.records).toEqual([]);
    // A search cannot read the disallowed note: it matches nothing there.
    const note = await portalList(definition, 'list', source, { q: 'x' });
    expect(note.status === 'ok' && note.records).toEqual([]);
    for (const q of [123, {}, ['a']]) {
      const result = await portalList(definition, 'list', source, { q });
      expect(result.status === 'ok' && result.records).toHaveLength(2);
    }
  });

  it('gives one record only when the rules permit it', async () => {
    const all = vi.fn(source.all);
    const detail = await portalDetail(definition, { ...source, all }, 'r1');
    expect(detail.status === 'ok' && Object.keys(detail.record.values).sort()).toEqual(['bio', 'name']);
    expect(JSON.stringify(detail)).not.toContain('Internal');
    // The Draft is not a record here whatever the link says, and neither is anything unknown.
    expect(await portalDetail(definition, source, 'r2')).toEqual({ status: 'not-found' });
    for (const id of ['r9', '../../etc/passwd', '', 'r1; DELETE', 42 as unknown as string]) {
      expect((await portalDetail(definition, source, id)).status).toBe('not-found');
    }
    expect(all).not.toHaveBeenCalled();
  });

  it('reports an unreadable source as uncertain, never as an empty page', async () => {
    const fail = async () => { throw new Error('the server is down'); };
    const failing = { all: fail, get: fail };
    expect(await portalList(definition, 'list', failing)).toEqual({ status: 'uncertain' });
    expect(await portalDetail(definition, failing, 'r1')).toEqual({ status: 'uncertain' });
  });

  it('carries the view the definition decided, and nothing the browser can widen', () => {
    // The route hands the browser this shape; the request side has only a page and a phrase.
    const view = portalView(definition, 'list');
    expect(view.fields.map((field) => field.fmFieldName)).toEqual([' Full Name ', ' Status ']);
    expect(view.filter).toEqual([{ id: 'status', fmFieldName: ' Status ', equals: 'Published' }]);
    expect(view.pageSize).toBe(2);
  });
});

it('shows checkbox answers with commas on both record pages while preserving other text', async () => {
  const form = intakeDefinitionSchema.parse({ ...definition, fields: definition.fields.map((field) =>
    field.id === 'name' ? { ...field, kind: 'select', display: 'checkbox', options: ['One', 'Two'] } : field) });
  const source = { all: async () => [{ recordId: 'r1', values: { ' Full Name ': 'One\rTwo', ' Status ': 'Published', ' Biography ': 'Line\nTwo' } }],
    get: async () => (await source.all())[0] };
  expect(await portalList(form, 'list', source)).toMatchObject({ status: 'ok', records: [{ values: { name: 'One, Two' } }] });
  expect(await portalDetail(form, source, 'r1')).toMatchObject({ status: 'ok', record: { values: { name: 'One, Two', bio: 'Line\nTwo' } } });
});

it('keeps a date rule saved in FileMaker US order selecting the same records now that dates read as ISO', async () => {
  // Records used to be read in US order (11/16/2026) and are now read as ISO (2026-11-16): a saved
  // rule in the old order must not silently empty the page.
  const form = intakeDefinitionSchema.parse({ ...definition,
    fields: [...definition.fields, { id: 'day', fmFieldName: 'Event Day', label: 'Day', kind: 'date' }],
    views: { list: { fields: ['name', 'day'], filter: [{ fieldId: 'day', equals: '11/16/2026' }], pageSize: 10 },
      detail: { fields: ['name'], filter: [{ fieldId: 'day', equals: '1/5/2027' }] } } });
  const dated: PortalSourceRecord[] = [
    { recordId: 'd1', values: { ' Full Name ': 'Ada', 'Event Day': '2026-11-16' } },
    { recordId: 'd2', values: { ' Full Name ': 'Grace', 'Event Day': '2026-11-17' } },
    { recordId: 'd3', values: { ' Full Name ': 'Alan', 'Event Day': '2027-01-05' } }
  ];
  const datedSource = { all: async () => dated, get: async (id: string) => dated.find((record) => record.recordId === id) };
  const listed = await portalList(form, 'list', datedSource);
  expect(listed.status === 'ok' && listed.records.map((record) => record.recordId)).toEqual(['d1']);
  expect(await portalDetail(form, datedSource, 'd3')).toMatchObject({ status: 'ok' });
  expect(await portalDetail(form, datedSource, 'd1')).toEqual({ status: 'not-found' });
  // An ISO rule works as written, and a text field's rule is never reinterpreted as a date.
  const iso = intakeDefinitionSchema.parse({ ...form, views: { ...form.views, list: { ...form.views!.list!, filter: [{ fieldId: 'day', equals: '2026-11-17' }] } } });
  const isoListed = await portalList(iso, 'list', datedSource);
  expect(isoListed.status === 'ok' && isoListed.records.map((record) => record.recordId)).toEqual(['d2']);
  expect(portalView(intakeDefinitionSchema.parse({ ...definition, views: { ...definition.views, list: { ...definition.views!.list!, filter: [{ fieldId: 'status', equals: '11/16/2026' }] } } }), 'list').filter[0]!.equals).toBe('11/16/2026');
});

describe('customer record ownership', () => {
  const customer = intakeDefinitionSchema.parse({
    ...definition,
    fields: [...definition.fields, { id: 'owner', fmFieldName: ' Owner ', label: 'Owner', kind: 'email' }],
    views: { customerEmailFieldId: 'owner', list: { ...definition.views!.list, access: 'customer' },
      detail: { ...definition.views!.detail, access: 'customer' } }
  });
  const viewer = 'alice@example.test';
  const rows = [
    { recordId: 'own', values: { ' Owner ': ' Alice@EXAMPLE.test ', ' Full Name ': 'Own record', ' Status ': 'Published' } },
    { recordId: 'other', values: { ' Owner ': 'bob@example.test', ' Full Name ': 'Bob record', ' Status ': 'Published' } },
    { recordId: 'draft', values: { ' Owner ': viewer, ' Full Name ': 'Draft', ' Status ': 'Draft' } },
    ...[['blank', ''], ['multiline', `${viewer}\n`], ['near-miss', 'alicexexample.test'], ['suffix', `${viewer}.net`]]
      .map(([recordId, owner]) => ({ recordId: recordId!, values: { ' Owner ': owner, ' Status ': 'Published' } }))
  ];
  const ownSource = { all: async () => rows, get: async (id: string) => rows.find((row) => row.recordId === id) };

  it('fails closed even when a caller supplies a source but no viewer', async () => {
    const unused = { all: vi.fn(ownSource.all), get: vi.fn(ownSource.get) };
    await expect(portalList(customer, 'list', unused)).rejects.toThrow('requires a signed-in customer');
    await expect(portalDetail(customer, unused, 'own')).rejects.toThrow('requires a signed-in customer');
    await expect(portalList(customer, 'list', unused, {}, ' Alice@EXAMPLE.test ')).rejects.toThrow('requires a signed-in customer');
    expect(unused.all).not.toHaveBeenCalled();
    expect(unused.get).not.toHaveBeenCalled();
  });

  it('filters ownership and saved rules before counting and search and hides the unlisted owner field', async () => {
    expect(await portalList(customer, 'list', ownSource, {}, viewer)).toMatchObject({
      status: 'ok', total: 1, pages: 1, records: [{ recordId: 'own', values: { name: 'Own record', status: 'Published' } }]
    });
    expect(await portalList(customer, 'list', ownSource, { q: 'Bob' }, viewer)).toMatchObject({ total: 0, records: [] });
    expect(await portalList(customer, 'list', ownSource, { q: 'alice@' }, viewer)).toMatchObject({ total: 0, records: [] });
  });

  it.each(['other', 'draft', 'blank', 'multiline', 'near-miss', 'suffix'])('answers for %s exactly as for a missing record', async (id) => {
    const missing = await portalDetail(customer, ownSource, 'absent', viewer);
    expect(missing).toEqual({ status: 'not-found' });
    expect(await portalDetail(customer, ownSource, id, viewer)).toEqual(missing);
    expect(await portalDetail(customer, ownSource, 'own', viewer)).toMatchObject({ status: 'ok', record: { recordId: 'own' } });
  });
});
