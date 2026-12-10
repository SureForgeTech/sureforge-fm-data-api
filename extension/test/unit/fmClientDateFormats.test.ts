import path from 'path';

import { describe, expect, it, vi } from 'vitest';

import { FMClient } from '../../src/services/fmClient';
import { FMClientError } from '../../src/services/errors';
import { SecretStore } from '../../src/services/secretStore';
import { SettingsService } from '../../src/services/settingsService';
import type { ConnectionProfile } from '../../src/types/fm';
import { createAxiosResponse, InMemorySecretStorage } from './mocks';

class FakeAxios {
  public readonly request = vi.fn();
}

function createProfile(): ConnectionProfile {
  return {
    id: 'profile-1',
    name: 'Dev',
    authMode: 'direct',
    serverUrl: 'https://fm.example.com',
    database: 'TestDB',
    username: 'admin',
    apiBasePath: '/fmi/data',
    apiVersionPath: 'vLatest'
  };
}

async function clientWith(
  dateFormats: () => number,
  proxy?: ConstructorParameters<typeof FMClient>[4]
): Promise<{
  client: FMClient;
  http: FakeAxios;
  profile: ConnectionProfile;
  secrets: SecretStore;
}> {
  const secrets = new SecretStore(new InMemorySecretStorage() as never);
  const profile = createProfile();
  await secrets.setSessionToken(profile.id, 'token');
  const http = new FakeAxios();
  http.request.mockResolvedValue(
    createAxiosResponse({
      data: {
        response: {
          recordId: '1',
          modId: '1',
          data: [{ recordId: '1', fieldData: {} }],
          records: []
        },
        messages: [{ code: '0', message: 'OK' }]
      }
    })
  );
  const client = new FMClient(
    secrets,
    { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    1500,
    http as never,
    proxy,
    undefined,
    undefined,
    undefined,
    dateFormats
  );
  return { client, http, profile, secrets };
}

describe('the date formats the developer chose', () => {
  it.each([0, 1, 2])(
    'uses explicit read and edit date orders instead of setting %s',
    async (setting) => {
      const { client, http, profile } = await clientWith(() => setting);
      for (const dateFormats of [0, 1, 2] as const) {
        await client.listRecords(profile, 'Contacts', { dateFormats });
        expect(http.request.mock.calls.at(-1)![0].params).toMatchObject({
          dateformats: dateFormats
        });
        await client.getRecord(profile, 'Contacts', '1', undefined, { dateFormats });
        expect(http.request.mock.calls.at(-1)![0].params).toMatchObject({
          dateformats: dateFormats
        });
        await client.editRecord(profile, 'Contacts', '1', { Joined: '02/29/2024' }, undefined, {
          modId: '3',
          dateFormats
        });
        expect(http.request.mock.calls.at(-1)![0].data).toEqual({
          fieldData: { Joined: '02/29/2024' },
          modId: '3',
          dateformats: dateFormats
        });
      }
    }
  );

  it('uses the proxy US order on reads and edits and refuses unsupported overrides', async () => {
    const getRecord = vi.fn().mockResolvedValue({ recordId: '1', fieldData: {} });
    const editRecord = vi.fn().mockResolvedValue({ recordId: '1' });
    const { client, profile } = await clientWith(() => 2, { getRecord, editRecord } as never);
    const proxyProfile = {
      ...profile,
      authMode: 'proxy' as const,
      proxyEndpoint: 'https://proxy.example/api'
    };
    await client.getRecord(proxyProfile, 'Contacts', '1', undefined, { dateFormats: 0 });
    await client.editRecord(proxyProfile, 'Contacts', '1', { Joined: '02/29/2024' }, undefined, {
      modId: '3',
      dateFormats: 0
    });
    expect(getRecord).toHaveBeenCalledWith(proxyProfile, 'Contacts', '1', undefined);
    expect(editRecord).toHaveBeenCalledWith(
      proxyProfile,
      'Contacts',
      '1',
      { Joined: '02/29/2024' },
      undefined,
      '3'
    );
    for (const dateFormats of [1, 2] as const) {
      await expect(
        client.getRecord(proxyProfile, 'Contacts', '1', undefined, { dateFormats })
      ).rejects.toThrow(FMClientError);
      await expect(
        client.editRecord(proxyProfile, 'Contacts', '1', { Joined: '2024-02-29' }, undefined, {
          dateFormats
        })
      ).rejects.toThrow(FMClientError);
    }
    expect(getRecord).toHaveBeenCalledOnce();
    expect(editRecord).toHaveBeenCalledOnce();
  });

  it.each([0, 1, 2])(
    'uses the caller’s create date order instead of setting %s',
    async (setting) => {
      const { client, http, profile } = await clientWith(() => setting);
      const fieldData = { Created: '2026-03-04' };

      for (const dateFormats of [0, 1, 2] as const) {
        await client.createRecord(profile, 'Contacts', fieldData, undefined, { dateFormats });
        expect(http.request.mock.calls.at(-1)![0].data).toEqual({
          fieldData,
          dateformats: dateFormats
        });
      }
    }
  );

  it.each([0, 1, 2])(
    'preserves the create body for setting %s without a caller override',
    async (setting) => {
      const { client, http, profile } = await clientWith(() => setting);
      const fieldData = { Name: 'Ada' };

      await client.createRecord(profile, 'Contacts', fieldData);

      expect(http.request.mock.calls[0]![0].data).toEqual({
        fieldData,
        ...(setting ? { dateformats: setting } : {})
      });
    }
  );

  it.each([0, 1, 2])(
    'only allows the proxy’s default date order regardless of setting %s',
    async (setting) => {
      const createRecord = vi.fn().mockResolvedValue({ recordId: '1' });
      const { client, http, profile } = await clientWith(() => setting, { createRecord } as never);
      const proxyProfile = {
        ...profile,
        authMode: 'proxy' as const,
        proxyEndpoint: 'https://proxy.example/api'
      };
      const fieldData = { Created: '03/04/2026' };
      const signal = new AbortController().signal;

      await client.createRecord(proxyProfile, 'Contacts', fieldData, { signal });
      await client.createRecord(
        proxyProfile,
        'Contacts',
        fieldData,
        { signal },
        { dateFormats: 0 }
      );
      expect(createRecord).toHaveBeenCalledTimes(2);
      expect(createRecord).toHaveBeenLastCalledWith(proxyProfile, 'Contacts', fieldData, signal);

      for (const dateFormats of [1, 2] as const) {
        await expect(
          client.createRecord(proxyProfile, 'Contacts', fieldData, undefined, { dateFormats })
        ).rejects.toThrow(FMClientError);
      }
      expect(createRecord).toHaveBeenCalledTimes(2);
      expect(http.request).not.toHaveBeenCalled();
    }
  );

  it('sends the option on a find, a list and a record', async () => {
    const { client, http, profile } = await clientWith(() => 2);

    await client.findRecords(profile, 'Contacts', { query: [{ Name: 'Ada' }] });
    await client.listRecords(profile, 'Contacts');
    await client.getRecord(profile, 'Contacts', '1');

    expect(http.request.mock.calls[0]![0].data).toMatchObject({ dateformats: 2 });
    expect(http.request.mock.calls[1]![0].params).toMatchObject({ dateformats: 2 });
    expect(http.request.mock.calls[2]![0].params).toMatchObject({ dateformats: 2 });
  });

  it('sends the option on a create and an edit, so a value read is written back the same way', async () => {
    const { client, http, profile } = await clientWith(() => 2);

    await client.createRecord(profile, 'Contacts', { Name: 'Ada' });
    await client.editRecord(profile, 'Contacts', '1', { Name: 'Ada' });

    expect(http.request.mock.calls[0]![0].data).toMatchObject({ dateformats: 2 });
    expect(http.request.mock.calls[1]![0].data).toMatchObject({ dateformats: 2 });
  });

  it('sends nothing on a create or an edit when the developer leaves the server its own default', async () => {
    const { client, http, profile } = await clientWith(() => 0);

    await client.createRecord(profile, 'Contacts', { Name: 'Ada' });
    await client.editRecord(profile, 'Contacts', '1', { Name: 'Ada' });

    expect(http.request.mock.calls[0]![0].data).not.toHaveProperty('dateformats');
    expect(http.request.mock.calls[1]![0].data).not.toHaveProperty('dateformats');
  });

  it('sends nothing when the developer leaves the server its own default', async () => {
    const { client, http, profile } = await clientWith(() => 0);

    await client.findRecords(profile, 'Contacts', { query: [{ Name: 'Ada' }] });
    await client.listRecords(profile, 'Contacts');
    await client.getRecord(profile, 'Contacts', '1');

    expect(http.request.mock.calls[0]![0].data).not.toHaveProperty('dateformats');
    expect(http.request.mock.calls[1]![0].params ?? {}).not.toHaveProperty('dateformats');
    expect(http.request.mock.calls[2]![0].params ?? {}).not.toHaveProperty('dateformats');
  });

  it('writes a date back the way the server read it', async () => {
    // The mock engine keeps dates in the US order and converts them with the option, so a value
    // read in one format and written back in another would come out as a different day.
    const module = await import(path.resolve(__dirname, '../mock-server/lib/engine.mjs'));
    const engine = module.createEngine();
    const { client, http, profile, secrets } = await clientWith(() => 2);
    // The mock issues a session for the fixture account; the client signs in with it.
    await secrets.setPassword(profile.id, 'testpass1');
    await secrets.deleteSessionToken(profile.id);
    http.request.mockImplementation(async (config) => {
      const url = new URL(config.url);
      const reply = await engine.dispatch({
        method: config.method,
        pathname: url.pathname,
        query: new URLSearchParams(config.params),
        headers: {
          host: 'localhost',
          'content-type': 'application/json',
          authorization: config.headers.Authorization
        },
        body: Buffer.from(JSON.stringify(config.data ?? {}))
      });
      return { ...createAxiosResponse({ data: reply.json }), status: reply.status };
    });

    const sales = { ...profile, database: 'Sales', username: 'tester' };
    const found = await client.findRecords(sales, 'Contacts', {
      query: [{ LastName: '*' }],
      limit: 1
    });
    const record = found.data[0]!;
    const before = record.fieldData['Created'];
    expect(String(before)).toMatch(/^\d{4}-\d{2}-\d{2}$/);

    await client.editRecord(sales, 'Contacts', record.recordId, { Created: before });

    // Read it back through the API: the same day, in the same format.
    const reread = await client.findRecords(sales, 'Contacts', {
      query: [{ LastName: '*' }],
      limit: 1
    });
    expect(reread.data[0]!.fieldData['Created']).toBe(before);
  });

  it('sends the option on the read that runs a script with a record in context', async () => {
    const { client, http, profile } = await clientWith(() => 2);
    http.request.mockResolvedValueOnce(
      createAxiosResponse({
        data: {
          response: { data: [{ recordId: '1', fieldData: {} }], scriptError: '0' },
          messages: [{ code: '0', message: 'OK' }]
        }
      })
    );

    await client.runScript(profile, {
      layout: ' Contacts ',
      scriptName: ' Echo ',
      scriptParam: 'x y',
      recordId: '1'
    });

    expect(http.request.mock.calls.at(-1)![0].params).toMatchObject({ dateformats: 2 });
  });

  it('sends the option on the fallback read that runs a script', async () => {
    const { client, http, profile } = await clientWith(() => 2);
    // The script endpoint is refused, so the client falls back to reading a record with the script
    // attached, and that read has to agree with every other read.
    http.request
      .mockRejectedValueOnce({ isAxiosError: true, response: { status: 405 } })
      .mockResolvedValueOnce(
        createAxiosResponse({
          data: {
            response: { data: [{ recordId: '1', fieldData: {} }], scriptError: '0' },
            messages: [{ code: '0', message: 'OK' }]
          }
        })
      );

    await client.runScript(profile, {
      layout: ' Contacts ',
      scriptName: ' Echo ',
      scriptParam: 'x y'
    });

    expect(http.request.mock.calls.at(-1)![0].method).toBe('GET');
    expect(http.request.mock.calls.at(-1)![0].params).toMatchObject({ dateformats: 2 });
  });

  it('leaves the proxy to decide, because the proxy is what talks to FileMaker', async () => {
    const secrets = new SecretStore(new InMemorySecretStorage() as never);
    const profile = {
      ...createProfile(),
      authMode: 'proxy' as const,
      proxyEndpoint: 'https://proxy.example/api'
    };
    const http = new FakeAxios();
    const proxy = {
      findRecords: vi.fn(async () => ({
        result: { records: [], dataInfo: { foundCount: 0, returnedCount: 0, totalRecordCount: 0 } }
      })),
      getRecord: vi.fn(async () => ({ record: { recordId: '1', fieldData: {} } })),
      createRecord: vi.fn(async () => ({ recordId: '1', modId: '1' })),
      editRecord: vi.fn(async () => ({ recordId: '1', modId: '1' }))
    };
    const client = new FMClient(
      secrets,
      { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      1500,
      http as never,
      proxy as never,
      undefined,
      undefined,
      undefined,
      () => 2
    );

    await client.findRecords(profile, 'Contacts', { query: [{ Name: 'Ada' }] });

    expect(proxy.findRecords).toHaveBeenCalledWith(
      profile,
      'Contacts',
      { query: [{ Name: 'Ada' }] },
      undefined
    );
    expect(http.request).not.toHaveBeenCalled();
  });

  it('reads the developer’s choice, and ignores a value the server would not understand', () => {
    const service = (value: unknown): SettingsService =>
      new SettingsService({
        getConfiguration: () =>
          ({
            get: (key: string, fallback: unknown) => (key === 'dateFormats' ? value : fallback)
          }) as never
      });

    expect(service(0).getDateFormats()).toBe(0);
    expect(service(1).getDateFormats()).toBe(1);
    expect(service(2).getDateFormats()).toBe(2);
    expect(service(3).getDateFormats()).toBe(0);
    expect(service('nonsense').getDateFormats()).toBe(0);
    expect(service(undefined).getDateFormats()).toBe(0);
  });
});
