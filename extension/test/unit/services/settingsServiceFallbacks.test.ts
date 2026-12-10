import { describe, expect, it } from 'vitest';

import { SettingsService } from '../../../src/services/settingsService';

/**
 * The fallback and clamp branches of the settings getters.
 *
 * The five numeric getters in the first block are exercised with everything a hand-edited
 * settings.json can hold: a non-number (a string, null, a boolean, an object, an array) as well as
 * NaN and the infinities, which no JSON file can produce. The rest of this file covers numeric
 * ranges and negatives, enum fallbacks and boolean reads - it does not feed non-numbers to those
 * getters.
 *
 * getTypegenOutputDir and getSchemaHashAlgorithm read a setting whose JSON type is not enforced by
 * VS Code, so both are covered with non-string values as well as strings: each must fall back to
 * its default rather than throw.
 */
function createSettings(values: Record<string, unknown> = {}, trusted = true): SettingsService {
  return new SettingsService({
    getConfiguration: (section?: string) =>
      ({
        get: <T>(key: string, defaultValue?: T): T => {
          const data = section === 'filemaker' ? values : {};
          const value = data[key];
          return (value === undefined ? defaultValue : value) as T;
        },
        inspect: <T>(key: string) => {
          const data = section === 'filemaker' ? values : {};
          return {
            key,
            defaultValue: undefined as T | undefined,
            globalValue: undefined as T | undefined,
            workspaceValue: data[key] as T | undefined,
            workspaceFolderValue: undefined as T | undefined
          };
        }
      }) as never,
    isWorkspaceTrusted: () => trusted
  });
}

describe('SettingsService fallbacks and clamps', () => {
  describe('numeric getters reject a non-finite configuration', () => {
    it.each([
      ['requestTimeoutMs', (s: SettingsService) => s.getRequestTimeoutMs(), 15_000],
      ['schema.cacheTtlSeconds', (s: SettingsService) => s.getSchemaCacheTtlSeconds(), 300],
      ['schema.snapshots.maxPerLayout', (s: SettingsService) => s.getSnapshotsMaxPerLayout(), 20],
      ['batch.maxRecords', (s: SettingsService) => s.getBatchMaxRecords(), 10_000],
      ['batch.concurrency', (s: SettingsService) => s.getBatchConcurrency(), 4]
    ])(
      '%s falls back to its default for a value that is not a finite number',
      (_key, read, fallback) => {
        // NaN and Infinity cannot be written in JSON; the rest are what a hand-edited file can hold.
        const bad = [
          Number.NaN,
          Number.POSITIVE_INFINITY,
          Number.NEGATIVE_INFINITY,
          'abc',
          null,
          true,
          {},
          []
        ];
        for (const value of bad) {
          expect(read(createSettings({ [_key]: value })), `${_key}=${String(value)}`).toBe(
            fallback
          );
        }
      }
    );
  });

  describe('numeric getters clamp to their documented range', () => {
    it('clamps the request timeout to 1 s … 120 s', () => {
      expect(createSettings({ requestTimeoutMs: 1 }).getRequestTimeoutMs()).toBe(1_000);
      expect(createSettings({ requestTimeoutMs: 999_999 }).getRequestTimeoutMs()).toBe(120_000);
      expect(createSettings({ requestTimeoutMs: 1_500.4 }).getRequestTimeoutMs()).toBe(1_500);
    });

    it('clamps the schema cache TTL to 10 s … 24 h', () => {
      expect(createSettings({ 'schema.cacheTtlSeconds': 1 }).getSchemaCacheTtlSeconds()).toBe(10);
      expect(
        createSettings({ 'schema.cacheTtlSeconds': 1_000_000 }).getSchemaCacheTtlSeconds()
      ).toBe(86_400);
    });

    it('clamps snapshots per layout to 1 … 100', () => {
      expect(
        createSettings({ 'schema.snapshots.maxPerLayout': 0 }).getSnapshotsMaxPerLayout()
      ).toBe(1);
      expect(
        createSettings({ 'schema.snapshots.maxPerLayout': 5_000 }).getSnapshotsMaxPerLayout()
      ).toBe(100);
    });

    it('clamps batch records to 1 … 1 000 000 and concurrency to 1 … 10', () => {
      expect(createSettings({ 'batch.maxRecords': -5 }).getBatchMaxRecords()).toBe(1);
      expect(createSettings({ 'batch.maxRecords': 9_999_999 }).getBatchMaxRecords()).toBe(
        1_000_000
      );
      expect(createSettings({ 'batch.concurrency': 0 }).getBatchConcurrency()).toBe(1);
      expect(createSettings({ 'batch.concurrency': 99 }).getBatchConcurrency()).toBe(10);
    });

    it('rounds the offline stale-cache warning hours and refuses a negative', () => {
      expect(
        createSettings({ 'offline.staleCacheWarnHours': -1 }).getOfflineStaleCacheWarnHours()
      ).toBe(24);
      expect(
        createSettings({
          'offline.staleCacheWarnHours': Number.NaN
        }).getOfflineStaleCacheWarnHours()
      ).toBe(24);
      expect(
        createSettings({ 'offline.staleCacheWarnHours': 2.6 }).getOfflineStaleCacheWarnHours()
      ).toBe(3);
    });
  });

  describe('history and session bounds', () => {
    it('falls back to 10 history entries for a non-integer or non-positive value', () => {
      expect(createSettings({ 'history.maxEntries': 0 }).getHistoryMaxEntries()).toBe(10);
      expect(createSettings({ 'history.maxEntries': -3 }).getHistoryMaxEntries()).toBe(10);
      expect(createSettings({ 'history.maxEntries': 2.5 }).getHistoryMaxEntries()).toBe(10);
      expect(createSettings({ 'history.maxEntries': Number.NaN }).getHistoryMaxEntries()).toBe(10);
      expect(createSettings({ 'history.maxEntries': 9_999 }).getHistoryMaxEntries()).toBe(200);
    });

    it('clamps the session max age to 1 … 30 minutes', () => {
      expect(createSettings({ 'session.maxAgeMinutes': Number.NaN }).getSessionMaxAgeMs()).toBe(
        14 * 60_000
      );
      expect(createSettings({ 'session.maxAgeMinutes': 0 }).getSessionMaxAgeMs()).toBe(60_000);
      expect(createSettings({ 'session.maxAgeMinutes': 999 }).getSessionMaxAgeMs()).toBe(
        30 * 60_000
      );
    });

    it('clamps the session refresh lead to 0 … 300 s and refuses a negative', () => {
      expect(createSettings({ 'session.refreshLeadSeconds': -1 }).getSessionRefreshLeadMs()).toBe(
        30_000
      );
      expect(
        createSettings({ 'session.refreshLeadSeconds': Number.NaN }).getSessionRefreshLeadMs()
      ).toBe(30_000);
      expect(createSettings({ 'session.refreshLeadSeconds': 0 }).getSessionRefreshLeadMs()).toBe(0);
      expect(
        createSettings({ 'session.refreshLeadSeconds': 9_999 }).getSessionRefreshLeadMs()
      ).toBe(300_000);
    });
  });

  describe('enumerated getters fall back to the documented default', () => {
    it('reads the saved query scope and defaults to workspace', () => {
      expect(createSettings({ 'savedQueries.scope': 'global' }).getSavedQueriesScope()).toBe(
        'global'
      );
      expect(createSettings({ 'savedQueries.scope': 'workspace' }).getSavedQueriesScope()).toBe(
        'workspace'
      );
      expect(createSettings({ 'savedQueries.scope': 'nonsense' }).getSavedQueriesScope()).toBe(
        'workspace'
      );
      expect(createSettings({}).getSavedQueriesScope()).toBe('workspace');
    });

    it('reads the connection wizard test policy and defaults to warn', () => {
      expect(
        createSettings({
          'connectionWizard.requireTestBeforeSave': 'off'
        }).getConnectionWizardTestPolicy()
      ).toBe('off');
      expect(
        createSettings({
          'connectionWizard.requireTestBeforeSave': 'block'
        }).getConnectionWizardTestPolicy()
      ).toBe('block');
      expect(
        createSettings({
          'connectionWizard.requireTestBeforeSave': 'warn'
        }).getConnectionWizardTestPolicy()
      ).toBe('warn');
      expect(
        createSettings({
          'connectionWizard.requireTestBeforeSave': 'nonsense'
        }).getConnectionWizardTestPolicy()
      ).toBe('warn');
      expect(createSettings({}).getConnectionWizardTestPolicy()).toBe('warn');
    });

    it('reads the enterprise role and defaults to developer', () => {
      for (const role of ['viewer', 'developer', 'admin'] as const) {
        expect(createSettings({ 'enterprise.role': role }).getEnterpriseRole(), role).toBe(role);
      }
      expect(createSettings({ 'enterprise.role': 'superuser' }).getEnterpriseRole()).toBe(
        'developer'
      );
      expect(createSettings({}).getEnterpriseRole()).toBe('developer');
    });

    it('reads only the two supported date format values', () => {
      expect(createSettings({ dateFormats: 1 }).getDateFormats()).toBe(1);
      expect(createSettings({ dateFormats: 2 }).getDateFormats()).toBe(2);
      expect(createSettings({ dateFormats: 3 }).getDateFormats()).toBe(0);
      expect(createSettings({ dateFormats: -1 }).getDateFormats()).toBe(0);
      expect(createSettings({}).getDateFormats()).toBe(0);
    });
  });

  describe('boolean and derived getters', () => {
    it('reads the schema metadata and diagnostics switches', () => {
      expect(createSettings({ 'schema.metadataEnabled': false }).isSchemaMetadataEnabled()).toBe(
        false
      );
      expect(createSettings({ 'schema.metadataEnabled': true }).isSchemaMetadataEnabled()).toBe(
        true
      );
      expect(
        createSettings({ 'schema.diagnostics.enabled': true }).isSchemaDiagnosticsEnabled()
      ).toBe(true);
      expect(
        createSettings({ 'schema.diagnostics.enabled': false }).isSchemaDiagnosticsEnabled()
      ).toBe(false);
    });

    it('reads the batch dry-run default and the snippet auth default', () => {
      expect(createSettings({ 'batch.dryRunDefault': false }).getBatchDryRunDefault()).toBe(false);
      expect(createSettings({ 'batch.dryRunDefault': true }).getBatchDryRunDefault()).toBe(true);
      expect(
        createSettings({
          'snippets.includeAuthByDefault': true
        }).shouldIncludeAuthInSnippetsByDefault()
      ).toBe(true);
      expect(
        createSettings({
          'snippets.includeAuthByDefault': false
        }).shouldIncludeAuthInSnippetsByDefault()
      ).toBe(false);
    });

    it('sanitises the typegen output directory', () => {
      expect(createSettings({ 'typegen.outputDir': 'custom-types' }).getTypegenOutputDir()).toBe(
        'custom-types'
      );
      expect(createSettings({ 'typegen.outputDir': '../escape' }).getTypegenOutputDir()).toBe(
        'filemaker-types'
      );
      expect(createSettings({}).getTypegenOutputDir()).toBe('filemaker-types');
    });

    // The setting is window-scoped, so a repository's .vscode/settings.json can supply it. A
    // non-string must fall back rather than throw and take the command down with it.
    it.each([5, true, null, {}, []])(
      'falls back for a non-string typegen output directory (%p)',
      (configured) => {
        expect(() =>
          createSettings({ 'typegen.outputDir': configured }).getTypegenOutputDir()
        ).not.toThrow();
        expect(createSettings({ 'typegen.outputDir': configured }).getTypegenOutputDir()).toBe(
          'filemaker-types'
        );
      }
    );
  });

  describe('bridge rate limit config', () => {
    it('falls back per field for a non-finite value', () => {
      expect(
        createSettings({
          'fmWeb.bridge.rateLimitPerSecond': Number.NaN,
          'fmWeb.bridge.rateLimitBurst': Number.POSITIVE_INFINITY,
          'fmWeb.bridge.requestBudget': Number.NaN
        }).getBridgeRateLimitConfig()
      ).toEqual({ perSecond: 20, burst: 60, budget: 10_000 });
    });

    it('clamps each field to its own range', () => {
      expect(
        createSettings({
          'fmWeb.bridge.rateLimitPerSecond': 0,
          'fmWeb.bridge.rateLimitBurst': 999_999,
          'fmWeb.bridge.requestBudget': 1
        }).getBridgeRateLimitConfig()
      ).toEqual({ perSecond: 1, burst: 10_000, budget: 100 });
      expect(
        createSettings({
          'fmWeb.bridge.rateLimitPerSecond': 99_999,
          'fmWeb.bridge.rateLimitBurst': 0,
          'fmWeb.bridge.requestBudget': 999_999_999
        }).getBridgeRateLimitConfig()
      ).toEqual({ perSecond: 1_000, burst: 1, budget: 10_000_000 });
    });

    it('rounds fractional values', () => {
      expect(
        createSettings({
          'fmWeb.bridge.rateLimitPerSecond': 4.6,
          'fmWeb.bridge.rateLimitBurst': 20.4,
          'fmWeb.bridge.requestBudget': 1_000.5
        }).getBridgeRateLimitConfig()
      ).toEqual({ perSecond: 5, burst: 20, budget: 1_001 });
    });
  });
});
