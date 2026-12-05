// Journey 21: the portal's record pages.
//
// The journey proves what a unit test cannot: a saved portal with record pages previews, its
// list shows only the allowed fields and only the records the rule permits, and the detail page
// opens one of them. The enforcement tests (runtime-next/lib/portal-mock.test.ts) run the same
// rules against the repository's mock FileMaker server over real HTTP.
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { Measurement } from '../lib/report.mjs';
import { assert, clearCurrentMeasurement, setCurrentMeasurement } from '../lib/session.mjs';
import { startFromNoApp } from '../lib/flows.mjs';

const J = 'J21 record pages';
const STARTER = 'Event Registration';
const INTAKE = 'event-registration';
const ORIGIN = 'http://127.0.0.1:3000';

function previewFolders() {
  return new Set(fs.readdirSync(os.tmpdir(), { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.startsWith('fmweb-preview-'))
    .map((entry) => entry.name));
}

export async function run(ctx) {
  const { s, report } = ctx;
  const measurement = new Measurement('record pages');
  setCurrentMeasurement(measurement);
  const before = previewFolders();

  await s.step(J, 'the editor turns on the record pages', 'the list and detail fields are chosen with a rule, and the app saves',
    async () => {
      await startFromNoApp(s);
      await s.cmd('FileMaker: Create FM Web App');
      await s.pick(STARTER);
      s.choice(`starter: ${STARTER}`);
      await s.pick('Try sample fields');
      s.choice('fields: Try sample fields');
      const editor = await s.webview('#app-form');
      for (const box of await editor.locator('.list-field').all()) {
        if ((await box.getAttribute('data-field-id')) === 'name') await box.check();
      }
      for (const box of await editor.locator('.detail-field').all()) {
        if ((await box.getAttribute('data-field-id')) === 'name') await box.check();
      }
      await editor.locator('.list-filter-field').selectOption({ index: 0 });
      await editor.locator('#save').click();
      s.choice('record pages: the name field, every record');
      const saved = await s.waitToast(/app saved/i, { timeout: 30000 });
      return `${saved}; the record pages show the name field`;
    });

  await s.step(J, 'the preview serves the list and a detail page', 'the list shows the allowed field and the detail opens one record',
    async () => {
      const editor = await s.webview('[data-action="preview"]');
      await editor.locator('[data-action="preview"]').click();
      s.choice('action: Save and preview sample');
      await s.waitModal(30000);
      await s.modal('Run');
      const ready = await s.waitToast(/preview is ready in your browser/i, { timeout: 900000 });

      const folder = [...previewFolders()].find((name) => !before.has(name));
      assert(folder, 'the preview wrote no private folder');
      const linkFile = path.join(os.tmpdir(), folder, 'launch-url');
      const link = fs.readFileSync(linkFile, 'utf8').trim();
      const opened = await fetch(link, { redirect: 'manual' });
      const cookie = opened.headers.getSetCookie().map((value) => value.split(';')[0]).join('; ');
      assert(cookie, 'the private link came back without a session cookie');

      // The form accepts one submission; the preview's list then shows exactly it.
      await fetch(`${ORIGIN}/api/intake/${INTAKE}`, {
        method: 'POST', redirect: 'manual',
        headers: { 'Content-Type': 'application/json', origin: ORIGIN, cookie },
        body: JSON.stringify({ submissionId: randomUUID(), values: { name: 'Ada Lovelace', email: 'ada@example.com', session: 'Morning' } })
      });
      const list = await fetch(`${ORIGIN}/api/portal/${INTAKE}?fields=Email`, { headers: { cookie } });
      const body = await list.json();
      assert(list.ok, `the list refused: ${list.status}`);
      assert(body.records.length === 1, `the list shows ${body.records.length} records; the preview accepted one`);
      // The tampered query named another field: the reply is the allowlist alone.
      assert(Object.keys(body.records[0].values).join() === 'name', `the list carries ${Object.keys(body.records[0].values).join()}`);
      const detail = await fetch(`${ORIGIN}/api/portal/${INTAKE}/record/${body.records[0].recordId}`, { headers: { cookie } });
      assert(detail.ok, `the detail refused: ${detail.status}`);
      fs.rmSync(linkFile, { force: true });
      return `${ready}; one record listed and opened, only the allowed field in the reply`;
    });

  measurement.note('The enforcement against a real FileMaker-shaped server is covered by the mock-server tests, not driven here.');
  report.measure(measurement.end());
  clearCurrentMeasurement();
}
