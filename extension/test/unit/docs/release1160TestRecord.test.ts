import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// The 1.16.0 real-server test record, as the documentation states it. Its facts come from
// three places, and only these three:
//   - the run record, a comment on the release pull request dated 2026-12-27:
//     https://github.com/SureForgeTech/sureforge-fm-data-api/pull/878#issuecomment-8122570977
//   - the v1.16.0 release, whose SHA256SUMS.txt lists the same hash:
//     https://github.com/SureForgeTech/sureforge-fm-data-api/releases/tag/v1.16.0
//   - the tag's CI run, which the record links:
//     https://github.com/SureForgeTech/sureforge-fm-data-api/actions/runs/52122418008
// The documentation states these as facts, so a changed figure, hash or link has to fail a
// check here instead of reading as truth. Changing one means checking the source above.
const RECORD_COMMENT_ID = '8122570977';
const RECORD_URL = `https://github.com/SureForgeTech/sureforge-fm-data-api/pull/878#issuecomment-${RECORD_COMMENT_ID}`;
const RELEASE_SHA256 = '375dce3f4bed554184f41e0c46b6a8d525b371a94accc6d299d140319e778125';
const RELEASE_COMMIT = 'a3b7ec5';
const TAG_RUN_ID = '52122418008';

const readRoot = (file: string) => readFileSync(resolve(__dirname, '../../../..', file), 'utf8');

const compatibility = readRoot('extension/docs/COMPATIBILITY.md');
const rootReadme = readRoot('README.md');
const marketplaceReadme = readRoot('extension/README.md');
const rootChangelog = readRoot('CHANGELOG.md');

function sectionOf(text: string, heading: string): string {
  const start = text.indexOf(heading);
  if (start < 0) throw new Error(`Missing heading: ${heading}`);
  const rest = text.slice(start + heading.length);
  const end = rest.indexOf('\n## ');
  return end < 0 ? rest : rest.slice(0, end);
}

function linesWith(text: string, needle: string): string[] {
  return text.split('\n').filter((line) => line.includes(needle));
}

// The sentences that talk about 1.16.0, so a later sentence about another release stays out
// of the way: the extension README also says that 1.15.0 published a template.
function sentencesAbout(text: string, needle: string): string[] {
  return text
    .split('\n')
    .flatMap((line) => line.split(/(?<=\.)\s+/))
    .filter((sentence) => sentence.includes(needle));
}

const section = sectionOf(compatibility, '## Release 1.16.0 validation');

describe('the 1.16.0 real-server test record', () => {
  it('states the figures the run record gives, with the record and the release', () => {
    expect(section).toContain(RECORD_URL);
    expect(section).toContain('27 of 27 client checks');
    expect(section).toContain('14 of 14 publishing steps');
    expect(section).toMatch(/\b39\b/);
    expect(section).toContain('leak scan was clean');
    expect(section).toContain(RELEASE_SHA256);
    expect(section).toContain(RELEASE_COMMIT);
    expect(section).toContain(`actions/runs/${TAG_RUN_ID}`);
  });

  it('does not name a check command, or the client checks the record does not name', () => {
    expect(section).not.toMatch(/real:check|npm run real/);
    for (const check of ['signing in', 'layouts', 'scripts', 'paged reads', 'session renewal']) {
      expect(section).not.toContain(check);
    }
  });

  it('does not say that the build tested on the server was the published package', () => {
    expect(section).not.toMatch(/package in that run/i);
    expect(section).not.toMatch(/published 1\.16\.0 package (was|is)/i);
    expect(section).not.toMatch(/as published/i);
    expect(section).toMatch(/does not say which build was tested/i);
    for (const readme of [rootReadme, marketplaceReadme]) {
      for (const sentence of sentencesAbout(readme, '1.16.0')) {
        expect(sentence).not.toMatch(/published/i);
      }
    }
  });

  it('keeps the record link in the compatibility page, and the changelog says where it is', () => {
    expect(rootReadme).not.toContain('issuecomment');
    expect(marketplaceReadme).not.toContain('issuecomment');
    expect(rootReadme).toContain('extension/docs/COMPATIBILITY.md#release-1160-validation');
    expect(marketplaceReadme).toContain('extension/docs/COMPATIBILITY.md');
    const entries = linesWith(rootChangelog, '1.16.0').filter((line) =>
      line.includes('real FileMaker Server')
    );
    expect(entries).toHaveLength(1);
    expect(entries[0] ?? '').toContain('compatibility page links the run record');
    expect(entries[0] ?? '').not.toContain('with a link to the run record');
  });
});
