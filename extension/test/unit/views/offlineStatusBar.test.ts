import { describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';

import {
  computeOfflineStatus,
  formatAge,
  OfflineStatusBar
} from '../../../src/views/offlineStatusBar';

describe('formatAge', () => {
  it('renders sub-hour ages in minutes (with floor of 1m)', () => {
    expect(formatAge(0)).toBe('1m');
    expect(formatAge(0.5)).toBe('30m');
    expect(formatAge(0.999)).toBe('60m');
  });

  it('renders 1-23h as hours', () => {
    expect(formatAge(1)).toBe('1h');
    expect(formatAge(23.4)).toBe('23h');
  });

  it('renders 24h+ as days', () => {
    expect(formatAge(24)).toBe('1d');
    expect(formatAge(48)).toBe('2d');
    expect(formatAge(72)).toBe('3d');
  });
});

describe('computeOfflineStatus', () => {
  const now = new Date('2026-05-04T12:00:00Z');

  it('hides when offline=false and cache is fresh', () => {
    const fresh = new Date(now.getTime() - 60 * 60 * 1000); // 1 hour ago
    const status = computeOfflineStatus({ offlineMode: false, newestCapturedAt: fresh }, 24, now);
    expect(status.visible).toBe(false);
    expect(status.stale).toBe(false);
  });

  it('hides when offline=false and no cache exists', () => {
    const status = computeOfflineStatus({ offlineMode: false }, 24, now);
    expect(status.visible).toBe(false);
  });

  it('shows offline label when offline=true regardless of staleness', () => {
    const fresh = new Date(now.getTime() - 60 * 60 * 1000);
    const status = computeOfflineStatus({ offlineMode: true, newestCapturedAt: fresh }, 24, now);
    expect(status.visible).toBe(true);
    expect(status.text).toContain('Offline');
    expect(status.text).toContain('1h');
    expect(status.stale).toBe(false);
  });

  it('hides an old offline copy when offline mode is off', () => {
    const old = new Date(now.getTime() - 30 * 60 * 60 * 1000); // 30 hours ago
    const status = computeOfflineStatus({ offlineMode: false, newestCapturedAt: old }, 24, now);
    expect(status.visible).toBe(false);
    expect(status.stale).toBe(false);
  });

  it('shows offline label with no-cache when offline=true and no entries cached', () => {
    const status = computeOfflineStatus({ offlineMode: true }, 24, now);
    expect(status.visible).toBe(true);
    expect(status.text).toContain('Offline');
    expect(status.text).toContain('no cache');
    expect(status.stale).toBe(false);
  });

  it('disables stale check when staleHours <= 0', () => {
    const old = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    const status = computeOfflineStatus({ offlineMode: false, newestCapturedAt: old }, 0, now);
    expect(status.visible).toBe(false);
    expect(status.stale).toBe(false);
  });

  it('treats threshold edge inclusively (>= staleHours = stale)', () => {
    const exactly24h = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    const status = computeOfflineStatus(
      { offlineMode: true, newestCapturedAt: exactly24h },
      24,
      now
    );
    expect(status.stale).toBe(true);
  });
});

describe('Offline cache warning', () => {
  it('says "1 hour" when the threshold is a single hour', async () => {
    vi.clearAllMocks();
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValueOnce(undefined as never);
    const bar = new OfflineStatusBar(
      {
        isOfflineModeEnabled: () => true,
        listCacheEntries: async () => [
          { capturedAt: new Date(Date.now() - 2 * 3_600_000).toISOString() }
        ]
      } as never,
      { getStaleHours: () => 1 }
    );
    await bar.refresh();

    expect(vscode.window.showWarningMessage).toHaveBeenCalledExactlyOnceWith(
      "FileMaker's saved copy of your layouts is more than 1 hour old.",
      'Refresh now'
    );
  });

  it.each([undefined, 'Refresh now'])(
    'offers a way to refresh a stale cache (%s)',
    async (action) => {
      vi.clearAllMocks();
      vi.mocked(vscode.window.showWarningMessage).mockResolvedValueOnce(action as never);
      const bar = new OfflineStatusBar(
        {
          isOfflineModeEnabled: () => true,
          listCacheEntries: async () => [
            { capturedAt: new Date(Date.now() - 25 * 3_600_000).toISOString() }
          ]
        } as never,
        { getStaleHours: () => 24 }
      );
      await bar.refresh();
      await bar.refresh();

      expect(vscode.window.showWarningMessage).toHaveBeenCalledExactlyOnceWith(
        "FileMaker's saved copy of your layouts is more than 24 hours old.",
        'Refresh now'
      );
      if (action) {
        expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
          'filemakerDataApiTools.refreshOfflineCache'
        );
      } else {
        expect(vscode.commands.executeCommand).not.toHaveBeenCalled();
      }
      bar.dispose();
    }
  );
});

it('does not send a stale warning while online', async () => {
  vi.clearAllMocks();
  const bar = new OfflineStatusBar(
    {
      isOfflineModeEnabled: () => false,
      listCacheEntries: async () => [
        { capturedAt: new Date(Date.now() - 25 * 3_600_000).toISOString() }
      ]
    } as never,
    { getStaleHours: () => 24 }
  );
  await bar.refresh();
  expect(vscode.window.showWarningMessage).not.toHaveBeenCalled();
  bar.dispose();
});
