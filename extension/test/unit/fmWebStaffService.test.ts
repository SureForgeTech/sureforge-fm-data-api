import { describe, expect, it, vi } from 'vitest';
import { contactsStaffGridExample, eventRegistrationExample } from '@fmweb/shared';
import { FmWebStaffService, type StaffRequest } from '../../src/services/fmWebStaffService';

type Target = ConstructorParameters<typeof FmWebStaffService>[0];

function harness(
  overrides: Partial<
    Record<
      'listRecords' | 'getRecord' | 'editRecord' | 'assertAllowed' | 'assertEditAllowed',
      unknown
    >
  > = {},
  app = eventRegistrationExample()
) {
  const listRecords = vi.fn<Target['listRecords']>().mockResolvedValue({
    data: [
      {
        recordId: '11',
        modId: '3',
        fieldData: {
          ' Full Name ': 'Ada',
          'Email Address': 'a@b.test',
          Session: 'Morning',
          Notes: '',
          SSN: 'secret'
        }
      }
    ]
  } as never);
  const getRecord = vi.fn<Target['getRecord']>().mockResolvedValue({
    recordId: '11',
    modId: '3',
    fieldData: {
      ' Full Name ': 'Ada',
      'Email Address': 'a@b.test',
      Session: 'Morning',
      Notes: '',
      SSN: 'secret'
    }
  } as never);
  const editRecord = vi
    .fn<Target['editRecord']>()
    .mockResolvedValue({ recordId: '11', modId: '4' } as never);
  const assertAllowed = vi.fn(async () => undefined);
  const assertEditAllowed = vi.fn(async () => undefined);
  const target: Target = {
    ...app,
    profile: {
      id: 'events',
      name: 'Registration server',
      authMode: 'direct',
      serverUrl: 'https://fm.example.invalid',
      database: ' Events '
    },
    listRecords,
    getRecord,
    editRecord,
    assertAllowed,
    assertEditAllowed,
    ...overrides
  } as Target;
  return {
    service: new FmWebStaffService(target),
    listRecords,
    getRecord,
    editRecord,
    assertAllowed,
    assertEditAllowed
  };
}

it('refuses every change on a page that shows records only, and still reads', async () => {
  const app = eventRegistrationExample();
  const { service, editRecord, listRecords } = harness(
    {},
    { ...app, definition: { ...app.definition, recordUse: 'read-only' as const } }
  );
  for (const route of ['staffEditRecord', 'staffEditCell', 'staffMoveEvent'] as const)
    expect(await service.handle({ route, payload: {} })).toEqual({ status: 'rejected' });
  expect(editRecord).not.toHaveBeenCalled();
  expect(
    await service.handle({ route: 'staffList', payload: { intakeId: app.definition.id } })
  ).toMatchObject({ status: 'ok' });
  expect(listRecords).toHaveBeenCalled();
});

it('refuses a change to a read-only field and leaves an unchanged locked value out of the write', async () => {
  const app = eventRegistrationExample();
  const [name, , session] = app.definition.fields;
  app.definition.fields[0] = { ...name!, readOnly: { fieldId: session!.id, equals: 'Morning' } };
  const { service, editRecord, getRecord } = harness({}, app);
  const edit = (values: Record<string, unknown>) => ({
    route: 'staffEditRecord' as const,
    payload: { recordId: '11', modId: '3', values }
  });
  const base = { name: 'Ada', email: 'a@b.test', session: 'Morning', notes: '' };
  // The stored record says Session = Morning: the field is locked, so the change is refused.
  expect(await service.handle(edit({ ...base, name: 'Grace' }))).toMatchObject({
    status: 'invalid'
  });
  expect(editRecord).not.toHaveBeenCalled();
  // Unlocked in the stored state: the same kind of request proceeds.
  getRecord.mockResolvedValueOnce({
    recordId: '11',
    modId: '3',
    fieldData: { ...base, ' Full Name ': 'Ada', Session: 'Afternoon' }
  } as never);
  expect(
    await service.handle(edit({ ...base, session: 'Afternoon', name: 'Grace' }))
  ).toMatchObject({ status: 'ok' });
  // An always-locked field that keeps its value is not written at all.
  const always = eventRegistrationExample();
  always.definition.fields[0] = { ...always.definition.fields[0]!, readOnly: 'always' };
  const second = harness({}, always);
  expect(await second.service.handle(edit(base))).toMatchObject({ status: 'ok' });
  expect(Object.keys(second.editRecord.mock.calls[0]![3] as object)).not.toContain(' Full Name ');
});

it('answers an all-unchanged locked edit as a no-op after checking version and write policy', async () => {
  const always = eventRegistrationExample();
  always.definition.fields = always.definition.fields.map((field) => ({
    ...field,
    readOnly: 'always' as const
  }));
  const values = { name: 'Ada', email: 'a@b.test', session: 'Morning', notes: '' };
  const { service, editRecord } = harness({}, always);
  expect(
    await service.handle({
      route: 'staffEditRecord' as const,
      payload: { recordId: '11', modId: '3', values }
    })
  ).toEqual({ status: 'ok' });
  expect(editRecord).not.toHaveBeenCalled();

  // A stale version is a conflict even when nothing would be written, like the hosted route.
  expect(
    await service.handle({
      route: 'staffEditRecord' as const,
      payload: { recordId: '11', modId: '2', values }
    })
  ).toEqual({ status: 'conflict' });
  expect(editRecord).not.toHaveBeenCalled();

  // The write policy still gates an edit that turns out to change nothing.
  const offline = harness(
    {
      assertEditAllowed: vi.fn(async () => {
        throw new Error('Offline mode is enabled.');
      })
    },
    always
  );
  expect(
    await offline.service.handle({
      route: 'staffEditRecord' as const,
      payload: { recordId: '11', modId: '3', values }
    })
  ).toEqual({ status: 'rejected' });
  expect(offline.editRecord).not.toHaveBeenCalled();
});

function datedApp() {
  const app = eventRegistrationExample();
  app.definition.fields.push({
    id: 'joined',
    fmFieldName: ' Joined ',
    label: 'Joined',
    kind: 'date',
    required: false,
    helpText: '',
    maxLength: 100
  });
  const box = app.layout.objects.find((object) => object.type === 'field')!;
  app.layout.objects.push({
    ...box,
    id: 'b1111111-1111-4111-8111-0000000000dd',
    fmFieldName: ' Joined ',
    name: 'Joined',
    kind: 'normal',
    format: 'date'
  } as never);
  return app;
}

describe('the staff review service', () => {
  it.each([
    ['02/29/2024', '2024-02-29'],
    ['3/4/2026', '2026-03-04'],
    ['not a date', 'not a date'],
    ['02/29/2023', '02/29/2023'],
    ['13/01/2024', '13/01/2024'],
    ['02/29/2024 12:00:00', '02/29/2024 12:00:00'],
    ['2024-02-29', '2024-02-29'],
    ['', '']
  ])('reads date %j as %j in lists and records', async (value, expected) => {
    const record = {
      recordId: '11',
      modId: '3',
      fieldData: { ' Joined ': value, Notes: '02/29/2024' }
    };
    const listRecords = vi.fn().mockResolvedValue({ data: [record] });
    const getRecord = vi.fn().mockResolvedValue(record);
    const { service } = harness({ listRecords, getRecord }, datedApp());

    const shaped = { values: { ' Joined ': expected, Notes: '02/29/2024' } };
    expect(await service.handle({ route: 'staffList', payload: {} })).toMatchObject({
      status: 'ok',
      records: [shaped]
    });
    expect(
      await service.handle({ route: 'staffGetRecord', payload: { recordId: '11' } })
    ).toMatchObject({ status: 'ok', record: shaped });
    expect(listRecords).toHaveBeenCalledWith(expect.anything(), ' Registrations ', {
      limit: 200,
      dateFormats: 0
    });
    expect(getRecord).toHaveBeenCalledWith(expect.anything(), ' Registrations ', '11', undefined, {
      dateFormats: 0
    });
  });

  it.each([
    ['2024-02-29', '02/29/2024'],
    ['', '']
  ])('edits date %j in US order with dateformats 0', async (value, expected) => {
    const { service, editRecord } = harness({}, datedApp());
    expect(
      await service.handle({
        route: 'staffEditRecord',
        payload: {
          recordId: '11',
          modId: '3',
          values: {
            name: 'Ada',
            email: 'a@b.test',
            session: 'Morning',
            notes: '2024-02-29',
            joined: value
          }
        }
      })
    ).toEqual({ status: 'ok', modId: '4' });
    expect(editRecord).toHaveBeenCalledWith(
      expect.anything(),
      ' Registrations ',
      '11',
      expect.objectContaining({ ' Joined ': expected, Notes: '2024-02-29' }),
      undefined,
      { modId: '3', dateFormats: 0 }
    );
  });

  it('reads related dates in ISO order without changing other related values', async () => {
    const app = eventRegistrationExample();
    app.definition.related = [
      {
        id: 'visits',
        portal: ' Visits ',
        label: 'Visits',
        helpText: '',
        minRows: 0,
        maxRows: 5,
        fields: [
          {
            id: 'date',
            fmFieldName: ' Visits ::Date ',
            label: 'Date',
            kind: 'date',
            required: false,
            helpText: '',
            maxLength: 100
          },
          {
            id: 'note',
            fmFieldName: ' Visits ::Note',
            label: 'Note',
            kind: 'text',
            required: false,
            helpText: '',
            maxLength: 100
          }
        ]
      }
    ];
    const { service } = harness(
      {
        getRecord: vi.fn().mockResolvedValue({
          recordId: '11',
          fieldData: {},
          portalData: {
            ' Visits ': [
              { recordId: '12', ' Visits ::Date ': '02/29/2024', ' Visits ::Note': '02/29/2024' },
              { recordId: '13', ' Visits ::Date ': 'not a date' }
            ]
          }
        })
      },
      app
    );
    expect(
      await service.handle({ route: 'staffGetRecord', payload: { recordId: '11' } })
    ).toMatchObject({
      status: 'ok',
      record: {
        related: {
          visits: [
            { recordId: '12', values: { date: '2024-02-29', note: '02/29/2024' } },
            { recordId: '13', values: { date: 'not a date' } }
          ]
        }
      }
    });
  });

  it('shapes submissions by the form fields alone', async () => {
    const { service } = harness();
    const result = await service.handle({ route: 'staffList', payload: {} });

    expect(result).toEqual({
      status: 'ok',
      records: [
        {
          recordId: '11',
          modId: '3',
          values: {
            ' Full Name ': 'Ada',
            'Email Address': 'a@b.test',
            Session: 'Morning',
            Notes: ''
          }
        }
      ]
    });
    // A field the form does not map never crosses the boundary, in either direction.
    expect(JSON.stringify(result)).not.toContain('secret');
  });

  it('lets staff edit a record whose form requires a file: staff never re-upload it', async () => {
    const app = eventRegistrationExample();
    const box = app.layout.objects.find((object) => object.type === 'field')!;
    app.definition.fields.push({
      id: 'cv',
      fmFieldName: 'CV',
      label: 'CV',
      kind: 'file',
      required: true
    } as never);
    app.layout.objects.push({
      ...box,
      id: 'b1111111-1111-4111-8111-0000000000cc',
      y: 900,
      name: 'CV',
      label: 'CV',
      accessibleLabel: 'CV',
      fmFieldName: 'CV',
      kind: 'container',
      required: true
    } as never);
    const { service, editRecord } = harness({}, app);
    const result = await service.handle({
      route: 'staffEditRecord',
      payload: {
        intakeId: 'event-registration',
        recordId: '11',
        modId: '3',
        values: { name: 'Grace', email: 'g@b.test', session: 'Morning', notes: '' }
      }
    });
    expect(result).toEqual({ status: 'ok', modId: '4' });
    // Whatever the request says for the file, the container is never written by a staff edit.
    for (const cv of ['x', '']) {
      expect(
        await service.handle({
          route: 'staffEditRecord',
          payload: {
            intakeId: 'event-registration',
            recordId: '11',
            modId: '3',
            values: { name: 'Grace', email: 'g@b.test', session: 'Morning', notes: '', cv }
          }
        })
      ).toEqual({ status: 'ok', modId: '4' });
    }
    expect(editRecord).toHaveBeenCalledTimes(3);
    for (const call of editRecord.mock.calls)
      expect(Object.keys(call[3] as object)).not.toContain('CV');
  });

  it('edits through the form validation and carries the record version', async () => {
    const { service, editRecord, assertEditAllowed } = harness();
    const result = await service.handle({
      route: 'staffEditRecord',
      payload: {
        intakeId: 'event-registration',
        recordId: '11',
        modId: '3',
        values: { name: 'Grace', email: 'g@b.test', session: 'Morning', notes: '' }
      }
    });

    expect(result).toEqual({ status: 'ok', modId: '4' });
    // The write is the mapped fields only, keyed as FileMaker expects, with the version read.
    expect(editRecord).toHaveBeenCalledWith(
      expect.anything(),
      ' Registrations ',
      '11',
      { ' Full Name ': 'Grace', 'Email Address': 'g@b.test', Session: 'Morning', Notes: '' },
      undefined,
      { modId: '3', dateFormats: 0 }
    );
    expect(assertEditAllowed).toHaveBeenCalled();
  });

  it('refuses a write the form validation would refuse', async () => {
    const { service, editRecord } = harness();
    const result = await service.handle({
      route: 'staffEditRecord',
      payload: {
        recordId: '11',
        modId: '3',
        values: { name: 'Grace', email: 'not-an-email', session: 'Morning', notes: '' }
      }
    });

    expect(result.status).toBe('invalid');
    expect(editRecord).not.toHaveBeenCalled();
  });

  it('reports a record that changed under the edit as a conflict', async () => {
    const { service } = harness({
      editRecord: vi.fn(async () => {
        throw Object.assign(new Error('306'), { code: '306' });
      })
    });

    const result = await service.handle({
      route: 'staffEditRecord',
      payload: {
        recordId: '11',
        modId: '3',
        values: { name: 'Grace', email: 'g@b.test', session: 'Morning', notes: '' }
      }
    });
    expect(result).toEqual({ status: 'conflict' });
  });

  it('refuses the edit when the write policy changed, and dispatches nothing', async () => {
    const { service, editRecord } = harness({
      assertEditAllowed: vi.fn(async () => {
        throw new Error(
          'Offline mode is enabled; the preview app cannot change data or run scripts.'
        );
      })
    });

    const result = await service.handle({
      route: 'staffEditRecord',
      payload: {
        recordId: '11',
        modId: '3',
        values: { name: 'Grace', email: 'g@b.test', session: 'Morning', notes: '' }
      }
    });
    expect(result).toEqual({ status: 'rejected' });
    expect(editRecord).not.toHaveBeenCalled();
  });

  it('never dispatches past the approval gate', async () => {
    const { service, listRecords } = harness({
      assertAllowed: vi.fn(async () => {
        throw new Error('The approved connection changed.');
      })
    });

    expect((await service.handle({ route: 'staffList', payload: {} })).status).toBe('rejected');
    expect(listRecords).not.toHaveBeenCalled();
  });

  it('keeps a value the form contract allows whole in the export', async () => {
    const long = 'x'.repeat(9500);
    const { service } = harness({
      listRecords: vi.fn(async () => ({
        data: [{ recordId: '11', modId: '3', fieldData: { ' Full Name ': long } }]
      })) as never
    });

    const listed = await service.handle({
      route: 'staffList',
      payload: { intakeId: 'event-registration', full: true }
    });
    const values = (listed as { records: Array<{ values: Record<string, string> }> }).records[0]!
      .values;
    // The form allows up to 10000 characters; nothing in that band is ever cut.
    expect(values[' Full Name ']).toBe(long);
  });

  it('carries no cap flag when the list is whole', async () => {
    const { service } = harness({
      listRecords: vi.fn(
        async (_profile: unknown, _layout: string, options: { offset?: number }) => ({
          data: (options.offset ?? 1) > 1 ? [] : [{ recordId: '1', modId: '1', fieldData: {} }],
          dataInfo: { foundCount: 1 }
        })
      ) as never
    });
    const listed = await service.handle({
      route: 'staffList',
      payload: { intakeId: 'event-registration', full: true }
    });
    expect((listed as { truncated?: boolean }).truncated).toBeUndefined();
  });

  it('shows the newest submissions when the table is longer than one page', async () => {
    // What just arrived is what the review is for. A table longer than one page must not hide
    // the newest rows behind the oldest page.
    const oldest = Array.from({ length: 200 }, (_, index) => ({
      recordId: String(index + 1),
      modId: '1',
      fieldData: {}
    }));
    const newest = Array.from({ length: 200 }, (_, index) => ({
      recordId: String(index + 22),
      modId: '1',
      fieldData: {}
    }));
    const listRecords = vi
      .fn()
      .mockResolvedValueOnce({ data: oldest, dataInfo: { foundCount: 221 } })
      .mockResolvedValueOnce({ data: newest, dataInfo: { foundCount: 221 } }) as never;
    const { service } = harness({ listRecords });

    const listed = await service.handle({
      route: 'staffList',
      payload: { intakeId: 'event-registration' }
    });

    const records = (listed as { records: Array<{ recordId: string }> }).records;
    expect(records.map((record) => record.recordId)).toContain('221');
    // The tail is the last page: it starts where the page the server returned ends.
    expect((listRecords as ReturnType<typeof vi.fn>).mock.calls[1]![2]).toEqual({
      limit: 200,
      offset: 22,
      dateFormats: 0
    });
    expect((listed as { truncated?: boolean }).truncated).toBe(true);
  });

  it('the export carries every submission, paged over the count the server reports', async () => {
    // The fail-before case: the export used to carry one page (200 of 4312) and a note
    // promising a narrowing that never existed.
    const pages = vi.fn(
      async (_profile: unknown, _layout: string, options: { limit?: number; offset?: number }) => {
        const from = options.offset ?? 1;
        const to = Math.min(from + (options.limit ?? 200) - 1, 4312);
        return {
          data: Array.from({ length: to - from + 1 }, (_, index) => ({
            recordId: String(from + index),
            modId: '1',
            fieldData: {}
          })),
          dataInfo: { foundCount: 4312 }
        };
      }
    ) as never;
    const { service } = harness({ listRecords: pages });

    const listed = await service.handle({
      route: 'staffList',
      payload: { intakeId: 'event-registration', full: true }
    });

    const result = listed as {
      records: Array<{ recordId: string }>;
      truncated?: boolean;
      foundCount?: number;
    };
    expect(result.records).toHaveLength(4312);
    expect(result.records.at(-1)!.recordId).toBe('4312');
    expect(result.truncated).toBeUndefined();
    expect(result.foundCount).toBe(4312);
  });

  it('the export stops at its ceiling and says exactly what it carried', async () => {
    const pages = vi.fn(
      async (_profile: unknown, _layout: string, options: { limit?: number; offset?: number }) => {
        const from = options.offset ?? 1;
        return {
          data: Array.from({ length: options.limit ?? 200 }, (_, index) => ({
            recordId: String(from + index),
            modId: '1',
            fieldData: {}
          })),
          dataInfo: { foundCount: 12000 }
        };
      }
    ) as never;
    const { service } = harness({ listRecords: pages });

    const listed = await service.handle({
      route: 'staffList',
      payload: { intakeId: 'event-registration', full: true }
    });

    const result = listed as { records: unknown[]; truncated?: boolean; foundCount?: number };
    expect(result.records).toHaveLength(10000);
    expect(result.truncated).toBe(true);
    expect(result.foundCount).toBe(12000);
  });

  it('walks on through a short page and stops only on an empty one', async () => {
    // A server that caps the page size below what was asked must not end the export early.
    const pages = vi.fn(
      async (_profile: unknown, _layout: string, options: { limit?: number; offset?: number }) => {
        const from = options.offset ?? 1;
        const to = Math.min(from + 99, 250);
        return {
          data:
            from > 250
              ? []
              : Array.from({ length: to - from + 1 }, (_, index) => ({
                  recordId: String(from + index),
                  modId: '1',
                  fieldData: {}
                })),
          dataInfo: { foundCount: 250 }
        };
      }
    ) as never;
    const { service } = harness({ listRecords: pages });

    const listed = await service.handle({
      route: 'staffList',
      payload: { intakeId: 'event-registration', full: true }
    });

    expect((listed as { records: unknown[] }).records).toHaveLength(250);
  });

  it('walks the whole table even when the count understates it', async () => {
    // The count is an expectation, not a bound: found 10 over 5000 rows must still export all
    // 5000, or rows go missing behind a number nobody checked.
    const pages = vi.fn(
      async (_profile: unknown, _layout: string, options: { offset?: number }) => {
        const from = options.offset ?? 1;
        return {
          data:
            from > 5000
              ? []
              : Array.from({ length: Math.min(200, 5001 - from) }, (_, index) => ({
                  recordId: String(from + index),
                  modId: '1',
                  fieldData: {}
                })),
          dataInfo: { foundCount: 10 }
        };
      }
    ) as never;
    const { service } = harness({ listRecords: pages });

    const listed = await service.handle({
      route: 'staffList',
      payload: { intakeId: 'event-registration', full: true }
    });

    expect((listed as { records: unknown[] }).records).toHaveLength(5000);
    expect((listed as { truncated?: boolean }).truncated).toBeUndefined();
  });

  it('flags a ceiling reached even when the server reports no count', async () => {
    // A ceiling hit is a ceiling hit: the file must say so whether or not the server counted.
    const pages = vi.fn(
      async (_profile: unknown, _layout: string, options: { offset?: number }) => {
        const from = options.offset ?? 1;
        return {
          data: Array.from({ length: 200 }, (_, index) => ({
            recordId: String(from + index),
            modId: '1',
            fieldData: {}
          }))
        };
      }
    ) as never;
    const { service } = harness({ listRecords: pages });

    const listed = await service.handle({
      route: 'staffList',
      payload: { intakeId: 'event-registration', full: true }
    });

    expect((listed as { records: unknown[] }).records).toHaveLength(10000);
    expect((listed as { truncated?: boolean }).truncated).toBe(true);
  });

  it('keeps every row the server sent even when the count understates them', async () => {
    // Only the ceiling cuts: a lying foundCount must not drop real rows.
    const pages = vi.fn(
      async (_profile: unknown, _layout: string, options: { offset?: number }) => ({
        data:
          (options.offset ?? 1) > 1
            ? []
            : Array.from({ length: 200 }, (_, index) => ({
                recordId: String(index + 1),
                modId: '1',
                fieldData: {}
              })),
        dataInfo: { foundCount: 10 }
      })
    ) as never;
    const { service } = harness({ listRecords: pages });

    const listed = await service.handle({
      route: 'staffList',
      payload: { intakeId: 'event-registration', full: true }
    });

    expect((listed as { records: unknown[] }).records).toHaveLength(200);
    expect((listed as { truncated?: boolean }).truncated).toBeUndefined();
  });

  it('flags the ceiling cut whatever the count says, and stops at exactly the ceiling', async () => {
    // A count that understates must not hide a ceiling cut, and a server that caps pages below
    // what was asked must not push the file past the ceiling.
    const pages = vi.fn(
      async (_profile: unknown, _layout: string, options: { offset?: number }) => {
        const from = options.offset ?? 1;
        return {
          data:
            from > 12000
              ? []
              : Array.from({ length: Math.min(150, 12001 - from) }, (_, index) => ({
                  recordId: String(from + index),
                  modId: '1',
                  fieldData: {}
                })),
          dataInfo: { foundCount: 10 }
        };
      }
    ) as never;
    const { service } = harness({ listRecords: pages });

    const listed = await service.handle({
      route: 'staffList',
      payload: { intakeId: 'event-registration', full: true }
    });

    const result = listed as { records: unknown[]; truncated?: boolean };
    expect(result.records).toHaveLength(10000);
    expect(result.truncated).toBe(true);
  });

  it('a page that cannot be read fails the export loudly, never as a partial file', async () => {
    let call = 0;
    const pages = vi.fn(async () => {
      call += 1;
      if (call > 1) throw new Error('a blip');
      return {
        data: Array.from({ length: 200 }, (_, index) => ({
          recordId: String(index + 1),
          modId: '1',
          fieldData: {}
        })),
        dataInfo: { foundCount: 4312 }
      };
    }) as never;
    const { service } = harness({ listRecords: pages });

    const listed = await service.handle({
      route: 'staffList',
      payload: { intakeId: 'event-registration', full: true }
    });

    // A file that silently stops early is the one thing an export must never be.
    expect(listed).toEqual({ status: 'uncertain' });
  });

  it('keeps the page it has when the tail fetch fails', async () => {
    // The tail is an improvement: a blip on the second request must not lose the list that
    // already arrived.
    const head = Array.from({ length: 200 }, (_, index) => ({
      recordId: String(index + 1),
      modId: '1',
      fieldData: {}
    }));
    const listRecords = vi
      .fn()
      .mockResolvedValueOnce({ data: head, dataInfo: { foundCount: 4312 } })
      .mockRejectedValueOnce(new Error('a blip')) as never;
    const { service } = harness({ listRecords });

    const listed = await service.handle({
      route: 'staffList',
      payload: { intakeId: 'event-registration' }
    });

    const records = (listed as { records: Array<{ recordId: string }> }).records;
    expect(records.map((record) => record.recordId)).toContain('1');
    expect((listed as { truncated?: boolean }).truncated).toBe(true);
  });

  it('says when the list is capped, from the count the server reports', async () => {
    // The page is at most 200 rows whatever exists; the found count is what says there is more.
    const rows = Array.from({ length: 200 }, (_, index) => ({
      recordId: String(index + 1),
      modId: '1',
      fieldData: {}
    }));
    const { service } = harness({
      listRecords: vi.fn(async () => ({ data: rows, dataInfo: { foundCount: 4312 } })) as never
    });

    // The summary is a summary and says so; the export carries every submission, so its read
    // is whole and carries no cap flag (the export cases above hold that).
    const summary = await service.handle({
      route: 'staffList',
      payload: { intakeId: 'event-registration' }
    });
    expect((summary as { truncated?: boolean }).truncated).toBe(true);
    expect((summary as { foundCount?: number }).foundCount).toBe(4312);
  });

  it('summarises long values in the list and keeps them whole in the record view', async () => {
    const long = 'x'.repeat(5000);
    const { service } = harness({
      listRecords: vi.fn(async () => ({
        data: [{ recordId: '11', modId: '3', fieldData: { ' Full Name ': long } }]
      })) as never,
      getRecord: vi.fn(async () => ({
        recordId: '11',
        modId: '3',
        fieldData: { ' Full Name ': long }
      })) as never
    });

    const listed = await service.handle({ route: 'staffList', payload: {} });
    const shown = (listed as { records: Array<{ values: Record<string, string> }> }).records[0]!
      .values[' Full Name '];
    expect(shown).toHaveLength(1024);
    const opened = await service.handle({ route: 'staffGetRecord', payload: { recordId: '11' } });
    const full = (opened as { record: { values: Record<string, string> } }).record.values[
      ' Full Name '
    ];
    expect(full).toBe(long);
  });

  it('refuses reads that name another form', async () => {
    const { service, listRecords, getRecord } = harness();
    expect(
      (await service.handle({ route: 'staffList', payload: { intakeId: 'other-form' } })).status
    ).toBe('invalid');
    expect(
      (
        await service.handle({
          route: 'staffGetRecord',
          payload: { intakeId: 'other-form', recordId: '11' }
        })
      ).status
    ).toBe('invalid');
    expect(listRecords).not.toHaveBeenCalled();
    expect(getRecord).not.toHaveBeenCalled();
  });

  it('refuses a request that names another form or another record shape', async () => {
    const { service, editRecord } = harness();
    expect(
      (
        await service.handle({
          route: 'staffEditRecord',
          payload: {
            intakeId: 'other-form',
            recordId: '11',
            modId: '3',
            values: { name: 'x', email: 'g@b.test', session: 'Morning', notes: '' }
          }
        })
      ).status
    ).toBe('invalid');
    expect(
      (
        await service.handle({
          route: 'staffEditRecord',
          payload: {
            recordId: 'not-an-id',
            modId: '3',
            values: { name: 'x', email: 'g@b.test', session: 'Morning', notes: '' }
          }
        })
      ).status
    ).toBe('invalid');
    expect(
      (
        await service.handle({
          route: 'staffEditRecord',
          payload: {
            recordId: '11',
            values: { name: 'x', email: 'g@b.test', session: 'Morning', notes: '' }
          }
        })
      ).status
    ).toBe('invalid');
    expect(
      (await service.handle({ route: 'staffGetRecord', payload: { recordId: '11' } })).status
    ).toBe('ok');
    expect(editRecord).not.toHaveBeenCalled();
  });
});

describe('conditional questions on the staff edit', () => {
  it('keeps the stored value of a field the answers hide', async () => {
    const app = eventRegistrationExample();
    const definition = {
      ...app.definition,
      fields: app.definition.fields.map((field) =>
        field.id === 'notes'
          ? { ...field, required: true, showWhen: { fieldId: 'name', equals: 'Ada' } }
          : field
      )
    };
    const editRecord = vi
      .fn<Target['editRecord']>()
      .mockResolvedValue({ recordId: '11', modId: '4' } as never);
    const service = new FmWebStaffService({
      ...app,
      definition,
      profile: {
        id: 'events',
        name: 'Registration server',
        authMode: 'direct',
        serverUrl: 'https://fm.example.invalid',
        database: ' Events '
      },
      editRecord,
      listRecords: vi.fn<Target['listRecords']>(),
      getRecord: vi.fn<Target['getRecord']>(),
      assertAllowed: vi.fn(async () => undefined),
      assertEditAllowed: vi.fn(async () => undefined)
    } as Target);

    // The staff edit carries every field it shows - including one the public form would hide
    // for these answers. The stored value must survive the save even though the rule hides it.
    const result = await service.handle({
      route: 'staffEditRecord',
      payload: {
        intakeId: 'event-registration',
        recordId: '11',
        modId: '3',
        values: { name: 'Grace', email: 'g@b.test', session: 'Morning', notes: 'kept' }
      }
    });

    expect(result.status).toBe('ok');
    expect(editRecord).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      '11',
      expect.objectContaining({ Notes: 'kept' }),
      undefined,
      { modId: '3', dateFormats: 0 }
    );
  });
});

it('gets only mapped related fields and row ids, and refuses related-row edits', async () => {
  const app = eventRegistrationExample();
  app.definition.related = [
    {
      id: 'phones',
      portal: 'Phones',
      label: 'Phones',
      helpText: '',
      minRows: 1,
      maxRows: 5,
      fields: [
        {
          id: 'number',
          fmFieldName: 'Phones::Number',
          label: 'Number',
          kind: 'text',
          required: true,
          helpText: '',
          maxLength: 20
        }
      ]
    }
  ];
  const { service, editRecord } = harness(
    {
      getRecord: vi.fn().mockResolvedValue({
        recordId: '11',
        modId: '3',
        fieldData: { ' Full Name ': 'Ada' },
        portalData: {
          Phones: [{ recordId: '168', 'Phones::Number': '555-0100', 'Phones::Secret': 'hidden' }],
          Other: [{ recordId: '1', Secret: 'hidden' }]
        }
      })
    },
    app
  );
  expect(await service.handle({ route: 'staffGetRecord', payload: { recordId: '11' } })).toEqual({
    status: 'ok',
    record: {
      recordId: '11',
      modId: '3',
      values: { ' Full Name ': 'Ada' },
      related: { phones: [{ recordId: '168', values: { number: '555-0100' } }] }
    }
  });
  const values = { name: 'Ada', email: 'a@b.test', session: 'Morning', notes: '' };
  expect(
    await service.handle({
      route: 'staffEditRecord',
      payload: { recordId: '11', modId: '3', values }
    })
  ).toMatchObject({ status: 'ok' });
  expect(
    await service.handle({
      route: 'staffEditRecord',
      payload: { recordId: '11', modId: '3', values: { ...values, phones: [] } }
    })
  ).toMatchObject({ status: 'invalid' });
  expect(editRecord).toHaveBeenCalledOnce();
});

describe('one cell of the opted-in staff grid in the preview', () => {
  const contacts = contactsStaffGridExample();
  const cell = (patch: Record<string, unknown> = {}): StaffRequest => ({
    route: 'staffEditCell',
    payload: {
      intakeId: 'contacts',
      recordId: '12',
      modId: '104',
      fieldId: 'score',
      value: '42',
      ...patch
    }
  });

  it('writes exactly the selected field with the record’s version', async () => {
    const { service, editRecord, assertEditAllowed } = harness({}, contacts);
    const result = await service.handle(cell());

    expect(result).toEqual({ status: 'ok', modId: '4' });
    // One field, keyed as FileMaker expects, with the version the cell was read at: nothing
    // else on the row travels, so a summary value or a neighbouring cell cannot ride along.
    expect(editRecord).toHaveBeenCalledWith(
      expect.anything(),
      'Contacts',
      '12',
      { Amount: 42 },
      undefined,
      { modId: '104', dateFormats: 0 }
    );
    expect(assertEditAllowed).toHaveBeenCalled();
  });

  it('refuses a cell the author did not select and a field the form does not map', async () => {
    const { service, editRecord } = harness({}, contacts);
    // Status is a published input outside the columns; the other names no input at all.
    for (const fieldId of ['status', 'display-name', 'no-such-field']) {
      const result = await service.handle(cell({ fieldId, value: 'anything' }));
      expect(result.status, fieldId).toBe('invalid');
    }
    expect(editRecord).not.toHaveBeenCalled();
  });

  it('refuses a value the field’s own rules refuse', async () => {
    const { service, editRecord } = harness({}, contacts);
    const result = await service.handle(cell({ value: '2.5' }));
    expect(result).toMatchObject({
      status: 'invalid',
      errors: [expect.objectContaining({ code: 'value' })]
    });
    expect(editRecord).not.toHaveBeenCalled();
  });

  it('refuses a grid edit while the field is locked on the current record', async () => {
    const [name, score, status] = contacts.definition.fields;
    const { service, editRecord } = harness(
      {
        getRecord: vi.fn(async () => ({
          recordId: '12',
          modId: '104',
          fieldData: { Amount: 17, Status: 'Closed' }
        }))
      },
      {
        ...contacts,
        definition: {
          ...contacts.definition,
          fields: [
            name!,
            { ...score!, readOnly: { fieldId: status!.id, equals: 'Closed' } },
            status!
          ]
        }
      }
    );
    expect(await service.handle(cell())).toMatchObject({ status: 'invalid' });
    expect(editRecord).not.toHaveBeenCalled();
  });

  it('refuses a payload that carries more than the one cell', async () => {
    const { service, editRecord } = harness({}, contacts);
    const result = await service.handle(cell({ values: { name: 'Ada' } }));
    expect(result).toEqual({ status: 'invalid', errors: [] });
    expect(editRecord).not.toHaveBeenCalled();
  });

  it('refuses every cell on a form that never opted in', async () => {
    const { service, editRecord } = harness();
    const result = await service.handle({
      route: 'staffEditCell',
      payload: { recordId: '11', modId: '3', fieldId: 'name', value: 'Grace' }
    });
    expect(result.status).toBe('invalid');
    expect(editRecord).not.toHaveBeenCalled();
  });

  it('refuses the cell when the write policy says no, and dispatches nothing', async () => {
    const { service, editRecord } = harness(
      {
        assertEditAllowed: vi.fn(async () => {
          throw new Error(
            'Offline mode is enabled; the preview app cannot change data or run scripts.'
          );
        })
      },
      contacts
    );
    expect(await service.handle(cell())).toEqual({ status: 'rejected' });
    expect(editRecord).not.toHaveBeenCalled();
  });

  it('reports a record that changed under the cell as a conflict', async () => {
    const { service } = harness(
      {
        editRecord: vi.fn(async () => {
          throw Object.assign(new Error('306'), { code: '306' });
        })
      },
      contacts
    );
    expect(await service.handle(cell())).toEqual({ status: 'conflict' });
  });
});

it('aggregates the staff dashboard over paged reads and returns only aggregates', async () => {
  const app = contactsStaffGridExample();
  const all = Array.from({ length: 250 }, (_, index) => ({
    recordId: String(index + 1),
    modId: '1',
    fieldData: {
      FirstName: `Contact ${index + 1}`,
      Amount: index % 25 === 0 ? '' : String((index % 5) + 1),
      Status: index % 2 ? 'Active' : 'Lead',
      Notes: 'not requested'
    }
  }));
  const listRecords = vi
    .fn<Target['listRecords']>()
    .mockImplementation(async (_profile, _layout, options) => {
      const offset = options?.offset ?? 1;
      const limit = options?.limit ?? 200;
      return {
        data: all.slice(offset - 1, offset - 1 + limit),
        dataInfo: { foundCount: all.length }
      } as never;
    });
  const { service } = harness({ listRecords }, app);

  const result = await service.handle({
    route: 'staffDashboard',
    payload: { intakeId: 'contacts' }
  });
  expect(result.status).toBe('ok');
  expect(result).not.toHaveProperty('records');
  const summary = result.summary as {
    matched: number;
    missingAmounts: number;
    groups: Array<{ key: string; count: number }>;
  };
  expect(summary.matched).toBe(250);
  expect(summary.missingAmounts).toBe(10);
  expect(summary.groups.reduce((sum, group) => sum + group.count, 0)).toBe(250);
  // Two record pages (200 + 50) and the empty end page that proves completeness.
  expect(listRecords).toHaveBeenCalledTimes(3);

  const filtered = await service.handle({
    route: 'staffDashboard',
    payload: { intakeId: 'contacts', filter: 'Active' }
  });
  const active = filtered.summary as { matched: number; groups: Array<{ key: string }> };
  expect(active.matched).toBe(125);
  expect(active.groups).toEqual([expect.objectContaining({ key: 'Active', count: 125 })]);

  const tooLong = await service.handle({
    route: 'staffDashboard',
    payload: { intakeId: 'contacts', filter: 'x'.repeat(41) }
  });
  expect(tooLong.status).toBe('invalid');

  // An incomplete read says unavailable instead of presenting partial totals as complete.
  const capped = harness(
    {
      listRecords: vi.fn(
        async (_p, _l, options) =>
          ({
            data: all.slice((options?.offset ?? 1) - 1, (options?.offset ?? 1) - 1 + 200),
            dataInfo: { foundCount: 10001 }
          }) as never
      )
    },
    app
  );
  const unavailable = await capped.service.handle({
    route: 'staffDashboard',
    payload: { intakeId: 'contacts' }
  });
  expect(unavailable).toMatchObject({ status: 'ok', unavailable: true, foundCount: 10001 });
  expect(unavailable).not.toHaveProperty('summary');
});

it('builds the staff timeline over paged preview reads and validates range options', async () => {
  const app = eventRegistrationExample();
  app.definition.fields.push(
    {
      id: 'starts',
      fmFieldName: 'Starts',
      label: 'Starts',
      kind: 'date',
      required: false,
      helpText: '',
      maxLength: 10
    },
    {
      id: 'ends',
      fmFieldName: 'Ends',
      label: 'Ends',
      kind: 'date',
      required: false,
      helpText: '',
      maxLength: 10
    }
  );
  app.definition.staffTimeline = {
    labelFieldId: 'name',
    startFieldId: 'starts',
    endFieldId: 'ends'
  };
  for (const [index, fmFieldName] of ['Starts', 'Ends'].entries()) {
    app.layout.objects.push({
      ...app.layout.objects[0]!,
      id: `d6666666-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
      name: fmFieldName,
      fmFieldName,
      y: 400 + index * 60
    } as never);
  }
  const timelineRows = [
    {
      recordId: '2',
      modId: '1',
      fieldData: { ' Full Name ': 'Second', Starts: '2026-12-03', Ends: '2026-12-04' }
    },
    {
      recordId: '10',
      modId: '1',
      fieldData: { ' Full Name ': 'Long', Starts: '2026-11-20', Ends: '2026-12-05' }
    },
    {
      recordId: '3',
      modId: '1',
      fieldData: { ' Full Name ': 'Inverted', Starts: '2026-12-10', Ends: '2026-12-09' }
    }
  ];
  const listRecords = vi.fn<Target['listRecords']>().mockImplementation(
    async (_p, _l, options) =>
      ({
        data: timelineRows.slice((options?.offset ?? 1) - 1),
        dataInfo: { foundCount: 3 }
      }) as never
  );
  const { service } = harness({ listRecords }, app);

  const result = await service.handle({
    route: 'staffTimeline',
    payload: { intakeId: 'event-registration', anchorDay: '2026-12-18', scale: 'month' }
  });
  expect(result.status).toBe('ok');
  expect(result).not.toHaveProperty('records');
  const timeline = result.timeline as {
    range: { start: string; end: string };
    skipped: number;
    items: Array<{ recordId: string; clippedStart: boolean }>;
  };
  expect(timeline.range).toEqual({ start: '2026-12-01', end: '2026-12-31', days: 31 });
  expect(timeline.skipped).toBe(1);
  expect(timeline.items.map((item) => item.recordId)).toEqual(['10', '2']);
  expect(timeline.items[0]).toMatchObject({ clippedStart: true });

  const bad = await service.handle({
    route: 'staffTimeline',
    payload: { intakeId: 'event-registration', anchorDay: '2026-02-30' }
  });
  expect(bad.status).toBe('invalid');
});

it('builds the staff calendar over paged preview reads, converts US dates, and validates the month anchor', async () => {
  const app = eventRegistrationExample();
  app.definition.fields.push(
    {
      id: 'starts',
      fmFieldName: 'Starts',
      label: 'Starts',
      kind: 'date',
      required: false,
      helpText: '',
      maxLength: 10
    },
    {
      id: 'ends',
      fmFieldName: 'Ends',
      label: 'Ends',
      kind: 'date',
      required: false,
      helpText: '',
      maxLength: 10
    }
  );
  app.definition.staffCalendar = {
    labelFieldId: 'name',
    startFieldId: 'starts',
    endFieldId: 'ends'
  };
  for (const [index, fmFieldName] of ['Starts', 'Ends'].entries()) {
    app.layout.objects.push({
      ...app.layout.objects[0]!,
      id: `e7777777-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
      name: fmFieldName,
      fmFieldName,
      y: 400 + index * 60
    } as never);
  }
  const calendarRows = [
    {
      recordId: '2',
      modId: '1',
      fieldData: { ' Full Name ': 'Second', Starts: '12/03/2026', Ends: '12/04/2026' }
    },
    {
      recordId: '10',
      modId: '1',
      fieldData: { ' Full Name ': 'Long', Starts: '11/20/2026', Ends: '12/05/2026' }
    },
    {
      recordId: '3',
      modId: '1',
      fieldData: { ' Full Name ': 'Inverted', Starts: '12/10/2026', Ends: '12/09/2026' }
    }
  ];
  const listRecords = vi.fn<Target['listRecords']>().mockImplementation(
    async (_p, _l, options) =>
      ({
        data: calendarRows.slice((options?.offset ?? 1) - 1),
        dataInfo: { foundCount: 3 }
      }) as never
  );
  const { service } = harness({ listRecords }, app);

  const result = await service.handle({
    route: 'staffCalendar',
    payload: { intakeId: 'event-registration', monthAnchor: '2026-12-18' }
  });
  expect(result.status).toBe('ok');
  expect(result).not.toHaveProperty('records');
  const calendar = result.calendar as {
    month: { start: string; end: string; days: number };
    skipped: number;
    events: Array<{ recordId: string; clippedStart: boolean }>;
  };
  expect(calendar.month).toEqual({ start: '2026-12-01', end: '2026-12-31', days: 31 });
  expect(calendar.skipped).toBe(1);
  expect(calendar.events.map((event) => event.recordId)).toEqual(['10', '2']);
  expect(calendar.events[0]).toMatchObject({ clippedStart: true });

  const bad = await service.handle({
    route: 'staffCalendar',
    payload: { intakeId: 'event-registration', monthAnchor: '2026-02-30' }
  });
  expect(bad.status).toBe('invalid');
});

it('reads the staff calendar through the same account and layout as the list, so a person sees only the records that account may see', async () => {
  const app = eventRegistrationExample();
  app.definition.fields.push({
    id: 'starts',
    fmFieldName: 'Starts',
    label: 'Starts',
    kind: 'date',
    required: false,
    helpText: '',
    maxLength: 10
  });
  app.definition.staffCalendar = { labelFieldId: 'name', startFieldId: 'starts' };
  app.layout.objects.push({
    ...app.layout.objects[0]!,
    id: 'e7777777-0000-4000-8000-000000000009',
    name: 'Starts',
    fmFieldName: 'Starts',
    y: 400
  } as never);
  // The account's own read is the only source of records: what it returns is what may be seen.
  const listRecords = vi.fn<Target['listRecords']>().mockImplementation(
    async (_p, _l, options) =>
      ({
        data: [
          {
            recordId: '11',
            modId: '1',
            fieldData: { ' Full Name ': 'Ada', 'Email Address': 'ada@b.test', Starts: '03/04/2026' }
          }
        ].slice((options?.offset ?? 1) - 1),
        dataInfo: { foundCount: 1 }
      }) as never
  );
  const { service } = harness({ listRecords }, app);

  await service.handle({ route: 'staffList', payload: { intakeId: 'event-registration' } });
  const result = await service.handle({
    route: 'staffCalendar',
    payload: { intakeId: 'event-registration', monthAnchor: '2026-03-18' }
  });
  expect(result.status).toBe('ok');
  // The same profile and the same layout as the list: the calendar can hold nothing the
  // account's own read could not return, and it opens no layout the list does not.
  expect(listRecords.mock.calls[1]![0]).toEqual(listRecords.mock.calls[0]![0]);
  expect(listRecords.mock.calls[1]![1]).toEqual(listRecords.mock.calls[0]![1]);
  const calendar = result.calendar as {
    events: Array<{ recordId: string; label: string; start: string }>;
  };
  expect(calendar.events.map((event) => event.recordId)).toEqual(['11']);
  // Nothing but the three fields the calendar needs travels to the browser.
  expect(JSON.stringify(result)).not.toContain('ada@b.test');
});

describe('moving a calendar event in the preview', () => {
  const payload = {
    intakeId: 'event-registration',
    recordId: '11',
    start: '2026-12-03',
    end: '2026-12-03',
    days: 1
  };
  function moving(fieldData: Record<string, string>, overrides = {}) {
    const app = eventRegistrationExample();
    app.definition.fields.push({
      id: 'starts',
      fmFieldName: 'Starts',
      label: 'Starts',
      kind: 'date',
      required: false,
      helpText: '',
      maxLength: 10
    });
    app.definition.staffCalendar = { labelFieldId: 'name', startFieldId: 'starts' };
    app.layout.objects.push({
      ...app.layout.objects[0]!,
      id: 'e7777777-0000-4000-8000-000000000001',
      name: 'Starts',
      fmFieldName: 'Starts',
      y: 400
    } as never);
    const getRecord = vi
      .fn<Target['getRecord']>()
      .mockResolvedValue({ recordId: '11', modId: '3', fieldData } as never);
    const editRecord = vi
      .fn<Target['editRecord']>()
      .mockResolvedValue({ recordId: '11', modId: '4' } as never);
    const { service } = harness({ getRecord, editRecord, ...overrides }, app);
    return { service, editRecord };
  }

  it('writes the date alone, so a long note and every other field stay as they are', async () => {
    const { service, editRecord } = moving({ Starts: '12/03/2026', Notes: 'n'.repeat(12000) });
    expect(await service.handle({ route: 'staffMoveEvent', payload })).toEqual({
      status: 'ok',
      modId: '4'
    });
    expect(editRecord).toHaveBeenCalledTimes(1);
    expect(editRecord.mock.calls[0]![3]).toEqual({ Starts: '12/04/2026' });
    expect(editRecord.mock.calls[0]![5]).toMatchObject({ modId: '3' });
  });

  it('refuses a record that changed, a malformed move and an account that may not edit', async () => {
    const changed = moving({ Starts: '12/20/2026' });
    expect(await changed.service.handle({ route: 'staffMoveEvent', payload })).toEqual({
      status: 'conflict'
    });
    for (const bad of [
      { ...payload, days: 2 },
      { ...payload, values: {} },
      { ...payload, intakeId: 'other' }
    ]) {
      expect((await changed.service.handle({ route: 'staffMoveEvent', payload: bad })).status).toBe(
        'invalid'
      );
    }
    expect(changed.editRecord).not.toHaveBeenCalled();
    const refused = moving(
      { Starts: '12/03/2026' },
      { assertEditAllowed: vi.fn(async () => Promise.reject(new Error('no'))) }
    );
    expect(await refused.service.handle({ route: 'staffMoveEvent', payload })).toEqual({
      status: 'rejected'
    });
    expect(refused.editRecord).not.toHaveBeenCalled();
  });

  it('says a record changed during the write is a conflict, and an unknown failure is unconfirmed', async () => {
    for (const [error, status] of [
      [Object.assign(new Error('changed'), { code: '306' }), 'conflict'],
      [new Error('lost'), 'uncertain']
    ] as const) {
      const { service } = moving(
        { Starts: '12/03/2026' },
        { editRecord: vi.fn(async () => Promise.reject(error)) }
      );
      expect((await service.handle({ route: 'staffMoveEvent', payload })).status).toBe(status);
    }
  });
});
