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

    const client = new FMClient(
      secrets,
      logger,
      3000,
      http as never,
      undefined,
      undefined,
      undefined,
      {
        now: () => clock
      }
    );
    (
      client as unknown as { sessionTracker: { markIssued: (id: string, at: number) => void } }
    ).sessionTracker.markIssued(profile.id, clock);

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

/**
 * A secret storage whose next read, write or delete can be held open, so a test can slip an
 * action between two steps of the client.
 */
class GatedSecretStorage {
  private readonly values = new Map<string, string>();
  private gate:
    | {
        kind: 'get' | 'store' | 'delete';
        predicate: (key: string) => boolean;
        markHit: () => void;
        wait: Promise<void>;
      }
    | undefined;

  /** Holds the next matching call open until the returned release function is called. */
  public holdNext(
    kind: 'get' | 'store' | 'delete',
    predicate: (key: string) => boolean
  ): { hit: Promise<void>; release: () => void } {
    let markHit!: () => void;
    let release!: () => void;
    const hit = new Promise<void>((resolve) => {
      markHit = resolve;
    });
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.gate = { kind, predicate, markHit, wait };

    return { hit, release };
  }

  public async get(key: string): Promise<string | undefined> {
    await this.pass('get', key);

    return this.values.get(key);
  }

  public async store(key: string, value: string): Promise<void> {
    await this.pass('store', key);
    this.values.set(key, value);
  }

  public async delete(key: string): Promise<void> {
    await this.pass('delete', key);
    this.values.delete(key);
  }

  private async pass(kind: 'get' | 'store' | 'delete', key: string): Promise<void> {
    const gate = this.gate;

    if (!gate || gate.kind !== kind || !gate.predicate(key)) {
      return;
    }

    // Only the next matching call is held open; later calls pass straight through.
    this.gate = undefined;
    gate.markHit();
    await gate.wait;
  }
}

const isSessionTokenKey = (key: string): boolean => key.includes('sessionToken');

describe('FMClient — a disconnect wins over a sign-in that is still running', () => {
  it('does not store the token when the disconnect lands while the token is read', async () => {
    const profile = createProfile();
    const storage = new GatedSecretStorage();
    const secrets = new SecretStore(storage as never);
    await secrets.setPassword(profile.id, 'test-password');
    const http = new FakeAxios();
    http.request.mockImplementation((config) => {
      if (config.method === 'POST') {
        return Promise.resolve(sessionEnvelope('live-token'));
      }
      return Promise.resolve(createAxiosResponse({ data: {} }));
    });
    const client = new FMClient(secrets, logger, 3000, http as never);

    // The sign-in holds the read of the stored token that happens between its epoch check
    // and the write of its own token.
    const gate = storage.holdNext('get', isSessionTokenKey);
    const signingIn = client.createSession(profile, { userInitiated: true });
    await gate.hit;

    // The user runs "FileMaker: Disconnect" in that gap.
    await client.deleteSession(profile);
    gate.release();

    await expect(signingIn).rejects.toThrow(/Signed out while signing in/);
    expect(await secrets.getSessionToken(profile.id)).toBeUndefined();
  });

  it('undoes the token when the disconnect lands while the token is written', async () => {
    const profile = createProfile();
    const storage = new GatedSecretStorage();
    const secrets = new SecretStore(storage as never);
    await secrets.setPassword(profile.id, 'test-password');
    const deleted: string[] = [];
    const http = new FakeAxios();
    http.request.mockImplementation((config) => {
      if (config.method === 'POST') {
        return Promise.resolve(sessionEnvelope('live-token'));
      }
      if (config.method === 'DELETE') {
        deleted.push(String(config.url));
        return Promise.resolve(createAxiosResponse({ data: {} }));
      }
      return Promise.resolve(createAxiosResponse({ data: {} }));
    });
    const client = new FMClient(secrets, logger, 3000, http as never);

    // The sign-in holds the write of its token: the disconnect lands between the check and
    // the write, so the token is published after the disconnect.
    const gate = storage.holdNext('store', isSessionTokenKey);
    const signingIn = client.createSession(profile, { userInitiated: true });
    await gate.hit;

    await client.deleteSession(profile);
    gate.release();

    await expect(signingIn).rejects.toThrow(/Signed out while signing in/);
    // The token must not be left behind, and the session it opened must be closed.
    expect(await secrets.getSessionToken(profile.id)).toBeUndefined();
    expect(deleted.some((url) => url.includes('live-token'))).toBe(true);
  });

  it('does not report a failed sign-in when the disconnect stopped the sign-in', async () => {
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

    await client.deleteSession(profile);
    login.resolve(sessionEnvelope('live-token'));

    await expect(signingIn).rejects.toThrow(/Signed out while signing in/);
    // A sign-in that a disconnect stopped on purpose is not a failed sign-in: the status bar
    // must not say "sign-in failed".
    expect(client.getHealth(profile.id)).toBeUndefined();
  });
});

describe('FMClient — a disconnect wins over a renewal that is still running', () => {
  it('does not leave a token behind when the disconnect lands during a 401 renewal', async () => {
    const profile = createProfile();
    const storage = new GatedSecretStorage();
    const secrets = new SecretStore(storage as never);
    await secrets.setPassword(profile.id, 'test-password');
    await secrets.setSessionToken(profile.id, 'dead-token');

    const deleted: string[] = [];
    const http = new FakeAxios();
    http.request.mockImplementation((config) => {
      if (config.method === 'POST') {
        return Promise.resolve(sessionEnvelope('live-token-1'));
      }
      if (config.method === 'DELETE') {
        deleted.push(String(config.url));
        return Promise.resolve(createAxiosResponse({ data: {} }));
      }
      // The server rejects the stored token.
      return Promise.reject(invalidToken401);
    });
    const client = new FMClient(secrets, logger, 3000, http as never);

    // The renewal holds the delete of the rejected token.
    const gate = storage.holdNext('delete', isSessionTokenKey);
    const request = client.listLayouts(profile);
    await gate.hit;

    // The user runs "FileMaker: Disconnect" while the renewal is signing in again.
    await client.deleteSession(profile);
    gate.release();

    await expect(request).rejects.toThrow(/Signed out while signing in/);
    // The token of the renewal must not stay behind, and its server session must be closed.
    expect(await secrets.getSessionToken(profile.id)).toBeUndefined();
    expect(deleted.some((url) => url.includes('live-token-1'))).toBe(true);
  });
});
