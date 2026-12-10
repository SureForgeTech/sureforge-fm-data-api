import { randomUUID } from 'crypto';

import type * as vscode from 'vscode';

import type { JobContext, JobLogEntry, JobRuntimeState, JobSummary } from '../types/fm';
import { redactString, redactValue } from '../utils/redact';

const JOBS_RECENT_KEY = 'filemaker.jobs.recent';
const DEFAULT_RECENT_LIMIT = 25;
const JOB_LOG_LIMIT = 500;

export interface JobHandle<T = unknown> {
  id: string;
  cancel: () => void;
  getState: () => JobRuntimeState<T>;
}

type JobTask<T> = (context: JobContext) => Promise<T>;
type JobListener = (job: JobRuntimeState) => void;

export class JobRunner {
  private readonly activeJobs = new Map<string, JobRuntimeState>();
  private readonly recentJobs = new Map<string, JobRuntimeState>();
  private summaryWrites = Promise.resolve();
  private readonly jobControllers = new Map<string, AbortController>();
  private readonly listeners = new Set<JobListener>();
  private readonly getRecentLimit: () => number;

  public constructor(
    private readonly workspaceState: vscode.Memento,
    options?: {
      getRecentLimit?: () => number;
    }
  ) {
    this.getRecentLimit = options?.getRecentLimit ?? (() => DEFAULT_RECENT_LIMIT);
  }

  public startJob<T>(name: string, task: JobTask<T>): JobHandle<T> {
    const id = randomUUID();
    const state: JobRuntimeState<T> = {
      id,
      name,
      startedAt: new Date().toISOString(),
      status: 'queued',
      progress: 0,
      logs: Object.freeze([])
    };
    const controller = new AbortController();

    this.activeJobs.set(id, state);
    this.jobControllers.set(id, controller);
    this.emit(state);

    void this.runTask(state, controller, task);

    return {
      id,
      cancel: () => {
        this.cancelJob(id);
      },
      getState: () => ({ ...state })
    };
  }

  public cancelJob(id: string): boolean {
    const controller = this.jobControllers.get(id);
    const state = this.activeJobs.get(id);
    if (!controller || !state || !['queued', 'running'].includes(state.status)) return false;
    state.status = 'cancelling';
    state.details = 'Cancelling; waiting for requests already sent to finish.';
    controller.abort();
    this.emit(state);
    return true;
  }

  public listJobs(): JobRuntimeState[] {
    return Array.from(this.activeJobs.values())
      .map((job) => ({ ...job }))
      .sort((left, right) => right.startedAt.localeCompare(left.startedAt));
  }

  public getRecentSummaries(): JobSummary[] {
    return this.workspaceState.get<JobSummary[]>(JOBS_RECENT_KEY, []);
  }

  public listRecentJobs(): JobSummary[] {
    return this.getRecentSummaries().map((summary) => {
      const job = this.recentJobs.get(summary.id);
      return job ? { ...job } : summary;
    });
  }

  public onDidChange(listener: JobListener): vscode.Disposable {
    this.listeners.add(listener);
    return {
      dispose: () => this.listeners.delete(listener)
    };
  }

  private async runTask<T>(
    state: JobRuntimeState<T>,
    controller: AbortController,
    task: JobTask<T>
  ): Promise<void> {
    state.status = 'running';
    this.emit(state);

    let omittedLogLines = 0;
    const context: JobContext = {
      signal: controller.signal,
      reportProgress: (percent, details) => {
        state.progress = clampProgress(percent);
        if (details) {
          state.details = sanitizeLogMessage(details);
        }
        this.emit(state);
      },
      log: (level, message) => {
        if (state.logs.length < JOB_LOG_LIMIT) {
          const entry: JobLogEntry = {
            timestamp: new Date().toISOString(),
            level,
            message: sanitizeLogMessage(message)
          };
          state.logs = Object.freeze([...state.logs, Object.freeze(entry)]);
        } else {
          omittedLogLines += 1;
          state.logNotice = `${omittedLogLines} more ${omittedLogLines === 1 ? 'line' : 'lines'} not shown`;
        }
        this.emit(state);
      },
      isCancellationRequested: () => controller.signal.aborted
    };

    try {
      const result = await task(context);

      state.result = result;
      if (controller.signal.aborted) {
        state.status = 'cancelled';
        state.details = cancelledDetails(result);
      } else {
        state.status = 'completed';
        state.progress = 100;
        const counts = batchCounts(result);
        if (counts) {
          state.details = `${counts.successCount} succeeded, ${counts.failureCount} failed`;
        }
      }
    } catch (error) {
      if (controller.signal.aborted) {
        state.status = 'cancelled';
        state.details = cancelledDetails(undefined);
      } else {
        state.status = 'failed';
        state.details = error instanceof Error ? sanitizeLogMessage(error.message) : 'Job failed.';
      }
    } finally {
      if (state.details?.startsWith('Cancelling'))
        state.details =
          state.status === 'cancelled' ? cancelledDetails(state.result) : state.status;
      state.finishedAt = new Date().toISOString();
      this.emit(state);
      this.jobControllers.delete(state.id);
      this.summaryWrites = this.summaryWrites
        .then(async () => {
          await this.persistSummary(state);
          this.recentJobs.set(state.id, state);
          const retained = new Set(this.getRecentSummaries().map((job) => job.id));
          for (const id of this.recentJobs.keys()) {
            if (!retained.has(id)) this.recentJobs.delete(id);
          }
          this.activeJobs.delete(state.id);
          this.emit(state);
        })
        .catch(() => {
          // Keep the finished job available in this session if saving the summary fails.
        });
      await this.summaryWrites;
    }
  }

  private async persistSummary(state: JobRuntimeState): Promise<void> {
    const current = this.workspaceState.get<JobSummary[]>(JOBS_RECENT_KEY, []);
    const next: JobSummary[] = [
      {
        id: state.id,
        name: state.name,
        startedAt: state.startedAt,
        finishedAt: state.finishedAt,
        status: state.status,
        progress: state.progress,
        details: state.details,
        result: persistedResult(state.result)
      },
      ...current.filter((item) => item.id !== state.id)
    ].slice(0, normalizeRecentLimit(this.getRecentLimit()));

    await this.workspaceState.update(JOBS_RECENT_KEY, next);
  }

  private emit(job: JobRuntimeState): void {
    const cloned = { ...job };
    for (const listener of this.listeners) {
      listener(cloned);
    }
  }
}

/** Keep full lists in the session, but bound the copy saved across restarts. */
function persistedResult(result: unknown): unknown {
  if (!result || typeof result !== 'object' || Array.isArray(result)) return redactValue(result);
  const saved = { ...result } as Record<string, unknown>;
  for (const key of ['updatedIds', 'notAttemptedIds', 'failures']) {
    const list = saved[key];
    if (Array.isArray(list) && list.length > 1000) {
      saved[key] = list.slice(0, 1000);
      saved[`${key}Truncated`] = true;
    }
  }
  return redactValue(saved);
}

function clampProgress(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }

  return Math.max(0, Math.min(100, Math.round(value)));
}

function normalizeRecentLimit(value: number): number {
  if (!Number.isInteger(value) || value <= 0) {
    return DEFAULT_RECENT_LIMIT;
  }

  return Math.min(200, value);
}

function sanitizeLogMessage(input: string): string {
  return redactString(input);
}

function batchCounts(result: unknown): { successCount: number; failureCount: number } | undefined {
  if (!result || typeof result !== 'object') return undefined;
  const counts = result as { successCount?: unknown; failureCount?: unknown };
  return typeof counts.successCount === 'number' && typeof counts.failureCount === 'number'
    ? (counts as { successCount: number; failureCount: number })
    : undefined;
}

function cancelledDetails(result: unknown): string {
  if (result && typeof result === 'object') {
    if ('attempted' in result && 'total' in result)
      return `Cancelled after ${result.attempted} of ${result.total}`;
    if ('exportedRecords' in result) return 'Cancelled; no file was written';
  }
  return 'Cancelled';
}

export function jobStatusText(job: Pick<JobSummary, 'status' | 'details' | 'result'>): string {
  const counts = batchCounts(job.result);
  if (job.status === 'completed' && counts && counts.failureCount > 0) {
    return `completed with ${counts.failureCount} failed row${counts.failureCount === 1 ? '' : 's'}`;
  }
  return job.status === 'cancelled' ? cancelledDetails(job.result) : job.status;
}
