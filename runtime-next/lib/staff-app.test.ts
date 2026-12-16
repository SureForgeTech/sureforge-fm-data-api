// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StaffApp, type StaffField } from '../app/staff/[id]/staff-app';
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
      .mockResolvedValueOnce(json({ status: 'ok', fields }))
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

  it('saves an edit with the record version and reports success', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(json({ status: 'ok', fields }))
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

  it('marks a locked field read-only and unlocks it when the controlling answer changes', async () => {
    const lockedFields: StaffField[] = fields.map((field) =>
      field.id === 'name' ? { ...field, readOnly: { fieldId: 'session', equals: 'Morning' } } : field
    );
    const opened = { ...record, values: { ...record.values, Session: 'Morning' } };
    vi.mocked(fetch)
      .mockResolvedValueOnce(json({ status: 'ok', fields: lockedFields }))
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
    expect(labelled('Your name').querySelector('input')!.disabled).toBe(false);
    expect(labelled('Your name').textContent).not.toContain('(read-only)');
  });

  it('says when someone else changed the record, and never silently overwrites', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(json({ status: 'ok', fields }))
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
    vi.mocked(fetch).mockResolvedValueOnce(json({ status: 'ok', fields }))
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
      .mockResolvedValueOnce(json({ status: 'ok', fields }))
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
      .mockResolvedValueOnce(json({ status: 'ok', fields }))
      .mockResolvedValueOnce(json({ status: 'ok', records: [record] }));
    const again = host.querySelector<HTMLInputElement>('input[type="password"]')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(again, 'pw');
    again.dispatchEvent(new Event('input', { bubbles: true }));
    await submitForm();

    expect(host.textContent).not.toContain('This list stops');
  });

  it('says when sign-out never reached the server', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(json({ status: 'ok', fields }))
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
      .mockResolvedValueOnce(json({ status: 'ok', fields }))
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
      .mockResolvedValueOnce(json({ status: 'ok', fields }))
      .mockResolvedValueOnce(json({ status: 'ok', records: [record] }))
      .mockResolvedValueOnce(json({ status: 'ok', record }));
    mount();
    await submitForm();
    await click('Open');
    // The record's fields and the list's rows are on screen together.
    expect(host.querySelector('form')).not.toBeNull();
    expect(host.querySelectorAll('table tbody tr').length).toBeGreaterThan(0);
    expect(host.querySelector('form input, form textarea, form select')).not.toBeNull();
  });

  it('groups the board by a field and moves a card with the record version', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(json({ status: 'ok', fields }))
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
      .mockResolvedValueOnce(json({ status: 'ok', fields }))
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
      .mockResolvedValueOnce(json({ status: 'ok', fields }))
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
      .mockResolvedValueOnce(json({ status: 'ok', fields }))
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
      .mockResolvedValueOnce(json({ status: 'ok', fields }))
      .mockResolvedValueOnce(json({ status: 'ok', records: [record] }))
      .mockResolvedValueOnce(json({ status: 'uncertain' }, 409));
    mount();
    await submitForm();
    await click('Open');
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('The record could not be read');
  });

  it('does not move a card when the record cannot be read first', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(json({ status: 'ok', fields }))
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
    .mockResolvedValueOnce(json({ status: 'ok', fields: [choice] }))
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
    .mockResolvedValueOnce(json({ status: 'ok', fields: [choice] }))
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
    .mockResolvedValueOnce(json({ status: 'ok', fields: [choice] }))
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
    .mockResolvedValueOnce(json({ status: 'ok', fields: [choice, note] }))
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
