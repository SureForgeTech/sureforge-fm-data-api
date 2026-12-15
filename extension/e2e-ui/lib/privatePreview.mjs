import fs from 'node:fs';
import path from 'node:path';

import { assert } from './session.mjs';

const origin = 'http://127.0.0.1:3000';
const launchPattern = /^http:\/\/127\.0\.0\.1:3000\/\?launch=[a-f0-9]{64}$/;

export function previewFolders(s) {
  return new Set(fs.readdirSync(s.electronTemp, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.startsWith('fmweb-preview-'))
    .map((entry) => entry.name));
}

/** Capture the browser launch in this Electron process and pair it with its ready notification. */
export async function startPrivatePreview(s, run) {
  await s.dismissToasts();
  const app = s.app;
  const original = await app.evaluateHandle(({ shell }) => shell.openExternal);
  const launches = await app.evaluateHandle(({ shell }, { original, pattern }) => {
    const captured = [];
    const previewLink = new RegExp(pattern);
    shell.openExternal = (url, ...args) => {
      if (!previewLink.test(url)) return original.call(shell, url, ...args);
      captured.push(url);
      return Promise.resolve();
    };
    return captured;
  }, { original, pattern: launchPattern.source });
  try {
    await run();
    const ready = await s.waitToast(
      /FM Web preview is ready in your browser|Failed to start FM Web preview server|Preview stopped before it was ready|Preview did not become ready in time|Preview dependency installation failed/i,
      { timeout: 900000 }
    );
    const linkFile = ready.match(/the private link is in (.+?)\. It works once/i)?.[1];
    assert(linkFile, `the preview did not report a successful startup: ${ready}`);
    const captured = await launches.jsonValue();
    assert(captured.length === 1, 'expected exactly one private launch from this Electron instance');
    const [link] = captured;
    const privateFiles = path.dirname(linkFile);
    assert(
      path.basename(linkFile) === 'launch-url'
        && path.dirname(privateFiles) === s.electronTemp
        && path.basename(privateFiles).startsWith('fmweb-preview-')
        && fs.lstatSync(privateFiles).isDirectory()
        && fs.lstatSync(linkFile).isFile(),
      'the preview launch file is outside this Electron instance’s private files'
    );
    assert(link === fs.readFileSync(linkFile, 'utf8').trim(), 'the launch file does not match the captured launch');
    return {
      ready,
      redeem() {
        assert(s.app === app, 'the Electron instance that started the preview is no longer active');
        return redeemPrivatePreview(link, linkFile, privateFiles);
      }
    };
  } finally {
    await app.evaluate(({ shell }, original) => { shell.openExternal = original; }, original);
    await launches.dispose();
    await original.dispose();
  }
}

async function redeemPrivatePreview(link, linkFile, privateFiles) {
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
