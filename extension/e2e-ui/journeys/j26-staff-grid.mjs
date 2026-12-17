// Journey 26: the opted-in staff grid of a generated app.
//
// Verify that the editor's selected columns reach the generated app and that an unmapped
// calculation is visible but cannot be written through the grid.
import fs from 'node:fs';
import path from 'node:path';

import {
  BENCHMARK_FIELDS,
  BENCHMARK_FIELDS_SOURCE,
  BENCHMARK_STARTER,
  REAL_SAVES_ACTION,
  REAL_SAVES_LABEL,
  STAFF_CREDENTIAL_FILE
} from '../lib/journeyFacts.mjs';
import { Measurement } from '../lib/report.mjs';
import { assert, clearCurrentMeasurement, setCurrentMeasurement } from '../lib/session.mjs';
import { startFromNoApp } from '../lib/flows.mjs';
import { startPrivatePreview } from '../lib/privatePreview.mjs';

const J = 'J26 staff grid';
// This journey's own profile: unique in the run, so an earlier journey's connection is never
// the one being asserted about.
const PROFILE = 'Grid Host';
const LAYOUT = 'Customers';
const INTAKE = 'event-registration';
const COLUMNS = ['FirstName', 'FullName'];

export async function run(ctx) {
  const { s, report } = ctx;
  const measurement = new Measurement('staff grid');
  setCurrentMeasurement(measurement);
  let preview;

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
        serverUrl: ctx.mock.baseUrl,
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
      await wizard.locator('#saveBtn').click();
      await wizard.locator('#status:has-text("aved")').first().waitFor({ timeout: 15000 });
      await s.openFileMakerSidebar();
      await s.page.waitForTimeout(800);
      const rows = await s.treeRows();
      assert(
        rows.some((row) => row.includes(PROFILE)),
        `the sidebar lists no ${PROFILE}: ${rows.join(' | ')}`
      );
      return `${PROFILE} signed in to ${ctx.mock.baseUrl} and saved`;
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
      // The product pre-maps the obvious fields on this layout; confirming that mapping is the
      // guided path, so the journey picks none by hand.
      await s.pickMany([]);
      s.choice(`fields mapped: ${BENCHMARK_FIELDS.join(', ')}`);
      const editor = await s.webview('#app-form');
      await editor.locator('#staff-grid-columns').fill(COLUMNS.join('\n'));
      const rows = await editor.locator('#fields .app-field').count();
      assert(
        rows === BENCHMARK_FIELDS.length,
        `the editor shows ${rows} fields; the mapping listed ${BENCHMARK_FIELDS.length}`
      );
      return `the form maps ${BENCHMARK_FIELDS.join(', ')} of ${LAYOUT}`;
    }
  );

  await s.step(
    J,
    'the staff area opens its preview with real saves approved',
    'the preview reports it is ready and writes the staff credential beside the generated app',
    async () => {
      // The form editor's own action saves the mapping and starts the preview with FileMaker
      // saves approved; the product asks before it starts, so the journey answers as a person.
      const editor = await s.webview('#app-form');
      preview = await startPrivatePreview(s, async () => {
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
      });
      assert(
        fs.existsSync(path.join(s.ws, '.fmweb', 'intakes', `${INTAKE}.intake.json`)),
        'the mapping was not saved'
      );
      return preview.ready;
    }
  );

  await s.step(
    J,
    'the saved grid shows the chosen columns',
    'the sign-in names the selected columns and the calculated field is read-only',
    async () => {
      assert(preview, 'the preview did not start');
      const { privateFiles, cookie, origin } = await preview.redeem();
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
      const staffCookie = [
        cookie,
        signedIn.headers
          .getSetCookie()
          .map((value) => value.split(';')[0])
          .join('; ')
      ]
        .filter(Boolean)
        .join('; ');
      const body = await signedIn.json();
      assert(
        body.canEdit === true,
        `the sign-in does not say the account may write: ${JSON.stringify(body).slice(0, 300)}`
      );
      assert(
        JSON.stringify(body.grid?.columns) === JSON.stringify(COLUMNS),
        'the generated app lost the selected columns'
      );
      const listed = await fetch(`${origin}/api/staff/${INTAKE}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', origin, cookie: staffCookie },
        body: JSON.stringify({ action: 'list' })
      });
      assert(listed.ok, `staff list failed: ${listed.status}`);
      const { records } = await listed.json();
      assert(
        records.some((record) => record.values.FullName),
        'the calculated name was missing from the grid'
      );

      const refused = await fetch(`${origin}/api/staff/${INTAKE}`, {
        method: 'POST',
        redirect: 'manual',
        headers: { 'Content-Type': 'application/json', origin, cookie: staffCookie },
        body: JSON.stringify({
          action: 'editCell',
          recordId: '1',
          modId: '1',
          fieldId: 'FullName',
          value: 'anything'
        })
      });
      assert(refused.status === 403, `the cell write was not refused: ${refused.status}`);
      const refusal = await refused.json();
      assert(
        String(refusal.error).includes('not editable through the grid'),
        `the refusal does not name the grid: ${JSON.stringify(refusal)}`
      );
      return 'selected columns and calculated name are present, and writing the calculation is refused';
    }
  );

  s.notTestable(
    J,
    'a cell is edited in the browser',
    "the preview browser is the owner's own; the grid's sorting, filtering and one-cell edits are covered by the runtime tests against the mock FileMaker server"
  );
  measurement.note(
    'The role gate and the cell allowlist are enforced on the server and covered by the route tests.'
  );
  report.measure(measurement.end());
  clearCurrentMeasurement();
}
