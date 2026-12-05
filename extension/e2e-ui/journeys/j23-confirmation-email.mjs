// Journey 23: the confirmation email.
//
// The preview sends nothing: it shows the message the visitor would get. The journey records
// that path in real VS Code; the sending, the partial success and the injection refusal are the
// runtime tests' work (lib/confirmation.test.ts walks the whole SMTP protocol against a stub).
import { Measurement } from '../lib/report.mjs';
import { clearCurrentMeasurement, setCurrentMeasurement } from '../lib/session.mjs';
import { startFromNoApp } from '../lib/flows.mjs';

const J = 'J23 confirmation email';

export async function run(ctx) {
  const { s, report } = ctx;
  const measurement = new Measurement('confirmation email');
  setCurrentMeasurement(measurement);

  await s.step(J, 'the editor sets a confirmation and the preview shows it', 'the message the visitor would get appears with the success screen',
    async () => {
      await startFromNoApp(s);
      await s.cmd('FileMaker: Create FM Web App');
      await s.pick('Event Registration');
      s.choice('starter: Event Registration');
      await s.pick('Try sample fields');
      s.choice('fields: Try sample fields');
      const editor = await s.webview('#app-form');
      await editor.locator('.confirm-address').selectOption({ index: 1 });
      await editor.locator('.confirm-subject').fill('Thanks for registering');
      await editor.locator('.confirm-body').fill('We received your registration.');
      await editor.locator('#save').click();
      s.choice('confirmation: to the email field');
      const saved = await s.waitToast(/app saved/i, { timeout: 30000 });
      s.notTestable(J, 'the message appears with the success screen',
        'the preview browser is the owner\'s own; the shown message is covered by the runtime tests');
      return `${saved}; the confirmation is set`;
    });

  measurement.note('The SMTP walk, the partial success and the header-injection refusal are covered by lib/confirmation.test.ts.');
  report.measure(measurement.end());
  clearCurrentMeasurement();
}
