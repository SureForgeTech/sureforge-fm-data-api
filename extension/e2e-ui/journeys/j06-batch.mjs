// Journey 6: Batch: export CSV/JSONL (incl. the nasty data), edit and re-import as an update (dry run first), results.
import fs from 'node:fs';
import path from 'node:path';

import {
  answerFileDialog,
  answerPickers,
  batchExport,
  confirmBatchUpdate,
  connect,
  createProfile,
  ensureProfileCommands,
  waitBatchCompletion
} from '../lib/flows.mjs';
import { parseCsv } from '../lib/csv.mjs';
import { assert } from '../lib/session.mjs';

const J = 'J06 batch';
const productUpdateFinished = /Batch update finished: 3 updated, 1 failed\./;

export async function run(ctx) {
  const { s, mock } = ctx;
  if (!ctx.profileMain) {
    await createProfile(s, { name: 'Mock Quality', url: mock.baseUrl, database: 'Quality' });
    ctx.profileMain = true;
  }
  await ensureProfileCommands(s);
  if (!/Mock Quality/.test((await s.statusItem(/FileMaker:/)) ?? ''))
    await connect(s, 'Mock Quality');
  const data = mock.data('Quality');
  const man = await mock.manifest();

  const csvOut = path.join(s.ws, 'customers.csv');
  await s.step(
    J,
    'Batch Export (Find) all Customers to CSV',
    'the completion notice offers Show Jobs and the CSV has a header and 220 data rows',
    async () => {
      const notice = await batchExport(s, 'Customers', '[{"CustomerID":"*"}]', csvOut, { records: 220 });
      const rows = parseCsv(fs.readFileSync(csvOut, 'utf8'));
      const header = rows[0];
      assert(
        header.includes('CustomerID') && header.includes('Notes'),
        `header: ${header.slice(0, 8)}`
      );
      const body = rows.slice(1).filter((r) => r.length > 1);
      assert(body.length === 220, `exported ${body.length} data rows instead of 220`);
      ctx.csvRows = { header, body };
      return `${notice} | ${header.length} columns, ${body.length} data rows`;
    }
  );
  await s.step(
    J,
    'CSV: formula starters are neutralised, multi-line and Unicode intact',
    'cells beginning = + - @ tab CR are prefixed with an apostrophe; other text unchanged',
    async () => {
      assert(ctx.csvRows, 'the Customers CSV export did not produce rows to check');
      const { header, body } = ctx.csvRows;
      const n = header.indexOf('Notes');
      const raw = body.map((r) => r[n]);
      const bad = raw.filter((c) => /^[=+\-@\t\r]/.test(c));
      const multi = raw.filter((c) => c.includes('\n')).length;
      const cjk = body.some((r) => r.join('|').includes('山田太郎'));
      assert(bad.length === 0, `${bad.length} Notes cells still begin with a formula starter`);
      assert(multi > 0, 'multi-line text missing from Notes');
      assert(cjk, 'CJK text missing');
      return `un-neutralised formula cells in Notes: ${bad.length}; multi-line cells: ${multi}`;
    }
  );
  await s.step(
    J,
    'Batch Export to JSONL (Customers) and the nasty Hostile layout to CSV',
    'JSONL has one valid JSON object per line; hostile field names appear as columns',
    async () => {
      const jl = path.join(s.ws, 'customers.jsonl');
      await batchExport(s, 'Customers', '[{"CustomerID":"*"}]', jl, { records: 220 });
      const lines = fs.readFileSync(jl, 'utf8').split('\n').filter(Boolean);
      assert(lines.length === 220, `exported ${lines.length} JSONL lines instead of 220`);
      for (const line of lines) {
        const record = JSON.parse(line);
        assert(record && typeof record === 'object' && !Array.isArray(record), 'JSONL row is not an object');
      }
      const hostile = path.join(s.ws, 'hostile.csv');
      await batchExport(s, 'Hostile', '[{"Name":"*"}]', hostile);
      const header = parseCsv(fs.readFileSync(hostile, 'utf8'))[0];
      const missing = man.hostileFieldNames.filter((n) => !header.includes(n));
      assert(missing.length === 0, `hostile field names missing from header: ${JSON.stringify(missing)}`);
      return `JSONL lines: ${lines.length}; hostile CSV columns: ${header.length}`;
    }
  );

  // ---- update from a CSV -------------------------------------------------------------------
  const pids = man.databases.Quality.tables.Products.conditions.clean.slice(1, 4);
  const upd = path.join(s.ws, 'products-update.csv');
  fs.writeFileSync(
    upd,
    `recordId,Name,Price\n${pids[0]},Batch renamed A,11.5\n${pids[1]},Batch renamed B,12.5\n999999,Missing record,1\n${pids[2]},Bad category,3\n`
  );
  const batchUpdate = async (file, mode, layout = 'Products') => {
    await s.closeAllEditors();
    await s.dismissToasts();
    await s.cmd('FileMaker: Batch Update from CSV/JSON');
    await answerPickers(s, ['Mock Quality', layout]);
    await answerFileDialog(s, file, { timeout: 15000 });
    await s.quickInputOpen();
    await s.page.waitForTimeout(500);
    await s.page.locator('.quick-input-box input').first().fill(''); // the path typed into the file dialog is still in the filter box
    await s.page.waitForTimeout(300);
    await s.pick(mode);
  };
  await s.step(
    J,
    'Batch Update: dry run first',
    'a dry-run preview opens; the server receives no PATCH',
    async () => {
      const before = (await mock.log()).filter((l) => l.method === 'PATCH').length;
      await batchUpdate(upd, 'Dry-run');
      const notice = await waitBatchCompletion(s, /Batch update dry run finished: 4 rows checked, 0 with errors\./);
      const after = (await mock.log()).filter((l) => l.method === 'PATCH').length;
      assert(after === before, `PATCH requests during dry run: ${after - before}`);
      const tabs = await s.editorTabs();
      assert(tabs.some((tab) => /Untitled-\d+/.test(tab)), `dry-run preview did not open: ${tabs.join(', ')}`);
      return `${notice} | preview: ${tabs.join(', ')}`;
    }
  );
  await s.step(
    J,
    'Batch Update: execute (decline, then accept)',
    'Execute modal lists the count; decline writes nothing; accept writes rows and reports failures',
    async () => {
      const patches = async () => (await mock.log()).filter((l) => l.method === 'PATCH').length;
      const p0 = await patches();
      await batchUpdate(upd, 'Execute');
      const text = await s.waitModal(15000);
      assert(/Update 4 records on/.test(text), text);
      assert((await s.modalButtons()).includes('Update 4 records'), 'confirmation did not offer Update 4 records');
      await s.modal('Cancel');
      await s.page.waitForTimeout(1500);
      assert((await patches()) === p0, 'writes after Cancel');
      await batchUpdate(upd, 'Execute');
      await confirmBatchUpdate(s, 4);
      await s.waitModal(15000);
      assert(/no modId column/.test(await s.modalText()), await s.modalText());
      await s.modal('Continue');
      const notice = await waitBatchCompletion(s, productUpdateFinished);
      const a = await data.record('Products', pids[0]);
      const b = await data.record('Products', pids[1]);
      assert(
        a.fieldData.Name === 'Batch renamed A' && b.fieldData.Name === 'Batch renamed B',
        `values: ${a.fieldData.Name} / ${b.fieldData.Name}`
      );
      return `PATCHes: ${(await patches()) - p0} | ${notice}`;
    }
  );
  await s.step(
    J,
    'Show Jobs: results of the update',
    'the job list shows the finished update with success/failure counts',
    async () => {
      await s.clickToastButton('Show Jobs', { notification: productUpdateFinished });
      const items = await s.pickerItems();
      await s.escape();
      const job = items.find((item) => /Batch Update Products \(completed with 1 failed row\).*3 succeeded, 1 failed/.test(item));
      assert(job, `finished Products update missing from Jobs: ${items.slice(0, 4).join(' | ')}`);
      return job;
    }
  );
  await s.step(
    J,
    'round trip: re-import the exported Customers CSV unchanged (execute)',
    'data comes back unchanged; calculation and global columns should not break the run; neutralised cells must not be written back as text',
    async () => {
      const id = man.databases.Quality.tables.Customers.conditions['csv-formula'][0];
      const before = await data.record('Customers', id);
      const rows = parseCsv(fs.readFileSync(csvOut, 'utf8'));
      const header = rows[0];
      const idCol = header.indexOf('recordId');
      const small = rows.filter(
        (r, i) => i === 0 || r[header.indexOf('CustomerID')] === before.fieldData.CustomerID
      );
      assert(small.length === 2, `expected one round-trip row, found ${small.length - 1}`);
      const file = path.join(s.ws, 'roundtrip.csv');
      fs.writeFileSync(
        file,
        small.map((r) => r.map((c) => `"${c.replace(/"/g, '""')}"`).join(',')).join('\n')
      );
      await batchUpdate(file, 'Execute', 'Customers');
      await confirmBatchUpdate(s, 1);
      await s.waitModal(15000);
      const confirmation = await s.modalText();
      assert(/\b1 row has modId\b/.test(confirmation), confirmation);
      await s.modal('Check for newer changes (recommended)');
      await waitBatchCompletion(s, /Batch update finished: 1 updated, 0 failed\./);
      const after = await data.record('Customers', id);
      const changed = Object.keys(before.fieldData).filter(
        (k) => String(before.fieldData[k]) !== String(after.fieldData[k])
      );
      ctx.roundTrip = {
        idCol,
        header: header.slice(0, 5),
        changed,
        before: before.fieldData.Notes,
        after: after.fieldData.Notes
      };
      // Data must come back identical and the neutralised formula must not be written back as text. The row is still
      // written once, as FileMaker bumps modId on any PATCH; skipping identical rows would be a new feature.
      assert(
        changed.length === 0,
        `fields changed by an unchanged re-import: ${JSON.stringify(changed)}; Notes before=${JSON.stringify(before.fieldData.Notes)} after=${JSON.stringify(after.fieldData.Notes)}; modId ${before.modId}->${after.modId}`
      );
      return `data unchanged; modId ${before.modId}->${after.modId} (one PATCH)`;
    }
  );
  await s.closeAllEditors();
}
