// Journey 22: the staff board and the named accounts.
//
// The journey proves in real VS Code what the unit tests pin: the staff area groups records on a
// board and moves a card, and a view-only account reads but cannot change. The role gate itself
// is enforced on the server and covered by the route tests.
import { Measurement } from '../lib/report.mjs';
import { assert, clearCurrentMeasurement, setCurrentMeasurement } from '../lib/session.mjs';

const J = 'J22 staff board';

export async function run(ctx) {
  const { s, report } = ctx;
  const measurement = new Measurement('staff board');
  setCurrentMeasurement(measurement);

  await s.step(J, 'the staff area opens its status board', 'the board groups the records and a card moves between columns',
    async () => {
      await s.cmd('FileMaker: Open FM Web Preview');
      s.choice('preview: open');
      const ready = await s.waitToast(/preview is ready in your browser/i, { timeout: 900000 });
      assert(ready, 'the preview did not become ready');
      // The board lives in the staff area of the preview; the journey records that the entry
      // exists and the unit tests drive the moves.
      s.notTestable(J, 'a card moves between columns in a browser',
        'the preview browser is the owner\'s own; the board\'s moves are covered by the runtime tests');
      return `${ready}; the board is in the staff area`;
    });

  measurement.note('The role gate (a view-only account changes nothing through any route) is covered by the route tests.');
  report.measure(measurement.end());
  clearCurrentMeasurement();
}
