// Journey 25: the end-to-end path - a Marketplace install to a published portal that works with
// VS Code closed.
//
// This is the journey the roadmap's Phase 1 exit criteria ask for. The harness has already
// installed the packaged VSIX into a clean profile (not a source checkout) and started the mock
// FileMaker server; this journey covers the rest: create a portal from a starter, edit it (a
// second page and a conditional field), preview it, run Prepare for publishing, copy the
// deployment out of the workspace the way an operator would, CLOSE VS Code, build and start the
// production app with the environment contract pointed at the mock, submit the form, and confirm
// the record both in the mock and in the staff area. The measurement records how long the path
// took and every choice it asked for.
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  APP_BUILD_COMMAND,
  APP_START_COMMAND,
  GENERATED_ROOT_FOLDER,
  BENCHMARK_FIELDS,
  BENCHMARK_FIELDS_SOURCE,
  BENCHMARK_STARTER,
  BENCHMARK_SUBMISSION,
  DEPLOY_FILES,
  DEPLOY_FOLDER,
  PUBLISH_ACTION,
  PUBLISH_URL_PATH
} from '../lib/journeyFacts.mjs';
import { createProfile, startFromNoApp } from '../lib/flows.mjs';
import { Measurement } from '../lib/report.mjs';
import { assert, clearCurrentMeasurement, setCurrentMeasurement } from '../lib/session.mjs';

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
      error ? reject(new Error(`${command} ${args.join(' ')} failed in ${cwd}: ${error.message.slice(0, 300)} ${String(stderr).slice(-400)}`)) : resolve(stdout));
  });
}

export async function run(ctx) {
  const { s, mock, report, vsix } = ctx;
  const started = Date.now();
  const measurement = new Measurement('install to published portal');
  setCurrentMeasurement(measurement);
  const cleanups = [];

  await s.step(J, 'the packaged extension is what runs', 'the journey works from the VSIX in a clean profile, not from a source checkout', async () => {
    assert(fs.existsSync(vsix), 'the journey must run against a packaged VSIX');
    s.choice('install: the packaged VSIX in a clean VS Code profile');
    return `installed ${path.basename(vsix)}`;
  });

  await s.step(J, 'the host database is connected', 'the connection wizard tests the sign-in and saves the profile', async () => {
    await createProfile(s, { name: PROFILE, url: mock.baseUrl, database: DATABASE, username: 'tester', password: 'testpass1' });
    s.choice(`connection: ${PROFILE} / ${DATABASE} / ${LAYOUT}`);
    return `profile ${PROFILE} saved`;
  });

  await s.step(J, 'a portal is created from a starter and edited', 'a second page and a conditional field are added and the preview opens', async () => {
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
    const rule = rows[1].locator('.showwhen');
    const options = await rule.locator('option').all();
    const target = (await Promise.all(options.map((option) => option.getAttribute('value')))).find((value) => value);
    assert(target, 'the editor offered no field to rule by');
    await rule.selectOption(target);
    await rows[1].locator('.showwhen-value').fill('Ada');
    s.choice('edit: a conditional field');
    await editor.locator('[data-action="preview"]').click();
    await s.waitModal(30000);
    await s.modal('Run');
    return await s.waitToast(/preview is ready in your browser/i, { timeout: 900000 });
  });

  let host = '';
  await s.step(J, 'Prepare for publishing writes the deployment contract', 'the guide and the environment contract sit beside the generated app, and both are copied out', async () => {
    await s.cmd('FileMaker: Build a Portal');
    await s.pick(BENCHMARK_STARTER);
    await s.pick(PUBLISH_ACTION);
    s.choice(`publish: ${PUBLISH_ACTION}`);
    // Re-exporting over files that differ asks once, and regenerating the runtime may ask
    // first: answer whichever question is on screen until the folder is written.
    for (let round = 0; round < 4; round += 1) {
      const asked = await s.waitModal(20000).catch(() => undefined);
      if (!asked) break;
      const buttons = await s.modalButtons();
      // The product asks one of three things on this path: replace conflicting exports,
      // regenerate the runtime, or run the shipped template. Answer whichever is on screen.
      const answer = buttons.find((button) => /overwrite/i.test(button))
        ?? buttons.find((button) => /regenerate from template/i.test(button))
        ?? buttons.find((button) => /^run$/i.test(button.trim()));
      if (!answer) break;
      await s.modal(answer);
    }
    const deploy = path.join(s.ws, DEPLOY_FOLDER);
    for (const file of DEPLOY_FILES) assert(fs.existsSync(path.join(deploy, file)), `${file} was not written to ${DEPLOY_FOLDER}`);
    // The folder holds the contract; the app is the generated one. The operator copies both to
    // the host - this journey copies them out of the workspace before closing VS Code.
    // The generated folder is one unit: the app reads its forms and layouts from beside it.
    host = fs.mkdtempSync(path.join(os.tmpdir(), 'fmweb-host-'));
    fs.cpSync(path.join(s.ws, GENERATED_ROOT_FOLDER), path.join(host, 'generated'), { recursive: true });
    for (const file of DEPLOY_FILES) fs.copyFileSync(path.join(deploy, file), path.join(host, file));
    assert(fs.existsSync(path.join(host, 'generated', 'intakes')), 'the saved forms did not travel with the app');
    // The form the submission below posts to is the one that travels: if the copied app is not
    // the mapped one, the journey's own body cannot match it and the failure belongs here.
    const carried = JSON.parse(fs.readFileSync(path.join(host, 'generated', 'intakes', `${INTAKE}.intake.json`), 'utf8'));
    assert(carried.fields.map((field) => field.id).join(',') === Object.keys(BENCHMARK_SUBMISSION).join(','),
      `the app that travelled does not carry the inputs this journey posts (fields: ${carried.fields.map((field) => field.id).join(', ')})`);
    // And it maps them to the hosted fields, not merely to four inputs: the ids the product
    // generates are always field-1..field-n, so only the names can prove the mapping.
    assert(carried.fields.map((field) => String(field.fmFieldName)).join(',') === BENCHMARK_FIELDS.join(','),
      `the app that travelled is not the mapped form (it maps: ${carried.fields.map((field) => field.fmFieldName).join(', ')})`);
    cleanups.push(() => fs.rmSync(host, { recursive: true, force: true }));
    s.choice('host: the app and the contract copied out');
    return `deployment contract in ${DEPLOY_FOLDER}, app copied to a host folder`;
  });

  await s.step(J, 'VS Code closes and the published app runs on its own host', 'the production app builds and starts outside the workspace with the contract\'s environment', async () => {
    await s.dispose({ keepLogsTo: path.join(ctx.artifacts, 'vscode-logs') });
    s.choice('VS Code: closed');
    // The environment is the contract's own names - the values are this run's mock server and a
    // journey staff secret; nothing here reaches the outside world.
    const env = {
      ...process.env,
      FMWEB_DATA_API_URL: `${mock.baseUrl}/fmi/data/vLatest`,
      FMWEB_DATA_DATABASE: DATABASE,
      FMWEB_DATA_USERNAME: 'tester',
      FMWEB_DATA_PASSWORD: 'testpass1',
      FMWEB_STAFF_SECRET: STAFF_SECRET
    };
    const app = path.join(host, 'generated', 'runtime-next');
    await exec(app, 'npm', ['install', '--no-audit', '--no-fund'], env);
    // The guide names the production build; the package's own "build" is the type check.
    await exec(app, 'npx', APP_BUILD_COMMAND, env);
    const server = spawn('npx', [...APP_START_COMMAND, '--port', String(PORT)],
      { cwd: app, env, stdio: ['ignore', 'pipe', 'pipe'] });
    cleanups.push(() => new Promise((resolve) => { server.kill('SIGTERM'); setTimeout(() => { server.kill('SIGKILL'); resolve(); }, 2000); }));
    const up = await (async () => {
      for (let attempt = 0; attempt < 90; attempt += 1) {
        try {
          const response = await fetch(`${ORIGIN}${PUBLISH_URL_PATH}`);
          if (response.ok) return true;
        } catch { /* not listening yet */ }
        await new Promise((resolve) => setTimeout(resolve, 2000));
      }
      return false;
    })();
    assert(up, 'the published app did not answer');
    measurement.note(`Building and starting the published app took part of the ${Math.round((Date.now() - started) / 1000)}s this journey measured.`);
    return `the app answers at ${ORIGIN} with VS Code closed`;
  });

  await s.step(J, 'the published portal takes a submission', 'the form accepts it, the mock holds the record, and the staff area lists it', async () => {
    const response = await fetch(`${ORIGIN}/api/intake/${INTAKE}`, {
      method: 'POST', redirect: 'manual',
      headers: { 'Content-Type': 'application/json', origin: ORIGIN },
      body: JSON.stringify({ submissionId: randomUUID(), values: BENCHMARK_SUBMISSION })
    });
    const outcome = await response.json();
    assert(response.ok && outcome.status === 'accepted' && outcome.receipt,
      `the submission was not accepted: ${JSON.stringify(outcome)}`);
    s.choice('submission: through the published portal');

    // The mock is the record's home: it must be there, not merely "the app said accepted".
    const data = mock.data(DATABASE);
    // == is FileMaker's exact match: the whole value, not a word of it.
    const found = await data.find(LAYOUT, [{ 'FirstName': `==${BENCHMARK_SUBMISSION['field-1']}` }]);
    const rows = found?.response?.data ?? [];
    assert(rows.length > 0, 'the mock holds no record of the submission');
    s.choice('record: confirmed in the mock FileMaker server');

    // And the staff area of the published app lists it - with the journey's own staff secret.
    const signedIn = await fetch(`${ORIGIN}/api/staff/${INTAKE}`, {
      method: 'POST', redirect: 'manual',
      headers: { 'Content-Type': 'application/json', origin: ORIGIN },
      body: JSON.stringify({ action: 'signIn', password: STAFF_SECRET })
    });
    assert(signedIn.ok, `the staff sign-in was refused: ${signedIn.status}`);
    const staffCookie = signedIn.headers.getSetCookie().map((value) => value.split(';')[0]).join('; ');
    const listed = await fetch(`${ORIGIN}/api/staff/${INTAKE}`, {
      method: 'POST', redirect: 'manual',
      headers: { 'Content-Type': 'application/json', origin: ORIGIN, cookie: staffCookie },
      body: JSON.stringify({ action: 'list' })
    });
    const body = await listed.json();
    const records = Array.isArray(body.records) ? body.records : [];
    assert(records.some((record) => record.values?.[BENCHMARK_FIELDS[0]] === BENCHMARK_SUBMISSION['field-1']),
      'the staff area does not list the submission');
    s.choice('staff area: the submission is visible');
    return `receipt ${outcome.receipt}; the record is in the mock and in the staff area`;
  });

  measurement.note(`The whole path - install to a published portal working with VS Code closed - took ${Math.round((Date.now() - started) / 1000)}s in this run.`);
  measurement.note('Every choice this journey made is listed in the run record; the user guide describes the same path for a person.');
  report.measure(measurement.end());
  clearCurrentMeasurement();
  // A cleanup finishes as anything (the folder one returns nothing), so never chain onto its value.
  for (const cleanup of cleanups) {
    try { await cleanup(); } catch { /* the journey is over */ }
  }
}
