// Journey 29: a developer picks a template from the pictures and gets a form over their own fields.
import fs from 'node:fs';
import path from 'node:path';

import { createProfile, startFromNoApp } from '../lib/flows.mjs';
import { assert } from '../lib/session.mjs';

const J = 'J29 choose a template';
const PROFILE = 'Template Host';
const LAYOUT = 'Customers';

export async function run(ctx) {
  const { s, mock } = ctx;
  let wv;
  let matches;

  await s.step(
    J,
    'the templates are shown as pictures',
    'thirteen cards, each with what it offers',
    async () => {
      await createProfile(s, {
        name: PROFILE,
        url: mock.baseUrl,
        database: 'Quality',
        username: 'tester',
        password: 'testpass1'
      });
      await startFromNoApp(s);
      await s.cmd('FileMaker: Choose a Template');
      wv = await s.webview('#cards');
      await wv.locator('.card').first().waitFor({ timeout: 20000 });
      const count = await wv.locator('.card').count();
      assert(count === 13, `${count} templates`);
      await s.shot('templates');
      return `${count} templates`;
    }
  );

  await s.step(
    J,
    'choosing a layout suggests the fields',
    'the name and email questions already have their FileMaker fields',
    async () => {
      await wv.locator('[data-template="contact-form"]').click();
      await wv.locator('#connection').selectOption({ label: `${PROFILE} (Quality)` });
      await wv.locator('#layout:not([disabled])').waitFor({ timeout: 20000 });
      await wv.locator('#layout').selectOption(LAYOUT);
      await wv.locator('#matchForm:not(.hidden)').waitFor({ timeout: 20000 });
      matches = await wv
        .locator('#questions select')
        .evaluateAll((all) =>
          Object.fromEntries(all.map((one) => [one.dataset.question, one.value]))
        );
      assert(/email/i.test(matches.email ?? ''), `matches: ${JSON.stringify(matches)}`);
      await s.shot('template-matches');
      return JSON.stringify(matches);
    }
  );

  await s.step(
    J,
    'the form opens over those fields and saves',
    'the saved form keeps the template’s questions and the exact field names',
    async () => {
      await wv.locator('#createBtn').click();
      const editor = await s.webview('#app-form');
      assert(!(await s.pickerOpen()), 'the developer was asked to choose fields again');
      await editor.locator('#save').click();
      const file = path.join(s.ws, '.fmweb', 'intakes', 'contact-form.intake.json');
      const until = Date.now() + 30000;
      while (!fs.existsSync(file) && Date.now() < until) await s.page.waitForTimeout(250);
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
      for (const [id, name] of Object.entries(matches).filter(([, value]) => value)) {
        const field = saved.fields.find((item) => item.id === id);
        assert(field?.fmFieldName === name, `${id} was saved as ${field?.fmFieldName}`);
      }
      await s.shot('template-editor');
      return saved.fields.map((field) => `${field.label} → ${field.fmFieldName}`).join(', ');
    }
  );
  await s.closeAllEditors();
}
