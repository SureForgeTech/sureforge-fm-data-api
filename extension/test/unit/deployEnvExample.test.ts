import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { deployEnvExample } from '../../src/commands/fmWebProject';

describe('the environment example of a published portal', () => {
  it('names every setting the security page names', () => {
    // The security page says every setting it names is in the bundle's .env.example. That
    // claim has to be true, so the page and the example are checked against each other:
    // a setting that is added to the page and forgotten here would leave the operator with
    // a name they cannot find in the bundle.
    const page = readFileSync(path.join(__dirname, '../../docs/PORTAL_SECURITY.md'), 'utf8');
    const example = deployEnvExample();
    const named = [
      ...new Set([...page.matchAll(/``(FMWEB_[A-Z0-9_]+)``/g)].map((match) => match[1]!))
    ];
    expect(named.length).toBeGreaterThan(10);
    expect(named.filter((name) => !example.includes(name + '='))).toEqual([]);
  });

  it('names the settings of sign-in by a one-time code', () => {
    const example = deployEnvExample();
    expect(example).toContain('FMWEB_STAFF_EMAILS=');
    expect(example).toContain('FMWEB_STAFF_EMAIL_SIGNIN=');
  });
});
