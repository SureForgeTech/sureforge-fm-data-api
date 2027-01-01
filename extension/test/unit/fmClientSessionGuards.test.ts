import { describe, expect, it, vi } from 'vitest';

import { FMClient } from '../../src/services/fmClient';
import { SecretStore } from '../../src/services/secretStore';
import type { ConnectionProfile } from '../../src/types/fm';
import { createAxiosResponse, InMemorySecretStorage } from './mocks';

const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };

class FakeAxios {
  public readonly request = vi.fn();
}

function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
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

function sessionEnvelope(token: string) {
  return createAxiosResponse({
    data: { response: { token }, messages: [{ code: '0', message: 'OK' }] }
  });
}

function recordEnvelope() {
  return createAxiosResponse({
    data: {
      response: {
        data: [{ recordId: '1', fieldData: { Name: 'Ada' } }],
        dataInfo: { foundCount: 1, returnedCount: 1 }
      },
      messages: [{ code: '0', message: 'OK' }]
    }
  });
}

const invalidToken401 = {
  isAxiosError: true,
  message: 'Unauthorized',
  response: {
    status: 401,
    data: { messages: [{ code: '952', message: 'Invalid token' }] }
  }
};

describe('FMClient — a disconnect wins over a sign-in that is still running', () => {
  it('does not store the session of a sign-in that was running during the disconnect', async () => {
    const profile = createProfile();
    const secrets = new SecretStore(new InMemorySecretStorage() as never);
    await secrets.setPassword(profile.id, 'test-password');
    const http = new FakeAxios();
    const login = deferred<unknown>();
    http.request.mockImplementation((config) => {
      if (config.method === 'POST') {
        return login.promise;
      }
      return Promise.resolve(createAxiosResponse({ data: {} }));
    });
    const client = new FMClient(secrets, logger, 3000, http as never);

    const signingIn = client.createSession(profile, { userInitiated: true });
    await vi.waitFor(() => expect(http.request).toHaveBeenCalledTimes(1));

    // The user runs "FileMaker: Disconnect" while the sign-in request is still in flight.
    await client.deleteSession(profile);
    expect(await secrets.getSessionToken(profile.id)).toBeUndefined();

    login.resolve(sessionEnvelope('live-token'));

    // The sign-in must not sign the profile back in after the disconnect.
    await expect(signingIn).rejects.toThrow(/Signed out while signing in/);
    expect(await secrets.getSessionToken(profile.id)).toBeUndefined();
  });
});

describe('FMClient — a 401 renewal does not reuse the rejected token', () => {
  it('renews for real when the shared proactive refresh failed and kept the rejected token', async () => {
    const profile = createProfile();
    const secrets = new SecretStore(new InMemorySecretStorage() as never);
    await secrets.setPassword(profile.id, 'test-password');
    await secrets.setSessionToken(profile.id, 'dead-token');

    let clock = 1_000_000;
    let postCalls = 0;
    let getCalls = 0;
    const firstGet = deferred<unknown>();
    const proactiveLogin = deferred<unknown>();

    const http = new FakeAxios();
    http.request.mockImplementation(({ method, headers }) => {
      if (method === 'POST') {
        postCalls += 1;
        if (postCalls === 1) {
          // The proactive refresh's sign-in stays in flight until the test settles it.
          return proactiveLogin.promise;
        }
        return Promise.resolve(sessionEnvelope('live-token'));
      }
      if (method === 'DELETE') {
        return Promise.resolve(createAxiosResponse({ data: {} }));
      }
      const auth = String((headers as Record<string, string>)?.Authorization ?? '');
      getCalls += 1;
      if (getCalls === 1) {
        // The slow request: it took the token before the proactive refresh started and the
        // server answers only after the token has expired.
        return firstGet.promise;
      }
      if (getCalls === 2) {
        // The second request still runs on the rejected token and is answered.
        return Promise.resolve(recordEnvelope());
      }
      // The retry of the slow request: it only succeeds on a token the server accepts.
      if (auth.includes('dead-token')) {
        return Promise.reject(invalidToken401);
      }
      return Promise.resolve(recordEnvelope());
    });

    const client = new FMClient(secrets, logger, 3000, http as never, undefined, undefined, undefined, {
      now: () => clock
    });
    (client as unknown as { sessionTracker: { markIssued: (id: string, at: number) => void } })
      .sessionTracker.markIssued(profile.id, clock);

    // Request A: the token is still fresh, the GET stays in flight on the server side.
    const slowRequest = client.getRecord(profile, 'Contacts', '1');
    const slowOutcome = slowRequest.then(
      () => ({ ok: true as const }),
      (error: unknown) => ({ ok: false as const, error })
    );
    await vi.waitFor(() => expect(http.request).toHaveBeenCalledTimes(1));

    // The stored token ages past the proactive-refresh threshold while request A is in flight.
    clock += 15 * 60 * 1000;

    // Request B: ensureSessionToken starts a proactive refresh and waits for it.
    const proactiveRequest = client.getRecord(profile, 'Contacts', '1');
    await vi.waitFor(() => expect(postCalls).toBe(1));

    // Request A's GET finally answers 401 (the server already expired the token).
    firstGet.reject(invalidToken401);
    // Give request A's 401 handling a turn to coalesce onto the in-flight proactive refresh.
    await new Promise((resolve) => setTimeout(resolve, 25));

    // The proactive refresh's sign-in fails transiently. Its catch keeps the current (dead) token.
    proactiveLogin.reject({ isAxiosError: true, code: 'ECONNRESET', message: 'socket hang up' });

    await expect(proactiveRequest).resolves.toMatchObject({ recordId: '1' });

    // The 401 must not be answered with the token the server just rejected: the request needs a
    // real renewal, which signs in again and retries with the new token.
    const outcome = await slowOutcome;
    expect(outcome.ok).toBe(true);
    expect(postCalls).toBe(2);
    expect(await secrets.getSessionToken(profile.id)).toBe('live-token');
  });
});
