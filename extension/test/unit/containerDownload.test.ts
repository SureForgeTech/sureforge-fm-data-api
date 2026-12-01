import { describe, expect, it, vi } from 'vitest';

import { FMClient } from '../../src/services/fmClient';
import { containerFileNameFromUrl, resolveContainerDownloadUrl } from '../../src/services/fmClient/containers';
import { SecretStore } from '../../src/services/secretStore';
import type { ConnectionProfile } from '../../src/types/fm';
import { InMemorySecretStorage } from './mocks';

const LINK = '/Streaming_SSL/MainDB/upload-1-photo.png?RCType=EmbeddedRCFileProcessor';

const profile = {
  id: 'p1',
  name: 'Mock',
  database: 'Quality',
  serverUrl: 'https://fm.example',
  authMode: 'direct'
} as ConnectionProfile;

async function harness() {
  const secrets = new SecretStore(new InMemorySecretStorage() as never);
  await secrets.setSessionToken('p1', 'tok-abc');
  const http = { request: vi.fn() };
  const client = new FMClient(
    secrets,
    { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    3000,
    http as never
  );
  return { client, http };
}

describe('saving a container file', () => {
  it('downloads the bytes with the session cookie', async () => {
    const { client, http } = await harness();
    http.request.mockResolvedValue({
      status: 200,
      headers: { 'content-type': 'image/png' },
      data: Buffer.from('pixels')
    });

    const download = await client.downloadContainer(profile, LINK);

    expect(download.content.toString()).toBe('pixels');
    expect(download.contentType).toBe('image/png');
    expect(download.fileName).toBe('upload-1-photo.png');
    // The streaming route is not a Data API call: it authenticates with the cookie the
    // sign-in established, and the link's own query travels as it is.
    expect(http.request).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'GET',
        url: `https://fm.example${LINK}`,
        headers: { Cookie: 'X-FM-Data-Access-Token=tok-abc' },
        responseType: 'arraybuffer',
        // The streaming route never redirects: following one could save a sign-in page as the
        // file or hand the cookie elsewhere.
        maxRedirects: 0
      })
    );
  });

  it('refuses a redirect rather than following it', async () => {
    const { client, http } = await harness();
    http.request.mockRejectedValue(
      Object.assign(new Error('Request failed with status code 302'), {
        response: { status: 302 }
      })
    );

    await expect(client.downloadContainer(profile, LINK)).rejects.toMatchObject({
      code: 'CONTAINER_LINK_EXPIRED'
    });
  });

  it('stops a file larger than the saving budget', async () => {
    const { client, http } = await harness();
    http.request.mockRejectedValue(new Error('maxContentLength size of 67108864 exceeded'));

    await expect(client.downloadContainer(profile, LINK)).rejects.toMatchObject({
      code: 'CONTAINER_DOWNLOAD_TOO_LARGE'
    });
    const message = await client.downloadContainer(profile, LINK).catch((error: Error) => error.message);
    expect(message).toMatch(/larger than the saving budget/);
  });

  it('takes the file name from the link', () => {
    expect(containerFileNameFromUrl(LINK)).toBe('upload-1-photo.png');
    expect(containerFileNameFromUrl('/Streaming_SSL/MainDB/my%20report.pdf')).toBe('my report.pdf');
    // A name cannot hide a file or carry a path.
    expect(containerFileNameFromUrl('/Streaming_SSL/MainDB/../..')).toBe('container-file');
    expect(containerFileNameFromUrl('/Streaming_SSL/MainDB/.hidden')).toBe('_hidden');
  });

  it('accepts a file name with inner dots', () => {
    // a..b.pdf is a name, not a parent segment: a file the extension uploaded must be
    // saveable back. Real traversal is stopped by URL normalisation and the route check.
    expect(
      resolveContainerDownloadUrl('https://fm.example', '/Streaming_SSL/MainDB/a..b.pdf').href
    ).toBe('https://fm.example/Streaming_SSL/MainDB/a..b.pdf');
  });

  it('refuses a link that downgrades the server protocol', async () => {
    const { client, http } = await harness();

    await expect(
      client.downloadContainer(profile, 'http://fm.example/Streaming_SSL/MainDB/x.png')
    ).rejects.toMatchObject({ code: 'CONTAINER_LINK_NOT_DOWNLOADABLE' });
    expect(http.request).not.toHaveBeenCalled();
  });

  it.each([
    ['an empty value', ''],
    ['a link outside the streaming route', '/fmi/data/vLatest/databases/Quality/sessions'],
    ['a link to another server', 'https://evil.example/Streaming_SSL/MainDB/x.png'],
    ['a parent segment (normalised away and off-route)', '/Streaming_SSL/MainDB/../../etc/passwd'],
    ['a backslash', '/Streaming_SSL/MainDB\\x'],
    ['credentials in the link', 'https://user:pass@fm.example/Streaming_SSL/MainDB/x.png'],
    ['a non-http scheme', 'javascript:alert(1)']
  ])('refuses %s before any request', async (_label, value) => {
    const { client, http } = await harness();

    await expect(client.downloadContainer(profile, value)).rejects.toMatchObject({
      name: 'FMClientError',
      code: 'CONTAINER_LINK_NOT_DOWNLOADABLE'
    });
    expect(http.request).not.toHaveBeenCalled();
  });

  it('refuses a proxy connection with its own explanation', async () => {
    const { client, http } = await harness();

    await expect(
      client.downloadContainer({ ...profile, authMode: 'proxy' } as ConnectionProfile, LINK)
    ).rejects.toMatchObject({ code: 'CONTAINER_DOWNLOAD_PROXY' });
    expect(http.request).not.toHaveBeenCalled();
  });

  it.each([401, 404])(
    'reports a link that is no longer valid (HTTP %s) as one to re-read',
    async (status) => {
      const { client, http } = await harness();
      http.request.mockRejectedValue(
        Object.assign(new Error(`Request failed with status code ${status}`), {
          response: { status }
        })
      );

      await expect(client.downloadContainer(profile, LINK)).rejects.toMatchObject({
        name: 'FMClientError',
        code: 'CONTAINER_LINK_EXPIRED'
      });
      const message = await client.downloadContainer(profile, LINK).catch((error: Error) => error.message);
      expect(message).toMatch(/Re-read the record/);
    }
  );

  it('rethrows anything that is not an invalid link', async () => {
    const { client, http } = await harness();
    const failure = Object.assign(new Error('Request failed with status code 500'), {
      response: { status: 500 }
    });
    http.request.mockRejectedValue(failure);

    await expect(client.downloadContainer(profile, LINK)).rejects.toBe(failure);
  });

  it('resolves the link against the profile server and refuses what does not resolve there', () => {
    expect(resolveContainerDownloadUrl('https://fm.example/fmi/data', LINK).href).toBe(
      `https://fm.example${LINK}`
    );
    // An absolute link on the same server is fine; a relative one cannot leave the host.
    expect(
      resolveContainerDownloadUrl('https://fm.example', 'https://fm.example/Streaming_SSL/MainDB/x').host
    ).toBe('fm.example');
  });
});
