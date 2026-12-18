import { execFileSync } from 'child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'fs';
import { createRequire } from 'module';
import { tmpdir } from 'os';
import path from 'path';
import { pathToFileURL } from 'url';
import { runInNewContext } from 'vm';

import { build } from 'esbuild';
import { describe, expect, it } from 'vitest';

import type { applyMarkerSection } from '../../src/services/aiContextWriter';

// The VSIX validation is JavaScript; this test uses the file list it requires.
// @ts-expect-error The VSIX validation is JavaScript.
import { REQUIRED_TEMPLATE_FILES } from '../../scripts/validate-vsix.mjs';

const extensionDir = path.resolve(__dirname, '../..');
const script = (name: string): string =>
  pathToFileURL(path.join(extensionDir, 'scripts', name)).href;

interface BundleOptions {
  minify?: boolean;
  sourcemap?: string | boolean;
  define?: Record<string, string>;
  external?: string[];
}

describe('production bundles', () => {
  it('minify, keep the source map out of the bundle, and define NODE_ENV', async () => {
    const config = (await import(/* @vite-ignore */ script('esbuild-config.mjs'))) as {
      extensionBundles: Record<string, BundleOptions>;
    };
    for (const options of Object.values(config.extensionBundles)) {
      expect(options.minify).toBe(true);
      expect(options.sourcemap).toBe('external');
      expect(options.define?.['process.env.NODE_ENV']).toBe('"production"');
      expect(options.external).toEqual(['vscode']);
    }
  });

  it('loads markdown-it only when the writer scans an existing Markdown file', async () => {
    const { outputFiles } = await build({
      entryPoints: [path.join(extensionDir, 'src/services/aiContextWriter.ts')],
      bundle: true,
      platform: 'node',
      format: 'cjs',
      write: false,
      external: ['markdown-it']
    });
    const require = createRequire(path.join(extensionDir, 'package.json'));
    const module = { exports: {} as { applyMarkerSection: typeof applyMarkerSection } };
    const loaded: string[] = [];
    // Externalize the parser for this test so we can observe exactly when it is required.
    runInNewContext(outputFiles[0]!.text, {
      module,
      require: (id: string) => {
        loaded.push(id);
        return require(id);
      }
    });
    expect(loaded).not.toContain('markdown-it');

    const markers = {
      start: '<!-- guidance:start -->',
      end: '<!-- guidance:end -->',
      name: 'guidance',
      markdownMarkerName: 'guidance:'
    };
    const wrapped = `${markers.start}\nNew guidance\n${markers.end}\n`;
    module.exports.applyMarkerSection(undefined, wrapped, true, markers);
    expect(loaded).not.toContain('markdown-it');
    expect(module.exports.applyMarkerSection('# Rules', wrapped, true, markers).mode).toBe(
      'appended'
    );
    expect(loaded).toContain('markdown-it');
  });

  it('builds the Layout Mode UI minified, for production, without source maps', () => {
    const designer = JSON.parse(
      readFileSync(path.join(extensionDir, '../designer-ui/package.json'), 'utf8')
    ) as {
      scripts: Record<string, string>;
    };
    expect(designer.scripts.build).toContain('--minify');
    expect(designer.scripts.build).toContain('NODE_ENV');
    expect(designer.scripts.build).toContain('production');
    expect(designer.scripts.build).not.toContain('--sourcemap');
  });

  it('keeps source maps and dev-only files out of the VSIX', () => {
    const ignore = readFileSync(path.join(extensionDir, '.vscodeignore'), 'utf8').split(/\r?\n/);
    for (const pattern of ['dist/**/*.map', 'eslint.config.mjs', 'scripts/**', 'docs/QA/**']) {
      expect(ignore, pattern).toContain(pattern);
    }
    expect(ignore).not.toContain('THIRD_PARTY_NOTICES.txt');
  });

  it('every image the README links to still exists', () => {
    // package-vsix.mjs rewrites these links to absolute raw.githubusercontent.com URLs, so a file
    // that goes missing does not fail the build: it silently breaks the image on every published
    // listing instead. docsSite.test.ts covers the images the docs pages render, but not the ones
    // only the README links, so every relative link is checked here - markdown, titled and
    // angle-bracket forms, and HTML <img>/<video>, all of which vsce rewrites the same way.
    // Fenced blocks are skipped: they render as code, so a link inside one never displays.
    const readme = readFileSync(path.join(extensionDir, 'README.md'), 'utf8').replace(
      /(?:```|~~~)[\s\S]*?(?:```|~~~)/g,
      ''
    );
    const relative = [
      ...readme.matchAll(/!\[[^\]]*\]\(\s*<?([^)\s"'>]+)>?(?:\s+["'][^"']*["'])?\s*\)/g),
      ...readme.matchAll(/<(?:img|video)[^>]+src=["']([^"']+)["']/g)
    ]
      .map((match) => match[1]!.split(/[?#]/)[0]!)
      .filter((link) => link.length > 0 && !/^[a-z][a-z0-9+.-]*:/i.test(link));

    expect(relative.length).toBeGreaterThan(0);
    for (const link of relative) {
      expect(existsSync(path.join(extensionDir, link)), link).toBe(true);
    }
  });
});

describe('THIRD_PARTY_NOTICES.txt', () => {
  it('has a licence notice for every package bundled into the extension', async () => {
    const generator = (await import(
      /* @vite-ignore */ script('generate-third-party-notices.mjs')
    )) as {
      collectBundledPackages(): Promise<{
        packages: Array<{ name: string; text: string }>;
        missing: string[];
      }>;
      renderNotices(packages: unknown[]): string;
    };
    const { packages, missing } = await generator.collectBundledPackages();

    // Fails, naming the package, when a bundled dependency ships no licence text.
    expect(missing).toEqual([]);
    const names = packages.map((pkg) => pkg.name);
    expect(names).toEqual(expect.arrayContaining(['axios', 'markdown-it', 'zod']));
    expect(packages.every((pkg) => pkg.text.length > 40)).toBe(true);

    // The committed file lists exactly the packages that are bundled (and is regenerated by
    // `npm run notices` when a dependency changes).
    const committed = readFileSync(path.join(extensionDir, 'THIRD_PARTY_NOTICES.txt'), 'utf8');
    expect(committed.replace(/\r\n/g, '\n')).toBe(generator.renderNotices(packages));
  }, 60_000);

  it('the check script passes on the committed file', () => {
    // --check exits 1 when the file is stale or a bundled package has no licence.
    expect(() =>
      execFileSync(
        process.execPath,
        [path.join(extensionDir, 'scripts/generate-third-party-notices.mjs'), '--check'],
        {
          cwd: extensionDir,
          stdio: 'pipe'
        }
      )
    ).not.toThrow();
  }, 60_000);
});

// Exercise real ZIPs, not the source file list: .vscodeignore and vsce decide what ships.
describe('VSIX contents', () => {
  const required = [
    'dist/extension.js',
    'dist/aiMcpShim.js',
    'dist/schemaDiffWorker.js',
    'dist/webviews/fmWebApp/ui/main.js',
    'docs/WEB_PORTAL_PATH.md',
    'docs/walkthroughs/portal-path.md',
    'docs/walkthroughs/connect-adk.md'
  ];
  const layout = 'dist/webviews/layoutMode/ui/index.js';
  // This list is spelled out here on purpose: it is the guard against a validator that stops
  // requiring a file, so it must not be derived from the validator it checks.
  const templateFiles = [
    'runtime-next/package.json',
    'runtime-next/package-lock.json',
    'runtime-next/Dockerfile',
    'runtime-next/Dockerfile.dockerignore',
    'runtime-next/preview-server.mjs',
    'runtime-next/app/intake/[id]/page.tsx',
    'runtime-next/app/api/intake/[id]/route.ts',
    'runtime-next/lib/protective-headers.mjs',
    'runtime-next/lib/protective-headers.d.mts',
    'shared/package.json',
    'shared/src/index.ts',
    'shared/src/intake.ts',
    'manifest.json'
  ];
  const templates: string[] = templateFiles.map((file) => `dist/fmweb-template/${file}`);

  async function checkArchive(
    options: { missing?: string; layoutBytes?: number; map?: string; privateFile?: string } = {}
  ): Promise<void> {
    const require = createRequire(path.join(extensionDir, 'package.json'));
    const { ZipFile } = createRequire(require.resolve('@vscode/vsce/package.json'))('yazl');
    const { createWriteStream } = await import('fs');
    const { pipeline } = await import('stream/promises');
    const dir = mkdtempSync(path.join(tmpdir(), 'vsix-contents-'));
    try {
      const zip = new ZipFile();
      for (const file of [...required, ...templates].filter((file) => file !== options.missing)) {
        zip.addBuffer(Buffer.from('bundle'), `extension/${file}`);
      }
      if (options.missing !== layout)
        zip.addBuffer(Buffer.alloc(options.layoutBytes ?? 205_000, 120), `extension/${layout}`);
      if (options.map) zip.addBuffer(Buffer.from('{}'), `extension/${options.map}`);
      if (options.privateFile)
        zip.addBuffer(
          Buffer.from('synthetic-canary'),
          `extension/dist/fmweb-template/${options.privateFile}`
        );
      zip.end();
      const archive = path.join(dir, 'test.vsix');
      await pipeline(zip.outputStream, createWriteStream(archive));
      const { validateVsix } = await import(/* @vite-ignore */ script('validate-vsix.mjs'));
      await validateVsix(archive);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it('accepts all production bundles and a real Layout Mode bundle', async () => {
    await expect(checkArchive()).resolves.toBeUndefined();
  });

  it.each(required)('rejects a VSIX missing %s', async (missing) => {
    await expect(checkArchive({ missing })).rejects.toThrow(missing);
  });

  it('the VSIX validation requires every template file this test checks', () => {
    expect(REQUIRED_TEMPLATE_FILES).toEqual(expect.arrayContaining(templateFiles));
  });

  it.each(templates)('rejects a VSIX missing its template resource %s', async (missing) => {
    await expect(checkArchive({ missing })).rejects.toThrow('FM Web template file');
  });

  it.each([
    'runtime-next/.env.local',
    'runtime-next/.npmrc',
    'runtime-next/node_modules/package.json',
    'shared/coverage/data.json'
  ])('rejects private or generated state inside the template: %s', async (privateFile) => {
    await expect(checkArchive({ privateFile })).rejects.toThrow(
      'private or generated template state'
    );
  });

  it('rejects a missing Layout Mode bundle', async () => {
    await expect(checkArchive({ missing: layout })).rejects.toThrow('Layout Mode');
  });

  it.each([100, 204_800])(
    'rejects a fallback or undersized Layout Mode bundle (%i bytes)',
    async (layoutBytes) => {
      await expect(checkArchive({ layoutBytes })).rejects.toThrow('Layout Mode');
    }
  );

  it.each(['dist/extension.js.map', 'dist/webviews/layoutMode/ui/index.js.map'])(
    'rejects source maps anywhere: %s',
    async (map) => {
      await expect(checkArchive({ map })).rejects.toThrow(map);
    }
  );

  it('validates the archive after vsce creates it', () => {
    const source = readFileSync(path.join(extensionDir, 'scripts/package-vsix.mjs'), 'utf8');
    expect(source.indexOf('await validateVsix(')).toBeGreaterThan(source.indexOf('execFileSync('));
  });
});

describe('designer build requirements', () => {
  function buildFixture(designer: boolean, allowFallback = false, failure = 'dependencies'): void {
    const dir = mkdtempSync(path.join(tmpdir(), 'designer-build-'));
    try {
      mkdirSync(path.join(dir, 'extension/scripts'), { recursive: true });
      cpSync(
        path.join(extensionDir, 'scripts/build-designer-ui-if-available.mjs'),
        path.join(dir, 'extension/scripts/build.mjs')
      );
      if (designer) {
        mkdirSync(path.join(dir, 'designer-ui/dist'), { recursive: true });
        writeFileSync(
          path.join(dir, 'designer-ui/package.json'),
          JSON.stringify({
            scripts: {
              build: `node -e "require('fs').mkdirSync('dist',{recursive:true});require('fs').writeFileSync('dist/index.js','partial');process.exit(1)"`
            }
          })
        );
        if (failure !== 'dependencies') {
          for (const file of [
            'react/index.js',
            'react-dom/client.js',
            '@fmweb/shared/package.json'
          ]) {
            const target = path.join(dir, 'designer-ui/node_modules', file);
            mkdirSync(path.dirname(target), { recursive: true });
            writeFileSync(target, '{}');
          }
        }
        if (failure === 'build') {
          mkdirSync(path.join(dir, 'shared/dist'), { recursive: true });
          writeFileSync(path.join(dir, 'shared/dist/index.js'), '');
        }
        writeFileSync(path.join(dir, 'designer-ui/dist/index.js'), 'stale build');
      }
      execFileSync(process.execPath, [path.join(dir, 'extension/scripts/build.mjs')], {
        env: { ...process.env, ALLOW_DESIGNER_UI_FALLBACK: allowFallback ? '1' : '' },
        stdio: 'pipe'
      });
      if (designer)
        expect(() => readFileSync(path.join(dir, 'designer-ui/dist/index.js'))).toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it('fails when the designer workspace is missing', () => {
    expect(() => buildFixture(false)).toThrow();
  });

  it('fails when designer dependencies are missing', () => {
    expect(() => buildFixture(true)).toThrow();
  });

  it.each(['shared', 'build'])('fails when the %s build is unavailable', (failure) => {
    expect(() => buildFixture(true, false, failure)).toThrow();
  });

  it.each(['shared', 'build'])(
    'allows an explicit fallback and removes partial output after %s failure',
    (failure) => {
      expect(() => buildFixture(true, true, failure)).not.toThrow();
    }
  );

  it.each([false, true])(
    'allows an explicit development fallback (workspace present: %s)',
    (designer) => {
      expect(() => buildFixture(designer, true)).not.toThrow();
    }
  );
});

describe('browser script linting', () => {
  // ESLint is loaded and then run over every webview script, so the test starts an ESLint
  // instance and lints nine files. That measured 2.4 s on an idle machine and 5.1 s on a loaded
  // one, so it does not fit vitest's 5 s default either. The budget is 30 s, about six times the
  // default, and the same files are still linted.
  it('lints browser globals, undefined names and unused arguments with the root lint command', async () => {
    const { ESLint } = await import('eslint');
    const eslint = new ESLint({ cwd: extensionDir });
    const filePath = 'src/webviews/connectionWizard/ui/index.js';
    const [valid] = await eslint.lintText('window.alert(document.title); acquireVsCodeApi();', {
      filePath
    });
    expect(valid?.errorCount).toBe(0);
    const [invalid] = await eslint.lintText(
      'window.alert(unknownName); window.handler = (hash) => {};',
      { filePath }
    );
    expect(invalid?.messages.map((message) => message.ruleId)).toEqual(
      expect.arrayContaining(['no-undef', 'no-unused-vars'])
    );
    const results = await eslint.lintFiles('src/webviews/*/ui/*.js');
    expect(results.flatMap((result) => result.messages)).toEqual([]);
    const pkg = JSON.parse(readFileSync(path.join(extensionDir, 'package.json'), 'utf8'));
    expect(pkg.scripts.lint).toContain('src/webviews/*/ui/*.js');
  }, 30_000);
});

it('allows every bundle-root Dockerfile COPY source through Dockerfile.dockerignore', () => {
  const runtimeDir = path.resolve(extensionDir, '../runtime-next');
  const dockerfile = readFileSync(path.join(runtimeDir, 'Dockerfile'), 'utf8');
  const dockerignore = readFileSync(path.join(runtimeDir, 'Dockerfile.dockerignore'), 'utf8');
  const allowed = new Set(
    dockerignore
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.startsWith('!'))
  );
  const rootCopies = dockerfile
    .split(/\r?\n/)
    .map((line) => /^COPY\s+(?:--\S+\s+)*(\S+)\s+\S+/.exec(line.trim())?.[1])
    .filter(
      (source): source is string =>
        typeof source === 'string' && source.length > 0 && !source.startsWith('runtime-next/')
    );
  expect(rootCopies.length).toBeGreaterThan(0);
  for (const source of rootCopies) {
    const entry = source.endsWith('/') ? source : source.split('/')[0]!;
    expect(allowed, `${source} must be un-ignored in Dockerfile.dockerignore`).toContain(
      `!${entry}`
    );
  }
});
