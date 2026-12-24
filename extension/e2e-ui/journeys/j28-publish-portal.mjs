// Journey 28: a saved portal becomes a ZIP from the publish page, and a wrong server or cloud
// token is explained.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  BENCHMARK_FIELDS,
  BENCHMARK_FIELDS_SOURCE,
  BENCHMARK_STARTER,
  PUBLISH_URL_PATH
} from '../lib/journeyFacts.mjs';
import {
  answerPublishingQuestions,
  answerFileDialog,
  createProfile,
  startFromNoApp
} from '../lib/flows.mjs';
import { assert } from '../lib/session.mjs';

const J = 'J28 publish a portal';
const PROFILE = 'Publish Host';
const DATABASE = 'Quality';
const LAYOUT = 'Customers';
const INTAKE = PUBLISH_URL_PATH.split('/').pop();

export async function run(ctx) {
  const { s, mock } = ctx;
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'fmweb-zip-'));
  (ctx.cleanups ??= []).push(() => fs.rmSync(work, { recursive: true, force: true }));
  const review = { intake: INTAKE, layout: LAYOUT, fields: BENCHMARK_FIELDS };
  let wv;

  await s.step(
    J,
    'Publish… in the form editor opens the publish page',
    'the page names the FileMaker file and offers a server and a ZIP',
    async () => {
      await createProfile(s, {
        name: PROFILE,
        url: mock.baseUrl,
        database: DATABASE,
        username: 'tester',
        password: 'testpass1'
      });
      await startFromNoApp(s);
      await s.cmd('FileMaker: Create FM Web App');
      await s.pick(BENCHMARK_STARTER);
      await s.pick(BENCHMARK_FIELDS_SOURCE);
      await s.pick(PROFILE);
      await s.pick(LAYOUT);
      await s.pickMany([]);
      const editor = await s.webview('#app-form');
      await editor.locator('#save').click();
      await s.page.waitForTimeout(1500);
      await editor.locator('[data-action="publish"]').click();
      wv = await s.webview('#serverForm');
      const text = await wv.locator('#connectionText').innerText();
      assert(text.includes(DATABASE), `connection: "${text}"`);
      assert((await wv.locator('#username').inputValue()) === 'tester', 'no account was suggested');
      await s.shot('publish-page');
      return text;
    }
  );

  await s.step(
    J,
    'a FileMaker address without HTTPS is explained first',
    'the page says what to fix before it asks about any form',
    async () => {
      await wv.locator('#address').fill('portal.fmweb-check.invalid');
      await wv.locator('#host').fill('127.0.0.1');
      await wv.locator('#user').fill('nobody');
      await wv.locator('#publishBtn').click();
      await wv.locator('#problem:not(.hidden)').waitFor({ timeout: 30000 });
      assert(!(await s.pickerOpen()), 'forms were asked for before the connection was checked');
      const text = await wv.locator('#problemText').innerText();
      // The mock answers on plain HTTP, which would send the website's password in the clear.
      assert(/must use https/.test(text), `problem: "${text}"`);
      await s.shot('publish-problem');
      return text;
    }
  );

  await s.step(
    J,
    'a new DigitalOcean server is offered, with its price before anything is ordered',
    'the page asks for a token and explains one that cannot be right',
    async () => {
      await wv.locator('input[value="cloud"]').check();
      await wv.locator('#cloudToken').fill('not a token');
      await wv.locator('#cloudAddress').fill('portal.example.com');
      assert(!(await wv.locator('#cloudOffer').isVisible()), 'an offer without prices is shown');
      // This never leaves the computer: a token with spaces is refused before any request.
      await wv.locator('#cloudBtn').click();
      await wv.locator('#problemText', { hasText: 'access token' }).waitFor({ timeout: 30000 });
      await s.shot('publish-digitalocean');
      return wv.locator('#problemText').innerText();
    }
  );

  await s.step(
    J,
    'the ZIP holds everything and no password',
    'the file opens, has the website, the web server settings and the instructions',
    async () => {
      const zip = path.join(work, 'portal.zip');
      await wv.locator('input[value="zip"]').check();
      await wv.locator('#zipAddress').fill('portal.example.com');
      await wv.locator('#zipBtn').click();
      await answerPublishingQuestions(
        s,
        review,
        async (approved) => approved && (await s.pickerOpen())
      );
      await answerFileDialog(s, zip);
      await wv.locator('#notice', { hasText: 'Saved to' }).waitFor({ timeout: 30000 });
      await s.shot('publish-zip');
      execFileSync('unzip', ['-q', zip, '-d', work]);
      const [folder] = fs.readdirSync(work).filter((name) => name !== 'portal.zip');
      const root = path.join(work, folder);
      for (const file of [
        'START-HERE.md',
        'compose.yaml',
        'Caddyfile',
        'runtime-next/package.json'
      ])
        assert(fs.existsSync(path.join(root, file)), `${file} is missing`);
      assert(
        fs.readFileSync(path.join(root, 'Caddyfile'), 'utf8').includes('portal.example.com {'),
        'the web address was not filled in'
      );
      assert(!fs.existsSync(path.join(root, 'portal.env')), 'the ZIP holds a settings file');
      return `${folder}, ${Math.round(fs.statSync(zip).size / 1024)} KB`;
    }
  );
  await s.closeAllEditors();
}
