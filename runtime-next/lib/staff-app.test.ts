// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StaffApp, type StaffField } from '../app/staff/[id]/staff-app';
import { contactsStaffGridExample, contactsStaffGridRecords } from '@fmweb/shared';
import { eventRegistrationExample } from './registration-example';

let host: HTMLDivElement;
let root: Root;
const example = eventRegistrationExample();
const fields: StaffField[] = example.definition.fields.map((field) => ({
  id: field.id,
  fmFieldName: field.fmFieldName,
  label: field.label,
  kind: field.kind,
  required: field.required,
  maxLength: field.maxLength,
  options: field.options ?? []
}));
const record = {
  recordId: '11',
  modId: '3',
  values: Object.fromEntries(example.definition.fields.map((field) => [field.fmFieldName, field.id === 'name' ? 'Ada' : '']))
};
const json = (body: unknown, status = 200) => Response.json(body, { status });

beforeEach(() => {
  (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  vi.stubGlobal('fetch', vi.fn());
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

function mount(): void {
  act(() => { root.render(React.createElement(StaffApp, { intakeId: 'event-registration', title: 'Event Registration' })); });
}
async function click(text: string): Promise<void> {
  const button = [...host.querySelectorAll('button')].find((node) => node.textContent?.trim() === text);
  expect(button, `no ${text} button`).toBeTruthy();
  await act(async () => { button!.click(); });
}
async function submitForm(): Promise<void> {
  await act(async () => { host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
}

describe('the staff review screens', () => {
  it('signs in, lists the submissions and opens one for editing', async () => {
    const fetchMock = vi.mocked(fetch)
      .mockResolvedValueOnce(json({ status: 'ok', fields, canEdit: true }))
      .mockResolvedValueOnce(json({ status: 'ok', records: [record] }))
      .mockResolvedValueOnce(json({ status: 'ok', record }));
    mount();

    // Sign-in first: nothing of the review is on the page before it.
    expect(host.textContent).toContain('Sign in to review the submissions.');
    const password = host.querySelector<HTMLInputElement>('input[type="password"]')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(password, 'the-staff-password');
    password.dispatchEvent(new Event('input', { bubbles: true }));
    await submitForm();

    expect(host.textContent).toContain('Ada');
    expect(host.querySelector('a')?.getAttribute('href')).toBe('/api/staff/event-registration');
    const signInCall = JSON.parse(String(fetchMock.mock.calls[0]![1]!.body));
    expect(signInCall).toEqual({ action: 'signIn', password: 'the-staff-password' });

    await click('Open');
    expect(host.textContent).toContain('Event Registration — staff review');
    expect(host.querySelector('input[type="text"]')).toBeTruthy();
  });

  it('shows a signature as a picture, and says "Signed" in the list instead of a link', async () => {
    const signed: StaffField[] = [...fields, { id: 'mark', fmFieldName: 'Mark', label: 'Signature', kind: 'file', required: false, maxLength: 1, options: [], signature: true }];
    const held = { ...record, values: { ...record.values, Mark: '/Streaming_SSL/a.png' } };
    vi.mocked(fetch)
      .mockResolvedValueOnce(json({ status: 'ok', fields: signed, canEdit: true }))
      .mockResolvedValueOnce(json({ status: 'ok', records: [held, { ...record, recordId: '13' }] }))
      .mockResolvedValueOnce(json({ status: 'ok', record: held }));
    mount();
    await submitForm();
    expect(Array.from(host.querySelectorAll('td[data-label="Signature"]')).map((cell) => cell.textContent)).toEqual(['Signed', 'Not signed']);
    expect(host.innerHTML).not.toContain('Streaming');
    await click('Open');
    const picture = host.querySelector<HTMLImageElement>('.staff-signature img')!;
    expect(picture.getAttribute('src')).toBe('/api/staff/event-registration/signature?record=11&field=mark');
    expect(picture.alt).toBe('Picture saved for Signature');
    await act(async () => { picture.dispatchEvent(new Event('error')); });
    expect(host.textContent).toContain('could not be shown here');
    // Another record's picture is tried afresh.
    const other = { ...held, recordId: '12' };
    vi.mocked(fetch).mockResolvedValueOnce(json({ status: 'ok', records: [other] })).mockResolvedValueOnce(json({ status: 'ok', record: other }));
    await click('Back to the list');
    await click('Open');
    expect(host.querySelector('.staff-signature img')?.getAttribute('src')).toContain('record=12');
  });

  it('saves an edit with the record version and reports success', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(json({ status: 'ok', fields, canEdit: true }))
      .mockResolvedValueOnce(json({ status: 'ok', records: [record] }))
      .mockResolvedValueOnce(json({ status: 'ok', record }))
      .mockResolvedValueOnce(json({ status: 'ok', modId: '8' }));
    mount();
    const password = host.querySelector<HTMLInputElement>('input[type="password"]')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(password, 'pw');
    password.dispatchEvent(new Event('input', { bubbles: true }));
    await submitForm();
    await click('Open');

    await click('Save');

    const edit = JSON.parse(String(vi.mocked(fetch).mock.calls.at(-1)![1]!.body));
    expect(edit.action).toBe('edit');
    expect(edit.recordId).toBe('11');
    expect(edit.modId).toBe('3');
    // The values travel keyed by the form's input ids, exactly as the public form sends them.
    expect(Object.keys(edit.values).sort()).toEqual(example.definition.fields.map((field) => field.id).sort());
    expect(host.textContent).toContain('Saved.');
  });

  it('shows a record without a way to change it when the account may only read', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(json({ status: 'ok', fields, canEdit: false }))
      .mockResolvedValueOnce(json({ status: 'ok', records: [record] }))
      .mockResolvedValueOnce(json({ status: 'ok', record }));
    mount();
    await submitForm();
    await click('Open');
    const form = host.querySelector('.staff-form')!;
    const controls = [...form.querySelectorAll<HTMLInputElement>('input, textarea, select')];
    expect(controls.length).toBeGreaterThan(0);
    expect(controls.every((control) => control.disabled || control.readOnly)).toBe(true);
    // Text stays reachable from the keyboard, so a long answer can be read; choices stay disabled.
    const text = controls.filter((control) => control.tagName !== 'SELECT' && !['radio', 'checkbox'].includes(control.type));
    expect(text.length).toBeGreaterThan(0);
    for (const control of text) {
      control.focus();
      expect(document.activeElement).toBe(control);
    }
    expect(controls.filter((control) => !text.includes(control)).every((control) => control.disabled)).toBe(true);
    expect([...form.querySelectorAll('button')].map((button) => button.textContent)).toEqual(['Back to the list']);
    expect(form.textContent).toContain('You can read this record but not change it.');
  });

  it('marks a locked field read-only until a changed controlling answer is saved', async () => {
    const lockedFields: StaffField[] = fields.map((field) =>
      field.id === 'name' ? { ...field, readOnly: { fieldId: 'session', equals: 'Morning' } } : field
    );
    const opened = { ...record, values: { ...record.values, Session: 'Morning' } };
    vi.mocked(fetch)
      .mockResolvedValueOnce(json({ status: 'ok', fields: lockedFields, canEdit: true }))
      .mockResolvedValueOnce(json({ status: 'ok', records: [opened] }))
      .mockResolvedValueOnce(json({ status: 'ok', record: opened }));
    mount();
    const password = host.querySelector<HTMLInputElement>('input[type="password"]')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(password, 'pw');
    password.dispatchEvent(new Event('input', { bubbles: true }));
    await submitForm();
    await click('Open');

    const labelled = (text: string) => [...host.querySelectorAll('label')].find((label) => label.textContent?.includes(text))!;
    expect(labelled('Your name').textContent).toContain('(read-only)');
    expect(labelled('Your name').querySelector('input')!.disabled).toBe(true);

    // The controller answers something else: the lock lifts.
    const session = labelled('Workshop session').querySelector('select')!;
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(session, 'Afternoon');
    await act(async () => { session.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(labelled('Your name').querySelector('input')!.disabled).toBe(true);
    expect(labelled('Your name').textContent).toContain('(read-only)');
  });

  it('says when someone else changed the record, and never silently overwrites', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(json({ status: 'ok', fields, canEdit: true }))
      .mockResolvedValueOnce(json({ status: 'ok', records: [record] }))
      .mockResolvedValueOnce(json({ status: 'ok', record }))
      .mockResolvedValueOnce(json({ status: 'conflict' }, 409));
    mount();
    const password = host.querySelector<HTMLInputElement>('input[type="password"]')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(password, 'pw');
    password.dispatchEvent(new Event('input', { bubbles: true }));
    await submitForm();
    await click('Open');

    await click('Save');

    expect(host.textContent).toContain('Someone changed this record');
    expect(host.textContent).not.toContain('Saved.');
  });

  it('rejects a wrong staff password and signs out back to the gate', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(json({ error: 'That staff password is not accepted.' }, 401));
    mount();
    const password = host.querySelector<HTMLInputElement>('input[type="password"]')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(password, 'wrong');
    password.dispatchEvent(new Event('input', { bubbles: true }));
    await submitForm();

    expect(host.textContent).toContain('That staff password is not accepted.');
    expect(host.textContent).toContain('Sign in to review the submissions.');
  });

  it('says when the sign-in is held off rather than blaming the password', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(json({ error: 'Too many sign-in attempts. Try again shortly.' }, 429));
    mount();
    const password = host.querySelector<HTMLInputElement>('input[type="password"]')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(password, 'pw');
    password.dispatchEvent(new Event('input', { bubbles: true }));
    await submitForm();

    expect(host.textContent).toContain('Too many sign-in attempts');
    expect(host.textContent).not.toContain('not accepted');
  });

  it('says the list is too large, reading the shape the list route really sends', async () => {
    // The list route replies with its own result object on a too-large reply: {status:'too-large'}
    // - not the export's {error} body. The screen must read what arrives.
    vi.mocked(fetch).mockResolvedValueOnce(json({ status: 'ok', fields, canEdit: true }))
      .mockResolvedValueOnce(json({ status: 'too-large' }, 502));
    mount();
    const password = host.querySelector<HTMLInputElement>('input[type="password"]')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(password, 'pw');
    password.dispatchEvent(new Event('input', { bubbles: true }));
    await submitForm();

    expect(host.textContent).toContain('too large to list at once');
    expect(host.textContent).not.toContain('not available right now');
  });

  it('says the area is not enabled rather than rejecting the password', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(json({ error: 'Staff review is not enabled for this preview.' }, 503));
    mount();
    const password = host.querySelector<HTMLInputElement>('input[type="password"]')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(password, 'pw');
    password.dispatchEvent(new Event('input', { bubbles: true }));
    await submitForm();

    expect(host.textContent).toContain('Staff review is not enabled for this preview.');
    expect(host.textContent).not.toContain('not accepted');
  });

  it('says when the list is capped, and says nothing when it is whole', async () => {
    // A capped list must not look whole: the note is the only thing on the screen that says
    // rows beyond the cap exist.
    vi.mocked(fetch)
      .mockResolvedValueOnce(json({ status: 'ok', fields, canEdit: true }))
      .mockResolvedValueOnce(json({ status: 'ok', records: [record], truncated: true, foundCount: 4312 }));
    mount();
    const password = host.querySelector<HTMLInputElement>('input[type="password"]')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(password, 'pw');
    password.dispatchEvent(new Event('input', { bubbles: true }));
    await submitForm();

    expect(host.textContent).toContain('the newest 1 of 4312 submissions');
    expect(host.textContent).toContain('The CSV export says exactly what it carries');

    await click('Sign out');
    vi.mocked(fetch)
      .mockResolvedValueOnce(json({ status: 'ok', fields, canEdit: true }))
      .mockResolvedValueOnce(json({ status: 'ok', records: [record] }));
    const again = host.querySelector<HTMLInputElement>('input[type="password"]')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(again, 'pw');
    again.dispatchEvent(new Event('input', { bubbles: true }));
    await submitForm();

    expect(host.textContent).not.toContain('This list stops');
  });

  it('says when sign-out never reached the server', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(json({ status: 'ok', fields, canEdit: true }))
      .mockResolvedValueOnce(json({ status: 'ok', records: [record] }))
      .mockRejectedValueOnce(new Error('the network is down'));
    mount();
    const password = host.querySelector<HTMLInputElement>('input[type="password"]')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(password, 'pw');
    password.dispatchEvent(new Event('input', { bubbles: true }));
    await submitForm();
    await click('Sign out');

    // On a shared machine a sign-out that never arrived leaves the session alive.
    expect(host.textContent).toContain('Sign-out could not reach the server');
  });

  it('shows an empty list and signs out on request', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(json({ status: 'ok', fields, canEdit: true }))
      .mockResolvedValueOnce(json({ status: 'ok', records: [] }))
      .mockResolvedValueOnce(json({ status: 'ok' }));
    mount();
    const password = host.querySelector<HTMLInputElement>('input[type="password"]')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(password, 'pw');
    password.dispatchEvent(new Event('input', { bubbles: true }));
    await submitForm();

    expect(host.textContent).toContain('No submissions yet.');
    await click('Sign out');
    expect(host.textContent).toContain('Sign in to review the submissions.');
  });
});

describe('the list-detail view and the status board', () => {
  it('opens a record beside the list instead of replacing it', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(json({ status: 'ok', fields, canEdit: true }))
      .mockResolvedValueOnce(json({ status: 'ok', records: [record] }))
      .mockResolvedValueOnce(json({ status: 'ok', record }));
    mount();
    await submitForm();
    await click('Open');
    // The record's fields and the list's rows are on screen together.
    expect(host.querySelector('form')).not.toBeNull();
    expect(host.querySelectorAll('table tbody tr').length).toBeGreaterThan(0);
    expect(host.querySelector('form input, form textarea, form select')).not.toBeNull();
    // Opened from far down a long list, it still comes into view and takes the keyboard once.
    const pane = host.querySelector('.staff-beside-record');
    expect(document.activeElement).toBe(pane);
    expect(pane?.getAttribute('aria-label')).toBe('Record 11');
  });

  it('groups the board by a field and moves a card with the record version', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(json({ status: 'ok', fields, canEdit: true }))
      .mockResolvedValueOnce(json({ status: 'ok', records: [record] }))
      .mockResolvedValueOnce(json({ status: 'ok', records: [record] }))
      .mockResolvedValueOnce(json({ status: 'ok', record }))
      .mockResolvedValueOnce(json({ status: 'ok', modId: '2' }));
    mount();
    await submitForm();
    await click('Status board');
    expect(host.textContent).toContain('Group by');
    // The first select groups the board; the card's own select moves it.
    const move = host.querySelectorAll('select')[1]!;
    // The board's move is the same guarded write: the record's modId travels with the value.
    await act(async () => {
      (move as HTMLSelectElement).value = 'Changed';
      move.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const body = JSON.parse(String(vi.mocked(fetch).mock.calls.at(-1)![1]?.body));
    expect(body.action).toBe('edit');
    expect(body.recordId).toBe(record.recordId);
    expect(body.modId).toBe(record.modId);
  });

  it('refuses a card move on a record someone else changed, with the message that says so', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(json({ status: 'ok', fields, canEdit: true }))
      .mockResolvedValueOnce(json({ status: 'ok', records: [record] }))
      .mockResolvedValueOnce(json({ status: 'ok', records: [record] }))
      .mockResolvedValueOnce(json({ status: 'ok', record }))
      .mockResolvedValueOnce(json({ status: 'conflict' }, 409));
    mount();
    await submitForm();
    await click('Status board');
    const move = host.querySelectorAll('select')[1]!;
    await act(async () => {
      (move as HTMLSelectElement).value = 'Changed';
      move.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Someone changed this record since it was opened');
  });
});

describe('what the review found in the board', () => {
  it('writes the record it reads, never the list summary', async () => {
    // The fail-before case: the list is a summary - values cut at the list bound - and the move
    // used to write it over the record, cutting whatever lay beyond.
    const whole = 'x'.repeat(2000);
    const summary = { ...record, values: { ...record.values, 'Notes': whole.slice(0, 1024) } };
    const full = { ...record, values: { ...record.values, 'Notes': whole } };
    vi.mocked(fetch)
      .mockResolvedValueOnce(json({ status: 'ok', fields, canEdit: true }))
      .mockResolvedValueOnce(json({ status: 'ok', records: [summary] }))
      .mockResolvedValueOnce(json({ status: 'ok', records: [summary] }))
      .mockResolvedValueOnce(json({ status: 'ok', record: full }))
      .mockResolvedValueOnce(json({ status: 'ok', modId: '2' }));
    mount();
    await submitForm();
    await click('Status board');
    const move = host.querySelectorAll('select')[1]!;
    await act(async () => {
      (move as HTMLSelectElement).value = 'Changed';
      move.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const body = JSON.parse(String(vi.mocked(fetch).mock.calls.at(-1)![1]?.body));
    // The write carries the whole value the record holds.
    expect(body.values.Notes ?? body.values.notes).toBe(whole);
    expect(String(body.values.Notes ?? body.values.notes)).toHaveLength(2000);
  });
});

describe('the server says why in its own words', () => {
  it('shows the refusal a view-only account receives, not a generic failure', async () => {
    // The fail-before case (the review's P3): the app dropped the error body, so a view-only
    // account met "The save did not complete" instead of the truth.
    vi.mocked(fetch)
      .mockResolvedValueOnce(json({ status: 'ok', fields, canEdit: true }))
      .mockResolvedValueOnce(json({ status: 'ok', records: [record] }))
      .mockResolvedValueOnce(json({ status: 'ok', record }))
      .mockResolvedValueOnce(json({ error: 'This account can read the records but not change them.' }, 403));
    mount();
    await submitForm();
    await click('Open');
    const values = host.querySelector('form')!;
    void values;
    await act(async () => {
      const save = Array.from(host.querySelectorAll('button')).find((button) => button.textContent === 'Save')!;
      save.click();
    });
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('can read the records but not change them');
  });
});

describe('a read that fails says so', () => {
  it('does not open the form on the summary when the record cannot be read', async () => {
    // The fail-before case: the detail fell back to the list summary and a save would have
    // written the cut values over the record - the same truncation the board move had.
    vi.mocked(fetch)
      .mockResolvedValueOnce(json({ status: 'ok', fields, canEdit: true }))
      .mockResolvedValueOnce(json({ status: 'ok', records: [record] }))
      .mockResolvedValueOnce(json({ status: 'uncertain' }, 409));
    mount();
    await submitForm();
    await click('Open');
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('The record could not be read');
    expect([...host.querySelectorAll('button')].some((button) => button.textContent === 'Save')).toBe(false);
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(3);
    // On a phone the list is hidden beside a record, so the way back is offered here too.
    expect([...host.querySelectorAll('button')].some((button) => button.textContent === 'Back to the list')).toBe(true);
  });

  it('does not move a card when the record cannot be read first', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(json({ status: 'ok', fields, canEdit: true }))
      .mockResolvedValueOnce(json({ status: 'ok', records: [record] }))
      .mockResolvedValueOnce(json({ status: 'ok', records: [record] }))
      .mockResolvedValueOnce(json({ status: 'uncertain' }, 409));
    mount();
    await submitForm();
    await click('Status board');
    const move = host.querySelectorAll('select')[1]!;
    await act(async () => {
      (move as HTMLSelectElement).value = 'Changed';
      move.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('could not be read before the move');
    expect(vi.mocked(fetch).mock.calls.some((call) => String(call[1]?.body ?? '').includes('"edit"'))).toBe(false);
  });
});

it('shows related rows read-only beneath the record with one explanation', async () => {
  vi.mocked(fetch)
    .mockResolvedValueOnce(json({ status: 'ok', fields, related: [{ id: 'phones', label: 'Phone Numbers', fields: [{ id: 'number', label: 'Number' }] }] }))
    .mockResolvedValueOnce(json({ status: 'ok', records: [record] }))
    .mockResolvedValueOnce(json({ status: 'ok', record: { ...record, related: { phones: [{ recordId: '168', values: { number: '555-0100\nOffice line' } }] } } }));
  mount();await submitForm();await click('Open');
  const group = host.querySelector('[aria-label="Phone Numbers"]')!;
  expect(group.querySelector('dd')?.textContent).toBe('555-0100\nOffice line');
  expect(group.querySelector('dd')?.style.whiteSpace).toBe('pre-wrap');
  expect(group.textContent).toContain('555-0100');expect(group.textContent).toContain('Row 168');
  expect(group.querySelector('input, select, textarea, button')).toBeNull();
  expect(host.textContent?.split('Staff can view related rows but cannot edit them yet.')).toHaveLength(2);
});

it.each(['checkbox', 'radio'] as const)('opens and saves staff %s choices with exact field names', async (display) => {
  const choice: StaffField = { id: 'choice', fmFieldName: ' Choice ', label: 'Choices', kind: 'select', display,
    options: ['One', 'Two'], required: true, maxLength: 2000 };
  const opened = { ...record, values: { ' Choice ': 'One' } };
  vi.mocked(fetch)
    .mockResolvedValueOnce(json({ status: 'ok', fields: [choice], canEdit: true }))
    .mockResolvedValueOnce(json({ status: 'ok', records: [opened] }))
    .mockResolvedValueOnce(json({ status: 'ok', record: opened }))
    .mockResolvedValueOnce(json({ status: 'ok', modId: '4' }));
  mount();await submitForm();await click('Open');
  expect(host.querySelector('legend')?.textContent).toBe('Choices (required)');
  expect(host.querySelector('fieldset')?.hasAttribute('aria-required')).toBe(false);
  expect(host.querySelector('fieldset')?.getAttribute('role')).toBe(display === 'radio' ? 'radiogroup' : null);
  expect(host.querySelector('fieldset')?.getAttribute('aria-labelledby')).toBe(host.querySelector('legend')?.id);
  const inputs = [...host.querySelectorAll<HTMLInputElement>(`input[type="${display}"]`)];
  expect(inputs).toHaveLength(2);expect(inputs[0]!.checked).toBe(true);
  await act(async () => { inputs[1]!.click(); });
  await click('Save');
  expect(JSON.parse(String(vi.mocked(fetch).mock.calls.at(-1)![1]!.body))).toMatchObject({
    action: 'edit', values: { choice: display === 'checkbox' ? 'One\rTwo' : 'Two' }
  });
  expect(host.textContent).toContain('Saved.');
  expect(host.querySelector<HTMLInputElement>(`input[value="Two"]`)?.checked).toBe(true);
});

it.each([false, true])('offers an empty radio choice to clear an optional answer (required: %s)', async (required) => {
  const choice: StaffField = { id: 'choice', fmFieldName: ' Choice ', label: 'Choices', kind: 'select', display: 'radio',
    options: ['One', 'Two'], required, maxLength: 2000 };
  const opened = { ...record, values: { ' Choice ': 'One' } };
  vi.mocked(fetch)
    .mockResolvedValueOnce(json({ status: 'ok', fields: [choice], canEdit: true }))
    .mockResolvedValueOnce(json({ status: 'ok', records: [opened] }))
    .mockResolvedValueOnce(json({ status: 'ok', record: opened }))
    .mockResolvedValueOnce(json({ status: 'ok', modId: '4' }));
  mount();await submitForm();await click('Open');
  const inputs = [...host.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
  expect(inputs.map((input) => input.value)).toEqual(required ? ['One', 'Two'] : ['One', 'Two', '']);
  if (required) return;
  await act(async () => { inputs[2]!.click(); });
  await click('Save');
  expect(JSON.parse(String(vi.mocked(fetch).mock.calls.at(-1)![1]!.body))).toMatchObject({ action: 'edit', values: { choice: '' } });
});

it('lists checkbox answers with commas and lets staff clear the selection to empty text', async () => {
  const choice: StaffField = { id: 'choice', fmFieldName: ' Choice ', label: 'Choices', kind: 'select', display: 'checkbox',
    options: ['One', 'Two'], required: false, maxLength: 2000 };
  const opened = { ...record, values: { ' Choice ': 'One\nTwo' } };
  vi.mocked(fetch)
    .mockResolvedValueOnce(json({ status: 'ok', fields: [choice], canEdit: true }))
    .mockResolvedValueOnce(json({ status: 'ok', records: [opened] }))
    .mockResolvedValueOnce(json({ status: 'ok', record: opened }))
    .mockResolvedValueOnce(json({ status: 'ok', modId: '4' }));
  mount();await submitForm();
  expect(host.querySelector('table')?.textContent).toContain('One, Two');
  await click('Open');
  expect([...host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].every((input) => input.checked)).toBe(true);
  await act(async () => { host.querySelector<HTMLInputElement>('input[value="One"]')!.click(); });
  await act(async () => { host.querySelector<HTMLInputElement>('input[value="Two"]')!.click(); });
  await click('Save');
  expect(JSON.parse(String(vi.mocked(fetch).mock.calls.at(-1)![1]!.body)).values).toEqual({ choice: '' });
});

it.each(['\r', '\n', '\r\n'])('shows staff conditional questions for any exact checkbox line (%j)', async (separator) => {
  const choice: StaffField = { id: 'choice', fmFieldName: ' Choice ', label: 'Choices', kind: 'select', display: 'checkbox',
    options: ['One', ' Two '], required: false, maxLength: 2000 };
  const note = { ...fields[0]!, id: 'note', fmFieldName: ' Note ', label: 'Note', required: false,
    showWhen: { fieldId: 'choice', equals: ' Two ' } };
  const opened = { ...record, values: { ' Choice ': `One${separator} Two `, ' Note ': 'Stored note' } };
  vi.mocked(fetch)
    .mockResolvedValueOnce(json({ status: 'ok', fields: [choice, note], canEdit: true }))
    .mockResolvedValueOnce(json({ status: 'ok', records: [opened] }))
    .mockResolvedValueOnce(json({ status: 'ok', record: opened }))
    .mockResolvedValueOnce(json({ status: 'ok', modId: '4' }));
  mount();await submitForm();await click('Open');
  expect(host.querySelector('input[value="Stored note"]')).not.toBeNull();
  await act(async () => { host.querySelector<HTMLInputElement>('input[value=" Two "]')!.click(); });
  expect(host.querySelector('input[value="Stored note"]')).toBeNull();
  await click('Save');
  // Hiding an existing answer does not erase it from the staff edit.
  expect(JSON.parse(String(vi.mocked(fetch).mock.calls.at(-1)![1]!.body)).values.note).toBe('Stored note');
});

describe('the opted-in staff grid', () => {
  const contacts = contactsStaffGridExample();
  const rows = contactsStaffGridRecords();
  const gridFields: StaffField[] = contacts.definition.fields.map((field) => ({
    id: field.id, fmFieldName: field.fmFieldName, label: field.label, kind: field.kind,
    required: field.required, maxLength: field.maxLength, options: field.options ?? []
  }));
  const gridSignIn = (canEdit = true): unknown =>
    ({ status: 'ok', fields: gridFields, grid: { columns: contacts.definition.staffGrid!.columns }, canEdit });

  /** Sign in as staff and land on the list, the view every session starts in. */
  async function signInToGrid(): Promise<void> {
    mount();
    const password = host.querySelector<HTMLInputElement>('input[type="password"]')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(password, 'pw');
    password.dispatchEvent(new Event('input', { bubbles: true }));
    await submitForm();
  }

  const cellInput = (label: string): HTMLInputElement =>
    host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;

  const type = (input: HTMLInputElement, value: string): void => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };

  const press = (input: HTMLElement, key: string): void => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  };

  const gridRows = (): Element[] => [...host.querySelectorAll('.fmweb-staff-grid tbody tr')];

  /** What one cell shows: an editable cell keeps its value in the input, a read-only one in text. */
  const cellText = (row: Element, index: number): string => {
    const cell = row.children[index] as HTMLElement;
    const input = cell.querySelector('input');
    return input ? (input as HTMLInputElement).value : cell.textContent;
  };

  const clickHeader = async (label: string): Promise<void> => {
    const button = [...host.querySelectorAll<HTMLElement>('.fmweb-staff-grid thead button')]
      .find((node) => node.textContent?.trim().startsWith(label));
    expect(button, `no ${label} header`).toBeTruthy();
    await act(async () => { button!.click(); });
  };

  it('keeps the staff list as the default and opens the grid beside it', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(json(gridSignIn()))
      .mockResolvedValueOnce(json({ status: 'ok', records: rows }))
      .mockResolvedValueOnce(json({ status: 'ok', records: rows }))
      .mockResolvedValueOnce(json({ status: 'ok', records: rows }));
    await signInToGrid();

    expect(host.querySelector('.fmweb-staff-grid')).toBeNull();
    expect(host.textContent).toContain('Contact 01');

    await click('Grid');
    expect(host.querySelector('.fmweb-staff-grid')).not.toBeNull();
    // Record plus the three columns the author selected - and nothing else.
    expect(host.querySelectorAll('.fmweb-staff-grid thead th')).toHaveLength(4);
    expect(host.querySelector('.fmweb-staff-grid thead')?.textContent).not.toContain('Status');
    // The list stays the narrow-screen fallback, rendered under the grid.
    expect(host.querySelector('.fmweb-staff-grid-narrow')?.textContent).toContain('too narrow for the grid');
    expect(host.querySelector('.fmweb-staff-grid-narrow table')).not.toBeNull();

    await click('List');
    expect(host.querySelector('.fmweb-staff-grid')).toBeNull();
    expect(host.textContent).toContain('Contact 01');
  });

  it('offers no grid when the form never opted in', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(json({ status: 'ok', fields, canEdit: true }))
      .mockResolvedValueOnce(json({ status: 'ok', records: [record] }));
    mount();
    await submitForm();

    expect([...host.querySelectorAll('button')].some((button) => button.textContent === 'Grid')).toBe(false);
  });

  it('edits one cell, sending only that field with the record’s version', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(json(gridSignIn()))
      .mockResolvedValueOnce(json({ status: 'ok', records: rows }))
      .mockResolvedValueOnce(json({ status: 'ok', records: rows }))
      .mockResolvedValueOnce(json({ status: 'ok', modId: '105' }));
    await signInToGrid();
    await click('Grid');

    const score = cellInput('Score — row 1');
    expect(score.value).toBe('0');
    await act(async () => { type(score, '42'); press(score, 'Enter'); });

    const payload = JSON.parse(String(vi.mocked(fetch).mock.calls.at(-1)![1]!.body)) as Record<string, unknown>;
    // One field, one record, one version: no values bag, no neighbouring cells.
    expect(payload).toEqual({ action: 'editCell', recordId: '1', modId: '100', fieldId: 'score', value: '42' });
    expect(payload).not.toHaveProperty('values');
    expect(host.textContent).toContain('Saved.');
    expect(cellInput('Score — row 1').value).toBe('42');
  });

  it('keeps a cell at the list limit read-only', async () => {
    const clipped = [{ ...rows[0]!, values: { ...rows[0]!.values, FirstName: 'x'.repeat(1024) } }];
    vi.mocked(fetch)
      .mockResolvedValueOnce(json(gridSignIn()))
      .mockResolvedValueOnce(json({ status: 'ok', records: clipped }))
      .mockResolvedValueOnce(json({ status: 'ok', records: clipped }));
    await signInToGrid();
    await click('Grid');
    expect(gridRows()[0]?.children[1]?.querySelector('input')).toBeNull();
    expect(gridRows()[0]?.children[1]?.getAttribute('title')).toContain('full value');
  });

  it('cancels a draft on Escape without writing anything', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(json(gridSignIn()))
      .mockResolvedValueOnce(json({ status: 'ok', records: rows }))
      .mockResolvedValueOnce(json({ status: 'ok', records: rows }));
    await signInToGrid();
    await click('Grid');

    const score = cellInput('Score — row 1');
    await act(async () => { type(score, '7'); press(score, 'Escape'); });

    expect(cellInput('Score — row 1').value).toBe('0');
    // Sign-in and two reads; the Escape wrote nothing.
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(3);
    expect(JSON.parse(String(vi.mocked(fetch).mock.calls.at(-1)![1]!.body))).toEqual({ action: 'list' });
  });

  it('keeps the draft and says how to reload when the version is stale', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(json(gridSignIn()))
      .mockResolvedValueOnce(json({ status: 'ok', records: rows }))
      .mockResolvedValueOnce(json({ status: 'ok', records: rows }))
      .mockResolvedValueOnce(json({ status: 'conflict' }, 409));
    await signInToGrid();
    await click('Grid');

    await act(async () => { type(cellInput('Score — row 1'), '42'); press(cellInput('Score — row 1'), 'Enter'); });

    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Reload');
    // The typing is still there: only the version behind it went stale.
    expect(cellInput('Score — row 1').value).toBe('42');
    expect(host.textContent).not.toContain('Saved.');
  });

  it('reloads under the draft so the next save carries the new version', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(json(gridSignIn()))
      .mockResolvedValueOnce(json({ status: 'ok', records: rows }))
      .mockResolvedValueOnce(json({ status: 'ok', records: rows }))
      .mockResolvedValueOnce(json({ status: 'conflict' }, 409))
      .mockResolvedValueOnce(json({ status: 'ok', records: rows.map((row) => row.recordId === '1' ? { ...row, modId: '106', values: { ...row.values, Score: '5' } } : row) }))
      .mockResolvedValueOnce(json({ status: 'ok', modId: '107' }));
    await signInToGrid();
    await click('Grid');

    await act(async () => { type(cellInput('Score — row 1'), '42'); press(cellInput('Score — row 1'), 'Enter'); });
    await click('Reload');

    // The draft survived the reload; underneath it the record now carries the other version.
    expect(cellInput('Score — row 1').value).toBe('42');
    await act(async () => { press(cellInput('Score — row 1'), 'Enter'); });
    const payload = JSON.parse(String(vi.mocked(fetch).mock.calls.at(-1)![1]!.body)) as Record<string, unknown>;
    expect(payload).toMatchObject({ action: 'editCell', recordId: '1', modId: '106', value: '42' });
    expect(host.textContent).toContain('Saved.');
  });

  it('sorts a number column by value and keeps equal rows in the read order', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(json(gridSignIn()))
      .mockResolvedValueOnce(json({ status: 'ok', records: rows }))
      .mockResolvedValueOnce(json({ status: 'ok', records: rows }));
    await signInToGrid();
    await click('Grid');

    await clickHeader('Score');
    // Ascending: the lowest score first, ties in the order the read handed them over.
    expect(gridRows().slice(0, 3).map((row) => row.children[0]!.textContent)).toEqual(['1', '12', '23']);
    expect(host.querySelector('th[aria-sort="ascending"]')).not.toBeNull();

    await clickHeader('Score');
    // Descending: 10 leads, not 9 - the column is a number, not a text of digits - and its
    // three tied rows are still in the read's order.
    expect(gridRows().slice(0, 3).map((row) => cellText(row, 2))).toEqual(['10', '10', '10']);
    expect(gridRows().slice(0, 3).map((row) => row.children[0]!.textContent)).toEqual(['4', '15', '26']);
    expect(host.querySelector('th[aria-sort="descending"]')).not.toBeNull();
  });

  it('filters the whole read, so a row past the first page is found', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(json(gridSignIn()))
      .mockResolvedValueOnce(json({ status: 'ok', records: rows }))
      .mockResolvedValueOnce(json({ status: 'ok', records: rows }));
    await signInToGrid();
    await click('Grid');

    expect(gridRows()).toHaveLength(25);
    expect(host.textContent).toContain('Page 1 of 2');
    expect(gridRows().some((row) => row.textContent?.includes('Zoe Faro'))).toBe(false);

    await click('Next');
    expect(host.textContent).toContain('Page 2 of 2');
    expect(gridRows()).toHaveLength(5);
    expect(host.textContent).toContain('Zoe Faro');

    await click('Previous');
    const filter = [...host.querySelectorAll('label')]
      .find((label) => label.textContent?.includes('Filter rows'))!.querySelector('input')!;
    await act(async () => { type(filter, 'zoe'); });

    // The filter ran over all thirty rows before the page was cut, so she is on page 1 now.
    expect(gridRows()).toHaveLength(1);
    expect(host.textContent).toContain('Zoe Faro');
    expect(host.textContent).toContain('1 record');
    expect(host.textContent).toContain('Page 1 of 1');
  });

  it('says what the read does not hold before anything can read as every record', async () => {
    // A fresh Response per read: a body can only be consumed once.
    const capped = () => json({ status: 'ok', records: rows.slice(0, 25), truncated: true, foundCount: 120 });
    vi.mocked(fetch)
      .mockResolvedValueOnce(json(gridSignIn()))
      .mockResolvedValueOnce(capped())
      .mockResolvedValueOnce(capped());
    await signInToGrid();
    await click('Grid');

    const text = host.textContent ?? '';
    expect(text).toContain('holds the newest 25 of 120 records');
    expect(text).toContain('25 records');
    // The gap is stated above the grid, before the rows it does hold.
    expect(text.indexOf('holds the newest')).toBeLessThan(text.indexOf('Contact 01'));
  });

  it('shows a calculated column as text and keeps a view-only account out of every cell', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(json(gridSignIn()))
      .mockResolvedValueOnce(json({ status: 'ok', records: rows }))
      .mockResolvedValueOnce(json({ status: 'ok', records: rows }));
    await signInToGrid();
    await click('Grid');

    // Display Name is a column with no input behind it: the calculation shows and stays text.
    expect(host.querySelector('input[aria-label^="Display Name"]')).toBeNull();
    expect(host.querySelector('td[data-readonly]')?.textContent).toBe('CONTACT 01');
    expect(host.querySelectorAll('.fmweb-staff-grid input')).toHaveLength(50);
  });

  it('shows a view-only account a grid it can read and not change', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(json(gridSignIn(false)))
      .mockResolvedValueOnce(json({ status: 'ok', records: rows }))
      .mockResolvedValueOnce(json({ status: 'ok', records: rows }));
    await signInToGrid();
    await click('Grid');

    expect(host.querySelectorAll('.fmweb-staff-grid input')).toHaveLength(0);
    expect(host.textContent).toContain('read the grid but not change it');
    expect(host.textContent).toContain('Zoe Faro');
  });
});

describe('the opted-in staff dashboard', () => {
  const contacts = contactsStaffGridExample();
  const rows = contactsStaffGridRecords();
  const dashFields: StaffField[] = contacts.definition.fields.map((field) => ({
    id: field.id, fmFieldName: field.fmFieldName, label: field.label, kind: field.kind,
    required: field.required, maxLength: field.maxLength, options: field.options ?? []
  }));
  const dashConfig = {
    sumFieldId: 'score', groupFieldId: 'status', filterFieldId: 'status',
    sumLabel: 'Score', groupLabel: 'Status', filterLabel: 'Status', filterMaxLength: 40
  };
  const summary = {
    matched: 30,
    total: 150,
    missingAmounts: 2,
    invalidAmounts: 1,
    groups: [
      { key: 'Active', label: 'Active', count: 12, total: 80 },
      { key: null, label: 'Unspecified (blank)', count: 10, total: 40 },
      { key: 'Unspecified', label: 'Unspecified', count: 8, total: 30 }
    ]
  };

  async function signInToDashboard(): Promise<void> {
    mount();
    const password = host.querySelector<HTMLInputElement>('input[type="password"]')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(password, 'pw');
    password.dispatchEvent(new Event('input', { bubbles: true }));
    await submitForm();
  }

  it('opens the dashboard with a bar chart and a table carrying the same figures', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(json({ status: 'ok', fields: dashFields, dashboard: dashConfig, canEdit: true }))
      .mockResolvedValueOnce(json({ status: 'ok', records: rows }))
      .mockResolvedValueOnce(json({ status: 'ok', summary }))
      .mockResolvedValueOnce(json({ status: 'ok', summary: { ...summary, matched: 12, total: 80, groups: [summary.groups[0]] } }));
    await signInToDashboard();

    expect(host.querySelector('.fmweb-staff-dashboard')).toBeNull();
    await click('Dashboard');

    const panel = host.querySelector('.fmweb-staff-dashboard')!;
    expect(panel).not.toBeNull();
    expect(panel.textContent).toContain('30');
    expect(panel.textContent).toContain('150');
    expect(panel.textContent).toMatch(/2 .*blank|2 .*missing/i);
    expect(panel.textContent).toMatch(/1 .*not a finite number|1 .*invalid/i);
    const rowsShown = [...panel.querySelectorAll('table tbody tr')];
    expect(rowsShown).toHaveLength(3);
    expect(rowsShown[1]!.textContent).toContain('Unspecified (blank)');
    expect(rowsShown[1]!.textContent).toContain('40');
    expect(rowsShown[2]!.textContent).toContain('Unspecified');
    expect(rowsShown[2]!.textContent).toContain('30');
    const bars = [...panel.querySelectorAll<HTMLElement>('[data-bar]')];
    // Bar length follows the group's record count (12, 10 and 8 out of the largest group, 12).
    expect(bars.map((bar) => bar.style.width)).toEqual(['100%', '83.3333%', '66.6667%']);

    const filter = panel.querySelector<HTMLInputElement>('input[name="dashboard-filter"]')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(filter, 'Active');
    filter.dispatchEvent(new Event('input', { bubbles: true }));
    await act(async () => {
      panel.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    const call = vi.mocked(fetch).mock.calls.at(-1)!;
    expect(JSON.parse(String((call[1] as RequestInit).body))).toEqual({ action: 'dashboard', filter: 'Active' });
    expect(host.querySelector('.fmweb-staff-dashboard')!.textContent).toContain('12');
  });

  it('offers no dashboard button when the form never opted in', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(json({ status: 'ok', fields, canEdit: true }))
      .mockResolvedValueOnce(json({ status: 'ok', records: [record] }));
    mount();
    await submitForm();
    expect([...host.querySelectorAll('button')].some((button) => button.textContent === 'Dashboard')).toBe(false);
  });

  it('says unavailable instead of showing partial figures when the read is incomplete', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(json({ status: 'ok', fields: dashFields, dashboard: dashConfig, canEdit: true }))
      .mockResolvedValueOnce(json({ status: 'ok', records: rows }))
      .mockResolvedValueOnce(json({ status: 'unavailable', foundCount: 12000 }));
    await signInToDashboard();
    await click('Dashboard');
    const panel = host.querySelector('.fmweb-staff-dashboard')!;
    expect(panel.textContent).toMatch(/unavailable|complete/i);
    expect(panel.querySelector('table')).toBeNull();
  });
});

describe('the opted-in staff timeline', () => {
  const rows = [
    { recordId: '1', modId: '2', values: { ' Full Name ': 'Long project', Starts: '2026-11-20', Ends: '2026-12-05' } },
    { recordId: '2', modId: '3', values: { ' Full Name ': 'Workshop', Starts: '2026-12-03', Ends: '2026-12-04' } }
  ];
  const timelineConfig = {
    labelFieldId: 'name', startFieldId: 'starts', endFieldId: 'ends',
    labelLabel: 'Your name', startLabel: 'Starts', endLabel: 'Ends'
  };
  const timelineResult = {
    scale: 'month' as const,
    range: { start: '2026-12-01', end: '2026-12-31', days: 31 },
    skipped: 1,
    outsideRange: 1,
    items: [
      { recordId: '1', label: 'Long project', start: '2026-11-20', end: '2026-12-05', inRange: true, leftPercent: 0, widthPercent: (5 / 31) * 100, clippedStart: true, clippedEnd: false },
      { recordId: '2', label: 'Workshop', start: '2026-12-03', end: '2026-12-04', inRange: true, leftPercent: (2 / 31) * 100, widthPercent: (2 / 31) * 100, clippedStart: false, clippedEnd: false },
      { recordId: '3', label: 'Later', start: '2027-01-10', end: '2027-01-12', inRange: false, leftPercent: 0, widthPercent: 0, clippedStart: false, clippedEnd: false }
    ]
  };

  async function signInToTimeline(): Promise<void> {
    mount();
    const password = host.querySelector<HTMLInputElement>('input[type="password"]')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(password, 'pw');
    password.dispatchEvent(new Event('input', { bubbles: true }));
    await submitForm();
  }

  it('opens a phone-scrollable timeline with clipped bars, full-date labels and a chronological list, and navigates ranges', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(json({ status: 'ok', fields, timeline: timelineConfig, canEdit: true }))
      .mockResolvedValueOnce(json({ status: 'ok', records: rows }))
      .mockResolvedValueOnce(json({ status: 'ok', timeline: timelineResult }))
      .mockResolvedValueOnce(json({ status: 'ok', timeline: { ...timelineResult, scale: 'week', range: { start: '2026-11-30', end: '2026-12-06', days: 7 } } }))
      .mockResolvedValueOnce(json({ status: 'ok', timeline: { ...timelineResult, range: { start: '2026-12-07', end: '2026-12-13', days: 7 } } }));
    await signInToTimeline();

    expect(host.querySelector('.fmweb-staff-timeline')).toBeNull();
    await click('Timeline');

    const panel = host.querySelector('.fmweb-staff-timeline')!;
    expect(panel).not.toBeNull();
    const region = panel.querySelector('[role="region"][aria-label="Timeline chart"]')!;
    expect(region.getAttribute('tabindex')).toBe('0');
    expect(region.textContent).toContain('2026-12-01');
    expect(region.textContent).toContain('2026-12-31');
    const bars = [...panel.querySelectorAll<HTMLElement>('[data-timeline-bar]')];
    expect(bars).toHaveLength(2);
    expect(bars[0]!.getAttribute('aria-label')).toContain('2026-11-20');
    expect(bars[0]!.getAttribute('aria-label')).toContain('2026-12-05');
    expect(bars[0]!.style.left).toBe('0%');
    expect(Number.parseFloat(bars[0]!.style.width)).toBeCloseTo((5 / 31) * 100, 3);
    expect(panel.textContent).toMatch(/1 .*skipped|1 .*invalid/i);
    expect(panel.textContent).toMatch(/1 .*outside/i);
    // Chronological list shows full dates and opens the existing record detail.
    const listRows = [...panel.querySelectorAll('table tbody tr')];
    expect(listRows).toHaveLength(2);
    expect(listRows[0]!.textContent).toContain('Long project');
    expect(listRows[0]!.textContent).toContain('2026-11-20');

    // Switching to Week and moving to the next range send the matching anchorDay and scale.
    await click('Week');
    let sent = JSON.parse(String((vi.mocked(fetch).mock.calls.at(-1)![1] as RequestInit).body));
    expect(sent).toEqual({ action: 'timeline', anchorDay: '2026-12-01', scale: 'week' });

    await click('Next range');
    sent = JSON.parse(String((vi.mocked(fetch).mock.calls.at(-1)![1] as RequestInit).body));
    expect(sent).toEqual({ action: 'timeline', anchorDay: '2026-12-07', scale: 'week' });
  });

  it('shows an explicit unavailable state when the timeline read is incomplete', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(json({ status: 'ok', fields, timeline: timelineConfig, canEdit: true }))
      .mockResolvedValueOnce(json({ status: 'ok', records: rows }))
      .mockResolvedValueOnce(json({ status: 'unavailable', foundCount: 12000 }));
    await signInToTimeline();
    await click('Timeline');
    const panel = host.querySelector('.fmweb-staff-timeline')!;
    expect(panel.textContent).toMatch(/unavailable|complete/i);
    expect(panel.querySelector('[data-timeline-bar]')).toBeNull();
  });
});

describe('the opted-in staff calendar', () => {
  const calendarFields: StaffField[] = [
    ...fields,
    { id: 'starts', fmFieldName: 'Starts', label: 'Starts', kind: 'date', required: false, maxLength: 10, options: [] },
    { id: 'ends', fmFieldName: 'Ends', label: 'Ends', kind: 'date', required: false, maxLength: 10, options: [] }
  ];
  const calendarConfig = {
    labelFieldId: 'name',
    startFieldId: 'starts',
    endFieldId: 'ends',
    labelLabel: 'Your name',
    startLabel: 'Starts',
    endLabel: 'Ends'
  };
  const decemberCalendar = {
    month: { start: '2026-12-01', end: '2026-12-31', days: 31 },
    skipped: 1,
    outsideRange: 1,
    events: [
      { recordId: '1', label: 'One day', start: '2026-12-15', end: '2026-12-15', clippedStart: false, clippedEnd: false },
      { recordId: '2', label: 'Year end', start: '2026-12-30', end: '2027-01-02', clippedStart: false, clippedEnd: true }
    ]
  };
  const januaryCalendar = {
    month: { start: '2027-01-01', end: '2027-01-31', days: 31 },
    skipped: 1,
    outsideRange: 2,
    events: [
      { recordId: '2', label: 'Year end', start: '2026-12-30', end: '2027-01-02', clippedStart: true, clippedEnd: false }
    ]
  };
  const recordOne = { recordId: '1', modId: '5', values: { ' Full Name ': 'One day', Starts: '2026-12-15', Ends: '' } };
  const recordTwo = { recordId: '2', modId: '7', values: { ' Full Name ': 'Year end', Starts: '2026-12-30', Ends: '2027-01-02' } };

  async function signInToCalendar(): Promise<void> {
    mount();
    const password = host.querySelector<HTMLInputElement>('input[type="password"]')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(password, 'pw');
    password.dispatchEvent(new Event('input', { bubbles: true }));
    await submitForm();
  }
  function listRow(label: string): HTMLTableRowElement {
    const row = [...host.querySelectorAll<HTMLTableRowElement>('table[aria-label^="Calendar list"] tbody tr')]
      .find((candidate) => candidate.textContent?.includes(label));
    expect(row, `no calendar list row ${label}`).toBeTruthy();
    return row!;
  }
  async function clickRowButton(label: string, buttonText: string): Promise<void> {
    const button = [...listRow(label).querySelectorAll('button')].find((node) => node.textContent?.trim() === buttonText);
    expect(button, `no ${buttonText} button in ${label}`).toBeTruthy();
    await act(async () => { button!.click(); });
  }
  const sent = (index: number) => JSON.parse(String((vi.mocked(fetch).mock.calls[index]![1] as RequestInit).body));

  it('renders a month grid and a list that agree across December and January and navigates months', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(json({ status: 'ok', fields: calendarFields, calendar: calendarConfig, canEdit: true }))
      .mockResolvedValueOnce(json({ status: 'ok', records: [recordOne, recordTwo] }))
      .mockResolvedValueOnce(json({ status: 'ok', calendar: decemberCalendar }))
      .mockResolvedValueOnce(json({ status: 'ok', calendar: januaryCalendar }));
    await signInToCalendar();

    expect(host.querySelector('.fmweb-staff-calendar')).toBeNull();
    await click('Calendar');
    const panel = host.querySelector('.fmweb-staff-calendar')!;
    expect(panel).not.toBeNull();
    const region = panel.querySelector('[role="region"][aria-label="Calendar month"]')!;
    expect(region.getAttribute('tabindex')).toBe('0');
    expect(panel.textContent).toContain('2026-12-01');
    expect(panel.textContent).toContain('2026-12-31');
    const dayEvents = (day: string) => [...panel.querySelectorAll(`[data-calendar-day="${day}"] [data-calendar-event]`)]
      .map((node) => node.getAttribute('data-calendar-event'));
    expect(dayEvents('2026-12-15')).toEqual(['1']);
    expect(dayEvents('2026-12-30')).toEqual(['2']);
    expect(dayEvents('2026-12-31')).toEqual(['2']);
    expect(panel.querySelector('[data-calendar-day="2027-01-01"]')).toBeNull();
    const rows = [...panel.querySelectorAll('table[aria-label^="Calendar list"] tbody tr')];
    expect(rows).toHaveLength(2);
    expect(rows[1]!.textContent).toContain('Year end');
    expect(rows[1]!.textContent).toContain('2026-12-30');
    expect(rows[1]!.textContent).toContain('2027-01-02');
    expect(panel.textContent).toMatch(/1 .*skipped/i);
    expect(panel.textContent).toMatch(/1 .*outside/i);

    await click('Next month');
    expect(sent(3)).toEqual({ action: 'calendar', monthAnchor: '2027-01-01' });
    const january = host.querySelector('.fmweb-staff-calendar')!;
    expect(january.textContent).toContain('2027-01-01');
    expect(january.textContent).toContain('2027-01-31');
    expect([...january.querySelectorAll('[data-calendar-day="2027-01-01"] [data-calendar-event]')]
      .map((node) => node.getAttribute('data-calendar-event'))).toEqual(['2']);
    expect([...january.querySelectorAll('[data-calendar-day="2027-01-02"] [data-calendar-event]')]
      .map((node) => node.getAttribute('data-calendar-event'))).toEqual(['2']);
    expect(january.querySelector('[data-calendar-day="2026-12-30"]')).toBeNull();
    const januaryRows = [...january.querySelectorAll('table[aria-label^="Calendar list"] tbody tr')];
    expect(januaryRows).toHaveLength(1);
    expect(januaryRows[0]!.textContent).toContain('2026-12-30');
    expect(januaryRows[0]!.textContent).toContain('2027-01-02');
    expect(januaryRows[0]!.textContent).toMatch(/starts earlier/i);
  });

  it('shows an explicit unavailable state when the calendar read is incomplete', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(json({ status: 'ok', fields: calendarFields, calendar: calendarConfig, canEdit: true }))
      .mockResolvedValueOnce(json({ status: 'ok', records: [recordOne] }))
      .mockResolvedValueOnce(json({ status: 'unavailable', foundCount: 12000 }));
    await signInToCalendar();
    await click('Calendar');
    const panel = host.querySelector('.fmweb-staff-calendar')!;
    expect(panel.textContent).toMatch(/unavailable|complete/i);
    expect(panel.querySelector('[data-calendar-event]')).toBeNull();
    expect([...panel.querySelectorAll('button')].some((button) => button.textContent?.trim() === 'Move later')).toBe(false);
  });

  it('asks the server to move the event from the dates it shows, sends no field values, and reloads the same month', async () => {
    const shifted = {
      ...decemberCalendar,
      events: [
        { recordId: '1', label: 'One day', start: '2026-12-15', end: '2026-12-15', clippedStart: false, clippedEnd: false },
        { recordId: '2', label: 'Year end', start: '2026-12-31', end: '2027-01-03', clippedStart: false, clippedEnd: true }
      ]
    };
    vi.mocked(fetch)
      .mockResolvedValueOnce(json({ status: 'ok', fields: calendarFields, calendar: calendarConfig, canEdit: true }))
      .mockResolvedValueOnce(json({ status: 'ok', records: [recordOne, recordTwo] }))
      .mockResolvedValueOnce(json({ status: 'ok', calendar: decemberCalendar }))
      .mockResolvedValueOnce(json({ status: 'ok', modId: '8' }))
      .mockResolvedValueOnce(json({ status: 'ok', calendar: shifted }));
    await signInToCalendar();
    await click('Calendar');

    await clickRowButton('Year end', 'Move later');

    // The dates on screen travel, so the server can tell a colleague's change; nothing else does.
    expect(sent(3)).toEqual({ action: 'moveEvent', recordId: '2', start: '2026-12-30', end: '2027-01-02', days: 1 });
    expect(sent(4)).toEqual({ action: 'calendar', monthAnchor: '2026-12-01' });
    expect(host.textContent).toContain('Moved.');
    expect(listRow('Year end').textContent).toContain('2026-12-31');
    expect(listRow('Year end').textContent).toContain('2027-01-03');
  });

  it('keeps a one-day event single-day when moved', async () => {
    const shifted = {
      ...decemberCalendar,
      events: [
        { recordId: '1', label: 'One day', start: '2026-12-14', end: '2026-12-14', clippedStart: false, clippedEnd: false },
        decemberCalendar.events[1]
      ]
    };
    vi.mocked(fetch)
      .mockResolvedValueOnce(json({ status: 'ok', fields: calendarFields, calendar: calendarConfig, canEdit: true }))
      .mockResolvedValueOnce(json({ status: 'ok', records: [recordOne, recordTwo] }))
      .mockResolvedValueOnce(json({ status: 'ok', calendar: decemberCalendar }))
      .mockResolvedValueOnce(json({ status: 'ok', modId: '6' }))
      .mockResolvedValueOnce(json({ status: 'ok', calendar: shifted }));
    await signInToCalendar();
    await click('Calendar');

    await clickRowButton('One day', 'Move earlier');

    expect(sent(3)).toEqual({ action: 'moveEvent', recordId: '1', start: '2026-12-15', end: '2026-12-15', days: -1 });
    expect(listRow('One day').textContent).toContain('2026-12-14');
  });

  it('keeps the prior calendar visible with a usable error when a move conflicts or is refused, and hides move controls for view-only accounts', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(json({ status: 'ok', fields: calendarFields, calendar: calendarConfig, canEdit: true }))
      .mockResolvedValueOnce(json({ status: 'ok', records: [recordOne, recordTwo] }))
      .mockResolvedValueOnce(json({ status: 'ok', calendar: decemberCalendar }))
      .mockResolvedValueOnce(json({ status: 'conflict' }, 409));
    await signInToCalendar();
    await click('Calendar');

    await clickRowButton('Year end', 'Move later');
    expect(host.querySelector('[data-calendar-day="2026-12-30"] [data-calendar-event="2"]')).not.toBeNull();
    expect(host.querySelector('[role="alert"]')?.textContent).toMatch(/changed this record/i);

    // Unauthorized and invalid edits keep the same calendar and show their message.
    act(() => root.unmount());
    root = createRoot(host);
    vi.mocked(fetch)
      .mockResolvedValueOnce(json({ status: 'ok', fields: calendarFields, calendar: calendarConfig, canEdit: true }))
      .mockResolvedValueOnce(json({ status: 'ok', records: [recordOne, recordTwo] }))
      .mockResolvedValueOnce(json({ status: 'ok', calendar: decemberCalendar }))
      .mockResolvedValueOnce(json({ error: 'This account can read the records but not change them.' }, 403));
    await signInToCalendar();
    await click('Calendar');
    await clickRowButton('Year end', 'Move later');
    expect(host.querySelector('[data-calendar-day="2026-12-30"] [data-calendar-event="2"]')).not.toBeNull();
    expect(host.querySelector('[role="alert"]')?.textContent).toMatch(/not change them/i);

    act(() => root.unmount());
    root = createRoot(host);
    vi.mocked(fetch)
      .mockResolvedValueOnce(json({ status: 'ok', fields: calendarFields, calendar: calendarConfig, canEdit: true }))
      .mockResolvedValueOnce(json({ status: 'ok', records: [recordOne, recordTwo] }))
      .mockResolvedValueOnce(json({ status: 'ok', calendar: decemberCalendar }))
      .mockResolvedValueOnce(json({ status: 'invalid', errors: [{ message: 'Starts must be a valid date.' }] }, 422));
    await signInToCalendar();
    await click('Calendar');
    await clickRowButton('Year end', 'Move later');
    expect(host.querySelector('[data-calendar-day="2026-12-30"] [data-calendar-event="2"]')).not.toBeNull();
    expect(host.querySelector('[role="alert"]')?.textContent).toMatch(/Starts must be a valid date/i);

    // View-only account: calendar visible, no move buttons, explicit note.
    act(() => root.unmount());
    root = createRoot(host);
    vi.mocked(fetch)
      .mockResolvedValueOnce(json({ status: 'ok', fields: calendarFields, calendar: calendarConfig, canEdit: false }))
      .mockResolvedValueOnce(json({ status: 'ok', records: [recordOne, recordTwo] }))
      .mockResolvedValueOnce(json({ status: 'ok', calendar: decemberCalendar }));
    await signInToCalendar();
    await click('Calendar');
    const panel = host.querySelector('.fmweb-staff-calendar')!;
    expect(panel.querySelector('[data-calendar-event="2"]')).not.toBeNull();
    expect([...panel.querySelectorAll('button')].some((button) => button.textContent?.trim() === 'Move later')).toBe(false);
    expect(panel.textContent).toMatch(/can read the calendar but not move events/i);
  });

  it('disables month navigation and Open while a move is in flight', async () => {
    let resolveMove: ((response: Response) => void) | undefined;
    const pendingMove = new Promise<Response>((resolve) => { resolveMove = resolve; });
    vi.mocked(fetch)
      .mockResolvedValueOnce(json({ status: 'ok', fields: calendarFields, calendar: calendarConfig, canEdit: true }))
      .mockResolvedValueOnce(json({ status: 'ok', records: [recordOne, recordTwo] }))
      .mockResolvedValueOnce(json({ status: 'ok', calendar: decemberCalendar }))
      .mockReturnValueOnce(pendingMove)
      .mockResolvedValueOnce(json({ status: 'ok', calendar: decemberCalendar }));
    await signInToCalendar();
    await click('Calendar');
    const moveLater = [...listRow('Year end').querySelectorAll('button')]
      .find((button) => button.textContent?.trim() === 'Move later')!;
    act(() => { moveLater.click(); });
    const panel = host.querySelector('.fmweb-staff-calendar')!;
    for (const label of ['Previous month', 'Next month', 'Open']) {
      const button = [...panel.querySelectorAll<HTMLButtonElement>('button')]
        .find((candidate) => candidate.textContent?.trim() === label)!;
      expect(button.disabled, label).toBe(true);
    }
    await act(async () => {
      resolveMove!(json({ status: 'ok', modId: '8' }));
      await pendingMove;
    });
    expect(sent(4)).toMatchObject({ action: 'calendar', monthAnchor: '2026-12-01' });
  });

  it('reports an unconfirmed move without claiming the event stayed put', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(json({ status: 'ok', fields: calendarFields, calendar: calendarConfig, canEdit: true }))
      .mockResolvedValueOnce(json({ status: 'ok', records: [recordOne, recordTwo] }))
      .mockResolvedValueOnce(json({ status: 'ok', calendar: decemberCalendar }))
      .mockResolvedValueOnce(json({ status: 'uncertain' }, 409));
    await signInToCalendar();
    await click('Calendar');

    await clickRowButton('Year end', 'Move later');

    expect(host.querySelector('[data-calendar-day="2026-12-30"] [data-calendar-event="2"]')).not.toBeNull();
    const alert = host.querySelector('[role="alert"]')?.textContent ?? '';
    expect(alert).toMatch(/could not be confirmed/i);
    expect(alert).toMatch(/reload the calendar/i);
    expect(alert).not.toMatch(/stays where it was/i);
  });

  it('opens on the month of the person looking at it, and can return there', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(json({ status: 'ok', fields: calendarFields, calendar: calendarConfig, canEdit: true }))
      .mockResolvedValueOnce(json({ status: 'ok', records: [recordOne] }))
      .mockResolvedValueOnce(json({ status: 'ok', calendar: decemberCalendar }))
      .mockResolvedValueOnce(json({ status: 'ok', calendar: decemberCalendar }))
      .mockResolvedValueOnce(json({ status: 'ok', calendar: decemberCalendar }));
    const now = new Date();
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    await signInToCalendar();
    await click('Calendar');
    expect(sent(2)).toEqual({ action: 'calendar', monthAnchor: today });
    await click('Reload');
    expect(sent(3)).toEqual({ action: 'calendar', monthAnchor: '2026-12-01' });
    await click('This month');
    expect(sent(4)).toEqual({ action: 'calendar', monthAnchor: today });
  });

  it('ignores a calendar answer that arrives after the person went to another screen', async () => {
    let answer: ((response: Response) => void) | undefined;
    const late = new Promise<Response>((resolve) => { answer = resolve; });
    vi.mocked(fetch)
      .mockResolvedValueOnce(json({ status: 'ok', fields: calendarFields, calendar: calendarConfig, canEdit: true }))
      .mockResolvedValueOnce(json({ status: 'ok', records: [recordOne] }))
      .mockReturnValueOnce(late)
      .mockResolvedValueOnce(json({ status: 'ok', records: [recordOne] }));
    await signInToCalendar();
    await click('Calendar');
    expect(host.querySelector('.fmweb-staff-calendar')).not.toBeNull();
    await click('List');
    expect(host.querySelector('.fmweb-staff-calendar')).toBeNull();
    await act(async () => { answer!(json({ status: 'ok', calendar: decemberCalendar })); await late; });
    expect(host.querySelector('.fmweb-staff-calendar')).toBeNull();
    expect(host.textContent).toContain('One day');
  });

  it('keeps an open record when an earlier calendar request fails on the network', async () => {
    let fail: ((error: Error) => void) | undefined;
    const lost = new Promise<Response>((_, reject) => { fail = reject; });
    vi.mocked(fetch)
      .mockResolvedValueOnce(json({ status: 'ok', fields: calendarFields, calendar: calendarConfig, canEdit: true }))
      .mockResolvedValueOnce(json({ status: 'ok', records: [recordOne] }))
      .mockReturnValueOnce(lost)
      .mockResolvedValueOnce(json({ status: 'ok', records: [recordOne] }))
      .mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await signInToCalendar();
    await click('Calendar');
    await click('List');
    await act(async () => { fail!(new TypeError('Failed to fetch')); await lost.catch(() => undefined); });
    expect(host.textContent).toContain('One day');
    expect(host.textContent).not.toContain('Staff sign-in is required.');
    // On its own screen a lost request is an error there, not a sign-out.
    await click('Calendar');
    expect(host.querySelector('.fmweb-staff-calendar')).not.toBeNull();
    expect(host.textContent).toContain('The calendar is not available right now.');
  });

  it.each([
    ['Dashboard', { dashboard: { sumFieldId: 'a', groupFieldId: 'b', sumLabel: 'Amount', groupLabel: 'Status' } }, 'The dashboard is not available right now.'],
    ['Timeline', { timeline: { labelFieldId: 'name', startFieldId: 'starts', endFieldId: 'ends', labelLabel: 'Name', startLabel: 'Starts', endLabel: 'Ends' } }, 'The timeline is not available right now.']
  ])('shows a lost %s request on its own screen instead of the sign-in', async (label, config, message) => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(json({ status: 'ok', fields: calendarFields, ...config, canEdit: true }))
      .mockResolvedValueOnce(json({ status: 'ok', records: [recordOne] }))
      .mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await signInToCalendar();
    await click(label);
    expect(host.textContent).toContain(message);
    expect(host.textContent).not.toContain('Staff sign-in is required.');
  });

  it('shows an empty month with no event at all, and says no dated record overlaps it', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(json({ status: 'ok', fields: calendarFields, calendar: calendarConfig, canEdit: true }))
      .mockResolvedValueOnce(json({ status: 'ok', records: [recordOne] }))
      .mockResolvedValueOnce(json({ status: 'ok', calendar: { month: { start: '2026-12-01', end: '2026-12-31', days: 31 }, skipped: 0, outsideRange: 0, events: [] } }));
    await signInToCalendar();
    await click('Calendar');
    const panel = host.querySelector('.fmweb-staff-calendar')!;
    expect(panel).not.toBeNull();
    expect(panel.querySelector('[data-calendar-event]')).toBeNull();
    expect(panel.textContent).toMatch(/No dated records overlap/i);
    // The month grid is still there, with its days, so the reader can navigate.
    expect(panel.querySelector('[data-calendar-day="2026-12-15"]')).not.toBeNull();
    expect(panel.querySelector('[role="alert"]')).toBeNull();
  });

  it('keeps a title that carries HTML as text, and never as markup', async () => {
    const hostile = '<img src=x onerror="alert(1)">';
    vi.mocked(fetch)
      .mockResolvedValueOnce(json({ status: 'ok', fields: calendarFields, calendar: calendarConfig, canEdit: true }))
      .mockResolvedValueOnce(json({ status: 'ok', records: [recordOne] }))
      .mockResolvedValueOnce(json({ status: 'ok', calendar: {
        ...decemberCalendar,
        events: [{ recordId: '9', label: hostile, start: '2026-12-15', end: '2026-12-15', clippedStart: false, clippedEnd: false }]
      } }));
    await signInToCalendar();
    await click('Calendar');
    const panel = host.querySelector('.fmweb-staff-calendar')!;
    const button = panel.querySelector<HTMLButtonElement>('[data-calendar-event="9"]')!;
    expect(button).not.toBeNull();
    // The title is shown as the text it is: no element is made out of it.
    expect(button.textContent).toBe(hostile);
    expect(panel.querySelector('img')).toBeNull();
    expect(panel.innerHTML).not.toContain('<img');
    // The name a screen reader reads is the title and the days, not the markup.
    expect(button.getAttribute('aria-label')).toBe(hostile + ': 2026-12-15 to 2026-12-15');
  });

  it('gives every calendar control a name a screen reader can read, and takes the keyboard', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(json({ status: 'ok', fields: calendarFields, calendar: calendarConfig, canEdit: true }))
      .mockResolvedValueOnce(json({ status: 'ok', records: [recordOne, recordTwo] }))
      .mockResolvedValueOnce(json({ status: 'ok', calendar: decemberCalendar }))
      .mockResolvedValueOnce(json({ status: 'ok', record: recordOne }));
    await signInToCalendar();
    await click('Calendar');
    const panel = host.querySelector('.fmweb-staff-calendar')!;
    // Every control carries a name: no button is nameless.
    for (const node of panel.querySelectorAll('button')) {
      const name = (node.getAttribute('aria-label') ?? node.textContent ?? '').trim();
      expect(name.length, node.outerHTML.slice(0, 120)).toBeGreaterThan(0);
    }
    // The grid is a named region a keyboard can reach.
    const region = panel.querySelector('[role="region"][aria-label="Calendar month"]')!;
    expect(region.getAttribute('tabindex')).toBe('0');
    expect(panel.querySelector('table[aria-label^="Month calendar"]')).not.toBeNull();
    // The event is a real button: it takes the focus and the keyboard opens it.
    const event = panel.querySelector<HTMLButtonElement>('[data-calendar-event="1"]')!;
    expect(event.tagName).toBe('BUTTON');
    expect(event.disabled).toBe(false);
    event.focus();
    expect(document.activeElement).toBe(event);
    await act(async () => { event.click(); });
    expect(sent(3)).toEqual({ action: 'get', recordId: '1' });
    // The move controls say which event they move.
    const move = panel.querySelector<HTMLButtonElement>('button[aria-label^="Move"]')!;
    expect(move.getAttribute('aria-label')).toMatch(/one day (earlier|later)/i);
  });

  it('renders a month that holds very many events, and keeps them all', async () => {
    const many = Array.from({ length: 400 }, (_, index) => ({
      recordId: String(index + 1),
      label: 'Event ' + index,
      start: '2026-12-01',
      end: '2026-12-01',
      clippedStart: false,
      clippedEnd: false
    }));
    vi.mocked(fetch)
      .mockResolvedValueOnce(json({ status: 'ok', fields: calendarFields, calendar: calendarConfig, canEdit: true }))
      .mockResolvedValueOnce(json({ status: 'ok', records: [recordOne] }))
      .mockResolvedValueOnce(json({ status: 'ok', calendar: { ...decemberCalendar, events: many } }));
    await signInToCalendar();
    await click('Calendar');
    const panel = host.querySelector('.fmweb-staff-calendar')!;
    expect(panel.querySelectorAll('[data-calendar-event]')).toHaveLength(400);
    expect([...panel.querySelectorAll('table[aria-label^="Calendar list"] tbody tr')]).toHaveLength(400);
  });
});


describe('the sign-in by code', () => {
  const codeField = (): HTMLInputElement => host.querySelector<HTMLInputElement>('input[autocomplete="one-time-code"]')!;
  const emailField = (): HTMLInputElement => host.querySelector<HTMLInputElement>('input[type="email"]')!;
  const fill = (input: HTMLInputElement, value: string): void => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const mountWithEmailSignIn = (): void => {
    act(() => {
      root.render(React.createElement(StaffApp, {
        intakeId: 'event-registration', title: 'Event Registration', emailSignIn: true
      }));
    });
  };
  const buttonText = (text: string): boolean =>
    [...host.querySelectorAll('button')].some((button) => button.textContent?.trim() === text);

  it('keeps the code field after a wrong code, so the code can be corrected and tried again', async () => {
    const fetchMock = vi.mocked(fetch)
      .mockResolvedValueOnce(json({ message: 'If that address belongs to a staff account, a sign-in code is on its way.' }, 202))
      .mockResolvedValueOnce(json({ error: 'That sign-in code is not accepted.' }, 401))
      .mockResolvedValueOnce(json({ status: 'ok', fields, canEdit: true }))
      .mockResolvedValueOnce(json({ status: 'ok', records: [] }));
    mountWithEmailSignIn();
    // The address the person types.
    await act(async () => { fill(emailField(), 'alice@example.com'); });
    await click('Send me a code');
    // The code field is on the screen.
    expect(codeField()).toBeTruthy();

    // A wrong code: the field stays, with the address and the error.
    await act(async () => { fill(codeField(), '00000000'); });
    await click('Sign in with the code');
    expect(host.textContent).toContain('That sign-in code is not accepted.');
    expect(codeField()).toBeTruthy();
    expect(emailField().value).toBe('alice@example.com');
    // And a new code is one button away.
    expect(buttonText('Send a new code')).toBe(true);

    // The right code: the sign-in goes through.
    await act(async () => { fill(codeField(), '12345678'); });
    await click('Sign in with the code');
    expect(host.querySelector('input[type="password"]')).toBeNull();
    // One mail was enough: the code was asked for once.
    const asked = fetchMock.mock.calls
      .map((call) => JSON.parse(String(call[1]!.body)) as Record<string, unknown>)
      .filter((body) => body.action === 'requestCode');
    expect(asked).toEqual([{ action: 'requestCode', email: 'alice@example.com' }]);
  });

  it('keeps the code field while the request runs and when the server cannot be reached', async () => {
    const fetchMock = vi.mocked(fetch)
      .mockResolvedValueOnce(json({ message: 'If that address belongs to a staff account, a sign-in code is on its way.' }, 202))
      .mockRejectedValueOnce(new TypeError('Failed to fetch'));
    mountWithEmailSignIn();
    await act(async () => { fill(emailField(), 'alice@example.com'); });
    await click('Send me a code');
    await act(async () => { fill(codeField(), '12345678'); });

    // While the request runs, the field and the address stay on the screen.
    fetchMock.mockImplementationOnce(() => new Promise(() => undefined));
    await click('Sign in with the code');
    expect(codeField()).toBeTruthy();
    expect(emailField().value).toBe('alice@example.com');

    // And they stay when the request never reached the server.
    fetchMock.mockImplementationOnce(() => Promise.reject(new TypeError('Failed to fetch')));
    await click('Sign in with the code');
    expect(host.textContent).toContain('The sign-in code could not be checked. Try again.');
    expect(codeField()).toBeTruthy();
    expect(emailField().value).toBe('alice@example.com');
    expect(buttonText('Send a new code')).toBe(true);
  });

  it('says when the code cannot be used any more, and offers a new one', async () => {
    const fetchMock = vi.mocked(fetch)
      .mockResolvedValueOnce(json({ message: 'If that address belongs to a staff account, a sign-in code is on its way.' }, 202));
    for (let attempt = 0; attempt < 5; attempt += 1) {
      fetchMock.mockResolvedValueOnce(json({ error: 'That sign-in code is not accepted.' }, 401));
    }
    mountWithEmailSignIn();
    await act(async () => { fill(emailField(), 'alice@example.com'); });
    await click('Send me a code');
    await act(async () => { fill(codeField(), '00000000'); });
    // The first four wrong tries: the screen does not know yet that the code is used up.
    for (let attempt = 0; attempt < 4; attempt += 1) {
      await click('Sign in with the code');
      expect(host.textContent).not.toContain('This code can no longer be used.');
    }
    // The fifth one: the code is dead, and the screen says so.
    await click('Sign in with the code');
    expect(host.textContent).toContain('This code can no longer be used.');
    expect(buttonText('Send a new code')).toBe(true);
    // The address is still there, so the new code goes to the same mailbox.
    expect(emailField().value).toBe('alice@example.com');
  });
});
