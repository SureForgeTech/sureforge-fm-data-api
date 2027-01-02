import { mkdir, mkdtemp, readFile, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

import { describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';

import { TypeGenService } from '../../src/services/typeGenService';
import type { ConnectionProfile } from '../../src/types/fm';

function createProfile(): ConnectionProfile {
  return {
    id: 'profile-a',
    name: 'Dev',
    authMode: 'direct',
    serverUrl: 'https://fm.local',
    database: 'TestDB',
    username: 'admin'
  };
}

function service(root: string): TypeGenService {
  return new TypeGenService(
    {
      isOfflineModeEnabled: () => false,
      getLayoutSchema: async () => ({
        supported: true,
        fields: [{ name: ' Name ', type: 'text' }],
        metadata: {}
      })
    } as never,
    {} as never,
    { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never,
    { getWorkspaceRoot: () => root, isWorkspaceTrusted: () => true }
  );
}

describe('TypeGenService: a snippet file that is a list of snippets', () => {
  it('leaves a list of snippets alone instead of writing a file without the generated snippets', async () => {
    const root = await mkdtemp(join(tmpdir(), 'fm-snippet-list-'));
    try {
      const filePath = join(root, 'snippets', 'filemaker-data-api.code-snippets');
      await mkdir(join(root, 'snippets'), { recursive: true });
      const original = JSON.stringify([{ prefix: 'mine', body: ['hello'] }], null, 2);
      await writeFile(filePath, original, 'utf8');
      // The user is asked before a file that this extension did not write is replaced, and
      // answers yes: the file must still not lose the snippets it holds.
      vi.mocked(vscode.window.showWarningMessage).mockResolvedValue('Overwrite' as never);

      await expect(
        service(root).generateSnippetsForLayout(createProfile(), 'Contacts')
      ).rejects.toThrow(/list of snippets/i);

      expect(await readFile(filePath, 'utf8')).toBe(original);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
