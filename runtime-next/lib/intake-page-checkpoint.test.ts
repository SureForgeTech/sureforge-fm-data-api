import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { intakePages, validateIntakeSubmission, type IntakeDefinition } from '@fmweb/shared';
import { previewIntakes } from './intake-registry';
import { eventRegistrationExample } from './registration-example';
import { POST } from '../app/api/intake/[id]/validate-page/route';
import type * as Deploy from './filemaker-deploy';
import { createDeployIntakeAdapter } from './filemaker-deploy';
import type * as DataApi from './filemaker-data-api';
import { dataApiRunScript } from './filemaker-data-api';

vi.mock('./filemaker-deploy', async (importOriginal) => ({
  ...(await importOriginal<typeof Deploy>()),
  createDeployIntakeAdapter: vi.fn(() => ({ createRecord: vi.fn(async () => ({ status: 'accepted' as const, receipt: 'fm-42' })) }))
}));
vi.mock('./filemaker-data-api', async (importOriginal) => ({
  ...(await importOriginal<typeof DataApi>()),
  dataApiRunScript: vi.fn(async () => 'completed' as const)
}));

const session = 's'.repeat(64);
const context = (id = 'event-registration') => ({ params: Promise.resolve({ id }) });

/** A two-page form: the first page asks who the visitor is, the second what they want. */
function pagedExample() {
  const example = eventRegistrationExample();
  const definition = {
    ...example.definition,
    schemaVersion: 9 as const,
    fields: example.definition.fields.map((field) =>
      ({ ...field, pageId: field.id === 'name' || field.id === 'email' ? 'page-1' : 'page-2' })),
    pages: [{ id: 'page-1', title: 'About you', description: '' }, { id: 'page-2', title: 'Your details', description: '' }]
  };
  return { ...example, definition: definition as unknown as IntakeDefinition };
}

/** A three-page form whose first page jumps straight to the third when the answer says so. */
function branchingExample() {
  const example = eventRegistrationExample();
  const definition = {
    ...example.definition,
    schemaVersion: 9 as const,
    fields: example.definition.fields.map((field) =>
      ({ ...field, pageId: field.id === 'name' || field.id === 'session' ? 'page-1'
        : field.id === 'email' ? 'page-2' : 'page-3' })),
    pages: [
      { id: 'page-1', title: 'About you', description: '', branch: { fieldId: 'session', equals: 'Afternoon', targetPageId: 'page-3' } },
      { id: 'page-2', title: 'Morning only', description: '' },
      { id: 'page-3', title: 'Your details', description: '' }
    ]
  };
  return { ...example, definition: definition as never };
}

function request(body: unknown, headers: Record<string, string> = {}) {
  return new NextRequest('http://127.0.0.1:3000/api/intake/event-registration/validate-page', {
    method: 'POST',
    headers: { host: '127.0.0.1:3000', origin: 'http://127.0.0.1:3000', cookie: `fmweb_preview=${session}`,
      'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body)
  });
}

beforeEach(() => {
  vi.stubEnv('FMWEB_PREVIEW_SESSION', session);
  vi.stubEnv('FMWEB_REGISTRATION_MODE', 'sample');
  vi.spyOn(previewIntakes, 'load').mockImplementation(async (id) => id === 'event-registration' ? pagedExample() : undefined);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe('the server check on a page the visitor is leaving', () => {
  it('refuses an invalid answer with the same errors the final submission gives', async () => {
    // The fail-before case: only the browser checked the page, so an invalid answer reached the
    // next page and the error appeared at the very end.
    const definition = pagedExample().definition;
    const values = { email: 'sample@example.test' };
    const response = await POST(request({ pageId: 'page-1', values }), context());

    expect(response.status).toBe(422);
    const body = await response.json() as { valid: boolean; errors: Array<{ fieldId?: string; code: string; message: string }> };
    expect(body.valid).toBe(false);
    // The same errors the final check gives for this page's own answers.
    const final = validateIntakeSubmission(definition, values);
    const pageFields = new Set(intakePages(definition).find((page) => page.id === 'page-1')!.fields.map((field) => field.id));
    const expected = final.valid ? [] : final.errors.filter((error) => !error.fieldId || pageFields.has(error.fieldId));
    expect(body.errors).toEqual(expected);
    expect(body.errors).toContainEqual({ fieldId: 'name', code: 'required', message: 'This field is required.' });
  });

  it('passes a valid page even when the next page is empty or wrong', async () => {
    // The fail-before case: the check that walked the whole form would hold a visitor back for
    // an answer they have not reached yet.
    const response = await POST(request({ pageId: 'page-1', values: { name: 'Ada', email: 'sample@example.test' } }), context());

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ valid: true });
  });

  it('never creates a record and never contacts FileMaker', async () => {
    const response = await POST(request({ pageId: 'page-1', values: { name: 'Ada', email: 'sample@example.test' } }), context());

    expect(response.status).toBe(200);
    expect(createDeployIntakeAdapter).not.toHaveBeenCalled();
    expect(dataApiRunScript).not.toHaveBeenCalled();
    const body = await response.json() as Record<string, unknown>;
    expect(body.receipt).toBeUndefined();
    expect(body.status).toBeUndefined();
  });

  it('follows the pages the answers actually reach', async () => {
    // The walk jumps over the second page when the answer says so: that page contributes
    // nothing to the write, so there is nothing on it to refuse - and the page the walk
    // reaches is the one that is checked.
    vi.spyOn(previewIntakes, 'load').mockResolvedValue(branchingExample());
    const skipped = await POST(request({ pageId: 'page-2', values: { name: 'Ada', session: 'Afternoon' } }), context());
    expect(skipped.status).toBe(200);
    expect(await skipped.json()).toEqual({ valid: true });

    const reached = await POST(request({ pageId: 'page-1', values: { name: 'Ada', session: 'Afternoon' } }), context());
    expect(reached.status).toBe(200);
    const missing = await POST(request({ pageId: 'page-1', values: { session: 'Afternoon' } }), context());
    expect(missing.status).toBe(422);
  });

  it('ignores what the browser claims about hidden fields', async () => {
    // A crafted request cannot declare a field hidden: the rules in the definition decide what
    // is hidden, from the answers. The email is shown while the name is Ada, so a request that
    // calls it hidden does not make it so - and the server still asks for it.
    const example = pagedExample();
    const ruled = {
      ...example.definition,
      fields: example.definition.fields.map((field) =>
        field.id === 'email' ? { ...field, showWhen: { fieldId: 'name', equals: 'Ada' } } : field)
    };
    vi.spyOn(previewIntakes, 'load').mockResolvedValue({ ...example, definition: ruled as unknown as IntakeDefinition });
    const claimed = await POST(request({ pageId: 'page-1', values: { name: 'Ada' }, hidden: ['email'] }), context());
    expect(claimed.status).toBe(422);
    expect(await claimed.json()).toMatchObject({ valid: false, errors: [{ fieldId: 'email', message: 'This field is required.' }] });

    // A field the rules really hide is not asked for, and a leftover value for it does not
    // hold the page either - exactly as at the final submission.
    const hidden = await POST(request({ pageId: 'page-1', values: { name: 'Grace', email: 'not-an-email' } }), context());
    expect(hidden.status).toBe(200);
    expect(await hidden.json()).toEqual({ valid: true });
  });

  it('refuses a page this form does not have', async () => {
    const response = await POST(request({ pageId: 'page-9', values: { name: 'Ada' } }), context());
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ valid: false, errors: [{ message: 'This form has no such page.' }] });
  });
});

describe('the request limits of the page check', () => {
  it('uses the limits the submission uses', async () => {
    const tooLarge = await POST(request(JSON.stringify({ pageId: 'page-1', values: { name: 'A'.repeat(33000) } })), context());
    expect(tooLarge.status).toBe(413);

    const notJson = await POST(request({ pageId: 'page-1', values: {} }, { 'content-type': 'text/plain' }), context());
    expect(notJson.status).toBe(415);

    const elsewhere = await POST(request({ pageId: 'page-1', values: {} }, { origin: 'http://evil.example' }), context());
    expect(elsewhere.status).toBe(403);

    const noSession = await POST(request({ pageId: 'page-1', values: {} }, { cookie: '' }), context());
    expect(noSession.status).toBe(401);

    const unknown = await POST(request({ pageId: 'page-1', values: {} }), context('no-such-form'));
    expect(unknown.status).toBe(404);

    const malformed = await POST(request('not json'), context());
    expect(malformed.status).toBe(400);

    const shapeless = await POST(request({ values: {} }), context());
    expect(shapeless.status).toBe(400);
  });
});
