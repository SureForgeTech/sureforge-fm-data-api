import { crc32, deflateSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import { intakeDefinitionSchema, INTAKE_SCHEMA_VERSION } from '@fmweb/shared';
import { fileSizeLimit, SIGNATURE_BYTES, signaturePicture, stageUpload, takeStaged } from './file-upload';
import { signaturePng } from './signature-fixture';

const definition = intakeDefinitionSchema.parse({
  schemaVersion: INTAKE_SCHEMA_VERSION, id: 'application', layoutId: '11111111-1111-4111-8111-111111111111',
  environmentId: 'development', title: 'Application',
  fields: [
    { id: 'name', fmFieldName: ' Full Name ', label: 'Your name', kind: 'text' },
    { id: 'cv', fmFieldName: 'CV', label: 'Your CV', kind: 'file', maxBytes: 1024, accept: ['.pdf', 'image/*'] },
    { id: 'views', fmFieldName: ' Bio ', label: 'Bio', kind: 'textarea' }
  ],
  views: { list: { fields: ['name'] } }
});
const file = (over: Record<string, unknown> = {}) => ({
  name: 'cv.pdf', type: 'application/pdf', bytes: Buffer.from('hello'), ...over
});

describe('a file the form accepts', () => {
  it('refuses what is larger or the wrong type - the developer set the bounds', () => {
    // The acceptance case: oversized and wrong-type files are refused on the server.
    expect(stageUpload(definition, 'cv', file({ bytes: Buffer.alloc(1025) }))).toMatchObject({ status: 'refused', reason: 'too-large' });
    expect(stageUpload(definition, 'cv', file({ name: 'cv.exe', type: 'application/x-msdownload' })))
      .toMatchObject({ status: 'refused', reason: 'wrong-type' });
    // A declared type that lies does not widen the door: the name's extension must fit too.
    expect(stageUpload(definition, 'cv', file({ name: 'cv.exe', type: 'application/pdf' })))
      .toMatchObject({ status: 'refused', reason: 'wrong-type' });
    // An image is allowed by the developer's type list; a field that is not a file never takes one.
    expect(stageUpload(definition, 'cv', file({ name: 'photo.png', type: 'image/png', bytes: Buffer.from('x') })))
      .toMatchObject({ status: 'ok' });
    // The review's own case: a name claiming one thing cannot ride a type claiming another.
    expect(stageUpload(definition, 'cv', file({ name: 'shell.php', type: 'image/png' })))
      .toMatchObject({ status: 'refused', reason: 'wrong-type' });
    expect(stageUpload(definition, 'name', file())).toMatchObject({ status: 'refused', reason: 'no-field' });
    // A name that could escape its place is refused before anything is stored.
    expect(stageUpload(definition, 'cv', file({ name: '../evil.pdf' }))).toMatchObject({ status: 'refused', reason: 'shaped' });
    expect(stageUpload(definition, 'cv', file({ name: 'a\r\nb.pdf' }))).toMatchObject({ status: 'refused', reason: 'shaped' });
  });

  it('holds its own store to its bounds', () => {
    // The expiry and the ceiling are the store's own rules: a stale token is gone, and the
    // staging area never grows without limit.
    const now = Date.now();
    const first = stageUpload(definition, 'cv', file(), now);
    expect(first.status).toBe('ok');
    if (first.status !== 'ok') return;
    expect(takeStaged(first.token, 'cv', definition.id, now + 10 * 60 * 1000)).toBeUndefined();
    // A name with no extension at all is shaped, not stored.
    // A name with no extension fits nothing the developer allows.
    expect(stageUpload(definition, 'cv', file({ name: 'README' }))).toMatchObject({ status: 'refused', reason: 'wrong-type' });
    expect(stageUpload(definition, 'cv', file({ name: 'x'.repeat(300) + '.pdf' }))).toMatchObject({ status: 'refused', reason: 'shaped' });
  });

  it('refuses a new upload when full and preserves all waiting files', async () => {
    vi.resetModules();
    const fresh = await import('./file-upload');
    const tokens: string[] = [];
    for (let index = 0; index < 50; index += 1) {
      const outcome = fresh.stageUpload(definition, 'cv', file({ name: `cv-${index}.pdf`, bytes: Buffer.from('x') }));
      expect(outcome.status).toBe('ok');
      if (outcome.status === 'ok') tokens.push(outcome.token);
    }
    expect(fresh.stageUpload(definition, 'cv', file())).toEqual({ status: 'refused', reason: 'full' });
    for (const token of tokens) expect(fresh.takeStaged(token, 'cv', definition.id)).toBeDefined();
    expect(fresh.stageUpload(definition, 'cv', file())).toMatchObject({ status: 'ok' });
  });

  it.each(['evil.exe.', 'evil.exe . ', 'page.html', 'page.htm', 'picture.svg', 'app.hta', 'app.vbs',
    'letter.DOCM', 'addin.xlam', 'shortcut.lnk', 'source.py', 'disk.iso', 'installer.pkg', 'page.xaml.xht', 'archive.mhtml', 'diagram.svgz'])(
    'blocks active content named %s even if the form accepts every file type', (name) => {
      const unrestricted = { ...definition, fields: definition.fields.map((field) => ({ ...field, accept: undefined })) };
      expect(stageUpload(unrestricted, 'cv', file({ name }))).toEqual({ status: 'refused', reason: 'wrong-type' });
    }
  );

  it('still accepts ordinary office files and allows explicitly listed extensions', () => {
    const withAccept = (accept?: string[]) => ({ ...definition,
      fields: definition.fields.map((field) => field.kind === 'file' ? { ...field, accept } : field) });
    expect(stageUpload(withAccept(), 'cv', file({ name: 'letter.docx' }))).toMatchObject({ status: 'ok' });
    expect(stageUpload(withAccept(['text/*']), 'cv', file({ name: 'data.xml', type: 'text/xml' })))
      .toEqual({ status: 'refused', reason: 'wrong-type' });
    expect(stageUpload(withAccept(['.xml']), 'cv', file({ name: 'data.xml', type: 'text/xml' }))).toMatchObject({ status: 'ok' });
  });

  it('allows explicitly listed active-content extensions while keeping the executable block', () => {
    const svg = file({ name: 'picture.SVG', type: 'image/svg+xml' });
    const html = file({ name: 'page.html', type: 'text/html' });
    const directory = {
      ...definition,
      fields: definition.fields.map((field) => field.id === 'cv' ? { ...field, accept: ['.svg', '.html', '.exe', '.vbs'] } : field)
    };

    expect(stageUpload(definition, 'cv', svg)).toEqual({ status: 'refused', reason: 'wrong-type' });
    expect(stageUpload(directory, 'cv', svg)).toMatchObject({ status: 'ok' });
    expect(stageUpload(directory, 'cv', html)).toMatchObject({ status: 'ok' });
    for (const name of ['program.exe', 'script.vbs']) {
      expect(stageUpload(directory, 'cv', file({ name }))).toEqual({ status: 'refused', reason: 'wrong-type' });
    }
  });

  it('is staged once for one field and never served from here', () => {
    // The token is what the submission carries; the bytes leave only through the write path.
    const outcome = stageUpload(definition, 'cv', file());
    expect(outcome.status).toBe('ok');
    if (outcome.status !== 'ok') return;
    // The token is unguessable and the file is consumed once, by the field it was staged for.
    expect(outcome.token).toMatch(/^[0-9a-f]{48}$/);
    expect(takeStaged(outcome.token, 'cv', definition.id)?.name).toBe('cv.pdf');
    expect(takeStaged(outcome.token, 'cv', definition.id)).toBeUndefined();
    // A token for one field never opens another's file.
    const again = stageUpload(definition, 'cv', file());
    if (again.status === 'ok') expect(takeStaged(again.token, 'name', definition.id)).toBeUndefined();
  });

  it('keeps the file off the public record pages by the contract itself', () => {
    // The acceptance case: uploaded files are never publicly readable. The contract refuses a
    // file field in a record view, so no allowlist can ever name one.
    expect(() => intakeDefinitionSchema.parse({
      ...definition, views: { list: { fields: ['cv'] } }
    })).toThrow(/cannot be shown on a record page/);
  });
});

describe('the file reaches its container field', () => {
  it('travels to the record the write created, through the deployment account', async () => {
    // The bytes leave through the server's own account, after the record stands - never
    // through the browser and never on a public page.
    const { deployIntakeFiles } = await import('./filemaker-deploy');
    const seen: Array<{ url: string; body?: unknown }> = [];
    const fetchFn = (async (url: string | URL | Request, init?: RequestInit) => {
      seen.push({ url: String(url), ...(init?.body ? { body: init.body } : {}) });
      if (String(url).endsWith('/sessions')) {
        return new Response(JSON.stringify({ response: { token: 'sess' }, messages: [{ code: '0', message: 'OK' }] }), { status: 200 });
      }
      return new Response(JSON.stringify({ messages: [{ code: '0', message: 'OK' }] }), { status: 200 });
    }) as unknown as typeof fetch;
    const ok = await deployIntakeFiles({ endpoint: 'https://fm.example.invalid/fmi/data/vLatest', database: 'App', username: 'u', password: 'p' },
      'Applications', 'fm-1001', [{ fieldName: 'CV', name: 'cv.pdf', type: 'application/pdf', bytes: Buffer.from('hello') }], fetchFn);
    expect(ok).toBe(true);
    const upload = seen.find((call) => call.url.includes('/containers/CV'));
    expect(upload?.url).toContain('/records/1001/containers/CV');
    const part = (upload?.body as FormData).get('upload') as File;
    expect(part.name).toBe('cv.pdf');
    expect(await part.text()).toContain('hello');
    // The receipt this module writes is the only thing that names the record.
    expect(await deployIntakeFiles({ endpoint: 'https://fm.example.invalid/fmi/data/vLatest', database: 'App', username: 'u', password: 'p' },
      'Applications', 'not-our-receipt', [], fetchFn)).toBe(false);
  });
});

describe('the approved script call', () => {
  it('runs the named script on the record, through the deployment account', async () => {
    const { dataApiRunScript } = await import('./filemaker-data-api');
    const { resetDataApiSessions } = await import('./filemaker-data-api');
    resetDataApiSessions();
    const seen: Array<{ url: string; method?: string; body?: string }> = [];
    const fetchFn = (async (url: string | URL | Request, init?: RequestInit) => {
      seen.push({ url: String(url), method: init?.method, ...(typeof init?.body === 'string' ? { body: init.body } : {}) });
      const payload = String(url).endsWith('/sessions')
        ? { response: { token: 'sess' }, messages: [{ code: '0', message: 'OK' }] }
        : { response: { scriptResult: 'ok', scriptError: '0' }, messages: [{ code: '0', message: 'OK' }] };
      return new Response(JSON.stringify(payload), { status: 200 });
    }) as unknown as typeof fetch;
    const config = { endpoint: 'https://fm.example.invalid/fmi/data/vLatest', database: 'App', username: 'u', password: 'p' };
    expect(await dataApiRunScript(config, 'Applications', 'After submission', 'fm-1001 & copy', fetchFn)).toBe('completed');
    const call = seen.find((entry) => entry.url.includes('/script/After%20submission'));
    expect(call).toBeTruthy();
    expect(call).toMatchObject({ method: 'GET' });
    expect(call!.body).toBeUndefined();
    expect(new URL(call!.url).searchParams.get('script.param')).toBe('fm-1001 & copy');
    // A refusal is a refusal - the caller turns it into a note, never a lost record.
    resetDataApiSessions();
    const refused = (async () => new Response(JSON.stringify({ messages: [{ code: '9', message: 'no' }] }), { status: 200 })) as unknown as typeof fetch;
    expect(await dataApiRunScript(config, 'Applications', 'After submission', 'fm-1002', refused)).toBe('failed');
    resetDataApiSessions();
    const scriptFailed: typeof fetch = async (url, init) => String(url).endsWith('/sessions')
      ? fetchFn(url, init)
      : Response.json({ response: { scriptError: '401' }, messages: [{ code: '0' }] });
    expect(await dataApiRunScript(config, 'Applications', 'After submission', 'fm-1003', scriptFailed)).toBe('failed');

    const timedOut = vi.fn<typeof fetch>(async (url, init) => {
      if (String(url).endsWith('/sessions')) return fetchFn(url, init);
      const signal = init?.signal;
      if (!signal) throw new Error('The script request must be bounded.');
      return new Promise<Response>((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    });
    expect(await dataApiRunScript(config, 'Applications', 'After submission', 'fm-1004', timedOut, 10)).toBe('timed_out');
    expect(timedOut).toHaveBeenCalledTimes(1);
  });
});

describe('upload time limit', () => {
  it('allows 30 seconds plus one second per 128 KiB the field allows', async () => {
    const { uploadReadTimeoutMs } = await import('./file-upload');
    expect(uploadReadTimeoutMs(0)).toBe(30_000);
    expect(uploadReadTimeoutMs(2 * 1024 * 1024)).toBe(46_000);
    expect(uploadReadTimeoutMs(10 * 1024 * 1024 + 4096)).toBe(111_000);
  });
});

describe('a signature', () => {
  const form = intakeDefinitionSchema.parse({ ...definition, views: undefined,
    fields: [...definition.fields, { id: 'mark', fmFieldName: 'Mark', label: 'Signature', kind: 'file', signature: true }] });
  const sign = (bytes: Uint8Array) => stageUpload(form, 'mark', { name: 'my name.txt', type: 'text/plain', bytes });
  it('keeps a real picture under a name of its own', () => {
    const staged = sign(signaturePng());
    if (staged.status !== 'ok') throw new Error(staged.reason);
    expect(takeStaged(staged.token, 'mark', form.id)).toMatchObject({ name: 'signature.png', type: 'image/png' });
    expect(fileSizeLimit(form.fields.at(-1)!)).toBe(SIGNATURE_BYTES);
  });
  it('refuses anything that is not one whole small picture', () => {
    const png = signaturePng();
    const huge = Buffer.from(png);
    // The same picture with other bytes where the pixels go, and every checksum right.
    const pixels = (data: Buffer): Buffer => {
      const body = Buffer.concat([Buffer.from('IDAT'), data]);
      const size = Buffer.alloc(4), check = Buffer.alloc(4);
      size.writeUInt32BE(data.length);check.writeUInt32BE(crc32(body));
      return Buffer.concat([png.subarray(0, 33), size, body, check, png.subarray(png.length - 12)]);
    };
    const chunk = (kind: string, data: Buffer): Buffer => {
      const body = Buffer.concat([Buffer.from(kind), data]);
      const size = Buffer.alloc(4), check = Buffer.alloc(4);
      size.writeUInt32BE(data.length);check.writeUInt32BE(crc32(body));
      return Buffer.concat([size, body, check]);
    };
    const inserted = (part: Buffer): Buffer => Buffer.concat([png.subarray(0, 33), part, png.subarray(33)]);
    // The picture's own description with one value changed: bit depth at 8, interlacing at 12.
    const described = (at: number, value: number): Buffer => {
      const header = Buffer.from(png.subarray(16, 29));
      header[at] = value;
      return Buffer.concat([png.subarray(0, 8), chunk('IHDR', header), png.subarray(33)]);
    };
    const wrongCheck = chunk('tEXt', Buffer.from('note'));
    wrongCheck[wrongCheck.length - 1]! ^= 1;
    // A note a viewer may skip is fine, so the refusals below are about what they name.
    expect(signaturePicture(inserted(chunk('tEXt', Buffer.from('note'))))).toBe(true);
    expect(signaturePicture(described(12, 0))).toBe(true);
    const flipped = Buffer.from(png);
    flipped[45]! ^= 1;
    huge.writeUInt32BE(50000, 16);
    for (const [name, bytes] of Object.entries({
      text: Buffer.from('<script>alert(1)</script>'.repeat(4)), cut: png.subarray(0, png.length - 4),
      trailing: Buffer.concat([png, Buffer.from('<script>')]), huge, header: png.subarray(0, 33),
      noPixels: pixels(Buffer.alloc(0)), notPacked: pixels(Buffer.from('not compressed')), short: pixels(deflateSync(Buffer.alloc(31))),
      bomb: pixels(deflateSync(Buffer.alloc(5_000_000))), badFilter: pixels(deflateSync(Buffer.alloc(310, 9))), flipped,
      wrongCheck: inserted(wrongCheck), mustUnderstand: inserted(chunk('ABCD', Buffer.from('x'))),
      sixteenBit: described(8, 16), interlaced: described(12, 1), empty: Buffer.alloc(0)
    })) {
      expect(signaturePicture(bytes), name).toBe(false);
      expect(sign(bytes).status, name).toBe('refused');
    }
    expect(sign(Buffer.alloc(SIGNATURE_BYTES + 1))).toMatchObject({ status: 'refused', reason: 'too-large' });
  });
});
