import { existsSync, readFileSync, statSync } from 'fs';
import { join, resolve } from 'path';

import { eventRegistrationExample } from '@fmweb/shared';
import { describe, expect, it } from 'vitest';

import { deployEnvExample, deployGuide } from '../../src/commands/fmWebProject';

const repoRoot = resolve(__dirname, '../../..');
const docs = resolve(__dirname, '../../docs');
const read = (name: string) => readFileSync(join(docs, name), 'utf8');

// A repository link points at a file on the default branch: the path after the branch name is
// the path in this repository.
const repositoryLink = /^https:\/\/github\.com\/[^/]+\/[^/]+\/blob\/[^/]+\/(.+)$/;

// The targets of the markdown links in a text, and nothing else: the file name written as
// plain prose is not a link.
const linkTargets = (markdown: string): string[] =>
  [...markdown.matchAll(/\[[^\]]*\]\(([^)\s]+)\)/g)].map((match) => match[1]!);

const portalSecurityLink = (markdown: string): string | undefined =>
  linkTargets(markdown).find((target) => target.split('/').pop() === 'PORTAL_SECURITY.md');

// Where the link points on disk: a relative link is read beside the document that carries it,
// a repository link is read in this repository.
const linkedFile = (target: string): string | undefined => {
  const repository = target.match(repositoryLink);
  if (repository) return resolve(repoRoot, repository[1]!);
  if (/^[a-z][a-z0-9+.-]*:/i.test(target)) return undefined;
  return resolve(docs, target);
};

const isFile = (path: string | undefined): boolean =>
  path !== undefined && existsSync(path) && statSync(path).isFile();

describe('the portal security reference', () => {
  it('names every setting the environment contract writes', () => {
    const names = [...deployEnvExample().matchAll(/^(FMWEB_[A-Z_]+)=/gm)].map((match) => match[1]!);
    expect(names.length).toBeGreaterThan(0);
    const page = read('PORTAL_SECURITY.md');
    // A row of the settings table, not a mention in the prose: a name that only survives in a
    // sentence is not a setting the operator can find, and a row outside the table is not one
    // either. The table is the run of lines that open with a pipe - a markdown table ends at
    // the first line that is not one of its rows - so a setting line parked below the table,
    // separated from it by a blank line, is not a row of the table and is not counted as one.
    const section =
      (page.split('## Every setting the host supplies')[1] ?? '').split(/\n## /)[0] ?? '';
    const lines = section.split('\n');
    const start = lines.findIndex((line) => /^\s*\|/.test(line));
    const table: string[] = [];
    for (const line of lines.slice(Math.max(start, 0))) {
      if (!/^\s*\|/.test(line)) break;
      table.push(line);
    }
    expect(table.length, 'the settings table was not found on the page').toBeGreaterThan(1);
    const rows = new Set(
      [...table.join('\n').matchAll(/^\|\s*`(FMWEB_[A-Z_]+)`\s*\|/gm)].map((match) => match[1]!)
    );
    const missing = names.filter((name) => !rows.has(name));
    expect(missing).toEqual([]);
  });

  it('is linked from the two portal guides by a link that reaches the page', () => {
    for (const guide of ['WEB_PORTAL_PATH.md', 'FM_WEB.md']) {
      const target = portalSecurityLink(read(guide));
      expect(target, guide + ' must carry a markdown link to PORTAL_SECURITY.md').toBeDefined();
      expect(
        isFile(linkedFile(target!)),
        guide + ' links to ' + target + ', which is not a file in this repository'
      ).toBe(true);
    }
  });

  it('is linked from the deployment guide the bundle carries, to the page that exists', () => {
    const guide = deployGuide('event-registration', [
      { definition: eventRegistrationExample().definition, layoutName: ' Registrations ' }
    ]);
    const target = portalSecurityLink(guide);
    expect(target, 'DEPLOY.md must carry a markdown link to PORTAL_SECURITY.md').toBeDefined();
    expect(
      isFile(linkedFile(target!)),
      'DEPLOY.md links to ' + target + ', which is not a file in this repository'
    ).toBe(true);
  });
});
