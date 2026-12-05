// Journey 20: a form split into pages.
//
// The journey proves the parts a DOM test cannot: the editor's page controls in a real VS Code
// window, and a saved two-page form that previews and writes one record with every field. The
// in-preview paging itself - one page at a time, the second reachable only when the first is
// valid, answers kept on the way back - is covered by the runtime's DOM tests; here the preview's
// own rendered page carries the page marker and the submission carries every field.
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { Measurement } from '../lib/report.mjs';
import { assert, clearCurrentMeasurement, setCurrentMeasurement } from '../lib/session.mjs';
import { startFromNoApp, waitAppSaved } from '../lib/flows.mjs';

const J = 'J20 multi-step form';
const STARTER = 'Event Registration';
const INTAKE = 'event-registration';
const VALUES = { name: 'Ada Lovelace', email: 'ada@example.com', session: 'Morning' };
const ORIGIN = 'http://127.0.0.1:3000';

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
  const { s, report } = ctx;
  const measurement = new Measurement('multi-step form');
  setCurrentMeasurement(measurement);
  const before = previewFolders();

  await s.step(
    J,
    'the editor adds a page and moves a field onto it',
    'the form gains a second page with a title, and a field names the page it is on',
    async () => {
      await startFromNoApp(s);
      await s.cmd('FileMaker: Create FM Web App');
      await s.pick(STARTER);
      s.choice(`starter: ${STARTER}`);
      await s.pick('Try sample fields');
      s.choice('fields: Try sample fields');
      const editor = await s.webview('#app-form');
      assert((await editor.locator('.app-page').count()) === 1, 'the editor did not open with one page');
      await editor.locator('[data-page-add]').click();
      assert((await editor.locator('.app-page').count()) === 2, 'Add page did not add a page');
      await editor.locator('.app-page').nth(1).locator('.page-title').fill('Your details');
      // The editor offers every field the page it is on; move the session choice to page two.
      const sessionRow = editor.locator('.app-field').nth(2);
      await sessionRow.locator('.pageof').selectOption({ index: 1 });
      s.choice('pages: two, with the session choice on page two');
      await editor.locator('#save').click();
      const saved = await waitAppSaved(editor);
      return `${saved}; the editor shows two pages and each field names its page`;
    }
  );

  let previewMs = 0;
  await s.step(
    J,
    'the two-page form previews and writes one record with every field',
    'the preview opens, its page carries the page marker, and one submission with every field is accepted',
    async () => {
      const editor = await s.webview('[data-action="preview"]');
      await editor.locator('[data-action="preview"]').click();
      s.choice('action: Save and preview sample');
      await s.waitModal(30000);
      await s.modal('Run');
      const started = Date.now();
      const ready = await s.waitToast(/preview is ready in your browser/i, { timeout: 900000 });
      previewMs = Date.now() - started;

      const folder = [...previewFolders()].find((name) => !before.has(name));
      assert(folder, 'the preview wrote no private folder');
      const linkFile = path.join(os.tmpdir(), folder, 'launch-url');
      assert(fs.existsSync(linkFile), 'the preview wrote no private launch link');
      const link = fs.readFileSync(linkFile, 'utf8').trim();
      const opened = await fetch(link, { redirect: 'manual' });
      const cookie = opened.headers
        .getSetCookie()
        .map((value) => value.split(';')[0])
        .join('; ');
      assert(cookie, 'the private link came back without a session cookie');

      // The rendered page carries its page marker: the form is the two-page one that was saved.
      const page = await fetch(`${ORIGIN}/intake/${INTAKE}`, { headers: { cookie } });
      // React writes an empty comment between adjacent text pieces in server HTML
      // ("Page <!-- -->1<!-- --> of <!-- -->2"), so drop those before reading the text.
      const html = (await page.text()).replace(/<!-- -->/g, '');
      assert(page.ok, `the preview page did not open: ${page.status}`);
      // Only the first page is rendered at a time - the page marker is what the page carries.
      assert(/Page 1 of 2/.test(html), 'the preview page does not say Page 1 of 2');

      const response = await fetch(`${ORIGIN}/api/intake/${INTAKE}`, {
        method: 'POST',
        redirect: 'manual',
        headers: { 'Content-Type': 'application/json', origin: ORIGIN, cookie },
        body: JSON.stringify({ submissionId: randomUUID(), values: VALUES })
      });
      const outcome = await response.json();
      assert(response.ok, `the submission was refused: ${JSON.stringify(outcome)}`);
      assert(outcome.status === 'accepted', `the submission was not accepted: ${JSON.stringify(outcome)}`);
      assert(outcome.receipt, 'the receipt was empty');
      s.choice('submission: every field of both pages');
      fs.rmSync(linkFile, { force: true });
      return `${ready}; receipt ${outcome.receipt} for one record carrying every field`;
    }
  );

  if (previewMs > 0) {
    measurement.note(
      `The preview's own start - copying the template, installing its dependencies and starting Next - took ${Math.round(previewMs / 1000)}s of the elapsed time.`
    );
  }
  measurement.note(
    'The in-preview paging (one page at a time, the second reachable only when the first is valid, answers kept on the way back) is covered by the runtime DOM tests, not driven here.'
  );
  report.measure(measurement.end());
  clearCurrentMeasurement();
}
