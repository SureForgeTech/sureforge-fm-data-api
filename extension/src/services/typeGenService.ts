import type { CancellationToken } from 'vscode';
import { createHash } from 'crypto';
import { constants } from 'fs';
import { lstat, open, readdir, readFile } from 'fs/promises';
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'path';

import {
  GENERATED_MARKER,
  GenerationSkippedError,
  GenerationCancelledError,
  assertSafeOutputFolder,
  isGeneratedFile,
  writeGeneratedFiles
} from './generatedFileWriter';
import {
  hasInvisiblePathCharacter,
  PathConfinementError,
  resolveConfinedFile
} from '../utils/pathConfinement';
import type { FMClient } from './fmClient';
import type { Logger } from './logger';
import type { SchemaService } from './schemaService';
import type {
  ConnectionProfile,
  FileMakerFieldMetadata,
  GeneratedLayoutArtifacts,
  GeneratedSnippetsArtifacts,
  GeneratedTypeScriptClientArtifacts
} from '../types/fm';
import { fieldsForGeneration } from '../utils/generatedFields';
import { hashObject } from '../utils/hash';
import { createNameMap, toPascalCaseIdentifier } from '../utils/nameSanitize';
import { commentText, distinctFileName, snippetPlaceholderText } from '../utils/safeText';

interface TypeGenServiceOptions {
  getOutputDir?: () => string;
  getWorkspaceRoot?: () => string | undefined;
  isWorkspaceTrusted?: () => boolean;
}

export class TypeGenService {
  private readonly getOutputDir: () => string;
  private readonly getWorkspaceRoot: () => string | undefined;
  private readonly isWorkspaceTrusted: () => boolean;

  public constructor(
    private readonly schemaService: SchemaService,
    private readonly fmClient: FMClient,
    private readonly logger: Pick<Logger, 'debug' | 'info' | 'warn' | 'error'>,
    options?: TypeGenServiceOptions
  ) {
    this.getOutputDir = options?.getOutputDir ?? (() => 'filemaker-types');
    this.getWorkspaceRoot = options?.getWorkspaceRoot ?? (() => undefined);
    this.isWorkspaceTrusted = options?.isWorkspaceTrusted ?? (() => true);
  }

  public async generateTypesForLayout(
    profile: ConnectionProfile,
    layout: string,
    fileStem?: string
  ): Promise<GeneratedLayoutArtifacts> {
    return this.generateLayoutTypes(
      profile,
      layout,
      fileStem === undefined ? undefined : { catalogStem: fileStem }
    );
  }

  public async generateTypesForAllLayouts(
    profile: ConnectionProfile,
    token?: Pick<CancellationToken, 'isCancellationRequested'>
  ): Promise<GeneratedLayoutArtifacts[]> {
    if (token?.isCancellationRequested) return [];
    const layouts = await this.fmClient.listLayouts(profile);
    const artifacts: GeneratedLayoutArtifacts[] = [];
    const fileStems = allocateLayoutFileStems(layouts);

    for (const [index, layout] of layouts.entries()) {
      if (token?.isCancellationRequested) break;
      try {
        artifacts.push(
          await this.generateLayoutTypes(profile, layout, catalogNaming(layouts, fileStems, index))
        );
      } catch (error) {
        if (error instanceof GenerationCancelledError || error instanceof GenerationOutputError)
          throw error;
        this.logger.warn('Skipping type generation for layout due to metadata error.', {
          profileId: profile.id,
          layout,
          error
        });
      }
    }

    return artifacts;
  }

  private async generateLayoutTypes(
    profile: ConnectionProfile,
    layout: string,
    naming: FileNaming | undefined
  ): Promise<GeneratedLayoutArtifacts> {
    // The schema comes first: a disabled or unsupported schema refuses before any layout list
    // is requested, and a cached schema (offline mode) never depends on the network.
    const schema = await this.schemaService.getLayoutSchema(profile, layout);
    if (!schema.supported) {
      throw new Error(schema.message ?? 'Schema metadata is not available for this layout.');
    }

    const metadataHash = hashObject(schema.metadata ?? schema.fields);
    const content = this.renderTypeFile(profile, layout, schema.fields, metadataHash);
    const filePath = await this.writeTypeFile(profile, layout, naming, content).catch(
      (error: unknown) => {
        if (error instanceof GenerationCancelledError || error instanceof GenerationSkippedError)
          throw error;
        throw new GenerationOutputError(error instanceof Error ? error.message : String(error), {
          cause: error
        });
      }
    );

    return {
      layout,
      filePath,
      content,
      metadataHash
    };
  }

  /**
   * The server's layout list lets a single layout get the file name the batch would give it.
   * The list is optional: when it cannot be read the name is chosen from the files on disk instead.
   * Offline mode never asks the server, so there the name is always chosen from the files on disk.
   */
  private async namingFromLayoutList(
    profile: ConnectionProfile,
    layout: string
  ): Promise<FileNaming | undefined> {
    if (this.schemaService.isOfflineModeEnabled()) return undefined;
    let listed: string[];
    try {
      listed = await this.fmClient.listLayouts(profile);
      if (!Array.isArray(listed)) return undefined;
    } catch (error) {
      this.logger.debug(
        'Layout list unavailable; naming the type file from the files already on disk.',
        {
          profileId: profile.id,
          layout,
          error
        }
      );
      return undefined;
    }
    // The selected layout is always part of the set, even if the server's list leaves it out.
    const layouts = [...new Set([...listed, layout])];
    return catalogNaming(layouts, allocateLayoutFileStems(layouts), layouts.indexOf(layout));
  }

  public async generateSnippetsForLayout(
    profile: ConnectionProfile,
    layout: string
  ): Promise<GeneratedSnippetsArtifacts> {
    if (!this.isWorkspaceTrusted()) {
      throw new Error('Workspace is untrusted. Snippet generation to files is disabled.');
    }

    const root = this.getWorkspaceRoot();
    if (!root) {
      throw new Error('Open a workspace folder to generate snippets.');
    }

    const filePath = await resolveConfinedWorkspaceFile(
      root,
      'snippets',
      'filemaker-data-api.code-snippets'
    );

    let fieldDescription = '';
    try {
      const schema = await this.schemaService.getLayoutSchema(profile, layout);
      if (schema.supported && schema.fields.length > 0) {
        fieldDescription =
          ' Fields: ' +
          fieldsForGeneration(schema.fields)
            .map(
              (field) =>
                `${field.name}: ${field.result ?? field.type ?? 'unknown'}${field.type ? ` (kind: ${field.type})` : ''}`
            )
            .join('; ');
      }
    } catch (error) {
      this.logger.warn('Field metadata is unavailable for snippet descriptions.', {
        layout,
        error
      });
    }

    const snippets = await this.readExistingSnippets(filePath);
    const keyPrefix = sanitizeSnippetKey(layout);

    snippets[`${keyPrefix} Find Records`] = {
      prefix: `fm find ${layout}`,
      description: `Find ${layout} records via extension client.${fieldDescription}`,
      body: [
        "const result = await vscode.commands.executeCommand('filemakerDataApiTools.runFindJson', {",
        `  profileId: '\${1:${snippetPlaceholderText(profile.id)}}',`,
        `  layout: '\${2:${snippetPlaceholderText(layout)}}'`,
        '});',
        'console.log(result);'
      ]
    };

    snippets[`${keyPrefix} Get Record`] = {
      prefix: `fm get ${layout}`,
      description: `Get ${layout} record by ID via extension client.${fieldDescription}`,
      body: [
        "await vscode.commands.executeCommand('filemakerDataApiTools.getRecordById', {",
        `  profileId: '\${1:${snippetPlaceholderText(profile.id)}}',`,
        `  layout: '\${2:${snippetPlaceholderText(layout)}}'`,
        '});'
      ]
    };

    const content = `// ${GENERATED_MARKER}\n${JSON.stringify(snippets, null, 2)}\n`;
    const skipped = await writeGeneratedFiles([{ path: filePath, content }], root);
    if (skipped.length) throw new GenerationSkippedError(filePath);

    return {
      filePath,
      content
    };
  }

  public async generateTypeScriptClient(
    profile: ConnectionProfile,
    layouts: string[],
    outputDirectory: string
  ): Promise<GeneratedTypeScriptClientArtifacts> {
    if (!this.isWorkspaceTrusted()) {
      throw new Error('Workspace is untrusted. TypeScript client generation to files is disabled.');
    }

    const selectedLayouts = normalizeLayouts(layouts);
    if (selectedLayouts.length === 0) {
      throw new Error('Choose at least one layout to generate a TypeScript client.');
    }

    if (/\.[a-z0-9]+$/i.test(basename(outputDirectory)))
      throw new Error('Choose an output folder, not a file name such as README.md.');
    // path-join disposition: the folder is the one the user picked in the folder picker, so it is the target root of these files.
    const outputDir = resolve(outputDirectory);

    const schemas: GeneratedClientSchema[] = [];
    for (const layout of selectedLayouts) {
      const schema = await this.schemaService.getLayoutSchema(profile, layout);
      if (!schema.supported) {
        throw new Error(
          schema.message ?? `Schema metadata is not available for layout "${layout}".`
        );
      }
      schemas.push({ layout, fields: schema.fields });
    }

    const generatedAt = new Date().toISOString();
    const layoutNames = allocateClientTypeSuffixes(selectedLayouts);
    const typesContent = renderClientTypes(profile, schemas, layoutNames, generatedAt);
    const clientContent = renderClientSource(profile, schemas, layoutNames, generatedAt);
    const readmeContent = renderClientReadme(profile, selectedLayouts, generatedAt);

    // path-join disposition: 'types.ts' is a fixed name inside the picked folder; the write is confined by writeGeneratedFiles.
    const typesPath = resolve(outputDir, 'types.ts');
    // path-join disposition: 'client.ts' is a fixed name inside the picked folder; the write is confined by writeGeneratedFiles.
    const clientPath = resolve(outputDir, 'client.ts');
    // path-join disposition: 'README.md' is a fixed name inside the picked folder; the write is confined by writeGeneratedFiles.
    const readmePath = resolve(outputDir, 'README.md');

    const workspaceRoot = this.getWorkspaceRoot();
    const outputRelative = workspaceRoot ? relative(workspaceRoot, outputDir) : undefined;
    const root =
      outputRelative !== undefined &&
      outputRelative !== '..' &&
      !outputRelative.startsWith(`..${sep}`) &&
      !isAbsolute(outputRelative)
        ? workspaceRoot
        : outputDir;
    const generatedFiles = [
      { path: typesPath, content: typesContent },
      // The client imports the names the types file declares, and the readme shows those
      // names, so neither is written when the types file was skipped.
      { path: clientPath, content: clientContent, requires: [typesPath] },
      { path: readmePath, content: readmeContent, requires: [typesPath] }
    ];
    const skippedPaths = await writeGeneratedFiles(generatedFiles, root);
    if (skippedPaths.length === generatedFiles.length) {
      // Nothing was written: the types file was kept, and the client cannot be built without it.
      throw new GenerationSkippedError(
        typesPath,
        'The client was not written either: it imports the types in that file.'
      );
    }

    return {
      directory: outputDir,
      skippedPaths,
      typesPath,
      clientPath,
      readmePath,
      layouts: selectedLayouts
    };
  }

  private async writeTypeFile(
    profile: ConnectionProfile,
    layout: string,
    naming: FileNaming | undefined,
    content: string
  ): Promise<string> {
    if (!this.isWorkspaceTrusted()) {
      throw new Error('Workspace is untrusted. Type generation to files is disabled.');
    }

    const root = this.getWorkspaceRoot();
    if (!root) {
      throw new Error('Open a workspace folder to generate files.');
    }

    const outputDir = sanitizeRelativeOutputDir(this.getOutputDir());
    const fileFor = (stem: string): Promise<string> =>
      resolveConfinedWorkspaceFile(root, outputDir, 'layouts', `${stem}.ts`);
    const stem = await chooseTypeFileStem(
      layout,
      naming ?? (await this.namingFromLayoutList(profile, layout)),
      fileFor,
      root
    );
    const filePath = await fileFor(stem);

    const skipped = await writeGeneratedFiles([{ path: filePath, content }], root);
    if (skipped.length) throw new GenerationSkippedError(filePath);

    return filePath;
  }

  private renderTypeFile(
    profile: ConnectionProfile,
    layout: string,
    fields: FileMakerFieldMetadata[],
    metadataHash: string
  ): string {
    fields = fieldsForGeneration(fields);
    const timestamp = new Date().toISOString();
    const nameMap = createNameMap(fields.map((field) => field.name));
    const baseName = toPascalCaseIdentifier(layout);
    const fieldDataTypeName = `${baseName}FieldData`;
    const rawFieldTypeName = `${baseName}RawFieldData`;
    const recordTypeName = `${baseName}Record`;
    const findRequestTypeName = `${baseName}FindRequest`;
    const findResponseTypeName = `${baseName}FindResponse`;

    const rawTypeRows = fields.map(renderFieldRow).join('\n');

    const friendlyRows = nameMap.mappings
      .map(
        (mapping) =>
          `${fieldDoc(findField(fields, mapping.rawName))}  ${mapping.friendlyName}?: ${toTsType(findField(fields, mapping.rawName))}; // ${commentText(mapping.rawName)}`
      )
      .join('\n');

    const mapRows = nameMap.mappings
      .map(
        (mapping) =>
          `  ${JSON.stringify(mapping.friendlyName)}: ${JSON.stringify(mapping.rawName)},`
      )
      .join('\n');

    return `/**
 * ${GENERATED_MARKER}
 * AUTO-GENERATED FILE. DO NOT EDIT.
 * Layout SHA-256: ${layoutIdentity(layout)}
 * Generated at: ${timestamp}
 * Profile: ${commentText(profile.name)} (${commentText(profile.id)})
 * Layout: ${commentText(layout)}
 * Metadata hash (sha256): ${metadataHash}
 */

export interface ${rawFieldTypeName} {
${rawTypeRows}
}

export interface ${fieldDataTypeName} {
${friendlyRows}
}

export const ${baseName}FieldNameMap = {
${mapRows}
} as const;

export interface ${recordTypeName} {
  recordId: string;
  modId?: string;
  fieldData: ${rawFieldTypeName};
  portalData?: Record<string, Array<Record<string, unknown>>>;
}

export interface ${findRequestTypeName} {
  query: Array<Partial<${rawFieldTypeName}>>;
  sort?: Array<Record<string, unknown>>;
  limit?: number;
  offset?: number;
}

export interface ${findResponseTypeName} {
  data: ${recordTypeName}[];
  dataInfo?: Record<string, unknown>;
}
`;
  }

  private async readExistingSnippets(path: string): Promise<Record<string, unknown>> {
    let content: string;
    try {
      content = await readFile(path, 'utf8');
    } catch {
      return {};
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(
        content.replace(/^\/\/ Generated by FileMaker Data API Tools\.\r?\n/, '')
      );
    } catch {
      return {};
    }

    if (Array.isArray(parsed)) {
      // A snippet file can also be a list of snippets. The generated ones cannot be added to a
      // list: writing the list back with them in it would drop them, and the file would stop
      // being a list of snippets. It is left as it is, and the user is told why.
      throw new Error(
        `${path} holds a list of snippets. The generated snippets cannot be added to a list, so the file was left as it is. Move the list to a file of its own, or remove it first.`
      );
    }

    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  }
}

/** Filesystem refusals must reach the command, even when generating several layouts. */
class GenerationOutputError extends Error {}

interface GeneratedClientSchema {
  layout: string;
  fields: FileMakerFieldMetadata[];
}

function toTsType(field: FileMakerFieldMetadata | undefined): string {
  if (!field) {
    return 'unknown';
  }

  const type = `${field.result ?? field.type ?? ''}`.toLowerCase();

  if (
    type.includes('number') ||
    type.includes('integer') ||
    type.includes('float') ||
    type.includes('decimal')
  ) {
    return 'number';
  }

  if (type.includes('boolean')) {
    return 'boolean';
  }

  if (type.includes('timestamp') || type.includes('date') || type.includes('time')) {
    return 'string';
  }

  if (type.includes('container')) {
    return 'string';
  }

  if (type.length > 0) {
    return 'string';
  }

  return 'unknown';
}

function fieldDoc(field: FileMakerFieldMetadata | undefined): string {
  const type = String(field?.result ?? field?.type ?? '').toLowerCase();
  if (toTsType(field) === 'number') {
    return '  /** FileMaker numbers beyond 2^53 can lose precision in JavaScript. */\n';
  }
  if (/date|time/.test(type)) {
    return '  /** FileMaker date/time text uses the server locale; parse with that format. */\n';
  }
  if (type.includes('container')) {
    return '  /** Container URL returned by FileMaker. */\n';
  }
  return '';
}

function renderFieldRow(field: FileMakerFieldMetadata): string {
  return `${fieldDoc(field)}  ${JSON.stringify(field.name)}?: ${toTsType(field)};`;
}

function normalizeLayouts(layouts: string[]): string[] {
  const seen = new Set<string>();
  const normalized: string[] = [];

  for (const layout of layouts) {
    // Exactly as the server named it: ` Sales` and `Sales` are different layouts. Only an identical name is listed once.
    const value = layout;
    if (!value.trim() || seen.has(value)) {
      continue;
    }
    seen.add(value);
    normalized.push(value);
  }

  return normalized;
}

function renderClientTypes(
  profile: ConnectionProfile,
  schemas: GeneratedClientSchema[],
  layoutNames: Map<string, string>,
  generatedAt: string
): string {
  const layoutBlocks = schemas.map((schema) => {
    const suffix = typeSuffixForLayout(layoutNames, schema.layout);
    const rows = fieldsForGeneration(schema.fields).map(renderFieldRow).join('\n');

    return `export interface ${suffix}FieldData {
${rows}
}

export type ${suffix}Record = FileMakerRecord<${suffix}FieldData>;

export interface ${suffix}FindRequest {
  query: Array<Partial<${suffix}FieldData>>;
  sort?: Array<Record<string, unknown>>;
  limit?: number;
  offset?: number;
}`;
  });

  const recordMapRows = schemas
    .map(
      (schema) =>
        `  ${JSON.stringify(schema.layout)}: ${typeSuffixForLayout(layoutNames, schema.layout)}Record;`
    )
    .join('\n');
  const fieldDataMapRows = schemas
    .map(
      (schema) =>
        `  ${JSON.stringify(schema.layout)}: ${typeSuffixForLayout(layoutNames, schema.layout)}FieldData;`
    )
    .join('\n');
  const findRequestMapRows = schemas
    .map(
      (schema) =>
        `  ${JSON.stringify(schema.layout)}: ${typeSuffixForLayout(layoutNames, schema.layout)}FindRequest;`
    )
    .join('\n');

  return `/**
 * ${GENERATED_MARKER}
 * AUTO-GENERATED FILE. DO NOT EDIT.
 * Generated at: ${generatedAt}
 * Profile: ${commentText(profile.name)} (${commentText(profile.id)})
 * Layouts: ${schemas.map((schema) => commentText(schema.layout)).join(', ')}
 */

export interface FileMakerMessage {
  code: string;
  message: string;
}

export interface FileMakerRecord<TFieldData> {
  recordId: string;
  modId?: string;
  fieldData: TFieldData;
  portalData?: Record<string, Array<Record<string, unknown>>>;
}

/**
 * Extra options for an edit.
 *
 * \`modId\` is the record's modification id as it was read. When it is given, FileMaker refuses
 * the edit with error 306 if the record has changed since, so a write cannot overwrite someone
 * else's work. A create has no such option: a new record has no earlier version.
 */
export interface FileMakerEditOptions {
  modId?: string;
}

/**
 * A FileMaker script to run with a call, and the parameter to hand it.
 *
 * The names are the Data API's own. A pre-request script runs before the request is evaluated and
 * a pre-sort script before a find's sort. A delete carries no scripts: the Data API has no script
 * parameters on it.
 */
export interface FileMakerScriptOptions {
  script?: string;
  'script.param'?: string;
  'script.prerequest'?: string;
  'script.prerequest.param'?: string;
  'script.presort'?: string;
  'script.presort.param'?: string;
}

/**
 * What a script answered. \`scriptError\` is "0" when the script succeeded; any other value is the
 * script's own error code (3 is "command is invalid"), not a failed request. The pre-request and
 * pre-sort results carry their phase in the name.
 */
export interface FileMakerScriptOutcome {
  scriptResult?: string;
  scriptError?: string;
  'scriptResult.prerequest'?: string;
  'scriptError.prerequest'?: string;
  'scriptResult.presort'?: string;
  'scriptError.presort'?: string;
}

/** The records a find returned, together with what a script attached to the find answered. */
export interface FileMakerFindWithScripts<TRecord> extends FileMakerScriptOutcome {
  data: TRecord[];
  dataInfo?: Record<string, unknown>;
}

/** A record, together with what a script attached to the read answered. */
export interface FileMakerRecordWithScripts<TRecord> extends FileMakerScriptOutcome {
  record: TRecord;
}

/**
 * Extra options for an upload to a container field.
 *
 * \`modId\` is the record's modification id as it was read: when it is given, FileMaker refuses
 * the upload with error 306 if the record has changed since. \`repetition\` selects one repetition
 * of a repeating container field, starting at 1.
 */
export interface FileMakerUploadOptions {
  modId?: string;
  repetition?: number;
}

/**
 * Extra options for a container download.
 *
 * \`maxBytes\` caps the file that is buffered in memory, 64 MiB by default. A larger file is
 * refused with the budget named rather than read.
 */
export interface FileMakerDownloadOptions {
  maxBytes?: number;
}

/** What a container download produced: the bytes, their type, and a name to save them under. */
export interface FileMakerDownloadedFile {
  fileName: string;
  contentType: string;
  content: Uint8Array;
}

${layoutBlocks.join('\n\n')}

export interface LayoutRecordMap {
${recordMapRows}
}

export interface LayoutFieldDataMap {
${fieldDataMapRows}
}

export interface LayoutFindRequestMap {
${findRequestMapRows}
}

export type LayoutName = keyof LayoutRecordMap;
`;
}

function renderClientSource(
  profile: ConnectionProfile,
  schemas: GeneratedClientSchema[],
  layoutNames: Map<string, string>,
  generatedAt: string
): string {
  const imports = schemas
    .flatMap((schema) => {
      const suffix = typeSuffixForLayout(layoutNames, schema.layout);
      return [`${suffix}FieldData`, `${suffix}FindRequest`, `${suffix}Record`];
    })
    .sort();

  const methods = schemas
    .map((schema) =>
      renderLayoutClientMethods(schema.layout, typeSuffixForLayout(layoutNames, schema.layout))
    )
    .join('\n\n');

  return `/**
 * ${GENERATED_MARKER}
 * AUTO-GENERATED FILE. DO NOT EDIT.
 * Generated at: ${generatedAt}
 * Profile: ${commentText(profile.name)} (${commentText(profile.id)})
 */

import type {
  FileMakerEditOptions,
  FileMakerFindWithScripts,
  FileMakerMessage,
  FileMakerRecordWithScripts,
  FileMakerScriptOptions,
  FileMakerScriptOutcome,
  FileMakerDownloadOptions,
  FileMakerDownloadedFile,
  FileMakerUploadOptions,
  ${imports.join(',\n  ')}
} from './types';

export interface FileMakerClientConfig {
  serverUrl: string;
  database: string;
  token: string;
  apiBasePath?: string;
  apiVersionPath?: string;
  fetch?: typeof fetch;
  headers?: Record<string, string>;
}

interface DataApiEnvelope<TResponse> {
  response: TResponse;
  messages: FileMakerMessage[];
}

interface FindResponse<TRecord> extends FileMakerScriptOutcome {
  data: TRecord[];
  dataInfo?: Record<string, unknown>;
}

interface MutateResponse extends FileMakerScriptOutcome {
  recordId?: string;
  modId?: string;
}

export class FileMakerDataApiError extends Error {
  public readonly code: string | undefined;
  public constructor(message: string, public readonly status: number, public readonly messages: FileMakerMessage[]) {
    super(message);
    this.name = 'FileMakerDataApiError';
    this.code = messages[0]?.code;
  }
}

export class FileMakerDataApiClient {
  private readonly fetchImpl: typeof fetch;
  private readonly baseUrl: string;
  private readonly rootUrl: string;

  public constructor(private readonly config: FileMakerClientConfig) {
    this.fetchImpl = config.fetch ?? globalThis.fetch;
    if (!this.fetchImpl) {
      throw new Error('No fetch implementation is available.');
    }

    const serverUrl = trimSlashes(config.serverUrl);
    const apiBasePath = trimSlashes(config.apiBasePath ?? 'fmi/data');
    const apiVersionPath = trimSlashes(config.apiVersionPath ?? 'vLatest');
    this.rootUrl = \`\${serverUrl}/\${apiBasePath}/\${apiVersionPath}\`;
    this.baseUrl = \`\${this.rootUrl}/databases/\${encodeURIComponent(config.database)}\`;
  }

${indent(methods, 2)}

  public async createSession(username: string, password: string): Promise<string> {
    const envelope = await this.request<{ token?: string }>(
      '/sessions',
      {
        method: 'POST',
        headers: { Authorization: basicAuthHeader(username, password) },
        body: JSON.stringify({})
      }
    );
    const token = envelope.response.token;
    if (!token) {
      throw new Error('FileMaker create session response did not include a session token.');
    }
    // The calls that follow are signed in with the new token: it is kept on the config passed to
    // the client.
    this.config.token = token;
    return token;
  }

  public async deleteSession(): Promise<void> {
    const token = this.config.token;
    if (!token) {
      throw new Error('There is no session token to delete. Call createSession first.');
    }
    await this.request<Record<string, never>>(
      \`/sessions/\${encodeURIComponent(token)}\`,
      { method: 'DELETE' }
    );
  }

  public async validateSession(): Promise<void> {
    await this.request<Record<string, never>>(
      '/validateSession',
      { method: 'GET' },
      false,
      this.rootUrl
    );
  }

  /**
   * Download the file a container link points at. The link comes from a record's field value
   * and is treated as untrusted: only a container link on the client's own server is followed,
   * and a redirect is refused rather than followed. An invalid or expired link is reported as
   * one to re-read; nothing is returned in that case.
   *
   * Run this from Node: the streaming route authenticates with the session cookie, and a
   * browser forbids the Cookie header in fetch, so a browser request goes out unauthenticated
   * and is refused.
   */
  public async downloadContainer(
    containerUrl: string,
    options?: FileMakerDownloadOptions
  ): Promise<FileMakerDownloadedFile> {
    const target = resolveContainerUrl(this.config.serverUrl, containerUrl);
    const response = await this.fetchImpl(target.href, {
      headers: { Cookie: \`X-FM-Data-Access-Token=\${this.config.token}\`, ...this.config.headers },
      redirect: 'manual'
    });
    const status = response.status;
    // A redirect is refused: following one could send the session cookie to another server or
    // hand back a sign-in page as the file. Browsers surface a refused redirect as an opaque
    // response; Node answers with the 30x itself.
    if (response.type === 'opaqueredirect' || (status >= 300 && status < 400)) {
      throw new FileMakerDataApiError(
        'The container link is no longer valid (a redirect was refused). Re-read the record to get a current link, then save again.',
        status || 302,
        []
      );
    }
    if (status === 401 || status === 404) {
      throw new FileMakerDataApiError(
        \`The container link is no longer valid (HTTP \${status}). Re-read the record to get a current link, then save again.\`,
        status,
        []
      );
    }
    if (!response.ok) {
      throw new FileMakerDataApiError(
        \`FileMaker Data API request failed (\${status}): \${response.statusText}\`,
        status,
        []
      );
    }
    return {
      fileName: containerFileName(target.href),
      contentType: response.headers.get('content-type') ?? 'application/octet-stream',
      content: await readCapped(response, options?.maxBytes ?? DEFAULT_DOWNLOAD_MAX_BYTES)
    };
  }

  private async request<TResponse>(
    path: string,
    init: RequestInit,
    allowNoRecords = false,
    base: string = this.baseUrl
  ): Promise<DataApiEnvelope<TResponse>> {
    const response = await this.fetchImpl(\`\${base}\${path}\`, {
      ...init,
      headers: {
        // A multipart body carries its own boundary: fetch writes the Content-Type for it.
        ...(typeof FormData !== 'undefined' && init.body instanceof FormData
          ? {}
          : { 'Content-Type': 'application/json' }),
        Authorization: \`Bearer \${this.config.token}\`,
        ...this.config.headers,
        ...init.headers
      }
    });

    const text = await response.text();
    let body: DataApiEnvelope<TResponse> | undefined;
    try {
      body = text ? JSON.parse(text) as DataApiEnvelope<TResponse> : undefined;
    } catch {
      throw new FileMakerDataApiError(
        \`The server did not return Data API JSON (HTTP \${response.status}). Check the server address, API path and any proxy or gateway.\`,
        response.status, []
      );
    }
    const messages = Array.isArray(body?.messages) ? body.messages : [];
    const code = messages[0]?.code;
    if (allowNoRecords && String(code) === '401') {
      return { response: { data: [] } as TResponse, messages };
    }
    if (!response.ok || (code !== undefined && String(code) !== '0')) {
      const message = messages.map((item) => item.message).join('; ') || response.statusText;
      throw new FileMakerDataApiError(\`FileMaker Data API request failed (\${response.status}): \${message}\`, response.status, messages);
    }
    if (!body || !body.response || typeof body.response !== 'object' || !Array.isArray(body.messages)) {
      throw new FileMakerDataApiError(
        \`The server did not return Data API JSON (HTTP \${response.status}). Check the server address, API path and any proxy or gateway.\`,
        response.status, messages
      );
    }

    return body;
  }
}

function trimSlashes(value: string): string {
  return value.replace(/^\\/+|\\/+$/g, '');
}

const SCRIPT_OPTION_KEYS = [
  'script',
  'script.param',
  'script.prerequest',
  'script.prerequest.param',
  'script.presort',
  'script.presort.param'
] as const;

const SCRIPT_OUTCOME_KEYS = [
  'scriptResult',
  'scriptError',
  'scriptResult.prerequest',
  'scriptError.prerequest',
  'scriptResult.presort',
  'scriptError.presort'
] as const;

function scriptBody(options: FileMakerScriptOptions | undefined): Record<string, string> {
  const body: Record<string, string> = {};
  if (!options) return body;
  for (const key of SCRIPT_OPTION_KEYS) {
    const value = options[key];
    if (value !== undefined) body[key] = value;
  }
  return body;
}

function scriptQuery(options: FileMakerScriptOptions | undefined): string {
  const body = scriptBody(options);
  const parts = SCRIPT_OPTION_KEYS
    .filter((key) => body[key] !== undefined)
    .map((key) => encodeURIComponent(key) + '=' + encodeURIComponent(body[key]!));
  return parts.length === 0 ? '' : '?' + parts.join('&');
}

function pickScriptOutcome(response: FileMakerScriptOutcome): FileMakerScriptOutcome {
  const outcome: FileMakerScriptOutcome = {};
  for (const key of SCRIPT_OUTCOME_KEYS) {
    const value = response[key];
    if (value !== undefined) {
      Object.assign(outcome, { [key]: value });
    }
  }
  return outcome;
}

function basicAuthHeader(username: string, password: string): string {
  // Base64 of the UTF-8 "username:password": the Data API's Basic sign-in. TextEncoder and btoa
  // exist in a browser and in Node 18 alike.
  const bytes = new TextEncoder().encode(username + ':' + password);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return 'Basic ' + btoa(binary);
}

const NOT_A_CONTAINER_LINK = 'This value is not a container file link the client can download: ';

/** The file budget of a download when the caller names none: 64 MiB. */
const DEFAULT_DOWNLOAD_MAX_BYTES = 64 * 1024 * 1024;

/**
 * Resolve a container value into a download URL, refusing anything that is not a container
 * link on the client's own server. The value arrives from record data and is treated as
 * untrusted: no other host, no embedded credentials, no link outside the streaming route.
 */
function resolveContainerUrl(serverUrl: string, containerUrl: string): URL {
  const raw = typeof containerUrl === 'string' ? containerUrl.trim() : '';
  const refuse = (reason: string): never => {
    throw new Error(NOT_A_CONTAINER_LINK + reason);
  };
  if (!raw) refuse('the value is empty.');
  if (raw.includes('\\0') || raw.includes('\\\\')) {
    refuse('the link contains control characters or backslashes.');
  }

  let base: URL;
  try {
    base = new URL(serverUrl);
  } catch {
    throw new Error('The client has no usable server address.');
  }

  let target: URL;
  try {
    target = new URL(raw, base);
  } catch {
    return refuse('it is not a URL.');
  }
  if (target.username || target.password) refuse('the link embeds credentials.');
  if (target.protocol !== 'http:' && target.protocol !== 'https:') {
    refuse('only http and https links are read.');
  }
  if (target.protocol !== base.protocol) refuse("it does not use the server's own protocol.");
  if (target.host !== base.host) refuse('it points at another server.');
  if (!/\\/Streaming_SSL\\//i.test(target.pathname)) {
    refuse('it is not on the container streaming route.');
  }
  return target;
}

/**
 * The suggested file name of a container link: the last path segment, decoded and made safe
 * for a file name. Inner dots are part of a name; a name that hides a file or carries no
 * usable text gets a neutral one.
 */
function containerFileName(containerUrl: string): string {
  const segment = (String(containerUrl).split(/[?#]/)[0] ?? '').split('/').pop() ?? '';
  let decoded = segment;
  try {
    decoded = decodeURIComponent(segment);
  } catch {
    /* a malformed escape keeps its literal text */
  }
  const safe = decoded
    .replace(/[^\\w.\\- ()]/g, '_')
    .replace(/^\\.+/, '_')
    .trim();
  return safe.length > 0 && !/^[_.\\- ]+$/.test(safe) ? safe : 'container-file';
}

/**
 * Read the response body with a byte budget. A larger file is refused with the budget named
 * and the reader cancelled, rather than buffered in memory first.
 */
async function readCapped(response: Response, maxBytes: number): Promise<Uint8Array> {
  const reader = response.body?.getReader();
  if (!reader) {
    const data = new Uint8Array(await response.arrayBuffer());
    if (data.byteLength > maxBytes) {
      throw new Error(\`The container file is larger than the downloading budget (\${maxBytes} bytes).\`);
    }
    return data;
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error(\`The container file is larger than the downloading budget (\${maxBytes} bytes).\`);
      }
      chunks.push(value);
    }
  }
  const content = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    content.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return content;
}
`;
}

function renderLayoutClientMethods(layout: string, suffix: string): string {
  const encodedLayout = `\${encodeURIComponent(${JSON.stringify(layout)})}`;

  return `public async find${suffix}(request: ${suffix}FindRequest): Promise<${suffix}Record[]>;
public async find${suffix}(request: ${suffix}FindRequest, options: FileMakerScriptOptions): Promise<FileMakerFindWithScripts<${suffix}Record>>;
public async find${suffix}(request: ${suffix}FindRequest, options?: FileMakerScriptOptions): Promise<${suffix}Record[] | FileMakerFindWithScripts<${suffix}Record>> {
  if (!Array.isArray(request.query) || request.query.length === 0 || request.query.some((criteria) =>
    !criteria || !Object.entries(criteria).some(([field, value]) => field !== 'omit' && value !== '' && value !== null && value !== undefined))) {
    throw new Error('Find criteria are empty. Enter at least one field value to search, or use Get records to list records.');
  }
  const envelope = await this.request<FindResponse<${suffix}Record>>(
    \`/layouts/${encodedLayout}/_find\`,
    {
      method: 'POST',
      body: JSON.stringify(options ? { ...request, ...scriptBody(options) } : request)
    },
    true
  );
  // With script options the records come back together with the script's result; without them
  // the list itself is returned, unchanged.
  return options ? { ...envelope.response } : envelope.response.data;
}

public async get${suffix}(recordId: string): Promise<${suffix}Record>;
public async get${suffix}(recordId: string, options: FileMakerScriptOptions): Promise<FileMakerRecordWithScripts<${suffix}Record>>;
public async get${suffix}(recordId: string, options?: FileMakerScriptOptions): Promise<${suffix}Record | FileMakerRecordWithScripts<${suffix}Record>> {
  const envelope = await this.request<FindResponse<${suffix}Record>>(
    \`/layouts/${encodedLayout}/records/\${encodeURIComponent(recordId)}\${scriptQuery(options)}\`,
    { method: 'GET' }
  );
  const record = envelope.response.data[0];
  if (!record) {
    throw new Error(\`Record not found: \${recordId}\`);
  }
  // With script options the record comes back together with the script's result; without them
  // the record itself is returned, unchanged.
  return options ? { record, ...pickScriptOutcome(envelope.response) } : record;
}

public async create${suffix}(fieldData: Partial<${suffix}FieldData>, options?: FileMakerScriptOptions): Promise<MutateResponse> {
  const envelope = await this.request<MutateResponse>(
    \`/layouts/${encodedLayout}/records\`,
    {
      method: 'POST',
      body: JSON.stringify({ fieldData, ...scriptBody(options) })
    }
  );
  return envelope.response;
}

public async edit${suffix}(
  recordId: string,
  fieldData: Partial<${suffix}FieldData>,
  options?: FileMakerEditOptions & FileMakerScriptOptions
): Promise<MutateResponse> {
  const envelope = await this.request<MutateResponse>(
    \`/layouts/${encodedLayout}/records/\${encodeURIComponent(recordId)}\`,
    {
      method: 'PATCH',
      body: JSON.stringify({
        fieldData,
        // When given, FileMaker refuses the edit (error 306) if the record changed since this
        // modId.
        ...(options?.modId !== undefined ? { modId: options.modId } : {}),
        ...scriptBody(options)
      })
    }
  );
  return envelope.response;
}

public async delete${suffix}(recordId: string): Promise<void> {
  await this.request<Record<string, never>>(
    \`/layouts/${encodedLayout}/records/\${encodeURIComponent(recordId)}\`,
    { method: 'DELETE' }
  );
}

public async upload${suffix}(
  recordId: string,
  field: string,
  file: Blob,
  fileName: string,
  options?: FileMakerUploadOptions
): Promise<void> {
  const repetition = options?.repetition !== undefined ? \`/\${options.repetition}\` : '';
  const modId = options?.modId !== undefined ? \`?modId=\${encodeURIComponent(options.modId)}\` : '';
  const form = new FormData();
  form.append('upload', file, fileName);
  await this.request<Record<string, never>>(
    \`/layouts/${encodedLayout}/records/\${encodeURIComponent(recordId)}/containers/\${encodeURIComponent(field)}\${repetition}\${modId}\`,
    { method: 'POST', body: form }
  );
}

public async runScript${suffix}(script: string, scriptParam?: string): Promise<FileMakerScriptOutcome> {
  const query = scriptParam !== undefined ? '?script.param=' + encodeURIComponent(scriptParam) : '';
  const envelope = await this.request<FileMakerScriptOutcome>(
    \`/layouts/${encodedLayout}/script/\${encodeURIComponent(script)}\` + query,
    { method: 'GET' }
  );
  return envelope.response;
}`;
}

function readmeName(value: string): string {
  const shown = commentText(value);
  let longest = 0;
  for (const match of shown.matchAll(/`+/g)) longest = Math.max(longest, match[0].length);
  const fence = '`'.repeat(longest + 1);
  return `${fence} ${shown} ${fence}`;
}

function renderClientReadme(
  profile: ConnectionProfile,
  layouts: string[],
  generatedAt: string
): string {
  const firstLayout = layouts[0] ?? 'Layout';
  const firstMethod = typeSuffixForLayout(allocateClientTypeSuffixes(layouts), firstLayout);

  return `<!-- ${GENERATED_MARKER} -->
# FileMaker TypeScript Client

Generated at ${generatedAt} for profile ${readmeName(profile.name)}.

## Files

- \`types.ts\` contains interfaces for the selected layout fields and records.
- \`client.ts\` contains typed fetch wrappers for find, get, create, edit, delete, upload, download, session and run-script operations.

## Usage

\`\`\`ts
import { FileMakerDataApiClient } from './client';
import type { ${firstMethod}FieldData } from './types';

const client = new FileMakerDataApiClient({
  serverUrl: 'https://example.filemaker-cloud.com',
  database: '${escapeReadmeString(profile.database)}',
  token: process.env.FM_DATA_API_TOKEN ?? ''
});

const criteria: Partial<${firstMethod}FieldData> = Object.create(null);
// Replace this placeholder with a field on your layout and a non-empty search value.
Object.assign(criteria, { "REPLACE_WITH_A_FIELD_NAME": "REPLACE_WITH_A_SEARCH_VALUE" });
const records = await client.find${firstMethod}({
  query: [criteria],
  limit: 10
});
\`\`\`

Replace the field name and search value above with a field on your layout and the value to search for. A find needs at least one field value.

Selected layouts:

${layouts.map((layout) => `- ${readmeName(layout)}`).join('\n')}

Start request fields with \`Object.create(null)\` as above, especially when a field is named \`constructor\`, \`toString\` or \`hasOwnProperty\`. This keeps those field names separate from JavaScript's built-in object properties.

Numbers are typed as \`number\`. Values beyond JavaScript's safe integer range (2^53 - 1), or with many decimal digits, may lose precision. Keep exact large identifiers or amounts in FileMaker text fields when needed.
Dates, times and timestamps are strings in FileMaker's locale format; they are not JavaScript Date objects. Containers are URL strings. Repeating fields use optional keys such as \`Name(1)\` through the maximum repetition.
An edit can carry the record's \`modId\`: \`await client.edit${firstMethod}('1', { "REPLACE_WITH_A_FIELD_NAME": "REPLACE_WITH_A_VALUE" }, { modId: '7' })\`. FileMaker then refuses the write with error 306 if the record changed since that \`modId\` was read, so a write cannot overwrite someone else's work. The \`modId\` of a record you read is on the record itself, as \`record.modId\`. A create has no such option: a new record has no earlier version.

A call can run a FileMaker script alongside it. Give the script's name and parameter as the Data API names them: \`{ script: 'Tidy', 'script.param': 'a value' }\`, and \`script.prerequest\` or \`script.presort\` with their \`.param\` for the scripts that run before the request is evaluated or sorted. The script's answer comes back with the result: give the options to a find or a get and the call returns the records (or the record) together with \`scriptResult\` and \`scriptError\`; a create or an edit returns them alongside \`recordId\` and \`modId\`. \`scriptError\` is \`"0"\` when the script succeeded, and any other value is the script's own error code (3 is "command is invalid"): the call itself still succeeded. A delete carries no scripts, because the Data API has no script parameters on it.

Run a script on its own with \`runScript\`: \`await client.runScript${firstMethod}('Tidy', 'a parameter')\` answers \`{ scriptResult, scriptError }\`. That route is a GET and takes only \`script.param\`.

Sign in with \`createSession\` and out with \`deleteSession\`: \`await client.createSession(process.env.FM_USERNAME ?? '', process.env.FM_PASSWORD ?? '')\` signs the client in and keeps the token on the config you passed, so the calls that follow carry it. \`deleteSession()\` logs out (the route answers 200 even for a token that is already gone), and \`validateSession()\` resolves while the token is good and throws \`FileMakerDataApiError\` when it is not. The sign-in is the Data API's Basic account sign-in: a Claris ID (FMID) tenant is not covered by the generated client.

Put a file into a container field with \`upload\`: \`await client.upload${firstMethod}('1', 'Photo', blob, 'photo.png', { modId: record.modId })\`. The file goes in the part the Data API names (\`upload\`), and the \`modId\`, when given, refuses to overwrite a container that changed since that version was read (error 306). \`repetition\` selects one repetition of a repeating container field, starting at 1. Take a file back out with \`downloadContainer\`: \`await client.downloadContainer(record.fieldData.Photo)\` answers \`{ fileName, contentType, content }\`. The link comes from the record and is treated as untrusted - only a container link on this server is followed, and a redirect is refused rather than followed. An invalid or expired link is reported as one to re-read, and nothing is returned in that case. \`maxBytes\` caps the file buffered in memory, 64 MiB by default. Run the download from Node: the streaming route authenticates with the session cookie, and a browser forbids the Cookie header in fetch, so a browser request goes out unauthenticated and is refused.

A find with FileMaker code 401 returns an empty array, whatever the HTTP status. Other failures throw \`FileMakerDataApiError\` with \`code\`, \`status\` and \`messages\`. A web page instead of JSON gives an address/proxy check message.

Regenerating this client overwrites these files with a new timestamp.
`;
}

/** Names the generated client files declare themselves; a layout type must not reuse one. */
const RESERVED_CLIENT_TYPE_NAMES = new Set([
  'FileMakerMessage',
  'FileMakerRecord',
  'FileMakerClientConfig',
  'FileMakerDataApiError',
  'FileMakerDataApiClient',
  'FileMakerEditOptions',
  'FileMakerScriptOptions',
  'FileMakerUploadOptions',
  'FileMakerDownloadOptions',
  'FileMakerDownloadedFile',
  'FileMakerScriptOutcome',
  'FileMakerFindWithScripts',
  'FileMakerRecordWithScripts',
  'DataApiEnvelope',
  'FindResponse',
  'MutateResponse',
  'LayoutRecordMap',
  'LayoutFieldDataMap',
  'LayoutFindRequestMap',
  'LayoutName'
]);

/**
 * The type name prefix of each layout (`Sales` gives `SalesFieldData`, `SalesRecord`, `SalesFindRequest`).
 * A layout called `FileMaker` would declare `FileMakerRecord` twice, so a prefix that makes a
 * reserved name gets `Layout` added; all other prefixes stay as they were.
 * The names are settled in raw-name order, so a layout keeps the same names however the
 * layouts were picked: two layouts that differ only in case share one prefix, and the order
 * they were ticked in must not decide which of them gets the plain one.
 */
function allocateClientTypeSuffixes(layouts: string[]): Map<string, string> {
  const ordered = [...new Set(layouts)].sort(compareRawNames);
  const nameMap = createNameMap(ordered);
  const natural = new Map(
    ordered.map((layout): [string, string] => [
      layout,
      toPascalCaseIdentifier(nameMap.rawToFriendly[layout] ?? layout)
    ])
  );
  const used = new Set(natural.values());
  const suffixes = new Map<string, string>();
  for (const [layout, suffix] of natural) {
    let chosen = suffix;
    for (
      let attempt = 1;
      isReservedClientSuffix(chosen) || (chosen !== suffix && used.has(chosen));
      attempt += 1
    ) {
      chosen = `${suffix}Layout${attempt === 1 ? '' : attempt}`;
    }
    used.add(chosen);
    suffixes.set(layout, chosen);
  }
  return suffixes;
}

function isReservedClientSuffix(suffix: string): boolean {
  return ['FieldData', 'Record', 'FindRequest'].some((name) =>
    RESERVED_CLIENT_TYPE_NAMES.has(`${suffix}${name}`)
  );
}

function typeSuffixForLayout(layoutNames: Map<string, string>, layout: string): string {
  return layoutNames.get(layout) ?? toPascalCaseIdentifier(layout);
}

function indent(value: string, spaces: number): string {
  const prefix = ' '.repeat(spaces);
  return value
    .split('\n')
    .map((line) => (line.length > 0 ? `${prefix}${line}` : line))
    .join('\n');
}

function escapeReadmeString(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

function findField(
  fields: FileMakerFieldMetadata[],
  fieldName: string
): FileMakerFieldMetadata | undefined {
  return fields.find((field) => field.name === fieldName);
}

function sanitizeLayoutFileName(layout: string): string {
  const normalized = layout
    .trim()
    .replace(/[^A-Za-z0-9_.-]+/g, '_')
    .replace(/^_+|_+$/g, '');

  return distinctFileName(layout, normalized);
}

/**
 * File names for a batch of layouts, the same whatever order the server lists them in.
 * `Sales` and `sales` are one file on a case-insensitive host (macOS, Windows), so every
 * layout whose sanitized name matches another's, ignoring case, gets a short hash of its raw
 * name; none of them keeps the bare name. A name that does not collide keeps its usual name.
 * A hashed name that still meets a taken name (an explicit layout that looks like a hashed
 * name) gets a numeric suffix, and names are settled in raw-name order, so the result never
 * depends on list order.
 */
function allocateLayoutFileStems(layouts: string[]): string[] {
  const unique = [...new Set(layouts)].sort(compareRawNames);
  const bases = new Map(unique.map((layout) => [layout, sanitizeLayoutFileName(layout)]));
  const groupSizes = new Map<string, number>();
  for (const base of bases.values()) {
    const key = base.toLowerCase();
    groupSizes.set(key, (groupSizes.get(key) ?? 0) + 1);
  }

  const taken = new Set<string>();
  const stems = new Map<string, string>();
  for (const layout of unique) {
    const base = bases.get(layout)!;
    const hash = createHash('sha1').update(layout).digest('hex').slice(0, 8);
    const wanted = (groupSizes.get(base.toLowerCase()) ?? 0) > 1 ? `${base}-${hash}` : base;
    let stem = wanted;
    for (let attempt = 1; taken.has(stem.toLowerCase()); attempt += 1) {
      stem = `${wanted}-${attempt}`;
    }
    taken.add(stem.toLowerCase());
    stems.set(layout, stem);
  }

  return layouts.map((layout) => stems.get(layout)!);
}

/** What the server's layout list decided for one layout, and the names it set aside for the others. */
interface FileNaming {
  catalogStem: string;
  /** Lower-case stems the list gave to other layouts; a fallback name never takes one. */
  reserved?: ReadonlySet<string>;
}

function catalogNaming(layouts: string[], stems: string[], index: number): FileNaming {
  const layout = layouts[index]!;
  return {
    catalogStem: stems[index]!,
    reserved: new Set(
      stems.filter((_, other) => layouts[other] !== layout).map((stem) => stem.toLowerCase())
    )
  };
}

/** Raw names in a fixed order, so a name that is handed out never depends on a list order. */
function compareRawNames(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Names the layout exactly, without putting its text in a comment. The hash covers the JSON form
 * of the raw name, which keeps every UTF-16 code unit: a lone surrogate would otherwise encode as
 * the same replacement bytes whichever one it is.
 */
function layoutIdentity(layout: string): string {
  return createHash('sha256').update(JSON.stringify(layout), 'utf8').digest('hex');
}

type TypeFileOwner = 'absent' | 'exact' | 'other' | 'foreign';

/** Enough to cover the header comment; the identity lines are among its first lines. */
const HEADER_BYTES = 4096;

/** The most numbered names (`Sales-ab12cd34-1` .. `-1000`) tried for one layout. */
const MAX_NUMBERED_STEMS = 1000;

/**
 * Who a type file at `filePath` belongs to, read from at most its first 4 KiB without following a link:
 *  - `absent`: nothing there;
 *  - `exact`: generated by this extension for exactly this layout;
 *  - `other`: generated (in any form the writer recognises), but for another layout or with a header that cannot prove which;
 *  - `foreign`: not generated by this extension (or not a regular file); the writer's own prompt and refusals apply.
 * A header names its layout by SHA-256 of the raw name. An older header only shows the escaped
 * name, which identifies the layout when escaping left the name unchanged.
 */
async function inspectTypeFile(filePath: string, layout: string): Promise<TypeFileOwner> {
  const info = await lstat(filePath).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  });
  if (!info) return 'absent';
  if (!info.isFile()) return 'foreign';

  let header: string | undefined;
  try {
    const handle = await open(filePath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      if ((await handle.stat()).isFile()) {
        const buffer = Buffer.alloc(HEADER_BYTES);
        const { bytesRead } = await handle.read(buffer, 0, HEADER_BYTES, 0);
        header = buffer.toString('utf8', 0, bytesRead);
      }
    } finally {
      await handle.close();
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ELOOP') throw error;
  }
  if (header === undefined || !isGeneratedFile(header)) return 'foreign';
  // The writer refreshes any generated form unasked, so only this extension's own type-file header can prove a layout.
  if (!header.startsWith(`/**\n * ${GENERATED_MARKER}\n`)) return 'other';

  const lines = header.split('\n');
  const end = lines.indexOf(' */');
  // Without the closing line the last line may be cut short, so it is not read.
  const block = end === -1 ? lines.slice(0, -1) : lines.slice(0, end);
  for (const line of block) {
    const identity = /^ \* Layout SHA-256: ([0-9a-f]{64})$/.exec(line);
    if (identity) return identity[1] === layoutIdentity(layout) ? 'exact' : 'other';
  }
  const shown = block.find((line) => line.startsWith(' * Layout: '));
  return shown === ` * Layout: ${layout}` && commentText(layout) === layout ? 'exact' : 'other';
}

/**
 * The file name for one layout's type file.
 *  1. A file already there that was generated for exactly this layout keeps being updated, at
 *     the list's name or at the plain or hashed name an earlier run may have used, with or
 *     without a number added (whichever numbers exist in the folder, gaps included).
 *  2. Otherwise the list's name (or, with no list, the plain name) if nothing is there. A file
 *     that is not generated stays on that name, so the writer asks before touching it.
 *  3. Otherwise the layout's hashed name, with a number added if that is taken too.
 * A name counts as taken when any file differs from it only by letter case, whatever the host.
 * A generated file for another layout is never chosen and never changed.
 */
async function chooseTypeFileStem(
  layout: string,
  naming: FileNaming | undefined,
  fileFor: (stem: string) => Promise<string>,
  root: string
): Promise<string> {
  const base = sanitizeLayoutFileName(layout);
  const hashed = `${base}-${createHash('sha1').update(layout).digest('hex').slice(0, 8)}`;
  const wanted = naming?.catalogStem ?? base;
  const reserved = naming?.reserved ?? new Set<string>();

  const folder = dirname(await fileFor(wanted));
  await assertSafeOutputFolder(folder, root);
  const names = (
    await readdir(folder).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return [];
      throw error;
    })
  ).map((name) => name.toLowerCase());
  const present = new Set(names);
  const isPresent = (stem: string): boolean => present.has(`${stem}.ts`.toLowerCase());

  // A numbered name an earlier run handed out may sit anywhere in the folder (numbers can have gaps,
  // and the list that chose it may be unavailable now), so the numbers come from the files that exist.
  const numberedFor = (prefix: string): string[] => {
    const head = `${prefix}-`.toLowerCase();
    const found = new Set<number>();
    for (const name of names) {
      if (!name.startsWith(head) || !name.endsWith('.ts')) continue;
      const digits = name.slice(head.length, -'.ts'.length);
      if (!/^[1-9][0-9]*$/.test(digits)) continue;
      const number = Number(digits);
      if (Number.isSafeInteger(number)) found.add(number);
    }
    return [...found].sort((a, b) => a - b).map((number) => `${prefix}-${number}`);
  };

  const usual = [wanted, base, hashed];
  const existing = new Set<string>();
  for (const stem of [
    ...usual,
    ...numberedFor(wanted),
    ...numberedFor(base),
    ...numberedFor(hashed)
  ]) {
    if (existing.has(stem.toLowerCase())) continue;
    existing.add(stem.toLowerCase());
    if (!isPresent(stem)) continue;
    if ((await inspectTypeFile(await fileFor(stem), layout)) === 'exact') return stem;
  }

  const numbered = Array.from(
    { length: MAX_NUMBERED_STEMS },
    (_, index) => `${hashed}-${index + 1}`
  );
  for (const stem of [wanted, hashed, ...numbered]) {
    const lower = stem.toLowerCase();
    if (stem !== wanted && reserved.has(lower)) continue;
    if (!isPresent(stem)) {
      const owner = await inspectTypeFile(await fileFor(stem), layout);
      if (owner === 'absent') return stem;
      continue;
    }
    if (stem === wanted && (await inspectTypeFile(await fileFor(stem), layout)) === 'foreign')
      return stem;
  }
  throw new Error(`Could not find a free file name for layout ${JSON.stringify(layout)}.`);
}

function sanitizeSnippetKey(layout: string): string {
  // ` Sales` and `Sales` are different layouts, so they must not share a snippet key (one would replace the other);
  // a name that changes when made safe gets a short hash, as file names do.
  return distinctFileName(layout, layout.replace(/[^\w\s-]+/g, '').trim(), 'Layout');
}

function sanitizeRelativeOutputDir(value: string): string {
  const normalized = value
    .replace(/\\/g, '/')
    .trim()
    .replace(/^\/+|\/+$/g, '');
  // A colon also rules out Windows drive-relative paths such as "D:folder", which are not
  // "absolute" to isAbsolute() but still leave the workspace.
  if (
    hasInvisiblePathCharacter(value) ||
    !normalized ||
    normalized.includes('..') ||
    normalized.includes(':') ||
    isAbsolute(normalized)
  ) {
    return 'filemaker-types';
  }

  return normalized;
}

/**
 * The path of a generated file inside the workspace root. The shared confinement helper proves
 * that the joined path stays inside the root: a name that climbs out with "..", a path that
 * points elsewhere, or a folder that is a symbolic link is refused before anything is written.
 * The path keeps the spelling of the root the caller gave, so the file that is written is the
 * one the caller reports.
 */
export async function resolveConfinedWorkspaceFile(
  root: string,
  ...segments: string[]
): Promise<string> {
  const relativePath = segments.join('/');
  // path-join disposition: guarded by resolveConfinedFile below; the path keeps the root's own spelling.
  const resolved = resolve(root, ...segments);
  const relativeToRoot = relative(root, resolved);
  // One absolute name makes the join leave the root, so the joined path itself is compared with
  // the root and not only the names that were checked.
  if (
    relativeToRoot === '..' ||
    relativeToRoot.startsWith(`..${sep}`) ||
    isAbsolute(relativeToRoot)
  ) {
    throw new PathConfinementError('Refusing to write outside the workspace root.');
  }

  try {
    await resolveConfinedFile(relativePath, root, [root]);
  } catch (error) {
    if (!(error instanceof PathConfinementError)) throw error;
    // A link at the file itself is refused with the wording the writer uses for it; a link in
    // the folders above it is refused with the helper's own message.
    const linked = await lstat(resolved).then(
      (stats) => stats.isSymbolicLink(),
      () => false
    );
    const reason = linked
      ? `Cannot replace ${resolved}: it is not a regular file.`
      : `${error.message} Refusing to write outside the workspace or through a symlink.`;
    throw new PathConfinementError(reason);
  }

  return resolved;
}
