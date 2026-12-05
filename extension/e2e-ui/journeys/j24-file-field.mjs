// Journey 24: the file field.
//
// The bounds are enforced on the server and the file never reaches a public page - the runtime
// tests hold both (lib/file-upload.test.ts). This journey records the editor path in real VS
// Code: a container field chosen from FileMaker, the bounds, and the save. A file field must map
// to a container (sample fields have none), so the journey reads a mock layout that has one.
import { Measurement } from '../lib/report.mjs';
import { assert, clearCurrentMeasurement, setCurrentMeasurement } from '../lib/session.mjs';
import { createProfile, startFromNoApp, waitAppSaved } from '../lib/flows.mjs';

const J = 'J24 file field';
const PROFILE = 'File Field Host';
const LAYOUT = 'Customers';
const CONTAINER = 'Avatar';

export async function run(ctx) {
  const { s, mock, report } = ctx;
  const measurement = new Measurement('file field');
  setCurrentMeasurement(measurement);

  await s.step(J, 'the editor sets a file field with its bounds', 'the kind and the bounds save with the form', async () => {
    await createProfile(s, { name: PROFILE, url: mock.baseUrl, database: 'Quality' });
    await startFromNoApp(s);
    await s.cmd('FileMaker: Create FM Web App');
    await s.pick('Application');
    s.choice('starter: Application');
    await s.pick('Use FileMaker fields');
    await s.pick(PROFILE);
    await s.pick(LAYOUT);
    // The picker offers the layout's container fields last, for a file upload.
    await s.pickMany([CONTAINER]);
    s.choice(`fields: ${LAYOUT}, with the container ${CONTAINER}`);
    const editor = await s.webview('#app-form');
    const row = editor.locator('.app-field', { has: editor.locator('code', { hasText: new RegExp(`^${CONTAINER}$`) }) });
    assert((await row.count()) === 1, `the editor did not offer the container ${CONTAINER}`);
    assert((await row.locator('.kind').inputValue()) === 'file', `the container ${CONTAINER} did not open as a file field`);
    await row.locator('.max-bytes').fill('4096');
    await row.locator('.accept').fill('.pdf');
    await editor.locator('#save').click();
    s.choice('file field: .pdf up to 4096 bytes');
    const saved = await waitAppSaved(editor);
    return `${saved}; the file field carries its bounds`;
  });

  measurement.note('The server-side refusal and the never-public rule are covered by the runtime tests.');
  report.measure(measurement.end());
  clearCurrentMeasurement();
}
