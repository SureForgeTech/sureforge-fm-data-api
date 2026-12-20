import axios, { AxiosError, AxiosHeaders, type AxiosAdapter } from 'axios';
import { describe, expect, it, vi } from 'vitest';
import { ClarisIdAdapter } from '../../src/services/clarisIdAdapter';
import type { ConnectionProfile } from '../../src/types/fm';

const profile: ConnectionProfile = {
  id: 'synthetic',
  name: 'Demo',
  serverUrl: 'https://demo.account.filemaker-cloud.com',
  database: 'Demo & Events',
  authMode: 'direct'
};
const fmid = 'synthetic.claris.token';
const token = '823 synthetic-session';

function fixture(sessionStatus = 200, sessionToken: string | null = token, code = '0') {
  let readStatus = 200;
  let logoutStatus = 200;
  let logoutCode = '0';
  const requests = vi.fn<AxiosAdapter>(async (config) => {
    const signIn = config.method === 'post';
    const record = config.url?.includes('/records/');
    const response = {
      config,
      status: signIn ? sessionStatus : config.method === 'get' ? readStatus : logoutStatus,
      statusText: '',
      headers: new AxiosHeaders(
        signIn && sessionToken !== null
          ? {
              'X-FM-Data-Access-Token': sessionToken
            }
          : {}
      ),
      data: {
        response:
          config.method !== 'get'
            ? {}
            : record
              ? { data: [{ recordId: '11', fieldData: { Name: 'Synthetic Registration' } }] }
              : { layouts: [{ name: 'Event / Intake' }] },
        messages: [
          {
            code: signIn ? code : config.method === 'delete' ? logoutCode : '0',
            message: signIn ? fmid : token
          }
        ]
      }
    };
    if (response.status >= 300) throw new AxiosError(fmid, undefined, config, undefined, response);
    return response;
  });
  const options = { enabled: true, httpClient: axios.create({ adapter: requests }) };
  return {
    requests,
    options,
    client: new ClarisIdAdapter(profile, options),
    rejectReads: () => {
      readStatus = 401;
    },
    rejectLogout: (status: number, code: string) => {
      logoutStatus = status;
      logoutCode = code;
    }
  };
}

describe('Claris ID validation adapter', () => {
  it('exchanges the ID token, reads using the separate database token, then signs out', async () => {
    const { client, requests } = fixture();
    await client.signIn(fmid);
    expect(await client.listLayouts()).toEqual(['Event / Intake']);
    expect(await client.getRecord('Event / Intake', '11')).toMatchObject({
      recordId: '11',
      fieldData: { Name: 'Synthetic Registration' }
    });
    await client.signOut();
    await expect(client.listLayouts()).rejects.toThrow('Sign in again');
    const base = `${profile.serverUrl}/fmi/data/vLatest/databases/Demo%20%26%20Events`;
    expect(
      requests.mock.calls.map(([request]) => [
        request.method,
        request.url,
        request.headers.get('Authorization'),
        request.maxRedirects
      ])
    ).toEqual([
      ['post', `${base}/sessions`, `FMID ${fmid}`, 0],
      ['get', `${base}/layouts`, `Bearer ${token}`, 0],
      ['get', `${base}/layouts/Event%20%2F%20Intake/records/11`, `Bearer ${token}`, 0],
      ['delete', `${base}/sessions/823%20synthetic-session`, `Bearer ${token}`, 0]
    ]);
    expect(requests.mock.calls[0]?.[0].data).toBe('{}');
  });

  it('does not use tokens or cached layouts from another profile with the same identifier', async () => {
    const { client, options, requests } = fixture();
    const other = new ClarisIdAdapter(
      {
        ...profile,
        serverUrl: 'https://other.account.filemaker-cloud.com'
      },
      options
    );
    await client.signIn(fmid);
    await client.listLayouts();
    await expect(other.listLayouts()).rejects.toThrow('Sign in again');
    await other.signIn('different.claris.token');
    expect(requests.mock.calls[2]?.[0].url).toContain('https://other.account.filemaker-cloud.com/');
    expect(requests.mock.calls[2]?.[0].headers.get('Authorization')).toBe(
      'FMID different.claris.token'
    );
  });

  it.each([
    [500, '0'],
    [200, '952']
  ])('reports unconfirmed logout and clears local access (%s, %s)', async (status, code) => {
    const { client, requests, rejectLogout } = fixture();
    await client.signIn(fmid);
    await client.listLayouts();
    rejectLogout(status, code);
    const failure = await client.signOut().catch((error: unknown) => error);
    expect(failure).toMatchObject({ message: 'FileMaker logout was not confirmed.' });
    expect(JSON.stringify(failure) + String(failure)).not.toContain(fmid);
    expect(JSON.stringify(failure) + String(failure)).not.toContain(token);
    await expect(client.listLayouts()).rejects.toThrow('Sign in again');
    expect(requests.mock.calls.map(([request]) => request.method)).toEqual([
      'post',
      'get',
      'delete'
    ]);
  });

  it('requires a fresh explicit sign-in when the server rejects the database token', async () => {
    const { client, requests, rejectReads } = fixture();
    await client.signIn(fmid);
    await client.listLayouts();
    rejectReads();
    await expect(client.getRecord('Event / Intake', '11')).rejects.toThrow('Sign in again');
    await expect(client.listLayouts()).rejects.toThrow('Sign in again');
    expect(requests.mock.calls.map(([request]) => request.method)).toEqual(['post', 'get', 'get']);
  });

  it('retires the session on the local deadline even when the layout list is cached', async () => {
    const clock = vi.spyOn(Date, 'now');
    const { client, requests } = fixture();
    try {
      clock.mockReturnValue(1_000);
      await client.signIn(fmid);
      await client.listLayouts();
      clock.mockReturnValue(1_000 + 60 * 60 * 1000);
      await expect(client.listLayouts()).rejects.toThrow('Sign in again');
      expect(requests.mock.calls.map(([request]) => request.method)).toEqual([
        'post',
        'get',
        'delete'
      ]);
    } finally {
      clock.mockRestore();
    }
  });

  it.each([
    [401, token, '0'],
    [302, token, '0'],
    [200, null, '0'],
    [200, fmid, '0'],
    [200, 'synthetic💥invalid', '0'],
    [200, token, '952']
  ])('sanitizes rejected or malformed logins (%s, %s, %s)', async (status, header, code) => {
    const { client, requests } = fixture(status, header, code);
    const failure = await client.signIn(fmid).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(Error);
    expect(JSON.stringify(failure) + String(failure)).not.toContain(fmid);
    expect(JSON.stringify(failure) + String(failure)).not.toContain(token);
    await expect(client.listLayouts()).rejects.toThrow('Sign in again');
    expect(requests).toHaveBeenCalledTimes(1);
  });

  it('needs opt-in and rejects unsafe destinations or malformed credentials before transport', async () => {
    const { options, client, requests } = fixture();
    expect(() => new ClarisIdAdapter(profile)).toThrow('disabled');
    for (const serverUrl of [
      'http://demo.filemaker-cloud.com',
      'https://demo.filemaker-cloud.com.example.invalid',
      'https://demo.filemaker-cloud.com/other',
      'https://user:pass@demo.filemaker-cloud.com'
    ]) {
      expect(() => new ClarisIdAdapter({ ...profile, serverUrl }, options)).toThrow(
        'HTTPS profile'
      );
    }
    await expect(client.signIn(`${fmid}\n`)).rejects.toThrow('valid Claris ID token');
    expect(requests).not.toHaveBeenCalled();
  });
});
