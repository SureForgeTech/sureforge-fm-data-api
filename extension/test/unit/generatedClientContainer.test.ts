import { mkdtemp, readFile, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { runInNewContext } from 'vm';
import * as ts from 'typescript6';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TypeGenService } from '../../src/services/typeGenService';

interface GeneratedClient {
  uploadContacts(
    recordId: string,
    field: string,
    file: Blob,
    fileName: string,
    options?: { modId?: string; repetition?: number }
  ): Promise<void>;
}

interface Captured {
  url: string;
  method: string;
  body: unknown;
  headers: Record<string, string>;
}

function capturingFetch(
  response: unknown,
  seen: Captured[],
  status = 200
): typeof globalThis.fetch {
  return async (url, init) => {
    seen.push({
      url: String(url),
      method: init?.method ?? 'GET',
      body: init?.body ?? undefined,
      headers: (init?.headers ?? {}) as Record<string, string>
    });
    return new Response(JSON.stringify(response), { status });
  };
}

const OK = { code: '0', message: 'OK' };

describe('the generated client and container uploads', () => {
  let root: string;
  let makeClient: (fetch: typeof globalThis.fetch) => GeneratedClient;
  let clientSource: string;
  let typesSource: string;
  let readmeSource: string;
  let artifacts: { typesPath: string; clientPath: string; readmePath: string };

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'fm-client-container-'));
    const schema = {
      supported: true,
      fromCache: false,
      fields: [{ name: 'Name', type: 'normal', result: 'text' }],
      metadata: {}
    };
    const service = new TypeGenService(
      { getLayoutSchema: async () => schema } as never,
      {} as never,
      { debug() {}, info() {}, warn() {}, error() {} }
    );
    artifacts = await service.generateTypeScriptClient(
      { id: 'p', name: 'Test', database: 'DB' } as never,
      ['Contacts'],
      root
    );
    clientSource = await readFile(artifacts.clientPath, 'utf8');
    typesSource = await readFile(artifacts.typesPath, 'utf8');
    readmeSource = await readFile(artifacts.readmePath, 'utf8');
    const compiled = ts.transpileModule(clientSource, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }
    });
    const exports: Record<string, new (config: unknown) => GeneratedClient> = {};
    // The vm sandbox has only ECMAScript built-ins; Node 18 and browsers provide these.
    runInNewContext(compiled.outputText, { exports, FormData, Blob, TextEncoder, btoa });
    makeClient = (fetch) =>
      new exports.FileMakerDataApiClient!({
        serverUrl: 'https://fm.example',
        database: 'DB',
        token: 'token',
        fetch
      });
  });
  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('sends the file in the part the Data API names', async () => {
    const seen: Captured[] = [];
    const client = makeClient(capturingFetch({ response: {}, messages: [OK] }, seen));
    const file = new Blob(['pixels'], { type: 'image/png' });

    const result = await client.uploadContacts('1', 'Photo', file, 'photo.png');

    // The server answers with an empty response, so the call returns nothing.
    expect(result).toBeUndefined();
    expect(seen[0]!.method).toBe('POST');
    expect(seen[0]!.url).toBe(
      'https://fm.example/fmi/data/vLatest/databases/DB/layouts/Contacts/records/1/containers/Photo'
    );
    const form = seen[0]!.body as FormData;
    expect(form).toBeInstanceOf(FormData);
    const part = form.get('upload') as Blob;
    expect(part).toBeInstanceOf(Blob);
    expect(await part.text()).toBe('pixels');
    expect(form.get('upload') instanceof File ? (form.get('upload') as File).name : '').toBe(
      'photo.png'
    );
  });

  it('lets fetch write the multipart Content-Type', async () => {
    // The boundary belongs to the body: a Content-Type forced to application/json would make the
    // server refuse the upload (415). The generated request leaves the header to fetch.
    const seen: Captured[] = [];
    const client = makeClient(capturingFetch({ response: {}, messages: [OK] }, seen));

    await client.uploadContacts('1', 'Photo', new Blob(['x']), 'a.txt');

    expect(seen[0]!.headers['Content-Type']).toBeUndefined();
    const request = new Request(seen[0]!.url, {
      method: 'POST',
      body: seen[0]!.body as FormData,
      headers: seen[0]!.headers
    });
    expect(request.headers.get('content-type')).toMatch(/^multipart\/form-data; boundary=/);
  });

  it('sends the record version and one repetition when given', async () => {
    const seen: Captured[] = [];
    const client = makeClient(capturingFetch({ response: {}, messages: [OK] }, seen));

    await client.uploadContacts('1', 'Photo', new Blob(['x']), 'a.txt', {
      modId: '7',
      repetition: 2
    });

    expect(seen[0]!.url).toBe(
      'https://fm.example/fmi/data/vLatest/databases/DB/layouts/Contacts/records/1/containers/Photo/2?modId=7'
    );
  });

  it('sends neither when not given', async () => {
    const seen: Captured[] = [];
    const client = makeClient(capturingFetch({ response: {}, messages: [OK] }, seen));

    await client.uploadContacts('1', 'Photo', new Blob(['x']), 'a.txt');

    expect(seen[0]!.url).toBe(
      'https://fm.example/fmi/data/vLatest/databases/DB/layouts/Contacts/records/1/containers/Photo'
    );
    expect(seen[0]!.url).not.toMatch(/modId/);
  });

  it('reports a refused overwrite as the error it is', async () => {
    const client = makeClient(
      capturingFetch(
        { response: {}, messages: [{ code: '306', message: 'Record has changed' }] },
        [],
        400
      )
    );

    await expect(
      client.uploadContacts('1', 'Photo', new Blob(['x']), 'a.txt', { modId: '7' })
    ).rejects.toMatchObject({ name: 'FileMakerDataApiError', code: '306' });
  });

  it('reports a repetition the field does not have', async () => {
    const client = makeClient(
      capturingFetch(
        { response: {}, messages: [{ code: '960', message: 'Parameter is invalid' }] },
        [],
        400
      )
    );

    await expect(
      client.uploadContacts('1', 'Photo', new Blob(['x']), 'a.txt', { repetition: 9 })
    ).rejects.toMatchObject({ name: 'FileMakerDataApiError', code: '960' });
  });

  it('declares the option in the generated types', () => {
    expect(typesSource).toMatch(
      /export interface FileMakerUploadOptions\s*{[^}]*modId\?: string;[^}]*repetition\?: number;/
    );
  });

  it('tells the developer in the generated README how to use it', () => {
    expect(readmeSource).toMatch(/upload/);
    expect(readmeSource).toMatch(/part the Data API names/);
    // The upload's counterpart is the download: the README explains both halves.
    expect(readmeSource).toMatch(/downloadContainer/);
  });

  it('the generated client compiles with the upload', async () => {
    const usagePath = join(root, 'usage.ts');
    await writeFile(
      usagePath,
      `import { FileMakerDataApiClient } from './client';

const fetchImpl: typeof fetch = async () =>
  new Response(JSON.stringify({ response: {}, messages: [] }));

async function run(): Promise<void> {
  const client = new FileMakerDataApiClient({
    serverUrl: 'https://fm.local',
    database: 'TestDB',
    token: 'token',
    fetch: fetchImpl
  });
  const file: Blob = new Blob(['x'], { type: 'text/plain' });
  await client.uploadContacts('1', 'Photo', file, 'a.txt');
  await client.uploadContacts('1', 'Photo', file, 'a.txt', { modId: '7', repetition: 2 });
}

void run;
`,
      'utf8'
    );

    const program = ts.createProgram([artifacts.typesPath, artifacts.clientPath, usagePath], {
      noEmit: true,
      strict: true,
      target: ts.ScriptTarget.ES2020,
      module: ts.ModuleKind.CommonJS,
      moduleResolution: ts.ModuleResolutionKind.Node10,
      ignoreDeprecations: '6.0',
      lib: ['lib.es2020.d.ts', 'lib.dom.d.ts'],
      types: [],
      skipLibCheck: true
    });
    const diagnostics = ts.getPreEmitDiagnostics(program);
    expect(diagnostics.map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'))).toEqual(
      []
    );
  }, 30_000);
});
