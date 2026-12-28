import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import {
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  realpath,
  rename,
  rm,
  rmdir,
  writeFile
} from 'node:fs/promises';
import { hostname } from 'node:os';
import path from 'node:path';
import {
  EMPTY_INTAKE_EMBEDDINGS,
  EMPTY_STAFF_WORKSPACES,
  intakeDefinitionSchema,
  intakeLayout,
  isCatalogueIntakeLayout,
  migrateIntakeSource,
  parseIntakeEmbeddingManifest,
  parseStaffWorkspaceManifest,
  type IntakeDefinition,
  type LayoutDefinition
} from '@fmweb/shared';
import { displayText } from '../ai/aiText';
import type { FmWebEnvironmentProfile } from '../types/fmWeb';
import { assertSafeOutputFolder } from './generatedFileWriter';

const LIMIT = 5;
const META = 'portal.meta.json';
const ACTIVE = 'deployment.json';
const MAX_DEPLOYMENT_BYTES = 16_384;
type Files = Map<string, Buffer>;
type Entry = { version: string; digest: string };
type Destination = Pick<FmWebEnvironmentProfile, 'id' | 'profileId' | 'database' | 'publicUrl'>;
type Contract = Record<'DEPLOY.md' | '.env.example', string>;
export type PublishingForm = { definition: IntakeDefinition; layoutName: string };
type ApproveRelease<T> = (forms: PublishingForm[], runtimeDiffers: boolean) => Promise<T>;
type Operation =
  | {
      kind: 'prepare';
      template: Files;
      formIds: string[];
      approve: ApproveRelease<Contract>;
    }
  | { kind: 'promote'; from: string; template: Files; approve: ApproveRelease<void> }
  | { kind: 'rollback'; template: Files; approve: ApproveRelease<void> };

function invalid(detail?: string): never {
  throw new Error(
    detail
      ? `Invalid portal release data: ${detail}`
      : 'Invalid portal release data or unrecognized files. The destination must contain only its managed release.'
  );
}

export function environmentId(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !/^[a-z][a-z0-9_-]{0,47}$/.test(value) ||
    /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/.test(value)
  ) {
    throw new Error('Use a portable lowercase environment ID.');
  }
  return value;
}

export function publicOrigin(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !/^https:\/\/[^/?#@\\\s]+\/?$/.test(value)) {
    throw new Error('The public URL must be an HTTPS origin.');
  }
  return new URL(value).origin;
}

function versionNumber(value: unknown): number {
  if (
    typeof value !== 'string' ||
    !/^[1-9]\d{0,15}$/.test(value) ||
    !Number.isSafeInteger(Number(value))
  )
    invalid();
  return Number(value);
}

function metadata(bytes: Buffer) {
  const value = JSON.parse(bytes.toString());
  versionNumber(value?.version);
  environmentId(value.environmentId);
  if (
    typeof value.builtAt !== 'string' ||
    new Date(value.builtAt).toISOString() !== value.builtAt ||
    Object.keys(value).length !== 3
  )
    invalid();
  return value as { version: string; builtAt: string; environmentId: string };
}

const json = (value: unknown) => Buffer.from(JSON.stringify(value, null, 2) + '\n');

async function exists(file: string) {
  return lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  });
}

async function read(root: string, file: string, limit = 2 * 1024 * 1024): Promise<Buffer> {
  await assertSafeOutputFolder(path.dirname(file), root);
  if (!(await lstat(file)).isFile()) invalid();
  const handle = await open(
    file,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
  );
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.nlink !== 1 || info.size > limit) invalid();
    const bytes = Buffer.alloc(info.size);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) invalid();
      offset += bytesRead;
    }
    return bytes;
  } finally {
    await handle.close();
  }
}

export async function readPublishingManifest(root: string): Promise<unknown> {
  const file = path.join(root, '.fmweb', 'project.json');
  await assertSafeOutputFolder(path.dirname(file), root);
  if (!(await exists(file))) return {};
  return JSON.parse((await read(root, file)).toString());
}

const runtimeRootFiles = new Set([
  'package.json',
  'package-lock.json',
  'Dockerfile',
  'Dockerfile.dockerignore',
  'npm-shrinkwrap.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'tsconfig.json',
  'next-env.d.ts',
  'next.config.ts',
  'proxy.ts',
  'preview-server.mjs',
  'vitest.config.ts',
  'shared/package.json'
]);

function allowed(name: string) {
  if (
    [META, 'DEPLOY.md', '.env.example', 'workspaces.json', 'intake-embeddings.json'].includes(name)
  )
    return true;
  if (/^intakes\/[a-z][a-z0-9_-]{0,63}\.intake\.json$/.test(name)) return true;
  if (/^intake-layouts\/[a-fA-F0-9-]{36}\.layout\.json$/.test(name)) return true;
  if (!name.startsWith('runtime-next/')) return false;

  const relative = name.slice('runtime-next/'.length);
  if (runtimeRootFiles.has(relative)) return true;
  if (!/^(?:app|lib|public|shared\/src)\//.test(relative)) return false;
  if (!/\.(?:ts|tsx|mts|mjs|js|jsx|css|json|svg|png|ico|woff2?)$/.test(relative)) return false;
  return relative
    .split('/')
    .every(
      (part) =>
        /^[a-zA-Z0-9_[\]()-][a-zA-Z0-9_.[\]()-]*$/.test(part) &&
        !part.endsWith('.') &&
        !/^(?:node_modules|coverage|dist)$/i.test(part) &&
        !/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(part)
    );
}

/**
 * What each saved form in the generated app would contribute to a release: its title, the exact
 * mapped layout the release would use, and its included field count. A form that is not mapped
 * to a FileMaker layout, or that cannot be read, comes back without a layout name.
 */
export async function describeReleaseForms(
  root: string,
  formIds?: readonly string[]
): Promise<
  Array<{
    id: string;
    title: string;
    layoutName?: string;
    scriptName?: string;
    fieldCount?: number;
  }>
> {
  const project = path.join(root, '.fmweb');
  const fromGenerated = formIds !== undefined;
  const source = fromGenerated ? path.join(project, 'generated') : project;
  const intakes = path.join(source, 'intakes');
  if (!formIds) {
    await assertSafeOutputFolder(intakes, root);
    const entries = await readdir(intakes).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    formIds = entries
      .filter((name) => /^[a-z][a-z0-9_-]{0,63}\.intake\.json$/.test(name))
      .sort()
      .map((name) => name.slice(0, -'.intake.json'.length));
  } else if (formIds.length > 50) {
    throw new Error('Cannot publish more than 50 portal definitions at a time.');
  }
  const describe = async (id: string) => {
    try {
      if (!/^[a-z][a-z0-9_-]{0,63}$/.test(id)) return { id, title: id };
      const definition = intakeDefinitionSchema.parse(
        JSON.parse((await read(root, path.join(intakes, `${id}.intake.json`))).toString())
      );
      const layout = migrateIntakeSource(
        definition,
        JSON.parse(
          (
            await read(
              root,
              path.join(
                source,
                fromGenerated ? 'intake-layouts' : 'layouts',
                `${definition.layoutId}.layout.json`
              )
            )
          ).toString()
        )
      );
      const fieldCount = definition.fields.length;
      const scriptName = definition.postSubmitScript?.name;
      try {
        return {
          id,
          title: definition.title,
          layoutName: assertPublishableIntake(definition, layout),
          scriptName,
          fieldCount
        };
      } catch {
        return { id, title: definition.title, scriptName, fieldCount };
      }
    } catch {
      return { id, title: id };
    }
  };
  // Discovery can show more forms than a release can include. Limit reads in flight.
  const forms = [];
  for (const id of new Set(formIds)) forms.push(await describe(id));
  return forms;
}

export function assertPublishableIntake(definition: IntakeDefinition, layout: LayoutDefinition) {
  if (!layout.fmLayoutName?.trim() || isCatalogueIntakeLayout(layout.id)) {
    throw new Error(
      `Cannot publish ${displayText(definition.id)}. Open the form, use Choose FileMaker fields to select its layout and fields, then save it and run Prepare for publishing again. Leave unselected samples out of the bundle.`
    );
  }
  return layout.fmLayoutName;
}

function publishingForms(files: Files): PublishingForm[] {
  const forms: PublishingForm[] = [];
  for (const [name, bytes] of files) {
    if (!name.startsWith('intakes/')) continue;
    const definition = intakeDefinitionSchema.parse(JSON.parse(bytes.toString()));
    if (name !== `intakes/${definition.id}.intake.json` || definition.environmentId !== 'sample')
      invalid();
    const source = files.get(`intake-layouts/${definition.layoutId}.layout.json`) ?? invalid();
    const layout = migrateIntakeSource(definition, JSON.parse(source.toString()));
    const layoutName = assertPublishableIntake(definition, layout);
    intakeLayout(definition, layout);
    forms.push({ definition, layoutName });
  }
  if (!forms.length)
    throw new Error('Save a form with FileMaker fields before preparing a release.');
  return forms;
}

const lockfiles =
  /^(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?)$/i;

async function assertCompleteRuntime(root: string, runtime: string, template: Files) {
  const omitted: string[] = [];
  const shippedDirectories = new Set<string>();
  for (const name of template.keys()) {
    if (!allowed('runtime-next/' + name))
      throw new Error('Unsupported publishing template file: ' + displayText(name));
    for (let dir = path.posix.dirname(name); dir !== '.'; dir = path.posix.dirname(dir)) {
      shippedDirectories.add(dir);
    }
  }
  async function visit(dir: string, prefix = '') {
    await assertSafeOutputFolder(dir, root);
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const name = prefix + entry.name;
      // Host settings, dependency/build output and Git metadata are intentionally outside the bundle.
      if (
        entry.name.toLowerCase().startsWith('.env') ||
        ['node_modules', '.next', '.gitignore', 'tsconfig.tsbuildinfo'].includes(name)
      )
        continue;
      if (entry.isDirectory() && shippedDirectories.has(name))
        await visit(path.join(dir, entry.name), name + '/');
      else if (!template.has(name)) omitted.push(name + (entry.isDirectory() ? '/' : ''));
    }
  }
  await visit(runtime);
  if (omitted.length) {
    const names = omitted
      .sort()
      .slice(0, 20)
      .map((name) => displayText(name))
      .join(', ');
    const more = omitted.length > 20 ? ` (and ${omitted.length - 20} more)` : '';
    throw new Error(
      `Publishing would omit runtime paths ${names}${more}. Move them out of the generated runtime and retry. Use the shipped lockfile for the managed bundle. Keep host-owned dependency changes in a separate copy.`
    );
  }
}

function runtimeDiffers(files: Files, template: Files): boolean {
  const prefix = 'runtime-next/';
  const runtime = [...files].filter(([name]) => name.startsWith(prefix));
  return (
    runtime.length !== template.size ||
    runtime.some(([name, bytes]) => !template.get(name.slice(prefix.length))?.equals(bytes))
  );
}

const CUSTOMER_ENFORCEMENT_FILES = [
  'lib/portal-views.ts',
  'lib/portal-source.ts',
  'lib/filemaker-data-api.ts',
  'lib/customer-session.ts',
  'app/portal/[id]/page.tsx',
  'app/portal/[id]/record/[recordId]/page.tsx',
  'app/api/portal/[id]/route.ts',
  'app/api/portal/[id]/record/[recordId]/route.ts',
  'app/api/portal/[id]/sign-in/route.ts',
  'lib/preview-security.ts',
  'lib/mail.ts',
  'app/portal/[id]/customer-sign-in.tsx',
  'lib/intake-registry.ts',
  'shared/src/index.ts',
  'shared/src/intake.ts'
];

/** Every route that could add or change a record has to be the shipped one. */
const RECORD_USE_FILES = [
  'app/api/intake/[id]/route.ts',
  'app/api/intake/[id]/validate-page/route.ts',
  'app/api/intake/[id]/upload/route.ts',
  'app/api/staff/[id]/route.ts',
  'lib/intake-registry.ts',
  'shared/src/index.ts',
  'shared/src/intake.ts'
];

function reviewableForms(files: Files, template: Files): PublishingForm[] {
  const forms = publishingForms(files);
  const publicBlankFilter = forms.some(({ definition }) =>
    [definition.views?.list, definition.views?.detail].some(
      (view) => view?.access === 'public' && view.filter.some((rule) => rule.equals === '')
    )
  );
  const shippedFilter = template.get('lib/portal-views.ts');
  if (
    publicBlankFilter &&
    (!shippedFilter || !files.get('runtime-next/lib/portal-views.ts')?.equals(shippedFilter))
  ) {
    throw new Error(
      'A public record filter for a blank field needs the current portal filter runtime. Regenerate and prepare the portal before deploying this bundle.'
    );
  }
  if (forms.some(({ definition }) => definition.recordUse)) {
    const different = RECORD_USE_FILES.find((name) => {
      const shipped = template.get(name);
      return !shipped || !files.get('runtime-next/' + name)?.equals(shipped);
    });
    if (different) {
      throw new Error(
        `A page that shows records only needs the shipped portal runtime. Restore ${different}, regenerate, and prepare the portal again.`
      );
    }
  }
  const customerPages = forms.some(
    ({ definition }) =>
      definition.views?.list?.access === 'customer' ||
      definition.views?.detail?.access === 'customer'
  );
  if (customerPages) {
    const different = CUSTOMER_ENFORCEMENT_FILES.find((name) => {
      const shipped = template.get(name);
      return !shipped || !files.get('runtime-next/' + name)?.equals(shipped);
    });
    if (different) {
      throw new Error(
        `Customer record pages need the shipped portal runtime. Restore ${different}, regenerate, and prepare the portal again.`
      );
    }
  }
  return forms;
}

async function prepareFiles(root: string, op: Extract<Operation, { kind: 'prepare' }>) {
  const files: Files = new Map();
  const generated = path.join(root, '.fmweb', 'generated');
  const runtime = path.join(generated, 'runtime-next');
  await assertCompleteRuntime(root, runtime, op.template);
  // The shipped file list selects names. The generated app supplies the operator's bytes.
  for (const [relative, shipped] of op.template) {
    const name = 'runtime-next/' + relative;
    const bytes = await read(root, path.join(generated, name));
    if (lockfiles.test(path.posix.basename(relative)) && !bytes.equals(shipped))
      throw new Error(
        `Publishing cannot verify ${displayText(relative)}. Restore the shipped lockfile and retry.`
      );
    files.set(name, bytes);
  }
  if ([...op.template.keys()].some((name) => lockfiles.test(path.posix.basename(name)))) {
    for (const manifest of ['package.json', 'shared/package.json']) {
      const shipped = op.template.get(manifest);
      if (!shipped || !files.get('runtime-next/' + manifest)?.equals(shipped)) {
        throw new Error(
          `Publishing cannot verify the shipped lockfile with an edited ${displayText(manifest)}. Restore the shipped manifest and retry.`
        );
      }
    }
  }
  for (const required of [
    'package.json',
    'shared/package.json',
    'shared/src/index.ts',
    'app/api/health/route.ts'
  ]) {
    if (!files.has('runtime-next/' + required)) invalid();
  }
  for (const id of op.formIds) {
    const name = 'intakes/' + id + '.intake.json';
    if (!allowed(name)) invalid();
    const bytes = await read(root, path.join(generated, name));
    const form = intakeDefinitionSchema.parse(JSON.parse(bytes.toString()));
    const layout = 'intake-layouts/' + form.layoutId + '.layout.json';
    if (!allowed(layout)) invalid();
    if (!files.has(layout)) files.set(layout, await read(root, path.join(generated, layout)));
    files.set(name, bytes);
  }
  // The publisher-owned workspace manifest: authored at .fmweb/workspaces.json, validated against
  // the exact forms in this release, and shipped at the bundle root beside portal.meta.json.
  const workspaceSource = path.join(root, '.fmweb', 'workspaces.json');
  let workspaceBytes: Buffer;
  const workspaceInfo = await lstat(workspaceSource).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  });
  if (workspaceInfo) {
    workspaceBytes = await read(root, workspaceSource, 65536);
    const parsed = parseStaffWorkspaceManifest(workspaceBytes.toString('utf8'));
    if (!parsed.ok) {
      throw new Error(
        'Cannot publish .fmweb/workspaces.json: check version 1, unique workspace ids, named accounts and restrictedViews.'
      );
    }
    const included = new Set(op.formIds);
    for (const workspace of parsed.manifest.workspaces) {
      for (const viewId of workspace.views) {
        if (!included.has(viewId)) {
          throw new Error(
            `Cannot publish .fmweb/workspaces.json: view ${displayText(viewId)} is not in this release.`
          );
        }
      }
    }
  } else {
    workspaceBytes = Buffer.from(`${JSON.stringify(EMPTY_STAFF_WORKSPACES, null, 2)}\n`);
  }
  files.set('workspaces.json', workspaceBytes);
  // The publisher-owned public intake embedding manifest: authored at .fmweb/intake-embeddings.json,
  // validated against the exact forms in this release, and shipped beside portal.meta.json.
  const embeddingSource = path.join(root, '.fmweb', 'intake-embeddings.json');
  const embeddingInfo = await lstat(embeddingSource).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  });
  let embeddingManifest = EMPTY_INTAKE_EMBEDDINGS;
  if (embeddingInfo) {
    const embeddingBytes = await read(root, embeddingSource, 65536);
    const parsed = parseIntakeEmbeddingManifest(embeddingBytes.toString('utf8'));
    if (!parsed.ok) {
      throw new Error(
        'Cannot publish .fmweb/intake-embeddings.json: use version 1 with 1-20 exact HTTPS origins per form (no wildcards, credentials, paths, queries or fragments).'
      );
    }
    for (const formId of Object.keys(parsed.manifest.intakes)) {
      if (!op.formIds.includes(formId)) {
        throw new Error(
          `Cannot publish .fmweb/intake-embeddings.json: form ${displayText(formId)} is not in this release.`
        );
      }
    }
    embeddingManifest = parsed.manifest;
  }
  files.set(
    'intake-embeddings.json',
    Buffer.from(`${JSON.stringify(embeddingManifest, null, 2)}\n`)
  );
  const contract = await op.approve(
    reviewableForms(files, op.template),
    runtimeDiffers(files, op.template)
  );
  files.set('DEPLOY.md', Buffer.from(contract['DEPLOY.md']));
  files.set('.env.example', Buffer.from(contract['.env.example']));
  return files;
}

function digest(files: Files) {
  const hash = createHash('sha256');
  for (const name of [...files.keys()].sort()) {
    hash.update(name + '\0').update(createHash('sha256').update(files.get(name)!).digest());
  }
  return hash.digest('hex');
}

async function readTree(root: string, directory: string, active = false) {
  const files: Files = new Map();
  async function visit(dir: string, prefix: string) {
    await assertSafeOutputFolder(dir, root);
    const entries = await readdir(dir, { withFileTypes: true });
    if (!entries.length || entries.length > 512 || prefix.length > 256) invalid();
    for (const entry of entries) {
      const name = prefix + entry.name;
      const file = path.join(dir, entry.name);
      if (active && name === ACTIVE) continue;
      if (entry.isDirectory()) {
        await visit(file, name + '/');
      } else {
        if (!entry.isFile() || !allowed(name) || files.size >= 512) invalid();
        files.set(name, await read(root, file));
      }
    }
  }
  await visit(directory, '');
  return files;
}

function parseEntries(items: unknown, unique: boolean): Entry[] {
  if (!Array.isArray(items) || !items.length || items.length > LIMIT) invalid();
  const versions = new Set<string>();
  for (const entry of items) {
    versionNumber(entry?.version);
    if (
      (unique && versions.has(entry.version)) ||
      Object.keys(entry).length !== 2 ||
      typeof entry.digest !== 'string' ||
      !/^[a-f0-9]{64}$/.test(entry.digest)
    )
      invalid();
    versions.add(entry.version);
  }
  return items;
}

async function current(root: string, id: string) {
  const dir = path.join(root, '.fmweb', 'deploy', environmentId(id));
  await assertSafeOutputFolder(dir, root);
  if (!(await exists(dir))) return { dir, history: [] as Entry[], retained: [] as Entry[] };
  const state = JSON.parse(
    (await read(root, path.join(dir, ACTIVE), MAX_DEPLOYMENT_BYTES)).toString()
  );
  if (
    state.environmentId !== id ||
    Object.keys(state).some(
      (key) =>
        !['environmentId', 'profileId', 'database', 'publicUrl', 'history', 'retained'].includes(
          key
        )
    )
  )
    invalid();
  publicOrigin(state.publicUrl);
  if (
    id !== 'default' &&
    (typeof state.profileId !== 'string' ||
      !state.profileId.trim() ||
      typeof state.database !== 'string' ||
      !state.database.trim())
  )
    invalid();
  const history = parseEntries(state.history, false);
  const retained = parseEntries(state.retained, true);
  if (
    history.some(
      (entry) =>
        !retained.some((item) => item.version === entry.version && item.digest === entry.digest)
    )
  )
    invalid();
  // An install or a build run inside the active folder leaves output the bundle never carries.
  // Name it before the walk: the operator moves exactly that and builds in a host copy. Nothing
  // is removed or ignored, and every other integrity check below stays as strict as it was.
  const runtime = path.join(dir, 'runtime-next');
  await assertSafeOutputFolder(runtime, root);
  const buildOutput = (
    await Promise.all(
      ['.next', 'node_modules'].map((name) =>
        lstat(path.join(runtime, name)).then(
          (info) => {
            if (!info.isDirectory() || info.isSymbolicLink()) invalid();
            return 'runtime-next/' + name;
          },
          (error: NodeJS.ErrnoException) => {
            if (error.code === 'ENOENT') return undefined;
            throw error;
          }
        )
      )
    )
  ).filter((name): name is string => name !== undefined);
  if (buildOutput.length) {
    throw new Error(
      `The active release contains build output: ${buildOutput.map((name) => displayText(name)).join(', ')}. ` +
        'Move that build output out of the active folder. If install or build also changed files in the bundle, restore an intact copy of that release before retrying. Build in a separate host copy.'
    );
  }
  const active = await readTree(root, dir, true);
  if (
    metadata(active.get(META) ?? invalid()).version !== history[0]!.version ||
    digest(active) !== history[0]!.digest
  ) {
    // Name the edited file (for example a workspaces.json edited in place) so the operator knows
    // what to restore instead of hitting a generic integrity refusal on every later release.
    const archived = await archive(root, id, history[0]!);
    const changed = [...new Set([...active.keys(), ...archived.keys()])]
      .filter((name) => {
        const activeBytes = active.get(name);
        const archivedBytes = archived.get(name);
        return (
          activeBytes === undefined ||
          archivedBytes === undefined ||
          !activeBytes.equals(archivedBytes)
        );
      })
      .sort();
    invalid(
      changed.length
        ? `the active bundle differs from its archived release in ${changed.map((name) => displayText(name)).join(', ')}. Restore the archived file(s) or prepare a new release; never edit files inside .fmweb/deploy/ directly.`
        : undefined
    );
  }
  return { dir, history, retained };
}

async function archive(root: string, id: string, entry: Entry) {
  versionNumber(entry.version);
  const dir = path.join(root, '.fmweb', 'releases', environmentId(id), entry.version);
  const files = await readTree(root, dir);
  const meta = metadata(files.get(META) ?? invalid());
  if (meta.version !== entry.version || digest(files) !== entry.digest) invalid();
  return files;
}

/** The verified files of the release that is active for an environment. Reads only. */
export async function readActiveRelease(
  workspace: string,
  id = 'default'
): Promise<{ version: string; files: Files; forms: PublishingForm[] } | undefined> {
  const root = await realpath(workspace);
  const { history } = await current(root, id);
  if (!history[0]) return undefined;
  const files = await archive(root, id, history[0]);
  return { version: history[0].version, files, forms: publishingForms(files) };
}

/** A removed or restored generated folder must never reuse an earlier artifact's
 * version, even when the next prepare targets a different environment. */
async function checkNextVersion(stores: string, version: string) {
  for (const env of await readdir(stores, { withFileTypes: true })) {
    if (!env.isDirectory()) continue;
    const versions = await readdir(path.join(stores, env.name), { withFileTypes: true });
    if (
      versions.some(
        (entry) =>
          entry.isDirectory() &&
          /^[1-9]\d*$/.test(entry.name) &&
          Number(entry.name) >= Number(version)
      )
    ) {
      throw new Error(
        'This release version or a later one already exists. Restore the latest generated portal.meta.json.'
      );
    }
  }
}

async function writeTree(dir: string, files: Files) {
  await mkdir(dir);
  for (const [name, bytes] of files) {
    const file = path.join(dir, name);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, bytes, { flag: 'wx' });
  }
}

const lockHost = createHash('sha256').update(hostname()).digest('hex').slice(0, 16);
const recoveryMessage =
  'An interrupted portal release needs inspection. See “Recover an interrupted release” in the FM Web guide.';

async function acquireLock(root: string, lock: string): Promise<string> {
  try {
    await mkdir(lock);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    await assertSafeOutputFolder(lock, root);
    const names = await readdir(lock);
    const owner = names.find((name) =>
      /^owner-[a-f0-9]{16}-[1-9]\d{0,9}-[a-f0-9-]{36}$/.test(name)
    );
    if (!owner) throw new Error(recoveryMessage, { cause: error });
    const [, host, pid] = owner.split('-');
    if (host !== lockHost) throw new Error(recoveryMessage, { cause: error });
    try {
      process.kill(Number(pid), 0);
    } catch (probe) {
      if ((probe as NodeJS.ErrnoException).code !== 'ESRCH' || names.length !== 1)
        throw new Error(recoveryMessage, { cause: probe });
      // Only one contender can remove this unique dead owner's marker. Never remove
      // a replacement lock or discard a transaction interrupted between renames.
      await rm(path.join(lock, owner));
      await rmdir(lock);
      return acquireLock(root, lock);
    }
    throw new Error('Another portal release is in progress. Retry after it finishes.', {
      cause: error
    });
  }
  const owner = path.join(lock, `owner-${lockHost}-${process.pid}-${randomUUID()}`);
  try {
    await writeFile(owner, '', { flag: 'wx' });
    return owner;
  } catch (error) {
    await rmdir(lock);
    throw error;
  }
}

/** Serialize local writers. Stage all replacements on the same filesystem and reverse
 * completed renames on failure. Only verified managed contents enter the discard set. */
export async function changePortalRelease(
  workspace: string,
  destination: Destination | undefined,
  op: Operation
) {
  const root = await realpath(workspace);
  const base = path.join(root, '.fmweb');
  const id = environmentId(destination?.id ?? 'default');
  const settings = destination && {
    profileId: destination.profileId,
    database: destination.database,
    publicUrl: publicOrigin(destination.publicUrl)
  };
  await assertSafeOutputFolder(base, root);
  await mkdir(base, { recursive: true });
  const lock = path.join(base, '.portal-release-lock');
  const owner = await acquireLock(root, lock);
  const transaction = path.join(lock, 'transaction');
  let changing = false;
  let stage: string | undefined;
  const undo: Array<() => Promise<void>> = [];
  async function move(from: string, to: string) {
    if (!changing) {
      await writeFile(transaction, path.basename(stage!), { flag: 'wx' });
      changing = true;
    }
    await rename(from, to);
    undo.push(() => rename(to, from));
  }
  try {
    stage = await mkdtemp(path.join(base, '.portal-release-'));
    const active = await current(root, id);
    const store = path.join(base, 'releases', id);
    await assertSafeOutputFolder(store, root);
    await mkdir(store, { recursive: true });
    await mkdir(path.dirname(active.dir), { recursive: true });
    for (const entry of active.retained) await archive(root, id, entry);
    const generatedMeta = path.join(base, 'generated', META);
    let files: Files;
    if (op.kind === 'prepare') {
      files = await prepareFiles(root, op);
      const previous = (await exists(generatedMeta))
        ? metadata(await read(root, generatedMeta, 16384))
        : undefined;
      const version = String(Number(previous?.version ?? 0) + 1);
      versionNumber(version);
      await checkNextVersion(path.dirname(store), version);
      files.set(META, json({ version, builtAt: new Date().toISOString(), environmentId: id }));
    } else if (op.kind === 'promote') {
      if (op.from === id) invalid();
      const source = await current(root, op.from);
      if (!source.history[0]) throw new Error('Prepare a release in the source environment first.');
      files = await archive(root, op.from, source.history[0]);
    } else {
      if (!active.history[1])
        throw new Error('There is no previous active release to roll back to.');
      files = await archive(root, id, active.history[1]);
    }

    // Review the selected archive while holding the release lock. The destination has
    // its own FileMaker account and database even when the archive was approved elsewhere.
    if (op.kind !== 'prepare')
      await op.approve(reviewableForms(files, op.template), runtimeDiffers(files, op.template));
    const { version } = metadata(files.get(META)!);
    const entry = { version, digest: digest(files) };
    const retained = [entry, ...active.retained.filter((old) => old.version !== version)].slice(
      0,
      LIMIT
    );
    let history = active.history;
    if (op.kind === 'rollback') history = history.slice(1);
    else if (history[0]?.version !== version) {
      history = [
        entry,
        ...history.filter((old) => retained.some((keep) => keep.version === old.version))
      ].slice(0, LIMIT);
    }
    const deployment = json({ environmentId: id, ...settings, history, retained });
    if (deployment.byteLength > MAX_DEPLOYMENT_BYTES)
      throw new Error(`deployment.json exceeds ${MAX_DEPLOYMENT_BYTES} bytes.`);
    const target = path.join(store, version);
    if (await exists(target)) {
      if (
        op.kind === 'prepare' ||
        !active.retained.some((old) => old.version === version && old.digest === entry.digest)
      )
        throw new Error('This release version already exists.');
      await archive(root, id, entry);
    } else {
      await writeTree(path.join(stage, 'archive'), files);
      await move(path.join(stage, 'archive'), target);
    }

    const next = path.join(stage, 'active');
    await writeTree(next, files);
    await writeFile(path.join(next, ACTIVE), deployment);
    const replacements: Files = new Map();
    if (op.kind === 'prepare') {
      replacements.set(generatedMeta, files.get(META)!);
    }
    if (!destination) {
      for (const name of ['DEPLOY.md', '.env.example']) {
        replacements.set(path.join(base, 'deploy', name), files.get(name)!);
      }
    }
    if (replacements.size) {
      let index = 0;
      for (const [targetFile, content] of replacements) {
        const pending = path.join(stage, 'file-' + index);
        await writeFile(pending, content);
        if (await exists(targetFile)) {
          // Both legacy guide paths are managed outputs, including older or edited copies.
          await read(root, targetFile);
          await move(targetFile, pending + '-previous');
        }
        await move(pending, targetFile);
        index++;
      }
    }
    for (const old of active.retained.filter(
      (item) => !retained.some((keep) => keep.version === item.version)
    )) {
      await move(path.join(store, old.version), path.join(stage, 'expired-' + old.version));
    }
    if (active.history.length) await move(active.dir, path.join(stage, 'previous'));
    await move(next, active.dir);
    return { version, directory: active.dir };
  } catch (error) {
    try {
      for (const restore of undo.reverse()) await restore();
    } catch {
      // Keep the backup for manual recovery if a concurrent filesystem change prevents restoration.
      const backup = stage;
      stage = undefined;
      throw new Error('Could not restore the previous release. Backup retained in ' + backup);
    }
    throw error;
  } finally {
    // Cleanup never changes the operation's outcome: a release that happened must be reported,
    // and a release that failed must report why. Whatever cannot be removed stays where it is: a
    // leftover transaction file, owner marker or lock directory is reported by the next
    // operation, and a leftover staging folder is inert and can be deleted.
    const discard = async (run: () => Promise<unknown>): Promise<void> => {
      try {
        await run();
      } catch {
        // left in place; see above
      }
    };
    if (stage || !changing) {
      if (changing) await discard(() => rm(transaction));
      const staging = stage;
      if (staging) await discard(() => rm(staging, { recursive: true, force: true }));
      await discard(() => rm(owner));
      await discard(() => rmdir(lock));
    }
  }
}
