// Journey 27: a new user signs in, finds their file in a list and connects, without typing a file name.
import { startMock } from '../lib/mock.mjs';
import { assert } from '../lib/session.mjs';

const J = 'J27 find my files';
const FILE = 'Quality';

export async function run(ctx) {
  const { s } = ctx;
  // Like a server with "Filter Databases in Client Applications" on: the list needs the account.
  const mock = await startMock({ FILTER_DATABASES: '1' });
  (ctx.cleanups ??= []).push(() => mock.stop());
  await s.closeAllEditors();
  await s.dismissToasts();
  await s.cmd('FileMaker: Add Connection Profile');
  const wv = await s.webview('#wizardForm');
  const text = async (sel) =>
    (await wv.locator(sel).first().innerText()).replace(/\s+/g, ' ').trim();

  await s.step(
    J,
    'a wrong password is explained beside Find my files',
    'the message names the account or password and no file is listed',
    async () => {
      await wv.locator('#serverUrl').fill(mock.baseUrl);
      await wv.locator('#username').fill('tester');
      await wv.locator('#password').fill('wrong-password');
      await wv.locator('#findFilesBtn').click();
      await wv.locator('#fileStatus.error-msg').waitFor({ timeout: 20000 });
      const st = await text('#fileStatus');
      assert(/account|password/i.test(st), `file status: "${st}"`);
      assert(!(await wv.locator('#fileList input').count()), 'files were listed');
      return st;
    }
  );
  await s.step(J, 'the right password lists the files', `the list offers ${FILE}`, async () => {
    await wv.locator('#password').fill('testpass1');
    await wv.locator('#findFilesBtn').click();
    await wv
      .locator('#fileList .file-choice', { hasText: FILE })
      .first()
      .waitFor({ timeout: 20000 });
    await s.shot('find-files');
    const st = await text('#fileStatus');
    assert(/files found/.test(st), `file status: "${st}"`);
    return st;
  });
  await s.step(
    J,
    'picking a file and choosing Connect opens the connection',
    'the file and connection names are filled in, and the page offers the next steps',
    async () => {
      await wv.locator('#fileList .file-choice', { hasText: FILE }).first().click();
      assert(
        (await wv.locator('#database').inputValue()) === FILE,
        'the file name was not filled in'
      );
      assert(
        (await wv.locator('#profileName').inputValue()) === FILE,
        'no connection name was suggested'
      );
      await wv.locator('#connectBtn').click();
      await wv.locator('#nextSteps:not(.hidden)').waitFor({ timeout: 30000 });
      const next = await text('#nextSteps');
      assert(/\d+ layouts? (is|are) available/.test(next), `next steps: "${next}"`);
      assert(
        !(await wv.locator('#testProgress').isVisible()),
        'the busy message was left on screen'
      );
      assert(!(await s.pickerOpen()), 'a layout picker covered the next steps');
      await s.shot('connected');
      return next;
    }
  );
  await s.step(
    J,
    'the connected file is in the sidebar',
    'Connections shows the file and its layouts',
    async () => {
      await s.openFileMakerSidebar();
      await s.page.waitForTimeout(1000);
      const rows = await s.treeRows();
      assert(
        rows.some((r) => r.includes(FILE)),
        `tree: ${rows.join(' | ')}`
      );
      return rows.slice(0, 5).join(' | ');
    }
  );
  await s.closeAllEditors();
  await s.cmd('FileMaker: Disconnect');
  await s.cmd('FileMaker: Remove Connection Profile');
  await s.pick(FILE);
  await s
    .waitModal(5000)
    .then(() => s.modal('Remove'))
    .catch(() => {});
}
