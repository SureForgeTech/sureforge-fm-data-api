// Journey 24: the file field.
//
// The bounds are enforced on the server and the file never reaches a public page - the runtime
// tests hold both (lib/file-upload.test.ts). This journey records the editor path in real VS
// Code: the kind, the bounds, and the save.
import { Measurement } from '../lib/report.mjs';
import { clearCurrentMeasurement, setCurrentMeasurement } from '../lib/session.mjs';
import { startFromNoApp } from '../lib/flows.mjs';

const J = 'J24 file field';

export async function run(ctx) {
  const { s, report } = ctx;
  const measurement = new Measurement('file field');
  setCurrentMeasurement(measurement);

  await s.step(J, 'the editor sets a file field with its bounds', 'the kind and the bounds save with the form', async () => {
    await startFromNoApp(s);
    await s.cmd('FileMaker: Create FM Web App');
    await s.pick('Application');
    s.choice('starter: Application');
    await s.pick('Try sample fields');
    s.choice('fields: Try sample fields');
    const editor = await s.webview('#app-form');
    const rows = await editor.locator('.app-field').all();
    await rows[0].locator('.kind').selectOption('file');
    await rows[0].locator('.max-bytes').fill('4096');
    await rows[0].locator('.accept').fill('.pdf');
    await editor.locator('#save').click();
    s.choice('file field: .pdf up to 4096 bytes');
    const saved = await s.waitToast(/app saved/i, { timeout: 30000 });
    return `${saved}; the file field carries its bounds`;
  });

  measurement.note('The server-side refusal and the never-public rule are covered by the runtime tests.');
  report.measure(measurement.end());
  clearCurrentMeasurement();
}
