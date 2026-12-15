import { describe, expect, it } from 'vitest';

// @ts-expect-error The journey is JavaScript; importing it here launches no VS Code.
import { isTsCancellationFile } from '../../e2e-ui/journeys/j08-schema-typegen.mjs';

describe('the J08 Electron temp scan', () => {
  // The two marker shapes observed in a real run: a numbered server folder with a cache
  // subfolder, and a suffixed per-session folder holding the marker directly.
  it.each([
    'vscode-typescript1001/0a61085d8bbd5c8c6275/tscancellation-65870b6c312314c2fa8c.tmp3',
    'vscode-typescript-Z5BZ7v/tscancellation-609cc96c4fcc03a4e18b.tmp3'
  ])('ignores the observed cancellation marker %s', (relative) => {
    expect(isTsCancellationFile(relative)).toBe(true);
  });

  it.each([
    // A marker-shaped name outside the known folders is still a finding.
    'other/vscode-typescript-Z5BZ7v/tscancellation-609cc96c4fcc03a4e18b.tmp3',
    'vscode-typescript-Z5BZ7v/cancellation-609cc96c4fcc03a4e18b.tmp3',
    // An escaped generated source file inside the same temp folder is still a finding.
    'vscode-typescript-Z5BZ7v/escaped.ts',
    'vscode-typescript1001/0a61085d8bbd5c8c6275/escaped.ts',
    // The marker name as a folder holding a source file is not the marker itself.
    'vscode-typescript-Z5BZ7v/tscancellation-609cc96c4fcc03a4e18b.tmp3/escaped.ts',
    // A numbered folder without its cache subfolder is not one of the observed shapes.
    'vscode-typescript1001/tscancellation-65870b6c312314c2fa8c.tmp3'
  ])('still reports %s', (relative) => {
    expect(isTsCancellationFile(relative)).toBe(false);
  });
});
