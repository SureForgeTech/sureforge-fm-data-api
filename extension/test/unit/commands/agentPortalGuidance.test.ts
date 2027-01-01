import { lstat, mkdtemp, readFile, rm, symlink, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

import * as vscode from 'vscode';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  registerAgentPortalGuidance,
  WRITE_AGENT_PORTAL_GUIDANCE
} from '../../../src/commands/agentPortalGuidance';
import { AGENT_PORTAL_GUIDANCE } from '../../../src/services/agentPortalGuidance';
import type * as AiContextWriter from '../../../src/services/aiContextWriter';

vi.mock('../../../src/services/aiContextWriter', async (importOriginal) => ({
  ...(await importOriginal<typeof AiContextWriter>()),
  isTrackedByGit: vi.fn(async () => true)
}));

const workspace = vscode.workspace as {
  workspaceFolders: readonly vscode.WorkspaceFolder[];
  isTrusted: boolean;
};
const originalFolders = workspace.workspaceFolders;
const start = '<!-- filemaker-data-api-tools:web-portal:start -->';
const end = '<!-- filemaker-data-api-tools:web-portal:end -->';
const section = `${start}\n${AGENT_PORTAL_GUIDANCE}\n${end}`;

describe('FileMaker: Add Web Portal Guidance for AI Agents', () => {
  let root: string;
  let target: string;

  beforeEach(async () => {
    vi.clearAllMocks();
    root = await mkdtemp(join(tmpdir(), 'fm-adk-guidance-'));
    target = join(root, 'AGENTS.md');
    workspace.workspaceFolders = [{ name: 'ADK Test', uri: vscode.Uri.file(root), index: 0 }];
    workspace.isTrusted = true;
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValue('Write Guidance' as never);
  });

  afterEach(async () => {
    workspace.workspaceFolders = originalFolders;
    workspace.isTrusted = true;
    await rm(root, { recursive: true, force: true });
  });

  async function run() {
    registerAgentPortalGuidance();
    const command = vi
      .mocked(vscode.commands.registerCommand)
      .mock.calls.find(([id]) => id === WRITE_AGENT_PORTAL_GUIDANCE)?.[1];
    if (!command) throw new Error('Portal guidance command was not registered');
    await command();
  }

  it('names the file before writing it and warns when Git tracks it', async () => {
    vi.mocked(vscode.window.showWarningMessage).mockImplementationOnce((async () => {
      await expect(lstat(target)).rejects.toMatchObject({ code: 'ENOENT' });
      return 'Write Guidance';
    }) as never);
    await run();
    expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
      expect.stringMatching(/AGENTS\.md\?.*Git tracks this file/),
      { modal: true },
      'Write Guidance'
    );
    expect(await readFile(target, 'utf8')).toBe(`${section}\n`);
  });

  it('appends to an ADK AGENTS.md and the second run leaves the same file in place', async () => {
    const original = '# ADK rules\r\n\r\nKeep these rules.\r\n';
    await writeFile(target, original);
    await run();
    const expected = `${original}\r\n${section.replace(/\n/g, '\r\n')}\r\n`;
    expect(await readFile(target, 'utf8')).toBe(expected);
    const before = await lstat(target);

    await run();
    expect(await readFile(target, 'utf8')).toBe(expected);
    expect((await lstat(target)).ino).toBe(before.ino);
    expect(vscode.window.showWarningMessage).toHaveBeenCalledOnce();
  });

  it('updates only the existing marked section and preserves text and its line endings around it', async () => {
    const before = '\uFEFF# ADK rules\r\n\r\n';
    const after = '\r\n## Other guidance\nKeep this text.\n';
    await writeFile(target, `${before}${start}\nOutdated rules\n${end}${after}`);
    await run();
    expect(await readFile(target, 'utf8')).toBe(
      `${before}${section.replace(/\n/g, '\r\n')}${after}`
    );
  });

  it.each([
    ['````markdown', '```', '````'],
    ['~~~markdown', '```', '~~~~']
  ])(
    'ignores example markers inside %s and updates only the real section on later runs',
    async (opening, inner, closing) => {
      const example = ['# ADK rules', opening, inner, start, 'Example only', end, closing, ''].join(
        '\n'
      );
      await writeFile(target, example);
      await run();
      expect(await readFile(target, 'utf8')).toBe(`${example}\n${section}\n`);

      await writeFile(target, `${example}\n${start}\nPrevious guidance\n${end}\n`);
      await run();
      expect(await readFile(target, 'utf8')).toBe(`${example}\n${section}\n`);
    }
  );

  it.each([
    ['- ```bash', '  ', '  ```'],
    ['123. ~~~markdown', '     ', '     ~~~'],
    ['> ```markdown', '> ', '> ```'],
    ['> - ```markdown', '>   ', '>   ```']
  ])('preserves the fence opened by %s and appends after it', async (opening, prefix, closing) => {
    const example = ['# ADK rules', '', opening, prefix + start, prefix + end, closing, ''].join(
      '\n'
    );
    await writeFile(target, example);
    await run();
    expect(await readFile(target, 'utf8')).toBe(`${example}\n${section}\n`);
  });

  it.each([
    ['~~~text', `  ${start}`],
    ['```text', '  example']
  ])(
    'appends after an open %s list continuation fence and replaces the section on the next run',
    async (opening, example) => {
      const original = ['- Notes', '', `  ${opening}`, example, '', 'Outside the list.'].join('\n');
      await writeFile(target, original);
      await run();
      const appended = `${original}\n\n${section}\n`;
      expect(await readFile(target, 'utf8')).toBe(appended);
      expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();

      await writeFile(target, `${original}\n\n${start}\nPrevious guidance\n${end}\n`);
      await run();
      expect(await readFile(target, 'utf8')).toBe(appended);
      expect(vscode.window.showWarningMessage).toHaveBeenCalledTimes(2);
      expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
    }
  );

  it('ends a nested list fence at its parent and still recognizes a fence in the parent', async () => {
    const original = [
      '- Notes',
      '  - Nested item',
      '',
      '    ~~~text',
      '    example',
      `    ${start}`,
      '',
      '  Parent item again.',
      '',
      '  ```text',
      `  ${end}`,
      '',
      'Outside the list.'
    ].join('\n');
    await writeFile(target, original);
    await run();
    expect(await readFile(target, 'utf8')).toBe(`${original}\n\n${section}\n`);
  });

  it('updates the existing guidance below an explicitly closed continuation fence in place', async () => {
    const before = [
      '# ADK rules',
      '',
      '- Notes',
      '',
      '  ```bash',
      '  echo example',
      '  ```',
      '',
      'Outside the list.',
      '',
      ''
    ].join('\n');
    const after = '\n## More guidance\n';
    await writeFile(target, `${before}${start}\nPrevious guidance\n${end}${after}`);
    await run();
    expect(await readFile(target, 'utf8')).toBe(`${before}${section}${after}`);
    expect(vscode.window.showWarningMessage).toHaveBeenCalledOnce();
  });

  it('updates guidance after a short list item with a closed fence', async () => {
    const before = ['# ADK rules', '', '- ```bash', '  echo example', '  ```', '', ''].join('\n');
    await writeFile(target, `${before}${start}\nPrevious guidance\n${end}`);
    await run();
    expect(await readFile(target, 'utf8')).toBe(`${before}${section}`);
    expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
  });

  it.each([
    ['quote followed by a blank line', '> ```\n> code\n\nplain text'],
    ['quote followed by unquoted text', '> ```\n> code\nplain text'],
    ['list item followed by a blank line', '- ```\n  code\n\ntext'],
    ['list item followed by another item', '- ```\n  code\n- text'],
    ['valid ordered list item', '2024. ```\n      code\n\ntext'],
    ['list item at end of file', '- ```bash\n  echo example'],
    ['quote at end of file', '> ```markdown\n> Example'],
    ['an overlong ordered list marker', '1234567890. ````'],
    ['an indented code block in a list item', '-     ````']
  ])('writes guidance after %s', async (_description, example) => {
    await writeFile(target, example);
    await run();
    expect(await readFile(target, 'utf8')).toBe(`${example}\n\n${section}\n`);
  });

  it('updates guidance in place following an implicitly closed quote fence', async () => {
    const example = '> ```markdown\n> Example\n\n';
    await writeFile(target, `${example}${start}\nPrevious guidance\n${end}\n`);
    await run();
    expect(await readFile(target, 'utf8')).toBe(`${example}${section}\n`);
  });

  it.each([
    ['at the start of the file', ['```markdown', start, end, '- ```']],
    ['at the left edge after a list', ['- Notes', '', '~~~text', start, end]],
    [
      'at the left edge after a list fence',
      ['- Notes', '', '  ~~~text', '  example', '~~~', start, end]
    ],
    ['after a thematic break', ['- - -', '', '  ~~~text', start, end]]
  ])('refuses to write when a top-level fence remains open %s', async (_description, lines) => {
    const original = lines.join('\n');
    await writeFile(target, original);
    await run();
    expect(await readFile(target, 'utf8')).toBe(original);
    expect(vscode.window.showWarningMessage).not.toHaveBeenCalled();
    expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
      'Could not write web portal guidance to AGENTS.md. The Markdown file has an unclosed code fence. Close the fence and run the command again.'
    );
  });

  it.each([
    ['an ordered list marker following plain text', ['text', '2. x'], '   ```markdown'],
    [
      'an ordered list marker that cannot interrupt a paragraph',
      ['# Rules', '', 'Example of the marked section:', '2. keep this'],
      '   ```markdown'
    ],
    ['an empty list item followed by a blank line', ['- '], '  ```markdown'],
    ['an empty ordered item followed by a blank line', ['1. '], '   ```markdown'],
    [
      'an empty list item directly after a paragraph',
      ['Example of the marked section:', '- '],
      '  ```markdown'
    ],
    ['an empty list item below a title', ['Title', '- '], '  ```markdown'],
    ['a list marker inside an HTML block', ['<div>', '2. x'], '   ```markdown'],
    [
      'an earlier list fence and a non-interrupting ordered list marker',
      ['- ```bash', '  example', '  ```', '', 'Example:', '2. x'],
      '   ```'
    ]
  ])(
    'preserves the code example after %s and appends real guidance',
    async (_description, before, opening) => {
      const original = [
        ...before,
        '',
        opening,
        start,
        'old',
        end,
        '```',
        '',
        'More text',
        '',
        '```bash',
        'echo hi',
        '```'
      ].join('\n');
      await writeFile(target, original);
      await run();
      expect(await readFile(target, 'utf8')).toBe(`${original}\n\n${section}\n`);
      expect(vscode.window.showWarningMessage).toHaveBeenCalledOnce();
      expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
    }
  );

  it.each([
    start,
    `${end}\n${start}`,
    `${start}\n${start}\n${end}`,
    `${start.replace('start', 'strt')}\n${end.replace('end', 'nd')}`,
    `Inline ${start}\n${end}`
  ])('refuses damaged marker case %# before asking to write', async (damaged) => {
    const original = `# ADK rules\n${damaged}\n`;
    await writeFile(target, original);
    await run();
    expect(await readFile(target, 'utf8')).toBe(original);
    expect(vscode.window.showWarningMessage).not.toHaveBeenCalled();
    expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(expect.stringMatching(/marker/i));
  });

  it('refuses to write in an untrusted workspace', async () => {
    workspace.isTrusted = false;
    await run();
    expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
      expect.stringContaining('Trust this workspace')
    );
    expect(vscode.window.showWarningMessage).not.toHaveBeenCalled();
    await expect(lstat(target)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it.skipIf(process.platform === 'win32')(
    'refuses an AGENTS.md symlink before asking to write',
    async () => {
      const other = join(root, 'other.md');
      await writeFile(other, 'Keep this file.');
      await symlink(other, target);
      await run();
      expect(await readFile(other, 'utf8')).toBe('Keep this file.');
      expect(vscode.window.showWarningMessage).not.toHaveBeenCalled();
      expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
        expect.stringContaining('symbolic link')
      );
    }
  );

  it('leaves the file alone when the user cancels or edits it during confirmation', async () => {
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValueOnce(undefined);
    await run();
    await expect(lstat(target)).rejects.toMatchObject({ code: 'ENOENT' });
    vi.mocked(vscode.window.showWarningMessage).mockImplementationOnce((async () => {
      await writeFile(target, 'Another editor created this file.');
      return 'Write Guidance';
    }) as never);
    await run();
    expect(await readFile(target, 'utf8')).toBe('Another editor created this file.');
    expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
      expect.stringContaining('changed while')
    );
  });

  it('pins the guidance about the two tools, their commands, files, secrets and real-server checks', () => {
    for (const text of [
      '## Web portals over the FileMaker Data API (FileMaker Data API Tools)',
      '`filemaker` CLI and `adk` tools',
      'skip hand-written Data API fetch code and Web Viewer apps',
      'dedicated account',
      '`fmrest` extended privilege',
      "Per Claris's documentation, the ADK uses a [Full Access] account",
      'stored, non-global',
      'value lists',
      'Never trim them',
      'regenerate and retest',
      '.fmweb/intakes/<form-id>.intake.json',
      '.fmweb/layouts/<layout-id>.layout.json',
      '.fmweb/deploy/default/',
      '.fmweb/deploy/<environment-id>/',
      'same copy, build and restart procedure after a promotion or rollback',
      'GET /api/health',
      'portal.meta.json',
      '.fmweb/deploy/DEPLOY.md',
      'fmweb-managed',
      'FileMaker: Create FM Web App',
      'FileMaker: Build a Portal',
      'Preview saved portal',
      'FileMaker: Start FM Web Preview Server',
      'Prepare for publishing',
      'HTTPS',
      'FMWEB_DATA_API_URL',
      'FMWEB_DATA_DATABASE',
      'FMWEB_DATA_USERNAME',
      'FMWEB_DATA_PASSWORD',
      'FMWEB_STAFF_SECRET',
      'test database',
      'error 101',
      'code 401 with HTTP 200',
      'maximum length of 0',
      "Per Claris's documentation, the ADK works through two client connections",
      'the `filemaker` CLI, a headless client that signs in with a [Full Access] account',
      'Agent Access in FileMaker Pro 26.1.2 or later',
      'Manage Agentic Access',
      '127.0.0.1 port 19080',
      '`FM_DEV_SERVER_PORT`',
      '`adk mcp` starts the MCP server',
      'read-only unless the user allows writes',
      '`adk doctor` reports whether the system, workspace and database are ready',
      'fail with error 303',
      'Claris FileMaker Cloud the `filemaker` CLI cannot edit hosted files over fmnet',
      'download the file, edit it with the ADK, then upload it again',
      'tried with ADK 0.18.0',
      "checked against Claris's ADK help on 2027-01-01"
    ])
      expect(AGENT_PORTAL_GUIDANCE).toContain(text);
  });

  it('follows Claris ADK help and separates hosted ADK access from portal access', () => {
    expect(AGENT_PORTAL_GUIDANCE).toContain(
      'https://help.claris.com/en/agentic-development-kit-help/content/index.html'
    );
    expect(AGENT_PORTAL_GUIDANCE).toContain('pre-release software');
    const connections = AGENT_PORTAL_GUIDANCE.split(
      "### Keep the ADK and the extension's tools separate"
    )[1];
    for (const text of [
      'port 5003',
      'Full Access',
      'Allow ADK Connections',
      'FileMaker Server 26.1.1 or later',
      '26.1.1 needs a manual ClarisConfig.json step; 26.1.2 and later do not',
      'Data API over HTTPS',
      'separate limited account',
      '`fmrest`',
      "Never give the portal the ADK's account"
    ])
      expect(connections).toContain(text);
  });
});
