import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { assert } from './session.mjs';

const origin = 'http://127.0.0.1:3000';
const launchPattern = /^http:\/\/127\.0\.0\.1:3000\/\?launch=[a-f0-9]{64}$/;

export function previewFolders() {
  return new Set(fs.readdirSync(os.tmpdir(), { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.startsWith('fmweb-preview-'))
    .map((entry) => entry.name));
}

/** Leave the one-time link for the test instead of sending it to the OS browser. */
export async function withoutPreviewBrowser(s, run) {
  const original = await s.app.evaluateHandle(({ shell }) => shell.openExternal);
  try {
    await s.app.evaluate(({ shell }, { original, pattern }) => {
      const previewLink = new RegExp(pattern);
      shell.openExternal = (url, ...args) => previewLink.test(url)
        ? Promise.resolve()
        : original.call(shell, url, ...args);
    }, { original, pattern: launchPattern.source });
    return await run();
  } finally {
    await s.app.evaluate(({ shell }, original) => { shell.openExternal = original; }, original);
    await original.dispose();
  }
}

export async function redeemPrivatePreview(before) {
  const folders = [...previewFolders()].filter((name) => !before.has(name));
  assert(folders.length === 1, `expected one new private preview folder, found ${folders.length}`);
  const privateFiles = path.join(os.tmpdir(), folders[0]);
  const linkFile = path.join(privateFiles, 'launch-url');
  assert(fs.existsSync(linkFile), 'the preview wrote no private launch link');
  const link = fs.readFileSync(linkFile, 'utf8').trim();
  assert(launchPattern.test(link), 'the preview launch link does not match the loopback URL');
  const options = { redirect: 'manual', signal: AbortSignal.timeout(30000) };
  const opened = await fetch(link, options);
  const cookie = opened.headers.getSetCookie().map((value) => value.split(';')[0])
    .find((value) => value.startsWith('fmweb_preview='));
  await opened.body?.cancel();
  assert(opened.status === 303 && cookie, `private preview redemption returned HTTP ${opened.status} without a session redirect`);
  const replay = await fetch(link, options);
  await replay.body?.cancel();
  assert(replay.status === 401 && !replay.headers.has('set-cookie'), 'the private preview allowed the launch link to be reused');
  fs.rmSync(linkFile, { force: true });
  return { privateFiles, cookie, origin };
}
