import { describe, expect, it } from 'vitest';

import {
  isLoopbackUrl,
  isUnencryptedRemoteUrl,
  parseFindJson,
  parseOptionalPositiveInteger,
  parseSortJson,
  validateAccountName,
  validateDatabaseName,
  validateObjectArray,
  validateServerUrl
} from '../../src/utils/jsonValidate';

describe('jsonValidate', () => {
  it('parses valid find/sort arrays', () => {
    const find = parseFindJson('[{"Name":"Ada"}]');
    const sort = parseSortJson('[{"fieldName":"Name","sortOrder":"ascend"}]');

    expect(find.ok).toBe(true);
    expect(sort.ok).toBe(true);
    expect(find.value).toEqual([{ Name: 'Ada' }]);
  });

  it('rejects invalid JSON and non-array payloads', () => {
    const invalidJson = parseFindJson('{');
    const invalidType = validateObjectArray({ Name: 'Ada' }, 'Find JSON');
    const invalidItems = validateObjectArray([1, 2], 'Find JSON');

    expect(invalidJson.ok).toBe(false);
    expect(invalidType.ok).toBe(false);
    expect(invalidItems.ok).toBe(false);
  });

  it('parses optional positive integers', () => {
    expect(parseOptionalPositiveInteger(undefined, 'Limit')).toBeUndefined();
    expect(parseOptionalPositiveInteger('', 'Limit')).toBeUndefined();
    expect(parseOptionalPositiveInteger('10', 'Limit')).toBe(10);
    expect(() => parseOptionalPositiveInteger('-1', 'Limit')).toThrow();
  });
});

describe('validateDatabaseName', () => {
  it.each(['', ' ', '   ', '\t \r\n'])('rejects a blank database name %j', (name) => {
    expect(validateDatabaseName(name)).toEqual({ ok: false, error: 'Database name is required.' });
  });

  it('trims surrounding whitespace and preserves spaces within a database name', () => {
    expect(validateDatabaseName(' Sales Archive ')).toEqual({ ok: true, value: 'Sales Archive' });
  });

  it.each(['\u0000', '\u0001', '\t', '\n', '\r', '\u001f'])(
    'rejects an embedded control character %j',
    (control) => {
      expect(validateDatabaseName(`Sales${control}Archive`)).toEqual({
        ok: false,
        error: 'Database name contains invalid control characters.'
      });
    }
  );
});

describe('validateAccountName', () => {
  it('accepts a plain account name and trims surrounding whitespace', () => {
    expect(validateAccountName(' api_user ')).toEqual({ ok: true, value: 'api_user' });
  });

  it('allows an empty account name, so the profile can still be saved', () => {
    expect(validateAccountName('')).toEqual({ ok: true, value: '' });
  });

  it('rejects a colon, which would separate the name from the password when signing in', () => {
    expect(validateAccountName('api:user')).toEqual({
      ok: false,
      error:
        'Username must not contain a colon. A colon separates the username from the password when the extension signs in.'
    });
  });

  it('leaves every other name alone, so nothing that used to save stops saving', () => {
    expect(validateAccountName('a'.repeat(300))).toEqual({ ok: true, value: 'a'.repeat(300) });
    expect(validateAccountName('api\u0000user')).toEqual({ ok: true, value: 'api\u0000user' });
  });
});

describe('validateServerUrl', () => {
  it('accepts http and https addresses and trims trailing slashes', () => {
    expect(validateServerUrl('https://fm.example.com/')).toEqual({
      ok: true,
      value: 'https://fm.example.com'
    });
    expect(validateServerUrl('http://127.0.0.1:18080').ok).toBe(true);
  });

  it.each([
    ['fm.example.com:8443', 'https://fm.example.com:8443'],
    ['[::1]:8443', 'https://[::1]:8443'],
    ['http://fm.example.com', 'http://fm.example.com']
  ])('fills in HTTPS for a bare host without changing explicit HTTP (%s)', (typed, url) => {
    expect(validateServerUrl(typed, undefined, { defaultHttps: true })).toEqual({
      ok: true,
      value: url
    });
  });

  it.each(['not a URL', 'ftp://fm.example.com'])(
    'shows an example when the server address is invalid (%s)',
    (typed) => {
      expect(validateServerUrl(typed, undefined, { defaultHttps: true }).error).toBe(
        'Server URL must be a full address such as https://fm.example.com.'
      );
    }
  );

  it('rejects a username or password in the address', () => {
    const result = validateServerUrl('https://admin:Hunter2@fm.example.com');
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/must not contain a username or password/);
    expect(validateServerUrl('https://admin@fm.example.com').ok).toBe(false);
  });

  it.each(['?tenant=other', '#other', '?tenant=other#other'])(
    'rejects query strings and fragments: %s',
    (suffix) => {
      for (const label of ['Server URL', 'Proxy endpoint']) {
        expect(validateServerUrl(`https://fm.example.com/tenant${suffix}`, label)).toEqual({
          ok: false,
          error: `${label} must not contain a query string or fragment.`
        });
      }
    }
  );

  it('uses the given label in messages', () => {
    expect(validateServerUrl('', 'Proxy endpoint').error).toBe('Proxy endpoint is required.');
    expect(validateServerUrl('ftp://x', 'Proxy endpoint').error).toMatch(
      /^Proxy endpoint must start with/
    );
  });

  it('tells loopback from remote cleartext addresses', () => {
    expect(isLoopbackUrl('http://localhost:8080')).toBe(true);
    expect(isLoopbackUrl('http://127.0.0.1')).toBe(true);
    expect(isLoopbackUrl('http://[::1]:9')).toBe(true);
    expect(isLoopbackUrl('http://localhost.evil.com')).toBe(false);
    expect(isUnencryptedRemoteUrl('http://fm.example.com')).toBe(true);
    expect(isUnencryptedRemoteUrl('https://fm.example.com')).toBe(false);
    expect(isUnencryptedRemoteUrl('http://127.0.0.1:18080')).toBe(false);
  });
});

it.each(['Limit', 'Offset'])('rejects zero %s before calling FileMaker', (label) => {
  expect(() => parseOptionalPositiveInteger('0', label)).toThrow(
    `${label} must be an integer and must be at least 1.`
  );
  expect(parseOptionalPositiveInteger('1', label)).toBe(1);
});

describe('connection wizard quick wins (#839, #840)', () => {
  it('strips a trailing .fmp12 (any case) from a hosted database name and refuses empty remainders', () => {
    expect(validateDatabaseName('Contacts.fmp12')).toEqual({ ok: true, value: 'Contacts' });
    expect(validateDatabaseName('contacts.FMP12')).toEqual({ ok: true, value: 'contacts' });
    expect(validateDatabaseName('  Sales Archive.fmp12  ')).toEqual({
      ok: true,
      value: 'Sales Archive'
    });
    expect(validateDatabaseName('Contacts')).toEqual({ ok: true, value: 'Contacts' });
    expect(validateDatabaseName('Contacts.fmp12.backup')).toEqual({
      ok: true,
      value: 'Contacts.fmp12.backup'
    });
    expect(validateDatabaseName('.fmp12').ok).toBe(false);
    expect(validateDatabaseName('   .FMP12 ').ok).toBe(false);
  });

  it('refuses paths and fmnet: addresses as database names', () => {
    for (const bad of [
      'fmnet:/host/Contacts',
      'fmnet:Contacts',
      '/Volumes/Contacts.fmp12',
      'C:\\Files\\Contacts.fmp12',
      'folder/Contacts'
    ]) {
      const result = validateDatabaseName(bad);
      expect(result.ok, bad).toBe(false);
      expect(result.error, bad).toMatch(/hosted file name|path|fmnet/i);
    }
  });

  it('rejects FileMaker client port 5003 before any sign-in while allowing default HTTPS and port 443', () => {
    const expected =
      'Port 5003 is the FileMaker client port. The Data API uses HTTPS, usually https://your-server with no port, or the HTTPS port your administrator published.';
    for (const typed of [
      'https://fm.example.com:5003',
      'http://fm.example.com:5003',
      'fm.example.com:5003',
      'fm.example.com:5003/fmi/data/vLatest'
    ]) {
      const result = validateServerUrl(typed, undefined, { defaultHttps: true });
      expect(result.ok, typed).toBe(false);
      expect(result.error, typed).toBe(expected);
    }
    expect(validateServerUrl('https://fm.example.com', undefined, { defaultHttps: true }).ok).toBe(
      true
    );
    expect(
      validateServerUrl('https://fm.example.com:443', undefined, { defaultHttps: true }).ok
    ).toBe(true);
    expect(
      validateServerUrl('https://fm.example.com:8443', undefined, { defaultHttps: true }).ok
    ).toBe(true);
    expect(validateServerUrl('http://127.0.0.1:18080', undefined, { defaultHttps: true }).ok).toBe(
      true
    );
  });
});
