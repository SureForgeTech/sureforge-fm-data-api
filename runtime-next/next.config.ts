// fmweb-managed: runtime template v27. Keep this file identical to the shipped template.
import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import path from 'node:path';
import { PHASE_DEVELOPMENT_SERVER, PHASE_PRODUCTION_BUILD } from 'next/constants';
import { protectiveHeaders } from './lib/protective-headers.mjs';

async function releaseVersion(): Promise<string> {
  const filename = path.resolve(process.cwd(), '..', 'portal.meta.json');
  try {
    if (!(await lstat(filename)).isFile()) return 'unknown';
    const file = await open(filename, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size > 16384) return 'unknown';
      const bytes = Buffer.alloc(stat.size);
      let offset = 0;
      while (offset < bytes.length) {
        const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
        if (!bytesRead) return 'unknown';
        offset += bytesRead;
      }
      const metadata = JSON.parse(bytes.toString('utf8'));
      const version = metadata?.version;
      return typeof version === 'string' && /^[A-Za-z0-9][A-Za-z0-9.+_-]{0,127}$/.test(version)
        ? version : 'unknown';
    } finally {
      await file.close();
    }
  } catch {
    return 'unknown';
  }
}

// Generated apps transpile their copy of the shared source package directly.
export default async function config(phase: string) {
  // Next embeds this one public value in the compiled route. A restart of the same
  // production build must keep its version even if the adjacent metadata has changed.
  const version = phase === PHASE_PRODUCTION_BUILD || phase === PHASE_DEVELOPMENT_SERVER
    ? await releaseVersion() : 'unknown';
  return {
    env: { FMWEB_BUILD_RELEASE_VERSION: version },
    transpilePackages: ['@fmweb/shared'],
    poweredByHeader: false,
    async headers() {
      const toEntries = (headers: Record<string, string>) =>
        Object.entries(headers).map(([key, value]) => ({ key, value }));
      // Next bakes headers() into routes-manifest.json at build time, while proxy.ts runs on every
      // route (and the upload route sets its own headers). Keep X-Frame-Options off /intake/:id at
      // build time so proxy.ts alone decides per request whether a published document is opted in;
      // the build-time CSP on /intake/:id still fails closed to 'none' until proxy.ts runs.
      const documentDefaults: Record<string, string> = { ...protectiveHeaders };
      delete documentDefaults['X-Frame-Options'];
      return [
        { source: '/((?!intake/[^/]+/?$).*)', headers: toEntries(protectiveHeaders) },
        { source: '/intake/:id', headers: toEntries(documentDefaults) }
      ];
    }
  };
}
