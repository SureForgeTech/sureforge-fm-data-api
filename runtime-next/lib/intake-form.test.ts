// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IntakeForm } from '../app/intake/[id]/intake-form';
import { appointmentRequestExample, intakeDefinitionSchema, intakeLayout, intakePageLayout, INTAKE_SCHEMA_VERSION, rsvpExample } from '@fmweb/shared';
import { eventRegistrationExample } from './registration-example';

let host: HTMLDivElement;let root: Root;
const accepted = () => Response.json({ status: 'accepted', receipt: 'sample-success' }, { status: 201 });
// The page check is a route of its own: the server's verdict on the page the visitor is leaving.
const pageAccepted = () => Response.json({ valid: true }, { status: 200 });
const isPageCheck = (url: unknown) => String(url).includes('/validate-page');
/** The calls that carry a submission, apart from the page checks between two pages. */
const submissions = () => vi.mocked(fetch).mock.calls.filter(([url]) => !isPageCheck(url));
const pageChecks = () => vi.mocked(fetch).mock.calls.filter(([url]) => isPageCheck(url));
beforeEach(() => {
  (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  sessionStorage.clear();
  host = document.createElement('div');document.body.appendChild(host);root = createRoot(host);
  vi.stubGlobal('fetch', vi.fn(async (url: unknown) => isPageCheck(url) ? pageAccepted() : accepted()));
});
afterEach(() => { act(() => root.unmount());host.remove();vi.unstubAllGlobals();vi.restoreAllMocks();vi.useRealTimers(); });
function mount(mode?: 'sample' | 'filemaker') { const example = eventRegistrationExample();act(() => root.render(React.createElement(IntakeForm, { ...example, mode }))); }
function pagedExample(extra?: (saved: Record<string, unknown>) => void) {
  const example = eventRegistrationExample();
  const saved = JSON.parse(JSON.stringify(example.definition)) as Record<string, unknown>;
  saved.schemaVersion = 3;
  saved.fields = (saved.fields as Array<Record<string, unknown>>).map((field, index) =>
    ({ ...field, pageId: index < 2 ? 'page-1' : 'page-2' }));
  saved.pages = [{ id: 'page-1', title: 'About you' }, { id: 'page-2', title: 'Your details' }];
  extra?.(saved);
  return { definition: saved as never, layout: example.layout };
}
function mountTwo(mode?: 'sample' | 'filemaker', extra?: (saved: Record<string, unknown>) => void) {
  const example = pagedExample(extra);
  act(() => root.render(React.createElement(IntakeForm, { ...example, mode })));
}
function click(label: string) {
  const button = Array.from(host.querySelectorAll('button')).find((candidate) => candidate.textContent === label);
  act(() => button!.click());
}
function change(name: string, value: string) {
  act(() => {
    const control = host.querySelector<HTMLInputElement | HTMLSelectElement>(`[aria-label="${name}"]`)!;
    if (control instanceof HTMLSelectElement) { control.value = value;control.dispatchEvent(new Event('change', { bubbles: true })); }
    else {
      const prototype = control instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(control, value);control.dispatchEvent(new Event('input', { bubbles: true }));
    }
  });
}
function fill() { change('Your name', '  Sample Attendee  ');change('Email address', 'sample@example.test');change('Workshop session', 'Morning'); }
async function submit() { await act(async () => { host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); }); }

describe('local synthetic starter input guidance', () => {
  it.each([
    { example: rsvpExample, label: 'How many guests are you bringing?', input: 'guests', invalid: '-1', corrected: '0',
      help: 'Enter a whole number from 0 to 99, or leave blank.', error: 'Enter a whole number of zero or more' },
    { example: appointmentRequestExample, label: 'Which day?', input: 'date', invalid: '2026-12-31', corrected: '2027-01-01',
      help: 'Choose today or a later date (UTC).', error: 'Choose today or a later date (UTC).' }
  ])('shows the limit and blocks invalid $input before sending a sample request', async ({ example, label, input, invalid, corrected, help, error }) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2027-01-01T00:01:00Z'));
    act(() => root.render(React.createElement(IntakeForm, { ...example(), mode: 'sample' })));
    expect(host.textContent).toContain('Private sample preview');
    change('Your name', 'Sample');
    change('Email address', 'sample@example.test');
    if (input === 'guests') act(() => host.querySelector<HTMLInputElement>('input[value="Yes"]')!.click());
    else change('What time of day?', 'Morning');

    const control = host.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!;
    expect(document.getElementById(control.getAttribute('aria-describedby')!)?.textContent).toContain(help);
    change(label, invalid);
    await submit();
    expect(fetch).not.toHaveBeenCalled();
    expect(control.getAttribute('aria-invalid')).toBe('true');
    expect(document.getElementById(control.getAttribute('aria-errormessage')!)?.textContent).toContain(error);

    change(label, corrected);
    await submit();
    expect(fetch).toHaveBeenCalledOnce();
    expect(JSON.parse(String(vi.mocked(fetch).mock.calls[0]![1]?.body)).values[input]).toBe(corrected);
  });
});

describe('registration form workflow', () => {
  it('renders the existing controls responsively, validates before network and focuses a usable error summary', async () => {
    mount();expect(host.textContent).toContain('Private sample preview');
    expect(host.textContent).toContain('Your organization');
    expect(host.querySelectorAll('.portal-header [role="note"]')).toHaveLength(1);
    expect(host.querySelector('.portal-description')?.textContent).toBe('Try a registration form with sample data.');
    expect(host.querySelector('.portal-header h1')?.textContent).toBe(eventRegistrationExample().definition.title);
    expect(host.querySelectorAll('input')).toHaveLength(2);expect(host.querySelector('select')).not.toBeNull();
    expect(host.querySelector('textarea')).not.toBeNull();
    const textarea = host.querySelector('textarea')!;
    expect(document.getElementById(textarea.getAttribute('aria-describedby')!)?.textContent).toContain('Use invented information in this sample.');expect(host.querySelector('[data-mode="runtime"]')).not.toBeNull();
    await submit();expect(fetch).not.toHaveBeenCalled();
    const name = host.querySelector('[aria-label="Your name"]')!;
    expect(name.getAttribute('aria-required')).toBe('true');
    expect(name.getAttribute('aria-invalid')).toBe('true');
    expect(document.getElementById(name.getAttribute('aria-errormessage')!)?.textContent).toBe('This field is required.');
    expect(document.activeElement).toBe(host.querySelector('[role="alert"]'));
    act(() => (host.querySelector('[role="alert"] button') as HTMLButtonElement).click());
    expect(document.activeElement).toBe(host.querySelector('[aria-label="Your name"]'));
    Object.defineProperty(window, 'innerWidth', { value: 375, configurable: true });
    act(() => window.dispatchEvent(new Event('resize')));
    expect((host.querySelector('[data-mode="runtime"]') as HTMLElement).style.width).toBe('327px');
  });
  it('posts only input ids and values, then reports a sample receipt and prevents further submissions', async () => {
    mount();fill();await submit();expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = vi.mocked(fetch).mock.calls[0];expect(url).toBe('/api/intake/event-registration');
    expect(init).toMatchObject({ method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' } });
    const body = JSON.parse(String(init?.body));
    expect(body).toEqual({ submissionId: expect.any(String), values: { name: '  Sample Attendee  ', email: 'sample@example.test', session: 'Morning' } });
    expect(host.querySelector('.portal-receipt')?.textContent).toContain('No FileMaker record was created');
    const heading = host.querySelector('.portal-receipt h2')!;
    expect(heading.textContent).toContain('Sample submission received');
    expect(document.activeElement).toBe(heading);
    expect(document.getElementById(heading.getAttribute('aria-describedby')!)?.textContent).toContain('sample-success');
    expect(host.querySelector('form')?.hidden).toBe(true);
    expect(host.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(true);
    await submit();expect(fetch).toHaveBeenCalledTimes(1);
  });
  it('lets visitors tab from a fresh sample receipt to its configured list without pulling focus back', async () => {
    const example = eventRegistrationExample();
    const render = () => root.render(React.createElement(React.StrictMode, null, React.createElement(IntakeForm, {
      ...example, sampleListHref: '/portal/event-registration'
    })));
    act(render);
    expect(document.activeElement).toBe(document.body);
    fill(); await submit();
    const heading = host.querySelector('.portal-receipt h2');
    const link = host.querySelector<HTMLAnchorElement>('.portal-receipt a')!;
    expect(document.activeElement).toBe(heading);
    expect(link.getAttribute('href')).toBe('/portal/event-registration');
    link.focus();
    act(render);
    expect(document.activeElement).toBe(link);
  });
  it('blocks two submit events synchronously while a request is in flight', async () => {
    let finish!: (response: Response) => void;
    vi.mocked(fetch).mockImplementation(() => new Promise<Response>((resolve) => { finish = resolve; }));
    mount();fill();await submit();await submit();expect(fetch).toHaveBeenCalledTimes(1);
    expect(host.querySelector('form')?.getAttribute('aria-busy')).toBe('true');
    expect(host.querySelector('fieldset')?.disabled).toBe(true);
    await act(async () => { finish(accepted()); });
    expect(host.textContent).toContain('sample-success');
  });
  it.each([
    () => Promise.reject(new Error('synthetic-secret-canary')),
    () => Promise.resolve(Response.json({ status: 'uncertain' }, { status: 409 })),
    () => Promise.resolve(Response.json({ status: 'pending' }, { status: 409 })),
    () => Promise.resolve(Response.json({ status: 'conflict' }, { status: 409 })),
    () => Promise.resolve(Response.json({ status: 'accepted', receipt: 'https://unsafe.test' }, { status: 201 })),
    () => Promise.resolve(new Response('not-json', { status: 502 })),
    () => Promise.resolve(Response.json(null, { status: 500 }))
  ])('keeps uncertain outcomes and drafts without automatic or repeated writes', async (response) => {
    vi.mocked(fetch).mockImplementation(response);mount();fill();await submit();
    expect(host.textContent).toContain('outcome is uncertain');expect(host.textContent).not.toContain('canary');
    expect(host.querySelector('.portal-receipt')).toBeNull();
    expect(host.querySelector<HTMLInputElement>('[aria-label="Your name"]')?.value).toBe('  Sample Attendee  ');
    await submit();expect(fetch).toHaveBeenCalledTimes(1);
  });
  it.each([
    [401, 'reopen the private preview'], [403, 'reopen the private preview'],
    [400, 'did not accept'], [404, 'did not accept'], [413, 'too large'], [415, 'did not accept']
  ])('keeps a definite pre-submission refusal editable (%i)', async (status, message) => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response('Request refused before a write', { status })).mockResolvedValueOnce(accepted());
    mount();fill();await submit();
    expect(host.textContent).toContain(message);expect(host.textContent).not.toContain('outcome is uncertain');
    expect(host.querySelector<HTMLInputElement>('[aria-label="Your name"]')?.value).toBe('  Sample Attendee  ');
    expect(host.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(false);
    await submit();expect(fetch).toHaveBeenCalledTimes(2);expect(host.textContent).toContain('sample-success');
  });
  it.each([
    [{ status: 'invalid' }, 422, 'Your submission was refused'], [{ status: 'rejected' }, 422, 'Your submission was refused'],
    [{ error: 'Too many requests' }, 429, 'Wait a moment and try again.'],
    [{ status: 'invalid', errors: [{ fieldId: 'name', code: 'value', message: 'Upload this file again before submitting.' }] },
      422, 'Upload this file again before submitting.'],
    [{ status: 'capacity' }, 503, 'reached its limit'],
    [{ status: 'unavailable' }, 503, 'This portal is temporarily unavailable. Try again later.']
  ])('keeps values editable after a definite refusal and preserves the identifier on retry', async (body, status, message) => {
    vi.mocked(fetch).mockResolvedValueOnce(Response.json(body, { status })).mockResolvedValueOnce(accepted());
    mount();fill();await submit();expect(host.textContent).toContain(message);
    expect(host.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(false);
    await submit();expect(host.textContent).toContain('sample-success');
    const ids = vi.mocked(fetch).mock.calls.map(([, init]) => JSON.parse(String(init?.body)).submissionId);
    expect(ids[1]).toBe(ids[0]);
  });
});


describe('live FileMaker registration browser behavior', () => {
  const storageKey = () => { const { definition } = eventRegistrationExample();return `fmweb.registration.v1.${definition.id}.${definition.layoutId}`; };
  function remount() { act(() => root.unmount());root = createRoot(host);mount('filemaker'); }
  it('clearly identifies actual writes and uses a real success confirmation instead of the sample success message', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ status:'accepted',receipt:'fm-real-123' },{status:201}));
    mount('filemaker');expect(host.querySelector('[role="note"]')?.textContent).toContain('creates a real record');
    expect(host.querySelector('button[type="submit"]')?.textContent).toBe('Register');fill();await submit();
    expect(document.activeElement).toBe(host.querySelector('.portal-receipt h2'));
    expect(host.querySelector('.portal-receipt')?.textContent).toContain('Submission saved to FileMaker.');
    expect(host.querySelector('.portal-receipt')?.textContent).not.toContain('No FileMaker record was created');
    expect(sessionStorage.getItem(storageKey())).not.toContain('Sample Attendee');
    expect(sessionStorage.getItem(storageKey())).not.toContain('sample@example.test');
    expect(JSON.parse(sessionStorage.getItem(storageKey())!)).toMatchObject({state:'accepted',receipt:'fm-real-123'});
  });
  it('restores accepted state after reload and requires an explicit new attendee action', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ status:'accepted',receipt:'fm-real-123' },{status:201}));
    mount('filemaker');fill();await submit();remount();
    expect(host.querySelector('.portal-receipt')?.textContent).toContain('fm-real-123');
    expect(document.activeElement).toBe(document.body);
    expect(host.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(true);await submit();expect(fetch).toHaveBeenCalledOnce();
    act(() => (Array.from(host.querySelectorAll('button')).find(button=>button.textContent==='Register another attendee')!).click());
    expect(sessionStorage.getItem(storageKey())).toBeNull();expect(host.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(false);
  });
  it('still says a file was not attached after a reload, and stores only flags', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ status:'accepted',receipt:'fm-real-123',filesFailed:true },{status:201}));
    mount('filemaker');fill();await submit();
    expect(host.textContent).toContain('An uploaded file could not be attached to the record.');
    expect(JSON.parse(sessionStorage.getItem(storageKey())!)).toEqual({ state:'accepted', id:expect.any(String), receipt:'fm-real-123', filesFailed:true });
    remount();
    expect(host.textContent).toContain('fm-real-123');
    expect(host.textContent).toContain('An uploaded file could not be attached to the record.');
  });
  it('keeps the follow-up timeout warning with a saved receipt across reload', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({
      status: 'accepted', receipt: 'fm-real-123', scriptOutcome: 'timed_out'
    }, { status: 201 }));
    mount('filemaker');
    fill();
    await submit();
    expect(host.textContent).toContain('fm-real-123');
    expect(host.textContent).toContain('may still be running on FileMaker Server');
    expect(host.textContent).toContain('Do not resubmit');
    remount();
    expect(host.textContent).toContain('fm-real-123');
    expect(host.textContent).toContain('may still be running on FileMaker Server');
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('preserves a pending safety marker before dispatch and locks uncertain attempts across reload', async () => {
    vi.mocked(fetch).mockImplementationOnce(async () => {
      expect(JSON.parse(sessionStorage.getItem(storageKey())!)).toMatchObject({state:'pending',id:expect.any(String)});
      throw new Error('synthetic-network-failure');
    });
    mount('filemaker');fill();await submit();expect(host.textContent).toContain('outcome is uncertain');remount();
    expect(host.textContent).toContain('outcome is uncertain');expect(host.textContent).not.toContain('loses duplicate protection');
    await submit();expect(fetch).toHaveBeenCalledOnce();
  });
  it('fails closed before a real request if session storage cannot preserve pending state', async () => {
    mount('filemaker');fill();vi.spyOn(Storage.prototype,'setItem').mockImplementationOnce(()=>{throw new Error('storage blocked');});
    await submit();expect(fetch).not.toHaveBeenCalled();expect(host.textContent).toContain('Enable session storage before submitting');
  });
  it('treats unreadable prior safety state as uncertain', async () => {
    sessionStorage.setItem(storageKey(),'{malformed');mount('filemaker');await submit();
    expect(fetch).not.toHaveBeenCalled();expect(host.textContent).toContain('could not be restored');expect(host.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(true);
  });
  it('clears a definite rejection and uses a new id only on the next explicit retry', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ status:'rejected' },{status:422})).mockResolvedValueOnce(Response.json({ status:'accepted',receipt:'fm-real-123' },{status:201}));
    mount('filemaker');fill();await submit();expect(sessionStorage.getItem(storageKey())).toBeNull();await submit();
    const ids = vi.mocked(fetch).mock.calls.map(([,init])=>JSON.parse(String(init?.body)).submissionId);expect(ids[1]).not.toBe(ids[0]);expect(fetch).toHaveBeenCalledTimes(2);
  });
});

describe('published intake forms', () => {
  function mountPublished(id = 'contact') {
    const example = eventRegistrationExample();
    const definition = { ...example.definition, id, successMessage: 'Thank you. We received your details.' };
    act(() => root.render(React.createElement(IntakeForm, { ...example, definition, mode: 'filemaker', published: true })));
  }

  it('shows a failed email notice without rendering preview text', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ status: 'accepted', receipt: 'fm-42', emailFailed: true,
      email: { subject: 'Preview subject', text: 'Preview message' } }, { status: 201 }));
    mountPublished();
    fill();
    await submit();
    expect(host.textContent).toContain('The confirmation email could not be sent.');
    expect(host.querySelector('[aria-label="The confirmation email"]')).toBeNull();
  });

  it('identifies the file field before the server reads the upload', async () => {
    const example = eventRegistrationExample();
    const definition = intakeDefinitionSchema.parse({ ...example.definition, fields: [...example.definition.fields,
      { id: 'cv', fmFieldName: 'CV', label: 'CV', kind: 'file' }] });
    const field = example.layout.objects.find((object) => object.type === 'field')!;
    const layout = { ...example.layout, objects: [...example.layout.objects, { ...field, id: crypto.randomUUID(), name: 'CV', fmFieldName: 'CV' }] };
    act(() => root.render(React.createElement(IntakeForm, { definition, layout, mode: 'filemaker', published: true })));
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ token: 'test-upload' }, { status: 201 }));
    const input = host.querySelector('input[type="file"]')!;
    const file = new File(['example'], 'cv.pdf', { type: 'application/pdf' });
    Object.defineProperty(input, 'files', { value: [file] });
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(fetch).toHaveBeenCalledExactlyOnceWith('/api/intake/event-registration/upload?field=cv', expect.objectContaining({ method: 'POST' }));
    const body = vi.mocked(fetch).mock.calls[0]?.[1]?.body as FormData;
    expect(body.get('field')).toBe('cv');
    expect(body.get('file')).toEqual(file);
  });

  it.each([['contact', 'Submit another'], ['event-registration', 'Register another attendee']])(
    'shows the saved confirmation and follow-up button for %s', async (id, label) => {
      vi.mocked(fetch).mockResolvedValueOnce(Response.json({ status: 'accepted', receipt: 'fm-42' }, { status: 201 }));
      mountPublished(id);
      expect(host.textContent).not.toContain('Live FileMaker submission');
      fill();
      await submit();
      expect(document.activeElement).toBe(host.querySelector('.portal-receipt h2'));
      expect(host.querySelector('.portal-receipt')?.textContent).toContain('Thank you. We received your details.');
      expect(host.querySelector('.portal-reference')?.textContent).toContain('fm-42');
      click(label);
      expect(document.activeElement).toBe(host.querySelector('.portal-header h1'));
      expect(host.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(false);
    }
  );

  it('tells visitors who to contact when a submission may already be saved', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ status: 'uncertain' }, { status: 409 }));
    mountPublished();
    fill();
    await submit();
    expect(host.querySelector('[role="status"]')?.textContent).toContain('Contact the organisation before submitting again.');
    expect(host.querySelector('[role="status"]')?.textContent).not.toContain('FileMaker');
    expect(host.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(true);
  });
});

describe('conditional questions', () => {
  function mountWithRule() {
    const example = eventRegistrationExample();
    const definition = {
      ...example.definition,
      fields: example.definition.fields.map((field) =>
        field.id === 'notes' ? { ...field, showWhen: { fieldId: 'name', equals: 'Ada' } } : field)
    };
    act(() => root.render(React.createElement(IntakeForm, { ...example, definition, mode: 'sample' })));
  }

  it('hides a conditional field with the answer and omits it from the submission', async () => {
    mountWithRule();
    // Hidden while the controlling answer says so.
    expect(host.querySelector('[aria-label="Anything we should know?"]')).toBeNull();
    // The answer shows it again, and what is typed into it travels.
    change('Your name', 'Ada');
    expect(host.querySelector('[aria-label="Anything we should know?"]')).not.toBeNull();
    change('Anything we should know?', 'coming both days');
    change('Email address', 'sample@example.test');
    change('Workshop session', 'Morning');
    await submit();
    const shown = JSON.parse(String(vi.mocked(fetch).mock.calls.at(-1)![1]!.body)) as { values: Record<string, unknown> };
    expect(shown.values.notes).toBe('coming both days');
  });

  it('drops what was typed into a field the answers later hide', async () => {
    mountWithRule();
    change('Your name', 'Ada');
    change('Anything we should know?', 'typed before the change');
    change('Your name', 'Grace');
    expect(host.querySelector('[aria-label="Anything we should know?"]')).toBeNull();
    change('Email address', 'sample@example.test');
    change('Workshop session', 'Morning');
    await submit();
    const body = JSON.parse(String(vi.mocked(fetch).mock.calls.at(-1)![1]!.body)) as { values: Record<string, unknown> };
    expect(Object.keys(body.values)).not.toContain('notes');
  });
});

describe('a form split into pages', () => {
  it('asks the server about the page before moving on, and stops where the server refuses it', async () => {
    // The fail-before case: the browser checked the page on its own, so a form could be walked
    // with an answer the server would refuse.
    vi.mocked(fetch).mockImplementation(async (url: unknown) => isPageCheck(url)
      ? Response.json({ valid: false, errors: [{ fieldId: 'name', code: 'required', message: 'This field is required.' }] }, { status: 422 })
      : accepted());
    mountTwo();
    change('Your name', 'Ada');
    change('Email address', 'sample@example.test');
    await submit();

    // The server was asked about the page that is being left, with the answers on screen.
    expect(pageChecks()).toHaveLength(1);
    const [url, init] = pageChecks()[0]!;
    expect(url).toBe('/api/intake/event-registration/validate-page');
    expect(init).toMatchObject({ method: 'POST', cache: 'no-store' });
    expect(JSON.parse(String(init?.body))).toMatchObject({ pageId: 'page-1', values: { name: 'Ada', email: 'sample@example.test' } });
    // The page is not left, and nothing was submitted.
    expect(host.textContent).toContain('Page 1 of 2');
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('This field is required.');
    expect(submissions()).toHaveLength(0);
  });

  it('lets the visitor correct the answer and try again', async () => {
    let refuse = true;
    vi.mocked(fetch).mockImplementation(async (url: unknown) => {
      if (!isPageCheck(url)) return accepted();
      if (refuse) return Response.json({ valid: false, errors: [{ fieldId: 'name', code: 'required', message: 'This field is required.' }] }, { status: 422 });
      return pageAccepted();
    });
    mountTwo();
    await submit();
    expect(host.textContent).toContain('Page 1 of 2');

    refuse = false;
    change('Your name', 'Ada');
    change('Email address', 'sample@example.test');
    await submit();
    expect(pageChecks()).toHaveLength(2);
    expect(host.textContent).toContain('Page 2 of 2');
    expect(submissions()).toHaveLength(0);
  });

  it('reaches the second page only when the first is valid, keeps answers on the way back, and submits one record with every field', async () => {
    mountTwo();
    expect(host.textContent).toContain('About you');
    expect(host.textContent).toContain('Page 1 of 2');
    expect(host.querySelector('[aria-label="Your name"]')).not.toBeNull();
    // The later page is not on screen at all: one page at a time.
    expect(host.querySelector('[aria-label="Workshop session"]')).toBeNull();

    await submit();
    // The server was asked about the page and refused it; no submission was sent.
    expect(pageChecks()).toHaveLength(1);
    expect(submissions()).toHaveLength(0);
    expect(host.textContent).toContain('Page 1 of 2');
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('This field is required.');

    change('Your name', '  Sample Attendee  ');
    change('Email address', 'sample@example.test');
    await submit();
    expect(submissions()).toHaveLength(0);
    expect(host.textContent).toContain('Your details');
    expect(host.textContent).toContain('Page 2 of 2');
    expect(host.querySelector('[aria-label="Your name"]')).toBeNull();
    // Keyboard continuity: arriving on a page puts the reader at its heading.
    expect(document.activeElement).toBe(host.querySelector('h2'));

    click('Back');
    expect(host.textContent).toContain('Page 1 of 2');
    // Going back never loses an answer.
    expect((host.querySelector('[aria-label="Your name"]') as HTMLInputElement).value).toBe('  Sample Attendee  ');
    await submit();
    change('Workshop session', 'Morning');
    click('Register with sample data');
    await act(async () => { await Promise.resolve(); });

    expect(submissions()).toHaveLength(1);
    const body = JSON.parse(String(submissions()[0]![1]?.body));
    expect(body.values).toEqual({ name: '  Sample Attendee  ', email: 'sample@example.test', session: 'Morning' });
    expect(body.submissionId).toEqual(expect.any(String));
    expect(host.querySelector('.portal-receipt')?.textContent).toContain('sample-success');
    expect(document.activeElement).toBe(host.querySelector('.portal-receipt h2'));
  });

  it('keeps a conditional field working across pages', async () => {
    // The rule names a field from the page before: it hides and omits as usual.
    mountTwo(undefined, (saved) => {
      saved.fields = (saved.fields as Array<Record<string, unknown>>).map((field) =>
        field.id === 'notes' ? { ...field, showWhen: { fieldId: 'name', equals: 'Ada' } } : field);
    });
    change('Your name', 'Grace');
    change('Email address', 'sample@example.test');
    await submit();
    expect(host.querySelector('[aria-label="Anything we should know?"]')).toBeNull();

    click('Back');
    change('Your name', 'Ada');
    await submit();
    expect(host.querySelector('[aria-label="Anything we should know?"]')).not.toBeNull();
  });

  it('moves forward from the keyboard and measures narrow screens on any page', async () => {
    // Enter in a field submits the page: the Next step is the form's submit, so keyboard-only
    // use needs no mouse.
    mountTwo();
    change('Your name', 'Ada');
    change('Email address', 'sample@example.test');
    await submit();
    expect(host.textContent).toContain('Page 2 of 2');
    Object.defineProperty(window, 'innerWidth', { value: 375, configurable: true });
    act(() => window.dispatchEvent(new Event('resize')));
    expect((host.querySelector('[data-mode="runtime"]') as HTMLElement).style.width).toBe('327px');
  });
});

describe('what the review found in the paged form', () => {
  it('sizes the page card to the page, not to the whole form', () => {
    // The fail-before case: every page was as tall as the whole form, leaving the empty half of
    // the card below the fields. The card is exactly the page's own canvas.
    const example = eventRegistrationExample();
    const saved = JSON.parse(JSON.stringify(example.definition)) as Record<string, unknown>;
    saved.schemaVersion = 3;
    saved.fields = (saved.fields as Array<Record<string, unknown>>).map((field, index) =>
      ({ ...field, pageId: index < 2 ? 'page-1' : 'page-2' }));
    saved.pages = [{ id: 'page-1', title: 'About you' }, { id: 'page-2', title: 'Your details' }];
    act(() => root.render(React.createElement(IntakeForm, { definition: saved as never, layout: example.layout })));
    const rendered = parseFloat((host.querySelector('[data-mode="runtime"]') as HTMLElement).style.height);
    const pageOne = intakePageLayout(saved as never, example.layout, 'page-1');
    expect(rendered).toBeGreaterThanOrEqual(pageOne.canvas.height);
    expect(rendered).toBeLessThan(example.layout.canvas.height);
  });

  it('demands a ruled required field at the gate once its controlling answer arrives', async () => {
    // The fail-before case: the form handed the gate only the page's own answers, so a rule whose
    // controller sits on another page never made its field required at the gate.
    mountTwo(undefined, (saved) => {
      saved.fields = (saved.fields as Array<Record<string, unknown>>).map((field) =>
        field.id === 'name' ? { ...field, showWhen: { fieldId: 'session', equals: 'Morning' }, required: true } : field);
    });
    change('Email address', 'sample@example.test');
    await submit();
    expect(host.textContent).toContain('Page 2 of 2');
    change('Workshop session', 'Morning');
    click('Back');
    await submit();
    expect(submissions()).toHaveLength(0);
    expect(host.textContent).toContain('Page 1 of 2');
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('This field is required.');
  });

  it('takes the reader to the field an error names and puts the cursor in it', async () => {
    // The fail-before case: the link moved to the right page but left the focus on the heading.
    mountTwo(undefined, (saved) => {
      saved.fields = (saved.fields as Array<Record<string, unknown>>).map((field) =>
        field.id === 'name' ? { ...field, showWhen: { fieldId: 'session', equals: 'Morning' }, required: true } : field);
    });
    change('Email address', 'sample@example.test');
    await submit();
    expect(host.textContent).toContain('Page 2 of 2');
    // The controlling answer arrives on the second page: the ruled field is shown - and required.
    change('Workshop session', 'Morning');
    click('Register with sample data');
    await act(async () => { await Promise.resolve(); });
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('This field is required.');
    act(() => (host.querySelector('[role="alert"] button') as HTMLButtonElement).click());
    expect(host.textContent).toContain('Page 1 of 2');
    expect(document.activeElement).toBe(host.querySelector('[aria-label="Your name"]'));
  });
});

describe('related row controls', () => {
  function mountRelated(minRows = 0, maxRows = 2, paged = false, display?: 'checkbox' | 'radio') {
    const example = eventRegistrationExample();
    example.definition.related = [{ id: 'phones', portal: 'Phone Numbers', label: 'Phone Numbers', helpText: 'Add your numbers.', minRows, maxRows,
      fields: [
        { id: 'number', fmFieldName: 'Phone Numbers::Number', label: 'Number', kind: 'text', required: true, helpText: '', maxLength: 20 },
        { id: 'type', fmFieldName: 'Phone Numbers::Type', label: 'Type', kind: 'select', display, options: ['Work', 'Home'], required: display !== undefined, helpText: '', maxLength: 20 }
      ] }];
    if (paged) {
      example.definition.pages = [{ id: 'parent', title: 'Contact', description: '' }, { id: 'rows', title: 'Numbers', description: '' }];
      example.definition.fields = example.definition.fields.map((field) => ({ ...field, pageId: 'parent' }));
      example.definition.related[0].pageId = 'rows';
    }
    act(() => root.render(React.createElement(IntakeForm, example)));
  }
  it.each(['checkbox', 'radio'] as const)('renders related %s choices, focuses an invalid answer and submits exact row values', async (display) => {
    mountRelated(1, 2, false, display);fill();
    change('Phone Numbers 1: Number', '555-0100');
    await submit();
    expect(fetch).not.toHaveBeenCalled();
    const group = host.querySelector(`#related-phones [role="${display === 'checkbox' ? 'group' : 'radiogroup'}"]`)!;
    expect(group.getAttribute('aria-invalid')).toBe('true');
    const error = [...host.querySelectorAll<HTMLButtonElement>('[role="alert"] button')].find((button) => button.textContent?.startsWith('Phone Numbers 1: Type:'))!;
    act(() => error.click());
    const inputs = [...group.querySelectorAll<HTMLInputElement>(`input[type="${display}"]`)];
    expect(document.activeElement).toBe(inputs[0]);
    act(() => inputs[0].click());act(() => inputs[1].click());
    await submit();
    expect(fetch).toHaveBeenCalledOnce();
    expect(JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]!.body)).values.phones)
      .toEqual([{ number: '555-0100', type: display === 'checkbox' ? 'Work\rHome' : 'Home' }]);
  });
  it('caches row layouts across edits until required indicators change', async () => {
    const shared = await import('@fmweb/shared');
    const infer = vi.spyOn(shared, 'intakeRelatedRowLayout');
    mountRelated();
    const initial = infer.mock.calls.length;
    expect(initial).toBeGreaterThan(0);
    change('Your name', 'Ada');
    expect(infer).toHaveBeenCalledTimes(initial);
    change('Phone Numbers 1: Number', '1');
    expect(infer).toHaveBeenCalledTimes(initial + 1);
    change('Phone Numbers 1: Number', '12');
    expect(infer).toHaveBeenCalledTimes(initial + 1);
    change('Phone Numbers 1: Number', '');
    expect(infer).toHaveBeenCalledTimes(initial + 1);
  });
  it('starts with one empty row, adds and removes keyboard-accessible inputs, and sends row values', async () => {
    mountRelated();fill();
    expect(host.querySelector('legend')?.textContent).toBe('Submission details');
    expect(host.textContent).toContain('Add your numbers.');
    expect(host.querySelector('[aria-label="Phone Numbers 1: Number"]')).not.toBeNull();
    change('Phone Numbers 1: Number', '555-0100');
    change('Phone Numbers 1: Type', 'Work');
    click('Add another');
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Phone Numbers 2: Number');
    expect((Array.from(host.querySelectorAll('button')).find((b) => b.textContent === 'Add another'))?.disabled).toBe(true);
    change('Phone Numbers 2: Number', '555-0101');
    const remove = host.querySelector<HTMLButtonElement>('[aria-label="Remove Phone Numbers row 1"]')!;
    act(() => remove.click());
    expect(host.querySelector('[aria-label="Phone Numbers 2: Number"]')).toBeNull();
    expect((host.querySelector('[aria-label="Phone Numbers 1: Number"]') as HTMLInputElement).value).toBe('555-0101');
    await submit();
    expect(JSON.parse(vi.mocked(fetch).mock.calls[0][1]!.body as string).values.phones).toEqual([{ number: '555-0101' }]);
  });
  it('names each group action and marks fields required once an extra row is started', async () => {
    mountRelated(1, 3);fill();
    change('Phone Numbers 1: Number', '555-0100');
    const add = host.querySelector<HTMLButtonElement>('[aria-label="Add another Phone Numbers row"]');
    expect(add).not.toBeNull();
    expect(host.querySelector('[aria-label="Remove Phone Numbers row 1"]')).not.toBeNull();
    expect(host.querySelector('[aria-label="Phone Numbers 1: Number"]')?.getAttribute('aria-required')).toBe('true');
    expect(host.querySelector('[aria-label="Phone Numbers 1: Type"]')?.getAttribute('aria-required')).not.toBe('true');
    act(() => add!.click());
    expect(host.querySelector('[aria-label="Remove Phone Numbers row 2"]')).not.toBeNull();
    expect(host.querySelector('[aria-label="Phone Numbers 2: Number"]')?.getAttribute('aria-required')).not.toBe('true');
    change('Phone Numbers 2: Type', 'Work');
    expect(host.querySelector('[aria-label="Phone Numbers 2: Number"]')?.getAttribute('aria-required')).toBe('true');
    expect(host.querySelector('[aria-label="Phone Numbers 2: Number"]')?.closest('[data-fm-field-id]')?.textContent).toContain('*');
    change('Phone Numbers 2: Type', '');
    expect(host.querySelector('[aria-label="Phone Numbers 2: Number"]')?.getAttribute('aria-required')).not.toBe('true');
    change('Phone Numbers 2: Type', 'Work');
    await submit();
    expect(fetch).not.toHaveBeenCalled();
    expect(host.querySelector('[aria-label="Phone Numbers 2: Number"]')?.getAttribute('aria-invalid')).toBe('true');
  });
  it('starts with the minimum rows, prevents removing them, and puts errors on the right row input', async () => {
    mountRelated(2, 3);fill();
    const removes = host.querySelectorAll<HTMLButtonElement>('[aria-label^="Remove Phone Numbers row"]');
    expect(removes).toHaveLength(2);expect([...removes].every((button) => button.disabled)).toBe(true);
    change('Phone Numbers 2: Type', 'Home');
    await submit();
    expect(fetch).not.toHaveBeenCalled();
    const input = host.querySelector('[aria-label="Phone Numbers 2: Number"]')!;
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(document.getElementById(input.getAttribute('aria-errormessage')!)?.textContent).toBe('This field is required.');
    const error = [...host.querySelectorAll<HTMLButtonElement>('[role="alert"] button')].find((button) => button.textContent?.startsWith('Phone Numbers 2: Number:'))!;
    act(() => error.click());expect(document.activeElement).toBe(input);
  });
  it('renders related groups on their page and validates rows before submission', async () => {
    mountRelated(1, 2, true);fill();
    expect(host.querySelector('[aria-label="Phone Numbers 1: Number"]')).toBeNull();
    await submit();
    expect(host.textContent).toContain('Page 2 of 2');
    expect(host.querySelector('[aria-label="Phone Numbers 1: Number"]')).not.toBeNull();
    await submit();expect(submissions()).toHaveLength(0);
    expect(host.textContent).toContain('Enter between 1 and 2 rows.');
    change('Phone Numbers 1: Number', '555-0100');await submit();expect(submissions()).toHaveLength(1);
  });
});

it.each(['radio', 'checkbox'] as const)('submits public %s answers using the shared renderer and focuses its error', async (display) => {
  const example = eventRegistrationExample();
  const { intakeLayout } = await import('@fmweb/shared');
  const definition = intakeDefinitionSchema.parse({ ...example.definition, fields: example.definition.fields.map((field) =>
    field.id === 'session' ? { ...field, display } : field) });
  const layout = intakeLayout(definition, example.layout);
  act(() => root.render(React.createElement(IntakeForm, { definition, layout })));
  const fresh = [...host.querySelectorAll<HTMLInputElement>(`input[type="${display}"]`)];
  expect(fresh.map((input) => input.value)).toEqual(['Morning', 'Afternoon']);
  expect(fresh.every((input) => !input.checked)).toBe(true);
  change('Your name', 'Ada');change('Email address', 'a@b.test');
  await submit();
  expect(fetch).not.toHaveBeenCalled();
  const group = host.querySelector(`[role="${display === 'radio' ? 'radiogroup' : 'group'}"]`)!;
  expect(group.getAttribute('aria-invalid')).toBe('true');
  const errorLink = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="alert"] button'))
    .find((button) => button.textContent?.includes('Workshop session'))!;
  act(() => errorLink.click());
  const inputs = [...group.querySelectorAll<HTMLInputElement>(`input[type="${display}"]`)];
  expect(document.activeElement).toBe(inputs[0]);
  act(() => { inputs.find((input) => input.value === 'Morning')!.click(); });
  act(() => { inputs.find((input) => input.value === 'Afternoon')!.click(); });
  await submit();
  expect(fetch).toHaveBeenCalledOnce();
  expect(JSON.parse(String(vi.mocked(fetch).mock.calls[0]![1]?.body)).values.session)
    .toBe(display === 'checkbox' ? 'Morning\rAfternoon' : 'Afternoon');
});

it.each([true, false])('shows a conditional checkbox question and submits only visible answers (shown: %j)', async (shown) => {
  const example = eventRegistrationExample();
  const { intakeLayout } = await import('@fmweb/shared');
  const definition = intakeDefinitionSchema.parse({ ...example.definition, fields: example.definition.fields.map((field) =>
    field.id === 'session' ? { ...field, display: 'checkbox' }
      : field.id === 'notes' ? { ...field, showWhen: { fieldId: 'session', equals: 'Afternoon' } } : field) });
  act(() => root.render(React.createElement(IntakeForm, { definition, layout: intakeLayout(definition, example.layout) })));
  expect(host.querySelector('textarea')).toBeNull();
  change('Your name', 'Ada');change('Email address', 'a@b.test');
  act(() => host.querySelector<HTMLInputElement>('input[value="Morning"]')!.click());
  act(() => host.querySelector<HTMLInputElement>('input[value="Afternoon"]')!.click());
  expect(host.querySelector('textarea')).not.toBeNull();
  change('Anything we should know?', 'Keep this answer');
  if (!shown) {
    act(() => host.querySelector<HTMLInputElement>('input[value="Afternoon"]')!.click());
    expect(host.querySelector('textarea')).toBeNull();
  }
  await submit();
  expect(JSON.parse(String(vi.mocked(fetch).mock.calls[0]![1]?.body)).values.notes).toBe(shown ? 'Keep this answer' : undefined);
});

it('renders masked parent and related inputs while submitting exact text values', async () => {
  const example = eventRegistrationExample();
  const { intakeLayout, INTAKE_SCHEMA_VERSION } = await import('@fmweb/shared');
  const definition = intakeDefinitionSchema.parse({ ...example.definition, schemaVersion: INTAKE_SCHEMA_VERSION,
    fields: [{ ...example.definition.fields[0], kind: 'text', masked: true }],
    related: [{ id: 'children', portal: 'Children', label: 'Children', fields: [{ id: 'secret', fmFieldName: 'Children::Secret', label: 'Secret', kind: 'text', masked: true }] }] });
  act(() => root.render(React.createElement(IntakeForm, { definition, layout: intakeLayout(definition, example.layout) })));
  const inputs = [...host.querySelectorAll<HTMLInputElement>('input[type="password"]')];
  expect(inputs).toHaveLength(2);
  // The browser must not offer or fill a saved password (for example a staff sign-in) here.
  for (const input of inputs) expect(input.getAttribute('autocomplete')).toBe('new-password');
  change('Your name', ' parent value ');change('Children 1: Secret', ' related value ' + 'x'.repeat(120));
  expect(host.querySelectorAll('input[type="password"]')).toHaveLength(2);
  expect(host.querySelector('textarea')).toBeNull();
  await submit();
  expect(JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]!.body)).values).toEqual({ name: ' parent value ', children: [{ secret: ' related value ' + 'x'.repeat(120) }] });
});

it('lets visitors clear optional radio answers on parent and related forms', async () => {
  const example = eventRegistrationExample();
  const { intakeLayout, INTAKE_SCHEMA_VERSION } = await import('@fmweb/shared');
  const choice = { id: 'choice', fmFieldName: 'Choice', label: 'Choice', kind: 'select', display: 'radio', options: [' One ', 'Two'], required: false };
  const definition = intakeDefinitionSchema.parse({ ...example.definition, schemaVersion: INTAKE_SCHEMA_VERSION, fields: [choice],
    related: [{ id: 'children', portal: 'Children', label: 'Children', fields: [{ ...choice, fmFieldName: 'Children::Choice' }] }] });
  const sourceField = example.layout.objects.find((object) => object.type === 'field')!;
  act(() => root.render(React.createElement(IntakeForm, { definition, layout: intakeLayout(definition, { ...example.layout,
    objects: [{ ...sourceField, fmFieldName: 'Choice' }] }) })));
  for (const group of host.querySelectorAll('[role="radiogroup"]')) {
    const inputs = [...group.querySelectorAll<HTMLInputElement>('input')];
    const empty = inputs.find((input) => input.value === '');
    expect(empty?.parentElement?.textContent).toContain('No answer');
    act(() => inputs.find((input) => input.value === ' One ')!.click());
    expect(inputs.find((input) => input.value === ' One ')!.checked).toBe(true);
    act(() => empty!.click());expect(empty!.checked).toBe(true);
  }
  await submit();
  expect(JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]!.body)).values).toEqual({ choice: '', children: [{ choice: '' }] });
});

describe('a form whose answers jump to a later page', () => {
  // The synthetic journey from #803: Registration type -> Employer details -> Review, where
  // the individual choice jumps straight to Review.
  function branchedExample(extras = false) {
    const example = eventRegistrationExample();
    const saved = JSON.parse(JSON.stringify(example.definition)) as Record<string, unknown>;
    saved.schemaVersion = INTAKE_SCHEMA_VERSION;
    saved.fields = (saved.fields as Array<Record<string, unknown>>).map((field) => {
      if (field.id === 'session') return { ...field, label: 'Registration type', options: ['Individual', 'Business'], pageId: 'page-1' };
      if (field.id === 'name') return { ...field, label: 'Employer name', pageId: 'page-2' };
      if (field.id === 'email') return { ...field, label: 'Contact email', pageId: 'page-2' };
      return { ...field, label: 'Review note', pageId: 'page-3' };
    });
    if (extras) {
      (saved.fields as Array<Record<string, unknown>>).push(
        { id: 'cv', fmFieldName: 'CV', label: 'CV file', kind: 'file', required: true, maxLength: 200, pageId: 'page-2' });
      saved.related = [{ id: 'phones', portal: 'Phone Numbers', label: 'Phone Numbers', minRows: 1, maxRows: 2, pageId: 'page-2',
        fields: [{ id: 'number', fmFieldName: 'Phone Numbers::Number', label: 'Number', kind: 'text', required: true, helpText: '', maxLength: 20 }] }];
    }
    saved.pages = [
      { id: 'page-1', title: 'Registration type', branch: { fieldId: 'session', equals: 'Individual', targetPageId: 'page-3' } },
      { id: 'page-2', title: 'Employer details' },
      { id: 'page-3', title: 'Review' }
    ];
    const definition = intakeDefinitionSchema.parse(saved);
    const source = extras
      ? { ...example.layout, objects: [...example.layout.objects, { ...example.layout.objects[0], id: crypto.randomUUID(),
        name: 'CV', fmFieldName: 'CV', kind: 'container' as const, label: 'CV file' }] }
      : example.layout;
    return { definition, layout: intakeLayout(definition, source) };
  }
  function mountBranched(extras = false) {
    const example = branchedExample(extras);
    act(() => root.render(React.createElement(IntakeForm, { ...example, mode: 'sample' })));
  }

  it('reaches Review on both choices and steps Back over the page the jump skipped', async () => {
    mountBranched();
    expect(host.textContent).toContain('Page 1 of 3');
    // The individual choice jumps straight to Review.
    change('Registration type', 'Individual');
    await submit();
    expect(host.textContent).toContain('Review');
    expect(host.textContent).toContain('Page 2 of 2');
    expect(host.querySelector('[aria-label="Employer name"]')).toBeNull();
    // Back skips the page the jump never visited and returns to Registration type.
    click('Back');
    expect(host.textContent).toContain('Page 1 of 2');
    expect(host.querySelector('[aria-label="Registration type"]')).not.toBeNull();
    // The business choice walks every page in order.
    change('Registration type', 'Business');
    await submit();
    expect(host.textContent).toContain('Employer details');
    expect(host.textContent).toContain('Page 2 of 3');
    change('Employer name', 'Acme');
    change('Contact email', 'hr@acme.test');
    await submit();
    expect(host.textContent).toContain('Review');
    expect(host.textContent).toContain('Page 3 of 3');
    click('Back');
    expect(host.textContent).toContain('Employer details');
    click('Back');
    expect(host.textContent).toContain('Registration type');
  });

  it('still blocks a visited page that is missing a required answer', async () => {
    mountBranched();
    change('Registration type', 'Business');
    await submit();
    expect(host.textContent).toContain('Employer details');
    // Employer details is reached, so its required answers gate the page exactly as before.
    await submit();
    expect(submissions()).toHaveLength(0);
    expect(host.textContent).toContain('Employer details');
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('This field is required.');
  });

  it('drops the answers of a page the changed choice abandons from the write', async () => {
    mountBranched();
    change('Registration type', 'Business');
    await submit();
    change('Employer name', 'Acme');
    change('Contact email', 'hr@acme.test');
    await submit();
    expect(host.textContent).toContain('Review');
    click('Back');
    click('Back');
    change('Registration type', 'Individual');
    await submit();
    expect(host.textContent).toContain('Review');
    // The final write carries nothing from the abandoned page - its required answers included.
    await submit();
    expect(submissions()).toHaveLength(1);
    const body = JSON.parse(String(submissions()[0]![1]!.body)) as { values: Record<string, unknown> };
    expect(body.values).toEqual({ session: 'Individual' });
    expect(host.querySelector('.portal-receipt')).not.toBeNull();
  });

  it('starts an abandoned page empty again when the choice brings it back', async () => {
    mountBranched();
    change('Registration type', 'Business');
    await submit();
    change('Employer name', 'Acme');
    change('Contact email', 'hr@acme.test');
    await submit();
    click('Back');
    click('Back');
    change('Registration type', 'Individual');
    await submit();
    click('Back');
    change('Registration type', 'Business');
    await submit();
    // The discarded answers did not come back: the page starts exactly as a first visit does.
    expect(host.textContent).toContain('Employer details');
    expect((host.querySelector('[aria-label="Employer name"]') as HTMLInputElement).value).toBe('');
    expect((host.querySelector('[aria-label="Contact email"]') as HTMLInputElement).value).toBe('');
  });

  it('drops a skipped page’s related rows and staged upload from the write', async () => {
    mountBranched(true);
    // Visit Employer details under the business choice and fill everything it asks for,
    // including an uploaded file and a related row.
    change('Registration type', 'Business');
    await submit();
    change('Employer name', 'Acme');
    change('Contact email', 'hr@acme.test');
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ token: 'staged-token-1' }, { status: 201 }));
    const file = host.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(file, 'files', { value: [new File(['example'], 'cv.pdf', { type: 'application/pdf' })] });
    await act(async () => { file.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(host.textContent).toContain('is ready to submit');
    change('Phone Numbers 1: Number', '555-0100');
    await submit();
    expect(host.textContent).toContain('Review');
    // Abandon the page: its required answer, its related row and its staged upload all go.
    click('Back');
    click('Back');
    change('Registration type', 'Individual');
    await submit();
    expect(host.textContent).toContain('Review');
    await submit();
    // One call was the upload itself; the submission is the only one that posts the form.
    const posted = vi.mocked(fetch).mock.calls.filter(([url]) => !String(url).includes('/upload') && !isPageCheck(url));
    expect(posted).toHaveLength(1);
    const body = JSON.parse(String(posted[0]![1]!.body)) as { values: Record<string, unknown> };
    expect(body.values).toEqual({ session: 'Individual' });
  });

  it('ignores an upload that finishes after its page is skipped and reopened', async () => {
    mountBranched(true);
    change('Registration type', 'Business');
    await submit();
    let finishUpload!: (response: Response) => void;
    vi.mocked(fetch).mockReturnValueOnce(new Promise<Response>((resolve) => { finishUpload = resolve; }));
    const file = host.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(file, 'files', { value: [new File(['example'], 'cv.pdf', { type: 'application/pdf' })] });
    await act(async () => { file.dispatchEvent(new Event('change', { bubbles: true })); });
    click('Back');
    change('Registration type', 'Individual');
    await submit();
    click('Back');
    change('Registration type', 'Business');
    await submit();
    await act(async () => { finishUpload(Response.json({ token: 'discarded-upload' }, { status: 201 })); });
    expect(host.textContent).toContain('Employer details');
    expect(host.textContent).not.toContain('is ready to submit');
  });

  it('restores a returned page’s starter row and forgets its staged upload', async () => {
    mountBranched(true);
    change('Registration type', 'Business');
    await submit();
    change('Employer name', 'Acme');
    change('Contact email', 'hr@acme.test');
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ token: 'staged-token-2' }, { status: 201 }));
    const file = host.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(file, 'files', { value: [new File(['example'], 'cv.pdf', { type: 'application/pdf' })] });
    await act(async () => { file.dispatchEvent(new Event('change', { bubbles: true })); });
    change('Phone Numbers 1: Number', '555-0100');
    await submit();
    expect(host.textContent).toContain('Review');
    click('Back');
    click('Back');
    change('Registration type', 'Individual');
    await submit();
    click('Back');
    change('Registration type', 'Business');
    await submit();
    // The row is back as a first-visit starter row, and the staged upload is gone.
    expect(host.querySelector('[aria-label="Phone Numbers 1: Number"]')).not.toBeNull();
    expect((host.querySelector('[aria-label="Phone Numbers 1: Number"]') as HTMLInputElement).value).toBe('');
    expect(host.textContent).not.toContain('is ready to submit');
  });

  it('holds every input still while the server checks the page', async () => {
    // The fail-before case: the file input sat outside the disabled fieldset, so it stayed live
    // for the whole round trip - the file could be replaced under the check, and the server's
    // verdict was about an answer that was no longer on screen.
    mountBranched(true);
    change('Registration type', 'Business');
    await submit();
    change('Employer name', 'Acme');
    change('Contact email', 'hr@acme.test');
    change('Phone Numbers 1: Number', '555-0100');
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ token: 'checked-token' }, { status: 201 }));
    const staged = host.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(staged, 'files', { value: [new File(['example'], 'cv.pdf', { type: 'application/pdf' })], configurable: true });
    await act(async () => { staged.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(host.textContent).toContain('is ready to submit');

    // The check the server answers by hand: the form must stay as it is until it answers.
    let answerCheck!: (response: Response) => void;
    vi.mocked(fetch).mockImplementationOnce(() => new Promise<Response>((resolve) => { answerCheck = resolve; }));
    await act(async () => { host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    expect(host.querySelector('button[type="submit"]')?.textContent).toBe('Checking\u2026');

    // Every input is held still while the check runs, the file input among them.
    const file = host.querySelector<HTMLInputElement>('input[type="file"]')!;
    expect(file.disabled).toBe(true);
    expect(host.querySelector('[aria-label="Employer name"]')?.matches(':disabled')).toBe(true);
    expect(host.querySelector('button[type="submit"]')?.matches(':disabled')).toBe(true);

    // So a second file cannot replace the one the server is checking.
    Object.defineProperty(file, 'files', { value: [new File(['other'], 'cv2.pdf', { type: 'application/pdf' })], configurable: true });
    await act(async () => { file.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(vi.mocked(fetch).mock.calls.filter(([url]) => String(url).includes('/upload'))).toHaveLength(1);
    expect(host.textContent).toContain('cv.pdf is ready to submit');

    await act(async () => { answerCheck(Response.json({ valid: true }, { status: 200 })); });
    // The check was about the file that is on screen, and that is the file the write carries.
    expect(JSON.parse(String(pageChecks().at(-1)![1]?.body)).values.cv).toBe('checked-token');
    expect(host.textContent).toContain('Review');
    await submit();
    const posted = vi.mocked(fetch).mock.calls.filter(([url]) => !String(url).includes('/upload') && !isPageCheck(url));
    expect(posted).toHaveLength(1);
    expect(JSON.parse(String(posted[0]![1]!.body)).values.cv).toBe('checked-token');
  });
});

describe('a portal release that changed under an open form', () => {
  const release = (version: string, status = 200) =>
    Response.json({ ok: status === 200, version }, { status });
  function mountRelease(initialRelease?: string, mode: 'sample' | 'filemaker' = 'sample') {
    const example = eventRegistrationExample();
    act(() => root.render(React.createElement(IntakeForm, { ...example, mode, initialRelease })));
  }
  async function check(trigger: 'visibility' | 'focus' = 'visibility') {
    await act(async () => {
      if (trigger === 'visibility') document.dispatchEvent(new Event('visibilitychange'));
      else window.dispatchEvent(new Event('focus'));
    });
  }
  const notice = () => host.querySelector('.portal-release');
  const nameInput = () => host.querySelector<HTMLInputElement>('[aria-label="Your name"]');
  const storedAnswers = () => JSON.stringify({
    session: Array.from({ length: sessionStorage.length },
      (_, index) => [sessionStorage.key(index), sessionStorage.getItem(sessionStorage.key(index)!)]),
    local: Array.from({ length: localStorage.length },
      (_, index) => [localStorage.key(index), localStorage.getItem(localStorage.key(index)!)])
  });
  const leavePage = () => {
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  };
  // jsdom's location cannot be spied on, so the window's location is swapped for a facade
  // whose reload is counted, and put back however this test ends.
  let savedLocation: PropertyDescriptor | undefined;
  let reloads = 0;
  function watchReload(): void {
    savedLocation = Object.getOwnPropertyDescriptor(window, 'location');
    reloads = 0;
    const real = window.location;
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: new Proxy({} as Location, {
        get: (_target, property) => property === 'reload' ? () => { reloads += 1; } : Reflect.get(real, property, real)
      })
    });
  }
  afterEach(() => {
    if (savedLocation) Object.defineProperty(window, 'location', savedLocation);
    savedLocation = undefined;
  });

  it('keeps an edited draft on the page, warns before a refresh discards it, and stores no answers', async () => {
    mountRelease('1.15.1');
    fill();
    expect(notice()).toBeNull();
    vi.mocked(fetch).mockResolvedValueOnce(release('1.16.0'));
    await check();
    expect(fetch).toHaveBeenCalledWith('/api/health', { cache: 'no-store' });
    expect(notice()?.getAttribute('role')).toBe('status');
    expect(notice()?.textContent).toContain('This portal has been updated');
    expect(notice()?.textContent).toContain('Your answers stay on this page until you refresh.');
    // The draft stayed exactly where it was: the notice reloads nothing on its own.
    expect(nameInput()?.value).toBe('  Sample Attendee  ');
    expect(host.querySelector<HTMLInputElement>('[aria-label="Email address"]')?.value).toBe('sample@example.test');
    expect(storedAnswers()).not.toContain('Sample Attendee');
    expect(storedAnswers()).not.toContain('sample@example.test');
    watchReload();
    // Declining the warning keeps the page and the answers; accepting it reloads.
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    click('Refresh');
    expect(confirm).toHaveBeenCalledOnce();
    expect(reloads).toBe(0);
    expect(nameInput()?.value).toBe('  Sample Attendee  ');
    confirm.mockReturnValue(true);
    click('Refresh');
    expect(reloads).toBe(1);
    // One decision, one warning: the accepted refresh is not asked for twice, and a page
    // that survives the browser's own warning is warned about again.
    const acceptedLeave = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(acceptedLeave);
    expect(acceptedLeave.defaultPrevented).toBe(false);
    await new Promise((resolve) => { setTimeout(resolve, 0); });
    const stayedLeave = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(stayedLeave);
    expect(stayedLeave.defaultPrevented).toBe(true);
  });

  it('treats failed checks, unknown versions and an unchanged release as inconclusive', async () => {
    mountRelease('1.15.1');
    fill();
    vi.mocked(fetch).mockRejectedValueOnce(new Error('synthetic-network-failure'));
    await check();
    expect(notice()).toBeNull();
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ ok: false, version: '1.16.0' }, { status: 503 }));
    await check();
    expect(notice()).toBeNull();
    vi.mocked(fetch).mockResolvedValueOnce(release('unknown'));
    await check();
    expect(notice()).toBeNull();
    vi.mocked(fetch).mockResolvedValueOnce(release('1.15.1'));
    await check();
    expect(notice()).toBeNull();
    // A hidden tab does not check at all, and a known change is still noticed afterwards.
    const seen = vi.mocked(fetch).mock.calls.length;
    const visible = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    await check();
    expect(vi.mocked(fetch).mock.calls.length).toBe(seen);
    visible.mockRestore();
    vi.mocked(fetch).mockResolvedValueOnce(release('1.16.0'));
    await check();
    expect(notice()).not.toBeNull();
    expect(nameInput()?.value).toBe('  Sample Attendee  ');
    expect(storedAnswers()).not.toContain('Sample Attendee');
  });

  it('shows the notice when the server rolls back to an earlier release', async () => {
    mountRelease('1.16.0');
    fill();
    vi.mocked(fetch).mockResolvedValueOnce(release('1.15.1'));
    await check('focus');
    expect(fetch).toHaveBeenCalledWith('/api/health', { cache: 'no-store' });
    expect(notice()).not.toBeNull();
    expect(nameInput()?.value).toBe('  Sample Attendee  ');
  });

  it('stays quiet until a known release gives the page a baseline of its own', async () => {
    mountRelease('unknown');
    vi.mocked(fetch).mockResolvedValueOnce(release('1.16.0'));
    await check();
    expect(notice()).toBeNull();
    vi.mocked(fetch).mockResolvedValueOnce(release('1.17.0'));
    await check();
    expect(notice()).not.toBeNull();
  });

  it('warns before the page is left while answers are held only in memory', async () => {
    mountRelease('1.15.1');
    expect(leavePage()).toBe(false);
    fill();
    expect(leavePage()).toBe(true);
    await submit();
    expect(host.querySelector('.portal-receipt')).not.toBeNull();
    expect(leavePage()).toBe(false);
  });

  it('does not offer a refresh while the page says to keep it open for an uncertain submission', async () => {
    mountRelease('1.15.1');
    fill();
    vi.mocked(fetch).mockRejectedValueOnce(new Error('synthetic-network-failure'));
    await submit();
    expect(host.textContent).toContain('outcome is uncertain');
    expect(host.textContent).toContain('Keep this page open');
    vi.mocked(fetch).mockResolvedValueOnce(release('1.16.0'));
    await check();
    expect(notice()).toBeNull();
  });

  it('offers no refresh while a submission is in flight, whose outcome a reload would destroy', async () => {
    mountRelease('1.15.1');
    fill();
    vi.mocked(fetch).mockResolvedValueOnce(release('1.16.0'));
    await check();
    expect(notice()).not.toBeNull();
    let finish!: (response: Response) => void;
    vi.mocked(fetch).mockImplementation(
      () => new Promise<Response>((resolve) => { finish = resolve; })
    );
    await submit();
    expect(host.querySelector('form')?.getAttribute('aria-busy')).toBe('true');
    // The POST has no answer yet: reloading would lose the response and reopen on the
    // uncertain state without the receipt, so nothing offers the reload.
    expect(notice()).toBeNull();
    expect(
      Array.from(host.querySelectorAll('button')).some((button) => button.textContent === 'Refresh')
    ).toBe(false);
    await act(async () => { finish(accepted()); });
    expect(host.textContent).toContain('sample-success');
  });

  it('offers no refresh after a sample receipt that only this page holds', async () => {
    mountRelease('1.15.1');
    fill();
    vi.mocked(fetch).mockResolvedValueOnce(release('1.16.0'));
    await check();
    await submit();
    expect(host.textContent).toContain('sample-success');
    expect(notice()).toBeNull();
  });

  it('keeps offering a refresh after a FileMaker acceptance, whose receipt the reload restores', async () => {
    mountRelease('1.15.1', 'filemaker');
    fill();
    vi.mocked(fetch).mockResolvedValueOnce(release('1.16.0'));
    await check();
    await submit();
    expect(host.textContent).toContain('sample-success');
    expect(notice()).not.toBeNull();
    // The receipt was written with the attempt, so the reload this button offers brings it back.
    act(() => root.unmount());
    root = createRoot(host);
    mountRelease('1.15.1', 'filemaker');
    expect(host.textContent).toContain('sample-success');
  });
});

describe('a signature question', () => {
  const ink = vi.fn();
  beforeEach(() => {
    const context = new Proxy({}, { get: (_target, name) => name === 'measureText' ? () => ({ width: 100 }) : ink, set: () => true });
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as never);
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((done) => done(new Blob(['png'], { type: 'image/png' })));
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,AAAA');
  });
  const withMark = (layout: ReturnType<typeof eventRegistrationExample>['layout']) => ({ ...layout, objects: [...layout.objects,
    { ...layout.objects[0]!, id: 'b1111111-1111-4111-8111-0000000000ff', name: 'Mark', fmFieldName: 'Mark', kind: 'container' } as never] });
  const open = (mode: 'sample' | 'filemaker' = 'sample') => {
    const example = eventRegistrationExample();
    const definition = intakeDefinitionSchema.parse({ ...example.definition,
      fields: [...example.definition.fields, { id: 'mark', fmFieldName: 'Mark', label: 'Your signature', kind: 'file', signature: true, required: true }] });
    act(() => root.render(React.createElement(IntakeForm, { definition, mode, layout: withMark(example.layout) })));
  };
  const box = () => host.querySelector('canvas')!;
  const pointer = (type: string, x: number, y: number) => act(() => {
    box().dispatchEvent(Object.assign(new MouseEvent(type, { bubbles: true, clientX: x, clientY: y }), { isPrimary: true, pointerId: 1 }));
  });
  const draw = () => { pointer('pointerdown', 10, 10);pointer('pointermove', 90, 40);pointer('pointerup', 90, 40); };
  const useButton = () => Array.from(host.querySelectorAll('button')).find((button) => button.textContent === 'Use this signature') as HTMLButtonElement;
  const uploads = () => vi.mocked(fetch).mock.calls.filter(([url]) => String(url).includes('/upload'));
  const answerUploads = () => vi.stubGlobal('fetch', vi.fn(async (url: unknown) =>
    String(url).includes('/upload') ? Response.json({ token: 'staged-1' }) : accepted()));

  it('takes a drawing, sends it once chosen, and submits it with the answers', async () => {
    answerUploads();open();fill();
    expect(useButton().disabled).toBe(true);
    pointer('pointerdown', 10, 10);pointer('pointerup', 10, 10);
    expect(useButton().disabled).toBe(true);
    draw();
    expect(useButton().disabled).toBe(false);
    // Submitting now would lose the drawing, so the form says what to do instead.
    await submit();
    expect(host.textContent).toContain('Use this signature” first');
    expect(vi.mocked(fetch)).not.toHaveBeenCalled();
    await act(async () => useButton().click());
    expect(((uploads()[0]![1]!.body as FormData).get('file') as File).name).toBe('signature.png');
    expect(host.querySelector('.portal-signature img')!.getAttribute('alt')).toBe('Your signature');
    expect(host.textContent).not.toContain('Use this signature” first');
    await submit();
    const sent = vi.mocked(fetch).mock.calls.find(([url]) => !String(url).includes('/upload'))!;
    expect(String(sent[1]!.body)).toContain('"mark":"staged-1"');
  });

  it('takes a typed name, and gives the signature up on Change', async () => {
    answerUploads();open();fill();
    const typed = host.querySelector<HTMLInputElement>('.portal-signature input')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(typed, 'Avery Sample');
      typed.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => useButton().click());
    expect(uploads()).toHaveLength(1);
    expect(host.querySelector('.portal-signature [role="status"]')!.textContent).toBe('Signature added.');
    expect(document.activeElement).toBe(host.querySelector('.portal-signature'));
    click('Change');
    expect(document.activeElement).toBe(host.querySelector('.portal-signature'));
    expect(box()).toBeTruthy();
    await submit();
    expect(vi.mocked(fetch).mock.calls).toHaveLength(1);
    expect(host.querySelector('[role="alert"]')?.textContent).toMatch(/signature/i);
  });

  it('starts the next submission with an empty box', async () => {
    answerUploads();open('filemaker');fill();
    const name = () => host.querySelector<HTMLInputElement>('.portal-signature input')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(name(), 'Avery Sample');
      name().dispatchEvent(new Event('input', { bubbles: true }));
    });
    // The Enter key adds the signature instead of submitting the form.
    await act(async () => { name().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
    expect(uploads()).toHaveLength(1);
    await submit();
    click('Register another attendee');
    expect(host.querySelector('.portal-signature img')).toBeNull();
    expect(name().value).toBe('');
    expect(useButton().disabled).toBe(true);
  });

  it('says so when the signature is still on its way', async () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => undefined)));
    open();fill();draw();
    await act(async () => useButton().click());
    await submit();
    expect(host.textContent).toContain('still being added');
  });

  it('forgets a cleared drawing, and keeps the box when the upload fails', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: 'Try later.' }, { status: 429 })));
    open();draw();click('Clear');
    expect(useButton().disabled).toBe(true);
    draw();
    await act(async () => useButton().click());
    expect(host.textContent).toContain('Try later.');
    expect(box()).toBeTruthy();
    expect(useButton().disabled).toBe(false);
    // The refusal leads back to the box, and is gone once a second try works.
    act(() => host.querySelector<HTMLButtonElement>('[role="alert"] button')!.click());
    expect(document.activeElement).toBe(host.querySelector('.portal-signature'));
    answerUploads();
    await act(async () => useButton().click());
    expect(host.textContent).not.toContain('Try later.');
  });

  it('warns before leaving with only a signature on screen', () => {
    open();
    const leave = () => { const event = new Event('beforeunload', { cancelable: true });window.dispatchEvent(event);return event.defaultPrevented; };
    expect(leave()).toBe(false);
    draw();
    expect(leave()).toBe(true);
    click('Clear');
    expect(leave()).toBe(false);
  });

  it('never lets a late upload bring one submission\'s signature into the next', async () => {
    let arrive!: (response: Response) => void;
    vi.stubGlobal('fetch', vi.fn((url: unknown) => String(url).includes('/upload')
      ? new Promise<Response>((done) => { arrive = done; }) : Promise.resolve(accepted())));
    const example = eventRegistrationExample();
    const controller = example.definition.fields[0]!;
    const definition = intakeDefinitionSchema.parse({ ...example.definition, fields: [...example.definition.fields,
      { id: 'mark', fmFieldName: 'Mark', label: 'Your signature', kind: 'file', signature: true, required: true, showWhen: { fieldId: controller.id, equals: 'sign' } }] });
    act(() => root.render(React.createElement(IntakeForm, { definition, mode: 'filemaker', layout: withMark(example.layout) })));
    fill();
    const answer = (value: string) => {
      const input = host.querySelector<HTMLInputElement>('.portal-fields input')!;
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
    };
    answer('sign');draw();
    await act(async () => useButton().click());
    answer('Avery');
    await submit();
    click('Register another attendee');
    answer('sign');
    await act(async () => arrive(Response.json({ token: 'old-one' })));
    expect(host.querySelector('.portal-signature')).toBeTruthy();
    expect(host.querySelector('.portal-signature img')).toBeNull();
  });

  it('keeps a signature that was not added yet when the visitor goes back a page', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ valid: true })));
    const example = eventRegistrationExample();
    const definition = intakeDefinitionSchema.parse({ ...example.definition,
      pages: [{ id: 'one', title: 'One' }, { id: 'two', title: 'Two' }],
      fields: [...example.definition.fields.map((field) => ({ ...field, pageId: 'one' })),
        { id: 'mark', fmFieldName: 'Mark', label: 'Your signature', kind: 'file', signature: true, required: true, pageId: 'two' }] });
    act(() => root.render(React.createElement(IntakeForm, { definition, mode: 'sample', layout: withMark(example.layout) })));
    fill();
    await submit();
    const name = () => host.querySelector<HTMLInputElement>('.portal-signature input')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(name(), 'Avery Sample');
      name().dispatchEvent(new Event('input', { bubbles: true }));
    });
    const drawing = box();
    click('Back');
    expect(host.querySelector('.portal-signature')).toBeNull();
    ink.mockClear();
    await submit();
    expect(name().value).toBe('Avery Sample');
    expect(useButton().disabled).toBe(false);
    expect(ink).toHaveBeenCalledWith(drawing, 0, 0);
  });

  const setInput = (input: HTMLInputElement, value: string) => act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const nameInput = () => host.querySelector<HTMLInputElement>('.portal-fields input')!;
  /** Everything on page one, the signature on page two, and an ordinary upload beside it. */
  const paged = (more: Record<string, unknown> = {}, strict = false) => {
    const example = eventRegistrationExample();
    const definition = intakeDefinitionSchema.parse({ ...example.definition,
      pages: [{ id: 'one', title: 'One' }, { id: 'two', title: 'Two' }],
      fields: [...example.definition.fields.map((field) => ({ ...field, pageId: 'one' })),
        { id: 'mark', fmFieldName: 'Mark', label: 'Your signature', kind: 'file', signature: true, pageId: 'two' },
        { id: 'cv', fmFieldName: 'CV', label: 'Your CV', kind: 'file', pageId: 'two' }], ...more });
    const layout = withMark(example.layout);
    const cv = { ...layout.objects.at(-1)!, id: 'b1111111-1111-4111-8111-0000000000fe', name: 'CV', fmFieldName: 'CV' } as never;
    const form = React.createElement(IntakeForm, { definition, mode: 'filemaker', layout: { ...layout, objects: [...layout.objects, cv] } });
    act(() => root.render(strict ? React.createElement(React.StrictMode, null, form) : form));
  };
  const serve = (upload: () => Response | Promise<Response>, page: unknown = { valid: true }) => vi.stubGlobal('fetch', vi.fn(async (url: unknown) =>
    String(url).includes('/upload') ? upload() : String(url).includes('/validate-page') ? Response.json(page, { status: (page as { valid: boolean }).valid ? 200 : 422 }) : accepted()));

  it('starts another submission on the first page, with empty file boxes', async () => {
    serve(() => Response.json({ token: 'cv-1' }));paged();fill();
    await submit();
    const file = () => host.querySelector<HTMLInputElement>('.portal-file input')!;
    const used = file();
    Object.defineProperty(used, 'files', { value: [new File(['x'], 'ann-cv.pdf')] });
    await act(async () => { used.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(host.textContent).toContain('ann-cv.pdf is ready');
    await submit();
    click('Register another attendee');
    expect(host.querySelector('.portal-file')).toBeNull();
    expect(nameInput().value).toBe('');
    fill();
    await submit();
    expect(file()).not.toBe(used);
    expect(host.textContent).not.toContain('ann-cv.pdf');
  });

  it('gives the next person a new file box on a form of one page', async () => {
    serve(() => Response.json({ token: 'cv-1' }));
    const example = eventRegistrationExample();
    const definition = intakeDefinitionSchema.parse({ ...example.definition,
      fields: [...example.definition.fields, { id: 'mark', fmFieldName: 'Mark', label: 'Your CV', kind: 'file' }] });
    act(() => root.render(React.createElement(IntakeForm, { definition, mode: 'filemaker', layout: withMark(example.layout) })));
    fill();
    const used = host.querySelector('.portal-file input');
    await submit();
    click('Register another attendee');
    expect(host.querySelector('.portal-file input')).not.toBe(used);
  });

  it('never hands an unused, hidden signature to the next person', async () => {
    answerUploads();
    const example = eventRegistrationExample();
    const definition = intakeDefinitionSchema.parse({ ...example.definition, fields: [...example.definition.fields,
      { id: 'mark', fmFieldName: 'Mark', label: 'Your signature', kind: 'file', signature: true, showWhen: { fieldId: example.definition.fields[0]!.id, equals: 'sign' } }] });
    act(() => root.render(React.createElement(IntakeForm, { definition, mode: 'filemaker', layout: withMark(example.layout) })));
    fill();
    setInput(nameInput(), 'sign');draw();
    setInput(nameInput(), 'Avery');
    await submit();
    click('Register another attendee');
    setInput(nameInput(), 'sign');
    expect(box()).toBeTruthy();
    expect(useButton().disabled).toBe(true);
  });

  it('drops the drawing with the page the answers no longer reach', async () => {
    serve(() => Response.json({ token: 'x' }));
    const example = eventRegistrationExample();
    const [name, email, session] = example.definition.fields;
    paged({ pages: [{ id: 'one', title: 'One', branch: { fieldId: session!.id, equals: 'Afternoon', targetPageId: 'three' } },
      { id: 'two', title: 'Two' }, { id: 'three', title: 'Three' }],
    fields: [{ ...email!, pageId: 'one' }, { ...session!, pageId: 'one' },
      { id: 'mark', fmFieldName: 'Mark', label: 'Your signature', kind: 'file', signature: true, pageId: 'two' },
      { ...name!, pageId: 'three' }] });
    change('Email address', 'sample@example.test');change('Workshop session', 'Morning');
    await submit();
    draw();
    click('Back');
    change('Workshop session', 'Afternoon');change('Workshop session', 'Morning');
    await submit();
    expect(box()).toBeTruthy();
    expect(useButton().disabled).toBe(true);
  });

  it('never lets the upload of an old drawing replace a new one', async () => {
    let arrive!: (response: Response) => void;
    serve(() => new Promise<Response>((done) => { arrive = done; }));paged();fill();
    await submit();
    draw();
    await act(async () => useButton().click());
    click('Back');
    await submit();
    click('Clear');draw();
    await act(async () => arrive(Response.json({ token: 'old-one' })));
    expect(host.querySelector('.portal-signature img')).toBeNull();
    expect(useButton().disabled).toBe(false);
  });

  it('sends nothing for a box the visitor has already left', async () => {
    let picture!: BlobCallback;
    vi.mocked(HTMLCanvasElement.prototype.toBlob).mockImplementation((done) => { picture = done; });
    serve(() => Response.json({ token: 'late' }));paged();fill();
    await submit();
    draw();
    act(() => useButton().click());
    click('Back');
    await act(async () => picture(new Blob(['png'], { type: 'image/png' })));
    expect(uploads()).toHaveLength(0);
  });

  it('keeps saying what to do with a drawing when the server also finds the page unfinished', async () => {
    serve(() => Response.json({ token: 'x' }));
    const fields = eventRegistrationExample().definition.fields;
    paged({ pages: ['one', 'two', 'three'].map((id) => ({ id, title: id })), fields: [
      ...fields.slice(0, -1).map((field) => ({ ...field, pageId: 'one' })),
      { id: 'mark', fmFieldName: 'Mark', label: 'Your signature', kind: 'file', signature: true, required: true, pageId: 'two' },
      { ...fields.at(-1)!, pageId: 'three' }] });
    fill();
    await submit();
    draw();
    serve(() => Response.json({ token: 'x' }), { valid: false, errors: [{ fieldId: 'mark', code: 'required', message: 'This field is required.' }] });
    await submit();
    expect(host.textContent).toContain('Use this signature” first');
    expect(host.textContent).not.toContain('This field is required.');
  });

  it('keeps the drawing under the development checks that start every part twice', async () => {
    serve(() => Response.json({ token: 'x' }));paged({}, true);fill();
    await submit();
    draw();
    click('Back');
    await submit();
    expect(useButton().disabled).toBe(false);
  });
});
