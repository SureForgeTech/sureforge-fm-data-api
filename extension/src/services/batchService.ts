import { extname } from 'path';

import * as vscode from 'vscode';
import { RoleGuard } from '../enterprise/roleGuard';
import { isFeatureEnabled, isOfflineModeOn } from '../utils/policySetting';

import type { FMClient } from './fmClient';
import { FMClientError } from './errors';
import { AdaptiveConcurrency } from '../performance/adaptiveConcurrency';
import { CircuitBreaker } from '../performance/circuitBreaker';
import type { CircuitBreakerRegistry } from '../performance/circuitBreakerRegistry';
import type {
  BatchExportFormat,
  BatchExportOptions,
  BatchExportResult,
  BatchUpdateEntry,
  BatchUpdateOptions,
  BatchUpdateResult,
  ConnectionProfile,
  FindRecordsRequest,
  FileMakerRecord,
  JobContext,
  PerformanceMode
} from '../types/fm';
import { isCredentialRejection } from '../utils/fileMakerCodes';
import { nulTextError } from '../utils/nulText';
import { createCsvStreamWriter } from '../utils/csvStreamWriter';
import { restoreFormulaText } from '../utils/exportCsv';
import { createJsonlWriter } from '../utils/jsonlWriter';
import { extractFieldsFromMetadata } from './schemaService';
import { exportColumns, exportRow, portalNotes } from '../utils/exportRecords';
import { numericText } from '../utils/numericText';
import { fieldsForGeneration } from '../utils/generatedFields';
import { fieldType, metadataForField, readOnlyFieldKind } from '../utils/fieldAccess';
import { stableStringify } from '../utils/hash';
import { recordIdUrlError } from '../utils/urlSegment';

interface BatchServiceOptions {
  roleGuard?: Pick<RoleGuard, 'getFeatureGuard'>;
  getMaxRecords?: () => number;
  getConcurrency?: () => number;
  getDryRunDefault?: () => boolean;
  getPerformanceMode?: () => PerformanceMode;
  /** CSV formula protection; on unless the user turned it off. */
  getNeutralizeFormulas?: () => boolean;
  circuitBreakerRegistry?: CircuitBreakerRegistry;
}

export class BatchService {
  private readonly roleGuard: Pick<RoleGuard, 'getFeatureGuard'>;
  private readonly getMaxRecords: () => number;
  private readonly getConcurrency: () => number;
  private readonly getDryRunDefault: () => boolean;
  private readonly getPerformanceMode: () => PerformanceMode;
  private readonly getNeutralizeFormulas: () => boolean;
  private readonly circuitBreakerRegistry?: CircuitBreakerRegistry;

  public constructor(
    private readonly fmClient: FMClient,
    options?: BatchServiceOptions
  ) {
    this.roleGuard = options?.roleGuard ?? new RoleGuard({ debug: () => {}, warn: () => {} });
    this.getMaxRecords = options?.getMaxRecords ?? (() => 10_000);
    this.getConcurrency = options?.getConcurrency ?? (() => 4);
    this.getDryRunDefault = options?.getDryRunDefault ?? (() => true);
    this.getPerformanceMode = options?.getPerformanceMode ?? (() => 'standard');
    this.getNeutralizeFormulas = options?.getNeutralizeFormulas ?? (() => true);
    this.circuitBreakerRegistry = options?.circuitBreakerRegistry;
  }

  private getBatchRefusal(write: boolean, dryRun = false): string | undefined {
    if (!vscode.workspace.isTrusted)
      return 'Batch operations are disabled in an untrusted workspace.';
    const configuration = vscode.workspace.getConfiguration('filemaker');
    if (!dryRun && isOfflineModeOn(configuration))
      return 'Offline mode is enabled; batch operations are disabled.';
    if (!isFeatureEnabled(configuration, 'features.batch.enabled'))
      return 'Batch operations are disabled by settings.';
    if (write) {
      if (!isFeatureEnabled(configuration, 'features.recordEdit.enabled'))
        return 'Record editing is disabled by settings. Batch update is unavailable.';
      for (const feature of ['batchUpdate', 'recordEdit', 'writeOperations'] as const) {
        const guard = this.roleGuard.getFeatureGuard(feature);
        if (!guard.allowed)
          return `Batch update is unavailable. ${guard.reason ?? 'Feature is restricted by policy.'}`;
      }
    }
    return undefined;
  }

  private assertBatchAllowed(write: boolean, dryRun = false): void {
    const reason = this.getBatchRefusal(write, dryRun);
    if (reason) throw new BatchPolicyError(reason);
  }

  public getDefaultBatchUpdateOptions(): BatchUpdateOptions {
    return {
      dryRun: this.getDryRunDefault(),
      concurrency: clampConcurrency(this.getConcurrency())
    };
  }

  public async batchExportFind(
    profile: ConnectionProfile,
    layout: string,
    request: FindRecordsRequest,
    options: BatchExportOptions,
    job?: JobContext
  ): Promise<BatchExportResult> {
    this.assertBatchAllowed(false);
    const maxRecords = normalizeMaxRecords(options.maxRecords || this.getMaxRecords());
    const performanceMode = this.getPerformanceMode();
    const pageSize = normalizePageSize(options.pageSize, performanceMode);
    const format: BatchExportFormat = performanceMode === 'high-scale' ? 'jsonl' : options.format;

    let exported = 0;
    let offset = typeof request.offset === 'number' ? request.offset : 1;
    let truncated = false;
    const jsonlWriter =
      format === 'jsonl' ? await createJsonlWriter(options.outputPath) : undefined;
    let fields: ReturnType<typeof extractFieldsFromMetadata> | undefined;
    if (format === 'csv') {
      try {
        const metadataFields = extractFieldsFromMetadata(
          await this.fmClient.getLayoutMetadata(profile, layout)
        );
        if (metadataFields.length) fields = fieldsForGeneration(metadataFields);
      } catch {
        /* Use a bounded sample when metadata cannot be read. */
      }
      if (!fields)
        job?.log(
          'warn',
          'Layout metadata unavailable. CSV columns use the first 100 records; later unknown fields will be reported.'
        );
    }
    let csvWriter: Awaited<ReturnType<typeof createCsvStreamWriter>> | undefined;
    let meta: [string, string] = exportColumns(fields?.map((field) => field.name) ?? []);
    let noteColumn: string | undefined;
    const pendingCsv: FileMakerRecord[] = [];
    let unknownColumnValues = 0;
    const unknownColumns = new Set<string>();
    const find = (body: FindRecordsRequest) =>
      job?.signal
        ? this.fmClient.findRecords(profile, layout, body, { signal: job.signal })
        : this.fmClient.findRecords(profile, layout, body);
    const startCsv = async (records: FileMakerRecord[]) => {
      const names = [
        ...new Set([
          ...(fields?.map((field) => field.name) ?? []),
          ...(fields ? records : records.slice(0, 100)).flatMap((record) =>
            Object.keys(record.fieldData)
          )
        ])
      ];
      meta = exportColumns(names);
      // The writer keeps this column only if any page actually has truncated portals.
      noteColumn = '__portalNote (export information)';
      while (names.includes(noteColumn)) noteColumn = '_' + noteColumn;
      csvWriter = await createCsvStreamWriter(options.outputPath, {
        columns: [...meta, ...names, noteColumn],
        optionalColumn: noteColumn,
        excelCompatible: options.excelCompatible,
        neutralizeFormulas: this.getNeutralizeFormulas(),
        onUnknownField: (field) => {
          unknownColumnValues += 1;
          unknownColumns.add(field);
        }
      });
    };

    try {
      while (exported < maxRecords) {
        if (job?.isCancellationRequested()) {
          job.log('warn', 'Batch export cancelled by user.');
          break;
        }

        this.assertBatchAllowed(false);
        const remaining = maxRecords - exported;
        const limit = Math.min(pageSize, remaining);
        const page = await find({ ...request, limit, offset }).catch((error: unknown) => {
          if (job?.signal?.aborted) return undefined;
          throw error;
        });
        if (!page || job?.signal?.aborted) break;

        const records = (page.data ?? []).slice(0, remaining);
        if ((page.data?.length ?? 0) > remaining) truncated = true;
        if (format === 'csv' && fields && !csvWriter) await startCsv(records);
        if (!page.data || page.data.length === 0) {
          break;
        }

        for (const record of records) {
          this.assertBatchAllowed(false);
          if (format === 'jsonl') {
            const note = portalNotes(record);
            await jsonlWriter?.append(note ? { ...record, exportNote: note } : record);
          } else if (csvWriter) {
            await csvWriter.append(exportRow(record, meta, noteColumn));
          } else {
            pendingCsv.push(record);
            if (pendingCsv.length >= 100) {
              await startCsv(pendingCsv);
              for (const pending of pendingCsv) {
                this.assertBatchAllowed(false);
                await csvWriter!.append(exportRow(pending, meta, noteColumn));
              }
              pendingCsv.length = 0;
            }
          }
        }

        exported += records.length;
        offset += records.length;

        if (job) {
          job.reportProgress(
            Math.round((exported / maxRecords) * 100),
            `Exported ${exported} record${exported === 1 ? '' : 's'}.`
          );
        }

        if (page.data.length < limit) {
          break;
        }
      }

      // Reached the cap: "truncated" only if the layout really has another record (a found set of
      // exactly maxRecords rows is complete).
      if (exported >= maxRecords && !truncated && !job?.isCancellationRequested()) {
        try {
          this.assertBatchAllowed(false);
          const probe = await find({ ...request, limit: 1, offset });
          truncated = (probe?.data?.length ?? 0) > 0;
        } catch (error) {
          if (error instanceof BatchPolicyError) throw error;
          truncated = true; // could not tell; say the export may be incomplete
        }
      }

      this.assertBatchAllowed(false);
      const cancelled = job?.isCancellationRequested() ?? false;
      if (cancelled) {
        exported = 0;
        truncated = false;
        await jsonlWriter?.abort();
        await csvWriter?.abort();
      } else {
        if (format === 'csv' && !csvWriter) {
          await startCsv(pendingCsv);
          for (const pending of pendingCsv) {
            this.assertBatchAllowed(false);
            await csvWriter!.append(exportRow(pending, meta, noteColumn));
          }
        }
        await jsonlWriter?.close();
        await csvWriter?.close();
      }
      const warnings =
        !cancelled && unknownColumnValues > 0
          ? [
              `${unknownColumnValues} value${unknownColumnValues === 1 ? '' : 's'} ${unknownColumnValues === 1 ? 'was' : 'were'} not exported because ${unknownColumnValues === 1 ? 'its column was' : 'their columns were'} unknown: ${[...unknownColumns].map((name) => JSON.stringify(name)).join(', ')}.`
            ]
          : [];
      for (const warning of warnings) job?.log('warn', warning);
      return {
        ...(cancelled ? { cancelled: true } : {}),
        ...(warnings.length ? { warnings, unknownColumnValues } : {}),
        outputPath: options.outputPath,
        format,
        exportedRecords: exported,
        truncated
      };
    } catch (error) {
      await jsonlWriter?.abort();
      await csvWriter?.abort();
      throw error;
    }
  }

  public async batchUpdate(
    profile: ConnectionProfile,
    layout: string,
    entries: BatchUpdateEntry[],
    options?: Partial<BatchUpdateOptions>,
    job?: JobContext
  ): Promise<BatchUpdateResult> {
    const maxRecords = normalizeMaxRecords(this.getMaxRecords());
    if (entries.length > maxRecords) {
      throw new Error(
        `Batch update refused: ${entries.length} rows exceed filemaker.batch.maxRecords (${maxRecords}). Split the file or raise the setting before retrying.`
      );
    }
    const dryRun = options?.dryRun ?? this.getDryRunDefault();
    this.assertBatchAllowed(!dryRun, dryRun);
    const configuredConcurrency = clampConcurrency(options?.concurrency ?? this.getConcurrency());
    const performanceMode = this.getPerformanceMode();
    const maxConcurrency =
      performanceMode === 'high-scale' ? Math.max(2, configuredConcurrency) : configuredConcurrency;
    const total = entries.length;

    let csvFields: ReturnType<typeof extractFieldsFromMetadata> = [];
    try {
      if (!isOfflineModeOn(vscode.workspace.getConfiguration('filemaker'))) {
        csvFields = extractFieldsFromMetadata(
          await this.fmClient.getLayoutMetadata(profile, layout)
        );
      }
    } catch {
      job?.log(
        'warn',
        'Layout metadata unavailable. Read-only columns cannot be identified; CSV values will be sent as strings.'
      );
    }
    if (!csvFields.length)
      job?.log('warn', 'No field types available. CSV values will be sent as strings.');
    if (
      csvFields.some((field) => /^(recordId|modId)$/i.test(field.name)) &&
      entries.some(
        (entry) =>
          entry.sourceFormat === 'csv' && (entry.csvRecordColumn ?? 'recordId') === 'recordId'
      )
    ) {
      throw new Error(
        'Ambiguous CSV: this layout has a recordId or modId field. Export again and keep the reserved __recordId and __modId columns.'
      );
    }
    const skippedColumns = [
      ...new Set(entries.flatMap((entry) => Object.keys(entry.fieldData)))
    ].filter((name) => {
      return readOnlyFieldKind(metadataForField(csvFields, name)) !== undefined;
    });
    const warnings = skippedColumns.map((name) => {
      const kind = readOnlyFieldKind(metadataForField(csvFields, name));
      return `Column ${JSON.stringify(name)}: ${kind === 'calculation' ? 'calculated by FileMaker' : kind === 'container' ? 'use Upload to container' : 'summary field'}; values will be skipped.`;
    });
    for (const warning of warnings) job?.log('warn', warning);
    const rowsWithModId = entries.filter(
      (entry) => entry.modId !== undefined && entry.modId !== ''
    ).length;
    const coverage = {
      rowsWithModId,
      rowsChecked: options?.overwriteChanged ? 0 : rowsWithModId,
      skippedColumns,
      warnings
    };
    job?.log(
      'info',
      `${rowsWithModId} ${rowsWithModId === 1 ? 'row has' : 'rows have'} modId; ${coverage.rowsChecked} ${coverage.rowsChecked === 1 ? 'row' : 'rows'} will be checked for newer changes. ${total - rowsWithModId} ${total - rowsWithModId === 1 ? 'row has' : 'rows have'} no modId.`
    );
    const queue = entries.map((entry) => ({
      ...entry,
      ...(options?.overwriteChanged ? { modId: undefined } : {}),
      fieldData: Object.fromEntries(
        Object.entries(entry.fieldData)
          .filter(([name]) => !skippedColumns.includes(name))
          .map(([name, value]) => {
            if (
              entry.sourceFormat !== 'csv' ||
              fieldType(metadataForField(csvFields, name)?.result) !== 'number' ||
              typeof value !== 'string'
            )
              return [name, value];
            const numeric = numericText(value);
            if (typeof numeric === 'number') return [name, numeric];
            job?.log(
              'warn',
              `Row ${entry.recordId}, field "${name}": number kept as text to avoid changing its value.`
            );
            return [name, value];
          })
      )
    }));
    const seenIds = new Set<string>();
    const duplicates = new Set<BatchUpdateEntry>();
    const duplicateReason =
      'Duplicate recordId in this file; later row skipped. Only the first row with editable values for each record is used.';
    for (const entry of queue) {
      if (Object.keys(entry.fieldData).length === 0) continue;
      if (seenIds.has(entry.recordId)) {
        duplicates.add(entry);
        const warning = `Row ${entry.recordId}: ${duplicateReason}`;
        warnings.push(warning);
        job?.log('warn', warning);
      }
      seenIds.add(entry.recordId);
    }
    if (dryRun) {
      const failures = queue.flatMap((entry) => {
        const reason = duplicates.has(entry)
          ? duplicateReason
          : (recordIdUrlError(entry.recordId) ?? nulTextError(entry.fieldData));
        return reason ? [{ recordId: entry.recordId, reason }] : [];
      });
      return {
        ...coverage,
        dryRun: true,
        total,
        attempted: 0,
        successCount: 0,
        failureCount: failures.length,
        failures
      };
    }

    // Set when the account itself cannot do this (no privilege, rejected credentials): every other
    // record would fail the same way, so the job stops with one clear reason.
    let stoppedReason: string | undefined;
    let completed = 0;
    let successCount = 0;
    let skippedChanged = 0;
    const updatedIds: string[] = [];
    const failures: BatchUpdateResult['failures'] = [];
    const adaptive = new AdaptiveConcurrency({
      initial: configuredConcurrency,
      min: 1,
      max: maxConcurrency,
      targetLatencyMs: performanceMode === 'high-scale' ? 1400 : 900
    });
    const registry = this.circuitBreakerRegistry;
    const breakerName = `batchUpdate:${profile.id}:${layout}`;
    const breaker = new CircuitBreaker({
      failureThreshold: performanceMode === 'high-scale' ? 6 : 4,
      openMs: performanceMode === 'high-scale' ? 6_000 : 4_000,
      onTransition: registry
        ? (transition) => registry.recordTransition(breakerName, transition)
        : undefined
    });
    if (registry) {
      registry.register(breakerName, breaker);
    }

    const inFlight = new Set<Promise<void>>();

    const scheduleNext = (): void => {
      while (
        !job?.isCancellationRequested() &&
        stoppedReason === undefined &&
        queue.length > 0 &&
        inFlight.size < adaptive.getLimit()
      ) {
        stoppedReason = this.getBatchRefusal(true);
        if (stoppedReason !== undefined) {
          job?.log('warn', stoppedReason);
          return;
        }
        if (!breaker.canRequest()) {
          return;
        }

        const next = queue.shift();
        if (!next) {
          return;
        }

        const updatePromise = (
          duplicates.has(next)
            ? Promise.reject(new Error(duplicateReason))
            : this.updateOneWithRetry(profile, layout, next, adaptive, breaker, csvFields, job)
        )
          .then(() => {
            if (Object.keys(next.fieldData).length > 0) {
              successCount += 1;
              updatedIds.push(next.recordId);
            }
          })
          .catch((error) => {
            const stale =
              error instanceof FMClientError &&
              error.code === '306' &&
              !(error instanceof UnconfirmedUpdateError);
            if (stale) skippedChanged += 1;
            failures.push({
              recordId: next.recordId,
              ...(error instanceof FMClientError && error.code ? { code: error.code } : {}),
              reason: stale
                ? 'Changed since the export (someone edited this record). Not updated.'
                : error instanceof UnconfirmedUpdateError
                  ? error.message
                  : error instanceof FMClientError && error.code
                    ? `FileMaker ${error.code}: ${error.message}`
                    : error instanceof Error
                      ? error.message
                      : 'Unknown update failure'
            });
            if (stoppedReason === undefined && stopsTheJob(error)) {
              stoppedReason =
                error instanceof Error ? error.message : 'The account cannot make this change.';
              // Keep the queued ids for the partial result.
            }
          })
          .finally(() => {
            completed += 1;
            if (job) {
              job.reportProgress(
                Math.round((completed / total) * 100),
                `Processed ${completed}/${total}: ${successCount} succeeded, ${failures.length} failed`
              );
            }
          });

        const tracked = updatePromise.finally(() => {
          inFlight.delete(tracked);
        });
        inFlight.add(tracked);
      }
    };

    while (queue.length > 0 || inFlight.size > 0) {
      if (job?.isCancellationRequested() || stoppedReason !== undefined) {
        break;
      }

      scheduleNext();

      if (inFlight.size === 0) {
        if (!breaker.canRequest()) {
          await sleep(300);
          continue;
        }
        break;
      }

      await Promise.race(inFlight);
    }

    // A cancellation stops scheduling; edits already sent must finish before reporting the result.
    await Promise.all(inFlight);

    if (registry) {
      registry.unregister(breakerName);
    }

    return {
      ...coverage,
      skippedReadOnlyRows: entries.length - successCount - failures.length - queue.length,
      skippedChanged,
      dryRun: false,
      total,
      attempted: completed,
      successCount,
      failureCount: failures.length,
      failures,
      updatedIds,
      notAttemptedIds: queue.map((entry) => entry.recordId),
      notAttempted: queue.length,
      ...(stoppedReason !== undefined
        ? { stoppedReason, notAttempted: Math.max(0, total - completed) }
        : {})
    };
  }

  private async updateOneWithRetry(
    profile: ConnectionProfile,
    layout: string,
    entry: BatchUpdateEntry,
    adaptive: AdaptiveConcurrency,
    breaker: CircuitBreaker,
    fields: ReturnType<typeof extractFieldsFromMetadata>,
    job?: JobContext
  ): Promise<void> {
    const invalidRow = recordIdUrlError(entry.recordId) ?? nulTextError(entry.fieldData);
    if (invalidRow) throw new Error(invalidRow);
    if (Object.keys(entry.fieldData).length === 0) return;
    let attempt = 0;
    let lastFailure: unknown;
    let outcomeUnknown = false;

    while (attempt < 3) {
      if (job?.isCancellationRequested())
        throw lastFailure ?? new Error('Update cancelled before it was sent.');
      this.assertBatchAllowed(true);
      const startedAt = Date.now();
      try {
        if (entry.modId !== undefined && entry.modId !== '') {
          await this.fmClient.editRecord(
            profile,
            layout,
            entry.recordId,
            entry.fieldData,
            undefined,
            { modId: entry.modId }
          );
        } else {
          await this.fmClient.editRecord(profile, layout, entry.recordId, entry.fieldData);
        }
        adaptive.recordSuccess(Date.now() - startedAt);
        breaker.recordSuccess();
        return;
      } catch (error) {
        if (outcomeUnknown && error instanceof FMClientError && error.code === '306') {
          if (job?.isCancellationRequested()) throw new UnconfirmedUpdateError();
          try {
            const current = await this.fmClient.getRecord(profile, layout, entry.recordId);
            if (
              Object.entries(entry.fieldData).every(([name, value]) =>
                sameWrittenValue(
                  current.fieldData[name],
                  value,
                  fieldType(metadataForField(fields, name)?.result) === 'number'
                )
              )
            ) {
              adaptive.recordSuccess(Date.now() - startedAt);
              breaker.recordSuccess();
              return;
            }
          } catch {
            /* A failed read cannot settle whether the first write succeeded. */
          }
          throw new UnconfirmedUpdateError();
        }
        lastFailure = error;
        const status = getStatusFromError(error);
        const retryable = isBatchRetryable(error);
        // Only trouble with the connection or the server slows the job down or opens the
        // breaker. A FileMaker answer about one record (locked, validation, no privilege) says
        // nothing about server health.
        if (isServerTrouble(error)) {
          adaptive.recordFailure(status);
          breaker.recordFailure();
        }

        if (job?.isCancellationRequested() || !retryable || attempt >= 2) {
          throw error;
        }

        if (!(error instanceof FMClientError) || error.code === undefined) outcomeUnknown = true;
        const asked = error instanceof FMClientError ? (error.retryAfterMs ?? 0) : 0;
        await sleep(
          Math.max(adaptive.getBackoffDelayMs(attempt, status), Math.min(asked, MAX_RETRY_AFTER_MS))
        );
        attempt += 1;
      }
    }
  }
}

/** Compare reread values without changing the fields or values sent to FileMaker. */
function sameWrittenValue(left: unknown, right: unknown, numeric: boolean): boolean {
  const normalize = (value: unknown): unknown => {
    if (typeof value !== 'string') return value;
    const text = value.replace(/\r\n?/g, '\n');
    if (!numeric) return text;
    const numberText = text.trimEnd();
    // Accept FileMaker's grouped numbers, but keep malformed or unsafe numbers exact.
    return numericText(
      /^[-+]?\d{1,3}(,\d{3})+(\.\d+)?$/.test(numberText) ? numberText.replace(/,/g, '') : numberText
    );
  };
  const leftValue = normalize(left);
  const rightValue = normalize(right);
  // A value kept as text during import can come back as a number. Its exact text must match.
  if (numeric && typeof leftValue === 'number' && typeof rightValue === 'string')
    return String(leftValue) === rightValue;
  if (numeric && typeof leftValue === 'string' && typeof rightValue === 'number')
    return leftValue === String(rightValue);
  return stableStringify(leftValue) === stableStringify(rightValue);
}

class BatchPolicyError extends Error {}

class UnconfirmedUpdateError extends FMClientError {
  public constructor() {
    super(
      'Could not confirm: the first attempt may have succeeded. Reload this record and check its values before trying again.',
      { code: '306' }
    );
  }
}

const MAX_RETRY_AFTER_MS = 60_000;

/**
 * Retry a failed update only when it can succeed later: a connection or gateway problem, HTTP 429
 * or 503 (honouring Retry-After), or a FileMaker answer that clears (a record in use, 301). A
 * FileMaker business error (HTTP 500 with a code) is an answer, not an outage, and is not retried.
 */
function isBatchRetryable(error: unknown): boolean {
  if (!(error instanceof FMClientError)) {
    return false;
  }
  if (error.code === '306') return false;
  if (error.code !== undefined) {
    return error.isRetryable === true;
  }
  return (
    error.isRetryable === true ||
    error.status === 429 ||
    (typeof error.status === 'number' && error.status >= 500)
  );
}

/** Trouble that says something about the server or the connection, not about one record. */
function isServerTrouble(error: unknown): boolean {
  if (!(error instanceof FMClientError)) {
    return true;
  }
  return error.code === undefined || error.code === '956' || error.code === '1701';
}

/**
 * Codes that say the account cannot do this at all (not "this record"): insufficient privileges (9),
 * no privilege to create records (205), no privilege to change the schema (207). Anything else in
 * the privilege group, above all 200 "Record access is denied", can come from a record-level access
 * rule that hides one record and not the next, so it fails that record only.
 */
const ACCOUNT_WIDE_CODES = new Set(['9', '205', '207']);

/** The account cannot do this at all: stop instead of failing every remaining record the same way. */
function stopsTheJob(error: unknown): boolean {
  if (error instanceof BatchPolicyError) return true;
  if (!(error instanceof FMClientError)) {
    return false;
  }
  return (
    (error.code !== undefined && ACCOUNT_WIDE_CODES.has(error.code)) ||
    isCredentialRejection(error.code) ||
    error.fmCategory === 'credentials'
  );
}

export function inferExportFormat(outputPath: string): BatchExportFormat {
  const extension = extname(outputPath).toLowerCase();
  if (extension === '.csv') {
    return 'csv';
  }

  return 'jsonl';
}

/** The shapes a batch update file can be in. */
export type BatchUpdateInputFormat = 'json' | 'csv' | 'jsonl' | 'semicolon-csv';

/**
 * The file is a shape the extension does not read unless the developer says so.
 *
 * A JSONL file is one record per line, and a semicolon-delimited file is a CSV written by a
 * spreadsheet in a locale that uses semicolons. Both are refused by default, because reading a
 * file as the wrong shape loses data silently; the refusal says which shape it looks like, so
 * the developer can choose it.
 */
export class BatchUpdateFormatRefusal extends Error {
  constructor(
    message: string,
    readonly alternative: 'jsonl' | 'semicolon-csv'
  ) {
    super(message);
    this.name = 'BatchUpdateFormatRefusal';
  }
}

export function parseBatchUpdateInput(
  content: string,
  format: BatchUpdateInputFormat
): BatchUpdateEntry[] {
  if (format === 'json' || format === 'csv') {
    if (looksLikeJsonl(content, format === 'json')) {
      throw new BatchUpdateFormatRefusal(
        'This looks like a JSONL file: one record per line.',
        'jsonl'
      );
    }
    if (looksLikeSemicolonCsv(content)) {
      throw new BatchUpdateFormatRefusal(
        'This looks like a semicolon-delimited file.',
        'semicolon-csv'
      );
    }
  }
  if (format === 'json') {
    // A file saved with a byte-order mark is JSON all the same, and every other reading of a
    // file here ignores the mark.
    const parsed = JSON.parse(content.replace(/^\uFEFF/, '')) as unknown;

    if (!Array.isArray(parsed)) {
      // A single record on one line is a JSONL file with one line in it. The developer is asked
      // rather than left with a message that says only that an array was expected. A record
      // spread over several lines is a JSON file, not a JSONL one, and is not offered.
      if (isBatchUpdateEntryLike(parsed) && isOneLine(content)) {
        throw new BatchUpdateFormatRefusal(
          'This looks like a JSONL file with one record.',
          'jsonl'
        );
      }
      throw new Error('Batch update JSON must be an array.');
    }

    return parsed.map((entry) => normalizeBatchUpdateEntry(entry));
  }

  if (format === 'jsonl') {
    // The line number is the line in the file, so a broken line in a long file can be found.
    const lines = content
      .replace(/^\uFEFF/, '')
      .split(/\r?\n/)
      .map((line, index) => ({ line, number: index + 1 }))
      .filter((entry) => entry.line.trim().length > 0);
    return lines.map(({ line, number }) => {
      let value: unknown;
      try {
        value = JSON.parse(line) as unknown;
      } catch (error) {
        throw new Error(
          `Line ${number} of the JSONL file is not JSON: ${(error as Error).message}`,
          { cause: error }
        );
      }
      try {
        return normalizeBatchUpdateEntry(value);
      } catch (error) {
        throw new Error(`Line ${number} of the JSONL file: ${(error as Error).message}`, {
          cause: error
        });
      }
    });
  }

  return parseCsvBatchUpdates(content, format === 'semicolon-csv' ? ';' : ',');
}

function parseCsvBatchUpdates(content: string, delimiter: ',' | ';'): BatchUpdateEntry[] {
  const rows = parseCsv(content.replace(/^\uFEFF/, ''), delimiter);
  if (rows.length === 0) {
    return [];
  }

  const headers = rows[0]?.map(restoreFormulaText);
  if (!headers) {
    return [];
  }
  if (new Set(headers).size !== headers.length)
    throw new Error(
      'Ambiguous CSV: duplicate column names. Export again with unique metadata columns.'
    );
  const reserved = /^(_{2,})recordId$/.exec(headers[0] ?? '');
  const recordColumn = reserved && headers[1] === `${reserved[1]}modId` ? headers[0]! : 'recordId';
  const modColumn = recordColumn === 'recordId' ? 'modId' : `${reserved![1]}modId`;
  if (
    recordColumn === 'recordId' &&
    !(headers[0] === 'recordId' && headers[1] === 'modId') &&
    headers.some((header) => {
      const match = /^(_{2,})recordId$/.exec(header);
      return match && headers.includes(`${match[1]}modId`);
    })
  )
    throw new Error(
      'Ambiguous CSV: keep the two reserved record columns together at the start of the file.'
    );
  const recordIdIndex = headers.indexOf(recordColumn);
  if (recordIdIndex < 0)
    throw new Error(
      'CSV must include a "recordId" column (or reserved __recordId and __modId columns).'
    );

  const lastColumn = headers.length - 1;
  const exportNoteColumn =
    /^_+portalNote \(export information\)$/.test(headers[lastColumn] ?? '') &&
    rows
      .slice(1)
      .every(
        (row) =>
          !row[lastColumn] ||
          row[lastColumn]!.split('; ').every((part) => /^.+: showing \d+ of \d+$/.test(part))
      );
  const entries: BatchUpdateEntry[] = [];

  for (const row of rows.slice(1)) {
    const recordId = row[recordIdIndex]?.trim();
    if (!recordId) {
      continue;
    }

    const fieldData: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    headers.forEach((header, index) => {
      if (
        header === recordColumn ||
        header === modColumn ||
        (index === lastColumn && exportNoteColumn)
      ) {
        return;
      }

      const value = row[index];
      if (value === undefined || value === '') {
        return;
      }

      fieldData[header] = restoreFormulaText(value);
    });

    const modId = row[headers.indexOf(modColumn)]?.trim();
    const entry: BatchUpdateEntry = {
      recordId,
      ...(modId !== undefined && modId !== '' ? { modId } : {}),
      fieldData
    };
    Object.defineProperties(entry, {
      sourceFormat: { value: 'csv' },
      csvRecordColumn: { value: recordColumn }
    });
    entries.push(entry);
  }

  return entries;
}

/**
 * The file holds one line of content.
 *
 * A JSONL file holds one record per line, so a file with a single line is one record. A JSON
 * file spread over several lines is a JSON file and is not a JSONL one.
 */
function isOneLine(content: string): boolean {
  const lines = content
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0);
  return lines.length === 1;
}

/**
 * The value looks like one batch update entry.
 *
 * A JSON file that holds one record is a JSONL file with a single line, and the developer is
 * asked which shape it is rather than told only that an array was expected.
 */
function isBatchUpdateEntryLike(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  return typeof (value as Record<string, unknown>).recordId === 'string';
}

/**
 * The file looks like a spreadsheet's semicolon-delimited columns.
 *
 * The first line has to name a `recordId` column when it is split on semicolons, and must not
 * name one when it is split on commas: a comma-delimited file that holds a semicolon in a value
 * is a comma-delimited file.
 */
function looksLikeSemicolonCsv(content: string): boolean {
  const csv = content.replace(/^\uFEFF/, '');
  if (!csv.includes(';')) return false;
  const hasRecordId = (delimiter: string) => {
    try {
      return (
        parseCsv(csv, delimiter, true)[0]?.some((header) => /^(?:_{2,})?recordId$/.test(header)) ??
        false
      );
    } catch {
      return false;
    }
  };
  return hasRecordId(';') && !hasRecordId(',');
}

function looksLikeJsonl(content: string, requireMultipleLines: boolean): boolean {
  const lines = content
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0);
  if (!lines.length || (requireMultipleLines && lines.length < 2)) return false;
  return lines.every((line) => {
    try {
      const value = JSON.parse(line) as unknown;
      return value !== null && typeof value === 'object' && !Array.isArray(value);
    } catch {
      return false;
    }
  });
}

function parseCsv(content: string, delimiter: string, headerOnly = false): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let value = '';
  let line = 1;
  let rowLine = 1;
  let quoteLine: number | undefined;
  let closedQuote = false;

  const finishCell = () => {
    row.push(value);
    value = '';
    closedQuote = false;
  };
  const finishRow = () => {
    finishCell();
    if (row.some((cell) => cell.trim().length > 0)) {
      const header = rows[0];
      if (
        header &&
        row.length > header.length &&
        row.slice(header.length).some((cell) => cell.trim() !== '')
      ) {
        throw new Error(
          `Line ${rowLine} has more cells than the header. Check for extra separators and put cells that contain a separator in double quotes.`
        );
      }
      rows.push(row);
    }
    row = [];
  };

  for (let i = 0; i < content.length; i += 1) {
    const char = content.charAt(i);
    const next = content[i + 1];
    if (quoteLine !== undefined) {
      if (char === '"' && next === '"') {
        value += '"';
        i += 1;
      } else if (char === '"') {
        quoteLine = undefined;
        closedQuote = true;
      } else {
        value += char;
        if (char === '\n' || (char === '\r' && next !== '\n')) line += 1;
      }
    } else if (char === delimiter) {
      finishCell();
    } else if (char === '\r' || char === '\n') {
      finishRow();
      if (headerOnly && rows.length) return rows;
      if (char === '\r' && next === '\n') i += 1;
      line += 1;
      rowLine = line;
    } else if (closedQuote ? /\S/.test(char) : char === '"' && /\S/.test(value)) {
      throw new Error(
        `This file has a stray quote mark on line ${line}. Put double quotes around the whole cell, leave no text after the closing quote, and double any quote inside the cell ("12"" pipe"). Then try again.`
      );
    } else if (char === '"') {
      value = '';
      quoteLine = line;
    } else if (!closedQuote) {
      value += char;
    } // Whitespace after a closing quote is ignored, like whitespace before an opening one.
  }

  if (quoteLine !== undefined) {
    throw new Error(
      `A cell starts with a double quote on line ${quoteLine} but never closes. Add the closing double quote and try again.`
    );
  }
  if (value.length || row.length || closedQuote) finishRow();
  return rows;
}

function normalizeBatchUpdateEntry(input: unknown): BatchUpdateEntry {
  if (!input || typeof input !== 'object') {
    throw new Error('Batch update entries must be objects.');
  }

  const record = input as Record<string, unknown>;
  const recordId = record.recordId;
  if (typeof recordId !== 'string' || recordId.trim().length === 0) {
    throw new Error('Batch update entries must include a recordId string.');
  }

  const fieldData = record.fieldData;
  if (!fieldData || typeof fieldData !== 'object' || Array.isArray(fieldData)) {
    throw new Error('Batch update entries must include a fieldData object.');
  }

  if (record.modId !== undefined && typeof record.modId !== 'string')
    throw new Error('Batch update modId must be a string.');
  return {
    recordId: recordId.trim(),
    ...(typeof record.modId === 'string' && record.modId.trim() !== ''
      ? { modId: record.modId.trim() }
      : {}),
    fieldData: fieldData as Record<string, unknown>
  };
}

function normalizeMaxRecords(value: number): number {
  if (!Number.isInteger(value) || value <= 0) {
    return 10_000;
  }

  return Math.min(value, 250_000);
}

function normalizePageSize(value: number | undefined, performanceMode: PerformanceMode): number {
  if (!value || !Number.isInteger(value) || value <= 0) {
    return performanceMode === 'high-scale' ? 400 : 100;
  }

  return Math.min(value, performanceMode === 'high-scale' ? 1000 : 500);
}

function clampConcurrency(value: number): number {
  if (!Number.isInteger(value) || value <= 0) {
    return 4;
  }

  return Math.max(1, Math.min(value, 10));
}

function getStatusFromError(error: unknown): number | undefined {
  if (error instanceof FMClientError) {
    return error.status;
  }

  return undefined;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
