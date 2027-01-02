import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

const readRoot = (file: string) => readFileSync(resolve(__dirname, '../../..', file), 'utf8');
const readExtension = (file: string) => readFileSync(resolve(__dirname, '../..', file), 'utf8');

const notes = (text: string): string => {
  const heading = /\n## 1\.17\.0[^\n]*\n/.exec(text);
  if (!heading) return '';
  return text.slice(heading.index + heading[0].length).split('\n## ')[0] ?? '';
};
const extensionNotes = (): string => notes(readExtension('CHANGELOG.md'));
const rootRelease = (): string => notes(readRoot('CHANGELOG.md'));
const section = (release: string, label: string): string =>
  release.split('\n### ' + label + '\n')[1]?.split('\n### ')[0] ?? '';

describe('the 1.17.0 release notes', () => {
  it('leads with the main features and puts the smaller items after them', () => {
    const bullets = extensionNotes()
      .split('\n')
      .filter((line) => line.startsWith('- '));
    const index = (prefix: string) => bullets.findIndex((line) => line.startsWith(prefix));
    const feature = index('- **Customers can sign in to see their own records.**');
    const smaller = index(
      '- **A dashboard total that is too large to be a number is reported as unavailable.**'
    );
    expect(feature).toBeGreaterThanOrEqual(0);
    expect(smaller).toBeGreaterThanOrEqual(0);
    expect(feature).toBeLessThan(smaller);
  });

  it('has no blank line inside the notes', () => {
    const all = extensionNotes().split('\n');
    const first = all.findIndex((line) => line.startsWith('- '));
    const bullets = all.slice(first);
    expect(first).toBeGreaterThan(0);
    expect(bullets.join('\n')).not.toMatch(/\n\n/);
  });

  it('does not point at an issue number', () => {
    expect(readExtension('CHANGELOG.md')).not.toContain('Part of #809');
    expect(readRoot('CHANGELOG.md')).not.toContain('Part of #809');
  });

  it('describes a disconnect only once', () => {
    const extensionBullets = extensionNotes()
      .split('\n')
      .filter((line) => line.startsWith('- '));
    expect(
      extensionBullets.filter((line) => line.includes('no longer signs the connection back in'))
    ).toHaveLength(1);
    expect(rootRelease()).not.toContain('the session on the server is closed');
  });

  it('states the sign-in behaviour as a property of the feature that ships it', () => {
    const body = extensionNotes();
    expect(body).not.toContain('A sign-in code that was never stored is never handed out');
    expect(body).toContain('asks for more codes than the hour allows');
    expect(body).not.toContain('instead of picking one of the two accounts');
    expect(body).not.toContain('instead of asking for a new mail');
    expect(section(rootRelease(), '[FIX]')).not.toContain('hourly limit for its address');
    expect(section(rootRelease(), '[FEATURE]')).toContain(
      'asks for more codes than the hour allows'
    );
  });

  it('says that staff sign-in by code needs the ZIP deployment', () => {
    expect(readExtension('UPGRADE.md')).toContain('Staff sign-in by code needs the ZIP deployment');
    expect(readExtension('docs/PUBLISHING.md')).toContain(
      'Staff sign-in by code. The code is sent by mail'
    );
    expect(readExtension('docs/USER_GUIDE.md')).toContain('this needs the ZIP deployment as well');
  });
});
