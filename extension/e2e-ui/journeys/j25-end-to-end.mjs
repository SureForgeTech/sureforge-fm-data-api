// Journey 25: author and verify a local production portal that works with VS Code closed.
//
// This is the journey the roadmap's Phase 1 exit criteria ask for. The harness has already
// installed the packaged VSIX into a clean profile (not a source checkout) and started the mock
// FileMaker server; this journey covers the rest: create a portal from a starter, edit it (a
// second page and a conditional field), preview it, run Prepare for publishing, copy the
// deployment out of the workspace the way an operator would, CLOSE VS Code, build and start the
// production app with the environment contract pointed at the mock, submit the form, and confirm
// the record both in the mock and in the staff area. The measurement records how long that path
// took and every event the script logged on the way. It is a scripted local run against a mock
// FileMaker server, not a first-time human deployment, and it starts after tool setup.
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  APP_BUILD_COMMAND,
  APP_START_COMMAND,
  ACTIVE_BUNDLE_FOLDER,
  BENCHMARK_FIELDS,
  BENCHMARK_FIELDS_SOURCE,
  BENCHMARK_STARTER,
  BENCHMARK_SUBMISSION,
  PUBLISH_URL_PATH
} from '../lib/journeyFacts.mjs';
import { createProfile, preparePortalRelease, startFromNoApp } from '../lib/flows.mjs';
import { startPrivatePreview } from '../lib/privatePreview.mjs';
import { Measurement } from '../lib/report.mjs';
import {
  assert,
  clearCurrentMeasurement,
  safeEnv,
  setCurrentMeasurement
} from '../lib/session.mjs';

const J = 'J25 end-to-end';
const PROFILE = 'End-to-end Host';
const LAYOUT = 'Customers';
const DATABASE = 'Quality';
const INTAKE = PUBLISH_URL_PATH.split('/').pop();
const PORT = 3123;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const STAFF_SECRET = 'journey-staff-secret';

function exec(cwd, command, args, env) {
  return new Promise((resolve, reject) => {
    execFile(command, args, { cwd, env, timeout: 900000 }, (error, stdout, stderr) =>
      // The error's own message names a missing folder or a spawn failure, which leave stderr empty.
      error
        ? reject(
            new Error(
              `${command} ${args.join(' ')} failed in ${cwd}: ${error.message.slice(0, 300)} ${String(stderr).slice(-400)}`
            )
          )
        : resolve(stdout)
    );
  });
}

export async function run(ctx) {
  const { s, mock, report, vsix } = ctx;
  const started = Date.now();
  const measurement = new Measurement('authoring to verified local portal');
  setCurrentMeasurement(measurement);
  const cleanups = [];
  const cleanupHost = async () => {
    while (cleanups.length) {
      try {
        await cleanups.pop()();
      } catch {
        /* best effort */
      }
    }
  };
  (ctx.cleanups ??= []).push(cleanupHost);
  const submission = { ...BENCHMARK_SUBMISSION, 'field-4': `Portal QA ${randomUUID()}` };

  await s.step(
    J,
    'the packaged extension is what runs',
    'the journey works from the VSIX in a clean profile, not from a source checkout',
    async () => {
      assert(fs.existsSync(vsix), 'the journey must run against a packaged VSIX');
      s.choice('install: the packaged VSIX in a clean VS Code profile');
      return `installed ${path.basename(vsix)}`;
    }
  );

  await s.step(
    J,
    'the host database is connected',
    'the connection wizard tests the sign-in and saves the profile',
    async () => {
      await createProfile(s, {
        name: PROFILE,
        url: mock.baseUrl,
        database: DATABASE,
        username: 'tester',
        password: 'testpass1'
      });
      s.choice(`connection: ${PROFILE} / ${DATABASE} / ${LAYOUT}`);
      return `profile ${PROFILE} saved`;
    }
  );

  await s.step(
    J,
    'a portal is created from a starter and edited',
    'a second page and a conditional field are added and the preview opens',
    async () => {
      // The journey creates the app it later submits to, so the wizard must ask where its fields
      // come from and the mapping below is required, not best-effort: a starter already saved
      // reopens as it is, and skipping the mapping here would hand the submission step a form with
      // none of the fields it posts. startFromNoApp clears what earlier journeys of the run left.
      await startFromNoApp(s);
      await s.cmd('FileMaker: Create FM Web App');
      await s.pick(BENCHMARK_STARTER);
      s.choice(`starter: ${BENCHMARK_STARTER}`);
      await s.pick(BENCHMARK_FIELDS_SOURCE);
      s.choice(`fields: ${BENCHMARK_FIELDS_SOURCE}`);
      await s.pick(PROFILE);
      await s.pick(LAYOUT);
      await s.pickMany([]);
      const editor = await s.webview('#app-form');
      // A second page, and a field that appears only when another equals a value.
      await editor.locator('[data-page-add]').click();
      s.choice('edit: a second page');
      const rows = await editor.locator('.app-field').all();
      await rows[1].locator('.showwhen').selectOption('field-1');
      await rows[1].locator('.showwhen-value').fill(submission['field-1']);
      s.choice('edit: a conditional field');
      const { ready } = await startPrivatePreview(s, async () => {
        await editor.locator('[data-action="preview"]').click();
        await s.waitModal(30000);
        await s.modal('Run');
      });
      assert(
        (await editor.locator('.app-page').count()) === 2,
        'the previewed editor does not show two pages'
      );
      return ready;
    }
  );

  let host;
  await s.step(
    J,
    'Prepare for publishing writes the deployment contract',
    'the active deployment bundle is copied out with its guide and environment contract',
    async () => {
      const bundle = await preparePortalRelease(s, BENCHMARK_STARTER, {
        intake: INTAKE,
        layout: LAYOUT,
        fields: BENCHMARK_FIELDS
      });
      const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'fmweb-host-'));
      cleanups.push(() => fs.rmSync(copy, { recursive: true, force: true }));
      fs.cpSync(bundle, copy, { recursive: true });
      assert(
        fs.existsSync(path.join(copy, 'runtime-next', 'package.json')),
        'the runtime did not travel with the app'
      );
      const carried = JSON.parse(
        fs.readFileSync(path.join(copy, 'intakes', `${INTAKE}.intake.json`), 'utf8')
      );
      assert(
        carried.fields.map((field) => field.id).join(',') === Object.keys(submission).join(','),
        `the app that travelled does not carry the inputs this journey posts (fields: ${carried.fields.map((field) => field.id).join(', ')})`
      );
      // And it maps them to the hosted fields, not merely to four inputs: the ids the product
      // generates are always field-1..field-n, so only the names can prove the mapping.
      assert(
        carried.fields.map((field) => String(field.fmFieldName)).join(',') ===
          BENCHMARK_FIELDS.join(','),
        `the app that travelled is not the mapped form (it maps: ${carried.fields.map((field) => field.fmFieldName).join(', ')})`
      );
      assert(carried.pages?.length === 2, 'the copied form does not have both pages');
      assert(
        carried.fields[1].showWhen?.fieldId === 'field-1' &&
          carried.fields[1].showWhen?.equals === submission['field-1'],
        'the copied form lost the conditional field'
      );
      assert(
        fs.existsSync(path.join(copy, 'intake-layouts', `${carried.layoutId}.layout.json`)),
        'the mapped layout did not travel with the app'
      );
      host = copy;
      s.choice('host: the app and the contract copied out');
      return `copied ${ACTIVE_BUNDLE_FOLDER} to a host folder`;
    }
  );

  const running = await s.step(
    J,
    'VS Code closes and the published app runs on its own host',
    "the production app builds and starts outside the workspace with the contract's environment",
    async () => {
      await s.close();
      s.choice('VS Code: closed');
      assert(host, 'no validated active bundle was copied');
      // The environment is the contract's own names - the values are this run's mock server and a
      // journey staff secret; nothing here reaches the outside world.
      const env = safeEnv({
        HOME: host,
        FMWEB_DATA_API_URL: `${mock.baseUrl}/fmi/data/vLatest`,
        FMWEB_DATA_DATABASE: DATABASE,
        FMWEB_DATA_USERNAME: 'tester',
        FMWEB_DATA_PASSWORD: 'testpass1',
        FMWEB_STAFF_SECRET: STAFF_SECRET
      });
      const app = path.join(host, 'runtime-next');
      await exec(app, 'npm', ['install', '--no-audit', '--no-fund'], env);
      await exec(app, 'npm', APP_BUILD_COMMAND, env);
      // Launch Next directly so closing this child also releases the listening socket.
      const [next, ...startArgs] = APP_START_COMMAND;
      const server = spawn(
        process.execPath,
        [
          path.join(app, 'node_modules', next, 'dist', 'bin', 'next'),
          ...startArgs,
          '--port',
          String(PORT)
        ],
        { cwd: app, env, stdio: ['ignore', 'pipe', 'ignore'] }
      );
      let startupOutput = '';
      let ready = false;
      server.stdout.on('data', (chunk) => {
        startupOutput = (startupOutput + chunk).slice(-1024);
        ready ||= /Ready in/.test(startupOutput);
      });
      const closed = once(server, 'close').catch(() => {});
      cleanups.push(async () => {
        server.kill('SIGTERM');
        const timer = setTimeout(() => server.kill('SIGKILL'), 2000);
        try {
          await closed;
        } finally {
          clearTimeout(timer);
        }
      });
      const up = await (async () => {
        for (let attempt = 0; attempt < 90; attempt += 1) {
          if (!server.pid || server.exitCode !== null || server.signalCode !== null) return false;
          if (ready) {
            const response = await fetch(`${ORIGIN}${PUBLISH_URL_PATH}`);
            await response.body?.cancel();
            return response.ok;
          }
          await new Promise((resolve) => setTimeout(resolve, 2000));
        }
        return false;
      })();
      assert(up, 'the published app did not answer');
      measurement.note(
        `Building and starting the published app took part of the ${Math.round((Date.now() - started) / 1000)}s this journey measured. The app is deployed to the loopback host ${ORIGIN}.`
      );
      return `the app answers at ${ORIGIN} with VS Code closed`;
    }
  );

  await s.step(
    J,
    'the published portal takes a submission',
    'the form accepts it, the mock holds the record, and the staff area lists it',
    async () => {
      assert(running, 'the copied bundle did not start');
      const response = await fetch(`${ORIGIN}/api/intake/${INTAKE}`, {
        method: 'POST',
        redirect: 'manual',
        headers: { 'Content-Type': 'application/json', origin: ORIGIN },
        body: JSON.stringify({ submissionId: randomUUID(), values: submission })
      });
      const outcome = await response.json();
      assert(
        response.ok && outcome.status === 'accepted' && outcome.receipt,
        `the submission was not accepted: ${JSON.stringify(outcome)}`
      );
      s.choice('submission: through the published portal');

      // The mock is the record's home: it must be there, not merely "the app said accepted".
      const data = mock.data(DATABASE);
      // == is FileMaker's exact match: the whole value, not a word of it.
      const found = await data.find(LAYOUT, [{ Notes: `==${submission['field-4']}` }]);
      const rows = found?.response?.data ?? [];
      assert(
        rows.some((row) =>
          BENCHMARK_FIELDS.every(
            (field, index) => row.fieldData?.[field] === submission[`field-${index + 1}`]
          )
        ),
        'the mock holds no record with all submitted values'
      );
      s.choice('record: confirmed in the mock FileMaker server');

      // And the staff area of the published app lists it - with the journey's own staff secret.
      const signedIn = await fetch(`${ORIGIN}/api/staff/${INTAKE}`, {
        method: 'POST',
        redirect: 'manual',
        headers: { 'Content-Type': 'application/json', origin: ORIGIN },
        body: JSON.stringify({ action: 'signIn', password: STAFF_SECRET })
      });
      assert(signedIn.ok, `the staff sign-in was refused: ${signedIn.status}`);
      const staffCookie = signedIn.headers
        .getSetCookie()
        .map((value) => value.split(';')[0])
        .join('; ');
      const listed = await fetch(`${ORIGIN}/api/staff/${INTAKE}`, {
        method: 'POST',
        redirect: 'manual',
        headers: { 'Content-Type': 'application/json', origin: ORIGIN, cookie: staffCookie },
        body: JSON.stringify({ action: 'list' })
      });
      const body = await listed.json();
      const records = Array.isArray(body.records) ? body.records : [];
      assert(
        records.some((record) => record.values?.Notes === submission['field-4']),
        'the staff area does not list the submission'
      );
      s.choice('staff area: the submission is visible');
      return `receipt ${outcome.receipt}; the record is in the mock and in the staff area`;
    }
  );

  measurement.note(
    'This measurement is a scripted local portal run with a mock FileMaker server, not a first-time human deployment. Its timer starts after the harness installed the VSIX, launched VS Code and started the mock; the full harness wall time is reported separately.'
  );
  measurement.note(
    `The in-journey time - authoring, building, starting and verifying the portal working with VS Code closed - was ${Math.round((Date.now() - started) / 1000)}s in this run.`
  );
  measurement.note(
    'The form was submitted over HTTP to the loopback deployment, and the saved record and the staff readback were verified with HTTP checks against that app and the local mock.'
  );
  measurement.note(
    'The recorded events are what this script logged (commands, picks and bookkeeping), not a count of human decisions; the user guide describes the same path for a person.'
  );
  report.measure(measurement.end());
  clearCurrentMeasurement();
  await cleanupHost();
}
