// Journey 17: the first-run path to a first sample receipt, and how long it took.
//
// The path is the one the UX inventory names: choose a starter, choose where the fields come
// from, save and preview, and submit the form. The measurement records the elapsed time and the
// deliberate choices the user had to make, so a run says how long a first-time user needed. The
// preview's own start - copying the template, installing its dependencies and starting Next - is a
// separate figure, the way the tracker asks for it.
import { randomUUID } from 'node:crypto';

import { startPrivatePreview } from '../lib/privatePreview.mjs';
import { Measurement } from '../lib/report.mjs';
import { assert, clearCurrentMeasurement, setCurrentMeasurement } from '../lib/session.mjs';

const J = 'J17 first sample receipt';
const STARTER = 'Event Registration';
const INTAKE = 'event-registration';
// The submission is keyed by the form's field ids, the way the browser form sends them.
const VALUES = { name: 'Ada Lovelace', email: 'ada@example.com', session: 'Morning' };

export async function run(ctx) {
  const { s, report } = ctx;
  const measurement = new Measurement('first sample receipt');
  setCurrentMeasurement(measurement);
  s.choice(`workspace: ${s.ws}`);

  await s.step(
    J,
    'the first-run path reaches the form editor',
    'the starter and the invented data are chosen, and the editor opens with the starter’s fields',
    async () => {
      await s.cmd('FileMaker: Create FM Web App');
      await s.pick(STARTER);
      s.choice(`starter: ${STARTER}`);
      await s.pick('Try sample fields');
      s.choice('fields: Try sample fields');
      const editor = await s.webview('#app-form');
      const title = await editor.locator('#title').inputValue();
      assert(title.trim().length > 0, 'the editor opened without a title');
      const fields = await editor.locator('#fields .app-field').count();
      assert(fields === 4, `the editor shows ${fields} fields; the starter's field list changed`);
      return `the editor is open with the title "${title}" and the starter's four fields`;
    }
  );

  let previewMs = 0;
  let preview;
  const previewStarted = await s.step(
    J,
    'the preview starts from the editor',
    'the confirmation asks before it runs the shipped template, and the preview becomes ready',
    async () => {
      const editor = await s.webview('[data-action="preview"]');
      let started;
      preview = await startPrivatePreview(s, async () => {
        await editor.locator('[data-action="preview"]').click();
        s.choice('action: Save and preview sample');
        await s.waitModal(30000);
        const buttons = await s.modalButtons();
        assert(
          buttons.some((button) => /^run$/i.test(button.trim())),
          `the confirmation has no Run button: ${buttons.join(' | ')}`
        );
        await s.modal('Run');
        started = Date.now();
      });
      previewMs = Date.now() - started;
      return `${preview.ready} (the preview took ${Math.round(previewMs / 1000)}s to become ready)`;
    }
  );

  if (previewStarted) {
    await s.step(
      J,
      'the invented form is submitted and accepted',
      'the private link opens the form, and the submission comes back with a receipt',
      async () => {
        const { cookie, origin } = await preview.redeem();
        const response = await fetch(`${origin}/api/intake/${INTAKE}`, {
          method: 'POST',
          redirect: 'manual',
          headers: { 'Content-Type': 'application/json', origin, cookie },
          body: JSON.stringify({ submissionId: randomUUID(), values: VALUES })
        });
        const outcome = await response.json();
        assert(response.ok, `the submission was refused: ${JSON.stringify(outcome)}`);
        assert(outcome.status === 'accepted', `the submission was not accepted: ${JSON.stringify(outcome)}`);
        assert(outcome.receipt, 'the receipt was empty');
        s.choice('submission: the invented form');
        return `receipt ${outcome.receipt}`;
      }
    );
  }

  if (previewMs > 0) {
    measurement.note(
      `The preview's own start - copying the template, installing its dependencies and starting Next - took ${Math.round(previewMs / 1000)}s of the elapsed time.`
    );
  }
  report.measure(measurement.end());
  clearCurrentMeasurement();
}
