import { describe, expect, it, vi } from 'vitest';
import { eventRegistrationExample } from '@fmweb/shared';
import { FmWebStaffService } from '../../src/services/fmWebStaffService';

type Target = ConstructorParameters<typeof FmWebStaffService>[0];

function harness(overrides: Partial<Record<'listRecords' | 'getRecord' | 'editRecord' | 'assertAllowed' | 'assertEditAllowed', unknown>> = {}) {
  const app = eventRegistrationExample();
  const listRecords = vi.fn<Target['listRecords']>().mockResolvedValue({
    data: [{ recordId: '11', modId: '3', fieldData: {
      ' Full Name ': 'Ada', 'Email Address': 'a@b.test', Session: 'Morning', Notes: '', SSN: 'secret'
    } }]
  } as never);
  const getRecord = vi.fn<Target['getRecord']>().mockResolvedValue({
    recordId: '11', modId: '3', fieldData: { ' Full Name ': 'Ada', 'Email Address': 'a@b.test', Session: 'Morning', Notes: '', SSN: 'secret' }
  } as never);
  const editRecord = vi.fn<Target['editRecord']>().mockResolvedValue({ recordId: '11', modId: '4' } as never);
  const assertAllowed = vi.fn(async () => undefined);
  const assertEditAllowed = vi.fn(async () => undefined);
  const target: Target = {
    ...app,
    profile: { id: 'events', name: 'Registration server', authMode: 'direct', serverUrl: 'https://fm.example.invalid', database: ' Events ' },
    listRecords, getRecord, editRecord, assertAllowed, assertEditAllowed,
    ...overrides
  } as Target;
  return { service: new FmWebStaffService(target), listRecords, getRecord, editRecord, assertAllowed, assertEditAllowed };
}

describe('the staff review service', () => {
  it('shapes submissions by the form fields alone', async () => {
    const { service } = harness();
    const result = await service.handle({ route: 'staffList', payload: {} });

    expect(result).toEqual({
      status: 'ok',
      records: [{ recordId: '11', modId: '3', values: {
        ' Full Name ': 'Ada', 'Email Address': 'a@b.test', Session: 'Morning', Notes: ''
      } }]
    });
    // A field the form does not map never crosses the boundary, in either direction.
    expect(JSON.stringify(result)).not.toContain('secret');
  });

  it('edits through the form validation and carries the record version', async () => {
    const { service, editRecord, assertEditAllowed } = harness();
    const result = await service.handle({
      route: 'staffEditRecord',
      payload: { intakeId: 'event-registration', recordId: '11', modId: '3', values: { name: 'Grace', email: 'g@b.test', session: 'Morning', notes: '' } }
    });

    expect(result).toEqual({ status: 'ok', modId: '4' });
    // The write is the mapped fields only, keyed as FileMaker expects, with the version read.
    expect(editRecord).toHaveBeenCalledWith(
      expect.anything(), ' Registrations ', '11',
      { ' Full Name ': 'Grace', 'Email Address': 'g@b.test', Session: 'Morning', Notes: '' },
      undefined,
      { modId: '3' }
    );
    expect(assertEditAllowed).toHaveBeenCalled();
  });

  it('refuses a write the form validation would refuse', async () => {
    const { service, editRecord } = harness();
    const result = await service.handle({
      route: 'staffEditRecord',
      payload: { recordId: '11', modId: '3', values: { name: 'Grace', email: 'not-an-email', session: 'Morning', notes: '' } }
    });

    expect(result.status).toBe('invalid');
    expect(editRecord).not.toHaveBeenCalled();
  });

  it('reports a record that changed under the edit as a conflict', async () => {
    const { service } = harness({
      editRecord: vi.fn(async () => { throw Object.assign(new Error('306'), { code: '306' }); })
    });

    const result = await service.handle({
      route: 'staffEditRecord',
      payload: { recordId: '11', modId: '3', values: { name: 'Grace', email: 'g@b.test', session: 'Morning', notes: '' } }
    });
    expect(result).toEqual({ status: 'conflict' });
  });

  it('never dispatches past the approval gate', async () => {
    const { service, listRecords } = harness({
      assertAllowed: vi.fn(async () => { throw new Error('The approved connection changed.'); })
    });

    expect((await service.handle({ route: 'staffList', payload: {} })).status).toBe('rejected');
    expect(listRecords).not.toHaveBeenCalled();
  });

  it('refuses a request that names another form or another record shape', async () => {
    const { service, editRecord } = harness();
    expect((await service.handle({ route: 'staffEditRecord', payload: { intakeId: 'other-form', recordId: '11', modId: '3', values: { name: 'x', email: 'g@b.test', session: 'Morning', notes: '' } } })).status).toBe('invalid');
    expect((await service.handle({ route: 'staffEditRecord', payload: { recordId: 'not-an-id', modId: '3', values: { name: 'x', email: 'g@b.test', session: 'Morning', notes: '' } } })).status).toBe('invalid');
    expect((await service.handle({ route: 'staffEditRecord', payload: { recordId: '11', values: { name: 'x', email: 'g@b.test', session: 'Morning', notes: '' } } })).status).toBe('invalid');
    expect((await service.handle({ route: 'staffGetRecord', payload: { recordId: '11' } })).status).toBe('ok');
    expect(editRecord).not.toHaveBeenCalled();
  });
});
