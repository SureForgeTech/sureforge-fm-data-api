// Inspect the archive that vsce actually produced, including paths filtered by .vscodeignore.

/** The FM Web template files the packaged extension must carry, relative to the template root. */
export const REQUIRED_TEMPLATE_FILES = ['runtime-next/package.json', 'runtime-next/package-lock.json', 'runtime-next/Dockerfile', 'runtime-next/Dockerfile.dockerignore', 'runtime-next/preview-server.mjs',
  'runtime-next/app/intake/[id]/page.tsx', 'runtime-next/app/api/intake/[id]/route.ts',
  'runtime-next/lib/protective-headers.mjs', 'runtime-next/lib/protective-headers.d.mts',
  'shared/package.json', 'shared/src/index.ts', 'shared/src/intake.ts', 'manifest.json'];
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
// Use vsce's ZIP reader rather than adding a second archive dependency.
const { openPromise } = createRequire(require.resolve('@vscode/vsce/package.json'))('yauzl');

export async function validateVsix(file) {
  const zip = await openPromise(file);
  const entries = new Map();
  try {
    for await (const entry of zip.eachEntry()) {
      if (entry.fileName.endsWith('.map')) {
        throw new Error(`VSIX contains a source map: ${entry.fileName}`);
      }
      entries.set(entry.fileName, entry.uncompressedSize);
    }
  } finally {
    zip.close();
  }
  for (const bundle of ['extension.js', 'aiMcpShim.js', 'schemaDiffWorker.js']) {
    if (!entries.has(`extension/dist/${bundle}`)) {
      throw new Error(`VSIX is missing dist/${bundle}`);
    }
  }
  for (const doc of ['WEB_PORTAL_PATH.md', 'walkthroughs/portal-path.md', 'walkthroughs/connect-adk.md']) {
    if (!entries.has(`extension/docs/${doc}`)) {
      throw new Error(`VSIX is missing docs/${doc}`);
    }
  }
  for (const template of REQUIRED_TEMPLATE_FILES) {
    if (!entries.has(`extension/dist/fmweb-template/${template}`)) {
      throw new Error(`VSIX is missing the FM Web template file: ${template}`);
    }
  }
  for (const name of entries.keys()) {
    if (name.startsWith('extension/dist/fmweb-template/') && /(?:^|\/)(?:node_modules|\.env[^/]*|\.npmrc|coverage)(?:\/|$)/.test(name)) {
      throw new Error(`VSIX contains private or generated template state: ${name}`);
    }
  }
  if (!entries.has('extension/dist/webviews/fmWebApp/ui/main.js')) throw new Error('VSIX is missing dist/webviews/fmWebApp/ui/main.js');
  const layoutBytes = entries.get('extension/dist/webviews/layoutMode/ui/index.js') ?? 0;
  if (layoutBytes <= 200 * 1024) {
    throw new Error(`VSIX must contain the real Layout Mode bundle (over 200 KiB); found ${layoutBytes} bytes.`);
  }
}
