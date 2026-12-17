import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { HostedIntakeLedger } from './hosted-intake-ledger';
import { describe, expect, it, vi } from 'vitest';
import { appointmentRequestExample, rsvpExample } from '@fmweb/shared';
import { createSyntheticIntakeAdapter, IntakeSubmissionService, type IntakeOutcome } from './intake-submission';
import { eventRegistrationExample } from './registration-example';

const values = { name: 'Sample Attendee', email: 'sample@example.test', session: 'Morning', notes: 'Synthetic details only' };

it('keeps an uncertain hosted submission claimed after a cold start and refuses unavailable state', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'fmweb-hosted-ledger-'));
  try {
    const root = path.join(directory, 'claims');
    const id = randomUUID();
    const write = vi.fn(async () => ({ status: 'uncertain' as const }));
    const service = (state: string) => new IntakeSubmissionService(
      eventRegistrationExample().definition, { createRecord: write }, undefined,
      new HostedIntakeLedger(state, ['example.test', 'Events', 'registration'])
    );
    expect(await service(root).submit(id, values)).toEqual({ status: 'uncertain' });
    expect(await service(root).submit(id.toUpperCase(), values)).toEqual({ status: 'uncertain' });
    expect(await service(root).submit(id, { ...values, name: 'Different' })).toEqual({ status: 'conflict' });

    const invalid = path.join(directory, 'regular-file');
    await writeFile(invalid, 'cannot use a file as a ledger directory');
    expect(await service(invalid).submit(randomUUID(), values)).toEqual({ status: 'uncertain' });
    expect(write).toHaveBeenCalledOnce();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});


it.each([
  { example: rsvpExample, invalid: { attending: 'Yes', guests: '-1' },
    corrected: { attending: 'Yes', guests: '0' }, stored: { Guests: 0 }, fieldId: 'guests' },
  { example: appointmentRequestExample, invalid: { date: '2026-12-31', time: 'Morning' },
    corrected: { date: '2027-01-01', time: 'Morning' }, stored: { 'Preferred Date': '2027-01-01' }, fieldId: 'date' }
])('checks $fieldId on the server before writing to a local synthetic adapter', async ({ example, invalid, corrected, stored, fieldId }) => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2027-01-01T00:01:00Z'));
  try {
    const adapter = createSyntheticIntakeAdapter();
    const service = new IntakeSubmissionService(example().definition, adapter);
    const contact = { name: 'Sample', email: 'sample@example.test' };
    const id = randomUUID();
    expect(await service.submit(id, { ...contact, ...invalid })).toMatchObject({
      status: 'invalid', errors: [{ fieldId, code: 'value' }]
    });
    expect(adapter.records.size).toBe(0);
    expect(await service.submit(id, { ...contact, ...corrected })).toMatchObject({ status: 'accepted' });
    expect([...adapter.records.values()]).toMatchObject([{ fieldData: stored }]);
  } finally {
    vi.useRealTimers();
  }
});

it('replays a hosted receipt after UTC midnight while rejecting a new past-date attempt', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    vi.setSystemTime(new Date('2026-12-31T23:59:59Z'));
    const createRecord = vi.fn(createSyntheticIntakeAdapter().createRecord);
    const service = new IntakeSubmissionService(appointmentRequestExample().definition, { createRecord });
    const id = randomUUID();
    const input = { name: 'Sample', email: 'sample@example.test', date: '2026-12-31', time: 'Morning' };
    const first = await service.submit(id, input);
    expect(first).toMatchObject({ status: 'accepted', receipt: expect.any(String) });

    vi.setSystemTime(new Date('2027-01-01T00:00:00Z'));
    const admit = vi.fn(() => undefined);
    expect(await service.submit(id, input, admit)).toEqual(first);
    expect(await service.submit(id, { ...input, date: '2026-12-30' }, admit)).toEqual({ status: 'conflict' });
    expect(await service.submit(id, { ...input, date: '2026-12-32' }, admit)).toMatchObject({
      status: 'invalid', errors: [{ fieldId: 'date', code: 'value' }]
    });
    expect(await service.submit(randomUUID(), input, admit)).toMatchObject({
      status: 'invalid', errors: [{ fieldId: 'date', code: 'value', message: 'Choose today or a later date (UTC).' }]
    });
    expect(admit).not.toHaveBeenCalled();
    expect(createRecord).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

it('forwards a past-date replay to the durable bridge after a runtime restart', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    vi.setSystemTime(new Date('2027-01-01T00:00:00Z'));
    const receipt = { status: 'accepted', receipt: 'fm-42' } as const;
    const bridge = vi.fn(async () => receipt);
    const service = new IntakeSubmissionService(appointmentRequestExample().definition, bridge);
    const id = randomUUID();
    const input = { name: 'Sample', email: 'sample@example.test', date: '2026-12-31', time: 'Morning' };
    expect(await service.submit(id, input)).toEqual(receipt);
    expect(bridge).toHaveBeenCalledExactlyOnceWith(id, input);
  } finally {
    vi.useRealTimers();
  }
});

describe('synthetic registration and submission outcomes', () => {
  it('uses an existing layout with exact mappings and no script actions or credentials', () => {
    const { definition, layout } = eventRegistrationExample();
    expect(layout.id).toBe(definition.layoutId);
    expect(layout.fmLayoutName).toBe(' Registrations ');
    expect(layout.objects[0]).toMatchObject({ fmFieldName: ' Full Name ', label: 'Your name' });
    expect(layout.objects.every((object) => !object.behavior)).toBe(true);
    expect(JSON.stringify(definition)).not.toMatch(/password|token|https?:/i);
  });
  it('creates once using only mapped fields and replays the receipt for an identical identifier', async () => {
    const createRecord = vi.fn(createSyntheticIntakeAdapter().createRecord);
    const service = new IntakeSubmissionService(eventRegistrationExample().definition, { createRecord });
    const id = randomUUID();
    const first = await service.submit(id, values);
    expect(first).toMatchObject({ status: 'accepted', receipt: expect.stringMatching(/^sample-/) });
    expect(await service.submit(id, { ...values })).toEqual(first);
    expect(createRecord).toHaveBeenCalledTimes(1);
    expect(createRecord).toHaveBeenCalledWith({ ' Full Name ': 'Sample Attendee', 'Email Address': 'sample@example.test', Session: 'Morning', Notes: 'Synthetic details only' });
    expect(await service.submit(id, { ...values, name: 'Changed' })).toEqual({ status: 'conflict' });
    expect(createRecord).toHaveBeenCalledTimes(1);
  });
  it('refuses invalid identifiers, unknown fields and invalid values before calling an adapter', async () => {
    const createRecord = vi.fn();
    const service = new IntakeSubmissionService(eventRegistrationExample().definition, { createRecord });
    expect((await service.submit('invalid', values)).status).toBe('invalid');
    expect((await service.submit(randomUUID(), { ...values, target: 'other layout' })).status).toBe('invalid');
    expect((await service.submit(randomUUID(), { ...values, email: 'invalid' })).status).toBe('invalid');
    expect(createRecord).not.toHaveBeenCalled();
  });
  it('reserves an in-flight identifier before awaiting the write', async () => {
    let finish!: (result: { status: 'accepted'; receipt: string }) => void;
    const createRecord = vi.fn(() => new Promise<{ status: 'accepted'; receipt: string }>((resolve) => { finish = resolve; }));
    const service = new IntakeSubmissionService(eventRegistrationExample().definition, { createRecord });
    const id = randomUUID();const writing = service.submit(id, values);
    expect(await service.submit(id, values)).toEqual({ status: 'pending' });
    expect(await service.submit(id, { ...values, name: 'Different' })).toEqual({ status: 'conflict' });
    finish({ status: 'accepted', receipt: 'sample-ok' });
    expect(await writing).toEqual({ status: 'accepted', receipt: 'sample-ok' });
    expect(createRecord).toHaveBeenCalledTimes(1);
  });
  it('keeps uncertain writes reserved and never leaks or retries thrown upstream failures', async () => {
    const createRecord = vi.fn().mockRejectedValue(new Error('synthetic-password-canary'));
    const service = new IntakeSubmissionService(eventRegistrationExample().definition, { createRecord });
    const id = randomUUID();const result = await service.submit(id, values);
    expect(result).toEqual({ status: 'uncertain' });
    expect(JSON.stringify(result)).not.toContain('canary');
    expect(await service.submit(id, values)).toEqual(result);
    expect(createRecord).toHaveBeenCalledTimes(1);
  });
  it.each([{ status: 'uncertain' }, { status: 'accepted', receipt: 'https://unsafe.test/secret' }])
    ('retains an uncertain result or invalid adapter receipt without retry', async (result) => {
      const createRecord = vi.fn().mockResolvedValue(result);
      const service = new IntakeSubmissionService(eventRegistrationExample().definition, { createRecord });
      const id = randomUUID();expect(await service.submit(id, values)).toEqual({ status: 'uncertain' });
      expect(await service.submit(id, values)).toEqual({ status: 'uncertain' });expect(createRecord).toHaveBeenCalledTimes(1);
    });
  it('allows a corrected retry after a definitive rejection and bounds retained attempts', async () => {
    const createRecord = vi.fn().mockResolvedValueOnce({ status: 'rejected' }).mockResolvedValue({ status: 'accepted', receipt: 'sample-ok' });
    const service = new IntakeSubmissionService(eventRegistrationExample().definition, { createRecord }, 1);
    const id = randomUUID();expect(await service.submit(id, values)).toEqual({ status: 'rejected' });
    expect(await service.submit(id, { ...values, name: 'Corrected' })).toEqual({ status: 'accepted', receipt: 'sample-ok' });
    expect(await service.submit(randomUUID(), values)).toEqual({ status: 'accepted', receipt: 'sample-ok' });
    expect(createRecord).toHaveBeenCalledTimes(3);
  });
  it('keeps taking submissions past the bound by forgetting the oldest accepted attempt', async () => {
    let receipt = 0;
    const createRecord = vi.fn(async () => ({ status: 'accepted' as const, receipt: `sample-${++receipt}` }));
    const service = new IntakeSubmissionService(eventRegistrationExample().definition, { createRecord }, 3);
    const ids = Array.from({ length: 5 }, () => randomUUID());
    for (const [index, id] of ids.entries()) {
      expect(await service.submit(id, values)).toEqual({ status: 'accepted', receipt: `sample-${index + 1}` });
    }
    // The three newest are still remembered: a resend replays its receipt and creates nothing.
    expect(await service.submit(ids[4], values)).toEqual({ status: 'accepted', receipt: 'sample-5' });
    expect(await service.submit(ids[2], values)).toEqual({ status: 'accepted', receipt: 'sample-3' });
    expect(createRecord).toHaveBeenCalledTimes(5);
    // The oldest was forgotten: a resend of it is a new submission, as after a restart.
    expect(await service.submit(ids[0], values)).toEqual({ status: 'accepted', receipt: 'sample-6' });
    expect(createRecord).toHaveBeenCalledTimes(6);
  });
  it('never forgets an uncertain attempt, so its resend cannot create a second record', async () => {
    const createRecord = vi.fn().mockResolvedValueOnce({ status: 'uncertain' })
      .mockResolvedValue({ status: 'accepted', receipt: 'sample-ok' });
    const service = new IntakeSubmissionService(eventRegistrationExample().definition, { createRecord }, 2);
    const unsure = randomUUID();
    expect(await service.submit(unsure, values)).toEqual({ status: 'uncertain' });
    for (let index = 0; index < 3; index += 1) {
      expect(await service.submit(randomUUID(), values)).toEqual({ status: 'accepted', receipt: 'sample-ok' });
    }
    expect(await service.submit(unsure, values)).toEqual({ status: 'uncertain' });
    expect(createRecord).toHaveBeenCalledTimes(4);
  });
  it('refuses only while every remembered attempt is still in flight', async () => {
    let release!: () => void;
    const createRecord = vi.fn()
      .mockImplementationOnce(() => new Promise((resolve) => { release = () => resolve({ status: 'accepted', receipt: 'sample-slow' }); }))
      .mockResolvedValue({ status: 'accepted', receipt: 'sample-next' });
    const service = new IntakeSubmissionService(eventRegistrationExample().definition, { createRecord }, 1);
    const slow = service.submit(randomUUID(), values);
    expect(await service.submit(randomUUID(), values)).toEqual({ status: 'capacity' });
    release();
    expect(await slow).toEqual({ status: 'accepted', receipt: 'sample-slow' });
    expect(await service.submit(randomUUID(), values)).toEqual({ status: 'accepted', receipt: 'sample-next' });
  });
});

it('includes related rows in duplicate protection and keeps them in the synthetic adapter', async () => {
  const definition = eventRegistrationExample().definition;
  definition.related = [{ id: 'phones', portal: 'Phones', label: 'Phones', helpText: '', minRows: 0, maxRows: 5,
    fields: [{ id: 'number', fmFieldName: 'Phones::Number', label: 'Number', kind: 'text', required: true, helpText: '', maxLength: 20 }] }];
  const adapter = createSyntheticIntakeAdapter();
  const createRecord = vi.spyOn(adapter, 'createRecord');
  const service = new IntakeSubmissionService(definition, adapter);
  const id = randomUUID();
  const result = await service.submit(id, { ...values, phones: [{ number: '555-0100' }] });
  expect(result.status).toBe('accepted');
  expect(await service.submit(id, { ...values, phones: [{ number: '555-0101' }] })).toEqual({ status: 'conflict' });
  expect(createRecord).toHaveBeenCalledOnce();
  expect([...adapter.records.values()][0].portalData).toEqual({ Phones: [{ 'Phones::Number': '555-0100' }] });
});

it('fingerprints normalized parent and related checkbox answers together', async () => {
  const definition = eventRegistrationExample().definition;
  definition.fields.find((field) => field.id === 'session')!.display = 'checkbox';
  definition.related = [{ id: 'phones', portal: ' Phones ', label: 'Phones', helpText: '', minRows: 0, maxRows: 5,
    fields: [{ id: 'type', fmFieldName: ' Phones ::Type ', label: 'Type', kind: 'select', display: 'checkbox', options: [' Work ', 'Home'], required: true, helpText: '', maxLength: 2000 }] }];
  const adapter = createSyntheticIntakeAdapter();
  const createRecord = vi.spyOn(adapter, 'createRecord');
  const service = new IntakeSubmissionService(definition, adapter);
  const id = randomUUID();
  const input = { ...values, session: 'Morning\nAfternoon', phones: [{ type: ' Work \nHome' }] };
  const first = await service.submit(id, input);
  expect(first.status).toBe('accepted');
  expect(createRecord).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ Session: 'Morning\rAfternoon' }), { ' Phones ': [{ ' Phones ::Type ': ' Work \rHome' }] });
  expect(await service.submit(id, { ...input, session: 'Morning\r\nAfternoon', phones: [{ type: ' Work \r\nHome' }] })).toEqual(first);
  expect(await service.submit(id, { ...input, phones: [{ type: 'Home' }] })).toEqual({ status: 'conflict' });
  expect(await service.submit(id, { ...input, session: 'Morning' })).toEqual({ status: 'conflict' });
  expect(createRecord).toHaveBeenCalledOnce();
});

it.each(['pending', 'uncertain', 'rejected', 'capacity', 'conflict'] as const)('lets the durable bridge resolve its %s outcome on retry', async (status) => {
  const bridge = vi.fn<(...args: [string, unknown, true?]) => Promise<IntakeOutcome>>()
    .mockResolvedValueOnce({ status }).mockResolvedValue({ status: 'accepted', receipt: 'fm-1' });
  const service = new IntakeSubmissionService(eventRegistrationExample().definition, bridge);
  const id = randomUUID();
  const admit = vi.fn(() => undefined);
  expect(await service.submit(id, values, admit)).toEqual({ status });
  expect(await service.submit(id, values, admit)).toEqual({ status: 'accepted', receipt: 'fm-1' });
  expect(await service.submit(id, values, admit)).toEqual({ status: 'accepted', receipt: 'fm-1' });
  expect(bridge).toHaveBeenCalledTimes(3);
  expect(bridge).toHaveBeenLastCalledWith(id, values, true);
  expect(admit).toHaveBeenCalledTimes(2);
});

it('passes normalized checkbox selections to the synthetic adapter and replays equivalent line endings', async () => {
  const app = eventRegistrationExample();
  const definition = { ...app.definition, fields: app.definition.fields.map((field) => field.id === 'session'
    ? { ...field, display: 'checkbox' as const } : field) };
  const createRecord = vi.fn(createSyntheticIntakeAdapter().createRecord);
  const service = new IntakeSubmissionService(definition, { createRecord });
  const id = randomUUID();
  const result = await service.submit(id, { ...values, session: 'Morning\nAfternoon' });
  expect(result.status).toBe('accepted');
  expect(createRecord).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ Session: 'Morning\rAfternoon' }));
  expect(await service.submit(id, { ...values, session: 'Morning\r\nAfternoon' })).toEqual(result);
  expect(createRecord).toHaveBeenCalledOnce();
});
