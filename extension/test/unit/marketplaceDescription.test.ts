import { readFileSync } from 'fs';
import { resolve } from 'path';
import { expect, it } from 'vitest';

const HOOK =
  'Put your FileMaker database online: connect, choose a template and publish a web portal. Also query, edit and export records in VS Code.';

it('carries the Marketplace hook in the description and keeps the Cloud limitation in the README', () => {
  const { description } = JSON.parse(
    readFileSync(resolve(__dirname, '../../package.json'), 'utf8')
  ) as { description: string };
  expect(description).toBe(HOOK);
  expect(description.length).toBeLessThanOrEqual(140);

  const readme = readFileSync(resolve(__dirname, '../../README.md'), 'utf8');
  expect(readme).toContain('FileMaker Cloud sign-in with a Claris ID is not supported yet');

  expect(description).not.toMatch(/Server and FileMaker Cloud/);
});

it('describes the affected settings in plain words', () => {
  const manifest = JSON.parse(readFileSync(resolve(__dirname, '../../package.json'), 'utf8')) as {
    contributes: {
      configuration: Array<{
        properties: Record<
          string,
          { description?: string; markdownDescription?: string; enumDescriptions?: string[] }
        >;
      }>;
    };
  };
  const props = Object.assign(
    {},
    ...manifest.contributes.configuration.map(({ properties }) => properties)
  ) as (typeof manifest.contributes.configuration)[number]['properties'];
  expect(props['filemaker.secrets.fallback']?.enumDescriptions?.[2]).toBe(
    "Don't save passwords or proxy API keys. Connections can't sign in; for testing only."
  );
  expect(props['filemaker.offline.staleCacheWarnHours']?.markdownDescription).toContain(
    'Applies only in offline mode.'
  );
  expect(props['filemaker.performance.mode']?.enumDescriptions?.[1]).toContain(
    'one record per line'
  );
  expect(props['filemaker.schema.cacheTtlSeconds']?.description).toContain(
    'field lists are reused before being read from the server again'
  );
  expect(props['filemaker.fmWeb.bridge.rateLimitBurst']?.description).toContain(
    'accept at once after a pause'
  );
  expect(props['filemaker.fmWeb.bridge.rateLimitPerSecond']?.description).toContain(
    'per second over time'
  );
  expect(props['filemaker.fmWeb.bridge.requestBudget']?.description).toContain(
    'Restart the bridge when you reach the limit.'
  );
});
