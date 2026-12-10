import type { Dirent } from 'fs';
import { isPlainJsonFileName } from '../utils/safeText';
import { randomUUID } from 'crypto';
import { lstat, mkdir, readdir, readFile, rename, unlink, writeFile } from 'fs/promises';
import { dirname, join } from 'path';

import * as vscode from 'vscode';

import type { ConnectionProfile } from '../types/fm';
import { assertSafeOutputFolder } from '../services/generatedFileWriter';
import { hashObjectWithAlgorithm } from '../utils/hash';
import { resolveConfinedFile } from '../utils/pathConfinement';
import { isOfflineModeOn } from '../utils/policySetting';

const OFFLINE_CACHE_DIR = '.vscode/filemaker/offline-metadata';
const OFFLINE_INDEX_FILE = 'index.json';
const OFFLINE_SCHEMA_VERSION = 1;
const CACHE_DATA_FILE =
  /^[A-Za-z0-9_.-]*__[A-Za-z0-9_.-]*__\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z(?:-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})?\.json$/;

interface OfflineIndexRecord {
  profileId: string;
  database: string;
  apiBasePath: string;
  apiVersionPath: string;
  layout: string;
  capturedAt: string;
  hash: string;
  fileName: string;
}

interface OfflineIndexDocument {
  schemaVersion: number;
  items: OfflineIndexRecord[];
}

export interface OfflineToggleResult {
  /** What the toggle asked for. */
  requested: boolean;
  /** Offline mode as it is in effect after the change. */
  effective: boolean;
  /** Set when the mode is still on although the toggle asked for off. */
  keptOnBy?: string;
}

interface OfflineModeServiceOptions {
  getWorkspaceRoot?: () => string | undefined;
  getConfiguration?: () => vscode.WorkspaceConfiguration;
  isWorkspaceTrusted?: () => boolean;
}

export class OfflineModeService {
  private cacheWrites = Promise.resolve();
  private readonly getWorkspaceRoot: () => string | undefined;
  private readonly getConfiguration: () => vscode.WorkspaceConfiguration;
  private readonly isWorkspaceTrusted: () => boolean;

  public constructor(
    private readonly logger: Pick<
      {
        warn: (message: string, meta?: unknown) => void;
      },
      'warn'
    >,
    options?: OfflineModeServiceOptions
  ) {
    this.getWorkspaceRoot =
      options?.getWorkspaceRoot ?? (() => vscode.workspace.workspaceFolders?.[0]?.uri.fsPath);
    this.getConfiguration =
      options?.getConfiguration ?? (() => vscode.workspace.getConfiguration('filemaker'));
    this.isWorkspaceTrusted = options?.isWorkspaceTrusted ?? (() => vscode.workspace.isTrusted);
  }

  public isOfflineModeEnabled(): boolean {
    return isOfflineModeOn(this.getConfiguration());
  }

  /**
   * Switches offline mode in the user's own settings. It never writes the workspace scope:
   * that needs an open folder, drops a `.vscode/settings.json` into the repository, and a
   * repository could not loosen the mode anyway (a workspace value only counts when it turns
   * offline mode ON). The result carries the mode that is in effect afterwards, because
   * another setting (a workspace one, or a remote machine's) can keep it on.
   */
  public async toggleOfflineMode(enabled?: boolean): Promise<OfflineToggleResult> {
    const requested = enabled ?? !this.isOfflineModeEnabled();
    await this.getConfiguration().update(
      'offline.mode',
      requested,
      vscode.ConfigurationTarget.Global
    );

    const effective = this.isOfflineModeEnabled();
    const result: OfflineToggleResult = { requested, effective };
    if (effective && !requested) {
      result.keptOnBy = this.findOfflineModeSource();
    }
    return result;
  }

  /** Where an `offline.mode: true` that outlives the user's own switch is coming from. */
  private findOfflineModeSource(): string {
    const inspect = this.getConfiguration().inspect?.<boolean>('offline.mode') as
      | (ReturnType<vscode.WorkspaceConfiguration['inspect']> & {
          globalLocalValue?: boolean;
          globalRemoteValue?: boolean;
        })
      | undefined;
    if (inspect?.workspaceFolderValue === true) {
      return 'the workspace folder settings';
    }
    if (inspect?.workspaceValue === true) {
      return 'the workspace settings';
    }
    if (inspect?.globalRemoteValue === true) {
      return 'the remote machine settings';
    }
    if (inspect?.globalValue === true || inspect?.globalLocalValue === true) {
      return 'your user settings';
    }
    return 'another settings source';
  }

  public cacheLayoutMetadata(
    profile: ConnectionProfile,
    layout: string,
    metadata: Record<string, unknown>
  ): Promise<void> {
    const write = this.cacheWrites.then(() => this.writeLayoutMetadata(profile, layout, metadata));
    this.cacheWrites = write.catch(() => undefined);
    return write;
  }

  private async writeLayoutMetadata(
    profile: ConnectionProfile,
    layout: string,
    metadata: Record<string, unknown>
  ): Promise<void> {
    if (!(await this.ensureCacheDir())) return;

    const hashAlgorithm = this.getConfiguration().get<string>('schema.hashAlgorithm', 'sha256');
    const hash = hashObjectWithAlgorithm(metadata, hashAlgorithm);
    const capturedAt = new Date().toISOString();
    const previousIndex = await this.readIndex(OFFLINE_INDEX_FILE);
    const previousItems = previousIndex?.items ?? [];
    const key = cacheKey(
      profile.id,
      profile.database,
      profile.apiBasePath,
      profile.apiVersionPath,
      layout
    );
    const matchesLayout = (item: OfflineIndexRecord) =>
      cacheKey(
        item.profileId,
        item.database,
        item.apiBasePath,
        item.apiVersionPath,
        item.layout
      ) === key;
    const existing = previousItems.find(matchesLayout);
    let fileName: string;
    if (existing?.hash === hash && (await this.readCachedMetadata(existing))) {
      fileName = existing.fileName;
    } else {
      const stamp = capturedAt.replace(/[:.]/g, '-');
      fileName = `${sanitizeFileName(profile.id)}__${sanitizeFileName(layout)}__${stamp}-${randomUUID()}.json`;
      const payload = {
        schemaVersion: OFFLINE_SCHEMA_VERSION,
        profile: {
          id: profile.id,
          database: profile.database,
          apiBasePath: profile.apiBasePath ?? '/fmi/data',
          apiVersionPath: profile.apiVersionPath ?? 'vLatest'
        },
        layout,
        capturedAt,
        hash,
        hashAlgorithm,
        metadata
      };
      await writeFile(await this.confinedCacheFile(fileName), JSON.stringify(payload, null, 2), {
        encoding: 'utf8',
        flag: 'wx'
      });
    }

    const retained = previousItems.filter((item) => !matchesLayout(item));
    retained.unshift({
      profileId: profile.id,
      database: profile.database,
      apiBasePath: profile.apiBasePath ?? '/fmi/data',
      apiVersionPath: profile.apiVersionPath ?? 'vLatest',
      layout,
      capturedAt,
      hash,
      fileName
    });

    const index: OfflineIndexDocument = {
      schemaVersion: previousIndex?.schemaVersion ?? OFFLINE_SCHEMA_VERSION,
      items: retained.slice(0, 1000)
    };
    const indexPath = await this.confinedCacheFile(OFFLINE_INDEX_FILE);
    const tempIndex = await this.confinedCacheFile(`index-${randomUUID()}.tmp`);
    await writeFile(tempIndex, JSON.stringify(index, null, 2), { encoding: 'utf8', flag: 'wx' });
    try {
      await rename(tempIndex, indexPath);
    } catch (error) {
      await unlink(tempIndex).catch(() => undefined);
      throw error;
    }

    // The previous index may have referenced files that are still recoverable.
    if (!previousIndex) return;

    // Cleanup is best effort: the new data and index are already saved.
    const liveFiles = new Set(index.items.map((item) => item.fileName));
    let entries: Dirent[];
    try {
      entries = await readdir(dirname(indexPath), { withFileTypes: true });
    } catch {
      this.logger.warn('Could not list the offline metadata cache folder to remove old files.');
      return;
    }
    for (const entry of entries) {
      if (!entry.isFile() || !CACHE_DATA_FILE.test(entry.name) || liveFiles.has(entry.name))
        continue;
      try {
        await unlink(await this.confinedCacheFile(entry.name));
      } catch {
        this.logger.warn('Could not remove an old offline metadata cache file.');
      }
    }
  }

  public async getCachedLayoutMetadata(
    profile: ConnectionProfile,
    layout: string
  ): Promise<
    | {
        metadata: Record<string, unknown>;
        hash: string;
        capturedAt: string;
      }
    | undefined
  > {
    if (!this.isWorkspaceTrusted() || !this.getCacheDir()) {
      return undefined;
    }

    const key = cacheKey(
      profile.id,
      profile.database,
      profile.apiBasePath,
      profile.apiVersionPath,
      layout
    );
    const findMatch = async () =>
      (await this.readIndex(OFFLINE_INDEX_FILE))?.items.find(
        (item) =>
          cacheKey(
            item.profileId,
            item.database,
            item.apiBasePath,
            item.apiVersionPath,
            item.layout
          ) === key
      );

    const match = await findMatch();
    if (!match) return undefined;
    const first = await this.readCachedMetadata(match, true);
    if (first !== 'missing') return first;
    // A save for this layout replaced the file after the index was read: follow the new index once.
    const replacement = await findMatch();
    return replacement && replacement.fileName !== match.fileName
      ? this.readCachedMetadata(replacement)
      : undefined;
  }

  private async readCachedMetadata(match: OfflineIndexRecord): Promise<
    | {
        metadata: Record<string, unknown>;
        hash: string;
        capturedAt: string;
      }
    | undefined
  >;
  private async readCachedMetadata(
    match: OfflineIndexRecord,
    reportMissing: true
  ): Promise<
    | {
        metadata: Record<string, unknown>;
        hash: string;
        capturedAt: string;
      }
    | undefined
    | 'missing'
  >;
  private async readCachedMetadata(
    match: OfflineIndexRecord,
    reportMissing = false
  ): Promise<
    | {
        metadata: Record<string, unknown>;
        hash: string;
        capturedAt: string;
      }
    | undefined
    | 'missing'
  > {
    try {
      const file = await this.confinedCacheFile(match.fileName);
      if (!(await lstat(file)).isFile()) return undefined;
      const raw = await readFile(file, 'utf8');
      const parsed = JSON.parse(raw) as {
        metadata?: Record<string, unknown>;
        hash?: string;
        hashAlgorithm?: string;
      };

      if (!parsed.metadata || typeof parsed.metadata !== 'object') {
        return undefined;
      }

      const algorithms =
        parsed.hashAlgorithm === undefined
          ? ['sha256', this.getConfiguration().get<string>('schema.hashAlgorithm', 'sha256')]
          : [parsed.hashAlgorithm];
      const metadata = parsed.metadata;
      const hash = algorithms
        .map((algorithm) => hashObjectWithAlgorithm(metadata, algorithm))
        .find((candidate) => parsed.hash === candidate && match.hash === candidate);
      if (hash === undefined) {
        this.logger.warn('Offline metadata cache hash mismatch; cached metadata was ignored.');
        return undefined;
      }

      return {
        metadata: parsed.metadata,
        hash,
        capturedAt: match.capturedAt
      };
    } catch (error) {
      if (reportMissing && (error as NodeJS.ErrnoException | null)?.code === 'ENOENT')
        return 'missing';
      this.logger.warn('Failed to read offline metadata cache file.', {
        fileName: match.fileName,
        error
      });
      return undefined;
    }
  }

  public async refreshCache(
    profile: ConnectionProfile,
    listLayouts: () => Promise<string[]>,
    loadMetadata: (layout: string) => Promise<Record<string, unknown>>,
    token?: Pick<vscode.CancellationToken, 'isCancellationRequested'>
  ): Promise<{ cached: number; failed: number }> {
    if (!this.isWorkspaceTrusted()) {
      throw new Error('Workspace is untrusted. Offline cache refresh is disabled.');
    }

    const layouts = token?.isCancellationRequested ? [] : await listLayouts();
    let cached = 0;
    let failed = 0;

    for (const layout of layouts) {
      if (token?.isCancellationRequested) break;
      try {
        const metadata = await loadMetadata(layout);
        await this.cacheLayoutMetadata(profile, layout, metadata);
        cached += 1;
      } catch (error) {
        failed += 1;
        this.logger.warn('Failed to refresh offline metadata for layout.', {
          profileId: profile.id,
          layout,
          error
        });
      }
    }

    return { cached, failed };
  }

  public async listCacheEntries(): Promise<OfflineIndexRecord[]> {
    if (!this.getCacheDir()) {
      return [];
    }

    const index = await this.readIndex(OFFLINE_INDEX_FILE);
    return [...(index?.items ?? [])];
  }

  private getCacheDir(): string | undefined {
    const root = this.getWorkspaceRoot();
    if (!root) {
      return undefined;
    }

    return join(root, OFFLINE_CACHE_DIR);
  }

  private async ensureCacheDir(): Promise<string | undefined> {
    if (!this.isWorkspaceTrusted()) {
      return undefined;
    }

    const dir = this.getCacheDir();
    if (!dir) {
      return undefined;
    }

    const root = this.getWorkspaceRoot() as string;
    await assertSafeOutputFolder(dir, root);
    await mkdir(dir, { recursive: true });
    await assertSafeOutputFolder(dir, root);
    try {
      await writeFile(await this.confinedCacheFile('.gitignore'), '*\n!.gitignore\n', {
        encoding: 'utf8',
        flag: 'wx'
      });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    return dir;
  }

  /** A file in the cache folder, proved to have no link anywhere on its path below the workspace root. */
  private async confinedCacheFile(fileName: string): Promise<string> {
    const root = this.getWorkspaceRoot() as string;
    return (await resolveConfinedFile(join(OFFLINE_CACHE_DIR, fileName), root, [root])).path;
  }

  private async readIndex(fileName: string): Promise<OfflineIndexDocument | undefined> {
    try {
      const raw = await readFile(await this.confinedCacheFile(fileName), 'utf8');
      const parsed = JSON.parse(raw) as OfflineIndexDocument;

      if (!Array.isArray(parsed.items)) {
        throw new Error('Invalid offline metadata index.');
      }

      return {
        schemaVersion:
          typeof parsed.schemaVersion === 'number' ? parsed.schemaVersion : OFFLINE_SCHEMA_VERSION,
        items: parsed.items.filter((item): item is OfflineIndexRecord => isOfflineIndexRecord(item))
      };
    } catch {
      return undefined;
    }
  }
}

function isOfflineIndexRecord(value: unknown): value is OfflineIndexRecord {
  if (!value || typeof value !== 'object') {
    return false;
  }

  const item = value as Record<string, unknown>;
  return (
    typeof item.profileId === 'string' &&
    typeof item.database === 'string' &&
    typeof item.apiBasePath === 'string' &&
    typeof item.apiVersionPath === 'string' &&
    typeof item.layout === 'string' &&
    typeof item.capturedAt === 'string' &&
    typeof item.hash === 'string' &&
    isPlainJsonFileName(item.fileName)
  );
}

function cacheKey(
  profileId: string,
  database: string,
  apiBasePath: string | undefined,
  apiVersionPath: string | undefined,
  layout: string
): string {
  return `${profileId}::${database}::${apiBasePath ?? '/fmi/data'}::${apiVersionPath ?? 'vLatest'}::${layout}`;
}

function sanitizeFileName(value: string): string {
  return value.replace(/[^A-Za-z0-9_.-]+/g, '_').slice(0, 80);
}
