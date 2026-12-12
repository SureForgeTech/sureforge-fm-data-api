import { describe, expect, it, vi } from 'vitest';

import { createLazyBatchService, createLazyFmClient } from '../../src/extension';
import type { FMClient } from '../../src/services/fmClient';
import type { BatchService } from '../../src/services/batchService';

type HealthListener = Parameters<FMClient['onHealthChange']>[0];

/**
 * The lazy proxies are what `activate` hands to every service and command: a stand-in that
 * answers the cheap synchronous reads from the loaded client (nothing is known before it
 * loads) and only imports the real module when an async method is actually called. These
 * tests pin that contract directly, because reaching every branch through a command flow
 * would need the wizard, the certificate review and a batch job to all run first.
 */
function createHarness() {
  const healthListeners = new Set<HealthListener>();
  const invalidationListeners = new Set<(profileId: string) => void>();
  const client = {
    getHealth: vi.fn(() => 'healthy'),
    isSignInPaused: vi.fn(() => true),
    shouldRefreshSession: vi.fn(() => true),
    forgetProfile: vi.fn(),
    clearAuthPause: vi.fn(),
    invalidateProfileCache: vi.fn(),
    createSession: vi.fn(async () => 'token'),
    onProfileInvalidated: vi.fn(),
    onHealthChange: vi.fn()
  };
  let loaded: FMClient | undefined;
  const loadClient = vi.fn(async () => {
    loaded = client as unknown as FMClient;
    return loaded;
  });
  const proxy = createLazyFmClient(
    loadClient,
    () => loaded,
    healthListeners,
    invalidationListeners
  );
  return { proxy, client, loadClient, healthListeners, invalidationListeners };
}

describe('lazy FM client proxy', () => {
  it('does not load the client when the proxy itself is awaited', async () => {
    const { proxy, loadClient } = createHarness();

    // `then` must stay undefined: if it resolved to a function, awaiting the proxy would
    // start loading the client (and every `await someService` would too).
    await expect(Promise.resolve(proxy)).resolves.toBe(proxy);
    expect(loadClient).not.toHaveBeenCalled();
  });

  it('answers the synchronous reads without loading anything', async () => {
    const { proxy, client, loadClient } = createHarness();

    expect(proxy.getHealth('p1')).toBeUndefined();
    expect(proxy.isSignInPaused('p1')).toBe(false);
    expect(proxy.shouldRefreshSession('p1')).toBe(false);
    expect(() => proxy.forgetProfile('p1')).not.toThrow();
    expect(() => proxy.clearAuthPause('p1')).not.toThrow();
    expect(() => proxy.invalidateProfileCache('p1')).not.toThrow();

    expect(loadClient).not.toHaveBeenCalled();
    expect(client.isSignInPaused).not.toHaveBeenCalled();
    expect(client.invalidateProfileCache).not.toHaveBeenCalled();
  });

  it('forwards the synchronous reads to the client once it has loaded', async () => {
    const { proxy, client, loadClient } = createHarness();

    await proxy.createSession({ id: 'p1' } as never, { userInitiated: true });

    expect(proxy.getHealth('p1')).toBe('healthy');
    expect(proxy.isSignInPaused('p1')).toBe(true);
    expect(proxy.shouldRefreshSession('p1')).toBe(true);
    proxy.forgetProfile('p1');
    proxy.clearAuthPause('p1');
    proxy.invalidateProfileCache('p1');

    expect(client.forgetProfile).toHaveBeenCalledWith('p1');
    expect(client.clearAuthPause).toHaveBeenCalledWith('p1');
    expect(client.invalidateProfileCache).toHaveBeenCalledWith('p1');
    expect(loadClient).toHaveBeenCalledTimes(1);
  });

  it('loads the client for an async method and applies it to the loaded instance', async () => {
    const { proxy, client, loadClient } = createHarness();

    await expect(proxy.createSession({ id: 'p1' } as never)).resolves.toBe('token');
    expect(loadClient).toHaveBeenCalledTimes(1);
    expect(client.createSession).toHaveBeenCalledTimes(1);
  });

  it('collects health and invalidation listeners without loading the client', async () => {
    const { proxy, healthListeners, invalidationListeners, loadClient } = createHarness();

    const offHealth = proxy.onHealthChange(() => undefined);
    const offInvalidation = proxy.onProfileInvalidated(() => undefined);
    expect(healthListeners.size).toBe(1);
    expect(invalidationListeners.size).toBe(1);

    offHealth();
    offInvalidation();
    expect(healthListeners.size).toBe(0);
    expect(invalidationListeners.size).toBe(0);
    expect(loadClient).not.toHaveBeenCalled();
  });
});

describe('lazy batch service proxy', () => {
  it('does not load the service when the proxy itself is awaited', async () => {
    const loadService = vi.fn(async () => ({}) as BatchService);
    const proxy = createLazyBatchService(loadService);

    await expect(Promise.resolve(proxy)).resolves.toBe(proxy);
    expect(loadService).not.toHaveBeenCalled();
  });

  it('loads the service for a batch call and applies it to the loaded instance', async () => {
    const service = {
      getDefaultBatchUpdateOptions: vi.fn(async () => ({ dryRun: false, concurrency: 2 }))
    };
    const loadService = vi.fn(async () => service as unknown as BatchService);
    const proxy = createLazyBatchService(loadService);

    await expect(proxy.getDefaultBatchUpdateOptions()).resolves.toEqual({
      dryRun: false,
      concurrency: 2
    });
    expect(loadService).toHaveBeenCalledTimes(1);
    expect(service.getDefaultBatchUpdateOptions).toHaveBeenCalledTimes(1);
  });
});
