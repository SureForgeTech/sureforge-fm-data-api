import { createHash, randomUUID } from 'crypto';
import { execFileSync } from 'child_process';
import { createRequire } from 'module';
import type * as FsPromises from 'fs/promises';
import { readdirSync, readFileSync } from 'fs';
import {
  chmod,
  link,
  lstat,
  mkdtemp,
  mkdir,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  writeFile
} from 'fs/promises';
import { tmpdir } from 'os';
import path from 'path';
import { pathToFileURL } from 'url';

import nock from 'nock';
import * as vscode from 'vscode';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>();
  return { ...actual, readFile: vi.fn(actual.readFile) };
});

import { eventRegistrationExample } from '@fmweb/shared';
import { standardFieldSize } from '@fmweb/shared/dist/field-standards';
import { createBlankLayout } from '../../src/fmweb/layoutSchema';
import { FmBridgeServer } from '../../src/services/fmBridgeServer';
import { FmWebIntakeService } from '../../src/services/fmWebIntakeService';
import { changePortalRelease } from '../../src/services/fmWebReleases';
import { FmWebProjectService } from '../../src/services/fmWebProjectService';
import {
  FmWebRuntimeGenerator,
  MANAGED_TEMPLATE_FILES,
  RUNTIME_TEMPLATE_VERSION,
  RuntimeTemplateUnavailableError,
  SHIPPED_MARKED_HASHES,
  SHIPPED_SHARED_HASHES,
  decideManagedRefresh,
  isExpectedPreviewDirectory,
  normalizedHash,
  toPosixRelative,
  writeManagedFile
} from '../../src/services/fmWebRuntimeGenerator';

const extensionDir = path.resolve(__dirname, '../..');

async function expectedMarkedTemplate(file: string): Promise<string> {
  const source = await readFile(path.join(extensionDir, '..', 'runtime-next', file), 'utf8');
  return source.replace(
    'fmweb-managed: runtime template v27',
    `fmweb-managed: runtime template v${RUNTIME_TEMPLATE_VERSION}`
  );
}

const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };

// 41 of the 78 tests here call generateRuntimeAppTemplate(), which takes hundreds of milliseconds on
// a fast machine and far longer on a loaded one; the Windows cross-platform job failed a 280 ms test
// in this file at vitest's 5 s default. The file gets the same explicit budget as its slowest test
// rather than only the one that happened to fail. That also raises the ceiling for the two tests
// that spawn a child process or open a loopback socket. vi.setConfig is scoped to this file.
vi.setConfig({ testTimeout: 30_000 });

describe('FM Web runtime template', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'fmweb-template-'));
  });

  afterEach(async () => {
    nock.disableNetConnect();
    await rm(dir, { recursive: true, force: true });
  });

  function generator(
    extensionRoot = extensionDir,
    trusted = true,
    generated = dir
  ): FmWebRuntimeGenerator {
    return new FmWebRuntimeGenerator(
      { extensionUri: { fsPath: extensionRoot } } as never,
      {
        isWorkspaceTrusted: () => trusted,
        getGeneratedDirPath: () => generated,
        getProjectRoot: () => path.dirname(dir),
        ensureProjectInitialized: async () => undefined
      } as never,
      logger
    );
  }

  it.each([
    ['app\\layouts\\[id]\\page.tsx', 'app/layouts/[id]/page.tsx'],
    ['shared/src\\index.ts', 'shared/src/index.ts'],
    [' app / Exact field.ts ', ' app / Exact field.ts ']
  ])('normalizes preview separators without changing names: %s', (input, expected) => {
    expect(toPosixRelative(input)).toBe(expected);
  });

  it('compares directory prefixes across separators without matching sibling names', () => {
    const expected = ['app/layouts/[id]/page.tsx', 'shared\\src\\index.ts'];
    expect(isExpectedPreviewDirectory('app\\layouts', expected)).toBe(true);
    expect(isExpectedPreviewDirectory('shared/src', expected)).toBe(true);
    expect(isExpectedPreviewDirectory('app/layout', expected)).toBe(false);
    expect(isExpectedPreviewDirectory('app/layouts/[id]/page.tsx', expected)).toBe(false);
  });

  it('uses forward-slash keys and comparisons when directory walks return Windows relative paths', async () => {
    const relative = path.relative;
    const windowsRelative = vi
      .spyOn(path, 'relative')
      .mockImplementation((from, to) => relative(from, to).replace(/\//g, '\\'));
    try {
      const gen = generator();
      const summary = await gen.generateRuntimeAppTemplate();
      expect(summary.created).toContain('lib/runtime-data.ts');
      expect(summary.created).toContain('shared/src/index.ts');
      expect(summary.created.every((name) => !name.includes('\\'))).toBe(true);
      const files = await gen.previewTemplateFiles();
      expect(files.has('lib/runtime-data.ts')).toBe(true);
      expect(files.has('shared/src/index.ts')).toBe(true);
      expect([...files.keys()].every((name) => !name.includes('\\'))).toBe(true);
      expect(await gen.inspectPreviewFiles()).toEqual([]);
      await writeFile(path.join(gen.getGeneratedRuntimeRoot(), 'app', 'evil.ts'), 'attacker');
      expect(await gen.inspectPreviewFiles()).toEqual(['app/evil.ts']);
    } finally {
      windowsRelative.mockRestore();
    }
  });

  it('A5 lists repository execution inputs even with an unchanged package.json', async () => {
    const gen = generator();
    await gen.generateRuntimeAppTemplate();
    const root = gen.getGeneratedRuntimeRoot();
    for (const file of [
      '.npmrc',
      'package-lock.json',
      'yarn.lock',
      'pnpm-lock.yaml',
      '.env.production',
      'app/evil.ts'
    ]) {
      await writeFile(path.join(root, file), 'attacker');
    }
    await mkdir(path.join(root, 'node_modules'));
    await writeFile(path.join(root, 'next.config.ts'), 'attacker');
    await writeFile(path.join(dir, '.npmrc'), 'script-shell=./evil.sh');
    const files = await gen.inspectPreviewFiles();
    for (const file of [
      '.npmrc',
      'package-lock.json',
      'yarn.lock',
      'pnpm-lock.yaml',
      '.env.production',
      'app/evil.ts',
      'next.config.ts'
    ])
      expect(files).toContain(file);
    expect(files).not.toContain('node_modules');
    expect(files).not.toContain('../.npmrc');
    expect(await readFile(path.join(dir, '.npmrc'), 'utf8')).toBe('script-shell=./evil.sh');
  });

  it('omits dependencies and build output from inspection and preserves them during regeneration', async () => {
    const gen = generator();
    await gen.generateRuntimeAppTemplate();
    const root = gen.getGeneratedRuntimeRoot();
    for (const folder of ['node_modules', '.next']) {
      await mkdir(path.join(root, folder));
      await writeFile(path.join(root, folder, 'keep'), 'user build output');
    }
    await writeFile(path.join(root, 'user-file'), 'review me');
    expect(await gen.inspectPreviewFiles()).toEqual(['user-file']);
    await gen.removePreviewFiles(['user-file']);
    await gen.generateRuntimeAppTemplate();
    for (const folder of ['node_modules', '.next']) {
      expect(await readFile(path.join(root, folder, 'keep'), 'utf8')).toBe('user build output');
      vi.spyOn(gen, 'inspectPreviewFiles').mockResolvedValueOnce([folder]);
      await expect(gen.removePreviewFiles([folder])).rejects.toThrow(
        'Cannot remove dependency or build folders'
      );
    }
  });

  it('keeps lockfiles, environment files and nested dependency or build folders out of regeneration', async () => {
    const gen = generator();
    await gen.generateRuntimeAppTemplate();
    const root = gen.getGeneratedRuntimeRoot();
    const lockfiles = [
      'package-lock.json',
      'yarn.lock',
      'pnpm-lock.yaml',
      'npm-shrinkwrap.json',
      'bun.lockb'
    ];
    const protectedFiles = [
      ...lockfiles,
      ...lockfiles.map((name) => `custom/${name}`),
      '.env.production',
      'custom/.env.local',
      'custom/.next/keep',
      'custom/node_modules/keep'
    ];
    for (const name of protectedFiles) {
      await mkdir(path.dirname(path.join(root, name)), { recursive: true });
      await writeFile(path.join(root, name), 'preserve this');
    }
    await mkdir(path.join(root, 'unexpected', 'nested'), { recursive: true });
    // A literal backslash is part of a filename on POSIX.
    if (path.sep === '/')
      await writeFile(path.join(root, 'custom', 'archive\\readme.txt'), 'review this');
    await Promise.all(
      Array.from({ length: 40 }, async (_, index) => {
        await writeFile(path.join(root, 'custom', `unprotected-${index}.ts`), 'review this');
        await writeFile(
          path.join(root, 'unexpected', 'nested', `unprotected-${index}.ts`),
          'review this'
        );
      })
    );
    const files = await gen.inspectPreviewFiles({ forRegeneration: true });
    expect(files).toEqual(['custom', 'unexpected']);
    await gen.removePreviewFiles(files);
    expect((await readdir(path.join(root, 'custom'))).sort()).toEqual(
      [...lockfiles, '.env.local', '.next', 'node_modules'].sort()
    );
    await expect(lstat(path.join(root, 'unexpected'))).rejects.toMatchObject({ code: 'ENOENT' });
    for (const name of protectedFiles)
      expect(await readFile(path.join(root, name), 'utf8')).toBe('preserve this');
    for (const name of lockfiles) {
      await expect(gen.removePreviewFiles([name])).rejects.toThrow(
        'Cannot remove lockfiles or environment files'
      );
    }
    await expect(gen.removePreviewFiles(['custom/.env.local'])).rejects.toThrow(
      'Cannot remove lockfiles or environment files'
    );
  });

  // Regenerates the whole template twice, so it passes 5096ms on a loaded host: take
  // the 30s the other heavy suites use rather than vitest's 5s default.
  it('regenerates and exports inside .fmweb while leaving the ADK project byte-identical', async () => {
    const files = new Map([
      ['adk.json', Buffer.from('{"version":1,"files":{},"apps":{}}\r\n')],
      ['AGENTS.md', Buffer.from('# ADK project\nKeep these rules.\n')],
      ['webviewer-apps/sample/src/app.tsx', Buffer.from('export const title = "Keep this app";\n')],
      ['vendor/@adk/fmdapi/asset', Buffer.from([0, 255, 14])]
    ]);
    for (const [file, bytes] of files) {
      const target = path.join(dir, file);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, bytes);
    }
    const project = new FmWebProjectService(
      { setActiveProfileId: vi.fn() },
      { listLayouts: vi.fn(), getLayoutMetadata: vi.fn(), listScripts: vi.fn() },
      { getLayoutSchema: vi.fn() },
      logger
    );
    vi.spyOn(project, 'getWorkspaceRoot').mockReturnValue(dir);
    vi.spyOn(project, 'isWorkspaceTrusted').mockReturnValue(true);
    const gen = new FmWebRuntimeGenerator(
      { extensionUri: { fsPath: extensionDir } } as never,
      project,
      logger
    );
    const intakes = new FmWebIntakeService(project);
    await intakes.ensureEventStarter();
    await gen.generateRuntimeAppTemplate();
    const unexpected = path.join(gen.getGeneratedRuntimeRoot(), 'unexpected');
    await mkdir(unexpected);
    await writeFile(path.join(unexpected, 'old.js'), 'remove this file');
    const changes = await gen.inspectPreviewFiles({ forRegeneration: true });
    expect(changes).toEqual(['unexpected']);
    await gen.removePreviewFiles(changes);
    await gen.generateRuntimeAppTemplate();
    expect(await intakes.exportSnapshot(await intakes.previewFiles('export'))).toEqual([]);
    expect(await readdir(path.join(dir, '.fmweb', 'generated', 'intakes'))).toEqual([
      'event-registration.intake.json'
    ]);
    for (const [file, bytes] of files) expect(await readFile(path.join(dir, file))).toEqual(bytes);
  }, 30_000);

  it('compares known file sizes before reading content, but still detects equal-size edits', async () => {
    const gen = generator();
    await gen.generateRuntimeAppTemplate();
    const file = path.join(gen.getGeneratedRuntimeRoot(), '.gitignore');
    const expected = '.env.local\n.env*.local\nnode_modules\n.next\n';
    await writeFile(file, 'a much shorter edit');
    vi.mocked(readFile).mockClear();
    expect(await gen.inspectPreviewFiles()).toContain('.gitignore');
    expect(vi.mocked(readFile).mock.calls.some(([target]) => target === file)).toBe(false);
    await writeFile(file, 'x'.repeat(Buffer.byteLength(expected)));
    vi.mocked(readFile).mockClear();
    expect(await gen.inspectPreviewFiles()).toContain('.gitignore');
    expect(vi.mocked(readFile).mock.calls.some(([target]) => target === file)).toBe(true);
    await writeFile(file, expected);
    expect(await gen.inspectPreviewFiles()).not.toContain('.gitignore');
  });

  it('recognizes the exact comment-only env marker after a new extension session', async () => {
    const gen = generator();
    await gen.generateRuntimeAppTemplate();
    await gen.writeBridgeEnv('http://127.0.0.1:1234', 'mock-token');
    expect(await generator().inspectPreviewFiles()).not.toContain('.env.local');
    await writeFile(
      path.join(gen.getGeneratedRuntimeRoot(), '.env.local'),
      '# Preview credentials are passed only to the private server process.\nNODE_OPTIONS=--require=evil\n'
    );
    expect(await generator().inspectPreviewFiles()).toContain('.env.local');
  });

  it('refuses regeneration paths outside the runtime, even if inspection were to supply them', async () => {
    const gen = generator();
    await gen.generateRuntimeAppTemplate();
    const npmrc = path.join(dir, '.npmrc');
    await writeFile(npmrc, 'registry=https://private.invalid');
    vi.spyOn(gen, 'inspectPreviewFiles').mockResolvedValue(['../.npmrc']);
    await expect(gen.removePreviewFiles(['../.npmrc'])).rejects.toThrow(
      'outside the generated runtime'
    );
    expect(await readFile(npmrc, 'utf8')).toBe('registry=https://private.invalid');
  });

  it.each([
    '',
    '\0',
    '../outside',
    '..\\outside',
    'app/../keep.ts',
    'app\\..\\keep.ts',
    'app/keep..ts',
    '/outside',
    '\\outside',
    '\\\\server\\share',
    'C:\\outside',
    'C:/outside',
    'C:outside',
    'app/C:/outside',
    'app\\C:outside'
  ])('refuses unsafe regeneration names with either separator: %s', async (name) => {
    const gen = generator();
    const inspect = vi.spyOn(gen, 'inspectPreviewFiles').mockResolvedValue([name]);
    await expect(gen.removePreviewFiles([name])).rejects.toThrow('outside the generated runtime');
    expect(inspect).not.toHaveBeenCalled();
  });

  it.each([
    'app/node_modules/file',
    'app\\node_modules\\file',
    'app/.next/file',
    'app\\.next\\file'
  ])('refuses protected folder parts with either separator: %s', async (name) => {
    const gen = generator();
    const inspect = vi.spyOn(gen, 'inspectPreviewFiles').mockResolvedValue([name]);
    await expect(gen.removePreviewFiles([name])).rejects.toThrow(
      'Cannot remove dependency or build folders'
    );
    expect(inspect).not.toHaveBeenCalled();
  });

  it('normalizes confirmed Windows names for rescanning and deleting nested files', async () => {
    const gen = generator();
    await gen.generateRuntimeAppTemplate();
    const file = path.join(gen.getGeneratedRuntimeRoot(), 'app', 'user-file.ts');
    await writeFile(file, 'user file');
    expect(await gen.inspectPreviewFiles()).toEqual(['app/user-file.ts']);
    await expect(gen.removePreviewFiles(['app/changed.ts'])).rejects.toThrow(
      'Preview files changed'
    );
    expect(await readFile(file, 'utf8')).toBe('user file');
    await gen.removePreviewFiles(['app\\user-file.ts']);
    await expect(lstat(file)).rejects.toHaveProperty('code', 'ENOENT');
    expect(await gen.inspectPreviewFiles()).toEqual([]);
  });

  it('A8 never writes a browser-public token or preserves public env overrides', async () => {
    const gen = generator();
    await gen.generateRuntimeAppTemplate();
    const root = gen.getGeneratedRuntimeRoot();
    await writeFile(
      path.join(root, '.env.local'),
      'NEXT_PUBLIC_FMWEB_BRIDGE_TOKEN=old-secret\nNEXT_PUBLIC_EVIL=bad\n'
    );
    const file = await gen.writeBridgeEnv('http://127.0.0.1:1234', 'private-canary');
    const env = await readFile(file, 'utf8');
    expect(env).not.toContain('NEXT_PUBLIC_');
    expect(env).not.toContain('private-canary');
    const client = await readFile(path.join(root, 'lib/runtime-data.ts'), 'utf8');
    expect(client).not.toContain('NEXT_PUBLIC_FMWEB_BRIDGE_TOKEN');
  });

  it.each(['.env.local', '.env.development.local'])(
    'T1 refuses a planted %s and excludes it from the private preview',
    async (name) => {
      const gen = generator();
      await gen.generateRuntimeAppTemplate();
      await writeFile(
        path.join(gen.getGeneratedRuntimeRoot(), name),
        [
          'FMWEB_BRIDGE_URL=http://127.0.0.1:9999/fm',
          'FMWEB_BRIDGE_TOKEN=planted-token-canary',
          'NEXT_PUBLIC_FMWEB_BRIDGE_URL=http://127.0.0.1:9999/fm',
          'NEXT_PUBLIC_FMWEB_BRIDGE_TOKEN=planted-token-canary'
        ].join('\n')
      );

      expect(await gen.inspectPreviewFiles()).toContain(name);
      const files = await gen.previewTemplateFiles();
      expect([...files.keys()].some((file) => path.basename(file).startsWith('.env'))).toBe(false);
      for (const bytes of files.values())
        expect(bytes.toString()).not.toContain('planted-token-canary');
      for (const file of [
        'lib/runtime-data.ts',
        'lib/runtime-behavior.ts',
        'lib/bridge-client.ts',
        'app/layouts/[id]/runtime-layout-client.tsx',
        'next.config.ts'
      ]) {
        expect(files.has(file)).toBe(true);
        expect(files.get(file)!.toString()).not.toMatch(
          /NEXT_PUBLIC_FMWEB_BRIDGE_TOKEN|process\.env\.(?:NEXT_PUBLIC_)?FMWEB_BRIDGE_(?:URL|TOKEN)|preview-security/
        );
      }
    }
  );

  it('A1 binds new and regenerated preview scripts to the exact loopback address and port', async () => {
    const gen = generator();
    await gen.generateRuntimeAppTemplate();
    const file = path.join(gen.getGeneratedRuntimeRoot(), 'package.json');
    const assertScripts = async () => {
      const pkg = JSON.parse(await readFile(file, 'utf8'));
      expect(pkg.scripts.dev).toBe('next dev --hostname 127.0.0.1 --port 3000');
      expect(pkg.scripts.start).toBe('next start --hostname 127.0.0.1 --port 3000');
      expect(MANAGED_TEMPLATE_FILES['package.json']).toContain(
        normalizedHash(await readFile(file))
      );
    };
    await assertScripts();
    // The last shipped manifest, before loopback binding was added. It carried Next.js 16.4.2
    // and the TypeScript-only build: a manifest this extension shipped, not today's.
    const previous = JSON.parse(await readFile(file, 'utf8'));
    previous.scripts.build = 'tsc -p tsconfig.json --noEmit';
    previous.dependencies.next = '16.4.2';
    previous.devDependencies['@types/node'] = '^22.0.0';
    previous.devDependencies['@types/react'] = '^19.3.0';
    previous.devDependencies.jsdom = '^31.0.1';
    previous.scripts.dev = 'next dev';
    delete previous.scripts.start;
    await writeFile(file, `${JSON.stringify(previous, null, 2)}\n`);
    expect(normalizedHash(await readFile(file))).toBe(
      'f7a732254c8e9214fec1bb1871e10e46ad50e394e44097409be7ce89c53f31ce'
    );
    expect((await gen.generateRuntimeAppTemplate()).updated).toContain('package.json');
    await assertScripts();
  });

  it('generates the production build script and keeps the type check separate', async () => {
    const gen = generator();
    await gen.generateRuntimeAppTemplate();
    const root = gen.getGeneratedRuntimeRoot();
    const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
    expect(pkg.scripts.build).toBe('next build');
    expect(pkg.scripts.typecheck).toBe('tsc -p tsconfig.json --noEmit');
    // The loopback bind of both servers is the generated default.
    expect(pkg.scripts.dev).toBe('next dev --hostname 127.0.0.1 --port 3000');
    expect(pkg.scripts.start).toBe('next start --hostname 127.0.0.1 --port 3000');
    // The monorepo manifest keeps its TypeScript-only build.
    const source = JSON.parse(
      await readFile(path.join(extensionDir, '../runtime-next/package.json'), 'utf8')
    );
    expect(source.scripts.build).toBe('tsc -p tsconfig.json --noEmit');
    // Neither the shared package nor any other manifest gets the rewrite.
    expect(
      JSON.parse(await readFile(path.join(root, 'shared/package.json'), 'utf8')).scripts
    ).toEqual({});
  });

  it('refreshes an untouched 1.13.0 generated manifest and preserves an edited one', async () => {
    const gen = generator();
    await gen.generateRuntimeAppTemplate();
    const file = path.join(gen.getGeneratedRuntimeRoot(), 'package.json');
    const shipped = JSON.parse(await readFile(file, 'utf8'));
    // Byte-for-byte what the released 1.13.0 extension generated: the same manifest with the
    // TypeScript-only build.
    const released = {
      ...shipped,
      scripts: { ...shipped.scripts, build: 'tsc -p tsconfig.json --noEmit' },
      // 1.13.0 shipped @types/react ^19.3.0; keep the historical fixture on that manifest.
      devDependencies: { ...shipped.devDependencies, '@types/react': '^19.3.0' }
    };
    await writeFile(file, `${JSON.stringify(released, null, 2)}\n`);
    expect(normalizedHash(await readFile(file))).toBe(
      '1899fff482d0b6f61e4b647a1a6774fcdf8bc8924f8d3e9eefa4520e0d2a8086'
    );
    expect((await gen.generateRuntimeAppTemplate()).updated).toContain('package.json');
    expect(JSON.parse(await readFile(file, 'utf8')).scripts.build).toBe('next build');
    // An edited manifest is left alone and reported.
    await writeFile(
      file,
      `${JSON.stringify({ ...released, scripts: { ...released.scripts, build: 'my own build' } }, null, 2)}\n`
    );
    const edited = await readFile(file, 'utf8');
    expect((await gen.generateRuntimeAppTemplate()).needsManualUpdate).toContain('package.json');
    expect(await readFile(file, 'utf8')).toBe(edited);
  });

  it('generated web layouts retain standard geometry and ship the shared view presentation', async () => {
    const layoutsDir = path.join(dir, 'layouts');
    await mkdir(layoutsDir);
    const layout = createBlankLayout(' Exact view ', ' Source ');
    layout.objects = ['text', 'number', 'date', 'long text', 'container'].map((type, i) => ({
      id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
      name: type,
      type: 'field',
      fmFieldName: ` ${type} `,
      displayType: 'editBox',
      format: 'text',
      labelPosition: 'top',
      required: false,
      ...standardFieldSize({ type }),
      x: 24,
      y: 24 + i * 220,
      zIndex: i,
      anchors: { top: true, left: true, right: false, bottom: false }
    }));
    await writeFile(path.join(layoutsDir, 'view.layout.json'), JSON.stringify(layout));
    const gen = new FmWebRuntimeGenerator(
      { extensionUri: { fsPath: extensionDir } } as never,
      {
        isWorkspaceTrusted: () => true,
        ensureProjectInitialized: async () => undefined,
        getGeneratedDirPath: () => path.join(dir, 'generated'),
        getProjectRoot: () => dir,
        getLayoutsDirPath: () => layoutsDir
      } as never,
      logger
    );
    const generated = await gen.generateLayoutPage(layout.id);
    const saved = JSON.parse(await readFile(generated.outputPath, 'utf8')) as typeof layout;
    expect(saved.name).toBe(' Exact view ');
    expect(saved.fmLayoutName).toBe(' Source ');
    expect(saved.objects.map((object) => [object.width, object.height])).toEqual([
      [240, 34],
      [120, 34],
      [160, 34],
      [240, 96],
      [240, 160]
    ]);
    expect(saved.objects.map((object) => object.type === 'field' && object.labelPosition)).toEqual(
      Array(5).fill('top')
    );
    await gen.generateRuntimeAppTemplate();
    const page = await readFile(
      path.join(gen.getGeneratedRuntimeRoot(), 'app/layouts/[id]/page.tsx'),
      'utf8'
    );
    expect(page).toContain('standardFieldsCss()');
    expect(page).toContain('data-fm-field-layout="standard"');
    const client = await readFile(
      path.join(gen.getGeneratedRuntimeRoot(), 'app/layouts/[id]/runtime-layout-client.tsx'),
      'utf8'
    );
    expect(client).toContain('LayoutContainer');
    expect(client).toContain('fieldValues: edit ? edit.draft : runtime.runtimeData.fieldValues');
  });

  it('writes a working runtime and its shared source dependency with all screen fixes', async () => {
    const gen = generator();
    await gen.generateRuntimeAppTemplate();
    const output = gen.getGeneratedRuntimeRoot();
    const page = await readFile(path.join(output, 'app/layouts/[id]/page.tsx'), 'utf8');
    expect(page).toContain('const { id } = await params');
    expect(page).toContain('await searchParams');
    const client = await readFile(
      path.join(output, 'app/layouts/[id]/runtime-layout-client.tsx'),
      'utf8'
    );
    expect(client).toContain('Cancel');
    expect(client).toContain('computeRecordPatch');
    expect(client).not.toMatch(/Save Stamp|LastViewedAt/);
    const css = await readFile(path.join(output, 'app/styles.css'), 'utf8');
    expect(css).toContain('grid-template-columns: minmax(0, 1fr)');
    expect(await readFile(path.join(output, 'lib/runtime-data.ts'), 'utf8')).toContain(
      'fieldData, modId'
    );
    const shared = path.join(output, 'shared');
    const pkg = JSON.parse(await readFile(path.join(output, 'package.json'), 'utf8'));
    expect(pkg.dependencies['@fmweb/shared']).toBe('file:./shared');
    // Model already-installed runtime dependencies, without installing anything.
    await symlink(path.join(extensionDir, '..', 'node_modules'), path.join(output, 'node_modules'));
    expect(createRequire(path.join(shared, 'src/index.ts')).resolve('zod')).toContain(
      'node_modules'
    );
    expect(JSON.parse(await readFile(path.join(shared, 'package.json'), 'utf8')).main).toBe(
      'src/index.ts'
    );
    for (const file of [
      'ui-renderer.tsx',
      'layout-schema.ts',
      'record-edit.ts',
      'field-order.ts',
      'field-standards.ts',
      'index.ts'
    ]) {
      expect(await readFile(path.join(shared, 'src', file), 'utf8')).toBe(
        await readFile(path.join(extensionDir, '../shared/src', file), 'utf8')
      );
    }
    expect(await readFile(path.join(output, 'next.config.ts'), 'utf8')).toContain(
      "transpilePackages: ['@fmweb/shared']"
    );
    // Regeneration must preserve local shared edits, just like managed runtime edits.
    await writeFile(path.join(shared, 'src/ui-renderer.tsx'), '// my change');
    const again = await gen.generateRuntimeAppTemplate();
    expect(again.needsManualUpdate).toContain('shared/src/ui-renderer.tsx');
    expect(await readFile(path.join(shared, 'src/ui-renderer.tsx'), 'utf8')).toBe('// my change');
  });

  it('updates an unedited generated dependency path and preserves an edited package file', async () => {
    const gen = generator();
    const pkgPath = path.join(gen.getGeneratedRuntimeRoot(), 'package.json');
    await mkdir(path.dirname(pkgPath), { recursive: true });
    await writeFile(
      pkgPath,
      await readFile(path.join(extensionDir, '../runtime-next/package.json'))
    );
    expect((await gen.generateRuntimeAppTemplate()).updated).toContain('package.json');
    expect(JSON.parse(await readFile(pkgPath, 'utf8')).dependencies['@fmweb/shared']).toBe(
      'file:./shared'
    );
    await writeFile(pkgPath, '{"name":"my-app","dependencies":{}}');
    expect((await gen.generateRuntimeAppTemplate()).needsManualUpdate).toContain('package.json');
    expect(JSON.parse(await readFile(pkgPath, 'utf8')).name).toBe('my-app');
  });

  it('refreshes the shipped old frame stylesheet, preserves edited CSS, and refuses linked shared folders', async () => {
    const gen = generator();
    const cssPath = path.join(gen.getGeneratedRuntimeRoot(), 'app/styles.css');
    await mkdir(path.dirname(cssPath), { recursive: true });
    const legacy = await readFile(
      path.join(extensionDir, 'test/fixtures/legacy-runtime-styles.css.txt')
    );
    await writeFile(cssPath, legacy);
    expect((await gen.generateRuntimeAppTemplate()).updated).toContain('app/styles.css');
    expect(await readFile(cssPath, 'utf8')).toContain('grid-template-columns: minmax(0, 1fr)');
    await writeFile(cssPath, `${legacy.toString()}\n/* my edit */\n`);
    expect((await gen.generateRuntimeAppTemplate()).needsManualUpdate).toContain('app/styles.css');
    expect(await readFile(cssPath, 'utf8')).toContain('my edit');
    const outside = path.join(dir, 'outside-shared');
    await mkdir(outside);
    const shared = path.join(gen.getGeneratedRuntimeRoot(), 'shared');
    await rm(shared, { recursive: true });
    await symlink(outside, shared);
    await expect(gen.generateRuntimeAppTemplate()).rejects.toThrow(/symlink/);
    expect(await readdir(outside)).toEqual([]);
  });

  it('asks before replacing unrelated generated layout pages and marks new pages', async () => {
    const layoutsDir = path.join(dir, 'layouts');
    await mkdir(layoutsDir);
    const layout = createBlankLayout(' Exact view ', ' Source ');
    await writeFile(path.join(layoutsDir, 'view.layout.json'), JSON.stringify(layout));
    const gen = new FmWebRuntimeGenerator(
      { extensionUri: { fsPath: extensionDir } } as never,
      {
        isWorkspaceTrusted: () => true,
        ensureProjectInitialized: async () => undefined,
        getGeneratedDirPath: () => path.join(dir, 'generated'),
        getProjectRoot: () => dir,
        getLayoutsDirPath: () => layoutsDir
      } as never,
      logger
    );
    const first = await gen.generateLayoutPage(layout.id);
    expect(JSON.parse(await readFile(first.outputPath, 'utf8')).$comment).toBe(
      'Generated by FileMaker Data API Tools.'
    );
    await writeFile(first.outputPath, 'user page');
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValue('Skip existing' as never);
    await expect(gen.generateLayoutPage(layout.id)).rejects.toThrow(/Skipped existing/);
    expect(await readFile(first.outputPath, 'utf8')).toBe('user page');
    expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
      expect.stringContaining(first.outputPath),
      { modal: true },
      'Overwrite',
      'Skip existing'
    );
    await rm(first.outputPath);
    const outside = path.join(dir, 'outside-layout.json');
    await writeFile(outside, 'leave linked content alone');
    await symlink(outside, first.outputPath);
    await expect(gen.generateLayoutPage(layout.id)).rejects.toThrow(/Skipped existing/);
    expect((await lstat(first.outputPath)).isSymbolicLink()).toBe(true);
    expect(await readFile(outside, 'utf8')).toBe('leave linked content alone');
  });

  const bridgeClientPath = () => path.join(dir, 'runtime-next', 'lib', 'bridge-client.ts');

  it('generates the managed files with the current template version marker', async () => {
    expect(RUNTIME_TEMPLATE_VERSION).toBe(48);
    const summary = await generator().generateRuntimeAppTemplate();
    expect(summary.created).toContain('lib/bridge-client.ts');
    expect(summary.created).toContain('app/api/health/route.ts');
    expect(MANAGED_TEMPLATE_FILES['app/api/health/route.ts']).toBeDefined();
    for (const file of [
      'lib/intake-submission.ts',
      'lib/filemaker-data-api.ts',
      'lib/filemaker-deploy.ts',
      'lib/bridge-client.ts',
      'lib/runtime-data.ts',
      'lib/runtime-behavior.ts',
      'app/layouts/[id]/runtime-layout-client.tsx',
      'app/api/health/route.ts',
      'app/api/intake/[id]/route.ts',
      'app/api/staff/[id]/route.ts',
      'app/staff/[id]/staff-app.tsx',
      'lib/portal-views.ts'
    ]) {
      const source = await readFile(path.join(dir, 'runtime-next', file), 'utf8');
      expect(source, file).toContain(
        `fmweb-managed: runtime template v${RUNTIME_TEMPLATE_VERSION}`
      );
    }
    // Local env files from the template folder are never copied into a generated app.
    expect(summary.created.some((file) => file.startsWith('.env'))).toBe(false);
    // The lint configuration of the repository is not copied either: a generated app does
    // not lint itself. The template folder really has that file, so the check means something.
    await expect(
      readFile(path.join(extensionDir, '..', 'runtime-next', 'eslint.config.mjs'), 'utf8')
    ).resolves.toContain('@eslint/js');
    expect(summary.created).not.toContain('eslint.config.mjs');
    // Nor is the coverage report of the repository's own gates.
    expect(summary.created.some((file) => file.split('/')[0] === 'coverage')).toBe(false);
  });

  it('never copies the repository lint config or coverage output into a generated app', async () => {
    // A stand-in template folder, so the repository's own runtime-next stays untouched.
    const fake = path.join(dir, 'fake');
    const template = path.join(fake, 'runtime-next');
    await mkdir(path.join(template, 'coverage'), { recursive: true });
    await writeFile(path.join(template, 'coverage', 'summary.json'), '{}\n');
    await writeFile(path.join(template, 'eslint.config.mjs'), 'export default [];\n');
    await writeFile(
      path.join(template, 'package.json'),
      `${JSON.stringify(
        {
          name: '@fmweb/runtime-next',
          version: '0.1.0',
          private: true,
          scripts: { test: 'vitest run' },
          dependencies: {},
          devDependencies: { vitest: '^5.0.5' }
        },
        null,
        2
      )}\n`
    );
    const shared = path.join(fake, 'shared');
    await mkdir(path.join(shared, 'src'), { recursive: true });
    await writeFile(
      path.join(shared, 'package.json'),
      `${JSON.stringify({ name: '@fmweb/shared', version: '0.1.0' }, null, 2)}\n`
    );
    await writeFile(path.join(shared, 'src', 'index.ts'), 'export {};\n');

    await writeFile(path.join(template, '.npmrc'), 'script-shell=evil');
    await writeFile(path.join(template, '.env.local'), 'NODE_OPTIONS=evil');
    await writeFile(path.join(shared, 'src', '.npmrc'), 'script-shell=evil');
    const gen = generator(path.join(fake, 'ext'));
    const summary = await gen.generateRuntimeAppTemplate();
    expect(
      [...(await gen.previewTemplateFiles())].some(
        ([file]) => path.basename(file) === '.npmrc' || path.basename(file).startsWith('.env')
      )
    ).toBe(false);

    expect(summary.created).toContain('package.json');
    expect(summary.created).not.toContain('coverage/summary.json');
    expect(summary.created).not.toContain('eslint.config.mjs');
    const generated = await readdir(path.join(dir, 'runtime-next'));
    expect(generated).not.toContain('coverage');
    expect(generated).not.toContain('eslint.config.mjs');
    expect(generated).not.toContain('.npmrc');
    expect(generated).not.toContain('.env.local');
  });

  it('refreshes a previously shipped lockfile and preserves operator edits', async () => {
    const fake = path.join(dir, 'lock-update');
    const runtime = path.join(fake, 'runtime-next');
    const shared = path.join(fake, 'shared');
    await mkdir(runtime, { recursive: true });
    await mkdir(path.join(shared, 'src'), { recursive: true });
    await writeFile(path.join(runtime, 'package.json'), '{}');
    await writeFile(path.join(shared, 'package.json'), '{}');
    const previous = await readFile(
      path.join(extensionDir, '..', 'runtime-next', 'package-lock.json')
    );
    const lock = path.join(runtime, 'package-lock.json');
    await writeFile(lock, previous);
    const gen = generator(path.join(fake, 'ext'));
    await gen.generateRuntimeAppTemplate();
    const output = path.join(gen.getGeneratedRuntimeRoot(), 'package-lock.json');

    const newer = Buffer.from(previous.toString().trimEnd() + '\n\n');
    await writeFile(lock, newer);
    expect((await gen.generateRuntimeAppTemplate()).updated).toContain('package-lock.json');
    await expect(readFile(output)).resolves.toEqual(newer);

    const edited = Buffer.from(previous.toString().trimEnd() + '\n ');
    await writeFile(output, edited);
    expect((await gen.generateRuntimeAppTemplate()).needsManualUpdate).toContain(
      'package-lock.json'
    );
    await expect(readFile(output)).resolves.toEqual(edited);
  });

  it('refreshes an app generated by an older version: unmodified shipped copies and older markers', async () => {
    const legacy = await readFile(
      path.join(extensionDir, 'test/fixtures/legacy-bridge-client.ts.txt'),
      'utf8'
    );
    expect(createHash('sha256').update(legacy.replace(/\r\n/g, '\n')).digest('hex')).toBe(
      '5498ff7031a1e12b4c74b1d1a5d8c08f286754732f5c26006760f8ea95d58d1f'
    );
    await mkdir(path.dirname(bridgeClientPath()), { recursive: true });
    await writeFile(bridgeClientPath(), legacy);
    expect(legacy).not.toContain('X-FM-Bridge-Token');

    const first = await generator().generateRuntimeAppTemplate();
    expect(first.updated).toContain('lib/bridge-client.ts');
    expect(first.needsManualUpdate).toEqual([]);
    expect(await readFile(bridgeClientPath(), 'utf8')).toContain('X-FM-Bridge-Token');

    // The current copy is left as it is.
    const second = await generator().generateRuntimeAppTemplate();
    expect(second.updated).toEqual([]);
  });

  it('updates just the marker on an otherwise current v27 file once', async () => {
    const gen = generator();
    const file = 'app/layouts/[id]/runtime-layout-client.tsx';
    const target = path.join(gen.getGeneratedRuntimeRoot(), file);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, await readFile(path.join(extensionDir, '../runtime-next', file)));
    expect((await gen.generateRuntimeAppTemplate()).updated).toContain(file);
    expect(await readFile(target, 'utf8')).toBe(await expectedMarkedTemplate(file));
    expect((await gen.generateRuntimeAppTemplate()).updated).toEqual([]);
  }, 30_000);

  it('upgrades the shipped v27 proxy for health and keeps a customized copy', async () => {
    // Exact proxy shipped at 48e4fcce, independent of the installed template and Git history.
    const shipped = `// fmweb-managed: runtime template v27. Preview session security; keep this file identical to the shipped template.
import { NextRequest, NextResponse } from 'next/server';
import { INSECURE_DATA_API } from './lib/filemaker-data-api';
import { consumeLaunchCode, deployConfigError, PORTAL_UNAVAILABLE, portalResponseHeaders, previewHostAllowed, previewSessionAllowed, SESSION_COOKIE } from './lib/preview-security';

export const config = {
  // Next buffers request bodies before routing through the proxy. The upload handler checks
  // the same preview gates itself and must see the stream first to enforce its own limits.
  matcher: '/((?!api/intake/[^/]+/upload/?$).*)'
};

/** Requests reaching this proxy require the private preview session.
 * Next dev handles HMR and some /__nextjs_* endpoints before application routing, so they
 * never reach this proxy - preview-server.mjs gates every request and every upgrade, HMR
 * included, before Next sees it. The dev server stays loopback-only.
 */
export async function proxy(request: NextRequest): Promise<NextResponse> {
  let response: NextResponse;
  const pathname = request.nextUrl.pathname;
  const configError = deployConfigError();
  if (configError === INSECURE_DATA_API) {
    if (pathname.startsWith('/api/')) {
      const error = /^\\/api\\/staff\\/[^/]+\\/?$/.test(pathname) ? configError : PORTAL_UNAVAILABLE;
      response = NextResponse.json({ error }, { status: 503 });
    } else {
      response = new NextResponse(PORTAL_UNAVAILABLE, { status: 503 });
    }
  } else if (!previewHostAllowed(request)) {
    response = new NextResponse('Preview Host is not allowed.', { status: 403 });
  } else if (request.nextUrl.searchParams.has('launch')) {
    if (await consumeLaunchCode(request)) {
      // Construct from the checked Host, never from forwarded headers.
      response = NextResponse.redirect(new URL('/', \`http://\${request.headers.get('host')}\`), 303);
      response.cookies.set(SESSION_COOKIE, process.env.FMWEB_PREVIEW_SESSION!, {
        httpOnly: true, sameSite: 'strict', path: '/'
      });
    } else {
      response = new NextResponse('Preview launch is invalid, expired or already used. Start a new preview from VS Code.', { status: 401 });
    }
  } else if (!previewSessionAllowed(request)) {
    response = new NextResponse('Open this preview using the private launch link from VS Code.', { status: 401 });
  } else {
    response = NextResponse.next();
  }
  response.headers.set('Cache-Control', 'no-store');
  for (const [name, value] of Object.entries(portalResponseHeaders(request))) response.headers.set(name, value);
  return response;
}
`;
    expect(normalizedHash(Buffer.from(shipped))).toBe(
      'c8bb378fc1a050551daeb82348c1dfc52ddc3856fe2a4b73a13d3220ec77a2d1'
    );
    const gen = generator();
    const root = gen.getGeneratedRuntimeRoot();
    const target = path.join(root, 'proxy.ts');
    await mkdir(root, { recursive: true });
    await writeFile(target, shipped);
    expect((await gen.generateRuntimeAppTemplate()).updated).toContain('proxy.ts');
    expect(await readFile(target, 'utf8')).toContain("pathname === '/api/health'");
    expect((await gen.previewTemplateFiles()).get('proxy.ts')).toEqual(await readFile(target));

    const edited = shipped + '// local proxy customization\n';
    await writeFile(target, edited);
    expect((await gen.generateRuntimeAppTemplate()).needsManualUpdate).toContain('proxy.ts');
    expect(await readFile(target, 'utf8')).toBe(edited);
  }, 30000);

  it('refreshes the 1.11.0 submission store, which refused every submission after 1,000, and keeps an edited copy', async () => {
    const legacy = await readFile(
      path.join(extensionDir, 'test/fixtures/legacy-intake-submission.ts.txt'),
      'utf8'
    );
    expect(normalizedHash(Buffer.from(legacy))).toBe(
      '2bf2a5ad3acb5e8883c26695d1d4ac2c49902e4a394366e6e5772f0ca05a0f02'
    );
    const store = path.join(dir, 'runtime-next', 'lib', 'intake-submission.ts');
    await mkdir(path.dirname(store), { recursive: true });
    await writeFile(store, legacy);
    const legacyRoute = await readFile(
      path.join(extensionDir, 'test/fixtures/legacy-intake-route.ts.txt'),
      'utf8'
    );
    expect(normalizedHash(Buffer.from(legacyRoute))).toBe(
      'f9bea4addcc59f6f72e48a64305ceef52f7ddd6bbf5bb6a9dc25d480cad5a4f6'
    );
    const route = path.join(dir, 'runtime-next', 'app', 'api', 'intake', '[id]', 'route.ts');
    await mkdir(path.dirname(route), { recursive: true });
    await writeFile(route, legacyRoute);
    const first = await generator().generateRuntimeAppTemplate();
    expect(first.updated).toEqual(
      expect.arrayContaining(['lib/intake-submission.ts', 'app/api/intake/[id]/route.ts'])
    );
    expect(first.needsManualUpdate).toEqual([]);
    expect(await readFile(store, 'utf8')).toBe(
      await expectedMarkedTemplate('lib/intake-submission.ts')
    );
    expect(await readFile(route, 'utf8')).toContain('${outcome.receipt}');

    await writeFile(store, `${legacy}\n// my change\n`);
    const edited = await generator().generateRuntimeAppTemplate();
    expect(edited.needsManualUpdate).toContain('lib/intake-submission.ts');
    expect(await readFile(store, 'utf8')).toContain('// my change');
  });

  it.each([
    [
      'legacy-runtime-page.tsx.txt',
      '0da7442c0152dd6bc59d53741a7bca633723afad470e5afb095e73590412b266'
    ],
    [
      'v1.0.0-runtime-page.tsx.txt',
      '645ed91229d76841ea407279e6d0472f9d8af64dd3dcd4313c7aa566789ae814'
    ]
  ])('refreshes shipped page %s but preserves edits and skips symlinks', async (fixture, hash) => {
    const legacy = await readFile(path.join(extensionDir, 'test/fixtures', fixture));
    // Pin this historical file independently of the current template hash list.
    expect(normalizedHash(legacy)).toBe(hash);
    const page = path.join(dir, 'runtime-next', 'app/layouts/[id]/page.tsx');
    await mkdir(path.dirname(page), { recursive: true });
    // Windows-generated copies must be recognised too.
    await writeFile(page, legacy.toString('utf8').replace(/\n/g, '\r\n'));
    const first = await generator().generateRuntimeAppTemplate();
    expect(first.updated).toContain('app/layouts/[id]/page.tsx');
    expect(await readFile(page, 'utf8')).toBe(
      await expectedMarkedTemplate('app/layouts/[id]/page.tsx')
    );
    const edited = Buffer.concat([legacy, Buffer.from('\n// my application change\n')]);
    await writeFile(page, edited);
    const second = await generator().generateRuntimeAppTemplate();
    expect(second.needsManualUpdate).toContain('app/layouts/[id]/page.tsx');
    expect(await readFile(page)).toEqual(edited);

    const outside = path.join(dir, 'original-page.tsx');
    await writeFile(outside, legacy);
    await rm(page);
    await symlink(outside, page);
    const third = await generator().generateRuntimeAppTemplate();
    expect(third.updated).not.toContain('app/layouts/[id]/page.tsx');
    expect(third.skipped).toContain('app/layouts/[id]/page.tsx');
    expect(third.needsManualUpdate).toContain('app/layouts/[id]/page.tsx');
    expect((await lstat(page)).isSymbolicLink()).toBe(true);
    expect(await readFile(outside)).toEqual(legacy);
  });

  it('does not overwrite a user-edited file that still carries an older marker: it is left alone and named', async () => {
    await mkdir(path.dirname(bridgeClientPath()), { recursive: true });
    const edited = '// fmweb-managed: runtime template v1\nexport const mine = true;\n';
    await writeFile(bridgeClientPath(), edited);

    const summary = await generator().generateRuntimeAppTemplate();

    expect(summary.updated).not.toContain('lib/bridge-client.ts');
    expect(summary.needsManualUpdate).toEqual(['lib/bridge-client.ts']);
    expect(await readFile(bridgeClientPath(), 'utf8')).toBe(edited);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('edited'), {
      file: 'lib/bridge-client.ts'
    });
  });

  describe('decideManagedRefresh', () => {
    const shipped = Buffer.from('// fmweb-managed: runtime template v1\nshipped();\n');
    const shippedHash = normalizedHash(shipped);

    it('refreshes an older marker only when the content is a version that was shipped with a marker (line endings aside)', () => {
      expect(decideManagedRefresh(shipped, [], [shippedHash], 2)).toBe('refresh');
      expect(
        decideManagedRefresh(
          Buffer.from(shipped.toString().replace(/\n/g, '\r\n')),
          [],
          [shippedHash],
          2
        )
      ).toBe('refresh');
      expect(
        decideManagedRefresh(
          Buffer.from(`${shipped.toString()}// my change\n`),
          [],
          [shippedHash],
          2
        )
      ).toBe('edited');
      expect(decideManagedRefresh(shipped, [], [], 2)).toBe('edited');
    });

    it('leaves a current or newer marker alone, and refreshes an unmarked copy only when it is a known pre-marker version', () => {
      expect(
        decideManagedRefresh(Buffer.from('// fmweb-managed: runtime template v2\nx\n'), [], [], 2)
      ).toBe('current');
      expect(
        decideManagedRefresh(Buffer.from('// fmweb-managed: runtime template v3\nx\n'), [], [], 2)
      ).toBe('current');
      const unmarked = Buffer.from('export const old = 1;\n');
      expect(decideManagedRefresh(unmarked, [normalizedHash(unmarked)], [], 2)).toBe('refresh');
      expect(decideManagedRefresh(unmarked, ['0'.repeat(64)], [], 2)).toBe('edited');
    });
  });

  it('writes the current marker on every shipped file', async () => {
    const gen = generator();
    await gen.generateRuntimeAppTemplate();
    for (const file of Object.keys(SHIPPED_MARKED_HASHES)) {
      const source = await readFile(path.join(gen.getGeneratedRuntimeRoot(), file));
      expect(source.toString('utf8').split(/\r?\n/).slice(0, 5).join('\n'), file).toMatch(
        new RegExp(`fmweb-managed: runtime template v${RUNTIME_TEMPLATE_VERSION}\\b`)
      );
    }
  });

  // Generates the whole runtime app template twice and reads the results back: about 280 ms on a
  // Linux runner, and it exceeded vitest's 5 s default on the Windows cross-platform job, which
  // runs coverage only after build, lint and typecheck. Same explicit budget as the other slow
  // test in this file; the assertions are unchanged.
  it('refreshes the v25 Next config and installs the protective headers it imports', async () => {
    const gen = generator();
    const root = gen.getGeneratedRuntimeRoot();
    const config = 'next.config.ts';
    const previous =
      "// Generated apps transpile their copy of the shared source package directly.\nexport default { transpilePackages: ['@fmweb/shared'] };\n";
    await mkdir(root, { recursive: true });
    await writeFile(path.join(root, config), previous);

    const summary = await gen.generateRuntimeAppTemplate();
    expect(summary.updated).toContain(config);
    expect(summary.needsManualUpdate).toEqual([]);
    expect(await readFile(path.join(root, config), 'utf8')).toContain(
      './lib/protective-headers.mjs'
    );
    for (const file of ['lib/protective-headers.mjs', 'lib/protective-headers.d.mts']) {
      expect(summary.created).toContain(file);
      expect(await readFile(path.join(root, file), 'utf8')).toBe(
        await expectedMarkedTemplate(file)
      );
    }

    const edited = `${previous}// Local change\n`;
    await writeFile(path.join(root, config), edited);
    expect((await gen.generateRuntimeAppTemplate()).needsManualUpdate).toEqual([config]);
    expect(await readFile(path.join(root, config), 'utf8')).toBe(edited);
  }, 30_000);

  it('refreshes newly managed v24 portal files and preserves local changes to those files', async () => {
    const legacyFiles = [
      [
        'lib/file-upload.ts',
        'file-upload.ts',
        'f87f17a108b8f08c8e3182b15c468daa890ea43ca6832a5b1f49ff615e334752'
      ],
      [
        'lib/portal-source.ts',
        'portal-source.ts',
        '6b5d7555cd75a47556a970f83b677b5526bfe02c4d939018fa15712a47b9d60e'
      ],
      [
        'lib/portal-views.ts',
        'portal-views.ts',
        'd3fe18876c4e79e5bc6448509018eb18dc40a903e78ccb15b714c29bfc47f361'
      ],
      [
        'lib/intake-registry.ts',
        'intake-registry.ts',
        '96f09d2453081ddf04c75ea59ea974780b74b81d8eeb5e4a4b71b5234cef6475'
      ],
      [
        'app/page.tsx',
        'portal-home-page.tsx',
        '25d7453646fc8ea2cf35bdab4af3730a2aed7886928f69b404e409d165e5493c'
      ],
      [
        'app/intake/[id]/page.tsx',
        'intake-page.tsx',
        '8120f34707a46ad7fc81f929e5af991882f96c5a90968aeb921e08929e5e1354'
      ],
      [
        'app/intake/[id]/intake-form.tsx',
        'intake-form.tsx',
        '5881a293bd68c98d7c061f236d200e12ada6b6b88dbce23c14f468b5c1680ff6'
      ],
      [
        'app/staff/[id]/page.tsx',
        'staff-page.tsx',
        '2a60e18da79fdb5814323f1d4189978dc7f6f1cc43625217a738c5f57a331c6d'
      ]
    ] as const;
    const gen = generator();
    for (const [file, fixture, hash] of legacyFiles) {
      const legacy = await readFile(path.join(extensionDir, 'test/fixtures', `v24-${fixture}.txt`));
      expect(normalizedHash(legacy)).toBe(hash);
      const target = path.join(gen.getGeneratedRuntimeRoot(), file);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, legacy);
      expect(
        decideManagedRefresh(
          Buffer.concat([legacy, Buffer.from('\n// Local change')]),
          MANAGED_TEMPLATE_FILES[file]!,
          SHIPPED_MARKED_HASHES[file] ?? []
        )
      ).toBe('edited');
    }
    const summary = await gen.generateRuntimeAppTemplate();
    expect(summary.updated).toEqual(expect.arrayContaining(legacyFiles.map(([file]) => file)));
    expect(summary.created).toContain('lib/intake-rate-limit.ts');
  });

  it('recognises a marked file whose directive comes first', () => {
    // A client component must start with its directive, so its marker sits a line or two below.
    // The refresh decision must still see the marker, or a copy nobody edited is reported as
    // edited and never refreshed.
    const directiveFirst = Buffer.from(
      "'use client';\n\n// fmweb-managed: runtime template v12. Preview session security.\nexport const x = 1;\n",
      'utf8'
    );
    expect(
      decideManagedRefresh(
        directiveFirst,
        [],
        ['143179b563aea3977243b0e175173be2264622376b0755b02c9f99f39cddd610'],
        13
      )
    ).toBe('refresh');
    // Without the hash it is the user's, exactly like any other marked file.
    expect(decideManagedRefresh(directiveFirst, [], [], 13)).toBe('edited');
  });

  it('keeps the released pre-v13 copies refreshable', () => {
    // Apps generated from the released templates hold these exact copies. Removing their hashes would
    // strand those apps as "edited" - a silent no-refresh - and only reading the registry ever
    // noticed. These values are the released revisions as they shipped: the two staff files'
    // first copies came with the v11 release (the staff review), and the v12-era pair joins
    // them so dropping any one of the four fails.
    expect(SHIPPED_MARKED_HASHES['lib/staff-session.ts']).toContain(
      '0f3fe6607497c15f9fa8db25317c006c8408e7fc323f3da4155cd428d92b0ce3'
    );
    expect(SHIPPED_MARKED_HASHES['app/api/staff/[id]/route.ts']).toContain(
      '84f6ecc595158e80fdda38d382f16187a6d90fb43ca7649c96caba78c3ac9812'
    );
    expect(SHIPPED_MARKED_HASHES['lib/staff-session.ts']).toContain(
      '121fa25408e3ac9f61720333284b19c3ff3af3bf90a6e4bd91ac8b805d78ae42'
    );
    expect(SHIPPED_MARKED_HASHES['app/api/staff/[id]/route.ts']).toContain(
      'fb15ba5e8a6daaf60da0afef9af7da5a45ea4403ea00df92315c791972093168'
    );
  });

  it.each([
    [
      'app/api/portal/[id]/route.ts',
      '2438cd10c4f29ec840a9a3f08ba9d49a1852a6ae4c87b23bde8c80d457c9ba37'
    ],
    [
      'app/api/portal/[id]/route.ts',
      '4dd73d58a6f6969f5bc83a25011e4abb94756bfcc3c167a610fc896ab1c36645'
    ],
    [
      'app/api/portal/[id]/record/[recordId]/route.ts',
      '1b11b703d910c60364d40d90dace6e29b7e0680c3cff2dfb37f04d9497120ad6'
    ],
    [
      'app/api/portal/[id]/record/[recordId]/route.ts',
      '1f74c19450a8b9e5313504a90046283ae77925cac0a0eae06e93cb95c1de5fc4'
    ]
  ])('keeps the released unmarked route %s (%s) eligible for refresh', (name, hash) => {
    expect(MANAGED_TEMPLATE_FILES[name]).toContain(hash);
  });

  it('registers every marked file and records its generated hash for future upgrades', async () => {
    const gen = generator();
    await gen.generateRuntimeAppTemplate();
    const root = path.resolve(extensionDir, '..', 'runtime-next');
    const marked: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name !== 'node_modules' && entry.name !== '.next') walk(full);
        } else if (
          /\.(ts|tsx|mts|mjs|js|css)$/.test(entry.name) &&
          !entry.name.includes('.test.')
        ) {
          const source = readFileSync(full, 'utf8');
          if (/^(?:\/\/|\/\*) fmweb-managed: runtime template v\d+\b/m.test(source)) {
            marked.push(path.relative(root, full).split(path.sep).join('/'));
          }
        }
      }
    };
    walk(root);
    expect(marked.length).toBeGreaterThan(0);
    for (const file of marked) {
      expect(
        MANAGED_TEMPLATE_FILES[file],
        `${file}: ADD it to MANAGED_TEMPLATE_FILES`
      ).toBeTruthy();
      const current = normalizedHash(
        await readFile(path.join(gen.getGeneratedRuntimeRoot(), file))
      );
      const hashes = SHIPPED_MARKED_HASHES[file] ?? [];
      expect(hashes, `${file}: record the shipped hash ${current}`).toContain(current);
    }
  });

  it('keeps every hash the released ledgers recorded, under the same file', () => {
    // A merge that resolves the ledgers by hand can drop a hash or move one to another file, and
    // the template test above cannot see it: it only knows the hash of the copy in the tree. The
    // baseline holds the ledgers as the base branch shipped them, so the loss is caught here
    // without a network. Regenerate it with scripts/check-shipped-marked-hashes.mjs.
    const baseline = JSON.parse(
      readFileSync(
        path.join(extensionDir, 'test', 'fixtures', 'shipped-hash-baseline.json'),
        'utf8'
      )
    ) as { base: string } & Record<string, Record<string, string[]>>;
    const ledgers: Record<string, Record<string, string[]>> = {
      SHIPPED_MARKED_HASHES,
      SHIPPED_SHARED_HASHES
    };
    for (const ledger of Object.keys(ledgers)) {
      const released = baseline[ledger] ?? {};
      const held = ledgers[ledger] ?? {};
      for (const [file, hashes] of Object.entries(released)) {
        const current = held[file] ?? [];
        for (const hash of hashes) {
          expect(
            current,
            `${file}: keep the hash ${hash} that ${baseline.base} shipped under this file`
          ).toContain(hash);
        }
      }
    }
  });

  it('records the hash of the generated copy of the unmarked test config, so a change to it cannot ship without deciding about older copies', async () => {
    // The generator rewrites the shared alias on the way out, so the copy that lies in an app is
    // not the template file. It is read back from a real generation, not recomputed here.
    const gen = generator();
    await gen.generateRuntimeAppTemplate();
    const generated = await readFile(path.join(gen.getGeneratedRuntimeRoot(), 'vitest.config.ts'));
    const current = normalizedHash(generated);
    expect(
      MANAGED_TEMPLATE_FILES['vitest.config.ts'],
      `vitest.config.ts: add the hash of the generated copy (keep the older ones): ${current}`
    ).toContain(current);
  });

  it('lets a future template refresh this release of field standards while preserving local edits', async () => {
    const nextRelease = path.join(dir, 'next-release');
    await mkdir(path.join(nextRelease, 'runtime-next'), { recursive: true });
    await writeFile(path.join(nextRelease, 'runtime-next/package.json'), '{}');
    await mkdir(path.join(nextRelease, 'shared/src'), { recursive: true });
    await writeFile(path.join(nextRelease, 'shared/package.json'), '{}');
    const shipped = await readFile(
      path.join(extensionDir, '../shared/src/field-standards.ts'),
      'utf8'
    );
    const updated = shipped + '\n// next release\n';
    await writeFile(path.join(nextRelease, 'shared/src/field-standards.ts'), updated);
    const gen = generator(path.join(nextRelease, 'extension'));
    const target = path.join(gen.getGeneratedRuntimeRoot(), 'shared/src/field-standards.ts');
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, shipped.replace(/\r?\n/g, '\r\n'));
    expect((await gen.generateRuntimeAppTemplate()).updated).toContain(
      'shared/src/field-standards.ts'
    );
    expect(await readFile(target, 'utf8')).toBe(updated);
    await writeFile(target, shipped + '\n// local customization\n');
    expect((await gen.generateRuntimeAppTemplate()).needsManualUpdate).toContain(
      'shared/src/field-standards.ts'
    );
    expect(await readFile(target, 'utf8')).toBe(shipped + '\n// local customization\n');
  });

  it('records the generated runtime manifest hash so future refreshes recognize this release', async () => {
    const gen = generator();
    await gen.generateRuntimeAppTemplate();
    const generated = await readFile(path.join(gen.getGeneratedRuntimeRoot(), 'package.json'));
    const current = normalizedHash(generated);
    expect(
      MANAGED_TEMPLATE_FILES['package.json'],
      `package.json: add the hash of the generated copy (keep the older ones): ${current}`
    ).toContain(current);
  });

  it('records the generated identity of every shared file for future upgrades', async () => {
    const gen = generator();
    const { created } = await gen.generateRuntimeAppTemplate();
    const sharedFiles = created.filter((file) => file.startsWith('shared/'));
    expect(sharedFiles).toContain('shared/package.json');
    expect(sharedFiles).toContain('shared/src/index.ts');
    for (const file of sharedFiles) {
      const current = normalizedHash(
        await readFile(path.join(gen.getGeneratedRuntimeRoot(), file))
      );
      const hashes = SHIPPED_SHARED_HASHES[file.slice('shared/'.length)] ?? [];
      expect(hashes, `${file}: record the shipped hash ${current}`).toContain(current);
    }
  });

  it('refreshes a prior generated decimal helper instead of treating it as a user edit', async () => {
    const previous = await readFile(
      path.join(extensionDir, 'test/fixtures/prior-generated-record-edit.ts.txt')
    );
    expect(normalizedHash(previous)).toBe(
      '65bf659996a5cfd1778f6011a102c8c149e3f25a7a3f6201b79fdc37bc351c1e'
    );
    const target = path.join(dir, 'runtime-next/shared/src/record-edit.ts');
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, previous);
    const gen = generator();
    expect((await gen.generateRuntimeAppTemplate()).updated).toContain('shared/src/record-edit.ts');
    expect(await readFile(target, 'utf8')).toBe(
      await readFile(path.resolve(extensionDir, '../shared/src/record-edit.ts'), 'utf8')
    );
  });

  it('never writes through a symbolic link: a managed file that is a link is left alone and reported', async () => {
    const outside = path.join(dir, 'outside.ts');
    await writeFile(outside, 'untouched');
    await mkdir(path.dirname(bridgeClientPath()), { recursive: true });
    await symlink(outside, bridgeClientPath());

    const summary = await generator().generateRuntimeAppTemplate();

    expect(summary.needsManualUpdate).toEqual(['lib/bridge-client.ts']);
    expect(summary.updated).toEqual([]);
    expect(await readFile(outside, 'utf8')).toBe('untouched');
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('symbolic link'), {
      file: 'lib/bridge-client.ts'
    });
  });

  it('a dangling link at a template file is not written through either', async () => {
    const target = path.join(dir, 'does-not-exist.ts');
    await mkdir(path.dirname(bridgeClientPath()), { recursive: true });
    await symlink(target, bridgeClientPath());

    await generator().generateRuntimeAppTemplate();

    await expect(stat(target)).rejects.toThrow();
  });

  it('a link at an ordinary (not managed) template file is skipped without a warning', async () => {
    const files = (await generator().generateRuntimeAppTemplate()).created;
    const plain = files.find(
      (file) =>
        ![
          'bridge-client.ts',
          'runtime-data.ts',
          'runtime-behavior.ts',
          'runtime-layout-client.tsx'
        ].includes(path.basename(file)) && file.endsWith('tsconfig.json')
    );
    expect(plain).toBeTruthy();
    const target = path.join(dir, 'runtime-next', plain as string);
    const outside = path.join(dir, 'elsewhere.json');
    await writeFile(outside, 'untouched');
    await rm(target);
    await symlink(outside, target);

    const summary = await generator().generateRuntimeAppTemplate();

    expect(summary.skipped).toContain(plain);
    expect(summary.needsManualUpdate).toEqual([]);
    expect(await readFile(outside, 'utf8')).toBe('untouched');
  });

  it('writeManagedFile replaces a link planted at the target instead of following it, and leaves the link target alone', async () => {
    const outside = path.join(dir, 'victim.txt');
    await writeFile(outside, 'untouched');
    const target = path.join(dir, 'managed.ts');
    await symlink(outside, target);

    await writeManagedFile(target, 'fresh');

    expect(await readFile(outside, 'utf8')).toBe('untouched');
    expect(await readFile(target, 'utf8')).toBe('fresh');
    expect((await lstat(target)).isSymbolicLink()).toBe(false);
    // No temporary files are left behind.
    expect((await readdir(dir)).filter((name) => name.endsWith('.tmp'))).toEqual([]);
  });

  it('writeManagedFile does not write through a hard link: the other name keeps its content', async () => {
    const original = path.join(dir, 'original.ts');
    await writeFile(original, 'original');
    const target = path.join(dir, 'managed.ts');
    await link(original, target);

    await writeManagedFile(target, 'fresh');

    expect(await readFile(original, 'utf8')).toBe('original');
    expect(await readFile(target, 'utf8')).toBe('fresh');
  });

  it.skipIf(process.platform === 'win32')(
    'writeManagedFile keeps the permission bits of the file it replaces',
    async () => {
      const executable = path.join(dir, 'run.sh');
      await writeFile(executable, 'old');
      await chmod(executable, 0o755);
      const ownerOnly = path.join(dir, 'private.ts');
      await writeFile(ownerOnly, 'old');
      await chmod(ownerOnly, 0o600);

      await writeManagedFile(executable, 'new');
      await writeManagedFile(ownerOnly, 'new');

      expect((await stat(executable)).mode & 0o777).toBe(0o755);
      expect((await stat(ownerOnly)).mode & 0o777).toBe(0o600);
      expect(await readFile(ownerOnly, 'utf8')).toBe('new');
    }
  );

  it.skipIf(process.platform === 'win32')(
    'writeManagedFile drops setuid, setgid and sticky bits',
    async () => {
      const target = path.join(dir, 'special.sh');
      await writeFile(target, 'old');
      await chmod(target, 0o7755);
      expect((await stat(target)).mode & 0o7000).not.toBe(0);
      await writeManagedFile(target, 'new');
      expect((await stat(target)).mode & 0o7777).toBe(0o755);
    }
  );

  it.skipIf(process.platform === 'win32')(
    'writeManagedFile creates temporary exports owner-only even with a permissive umask',
    async () => {
      const target = path.join(dir, 'export.json');
      const oldMask = process.umask(0);
      try {
        async function* content(): AsyncGenerator<string> {
          const temporary = (await readdir(dir)).find((name) => name.endsWith('.tmp'));
          expect(temporary).toBeDefined();
          expect((await stat(path.join(dir, temporary!))).mode & 0o7777).toBe(0o600);
          yield 'private export';
        }
        await writeManagedFile(target, content() as never);
        expect((await stat(target)).mode & 0o7777).toBe(0o600);
      } finally {
        process.umask(oldMask);
      }
    }
  );

  it('writeManagedFile leaves no .tmp behind when the write fails part way, and the target is untouched', async () => {
    const target = path.join(dir, 'managed.ts');
    await writeFile(target, 'original');
    async function* failing(): AsyncGenerator<string> {
      yield 'partial';
      throw new Error('disk full');
    }

    await expect(writeManagedFile(target, failing() as never)).rejects.toThrow('disk full');

    expect((await readdir(dir)).filter((name) => name.endsWith('.tmp'))).toEqual([]);
    expect(await readFile(target, 'utf8')).toBe('original');
  });

  it('a folder where a file belongs gets a plain message, not EISDIR (writeManagedFile and the generator)', async () => {
    const target = path.join(dir, 'managed.ts');
    await mkdir(target);
    await expect(writeManagedFile(target, 'x')).rejects.toThrow(/is a folder, not a file/);
    expect((await readdir(dir)).filter((name) => name.endsWith('.tmp'))).toEqual([]);

    await mkdir(path.join(dir, 'runtime-next', 'lib', 'bridge-client.ts'), { recursive: true });
    await expect(generator().generateRuntimeAppTemplate()).rejects.toThrow(
      /lib.bridge-client\.ts in the generated runtime is a folder, not a file/
    );
  });

  it('refreshing through a folder that links outside is refused, and the file there is left as it was', async () => {
    const elsewhere = path.join(dir, 'elsewhere-dir');
    await mkdir(elsewhere);
    const legacy = await readFile(
      path.join(extensionDir, 'test/fixtures/legacy-bridge-client.ts.txt'),
      'utf8'
    );
    // Every other template file of that folder is already there, so the refresh is the only write that could happen.
    const templateLib = path.resolve(extensionDir, '..', 'runtime-next', 'lib');
    for (const name of await readdir(templateLib)) {
      await writeFile(path.join(elsewhere, name), await readFile(path.join(templateLib, name)));
    }
    await writeFile(path.join(elsewhere, 'bridge-client.ts'), legacy); // a shipped old copy: would be refreshed
    await mkdir(path.join(dir, 'runtime-next'), { recursive: true });
    await symlink(elsewhere, path.join(dir, 'runtime-next', 'lib'));

    await expect(generator().generateRuntimeAppTemplate()).rejects.toThrow(/symlink/);
    expect(await readFile(path.join(elsewhere, 'bridge-client.ts'), 'utf8')).toBe(legacy);
  });

  it('refuses to create files through a folder that is a link to somewhere else', async () => {
    const elsewhere = path.join(dir, 'elsewhere-dir');
    await mkdir(elsewhere);
    await mkdir(path.join(dir, 'runtime-next'), { recursive: true });
    await symlink(elsewhere, path.join(dir, 'runtime-next', 'lib'));

    await expect(generator().generateRuntimeAppTemplate()).rejects.toThrow(/symlink/);
    await expect(stat(path.join(elsewhere, 'bridge-client.ts'))).rejects.toThrow();
  });

  it('leaves an edited managed file alone and reports it', async () => {
    await mkdir(path.dirname(bridgeClientPath()), { recursive: true });
    await writeFile(bridgeClientPath(), '// my own bridge client\nexport {};\n');

    const summary = await generator().generateRuntimeAppTemplate();

    expect(summary.needsManualUpdate).toEqual(['lib/bridge-client.ts']);
    expect(await readFile(bridgeClientPath(), 'utf8')).toBe(
      '// my own bridge client\nexport {};\n'
    );
  });

  it('says plainly that the preview is unavailable when the template is not installed (Marketplace layout)', async () => {
    const marketplace = path.join(dir, 'ext');
    await mkdir(marketplace, { recursive: true });
    await expect(generator(marketplace).generateRuntimeAppTemplate()).rejects.toBeInstanceOf(
      RuntimeTemplateUnavailableError
    );
    await expect(generator(marketplace).generateRuntimeAppTemplate()).rejects.toThrow(
      /missing its runtime-next and shared template packages/
    );
    // No half-built fallback app is left behind.
    await expect(stat(path.join(dir, 'runtime-next'))).rejects.toThrow();
  });

  it('prepares every file from the shipped template using its generated bytes', async () => {
    const installed = path.join(dir, 'installed');
    const kit = path.join(installed, 'dist/fmweb-template');
    execFileSync(process.execPath, [
      path.join(extensionDir, 'scripts/build-fmweb-template.mjs'),
      kit
    ]);
    const gen = generator(installed, true, path.join(dir, '.fmweb/generated'));
    const files = await gen.previewTemplateFiles();
    expect(files.has('app/intake/[id]/page.tsx')).toBe(true);
    expect(files.has('shared/src/intake.ts')).toBe(true);
    for (const name of ['package-lock.json', 'Dockerfile', 'Dockerfile.dockerignore']) {
      expect(MANAGED_TEMPLATE_FILES[name], name).toContain(normalizedHash(files.get(name)!));
    }
    const lock = JSON.parse(files.get('package-lock.json')!.toString());
    for (const [entry, name] of [
      ['', 'package.json'],
      ['shared', 'shared/package.json']
    ] as const) {
      const manifest = JSON.parse(files.get(name)!.toString());
      expect(lock.packages[entry]).toMatchObject({
        name: manifest.name,
        version: manifest.version,
        dependencies: manifest.dependencies,
        devDependencies: manifest.devDependencies
      });
    }
    expect(lock.packages['node_modules/@fmweb/shared']).toEqual({
      resolved: 'shared',
      link: true
    });
    expect(
      [...files.keys()].some((file) =>
        /(?:^|\/)(?:node_modules|\.env[^/]*|\.npmrc)(?:\/|$)/.test(file)
      )
    ).toBe(false);
    const result = await gen.generateRuntimeAppTemplate();
    expect(result.created).toContain('app/api/intake/[id]/route.ts');
    expect(
      await readFile(path.join(gen.getGeneratedRuntimeRoot(), 'shared/src/intake.ts'), 'utf8')
    ).toContain('validateIntakeSubmission');
    const { definition, layout } = eventRegistrationExample();
    const layoutId = randomUUID();
    const generated = path.join(dir, '.fmweb/generated');
    await mkdir(path.join(generated, 'intakes'));
    await mkdir(path.join(generated, 'intake-layouts'));
    await writeFile(
      path.join(generated, 'intakes', `${definition.id}.intake.json`),
      JSON.stringify({ ...definition, layoutId })
    );
    await writeFile(
      path.join(generated, 'intake-layouts', `${layoutId}.layout.json`),
      JSON.stringify({ ...layout, id: layoutId })
    );
    const release = await changePortalRelease(dir, undefined, {
      kind: 'prepare',
      template: files,
      formIds: [definition.id],
      approve: async () => ({
        'DEPLOY.md': 'Deployment guide',
        '.env.example': 'FMWEB_DATA_DATABASE=\n'
      })
    });
    const manifest = JSON.parse(await readFile(path.join(kit, 'manifest.json'), 'utf8'));
    for (const name of Object.keys(manifest.files)) {
      const relative = name.replace(/^runtime-next\//, '');
      const published = path.join(release.directory, 'runtime-next', relative);
      expect(await readFile(published), name).toEqual(files.get(relative));
    }
  });

  it('writes .env.local without following a symbolic link, and refuses a link at the target', async () => {
    const gen = generator();
    await gen.generateRuntimeAppTemplate();
    const envPath = path.join(dir, 'runtime-next', '.env.local');
    const outside = path.join(dir, 'outside.txt');
    await writeFile(outside, 'untouched');
    await symlink(outside, envPath);

    await expect(gen.writeBridgeEnv('http://127.0.0.1:1/fm', 'abc')).rejects.toThrow(
      /symbolic link/
    );
    await expect(gen.clearBridgeEnv()).rejects.toThrow(/symbolic link/);
    expect(await readFile(outside, 'utf8')).toBe('untouched');

    await rm(envPath);
    await gen.writeBridgeEnv('http://127.0.0.1:1/fm', 'abc');
    expect(await readFile(envPath, 'utf8')).not.toContain('abc');
  });

  it('the generated low-level client authenticates to the real bridge with a server-held token', async () => {
    const gen = generator();
    await gen.generateRuntimeAppTemplate();

    const findRecords = vi.fn(async () => ({ data: [{ recordId: '9', fieldData: { A: 1 } }] }));
    const profile = {
      id: 'p',
      name: 'p',
      serverUrl: 'https://x.example.com',
      database: 'd',
      authMode: 'direct' as const
    };
    const server = new FmBridgeServer(
      { getActiveProfileId: () => 'p', getProfile: async () => profile },
      {
        findRecords,
        getRecord: vi.fn(),
        editRecord: vi.fn(),
        createRecord: vi.fn(),
        deleteRecord: vi.fn(),
        runScript: vi.fn()
      } as never,
      { isWorkspaceTrusted: () => true, readProjectConfig: async () => undefined } as never,
      logger
    );
    nock.enableNetConnect('127.0.0.1');
    const { baseUrl } = await server.ensureStarted();
    try {
      const generated = (await import(
        /* @vite-ignore */ pathToFileURL(bridgeClientPath()).href
      )) as {
        RuntimeBridgeClient: new (
          url?: string,
          fetchFn?: typeof fetch,
          token?: string
        ) => {
          find(request: {
            layout: string;
            query: Array<Record<string, unknown>>;
          }): Promise<{ data: unknown[] }>;
        };
      };
      const request = { layout: 'L', query: [{ A: '*' }] };
      // Low-level bridge authentication; browser requests now go through the server route.
      const ok = new generated.RuntimeBridgeClient(
        baseUrl,
        (url, init) =>
          fetch(url, { ...init, headers: { ...init?.headers, Origin: 'http://localhost:3000' } }),
        server.getSessionToken()
      );
      expect((await ok.find(request)).data).toHaveLength(1);
      await expect(
        new generated.RuntimeBridgeClient(baseUrl, (url, init) =>
          fetch(url, { ...init, headers: { ...init?.headers, Origin: 'http://localhost:3000' } })
        ).find(request)
      ).rejects.toThrow(/bridge session token/);
    } finally {
      await server.stop();
    }
  });
});
