// fmweb-managed: runtime template v27. Keep this file identical to the shipped template.
import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import path from 'node:path';

export const dynamic = 'force-dynamic';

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

export async function GET(): Promise<Response> {
  return Response.json({ ok: true, version: await releaseVersion() }, {
    headers: { 'Cache-Control': 'no-store' }
  });
}
