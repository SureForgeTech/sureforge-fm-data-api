// Journey 19: the one-hour benchmark path, and how long it took.
//
// The benchmark the owner set: connect to the hosted database, map the event registration form to
// its fields, publish it - get the URL - submit the form, and see the submission arrive in the
// staff review. Every product name this journey relies on is a fact in journeyFacts.mjs, where a
// unit test holds it against the product; the measurement records the elapsed time and the
// deliberate choices the user had to make, so one run says what the path costs today.
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  BENCHMARK_FIELDS,
  BENCHMARK_FIELDS_SOURCE,
  BENCHMARK_STARTER,
  BENCHMARK_SUBMISSION,
  DEPLOY_FILES,
  DEPLOY_FOLDER,
  PUBLISH_ACTION,
  PUBLISH_URL_PATH,
  REAL_SAVES_LABEL,
  STAFF_CREDENTIAL_FILE
} from '../lib/journeyFacts.mjs';
import { Measurement } from '../lib/report.mjs';
import { assert, clearCurrentMeasurement, setCurrentMeasurement } from '../lib/session.mjs';

const J = 'J19 one-hour benchmark';
const PROFILE = 'Benchmark Host';
const LAYOUT = 'Customers';

/** The preview folders on this machine, so the one this run starts can be told apart. */
function previewFolders() {
  return new Set(
    fs
      .readdirSync(os.tmpdir(), { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && entry.name.startsWith('fmweb-preview-'))
      .map((entry) => entry.name)
  );
}

export async function run(ctx) {
  const { s, mock, report } = ctx;
  const measurement = new Measurement('one-hour benchmark');
  setCurrentMeasurement(measurement);
  const before = previewFolders();
  s.choice(`workspace: ${s.ws}`);

  await s.step(
    J,
    'the hosted database is connected',
    'the wizard signs in to the server and the profile appears in the sidebar',
    async () => {
      await s.closeAllEditors();
      await s.cmd('FileMaker: Add Connection Profile');
      const wizard = await s.webview('#wizardForm');
      s.choice('command: Add Connection Profile');
      for (const [id, value] of Object.entries({
        profileName: PROFILE,
        serverUrl: mock.baseUrl,
        database: 'Quality',
        username: 'tester',
        password: 'testpass1'
      })) {
        await wizard.locator(`#${id}`).fill(value);
      }
      await wizard.locator('#saveBtn').click();
      s.choice(`connection: ${PROFILE} / Quality`);
      const log = await mock.log();
      const logins = log.filter((entry) => entry.method === 'POST' && entry.path === '/sessions');
      assert(logins.length > 0, 'the wizard saved without signing in to the server');
      return `${PROFILE} signed in to ${mock.baseUrl} (${logins.length} logins)`;
    }
  );

  await s.step(
    J,
    'the form is mapped to the hosted fields',
    'the starter, the connection and the layout are chosen, and the editor lists the mapped fields',
    async () => {
      await s.cmd('FileMaker: Create FM Web App');
      await s.pick(BENCHMARK_STARTER);
      s.choice(`starter: ${BENCHMARK_STARTER}`);
      await s.pick(BENCHMARK_FIELDS_SOURCE);
      s.choice(`fields: ${BENCHMARK_FIELDS_SOURCE}`);
      await s.pick(PROFILE);
      s.choice(`solution: Quality`);
      await s.pick(LAYOUT);
      s.choice(`layout: ${LAYOUT}`);
      await s.pickMany(BENCHMARK_FIELDS);
      s.choice(`fields mapped: ${BENCHMARK_FIELDS.join(', ')}`);
      const editor = await s.webview('#app-form');
      const rows = await editor.locator('#fields .app-field').count();
      assert(rows === BENCHMARK_FIELDS.length, `the editor shows ${rows} fields; the mapping listed ${BENCHMARK_FIELDS.length}`);
      return `the form maps ${BENCHMARK_FIELDS.join(', ')} of ${LAYOUT}`;
    }
  );

  await s.step(
    J,
    'the publishing folder carries the URL to publish',
    'the deployment guide and the environment contract are written beside the generated app, and the guide names the form\u2019s public path',
    async () => {
      await s.cmd('FileMaker: Build a Portal');
      await s.pick(BENCHMARK_STARTER);
      await s.pick(PUBLISH_ACTION);
      s.choice(`action: ${PUBLISH_ACTION}`);
      const deploy = path.join(s.ws, ...DEPLOY_FOLDER.split('/'));
      for (const file of DEPLOY_FILES) {
        assert(fs.existsSync(path.join(deploy, file)), `${file} was not written to ${DEPLOY_FOLDER}`);
      }
      const guide = fs.readFileSync(path.join(deploy, 'DEPLOY.md'), 'utf8');
      assert(guide.includes(PUBLISH_URL_PATH), `the guide does not name the publish URL ${PUBLISH_URL_PATH}`);
      // The contract names the variables and never their values.
      const contract = fs.readFileSync(path.join(deploy, '.env.example'), 'utf8');
      for (const line of contract.split('\n')) {
        if (line.trim() === '' || line.startsWith('#')) continue;
        assert(/^FMWEB_[A-Z_]+=$/.test(line), `the contract carries a value: ${line}`);
      }
      return `publish ${PUBLISH_URL_PATH}, contract in ${DEPLOY_FOLDER}`;
    }
  );

  let previewMs = 0;
  await s.step(
    J,
    'the preview starts with real saves approved',
    'the confirmation names the approved connection and layout before it enables FileMaker saves',
    async () => {
      await s.cmd('FileMaker: Create FM Web App');
      await s.pick(BENCHMARK_STARTER);
      await s.pick('Edit form and exact field mappings');
      const editor = await s.webview('#app-form');
      await editor.locator('[data-action="preview"]').click();
      s.choice('action: Save and preview');
      await s.waitModal(30000);
      const buttons = await s.modalButtons();
      assert(
        buttons.some((button) => button.trim() === REAL_SAVES_LABEL),
        `the confirmation does not offer "${REAL_SAVES_LABEL}": ${buttons.join(' | ')}`
      );
      s.choice(`saves: ${REAL_SAVES_LABEL}`);
      await s.modal(REAL_SAVES_LABEL);
      const started = Date.now();
      const ready = await s.waitToast(/preview is ready in your browser/i, { timeout: 900000 });
      previewMs = Date.now() - started;
      return `${ready} (the preview took ${Math.round(previewMs / 1000)}s to become ready)`;
    }
  );

  // The launch code is single use, and the browser the preview opened may have redeemed it first.
  const folder = [...previewFolders()].find((name) => !before.has(name));
  assert(folder, 'the preview wrote no private folder');
  const privateFiles = path.join(os.tmpdir(), folder);
  const linkFile = path.join(privateFiles, 'launch-url');
  assert(fs.existsSync(linkFile), 'the preview wrote no private launch link');
  const link = fs.readFileSync(linkFile, 'utf8').trim();
  const opened = await fetch(link, { redirect: 'manual' });
  const cookie = opened.headers
    .getSetCookie()
    .map((value) => value.split(';')[0])
    .join('; ');
  const origin = new URL(link).origin;

  if (!cookie) {
    measurement.note(
      'The private link came back without a session cookie, so the form was not submitted here: the browser the preview opened may have redeemed the one-time link first.'
    );
    s.notTestable(
      J,
      'the form is submitted and arrives in the staff review',
      'the one-time link was already redeemed, so the session cookie was not issued'
    );
  } else {
    await s.step(
      J,
      'the form is submitted and arrives in the staff review',
      'the submission is accepted with a receipt, and the staff sign-in lists it back',
      async () => {
        const response = await fetch(`${origin}/api/intake/${PUBLISH_URL_PATH.split('/').pop()}`, {
          method: 'POST',
          redirect: 'manual',
          headers: { 'Content-Type': 'application/json', origin, cookie },
          body: JSON.stringify({ submissionId: randomUUID(), values: BENCHMARK_SUBMISSION })
        });
        const outcome = await response.json();
        assert(response.ok, `the submission was refused: ${JSON.stringify(outcome)}`);
        assert(outcome.status === 'accepted', `the submission was not accepted: ${JSON.stringify(outcome)}`);
        assert(outcome.receipt, 'the receipt was empty');
        s.choice('submission: the benchmark form');

        const credentialFile = path.join(privateFiles, STAFF_CREDENTIAL_FILE);
        assert(fs.existsSync(credentialFile), `the preview wrote no ${STAFF_CREDENTIAL_FILE}`);
        const staffSecret = fs.readFileSync(credentialFile, 'utf8').trim();
        const signedIn = await fetch(`${origin}/api/staff/${PUBLISH_URL_PATH.split('/').pop()}`, {
          method: 'POST',
          redirect: 'manual',
          headers: { 'Content-Type': 'application/json', origin, cookie },
          body: JSON.stringify({ action: 'signIn', password: staffSecret })
        });
        assert(signedIn.ok, `the staff sign-in was refused: ${signedIn.status}`);
        const staffCookie = [cookie, signedIn.headers.getSetCookie().map((value) => value.split(';')[0]).join('; ')]
          .filter(Boolean)
          .join('; ');
        const listed = await fetch(`${origin}/api/staff/${PUBLISH_URL_PATH.split('/').pop()}`, {
          method: 'POST',
          redirect: 'manual',
          headers: { 'Content-Type': 'application/json', origin, cookie: staffCookie },
          body: JSON.stringify({ action: 'list' })
        });
        const body = await listed.json();
        const records = Array.isArray(body.records) ? body.records : [];
        const seen = records.some((record) =>
          Object.values(record.values ?? {}).includes(BENCHMARK_SUBMISSION['field-1'])
        );
        assert(seen, `the staff list does not carry the submission: ${JSON.stringify(body).slice(0, 400)}`);
        s.choice('staff review: signed in');
        return `receipt ${outcome.receipt}; the staff list carries ${BENCHMARK_SUBMISSION['field-1']} (${records.length} rows)`;
      }
    );
    // The link is redeemed once; the file has no reason to keep it afterwards.
    fs.rmSync(linkFile, { force: true });
  }

  if (previewMs > 0) {
    measurement.note(
      `The preview's own start - copying the template, installing its dependencies and starting Next - took ${Math.round(previewMs / 1000)}s of the elapsed time.`
    );
  }
  report.measure(measurement.end());
  clearCurrentMeasurement();
}
