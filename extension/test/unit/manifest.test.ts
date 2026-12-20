import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';

import { describe, expect, it } from 'vitest';

interface MenuEntry {
  command: string;
  when?: string;
  group?: string;
}

interface Manifest {
  contributes: {
    commands: Array<{ command: string; title: string; category?: string }>;
    keybindings?: Array<{ command: string; key: string; mac?: string; when?: string }>;
    menus: Record<string, MenuEntry[]>;
    configuration: Array<{ title: string; properties: Record<string, unknown> }>;
    viewsWelcome: Array<{ view: string; contents: string }>;
    walkthroughs: Array<{
      steps: Array<{
        id: string;
        title: string;
        description: string;
        when?: string;
        media?: { markdown?: string };
      }>;
    }>;
  };
}

const extensionRoot = join(__dirname, '..', '..');
const manifest = JSON.parse(readFileSync(join(extensionRoot, 'package.json'), 'utf8')) as Manifest;
const { commands, keybindings, menus, configuration, viewsWelcome, walkthroughs } =
  manifest.contributes;
const commandIds = new Set(commands.map((command) => command.command));
const palette = new Map((menus.commandPalette ?? []).map((entry) => [entry.command, entry.when]));
const id = (name: string): string => `filemakerDataApiTools.${name}`;

describe('extension manifest UX contract', () => {
  it('offers the web portal guide in the palette and the Connections welcome view', () => {
    const command = id('openWebPortalPath');
    expect(commands).toContainEqual({
      command,
      title: 'Open the Web Portal Guide',
      category: 'FileMaker'
    });
    expect(palette.has(command)).toBe(false);
    expect(viewsWelcome.find(({ view }) => view === 'filemakerExplorer')?.contents).toContain(
      `[Web Portal Guide](command:${command})`
    );
  });

  it('leads the empty Connections welcome view with Add a connection (#838)', () => {
    const contents = viewsWelcome.find(({ view }) => view === 'filemakerExplorer')?.contents ?? '';
    const addIndex = contents.indexOf(`[Add a connection](command:${id('addConnectionProfile')})`);
    expect(addIndex).toBeGreaterThanOrEqual(0);
    for (const name of [
      'startHere',
      'openWebPortalPath',
      'createFmWebApp',
      'openWelcomeWalkthrough'
    ]) {
      const other = contents.indexOf(`(command:${id(name)})`);
      expect(other, name).toBeGreaterThan(addIndex);
    }
    expect(contents.slice(0, addIndex)).toMatch(/reach|server|connect/i);
    expect(contents).toContain('Your passwords stay in the OS keychain.');
  });

  it('starts the walkthrough with the portal guide and offers ADK steps in an ADK project', () => {
    const steps = walkthroughs[0]!.steps;
    expect(steps[0]).toMatchObject({ id: 'portal-path', title: 'The path to a web portal' });
    expect(steps[0]?.when).toBeUndefined();
    expect(steps[0]?.description).toContain(`(command:${id('openWebPortalPath')})`);
    const adk = steps.find(({ id: stepId }) => stepId === 'connect-adk');
    expect(adk).toMatchObject({
      title: 'Connect from your Claris ADK project',
      when: 'filemaker.hasAdkProject'
    });
    for (const name of ['adkConnect', 'writeAgentPortalGuidance']) {
      expect(adk?.description).toContain(`(command:${id(name)})`);
    }
    expect(adk?.description).toContain(
      "These steps follow [Claris's ADK help](https://help.claris.com/en/agentic-development-kit-help/content/index.html)"
    );
    expect(adk?.description).toContain('pre-release software');
    expect(adk?.description).toContain('tried with ADK 0.18.0');
  });

  it.each(['portal-path', 'connect-adk'])(
    'opens the portal guide from %s walkthrough media',
    (stepId) => {
      const media = walkthroughs[0]!.steps.find((step) => step.id === stepId)?.media?.markdown;
      expect(media).toBeDefined();
      expect(readFileSync(join(extensionRoot, media!), 'utf8')).toContain(
        `(command:${id('openWebPortalPath')})`
      );
    }
  );

  it('offers diagnosis and its copy command even before any profile exists', () => {
    for (const name of ['diagnoseConnection', 'copyConnectionDiagnosis']) {
      expect(commandIds.has(id(name))).toBe(true);
      expect(palette.has(id(name))).toBe(false);
    }
  });

  it('groups every command under the FileMaker category without a duplicated prefix', () => {
    for (const command of commands) {
      expect(command.category, command.command).toBe('FileMaker');
      expect(command.title, command.command).not.toMatch(/^FileMaker:/);
    }
  });

  it('gives every Command Palette entry an explicit when clause', () => {
    for (const [command, when] of palette) {
      expect(commandIds.has(command), command).toBe(true);
      expect(typeof when === 'string' && when.length > 0, command).toBe(true);
    }
  });

  it('keeps primary workflows in the palette once profiles exist', () => {
    const alwaysVisible = [
      'addConnectionProfile',
      'openWelcomeWalkthrough',
      'openUserGuide',
      'showDiagnostics',
      'cancelJob',
      'showJobs'
    ];
    for (const name of alwaysVisible) {
      expect(palette.has(id(name)), name).toBe(false);
    }

    const primary = [
      'connect',
      'disconnect',
      'openQueryBuilder',
      'openRecordViewer',
      'openScriptRunner',
      'listLayouts'
    ];
    for (const name of primary) {
      expect(palette.get(id(name)), name).toBe('filemaker.hasProfiles');
    }
  });

  it('hides advanced diagnostics, plugin, and import-export commands behind power-user mode', () => {
    const advanced = [
      'showRequestHistory',
      'openDiagnosticsDashboard',
      'showCircuitBreakerStatus',
      'reloadPlugins',
      'listActivePlugins'
    ];
    for (const name of advanced) {
      expect(palette.get(id(name)), name).toBe('filemaker.powerUserMode');
    }
  });

  it('keeps the commands that only work on a sidebar item out of the Command Palette', () => {
    for (const name of ['refreshExplorer', 'copyFieldName', 'copyLayoutName']) {
      expect(palette.get(id(name)), name).toBe('false');
    }
  });

  it('offers profile connection actions on right-click', () => {
    const entries = menus['view/item/context'] ?? [];
    for (const name of ['connect', 'disconnect']) {
      const inline = entries.find(
        (entry) => entry.command === id(name) && entry.group?.startsWith('inline')
      );
      expect(inline).toBeDefined();
      expect(entries).toContainEqual({
        command: id(name),
        when: inline?.when,
        group: '0_connection@1'
      });
    }
    expect(entries).toContainEqual({
      command: id('diagnoseConnection'),
      when: 'view == filemakerExplorer && viewItem =~ /^fmProfile/',
      group: '0_connection@2'
    });
  });

  it('only references contributed commands from menus and keybindings', () => {
    for (const [menu, entries] of Object.entries(menus)) {
      for (const entry of entries) {
        expect(commandIds.has(entry.command), `${menu}: ${entry.command}`).toBe(true);
      }
    }
    for (const binding of keybindings ?? []) {
      expect(commandIds.has(binding.command), binding.command).toBe(true);
      expect(binding.mac, binding.command).toBeTruthy();
    }
  });

  it('every viewItem value a menu depends on is still produced by the extension', () => {
    // A menu entry whose viewItem value no longer exists loses its item silently: VS Code simply
    // never shows it, and no build or test notices. Renaming a contextValue in a tree provider
    // does exactly that, so the manifest is cross-checked against the source here.
    const produced = new Set<string>();
    const collect = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
          collect(full);
        } else if (entry.name.endsWith('.ts')) {
          for (const match of readFileSync(full, 'utf8').matchAll(/['"](fm[A-Za-z0-9_]+)['"]/g)) {
            produced.add(match[1]!);
          }
        }
      }
    };
    collect(join(extensionRoot, 'src'));

    const clauses = [
      ...Object.values(menus)
        .flat()
        .map((entry) => entry.when ?? ''),
      ...(keybindings ?? []).map((binding) => binding.when ?? '')
    ].filter((when) => when.includes('viewItem'));
    expect(clauses.length).toBeGreaterThan(0);

    let seen = 0;
    const unhandled: string[] = [];
    for (const when of clauses) {
      const occurrences = (when.match(/viewItem/g) ?? []).length;
      seen += occurrences;
      let understood = 0;

      for (const match of when.matchAll(/viewItem\s*==\s*'?([A-Za-z0-9_]+)'?/g)) {
        understood += 1;
        const value = match[1]!;
        // Only this extension's own context values are policed: a clause about another view's
        // item is not ours to check.
        if (!value.startsWith('fm')) {
          continue;
        }
        expect(produced, `nothing in src produces '${value}' (from: ${when})`).toContain(value);
      }

      // The two branches of the alternation must not overlap: `\\.` and a class that also accepts
      // a backslash would backtrack exponentially, which CodeQL reports as a security alert.
      for (const match of when.matchAll(/viewItem\s*=~\s*(\/(?:\\[\s\S]|[^/\\\s])+\/[a-z]*)/g)) {
        understood += 1;
        if (!when.includes('filemakerExplorer')) {
          continue;
        }
        const [, source, flags] = /^\/([\s\S]*)\/([a-z]*)$/.exec(match[1]!)!;
        const pattern = new RegExp(source!, flags!);
        expect(
          [...produced].some((candidate) => pattern.test(candidate)),
          `no produced contextValue matches ${match[1]} (from: ${when})`
        ).toBe(true);
      }

      if (understood !== occurrences) {
        unhandled.push(when);
      }
    }

    // Fail closed: a clause shape this test does not understand must not be skipped silently.
    expect(unhandled, 'viewItem clauses this test does not understand').toEqual([]);
    expect(seen).toBeGreaterThan(0);
  });

  it('shows at most two inline actions on any Connections tree item', () => {
    const inlineCounts = new Map<string, number>();
    for (const entry of menus['view/item/context'] ?? []) {
      if (entry.group?.startsWith('inline') && entry.when) {
        inlineCounts.set(entry.when, (inlineCounts.get(entry.when) ?? 0) + 1);
      }
    }
    for (const [when, count] of inlineCounts) {
      expect(count, when).toBeLessThanOrEqual(2);
    }
  });

  it('never binds macOS system chords such as Log Out (Shift+Option+Cmd+Q)', () => {
    const reserved = new Set([
      'cmd+alt+shift+q',
      'cmd+shift+q',
      'cmd+q',
      'cmd+alt+esc',
      'ctrl+cmd+q',
      'cmd+alt+h'
    ]);
    for (const binding of keybindings ?? []) {
      const mac = (binding.mac ?? binding.key).toLowerCase().split('+').sort().join('+');
      for (const chord of reserved) {
        expect(mac, binding.command).not.toBe(chord.split('+').sort().join('+'));
      }
    }
  });

  it('binds the five default shortcuts with palette-matching when clauses, except where a shipped key predates the trim', () => {
    const expected: Array<[string, string, string, string]> = [
      ['openQueryBuilder', 'ctrl+alt+q', 'cmd+alt+q', 'filemaker.hasProfiles'],
      ['openRecordViewer', 'ctrl+alt+v', 'cmd+alt+v', 'filemaker.hasProfiles'],
      ['openScriptRunner', 'ctrl+alt+e', 'cmd+alt+e', 'filemaker.hasProfiles'],
      ['showRequestHistory', 'ctrl+alt+h', 'ctrl+alt+h', 'filemaker.powerUserMode'],
      ['openLayoutMode', 'ctrl+alt+l', 'cmd+alt+l', 'filemaker.fmWebProjectInitialized']
    ];
    // Shortcuts that shipped before the palette was trimmed to the everyday set keep working without the
    // power-user setting, so a learned key does not stop working; only the palette entry moved behind it.
    const shippedBeforeTrim = new Set(['openLayoutMode']);
    const paletteWhen = (name: string): string | undefined => {
      const when = palette.get(id(name));
      return shippedBeforeTrim.has(name) ? when?.replace(' && filemaker.powerUserMode', '') : when;
    };
    const bindings = new Map((keybindings ?? []).map((binding) => [binding.command, binding]));
    expect(bindings.size, 'exactly five default keybindings').toBe(expected.length);
    // A sixth entry that reuses one of the five command IDs (with a different key) would collapse in the
    // Map and leave bindings.size at 5, so pin the raw array length too.
    expect(keybindings ?? [], 'raw keybindings array length').toHaveLength(expected.length);
    const seen = new Set<string>();
    for (const [name, key, mac, when] of expected) {
      const binding = bindings.get(id(name));
      expect(binding, name).toBeDefined();
      expect(binding?.key, name).toBe(key);
      expect(binding?.mac, name).toBe(mac);
      expect(binding?.when, name).toBe(when);
      expect(binding?.when, name).toBe(paletteWhen(name));
      for (const combo of binding?.key === binding?.mac
        ? [binding?.key ?? '']
        : [binding?.key ?? '', binding?.mac ?? '']) {
        expect(seen.has(combo), `duplicate binding ${combo}`).toBe(false);
        seen.add(combo);
      }
    }
  });

  it('splits settings into titled sections without duplicates', () => {
    expect(Array.isArray(configuration)).toBe(true);
    const seen = new Set<string>();
    for (const section of configuration) {
      expect(section.title).toBeTruthy();
      for (const key of Object.keys(section.properties)) {
        expect(seen.has(key), key).toBe(false);
        seen.add(key);
      }
    }
  });

  it('points every walkthrough step at a markdown file that exists', () => {
    for (const step of walkthroughs[0]?.steps ?? []) {
      const markdown = step.media?.markdown;
      expect(markdown, step.id).toBeTruthy();
      expect(() => readFileSync(join(extensionRoot, markdown as string)), step.id).not.toThrow();
    }
  });

  it('declares the AI context command and keeps its path setting user-scope only', () => {
    expect(commandIds.has(id('writeAiContext'))).toBe(true);
    expect(commands.find((command) => command.command === id('writeAiContext'))?.title).toBe(
      'Write AI Context'
    );
    expect(palette.get(id('writeAiContext'))).toBe('filemaker.hasProfiles');

    const properties = Object.assign(
      {},
      ...configuration.map((section) => section.properties)
    ) as Record<string, { scope?: string; default?: unknown }>;
    // An application-scoped setting cannot come from a workspace file; the extension also
    // reads only the user value (see userScopeSetting.test.ts).
    expect(properties['filemaker.ai.contextPath']?.scope).toBe('application');
    expect(properties['filemaker.ai.contextPath']?.default).toBe('');
  });

  it('declares Copy Request as Code, offers it once profiles exist, and wires it up in the extension', () => {
    expect(commandIds.has(id('copyRequestAsCode'))).toBe(true);
    const command = commands.find((candidate) => candidate.command === id('copyRequestAsCode'));
    expect(command?.title).toBe('Copy Request as Code…');
    expect(command?.category).toBe('FileMaker');
    expect(palette.get(id('copyRequestAsCode'))).toBe('filemaker.hasProfiles');
    const extensionSource = readFileSync(join(extensionRoot, 'src', 'extension.ts'), 'utf8');
    expect(extensionSource).toContain('registerCopyRequestCommands');
    const commandSource = readFileSync(
      join(extensionRoot, 'src', 'commands', 'copyRequest.ts'),
      'utf8'
    );
    expect(commandSource).toContain(`'${id('copyRequestAsCode')}'`);
  });

  it('says in the include-auth setting that a real token, password or key is never written', () => {
    const properties = Object.assign(
      {},
      ...configuration.map((section) => section.properties)
    ) as Record<string, { default?: unknown; description?: string; markdownDescription?: string }>;
    const setting = properties['filemaker.snippets.includeAuthByDefault'];
    expect(setting?.default).toBe(false);
    for (const text of [setting?.description, setting?.markdownDescription]) {
      expect(text).toContain('never written');
      for (const format of ['curl', 'fetch()', 'Postman', 'TypeScript']) {
        expect(text).toContain(format);
      }
    }
  });

  it('declares the external-tools commands and builds the MCP shim as part of the build', () => {
    for (const name of ['toggleAiServer', 'copyAiMcpConfig']) {
      expect(commandIds.has(id(name)), name).toBe(true);
      // They are not everyday commands, so they sit behind the power-user setting.
      expect(palette.get(id(name)), name).toBe('filemaker.hasProfiles && filemaker.powerUserMode');
    }
    const scripts = (
      JSON.parse(readFileSync(join(extensionRoot, 'package.json'), 'utf8')) as {
        scripts: Record<string, string>;
      }
    ).scripts;
    // The bundle itself is defined in scripts/esbuild-config.mjs.
    expect(scripts['bundle:ai-mcp-shim']).toContain('bundle.mjs aiMcpShim');
    const config = readFileSync(join(extensionRoot, 'scripts/esbuild-config.mjs'), 'utf8');
    expect(config).toContain('src/ai/mcp/shim.ts');
    expect(config).toContain('dist/aiMcpShim.js');
    expect(scripts.build).toContain('bundle:ai-mcp-shim');
  });
});
