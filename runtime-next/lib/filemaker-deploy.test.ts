import { describe, expect, it, vi } from 'vitest';
import {
  createDeployIntakeAdapter,
  deployStaffEdit,
  deployStaffGet,
  deployStaffList,
  type DeployField
} from './filemaker-deploy';

const config = {
  endpoint: 'https://fm.example.invalid/fmi/data/vLatest',
  database: 'Events',
  username: 'portal-writer',
  password: 'pw'
};
const fields: DeployField[] = [{ fmFieldName: ' Full Name ' }, { fmFieldName: 'Email Address' }];

function stubFetch(status: number, body: unknown, seen: Array<{ url: string; body?: string }> = []) {
  return vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    seen.push({ url: String(url), ...(typeof init?.body === 'string' ? { body: init.body } : {}) });
    return new Response(JSON.stringify(body), { status });
  }) as unknown as typeof fetch;
}
const envelope = (response: unknown) => ({ response, messages: [{ code: '0', message: 'OK' }] });

describe('the deployment handoff', () => {
  it('creates through the intake seam and reports the receipt the form shows', async () => {
    const fetchFn = stubFetch(200, envelope({ recordId: '42' }));
    const adapter = createDeployIntakeAdapter(config, ' Registrations ', fetchFn);

    const result = await adapter.createRecord({ ' Full Name ': 'Ada' });

    expect(result).toEqual({ status: 'accepted', receipt: 'fm-42' });
    expect((fetchFn as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(1);
  });

  it('shapes reads by the form fields and says when the list is capped', async () => {
    const fetchFn = stubFetch(200, envelope({
      data: [{ recordId: '1', modId: '2', fieldData: { ' Full Name ': 'Ada', SSN: 'never sent' } }],
      dataInfo: { foundCount: 4312 }
    }));

    const page = await deployStaffList(config, 'L', fields, true, fetchFn);

    expect(page).toEqual({
      status: 'ok',
      truncated: true,
      // A field the record does not carry is absent, not an empty value.
      records: [{ recordId: '1', modId: '2', values: { ' Full Name ': 'Ada' } }]
    });
    expect(JSON.stringify(page)).not.toContain('never sent');
    // A whole list carries no cap flag.
    const whole = stubFetch(200, envelope({ data: [], dataInfo: { foundCount: 0 } }));
    expect((await deployStaffList(config, 'L', fields, true, whole)).status).toBe('ok');
  });

  it('maps a version conflict and a refusal on the write', async () => {
    const conflict = stubFetch(400, { messages: [{ code: '306', message: 'changed' }] });
    expect(await deployStaffEdit(config, 'L', '1', '2', { ' Full Name ': 'Grace' }, conflict)).toEqual({ status: 'conflict' });
    const gone = stubFetch(404, {});
    expect(await deployStaffEdit(config, 'L', '1', '2', { ' Full Name ': 'Grace' }, gone)).toEqual({ status: 'invalid' });
    const down = vi.fn(async () => { throw new Error('offline'); }) as unknown as typeof fetch;
    expect(await deployStaffEdit(config, 'L', '1', '2', {}, down)).toEqual({ status: 'uncertain' });
    expect(await deployStaffGet(config, 'L', fields, '1', down)).toEqual({ status: 'uncertain' });
  });

  it('reports a read that found nothing as invalid, not as an error', async () => {
    const fetchFn = stubFetch(200, envelope({ data: [] }));
    expect(await deployStaffGet(config, 'L', fields, '9', fetchFn)).toEqual({ status: 'invalid' });
    const refused = stubFetch(403, {});
    const adapter = createDeployIntakeAdapter(config, 'L', refused);
    expect(await adapter.createRecord({})).toEqual({ status: 'rejected' });
  });
});
