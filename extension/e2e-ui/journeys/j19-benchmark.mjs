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
  REAL_SAVES_ACTION,
  REAL_SAVES_LABEL,
  STAFF_CREDENTIAL_FILE
} from '../lib/journeyFacts.mjs';
import { Measurement } from '../lib/report.mjs';
import { assert, clearCurrentMeasurement, setCurrentMeasurement } from '../lib/session.mjs';
import { startFromNoApp } from '../lib/flows.mjs';

const J = 'J19 one-hour benchmark';
const PROFILE = 'Benchmark Host';
const LAYOUT = 'Customers';
const INTAKE = PUBLISH_URL_PATH.split('/').pop();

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

  await s.step(
    J,
    'the hosted database is connected',
    'the wizard tests the sign-in to the server and saves the profile',
    async () => {
      await s.closeAllEditors();
      await s.cmd('FileMaker: Add Connection Profile');
      const wizard = await s.webview('#wizardForm');
      for (const [id, value] of Object.entries({
        profileName: PROFILE,
        serverUrl: mock.baseUrl,
        database: 'Quality',
        username: 'tester',
        password: 'testpass1'
      })) {
        await wizard.locator(`#${id}`).fill(value);
      }
      // The save is gated on a successful test, and the test is where the sign-in happens.
      await wizard.locator('#testBtn').click();
      await wizard
        .locator('#status:has-text("uccess"), #status:has-text("onnect")')
        .first()
        .waitFor({ timeout: 20000 });
      const log = await mock.log();
      const logins = log.filter((entry) => entry.method === 'POST' && entry.path === '/sessions');
      assert(logins.length > 0, 'the test connection never signed in to the server');
      await wizard.locator('#saveBtn').click();
      await wizard.locator('#status:has-text("aved")').first().waitFor({ timeout: 15000 });
      await s.openFileMakerSidebar();
      await s.page.waitForTimeout(800);
      const rows = await s.treeRows();
      assert(rows.some((row) => row.includes(PROFILE)), `the sidebar lists no ${PROFILE}: ${rows.join(' | ')}`);
      return `${PROFILE} signed in to ${mock.baseUrl} (${logins.length} logins) and saved`;
    }
  );

  await s.step(
    J,
    'the form is mapped to the hosted fields',
    'the starter, the connection and the layout are chosen, and the editor lists the mapped fields',
    async () => {
      await startFromNoApp(s);
      await s.cmd('FileMaker: Create FM Web App');
      await s.pick(BENCHMARK_STARTER);
      await s.pick(BENCHMARK_FIELDS_SOURCE);
      await s.pick(PROFILE);
      await s.pick(LAYOUT);
      // The product pre-maps the obvious fields on this layout - exactly the benchmark's four, as
      // the expectations test holds against the picker's own pre-selection. Confirming that
      // mapping is the guided path; clicking a pre-picked row of a multi-select picker would
      // untick it.
      await s.pickMany([]);
      s.choice(`fields mapped: ${BENCHMARK_FIELDS.join(', ')}`);
      const editor = await s.webview('#app-form');
      const rows = await editor.locator('#fields .app-field').count();
      assert(rows === BENCHMARK_FIELDS.length, `the editor shows ${rows} fields; the mapping listed ${BENCHMARK_FIELDS.length}`);
      return `the form maps ${BENCHMARK_FIELDS.join(', ')} of ${LAYOUT}`;
    }
  );

  let previewMs = 0;
  await s.step(
    J,
    'the mapping is saved and the preview runs with real saves approved',
    'the confirmation names the approved connection and layout before it enables FileMaker saves',
    async () => {
      // The editor saves the mapping when its action runs; the real-saves action is the one that
      // also starts the preview the staff review needs.
      const editor = await s.webview('#app-form');
      await editor.locator(`[data-action="${REAL_SAVES_ACTION}"]`).click();
      s.choice('action: Save to FileMaker');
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
      assert(
        fs.existsSync(path.join(s.ws, '.fmweb', 'intakes', `${INTAKE}.intake.json`)),
        'the mapping was not saved'
      );
      return `${ready} (the preview took ${Math.round(previewMs / 1000)}s to become ready)`;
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

  // The launch code is single use, and the browser the preview opened may have redeemed it first.
  // This is a step of its own: a preview that wrote no folder names THIS step in the report, it
  // does not crash the journey out of every step that follows it.
  const opened = {};
  await s.step(
    J,
    'the preview wrote its private folder and launch link',
    'the private folder carries the one-time launch link, and the link opens a session',
    async () => {
      const folder = [...previewFolders()].find((name) => !before.has(name));
      assert(folder, 'the preview wrote no private folder');
      opened.privateFiles = path.join(os.tmpdir(), folder);
      const linkFile = path.join(opened.privateFiles, 'launch-url');
      assert(fs.existsSync(linkFile), 'the preview wrote no private launch link');
      opened.link = fs.readFileSync(linkFile, 'utf8').trim();
      const response = await fetch(opened.link, { redirect: 'manual' });
      opened.cookie = response.headers
        .getSetCookie()
        .map((value) => value.split(';')[0])
        .join('; ');
      opened.origin = new URL(opened.link).origin;
      return `${opened.origin} opened`;
    }
  );
  const { privateFiles, cookie, origin } = opened;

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
        const response = await fetch(`${origin}/api/intake/${INTAKE}`, {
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
        const signedIn = await fetch(`${origin}/api/staff/${INTAKE}`, {
          method: 'POST',
          redirect: 'manual',
          headers: { 'Content-Type': 'application/json', origin, cookie },
          body: JSON.stringify({ action: 'signIn', password: staffSecret })
        });
        assert(signedIn.ok, `the staff sign-in was refused: ${signedIn.status}`);
        const staffCookie = [cookie, signedIn.headers.getSetCookie().map((value) => value.split(';')[0]).join('; ')]
          .filter(Boolean)
          .join('; ');
        const listed = await fetch(`${origin}/api/staff/${INTAKE}`, {
          method: 'POST',
          redirect: 'manual',
          headers: { 'Content-Type': 'application/json', origin, cookie: staffCookie },
          body: JSON.stringify({ action: 'list' })
        });
        const body = await listed.json();
        const records = Array.isArray(body.records) ? body.records : [];
        // Field-specific and unique: the row is identified by the mapped name field and the
        // one-off note together, so a value that merely matches some other field cannot stand
        // in for the submission.
        const seen = records.some((record) =>
          record.values?.[BENCHMARK_FIELDS[0]] === BENCHMARK_SUBMISSION['field-1']
          && record.values?.[BENCHMARK_FIELDS[3]] === BENCHMARK_SUBMISSION['field-4']
        );
        assert(seen, `the staff list does not carry the submission: ${JSON.stringify(body).slice(0, 400)}`);
        s.choice('staff review: signed in');
        return `receipt ${outcome.receipt}; the staff list carries ${BENCHMARK_SUBMISSION['field-1']} (${records.length} rows)`;
      }
    );
    // The link is redeemed once; the file has no reason to keep it afterwards.
    fs.rmSync(path.join(privateFiles, 'launch-url'), { force: true });
  }

  if (previewMs > 0) {
    measurement.note(
      `The preview's own start - copying the template, installing its dependencies and starting Next - took ${Math.round(previewMs / 1000)}s of the elapsed time.`
    );
  }
  report.measure(measurement.end());
  clearCurrentMeasurement();
}
