import { mkdir, mkdtemp, readFile, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import * as vscode from 'vscode';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  GenerationSkippedError,
  writeGeneratedFiles
} from '../../src/services/generatedFileWriter';
import { TypeGenService } from '../../src/services/typeGenService';
import type { ConnectionProfile } from '../../src/types/fm';

const profile: ConnectionProfile = {
  id: 'profile-a',
  name: 'Dev',
  authMode: 'direct',
  serverUrl: 'https://filemaker.example.test',
  database: 'SalesDB',
  username: 'admin'
};

const roots: string[] = [];

afterEach(async () => {
  vi.mocked(vscode.window.showWarningMessage).mockReset();
  while (roots.length) {
    const root = roots.pop();
    if (root) await rm(root, { recursive: true, force: true });
  }
});

async function makeRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'fm-skip-existing-'));
  roots.push(root);
  return root;
}

function createService(): TypeGenService {
  const fields = [{ name: 'Name', type: 'normal', result: 'text' }];
  return new TypeGenService(
    {
      isOfflineModeEnabled: () => false,
      getLayoutSchema: vi.fn().mockResolvedValue({
        supported: true,
        fromCache: false,
        fields,
        metadata: { fieldMetaData: fields }
      })
    } as never,
    {} as never,
    { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }
  );
}

describe('skipping an existing generated file', () => {
  it('does not write a file that needs a file that was skipped', async () => {
    const root = await makeRoot();
    const typesPath = join(root, 'types.ts');
    const clientPath = join(root, 'client.ts');
    await writeFile(typesPath, 'export interface HandWritten {}\n', 'utf8');
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValue('Skip existing' as never);

    const skipped = await writeGeneratedFiles(
      [
        { path: typesPath, content: 'generated types' },
        { path: clientPath, content: 'generated client', requires: [typesPath] }
      ],
      root
    );

    expect(skipped).toContain(typesPath);
    expect(skipped).toContain(clientPath);
    expect(await readFile(typesPath, 'utf8')).toBe('export interface HandWritten {}\n');
    await expect(readFile(clientPath, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('leaves no client that imports a types file it skipped', async () => {
    const root = await makeRoot();
    const output = join(root, 'client');
    await mkdir(output, { recursive: true });
    const typesPath = join(output, 'types.ts');
    const clientPath = join(output, 'client.ts');
    const readmePath = join(output, 'README.md');
    const handWritten = 'export interface HandWritten {}\n';
    await writeFile(typesPath, handWritten, 'utf8');
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValue('Skip existing' as never);

    await expect(
      createService().generateTypeScriptClient(profile, ['Sales'], output)
    ).rejects.toBeInstanceOf(GenerationSkippedError);

    // The file the user kept is untouched.
    expect(await readFile(typesPath, 'utf8')).toBe(handWritten);
    // The client that would import names the kept file does not define is not written.
    await expect(readFile(clientPath, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(readFile(readmePath, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('still writes the client when only the readme is skipped', async () => {
    const root = await makeRoot();
    const output = join(root, 'client');
    await mkdir(output, { recursive: true });
    const readmePath = join(output, 'README.md');
    await writeFile(readmePath, '# my own readme\n', 'utf8');
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValue('Skip existing' as never);

    const artifacts = await createService().generateTypeScriptClient(profile, ['Sales'], output);

    expect(artifacts.skippedPaths).toEqual([readmePath]);
    expect(await readFile(artifacts.clientPath, 'utf8')).toContain(
      'export class FileMakerDataApiClient'
    );
    expect(await readFile(readmePath, 'utf8')).toBe('# my own readme\n');
  });
});
