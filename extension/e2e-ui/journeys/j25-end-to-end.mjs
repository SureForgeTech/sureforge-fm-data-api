// Journey 25: the end-to-end path - a Marketplace install to a published portal that works with
// VS Code closed.
//
// This is the journey the roadmap's Phase 1 exit criteria ask for. The harness has already
// installed the packaged VSIX into a clean profile (not a source checkout) and started the mock
// FileMaker server; this journey covers the rest: create a portal from a starter, edit it (a
// second page and a conditional field), preview it, run Prepare for publishing, CLOSE VS Code,
// build and start the production app from the deployment folder with the environment contract
// pointed at the mock, submit the form, and confirm the record both in the mock and in the
// staff area. The measurement records how long the path took and what the user chose.
import { spawn, execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import {
  BENCHMARK_FIELDS,
  BENCHMARK_FIELDS_SOURCE,
  BENCHMARK_STARTER,
  BENCHMARK_SUBMISSION,
  DEPLOY_FILES,
  DEPLOY_FOLDER,
  PUBLISH_ACTION,
  PUBLISH_URL_PATH
} from '../lib/journeyFacts.mjs';
import { Measurement } from '../lib/report.mjs';
import { assert, clearCurrentMeasurement, setCurrentMeasurement } from '../lib/session.mjs';

const J = 'J25 end-to-end';
const PROFILE = 'Benchmark Host';
const LAYOUT = 'Customers';
const INTAKE = PUBLISH_URL_PATH.split('/').pop();
const PORT = 3123;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const STAFF_SECRET = 'journey-staff-secret';

function exec(cwd, command, args, env) {
  return new Promise((resolve, reject) => {
    execFile(command, args, { cwd, env, timeout: 600000 }, (error, stdout, stderr) =>
      error ? reject(new Error(`${command} ${args.join(' ')} failed: ${String(stderr).slice(0, 400)}`)) : resolve(stdout));
  });
}

export async function run(ctx) {
  const { s, mock, report, vsix } = ctx;
  const measurement = new Measurement('install to published portal');
  setCurrentMeasurement(measurement);
  const started = Date.now();
  const cleanups = [];

  await s.step(J, 'the packaged extension is what runs', 'the journey works from the VSIX in a clean profile, not from a source checkout', async () => {
    assert(fs.existsSync(vsix), 'the journey must run against a packaged VSIX');
    s.choice('install: the packaged VSIX in a clean VS Code profile');
    return `installed ${path.basename(vsix)}`;
  });

  await s.step(J, 'a portal is created from a starter and edited', 'a second page and a conditional field are added and the preview opens', async () => {
    await s.cmd('FileMaker: Add Connection Profile');
    await s.pick(PROFILE);
    await s.pick(LAYOUT);
    s.choice(`connection: ${PROFILE} / ${LAYOUT}`);
    await s.cmd('FileMaker: Create FM Web App');
    await s.pick(BENCHMARK_STARTER);
    await s.pick(BENCHMARK_FIELDS_SOURCE);
    await s.pick(PROFILE);
    await s.pick(LAYOUT);
    s.choice(`starter: ${BENCHMARK_STARTER}, fields from the layout`);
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

  await s.step(J, 'Prepare for publishing writes the deployment folder', 'the guide and the environment contract sit beside the generated app', async () => {
    const editor = await s.webview('[data-action="preview"]');
    void editor;
    await s.cmd('FileMaker: Build a Portal');
    await s.pick(BENCHMARK_STARTER);
    await s.pick(PUBLISH_ACTION);
    s.choice(`publish: ${PUBLISH_ACTION}`);
    const deploy = path.join(s.ws, DEPLOY_FOLDER);
    for (const file of DEPLOY_FILES) assert(fs.existsSync(path.join(deploy, file)), `${file} was not written to ${DEPLOY_FOLDER}`);
    return `deployment folder at ${DEPLOY_FOLDER}`;
  });

  await s.step(J, 'VS Code closes and the published app runs on its own host', 'the production app builds and starts from the deployment folder with the contract\'s environment', async () => {
    await s.dispose({ keepLogsTo: path.join(ctx.artifacts, 'vscode-logs') });
    s.choice('VS Code: closed');
    const deploy = path.join(s.ws, DEPLOY_FOLDER);
    // The environment is the contract's own names - the values are this run's mock server and a
    // journey staff secret; nothing here reaches the outside world.
    const env = {
      ...process.env,
      PORT: String(PORT),
      FMWEB_DATA_API_URL: `${mock.baseUrl}/fmi/data/vLatest`,
      FMWEB_DATA_DATABASE: 'Sales',
      FMWEB_DATA_USERNAME: 'tester',
      FMWEB_DATA_PASSWORD: 'testpass1',
      FMWEB_STAFF_SECRET: STAFF_SECRET
    };
    await exec(deploy, 'npm', ['install', '--no-audit', '--no-fund'], env);
    await exec(deploy, 'npm', ['run', 'build'], env);
    const server = spawn('npm', ['start'], { cwd: deploy, env, stdio: ['ignore', 'pipe', 'pipe'] });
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
    const elapsed = Math.round((Date.now() - started) / 1000);
    measurement.note(`Building and starting the published app took part of the ${elapsed}s this journey measured.`);
    return `the app answers at ${ORIGIN} with VS Code closed`;
  });

  await s.step(J, 'the published portal takes a submission', 'the form accepts it, the mock holds the record, and the staff area lists it', async () => {
    const response = await fetch(`${ORIGIN}${PUBLISH_URL_PATH}`, {
      method: 'POST', redirect: 'manual',
      headers: { 'Content-Type': 'application/json', origin: ORIGIN },
      body: JSON.stringify({ submissionId: randomUUID(), values: BENCHMARK_SUBMISSION })
    });
    const outcome = await response.json();
    assert(response.ok && outcome.status === 'accepted' && outcome.receipt,
      `the submission was not accepted: ${JSON.stringify(outcome)}`);
    s.choice('submission: through the published portal');

    // The mock is the record's home: it must be there, not merely "the app said accepted".
    const data = mock.data('Sales');
    const found = await data.find(LAYOUT, { 'FirstName': BENCHMARK_SUBMISSION['field-1'] });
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

  const elapsed = Math.round((Date.now() - started) / 1000);
  measurement.note(`The whole path - install to a published portal working with VS Code closed - took ${elapsed}s in this run.`);
  measurement.note('The choices this journey made are listed in the run record; a person follows the same path in the user guide.');
  report.measure(measurement.end());
  clearCurrentMeasurement();
  for (const cleanup of cleanups) await cleanup().catch(() => undefined);
}
