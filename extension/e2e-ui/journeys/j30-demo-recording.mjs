// Journey 30: the whole path from a fresh install to a live website, recorded as it happens.
//
//   E2E_DEMO=1 E2E_ONLY=j30 npm run test:e2e-ui
//
// It connects, picks a template, checks the matches, downloads the ZIP, follows START-HERE.md on
// this computer with Docker, sends the form as a visitor and finds the record in the staff area.
// FileMaker is the mock server and the web server makes its own certificate, so this is not proof
// of a real FileMaker Server or a cloud host. Off by default: it needs Docker and ports 80 and 443.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { answerFileDialog, answerPublishingQuestions } from '../lib/flows.mjs';
import { assert, loadDeps } from '../lib/session.mjs';

const J = 'J30 demo recording';
const FILE = 'Sales';
const LAYOUT = 'Contacts';
const FORM = 'contact-form';
const ADDRESS = 'portal.localhost';
const STAFF_PASSWORD = 'demo staff password';
const SIZE = { width: 1280, height: 800 };
const pause = (ms) => new Promise((done) => setTimeout(done, ms));

export async function run(ctx) {
  if (process.env.E2E_DEMO !== '1') {
    console.log('J30 skipped: set E2E_DEMO=1 to record the demo');
    return;
  }
  const { s, mock, artifacts } = ctx;
  const out = path.join(artifacts, 'demo');
  fs.mkdirSync(out, { recursive: true });
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'fmweb-demo-'));
  let project;
  (ctx.cleanups ??= []).push(() => {
    if (project)
      execFileSync('docker', ['compose', 'down', '--volumes', '--rmi', 'local'], {
        cwd: project,
        stdio: 'ignore'
      });
    fs.rmSync(work, { recursive: true, force: true });
  });
  const captions = [];
  let clip;
  let clipStart;
  const say = (text) => captions.push({ clip, at: (Date.now() - clipStart) / 1000, text });

  await s.restart({ size: [SIZE.width, SIZE.height], recordVideo: { dir: out, size: SIZE } });
  clip = 'editor';
  clipStart = Date.now();
  const type = async (field, text) => {
    await field.click();
    await field.pressSequentially(text, { delay: 35 });
    await pause(250);
  };
  /** The pictures on the Marketplace page. */
  const picture = (name) =>
    s.page.screenshot({ path: path.join(out, `${name}.png`), scale: 'css' });
  let matches;

  await s.step(J, 'connect', 'the file is found and connected', async () => {
    await s.cmd('FileMaker: Add Connection Profile');
    const wv = await s.webview('#wizardForm');
    await s.page.keyboard.press('ControlOrMeta+b');
    say('Enter your server address, account and password');
    await pause(1500);
    await type(wv.locator('#serverUrl'), mock.baseUrl);
    await type(wv.locator('#username'), 'tester');
    await type(wv.locator('#password'), 'testpass1');
    say('Find your files and pick one');
    await wv.locator('#findFilesBtn').click();
    const file = wv.locator('#fileList .file-choice', { hasText: FILE }).first();
    await file.waitFor({ timeout: 20000 });
    await s.shot('demo-files');
    await pause(1500);
    await file.click();
    await pause(900);
    // The picture shows an example address, not the port of the mock server.
    const address = wv.locator('#serverUrl');
    await address.evaluate((input) => (input.value = 'https://fm.example.com'));
    await picture('connection-setup');
    await address.evaluate((input, value) => (input.value = value), mock.baseUrl);
    await wv.locator('#connectBtn').click();
    await wv.locator('#nextSteps:not(.hidden)').waitFor({ timeout: 30000 });
    say('Connected. Build a web portal');
    await pause(1800);
    await wv.locator('[data-step="build"]').click();
    assert(true);
  });

  await s.step(J, 'choose a template', 'the fields are matched and the form is saved', async () => {
    const wv = await s.webview('#cards');
    await wv.locator('.card').first().waitFor({ timeout: 20000 });
    say('Choose one of fourteen templates');
    await pause(2500);
    await picture('templates');
    await wv.locator(`[data-template="${FORM}"]`).click();
    await wv.locator('#layout:not([disabled])').waitFor({ timeout: 20000 });
    await pause(900);
    await wv.locator('#layout').selectOption(LAYOUT);
    await wv.locator('#matchForm:not(.hidden)').waitFor({ timeout: 20000 });
    say('Check the FileMaker fields it suggests');
    await wv.locator('#createBtn').scrollIntoViewIfNeeded();
    await pause(2800);
    await picture('template-match');
    matches = await wv
      .locator('#questions select')
      .evaluateAll((all) => all.map((one) => one.value).filter(Boolean));
    assert(matches.length > 1, `matches: ${matches}`);
    await wv.locator('#createBtn').click();
    const editor = await s.webview('#app-form');
    say('Save the form, then publish');
    await pause(1800);
    await editor.locator('#save').click();
    await pause(1800);
    await editor.locator('[data-action="publish"]').click();
  });

  await s.step(J, 'publish as a ZIP', 'everything needed to run it is in one file', async () => {
    const wv = await s.webview('#serverForm');
    say('Publish to your own server, or download a ZIP');
    await pause(2800);
    await s.shot('demo-publish');
    await wv.locator('input[value="zip"]').check();
    await type(wv.locator('#zipAddress'), ADDRESS);
    await wv.locator('#zipBtn').click();
    say('Approve exactly what goes online');
    await answerPublishingQuestions(
      s,
      { intake: FORM, layout: LAYOUT, fields: matches },
      async (approved) => approved && (await s.pickerOpen())
    );
    const zip = path.join(work, 'portal.zip');
    await answerFileDialog(s, zip);
    await wv.locator('#notice', { hasText: 'Saved to' }).waitFor({ timeout: 30000 });
    await pause(1800);
    execFileSync('unzip', ['-q', zip, '-d', work]);
    project = path.join(
      work,
      fs.readdirSync(work).find((name) => name !== 'portal.zip')
    );
    return `${Math.round(fs.statSync(zip).size / 1024)} KB`;
  });
  const editorVideo = s.page.video();
  await s.restart();
  await editorVideo.saveAs(path.join(out, 'editor.webm'));

  await s.step(
    J,
    'run it on a server',
    'the steps in START-HERE.md start the website',
    async () => {
      // The container reaches the mock through a relay, because the mock listens on this computer only.
      const relay = http.createServer((request, response) => {
        const target = new URL(mock.baseUrl);
        const forward = http.request(
          {
            hostname: target.hostname,
            port: target.port,
            path: request.url,
            method: request.method,
            headers: { ...request.headers, host: target.host }
          },
          (answer) => {
            response.writeHead(answer.statusCode, answer.headers);
            answer.pipe(response);
          }
        );
        forward.on('error', () => response.destroy());
        request.pipe(forward);
      });
      await new Promise((done) => relay.listen(0, '127.0.0.1', done));
      ctx.cleanups.push(() => relay.close());
      fs.writeFileSync(
        path.join(project, 'portal.env'),
        [
          `FMWEB_DATA_API_URL=http://host.docker.internal:${relay.address().port}/fmi/data/vLatest`,
          `FMWEB_DATA_DATABASE=${FILE}`,
          'FMWEB_DATA_USERNAME=tester',
          'FMWEB_DATA_PASSWORD=testpass1',
          `FMWEB_STAFF_ACCOUNTS='staff=${STAFF_PASSWORD}:edit'`,
          // Only for the mock, which has no certificate.
          'FMWEB_ALLOW_INSECURE_DATA_API=1',
          ''
        ].join('\n'),
        { mode: 0o600 }
      );
      const from = Date.now();
      // Asynchronous, so the relay in this process keeps answering while the website builds.
      const { spawn } = await import('node:child_process');
      const log = [];
      const code = await new Promise((done, fail) => {
        const child = spawn('docker', ['compose', 'up', '-d', '--build', '--wait'], {
          cwd: project
        });
        child.stdout.on('data', (chunk) => log.push(chunk));
        child.stderr.on('data', (chunk) => log.push(chunk));
        child.on('error', fail);
        child.on('close', done);
      });
      assert(
        code === 0,
        `docker compose failed: ${log
          .join('')
          .split('\n')
          .filter((line) => /error|failed|unhealthy|already/i.test(line))
          .join(' | ')
          .slice(-1500)}`
      );
      return `built and started in ${Math.round((Date.now() - from) / 1000)}s`;
    }
  );

  const { chromium } = loadDeps();
  const browser = await chromium.launch(
    process.env.E2E_CHROMIUM ? { executablePath: process.env.E2E_CHROMIUM } : { channel: 'chrome' }
  );
  (ctx.cleanups ??= []).push(() => browser.close());
  const context = await browser.newContext({
    viewport: SIZE,
    ignoreHTTPSErrors: true,
    recordVideo: { dir: out, size: SIZE }
  });
  const page = await context.newPage();
  clip = 'website';
  clipStart = Date.now();
  const lastName = 'Rivera';

  await s.step(J, 'a visitor sends the form', 'the website says it was received', async () => {
    await page.goto(`https://${ADDRESS}/intake/${FORM}`);
    say('Your form is online');
    await pause(1800);
    for (const [label, answer] of [
      ['First name', 'Sam'],
      ['Last name', lastName],
      ['Email address', 'sam@example.com'],
      ['How can we help?', 'Please call me about a quote.']
    ]) {
      const field = page.getByLabel(label);
      await field.click();
      await field.pressSequentially(answer, { delay: 35 });
    }
    await page.screenshot({ path: path.join(out, 'form.png') });
    await pause(700);
    await page.locator('form button[type=submit]').click();
    await page.getByText('Submission received').waitFor({ timeout: 30000 });
    say('The answer is saved in FileMaker');
    await pause(2500);
    await page.screenshot({ path: path.join(out, 'receipt.png') });
    const session = await fetch(`${mock.baseUrl}/fmi/data/vLatest/databases/${FILE}/sessions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Basic ${Buffer.from('tester:testpass1').toString('base64')}`
      },
      body: '{}'
    });
    const found = await fetch(
      `${mock.baseUrl}/fmi/data/vLatest/databases/${FILE}/layouts/${LAYOUT}/_find`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session.headers.get('x-fm-data-access-token')}`
        },
        body: JSON.stringify({ query: [{ Email: '==sam@example.com' }] })
      }
    ).then((answer) => answer.json());
    assert(
      JSON.stringify(found.response?.data ?? '').includes(lastName),
      `the record is not in FileMaker: ${JSON.stringify(found.messages)}`
    );
    return `record ${found.response.data.at(-1).recordId}`;
  });

  await s.step(J, 'staff see the record', 'the new record is in the staff list', async () => {
    await page.goto(`https://${ADDRESS}/staff/${FORM}`);
    say('Staff sign in to review it');
    await pause(1200);
    await page.locator('input[type=password]').pressSequentially(STAFF_PASSWORD, { delay: 35 });
    await page.getByRole('button', { name: 'Sign in' }).click();
    const row = page.getByRole('row').filter({ hasText: lastName });
    await row.waitFor({ timeout: 30000 });
    await pause(1200);
    await row.scrollIntoViewIfNeeded();
    await pause(1200);
    await row.getByRole('button', { name: 'Open' }).click();
    const record = page.getByRole('region', { name: /^Record / });
    await record.waitFor({ timeout: 30000 });
    say('The record opens beside the list');
    await pause(3000);
    await page.screenshot({ path: path.join(out, 'staff.png') });
    const place = await record.boundingBox();
    assert(place && place.y >= 0 && place.y < 200, `the record is out of view at ${place?.y}`);
  });
  const video = page.video();
  await context.close();
  await video.saveAs(path.join(out, 'website.webm'));
  fs.writeFileSync(path.join(out, 'captions.json'), JSON.stringify(captions, null, 2));
}
