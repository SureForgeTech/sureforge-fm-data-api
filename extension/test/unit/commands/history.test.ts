import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';

import { registerHistoryCommands } from '../../../src/commands/history';
import type { HistoryStore } from '../../../src/services/historyStore';
import type { RequestHistoryEntry } from '../../../src/types/fm';
import { command, resetCommandMocks } from '../../helpers/commandHarness';

const succeeded: RequestHistoryEntry = {
  id: 'h1',
  timestamp: '2026-12-10T09:00:00.000Z',
  profileId: 'p1',
  layout: 'Contacts',
  operation: 'find',
  durationMs: 42,
  success: true
};

const failed: RequestHistoryEntry = {
  id: 'h2',
  timestamp: '2026-12-10T09:01:00.000Z',
  profileId: 'p2',
  operation: 'create',
  durationMs: 7,
  success: false
};

function setup(entries: RequestHistoryEntry[] = []): void {
  const historyStore = { listEntries: vi.fn().mockReturnValue(entries) };
  registerHistoryCommands({ historyStore: historyStore as unknown as HistoryStore });
}

describe('request history command', () => {
  beforeEach(() => {
    resetCommandMocks();
  });

  it('reports when there is no history yet', async () => {
    setup([]);

    await command('showRequestHistory')();

    expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(
      'No request history entries available yet.'
    );
    expect(vscode.window.showQuickPick).not.toHaveBeenCalled();
    expect(vscode.workspace.openTextDocument).not.toHaveBeenCalled();
  });

  it('marks success and failure and leaves the layout out when there is none', async () => {
    setup([succeeded, failed]);
    vi.mocked(vscode.window.showQuickPick).mockImplementationOnce((async () => undefined) as never);

    await command('showRequestHistory')();

    expect(vscode.window.showQuickPick).toHaveBeenCalledWith(
      [
        {
          label: '✓ find',
          detail: 'p1 • Contacts',
          description: '42ms • 2026-12-10T09:00:00.000Z',
          entry: succeeded
        },
        {
          label: '✗ create',
          detail: 'p2',
          description: '7ms • 2026-12-10T09:01:00.000Z',
          entry: failed
        }
      ],
      { title: 'Request History', placeHolder: 'Select an entry to inspect details' }
    );
  });

  it('does nothing when the pick is dismissed', async () => {
    setup([succeeded]);
    vi.mocked(vscode.window.showQuickPick).mockImplementationOnce((async () => undefined) as never);

    await command('showRequestHistory')();

    expect(vscode.workspace.openTextDocument).not.toHaveBeenCalled();
    expect(vscode.window.showTextDocument).not.toHaveBeenCalled();
  });

  it('opens the picked entry as JSON', async () => {
    setup([succeeded, failed]);
    vi.mocked(vscode.window.showQuickPick).mockImplementationOnce(
      (async (items: unknown[]) => items[1]) as never
    );

    await command('showRequestHistory')();

    expect(vscode.workspace.openTextDocument).toHaveBeenCalledWith({
      language: 'json',
      content: JSON.stringify(failed, null, 2)
    });
    expect(vscode.window.showTextDocument).toHaveBeenCalledWith({}, { preview: false });
  });
});
