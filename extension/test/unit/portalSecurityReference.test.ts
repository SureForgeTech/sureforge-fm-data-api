import { readFileSync } from 'fs';
import { join, resolve } from 'path';

import { eventRegistrationExample } from '@fmweb/shared';
import { describe, expect, it } from 'vitest';

import { deployEnvExample, deployGuide } from '../../src/commands/fmWebProject';

const docs = resolve(__dirname, '../../docs');
const read = (name: string) => readFileSync(join(docs, name), 'utf8');

describe('the portal security reference', () => {
  it('names every setting the environment contract writes', () => {
    const names = [...deployEnvExample().matchAll(/^(FMWEB_[A-Z_]+)=/gm)].map((match) => match[1]!);
    expect(names.length).toBeGreaterThan(0);
    const page = read('PORTAL_SECURITY.md');
    const missing = names.filter((name) => !page.includes(name));
    expect(missing).toEqual([]);
  });

  it('is linked from the two portal guides', () => {
    expect(read('WEB_PORTAL_PATH.md')).toContain('PORTAL_SECURITY.md');
    expect(read('FM_WEB.md')).toContain('PORTAL_SECURITY.md');
  });

  it('is linked from the deployment guide the bundle carries', () => {
    const guide = deployGuide('event-registration', [
      { definition: eventRegistrationExample().definition, layoutName: ' Registrations ' }
    ]);
    expect(guide).toContain('PORTAL_SECURITY.md');
  });
});
