import { describe, expect, it } from 'vitest';

import { parseConnectionProfileTemplate } from '../../src/services/profileTemplate';
import { buildEndpoint } from '../../src/services/fmClient/transport';
import type { ConnectionProfile } from '../../src/types/fm';

const serverUrl = 'https://filemaker.example.test';
const database = 'SalesDB';

function templateWith(
  field: string,
  value: string
): ReturnType<typeof parseConnectionProfileTemplate> {
  return parseConnectionProfileTemplate(JSON.stringify({ serverUrl, database, [field]: value }));
}

describe('profile template request paths', () => {
  it.each([
    ['an absolute address', 'https://evil.example/fmi/data'],
    ['a protocol-relative address', '//evil.example/fmi/data'],
    ['a parent segment', '/fmi/../data'],
    ['a query string', '/fmi/data?redirect='],
    ['a fragment', '/fmi/data#'],
    ['text that is not a path', 'fmi data']
  ])('refuses an apiBasePath that is %s', (_label, value) => {
    const result = templateWith('apiBasePath', value);

    expect(result.template).toBeUndefined();
    expect(result.warning).toContain('invalid apiBasePath');
  });

  it.each([
    ['an absolute address', 'https://evil.example/vLatest'],
    ['a parent segment', 'vLatest/../v1'],
    ['a query string', 'vLatest?x='],
    ['a fragment', 'vLatest#']
  ])('refuses an apiVersionPath that is %s', (_label, value) => {
    const result = templateWith('apiVersionPath', value);

    expect(result.template).toBeUndefined();
    expect(result.warning).toContain('invalid apiVersionPath');
  });

  it('keeps a plain relative path', () => {
    const result = parseConnectionProfileTemplate(
      JSON.stringify({
        serverUrl,
        database,
        apiBasePath: '/fmi/data',
        apiVersionPath: 'vLatest'
      })
    );

    expect(result.warning).toBeUndefined();
    expect(result.template).toMatchObject({
      apiBasePath: '/fmi/data',
      apiVersionPath: 'vLatest'
    });
  });

  it('cannot point the request path away from the Data API', () => {
    const result = templateWith('apiBasePath', 'https://evil.example/fmi/data');
    const profile = {
      id: 'profile-a',
      name: 'Dev',
      authMode: 'direct',
      serverUrl,
      database,
      apiBasePath: result.template?.apiBasePath
    } as ConnectionProfile;

    expect(buildEndpoint(profile, '/layouts')).toBe(
      'https://filemaker.example.test/fmi/data/vLatest/databases/SalesDB/layouts'
    );
  });
});
