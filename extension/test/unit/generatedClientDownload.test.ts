import { mkdtemp, readFile, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { runInNewContext } from 'vm';
import * as ts from 'typescript6';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TypeGenService } from '../../src/services/typeGenService';

interface DownloadedFile {
  fileName: string;
  contentType: string;
  content: Uint8Array;
}

interface GeneratedClient {
  downloadContainer(containerUrl: string, options?: { maxBytes?: number }): Promise<DownloadedFile>;
}

interface Captured {
  url: string;
  headers: Record<string, string>;
  redirect: string | undefined;
}

function capturingFetch(response: () => Response, seen: Captured[]): typeof globalThis.fetch {
  return async (url, init) => {
    seen.push({
      url: String(url),
      headers: (init?.headers ?? {}) as Record<string, string>,
      redirect: init?.redirect
    });
    return response();
  };
}

describe('the generated client and container downloads', () => {
  let root: string;
  let makeClient: (fetch: typeof globalThis.fetch) => GeneratedClient;
  let clientSource: string;
  let typesSource: string;
  let readmeSource: string;
  let artifacts: { typesPath: string; clientPath: string; readmePath: string };

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'fm-client-download-'));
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
    runInNewContext(compiled.outputText, { exports, FormData, Blob, TextEncoder, btoa, URL });
    makeClient = (fetch) =>
      new exports.FileMakerDataApiClient!({
        serverUrl: 'https://fm.example',
        database: 'DB',
        token: 'tok-abc',
        fetch
      });
  });
  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const okBytes = () =>
    new Response(new Uint8Array([112, 105, 120]), {
      status: 200,
      headers: { 'content-type': 'image/png' }
    });

  it('downloads the bytes with the session cookie and refuses redirects', async () => {
    const seen: Captured[] = [];
    const client = makeClient(capturingFetch(okBytes, seen));

    const file = await client.downloadContainer(
      '/Streaming_SSL/MainDB/upload-1-photo.png?RCType=EmbeddedRCFileProcessor'
    );

    expect(seen[0]!.url).toBe(
      'https://fm.example/Streaming_SSL/MainDB/upload-1-photo.png?RCType=EmbeddedRCFileProcessor'
    );
    // The streaming route is not a Data API call: it authenticates with the cookie, and a
    // redirect is refused rather than followed.
    expect(seen[0]!.headers['Cookie']).toBe('X-FM-Data-Access-Token=tok-abc');
    expect(seen[0]!.headers['Authorization']).toBeUndefined();
    expect(seen[0]!.redirect).toBe('manual');
    expect(file.fileName).toBe('upload-1-photo.png');
    expect(file.contentType).toBe('image/png');
    expect(Array.from(file.content)).toEqual([112, 105, 120]);
  });

  it('takes the file name from the link, dots and all', () => {
    const seen: Captured[] = [];
    const client = makeClient(capturingFetch(okBytes, seen));

    return client.downloadContainer('/Streaming_SSL/MainDB/a..b%20report.pdf').then((file) => {
      // a..b report.pdf is a name: inner dots are not parent segments.
      expect(file.fileName).toBe('a..b report.pdf');
    });
  });

  it.each([
    ['an empty value', ''],
    ['a link outside the streaming route', '/fmi/data/vLatest/databases/DB/sessions'],
    ['a link to another server', 'https://evil.example/Streaming_SSL/MainDB/x.png'],
    ['a parent segment', '/Streaming_SSL/MainDB/../../etc/passwd'],
    ['a backslash', '/Streaming_SSL/MainDB\\x'],
    ['a control character', '/Streaming_SSL/MainDB/a\u0000b'],
    ['credentials in the link', 'https://user:pass@fm.example/Streaming_SSL/MainDB/x.png'],
    ['a non-http scheme', 'javascript:alert(1)'],
    ['a downgrade to http', 'http://fm.example/Streaming_SSL/MainDB/x.png']
  ])('refuses %s before any request', async (_label, value) => {
    const seen: Captured[] = [];
    const client = makeClient(capturingFetch(okBytes, seen));

    await expect(client.downloadContainer(value)).rejects.toThrow(
      /not a container file link the client can download/
    );
    expect(seen).toHaveLength(0);
  });

  it.each([
    [
      'a refused redirect',
      () => new Response(null, { status: 302, headers: { location: '/login.html' } }),
      /a redirect was refused/
    ],
    [
      'a browser-opaque redirect',
      () =>
        ({
          status: 0,
          type: 'opaqueredirect',
          ok: false,
          statusText: '',
          headers: new Headers()
        }) as unknown as Response,
      /a redirect was refused/
    ],
    [
      'an expired link (401)',
      () => new Response('Invalid token', { status: 401 }),
      /Re-read the record/
    ],
    ['a gone link (404)', () => new Response('Not found', { status: 404 }), /Re-read the record/]
  ])('reports %s as a link to re-read', async (_label, response, pattern) => {
    const client = makeClient(capturingFetch(response, []));

    await expect(
      client.downloadContainer('/Streaming_SSL/MainDB/upload-1-photo.png')
    ).rejects.toThrow(pattern);
  });

  it('stops a file larger than the downloading budget and cancels the transfer', async () => {
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2, 3, 4]));
        controller.enqueue(new Uint8Array([5, 6, 7, 8]));
      },
      cancel() {
        cancelled = true;
      }
    });
    const client = makeClient(capturingFetch(() => new Response(stream, { status: 200 }), []));

    await expect(
      client.downloadContainer('/Streaming_SSL/MainDB/upload-1-photo.png', { maxBytes: 2 })
    ).rejects.toThrow(/larger than the downloading budget \(2 bytes\)/);
    // The rest of the file is not read once the budget is passed.
    expect(cancelled).toBe(true);
  });

  it('keeps a 64 MiB budget when the caller names none', () => {
    // The README states the default in words; this holds the code to the same number.
    expect(clientSource).toMatch(/DEFAULT_DOWNLOAD_MAX_BYTES = 64 \* 1024 \* 1024/);
  });

  it('accepts a streaming route in any case', async () => {
    const seen: Captured[] = [];
    const client = makeClient(capturingFetch(okBytes, seen));

    await client.downloadContainer('/streaming_ssl/MainDB/x.png');

    expect(seen).toHaveLength(1);
  });

  it('declares the download types in the generated types', () => {
    expect(typesSource).toMatch(
      /export interface FileMakerDownloadOptions\s*{[^}]*maxBytes\?: number;/
    );
    expect(typesSource).toMatch(
      /export interface FileMakerDownloadedFile\s*{[^}]*content: Uint8Array;/
    );
  });

  it('tells the developer in the generated README how to use it', () => {
    expect(readmeSource).toMatch(/downloadContainer/);
    expect(readmeSource).toMatch(/a redirect is refused rather than followed/);
    expect(readmeSource).toMatch(/64 MiB by default/);
  });

  it('the generated client compiles with the download', async () => {
    const usagePath = join(root, 'usage.ts');
    await writeFile(
      usagePath,
      `import { FileMakerDataApiClient } from './client';
import type { FileMakerDownloadedFile } from './types';

const fetchImpl: typeof fetch = async () =>
  new Response(JSON.stringify({ response: {}, messages: [] }));

async function run(): Promise<void> {
  const client = new FileMakerDataApiClient({
    serverUrl: 'https://fm.local',
    database: 'TestDB',
    token: 'token',
    fetch: fetchImpl
  });
  const file: FileMakerDownloadedFile = await client.downloadContainer(
    'https://fm.local/Streaming_SSL/MainDB/x.png'
  );
  const name: string = file.fileName;
  const bytes: Uint8Array = file.content;
  await client.downloadContainer('/Streaming_SSL/MainDB/y.png', { maxBytes: 1024 });
  void name; void bytes;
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
