import {
  acceptsNewRecords,
  intakeDefinitionSchema,
  intakeStarters,
  layoutDefinitionSchema,
  stableRecordStringify,
  starterById
} from '@fmweb/shared';
import { FmWebRegistrationService } from '../services/fmWebRegistrationService';
import { FmWebStaffService } from '../services/fmWebStaffService';
import { designerLayoutMetadata, designerPortalMetadata } from '../fmweb/fieldMetadata';
import { containerAppFields, writableAppFields } from '../services/fmWebAppModel';
import { bridgeRouteRefusal } from '../utils/bridgePolicy';
import { readFile } from 'fs/promises';
import path from 'path';
import { displayText } from '../ai/aiText';
import {
  FmWebPreviewProcess,
  previewInstallDescription,
  PREVIEW_DEV_DESCRIPTION
} from '../services/fmWebPreviewProcess';
import * as vscode from 'vscode';

import type { ConnectionProfile } from '../types/fm';
import type { FMClient } from '../services/fmClient';
import { dataApiRoot } from '../services/fmClient/transport';
import type { FmBridgeServer } from '../services/fmBridgeServer';
import { FmWebIntakeService } from '../services/fmWebIntakeService';
import {
  changePortalRelease,
  describeReleaseForms,
  readActiveRelease,
  type PublishingForm
} from '../services/fmWebReleases';
import type { FmWebEnvironmentProfile } from '../types/fmWeb';
import type { FmWebProjectService } from '../services/fmWebProjectService';
import type { FmWebRuntimeGenerator } from '../services/fmWebRuntimeGenerator';
import { GenerationCancelledError, GenerationSkippedError } from '../services/generatedFileWriter';
import type { Logger } from '../services/logger';
import type { ProfileStore } from '../services/profileStore';
import type { SecretStore } from '../services/secretStore';
import { credentialBinding, profileSecretId } from '../utils/credentialBinding';
import { PublishPortalPanel } from '../webviews/publishPortal';
import { TemplateGalleryPanel } from '../webviews/templateGallery';
import { checkPortalAgainstSchema, type PortalSchemaCheck } from '../services/fmWebSchemaCheck';
import {
  accessChecklistMarkdown,
  accountScopeSummary,
  compareAccountScope,
  portalAccessNeeds
} from '../services/fmWebAccessChecklist';
import type { SchemaService } from '../services/schemaService';
import type { SchemaSnapshotStore } from '../services/schemaSnapshotStore';
import type { RoleGuard } from '../enterprise/roleGuard';
import { LayoutModePanel } from '../webviews/layoutMode';
import { chooseAppFolder, createFmWebApp } from './createFmWebApp';
import {
  ensureTrustedWorkspace,
  parseLayoutArg,
  resolveProfileFromArg,
  showCommandError
} from './common';

type PublishingExport = { formIds: string[] };

interface RegisterFmWebProjectCommandDeps {
  context: vscode.ExtensionContext;
  profileStore: ProfileStore;
  fmClient: FMClient;
  schemaService: SchemaService;
  snapshotStore: SchemaSnapshotStore;
  fmWebProjectService: FmWebProjectService;
  fmWebRuntimeGenerator: FmWebRuntimeGenerator;
  fmBridgeServer: FmBridgeServer;
  roleGuard: RoleGuard;
  secretStore: Pick<SecretStore, 'getPassword'>;
  logger: Logger;
  refreshExplorer: () => void;
}

/** The text entries of an object, or undefined when it is not one. */
function stringRecord(value: unknown): Record<string, string> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  return Object.fromEntries(
    Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === 'string')
  );
}

export function registerFmWebProjectCommands(
  deps: RegisterFmWebProjectCommandDeps
): vscode.Disposable[] {
  const {
    context,
    profileStore,
    fmClient,
    schemaService,
    snapshotStore,
    fmWebProjectService,
    fmWebRuntimeGenerator,
    fmBridgeServer,
    roleGuard,
    logger,
    refreshExplorer
  } = deps;

  const intakes = new FmWebIntakeService(fmWebProjectService);
  let preview: FmWebPreviewProcess | undefined;
  let previewStarting = false;
  let appStarting = false;
  context.subscriptions?.push({
    dispose: () => {
      void preview?.dispose().catch(() => undefined);
    }
  });

  /** The saved connection behind a publishing environment, with the database it uses. */
  async function publishingDestination(environment: FmWebEnvironmentProfile) {
    const profile = await profileStore.getProfile(environment.profileId);
    if (!profile) throw new Error('The destination connection profile is unavailable.');
    const database = environment.database ?? profile.database;
    if (!database?.trim()) throw new Error('The destination needs a FileMaker database.');
    const origin = URL.canParse(profile.serverUrl) ? new URL(profile.serverUrl).origin : 'null';
    return {
      profile,
      environment: { ...environment, database },
      profileOrigin: origin === 'null' ? undefined : origin
    };
  }

  /** Prepare for publishing: choose forms, regenerate, check FileMaker, review and write a release. */
  async function prepareRelease(
    starterId: string,
    environment: FmWebEnvironmentProfile | undefined,
    profileOrigin: string | undefined,
    /** Throws when the connection is no longer the one this began with. */
    sameConnection: () => Promise<void> = async () => undefined
  ): Promise<{ version: string; directory: string } | undefined> {
    const root = fmWebProjectService.getWorkspaceRoot()!;
    const formIds = await chooseReleaseForms(root, starterId);
    if (!formIds) return undefined;
    const generated = await vscode.commands.executeCommand<
      PublishingExport | 'portal-data-incomplete' | false | undefined
    >('filemakerDataApiTools.generateFmWebNextApp', { forPublishing: true, formIds });
    if (generated === 'portal-data-incomplete') {
      void vscode.window.showWarningMessage(
        'Publishing was not prepared: the portal data export was not completed. Run Prepare for publishing again and confirm the portal data export.'
      );
      return;
    }
    if (!generated) {
      // A cancelled or failed regenerate leaves the OLD app in place: a fresh deployment
      // guide beside it would read as "ready" for an app that was never updated.
      void vscode.window.showWarningMessage(
        'Publishing was not prepared: the app was not regenerated, so it may still be an older version. Run Prepare for publishing again and confirm the regenerate step.'
      );
      return;
    }
    if (
      generated.formIds.length !== formIds.length ||
      formIds.some((id) => !generated.formIds.includes(id))
    ) {
      void vscode.window.showWarningMessage(
        'Publishing was not prepared: the saved form selection changed during export. Select forms again.'
      );
      return;
    }
    return changePortalRelease(root, environment, {
      kind: 'prepare',
      template: await fmWebRuntimeGenerator.previewTemplateFiles(),
      formIds,
      async approve(forms, runtimeDiffers) {
        // Choosing forms can take long, and the check below reads the saved connection again.
        await sameConnection();
        await verifyPublishingSchema(forms, environment, {
          fmWebProjectService,
          profileStore,
          schemaService,
          snapshotStore
        });
        await approvePublishingMappings(forms, environment, profileOrigin, runtimeDiffers);
        // After the approval, so the account check never speaks over the mapping question.
        await verifyPortalAccountScope(environment, {
          fmWebProjectService,
          profileStore,
          fmClient
        });
        await sameConnection();
        return {
          'DEPLOY.md': deployGuide(starterId, forms),
          '.env.example': deployEnvExample()
        };
      }
    });
  }

  /** The page with the ways to put the portal online. */
  async function openPublishPage(starterId: string): Promise<void> {
    const root = fmWebProjectService.getWorkspaceRoot();
    if (!root) {
      throw new Error('Open the project folder that holds your portal first.');
    }
    let environment: FmWebEnvironmentProfile | undefined;
    let profileOrigin: string | undefined;
    let chosen: ConnectionProfile | undefined;
    const environments = await fmWebProjectService.publishingEnvironments();
    if (environments.length) {
      const picked = await vscode.window.showQuickPick(
        environments.map((item) => ({
          label: item.name,
          description: item.id,
          environment: item
        })),
        { title: 'Which environment do you want to publish?', ignoreFocusOut: true }
      );
      if (!picked) return;
      const destination = await publishingDestination(picked.environment);
      ({ environment, profileOrigin, profile: chosen } = destination);
      // The layouts are checked with the connection, so it must open the file the website will use.
      if (destination.environment.database !== destination.profile.database) {
        throw new Error(
          `${picked.environment.name} publishes to the file ${destination.environment.database}, but its connection opens ${destination.profile.database}, so its layouts cannot be checked. Save a connection for ${destination.environment.database} and select it for this environment.`
        );
      }
    }
    const project = await fmWebProjectService.readProjectConfig();
    const profileId =
      environment?.profileId ?? project?.activeProfileId ?? profileStore.getActiveProfileId();
    // Read once, so the page, the checks and the release all mean the same file.
    const profile = chosen ?? (profileId ? await profileStore.getProfile(profileId) : undefined);
    const direct = profile?.authMode === 'direct' && URL.canParse(profile.serverUrl);
    const targetOf = (item: typeof profile) => item && credentialBinding(item);
    // The layouts are checked with the active connection, so it must stay the one on the page.
    const sameConnection = async () => {
      const now = await fmWebProjectService.readProjectConfig();
      const current =
        environment?.profileId ?? now?.activeProfileId ?? profileStore.getActiveProfileId();
      const saved = current ? await profileStore.getProfile(current) : undefined;
      if (current !== profileId || targetOf(saved) !== targetOf(profile)) {
        throw new Error(
          'The FileMaker connection changed while this page was open. Select Publish again from FileMaker: Start Here to use the new one.'
        );
      }
    };
    PublishPortalPanel.show(context, {
      root,
      site: environment?.id ?? 'default',
      siteLabel: environment?.name,
      connection: direct
        ? {
            name: profile.name,
            server: new URL(profile.serverUrl).host,
            dataApiUrl: dataApiRoot(profile),
            database: environment?.database ?? profile.database,
            username: profile.username ?? '',
            password: () => deps.secretStore.getPassword(profileSecretId(profile))
          }
        : undefined,
      prepare: async () => {
        await sameConnection();
        const approved = await prepareRelease(
          starterId,
          environment,
          profileOrigin,
          sameConnection
        );
        if (!approved) return undefined;
        const active = await readActiveRelease(root, environment?.id);
        // Another window can prepare, promote or roll back in between.
        if (active?.version !== approved.version) {
          throw new Error(
            'Another version was prepared for this portal at the same time, so nothing was published. Publish again to approve the one you want.'
          );
        }
        return {
          version: active.version,
          files: active.files,
          forms: active.forms.map(({ definition }) => ({
            id: definition.id,
            title: definition.title
          }))
        };
      },
      isOffline: () => roleGuard.isOfflineModeEnabled(),
      logger
    });
  }

  return [
    vscode.commands.registerCommand(
      'filemakerDataApiTools.publishPortal',
      async (arg?: unknown) => {
        if (!(await ensureTrustedWorkspace('Publishing a portal'))) return;
        try {
          await openPublishPage(buildPortalPreset(arg)?.starterId ?? '');
        } catch (error) {
          await showCommandError(error, {
            fallbackMessage: 'Could not open the publish page.',
            logger,
            logMessage: 'Publish Your Portal failed.'
          });
        }
      }
    ),
    vscode.commands.registerCommand(
      'filemakerDataApiTools.chooseTemplate',
      async (arg?: unknown) => {
        try {
          if (!fmWebProjectService.getWorkspaceRoot()) {
            await chooseAppFolder(context, 'templates');
            return;
          }
          if (!(await ensureTrustedWorkspace('Choosing a template'))) return;
          const intakes = new FmWebIntakeService(fmWebProjectService);
          TemplateGalleryPanel.show(
            context,
            {
              listProfiles: () => profileStore.listProfiles(),
              listLayouts: (profile) => fmClient.listLayouts(profile),
              readLayout: (profile, layout) =>
                fmClient.getLayoutMetadata(profile, layout, { recordHistory: false }),
              isSaved: async (id) => {
                try {
                  await intakes.definitionPathForEdit(id);
                  return true;
                } catch {
                  return false;
                }
              },
              logger
            },
            parseLayoutArg(arg).profileId,
            profileStore.getActiveProfileId()
          );
        } catch (error) {
          await showCommandError(error, {
            fallbackMessage: 'Could not open the templates.',
            logger,
            logMessage: 'Choose a Template failed.'
          });
        }
      }
    ),
    vscode.commands.registerCommand(
      'filemakerDataApiTools.createFmWebApp',
      async (arg: unknown) => {
        if (appStarting) return;
        appStarting = true;
        try {
          const layoutArg = parseLayoutArg(arg);
          await createFmWebApp(
            {
              context,
              project: fmWebProjectService,
              generator: fmWebRuntimeGenerator,
              profileStore,
              fmClient,
              snapshotStore,
              logger
            },
            arg && typeof arg === 'object'
              ? {
                  source:
                    'source' in arg &&
                    (arg.source === 'filemaker' ||
                      arg.source === 'draft' ||
                      arg.source === 'sample')
                      ? arg.source
                      : undefined,
                  changeSource: 'changeSource' in arg && arg.changeSource === true,
                  starter:
                    'starter' in arg && typeof arg.starter === 'string' ? arg.starter : undefined,
                  appId:
                    'appId' in arg &&
                    typeof arg.appId === 'string' &&
                    /^[a-z][a-z0-9_-]{0,63}$/.test(arg.appId)
                      ? arg.appId
                      : undefined,
                  title:
                    'title' in arg && typeof arg.title === 'string' && arg.title.length > 0
                      ? arg.title
                      : undefined,
                  profileId: layoutArg.profileId,
                  layoutName: layoutArg.layout,
                  matches: 'matches' in arg ? stringRecord(arg.matches) : undefined,
                  publicRecords: 'publicRecords' in arg && arg.publicRecords === true
                }
              : {}
          );
        } catch (error) {
          await showCommandError(error, {
            fallbackMessage: 'Could not create the FM Web app.',
            logger,
            logMessage: 'Create FM Web App failed.'
          });
        } finally {
          appStarting = false;
        }
      }
    ),
    vscode.commands.registerCommand('filemakerDataApiTools.buildPortal', async (arg?: unknown) => {
      if (!(await ensureTrustedWorkspace('Building a portal'))) {
        return;
      }
      try {
        // The saved form editor already shows one form and asks for one step, so it passes both
        // and neither is asked again. Anything else falls back to the two pickers.
        const preset = buildPortalPreset(arg);
        // The starter names the app, so it comes first, the way the wizard asks for it.
        const picked = preset
          ? {
              label: starterById(preset.starterId)?.label ?? preset.starterId,
              starter: { id: preset.starterId }
            }
          : await vscode.window.showQuickPick(
              [
                ...intakeStarters.map((item) => ({
                  label: item.label,
                  description: item.description,
                  starter: item
                })),
                {
                  label: 'Read the web portal guide',
                  description: 'Plan, build, test and publish a portal',
                  starter: undefined
                }
              ],
              {
                title: 'Build a Portal · Starter',
                placeHolder: 'What kind of form are you making?',
                ignoreFocusOut: true
              }
            );
        if (!picked) return;
        if (!picked.starter) {
          await vscode.commands.executeCommand('filemakerDataApiTools.openWebPortalPath');
          return;
        }
        const starter = picked.starter;
        const action = preset
          ? { action: 'publish' }
          : await vscode.window.showQuickPick(
              [
                {
                  label: 'Create or resume the app',
                  action: 'create',
                  description: 'Open the form editor with sample or FileMaker fields'
                },
                {
                  label: 'Edit form and exact field mappings',
                  action: 'edit',
                  description: 'Open the form editor to change fields, labels and branding'
                },
                {
                  label: 'Preview saved portal',
                  action: 'preview',
                  description: 'Validate definitions, then start the private sample preview'
                },
                {
                  label: 'Export app scaffold',
                  action: 'export',
                  description:
                    'Generate the runtime with saved forms and layouts; lists changed files before replacing them'
                },
                {
                  label: 'Prepare for publishing',
                  action: 'publish',
                  description:
                    'Deployment folder, environment contract and pre-flight for one Node runtime'
                },
                {
                  label: 'Promote a prepared release',
                  action: 'promote',
                  description: 'Activate the same local bundle in another named environment'
                },
                {
                  label: 'Roll back a release',
                  action: 'rollback',
                  description: 'Restore the previously active local bundle'
                },
                {
                  label: 'Open source layout',
                  action: 'layout',
                  description: 'Continue in the existing Layout Mode designer'
                },
                {
                  label: 'Open the saved definition file',
                  action: 'definition',
                  description: 'Advanced: inspect or repair the form JSON'
                }
              ],
              { title: 'Build a Portal', placeHolder: 'Create → edit → preview → publish' }
            );
        if (!action) return;
        if (action.action === 'create' || action.action === 'edit') {
          await vscode.commands.executeCommand('filemakerDataApiTools.createFmWebApp', {
            starter: starter.id
          });
          return;
        }
        if (action.action === 'definition') {
          const file = await intakes.definitionPathForEdit(starter.id);
          await vscode.window.showTextDocument(
            await vscode.workspace.openTextDocument(vscode.Uri.file(file))
          );
          try {
            await intakes.load(starter.id);
          } catch {
            void vscode.window.showWarningMessage(
              'The saved definition is open for repair. Check its JSON and its field mappings to the source layout before previewing again.'
            );
          }
          return;
        }
        if (action.action === 'layout') {
          const source = await intakes.layoutForEdit(starter.id);
          if (source.valid)
            await vscode.commands.executeCommand('filemakerDataApiTools.openLayoutMode', {
              layoutId: source.id
            });
          else {
            await vscode.window.showTextDocument(
              await vscode.workspace.openTextDocument(vscode.Uri.file(source.filePath))
            );
            void vscode.window.showWarningMessage(
              'The source layout is open for repair or migration. Your file was preserved. Layout Mode needs current schema JSON with the same layout ID.'
            );
          }
          return;
        }
        let environment: FmWebEnvironmentProfile | undefined;
        let profileOrigin: string | undefined;
        if (['publish', 'promote', 'rollback'].includes(action.action)) {
          const environments = await fmWebProjectService.publishingEnvironments();
          const choose = async (title: string, choices: FmWebEnvironmentProfile[]) =>
            (
              await vscode.window.showQuickPick(
                choices.map((env) => ({
                  label: env.name,
                  description: env.id,
                  environment: env
                })),
                { title, ignoreFocusOut: true }
              )
            )?.environment;
          let from: FmWebEnvironmentProfile | undefined;
          if (action.action === 'promote') {
            if (environments.length < 2)
              throw new Error('Promotion needs two named environments in project.json.');
            from = await choose('Promote from environment', environments);
            if (!from) return;
          }
          if (environments.length) {
            environment = await choose(
              'Destination environment',
              environments.filter((env) => env.id !== from?.id)
            );
            if (!environment) return;
            ({ environment, profileOrigin } = await publishingDestination(environment));
          }
          if (action.action !== 'publish') {
            const approve = (forms: PublishingForm[], runtimeDiffers: boolean) =>
              approvePublishingMappings(forms, environment, profileOrigin, runtimeDiffers);
            const template = await fmWebRuntimeGenerator.previewTemplateFiles();
            const result = await changePortalRelease(
              fmWebProjectService.getWorkspaceRoot()!,
              environment,
              from
                ? { kind: 'promote', from: from.id, template, approve }
                : { kind: 'rollback', template, approve }
            );
            void vscode.window.showInformationMessage(
              `Release ${result.version} is active in ${result.directory}. Copy the bundle and restart the host to apply it.`
            );
            return;
          }
        }
        if (action.action !== 'publish') {
          try {
            await intakes.load(starter.id);
          } catch (error) {
            // A missing source layout on an existing form keeps its own error.
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
            try {
              await intakes.definitionPathForEdit(starter.id);
              throw error;
            } catch (definitionError) {
              if (
                (definitionError as NodeJS.ErrnoException).code !== 'ENOENT' ||
                definitionError === error
              )
                throw definitionError;
            }
            void vscode.window.showWarningMessage(
              `The ${picked.label} portal has not been created yet. Run Build a Portal again, pick ${picked.label}, and choose Create or resume the app first.`
            );
            return;
          }
        }
        if (action.action === 'export' || action.action === 'publish') {
          if (action.action === 'export') {
            await vscode.commands.executeCommand('filemakerDataApiTools.generateFmWebNextApp');
            return;
          }
          const release = await prepareRelease(starter.id, environment, profileOrigin);
          if (!release) return;
          void vscode.window.showInformationMessage(
            `Publishing folder is ready in ${release.directory} (version ${release.version}). DEPLOY.md lists the FileMaker layouts and the settings the host must supply.` +
              (environment
                ? ''
                : ` A copy of the guide is in ${path.join('.fmweb', 'deploy', 'DEPLOY.md')}.`) +
              " Secrets belong in the host's environment, never in files or the browser bundle."
          );
        } else if (action.action === 'preview') {
          // The preview opens the app the user picked. Without it the browser lands on the
          // template's home page, whose links only reach the two starters it knows.
          await vscode.commands.executeCommand('filemakerDataApiTools.startFmWebPreviewServer', {
            intakeId: starter.id
          });
        }
      } catch (error) {
        if (error instanceof GenerationCancelledError) return;
        await showCommandError(error, {
          fallbackMessage:
            'Could not build the portal. Create the starter first, or choose Open the saved definition file or Open source layout to fix a saved portal.',
          logger,
          logMessage: 'Build a Portal command failed.'
        });
      }
    }),
    vscode.commands.registerCommand('filemakerDataApiTools.initializeFmWebProject', async () => {
      if (!(await ensureTrustedWorkspace('Setting up an FM Web project'))) {
        return;
      }

      try {
        const project = await fmWebProjectService.initializeProject();
        vscode.window.showInformationMessage(
          `Initialized FM Web project at .fmweb (${project.name}).`
        );
      } catch (error) {
        await showCommandError(error, {
          fallbackMessage: 'Failed to initialize FM Web project.',
          logger,
          logMessage: 'Initialize FM Web project command failed.'
        });
      }
    }),

    vscode.commands.registerCommand(
      'filemakerDataApiTools.selectActiveProfile',
      async (arg: unknown) => {
        const profile = await resolveProfileFromArg(arg, profileStore);
        if (!profile) {
          return;
        }

        try {
          await fmWebProjectService.setActiveProfile(profile.id);
          refreshExplorer();
          vscode.window.showInformationMessage(`Selected active profile: ${profile.name}.`);
        } catch (error) {
          await showCommandError(error, {
            fallbackMessage: 'Failed to set active profile for FM Web project.',
            logger,
            logMessage: 'Select active profile command failed.'
          });
        }
      }
    ),

    vscode.commands.registerCommand(
      'filemakerDataApiTools.syncFmWebMetadata',
      async (arg: unknown) => {
        if (!(await ensureTrustedWorkspace('Syncing FM Web metadata'))) {
          return;
        }

        const profile = await resolveProfileFromArg(arg, profileStore, true);
        if (!profile) {
          return;
        }

        try {
          await fmWebProjectService.setActiveProfile(profile.id);
          const summary = await fmWebProjectService.syncMetadata(profile);
          schemaService.invalidateProfile(profile.id);
          fmClient.invalidateProfileCache(profile.id);
          refreshExplorer();

          vscode.window.showInformationMessage(
            `Metadata synced: ${summary.layoutCount} layout${summary.layoutCount === 1 ? '' : 's'}, ${summary.scriptCount} script${summary.scriptCount === 1 ? '' : 's'}, ${summary.fieldCount} field${summary.fieldCount === 1 ? '' : 's'}.`
          );
        } catch (error) {
          await showCommandError(error, {
            fallbackMessage: 'Failed to sync FM Web metadata.',
            logger,
            logMessage: 'Sync FM Web metadata command failed.'
          });
        }
      }
    ),

    vscode.commands.registerCommand(
      'filemakerDataApiTools.openLayoutMode',
      async (arg: unknown) => {
        if (!(await ensureTrustedWorkspace('Layout Mode'))) {
          return;
        }

        try {
          await fmWebProjectService.ensureProjectInitialized();

          const record =
            arg && typeof arg === 'object' && !Array.isArray(arg)
              ? (arg as Record<string, unknown>)
              : undefined;
          const layoutId = typeof record?.layoutId === 'string' ? record.layoutId : undefined;

          LayoutModePanel.createOrShow(
            context,
            fmWebProjectService,
            profileStore,
            fmClient,
            logger,
            {
              layoutId,
              assertScriptRunAllowed: () =>
                roleGuard.assertFeature('scriptRunner', 'Run script from Layout Mode')
            }
          );
        } catch (error) {
          await showCommandError(error, {
            fallbackMessage: 'Failed to open Layout Mode.',
            logger,
            logMessage: 'Open Layout Mode command failed.'
          });
        }
      }
    ),

    vscode.commands.registerCommand(
      'filemakerDataApiTools.generateFmWebNextApp',
      async (options?: { forPublishing?: boolean; formIds?: string[] }) => {
        if (!(await ensureTrustedWorkspace('Generating the FM Web app'))) {
          return;
        }

        try {
          const portalFiles = options?.forPublishing
            ? await intakes.previewFiles('publish', options.formIds)
            : await intakes.previewFiles('export');
          const files = await fmWebRuntimeGenerator.inspectPreviewFiles({ forRegeneration: true });
          if (files.length) {
            const listing = files.map((file) => displayText(file, Infinity)).join('\n');
            if (listing.length > 12000)
              throw new Error(
                'Too many runtime files to show safely. Regenerate fewer files at a time.'
              );
            const choice = await vscode.window.showWarningMessage(
              `Regenerate the runtime from the shipped template? This removes the listed files and folder contents, keeping lockfiles, environment files, dependencies and build output.\n\n${listing}`,
              { modal: true },
              'Regenerate from template',
              ...(options?.forPublishing ? ['Keep edits for publishing'] : [])
            );
            if (choice === 'Regenerate from template') {
              await fmWebRuntimeGenerator.removePreviewFiles(files);
            } else if (!options?.forPublishing || choice !== 'Keep edits for publishing') {
              return false;
            }
          }
          const summary = await fmWebRuntimeGenerator.generateRuntimeAppTemplate();
          vscode.window.showInformationMessage(
            `Generated Next.js runtime template in .fmweb/generated/runtime-next (${summary.created.length} created, ${summary.updated.length} updated, ${summary.skipped.length} skipped).`
          );
          warnAboutEditedManagedFiles(summary.needsManualUpdate);
          try {
            const skippedPortalFiles = await intakes.exportSnapshot(portalFiles, {
              selectedOnly: options?.forPublishing === true && options.formIds !== undefined
            });
            if (skippedPortalFiles.length) {
              if (options?.forPublishing) return 'portal-data-incomplete';
              void vscode.window.showWarningMessage(
                'Some existing portal data files were preserved. The exported app uses those saved copies; review them before running it.'
              );
            }
          } catch (error) {
            if (!(error instanceof GenerationCancelledError)) throw error;
            if (options?.forPublishing) return 'portal-data-incomplete';
            void vscode.window.showInformationMessage(
              'The runtime app was generated. Only portal data export was cancelled; existing exported data was preserved.'
            );
          }
          if (options?.forPublishing) {
            return {
              formIds: [...portalFiles.intakes.values()].map(
                (raw) => intakeDefinitionSchema.parse(JSON.parse(raw.toString('utf8'))).id
              )
            } satisfies PublishingExport;
          }
          return true;
        } catch (error) {
          if (options?.forPublishing) throw error;
          await showCommandError(error, {
            fallbackMessage: 'Failed to generate FM Web Next.js runtime template.',
            logger,
            logMessage: 'Generate FM Web Next.js runtime template command failed.'
          });
        }
      }
    ),

    vscode.commands.registerCommand(
      'filemakerDataApiTools.generateFmWebLayoutPage',
      async (arg: unknown) => {
        if (!(await ensureTrustedWorkspace('Generating an FM Web layout page'))) {
          return;
        }

        try {
          const layouts = await fmWebRuntimeGenerator.listLayoutDefinitions();
          if (layouts.length === 0) {
            vscode.window.showWarningMessage(
              'No layout definitions were found. Save a layout first.'
            );
            return;
          }

          const selectedId =
            extractLayoutIdArg(arg) ??
            (
              await vscode.window.showQuickPick(
                layouts.map((layout) => ({
                  label: layout.name,
                  description: layout.id,
                  id: layout.id
                })),
                {
                  title: 'Generate Runtime Layout Artifact',
                  placeHolder: 'Choose a layout to generate'
                }
              )
            )?.id;

          if (!selectedId) {
            return;
          }

          const generated = await fmWebRuntimeGenerator.generateLayoutPage(selectedId);
          vscode.window.showInformationMessage(
            `Generated layout artifact for "${generated.name}" at .fmweb/generated/layouts/${generated.id}.layout.json.`
          );
        } catch (error) {
          await showCommandError(error, {
            fallbackMessage: 'Failed to generate FM Web layout runtime artifact.',
            logger,
            logMessage: 'Generate FM Web layout runtime artifact command failed.'
          });
        }
      }
    ),

    vscode.commands.registerCommand(
      'filemakerDataApiTools.startFmWebPreviewServer',
      async (arg: unknown) => {
        if (!(await ensureTrustedWorkspace('Starting the FM Web preview'))) {
          return;
        }

        if (previewStarting) return;
        previewStarting = true;
        try {
          await preview?.dispose().catch(() => {
            void vscode.window.showWarningMessage(
              'Could not stop the previous preview process tree. Its temporary-file cleanup was attempted; starting a new preview.'
            );
          });
          preview = undefined;
          await fmBridgeServer.stop();
          const ignored = await fmWebRuntimeGenerator.inspectPreviewFiles();
          const listing = ignored.map((file) => displayText(file, Infinity)).join('\n');
          if (listing.length > 12000)
            throw new Error(
              'Too many ignored runtime files to show safely in the preview confirmation.'
            );
          const portalFiles = await intakes.previewFiles();
          const layouts = new Map<string, Buffer>();
          const skippedLayouts: string[] = [];
          for (const layout of await fmWebRuntimeGenerator.listLayoutDefinitions()) {
            try {
              const generated = await fmWebRuntimeGenerator.generateLayoutPage(layout.id);
              layouts.set(
                path.basename(generated.outputPath),
                await readFile(generated.outputPath)
              );
            } catch (error) {
              if (!(error instanceof GenerationSkippedError)) throw error;
              skippedLayouts.push(displayText(layout.name, Infinity));
            }
          }
          if (skippedLayouts.length)
            void vscode.window.showWarningMessage(
              `These layouts were skipped in the preview because their generated files were edited or are symbolic links: ${skippedLayouts.join(', ')}. Your files were left untouched.`
            );
          const runtimeRoot = fmWebRuntimeGenerator.getGeneratedRuntimeRoot();
          const templateFiles = await fmWebRuntimeGenerator.previewTemplateFiles();
          const real =
            arg &&
            typeof arg === 'object' &&
            'registrationMode' in arg &&
            arg.registrationMode === 'filemaker';
          const requestedIntake =
            arg && typeof arg === 'object' && 'intakeId' in arg ? arg.intakeId : undefined;
          const project = await fmWebProjectService.readProjectConfig();
          const profileId = project?.activeProfileId ?? profileStore.getActiveProfileId();
          const storedProfile = profileId ? await profileStore.getProfile(profileId) : undefined;
          const profile = storedProfile ? structuredClone(storedProfile) : undefined;
          const workspaceRoot = real ? fmWebProjectService.getWorkspaceRoot() : undefined;
          let registration:
            | {
                definition: ReturnType<typeof intakeDefinitionSchema.parse>;
                layout: ReturnType<typeof layoutDefinitionSchema.parse>;
              }
            | undefined;
          if (real) {
            if (!profile || !context.globalStorageUri?.fsPath || !workspaceRoot)
              throw new Error(
                'Choose FileMaker fields and a saved connection before enabling FileMaker saves.'
              );
            if (
              typeof requestedIntake !== 'string' ||
              !/^[a-z][a-z0-9_-]{0,63}$/.test(requestedIntake)
            )
              throw new Error('Choose an existing app.');
            const raw = portalFiles.intakes.get(`${requestedIntake}.intake.json`);
            if (!raw) throw new Error('Choose an existing app.');
            const definition = intakeDefinitionSchema.parse(JSON.parse(raw.toString('utf8')));
            const source = portalFiles.layouts.get(`${definition.layoutId}.layout.json`);
            if (!source) throw new Error('The source layout is missing.');
            const layout = layoutDefinitionSchema.parse(JSON.parse(source.toString('utf8')));
            if (!layout.fmLayoutName)
              throw new Error('Choose a FileMaker layout before enabling saves.');
            const metadata = await fmClient.getLayoutMetadata(profile, layout.fmLayoutName, {
              recordHistory: false
            });
            const live = designerLayoutMetadata(layout.fmLayoutName, metadata).fields;
            const writable = new Set(writableAppFields(live).map((field) => field.name));
            // A file field takes a stored container; every other field a writable, nonglobal one.
            const containers = new Set(containerAppFields(live).map((field) => field.name));
            if (
              definition.fields.some(
                (field) => field.kind !== 'file' && !writable.has(field.fmFieldName)
              )
            )
              throw new Error(
                'The form contains fields that are missing, global or read-only on this connection. Choose FileMaker fields again.'
              );
            if (
              definition.fields.some(
                (field) => field.kind === 'file' && !containers.has(field.fmFieldName)
              )
            )
              throw new Error(
                'A file field must map to a stored, nonglobal container field on this connection. Choose FileMaker fields again.'
              );
            for (const group of definition.related ?? []) {
              const portal = designerPortalMetadata(metadata).find(
                (item) => item.name === group.portal
              );
              const writableRelated = new Set(
                writableAppFields(portal?.fields ?? []).map((field) => field.name)
              );
              if (!portal || group.fields.some((field) => !writableRelated.has(field.fmFieldName)))
                throw new Error(
                  'A related field is missing, global or read-only. Choose FileMaker fields again.'
                );
            }
            // A page that only shows records writes nothing, so it needs no permission to write.
            // Its save and edit handlers still check the policy, and refuse such a page.
            const refusal =
              definition.recordUse === 'read-only'
                ? undefined
                : bridgeRouteRefusal(
                    '/submitRegistration',
                    vscode.workspace.getConfiguration('filemaker'),
                    roleGuard
                  );
            if (refusal) throw new Error(refusal);
            registration = { definition, layout };
          }
          const fieldNames =
            registration &&
            [
              ...registration.definition.fields,
              ...(registration.definition.related ?? []).flatMap((group) => group.fields)
            ]
              .map((field) => displayText(field.fmFieldName, Infinity))
              .join(', ');
          if (fieldNames && fieldNames.length > 12000)
            throw new Error(
              'Choose fewer fields so the FileMaker save approval can show every exact field name.'
            );
          const connectionHost =
            registration && profile
              ? displayText(
                  new URL(
                    profile.authMode === 'proxy'
                      ? (profile.proxyEndpoint ?? profile.serverUrl)
                      : profile.serverUrl
                  ).host,
                  Infinity
                )
              : '';
          const recordUse = registration?.definition.recordUse;
          const runLabel = !real
            ? 'Run'
            : recordUse === 'read-only'
              ? 'Show FileMaker records'
              : 'Enable FileMaker saves';
          const destination =
            registration && profile
              ? `\n\n${recordUse === 'read-only' ? 'REAL FILEMAKER DATA: This page shows records only. Nobody can add or change any through it.' : recordUse ? 'REAL FILEMAKER SAVES: This page accepts no new records, but staff can change the ones it shows.' : 'REAL FILEMAKER SAVES: Submitting this form will create records.'}\nConnection: ${displayText(profile.name, Infinity)}\nServer host: ${connectionHost}\nDatabase: ${displayText(profile.database, Infinity)}\nLayout: ${displayText(registration.layout.fmLayoutName!, Infinity)}\nFields (${registration.definition.fields.length}): ${fieldNames}.${recordUse ? '' : '\nDuplicate protection persists across restarts; uncertain writes must be checked in FileMaker before a new submission.'}`
              : '';
          const answer = await vscode.window.showWarningMessage(
            `Start the FM Web preview?${destination}\n\nA fresh private temporary copy of the shipped template will run these commands:\n${previewInstallDescription(templateFiles)}\n${PREVIEW_DEV_DESCRIPTION}\n\nThe npm command uses pinned empty --userconfig and --globalconfig files, an explicit --prefix and private cache, and a cleared configuration environment. The template's preview server runs Next on 127.0.0.1:3000 and checks the private session before every request, hot reload included. Dependencies named in the template package.json are downloaded from registry.npmjs.org. No install scripts run.\n\nThe runtime checked was:\n${displayText(runtimeRoot, Infinity)}\n\nWorkspace npm configuration and .env overrides are ignored. Your runtime files are left untouched.${ignored.length ? `\nThese edited or added files are ignored in the private preview:\n${listing}` : ''}\n\nThe extension opens your browser with a one-time private launch link.`,
            { modal: true },
            runLabel
          );
          if (answer !== runLabel) {
            await fmWebRuntimeGenerator.clearBridgeEnv();
            return;
          }
          const bridge = await fmBridgeServer.ensureStarted();
          const token = fmBridgeServer.getSessionToken();
          if (!token) throw new Error('Bridge session is not ready.');
          if (registration && profile) {
            const binding = stableRecordStringify(profile as unknown as Record<string, unknown>);
            // One gate for every bound app service: the approved connection, workspace, session
            // and, for writes, the record policy must all still hold when a request is served.
            const assertBinding = async (refusal: string | undefined): Promise<void> => {
              const currentProject = await fmWebProjectService.readProjectConfig();
              const currentProfile = await profileStore.getProfile(profile.id);
              if (
                !vscode.workspace.isTrusted ||
                fmWebProjectService.getWorkspaceRoot() !== workspaceRoot ||
                fmBridgeServer.getSessionToken() !== token ||
                (currentProject?.activeProfileId ?? profileStore.getActiveProfileId()) !==
                  profile.id ||
                !currentProfile ||
                stableRecordStringify(currentProfile as unknown as Record<string, unknown>) !==
                  binding ||
                refusal
              )
                throw new Error(
                  'The approved connection, workspace, session or write policy changed. Start Save to FileMaker again.'
                );
            };
            const service = new FmWebRegistrationService({
              ...registration,
              profile,
              ledgerRoot: path.join(context.globalStorageUri.fsPath, 'registration-receipts'),
              createRecord: fmClient.createRecord.bind(fmClient),
              assertAllowed: async () =>
                assertBinding(
                  bridgeRouteRefusal(
                    '/submitRegistration',
                    vscode.workspace.getConfiguration('filemaker'),
                    roleGuard
                  )
                )
            });
            fmBridgeServer.setRegistrationHandler((payload) => service.submit(payload));
            // The staff review screens answer only over the same binding, and only over the
            // fields the form maps: the app cannot reach another connection or another field.
            const staffService = new FmWebStaffService({
              ...registration,
              profile,
              listRecords: fmClient.listRecords.bind(fmClient),
              getRecord: fmClient.getRecord.bind(fmClient),
              editRecord: fmClient.editRecord.bind(fmClient),
              assertAllowed: async () => assertBinding(undefined),
              assertEditAllowed: async () =>
                assertBinding(
                  bridgeRouteRefusal(
                    '/editRecord',
                    vscode.workspace.getConfiguration('filemaker'),
                    roleGuard
                  )
                )
            });
            fmBridgeServer.setStaffHandler((route, payload) =>
              staffService.handle({ route, payload })
            );
          }
          preview = new FmWebPreviewProcess();
          const intakeId =
            arg && typeof arg === 'object' && 'intakeId' in arg ? arg.intakeId : undefined;
          if (
            intakeId !== undefined &&
            (typeof intakeId !== 'string' ||
              !/^[a-z][a-z0-9_-]{0,63}$/.test(intakeId) ||
              !portalFiles.intakes.has(`${intakeId}.intake.json`))
          )
            throw new Error('Choose an existing app to preview.');
          const previewArgs = [
            templateFiles,
            layouts,
            bridge.baseUrl,
            token,
            profile?.serverUrl,
            portalFiles.intakes,
            portalFiles.layouts
          ] as const;
          if (real && typeof intakeId === 'string')
            await preview.start(...previewArgs, intakeId, 'filemaker');
          else if (typeof intakeId === 'string') await preview.start(...previewArgs, intakeId);
          else await preview.start(...previewArgs);
          vscode.window.showInformationMessage(
            `FM Web preview is ready in your browser. Restarting it invalidates the previous launch and session.` +
              (preview.launchLinkPath
                ? ` If no browser opened, the private link is in ${preview.launchLinkPath}. It works once, within two minutes of the preview starting.` +
                  (preview.staffCredentialPath
                    ? ` Staff sign-in for the review screens is in ${preview.staffCredentialPath}.`
                    : '')
                : '')
          );
        } catch (error) {
          await preview
            ?.dispose()
            .catch(() =>
              logger.warn(
                'Could not stop the private preview or finish its temporary-file cleanup.'
              )
            );
          preview = undefined;
          await fmBridgeServer.stop();
          await showCommandError(error, {
            fallbackMessage: 'Failed to start FM Web preview server.',
            logger,
            logMessage: 'Start FM Web preview server command failed.'
          });
        } finally {
          previewStarting = false;
        }
      }
    )
  ];
}

/** The saved editor's way in: the form it already shows, and the step it asks for. */
function buildPortalPreset(arg: unknown): { starterId: string } | undefined {
  if (!arg || typeof arg !== 'object' || Array.isArray(arg)) return undefined;
  const { starterId, action } = arg as Record<string, unknown>;
  if (action !== 'publish' || typeof starterId !== 'string') return undefined;
  if (!/^[a-z][a-z0-9_-]{0,63}$/.test(starterId)) return undefined;
  return { starterId };
}

/**
 * Choose saved forms before generating the export. Only confirmed ids reach the
 * release, and a form that is not mapped to a
 * FileMaker layout can be seen here but not bundled. Returns undefined when the operator cancels
 * or selects nothing, so the release that is active stays as it is.
 */
async function chooseReleaseForms(root: string, starterId: string): Promise<string[] | undefined> {
  const described = await describeReleaseForms(root);
  if (!described.length) {
    void vscode.window.showWarningMessage(
      'Publishing was not prepared: no saved form was found. Choose Create or resume the app and save a form first.'
    );
    return undefined;
  }
  if (!described.some((form) => form.layoutName)) {
    // The export names the saved form that needs FileMaker fields.
    return described.map((form) => form.id);
  }
  const items = described.map((form) => ({
    label: form.title,
    description: form.layoutName
      ? `layout ${displayText(form.layoutName, Infinity)}`
      : form.fieldCount === undefined
        ? 'could not be read from the generated app'
        : 'not mapped to a FileMaker layout',
    detail:
      form.fieldCount === undefined
        ? `/intake/${form.id}`
        : `/intake/${form.id} · ${form.fieldCount} ${form.fieldCount === 1 ? 'field' : 'fields'} included`,
    picked: Boolean(form.layoutName) && form.id === starterId,
    formId: form.id,
    mapped: Boolean(form.layoutName)
  }));
  const chosen = await vscode.window.showQuickPick(items, {
    canPickMany: true,
    title: 'Forms to include in this release',
    placeHolder: 'Select the saved forms this release bundles; the others stay on disk',
    ignoreFocusOut: true
  });
  if (!chosen) return undefined;
  const selected = chosen.map((item) => item.formId);
  const unmapped = items.filter((item) => selected.includes(item.formId) && !item.mapped);
  if (unmapped.length) {
    void vscode.window.showWarningMessage(
      `Publishing was not prepared: ${unmapped.map((item) => displayText(item.label, Infinity)).join(', ')} ${unmapped.length === 1 ? 'is' : 'are'} not mapped to a FileMaker layout. Open the form, use Choose FileMaker fields, save it, or leave it out of the selection. The active release is unchanged.`
    );
    return undefined;
  }
  if (!selected.length) {
    void vscode.window.showWarningMessage(
      'Publishing was not prepared: no form was selected. The active release is unchanged.'
    );
    return undefined;
  }
  return selected;
}

/**
 * The publish dry run: compare every selected portal's saved mapping and saved schema snapshot
 * with fresh metadata from the target environment's connection before anything is written. An
 * observed break blocks publishing; missing or stale evidence is reported as unverified, never a pass.
 */
async function verifyPublishingSchema(
  forms: PublishingForm[],
  environment: FmWebEnvironmentProfile | undefined,
  deps: {
    fmWebProjectService: FmWebProjectService;
    profileStore: ProfileStore;
    schemaService: SchemaService;
    snapshotStore: SchemaSnapshotStore;
  }
): Promise<void> {
  const { fmWebProjectService, profileStore, schemaService, snapshotStore } = deps;
  const project = await fmWebProjectService.readProjectConfig();
  const profileId =
    environment?.profileId ?? project?.activeProfileId ?? profileStore.getActiveProfileId();
  const storedProfile = profileId ? await profileStore.getProfile(profileId) : undefined;
  const profile = storedProfile ? structuredClone(storedProfile) : undefined;
  const offlineMode = schemaService.isOfflineModeEnabled();
  const currents = new Map<string, Awaited<ReturnType<SchemaService['getLayoutSchema']>>>();
  const snapshots = new Map<
    string,
    Awaited<ReturnType<SchemaSnapshotStore['getLatestSnapshot']>>
  >();

  if (profile) {
    for (const { layoutName } of forms) {
      if (currents.has(layoutName)) continue;
      // Bypass the TTL cache: a dry run must judge the server's current layout, not a cached one.
      schemaService.invalidateLayout(profile, layoutName);
      currents.set(layoutName, await schemaService.getLayoutSchema(profile, layoutName));
      snapshots.set(layoutName, await snapshotStore.getLatestSnapshot(profile.id, layoutName));
    }
  }

  const checks: PortalSchemaCheck[] = forms.map(({ definition, layoutName }) =>
    profile
      ? checkPortalAgainstSchema({
          definition,
          layoutName,
          savedSnapshot: snapshots.get(layoutName),
          current: currents.get(layoutName)!,
          offlineMode
        })
      : {
          formId: definition.id,
          title: definition.title,
          layoutName,
          status: 'unverified',
          evidence: 'metadata-unavailable',
          issues: []
        }
  );

  const exact = (name: string) => displayText(name, Infinity);
  const blocked = checks.filter((check) => check.status === 'blocked');
  if (blocked.length) {
    const detail = blocked
      .map((check) =>
        [
          `${exact(check.title)} (${exact(check.formId)}) → layout ${exact(check.layoutName)}`,
          ...check.issues.map(
            (issue) => `  - ${exact(issue.fieldLabel)} (${exact(issue.fieldName)}): ${issue.detail}`
          )
        ].join('\n')
      )
      .join('\n\n')
      .slice(0, 12000);
    const first = blocked[0]!;
    const canRemap = /^[a-z][a-z0-9_-]{0,63}$/.test(first.formId);
    const remap = 'Open First Affected Form';
    const choice = await vscode.window.showWarningMessage(
      `Publishing was not prepared: FileMaker layout changes break ${blocked.length} of ${checks.length} selected portals. The active release is unchanged.`,
      { modal: true, detail },
      ...(canRemap ? [remap] : []),
      'Cancel'
    );
    if (choice === remap && canRemap) {
      const starter = starterById(first.formId);
      await vscode.commands.executeCommand('filemakerDataApiTools.createFmWebApp', {
        ...(starter ? { starter: first.formId } : { appId: first.formId, title: first.title }),
        source: 'filemaker',
        changeSource: true
      });
    }
    throw new GenerationCancelledError();
  }

  const unverified = checks.filter((check) => check.status === 'unverified');
  if (unverified.length) {
    const reason = (check: PortalSchemaCheck): string => {
      if (check.evidence === 'missing-snapshot')
        return 'no saved schema snapshot exists for this layout yet; remap and save the form to record a baseline';
      if (check.evidence === 'stale-cache')
        return 'only cached or offline field metadata is available; current server permissions and writability are unverified';
      if (!profile)
        return 'no saved connection profile is selected for this release, so live field metadata could not be read';
      const current = currents.get(check.layoutName);
      return (
        current?.message ??
        'the server or account did not share field details; live permissions and writability are unverified'
      );
    };
    const detail = unverified
      .map((check) => `${exact(check.title)} (${exact(check.formId)}): ${reason(check)}`)
      .join('\n');
    const publishAnyway = 'Publish Without Full Verification';
    const choice = await vscode.window.showWarningMessage(
      `Schema check is unverified for ${unverified.length} of ${checks.length} selected portals: no breaking layout change was observed, but compatibility could not be fully verified.`,
      { modal: true, detail },
      'Cancel',
      publishAnyway
    );
    if (choice !== publishAnyway) throw new GenerationCancelledError();
  }
}

async function approvePublishingMappings(
  forms: PublishingForm[],
  environment: FmWebEnvironmentProfile | undefined,
  profileOrigin: string | undefined,
  runtimeDiffers: boolean
) {
  const exact = (name: string) => displayText(name, Infinity);
  // A public record page without a filter shows every record the host account can see on its
  // layout, including records saved before the form existed. That is its own decision, taken
  // before the mapping approval below. A deliberate blank-value filter is a filter.
  const unfiltered = forms.flatMap(({ definition, layoutName }) => {
    const parts = [
      definition.views?.list?.access === 'public' && definition.views.list.filter.length === 0
        ? 'list'
        : undefined,
      definition.views?.detail?.access === 'public' && definition.views.detail.filter.length === 0
        ? 'detail'
        : undefined
    ].filter((part): part is string => part !== undefined);
    return parts.length
      ? [
          `/intake/${definition.id} → layout ${exact(layoutName)}: record ${parts.join(' and ')} without a record filter`
        ]
      : [];
  });
  if (unfiltered.length) {
    const proceed = 'Publish unfiltered record pages';
    const decision = await vscode.window.showWarningMessage(
      'Public record pages without a record filter',
      {
        modal: true,
        detail: [
          'These public record pages show every record the host FileMaker account can see on their layout, including records saved before the form existed.',
          unfiltered.join('\n'),
          'Cancel to return and add a record filter in the form editor. A filter on a blank value counts as a filter.'
        ].join('\n\n')
      },
      'Cancel and return',
      proceed
    );
    if (decision !== proceed) throw new GenerationCancelledError();
  }
  const detail = forms
    .map(({ definition, layoutName }) => {
      const list = definition.views?.list;
      const views = [
        { label: 'Record list', view: list },
        { label: 'Record detail', view: definition.views?.detail }
      ];
      const fieldNames = new Map(definition.fields.map((field) => [field.id, field.fmFieldName]));
      const fieldName = (id: string) => exact(fieldNames.get(id) ?? id);
      const viewLines = views.flatMap(({ label, view }) =>
        view
          ? [
              `  ${label} (${view.access === 'customer' ? 'signed-in customers: their own records' : view.access === 'staff' ? 'signed-in staff only' : 'public'})`,
              `    Shows ${view.fields.map(fieldName).join(', ')}`,
              ...(view.access === 'customer' && definition.views?.customerEmailFieldId
                ? [
                    `    The signed-in email must match ${fieldName(definition.views.customerEmailFieldId)}`
                  ]
                : []),
              ...(view.filter.length
                ? view.filter.map(
                    (rule) =>
                      `    Only records where ${fieldName(rule.fieldId)} equals ${exact(rule.equals)}`
                  )
                : [
                    view.access === 'customer'
                      ? '    No additional record filter'
                      : '    No record filter'
                  ])
            ]
          : []
      );
      return [
        `/intake/${definition.id} → layout ${exact(layoutName)}`,
        ...(definition.recordUse
          ? [
              definition.recordUse === 'read-only'
                ? '  Shows records only: nobody can add or change any here'
                : '  Shows records only: visitors cannot add any, and staff with edit access can change them'
            ]
          : []),
        ...definition.fields.map((field) => `  ${exact(field.id)} → ${exact(field.fmFieldName)}`),
        ...(definition.related ?? []).flatMap((group) => [
          `  Related portal ${exact(group.portal)}`,
          ...group.fields.map((field) => `    ${exact(field.id)} → ${exact(field.fmFieldName)}`)
        ]),
        ...(definition.postSubmitScript
          ? [`  After submit, run ${exact(definition.postSubmitScript.name)}`]
          : []),
        ...(viewLines.length ? viewLines : ['  Record pages disabled'])
      ].join('\n');
    })
    .join('\n\n');
  if (detail.length > 12000)
    throw new Error(
      'Too many portal mappings to review in one dialog. Reduce the number of saved forms or fields and retry.'
    );
  const target = environment
    ? `${exact(environment.name)} (profile ${exact(environment.profileId)}, database ${exact(environment.database!)})`
    : 'the default bundle (the database is set on the host)';
  const approve = 'Approve FileMaker mappings';
  const choice = await vscode.window.showWarningMessage(
    `Approve the exact FileMaker mappings for all ${forms.length} bundled ${forms.length === 1 ? 'form' : 'forms'} in ${target}?`,
    {
      modal: true,
      detail: [
        profileOrigin ? `Selected profile server: ${exact(profileOrigin)}` : undefined,
        'Verify the actual FileMaker server and database in the host environment before deploying.',
        'Each public form can write to its listed layout, unless it says below that it shows records only. Public record pages let any visitor with the link see the fields and records shown below.',
        'If staff access is enabled on the host, signed-in staff can read and export all mapped records the host FileMaker account can see, including records outside the page filters. Staff with edit access can update those records, unless a form says below that nobody can change them.',
        runtimeDiffers
          ? 'This bundle contains edited or older runtime files. Review their code before deploying because it can use different FileMaker mappings and access rules.'
          : undefined,
        detail
      ]
        .filter(Boolean)
        .join('\n\n')
    },
    approve
  );
  if (choice !== approve) throw new GenerationCancelledError();
}

/** The deployment guide written into the generated app: one supported runtime, no secrets in files. */
export function deployGuide(starterId: string, forms: PublishingForm[]): string {
  const formId =
    forms.find(({ definition }) => definition.id === starterId)?.definition.id ??
    forms[0]!.definition.id;
  const layoutsByFormId = new Map(
    forms.map(({ definition, layoutName }) => [definition.id, layoutName])
  );
  const publicFormIds = forms
    .filter(({ definition }) => acceptsNewRecords(definition))
    .map(({ definition }) => definition.id);
  const publicForms = publicFormIds.map((id) => {
    const name = displayText(layoutsByFormId.get(id), Infinity);
    return `  - \`/intake/${id}\` → layout ${name}`;
  });
  // The manifest example names a form that can be embedded, the same one an iframe example shows.
  const embeddedId = publicFormIds.includes(formId) ? formId : publicFormIds[0];
  const embeddingExample = embeddedId
    ? `Example (\`.fmweb/intake-embeddings.json\`):

\`\`\`json
{
  "version": 1,
  "intakes": {
    "${embeddedId}": {
      "frameAncestors": ["https://www.example.com", "https://events.example.org"]
    }
  }
}
\`\`\`

`
    : '';
  const htmlAttribute = (value: string) =>
    value.replace(
      /[&"<>]/g,
      (ch) => ({ '&': '&amp;', '"': '&quot;', '<': '&lt;', '>': '&gt;' })[ch]!
    );
  const iframeExamples = forms
    .filter(({ definition }) => acceptsNewRecords(definition))
    .map(({ definition }) => {
      const title = htmlAttribute(displayText(definition.title, 120));
      return `    <iframe src="https://portal.example.com/intake/${definition.id}" title="${title}" width="100%" height="720" loading="lazy" referrerpolicy="no-referrer"></iframe>`;
    })
    .join('\n');
  const recordPageLine = (route: string, access: 'public' | 'staff' | 'customer') =>
    `- Record pages at \`${route}\`: ${access === 'customer' ? 'signed-in customers can see their own records' : access === 'staff' ? 'signed-in staff only' : 'open to anyone with the link'}\n`;
  const recordPageLines = forms
    .map(
      ({ definition: { id, views, recordUse } }) =>
        (recordUse
          ? `- \`${id}\` shows records only: visitors cannot add any${recordUse === 'read-only' ? ', and staff cannot change them' : '. Staff who may edit can change them'}\n`
          : '') +
        (views?.list ? recordPageLine(`/portal/${id}`, views.list.access) : '') +
        (views?.detail && views.detail.access !== views.list?.access
          ? recordPageLine(`/portal/${id}/record/<record-id>`, views.detail.access)
          : '')
    )
    .join('');
  return `# Publishing this portal

The one supported server runtime is a Node.js host (Node 20.9 or later) running this app's
production server behind HTTPS. Use Node 22 for the packaged container recipe. The deployed app works with VS Code closed: it writes and
reads FileMaker through its own server-side account.

## Security and credentials

Before the portal goes live, read [Security and credentials for a generated portal](https://github.com/SureForgeTech/sureforge-fm-data-api/blob/main/extension/docs/PORTAL_SECURITY.md).
It says in plain words where the passwords live, what the portal stores, logs and sends, what
the limits and the duplicate protection do across a restart, and how to change a credential.

## Step one: Copy the active bundle to a separate folder

Copy the active bundle as ONE unit - \`portal.meta.json\`, \`runtime-next\`, \`intakes\` and
\`intake-layouts\` - into a folder of its own on the host, and do every step below in that copy.
Never install, build or start inside the active bundle: \`node_modules\` and \`.next\` left there
make the next Prepare for publishing refuse the release.

## Schema check before publishing

Prepare for publishing runs a read-only schema dry run against the selected environment's saved connection before writing a bundle. Saving a FileMaker-mapped form records a baseline schema snapshot. Observed renames, removals, incompatible type changes and lost writability block Prepare and name every affected portal and field; remap and save the affected form to record a fresh baseline and clear the blocker. Missing snapshots, cached-only metadata or unavailable field details are reported as unverified, never as a pass.

## Build and start

\`\`\`sh
cd runtime-next
npm ci --ignore-scripts --include=optional
npm run build
npm start
\`\`\`

If you restore an older release without a lockfile, use its own deployment instructions.
The lockfile comes from the extension and travels with each release. Keep any dependency
changes and their lockfile in the separate host copy. The start script binds to \`127.0.0.1:3000\`:
point your HTTPS proxy there - the app sends credentials and session cookies and must not be
served over plain HTTP. The proxy must forward the ORIGINAL Host header (nginx:
\`proxy_set_header Host $http_host;\`): the app checks that posts come from the page it serves,
comparing the Origin against the Host it receives ($http_host is the header as the client
sent it, port included; $host strips the port and breaks any non-default port), so a proxy that rewrites Host to
\`127.0.0.1:3000\` makes every submission from the public form fail. To run it on another port, \`npx next start --hostname 127.0.0.1 --port
<port>\` and adjust the proxy target. Forward the scheme as well (nginx:
\`proxy_set_header X-Forwarded-Proto $scheme;\`): the app sends the Strict-Transport-Security
header only when it sees the request as HTTPS, which it learns from that header, so a proxy
that does not forward it leaves a portal served over HTTPS without HSTS.

## Container on a host with an HTTPS proxy

Use Docker Engine 28.0.0 or later with a NAT-mode bridge and direct routing disabled. Older
engines can expose loopback-published ports to nearby hosts. See [Docker port publishing](https://docs.docker.com/engine/network/port-publishing/).
Run in the root of the copied release, beside \`portal.meta.json\`.

\`\`\`sh
docker build -f runtime-next/Dockerfile -t fmweb:RELEASE .
docker run -d --name fmweb --restart unless-stopped -p 127.0.0.1:3000:3000 \\
  -v fmweb-intake-state:/portal/.fmweb-intake-state \\
  -e FMWEB_DATA_API_URL -e FMWEB_DATA_DATABASE -e FMWEB_DATA_USERNAME \\
  -e FMWEB_DATA_PASSWORD -e FMWEB_STAFF_ACCOUNTS fmweb:RELEASE
\`\`\`

Replace RELEASE with this bundle's version. Supply the listed environment variables through
the host's secret configuration before launching the container, and pass through any enabled
optional settings. Keep this container on a bridge with trusted workloads only. The command
publishes the portal port on host loopback. Route your HTTPS proxy to that mapping with the original Host and scheme as described above.
Keep one instance and a separate named intake-state volume for each portal. Keep that private
volume when you replace a container, so saved submission receipts can survive a release change.
For rollback, start the previous retained image with the same volume and host settings. Check \`/api/health\` over HTTPS against the restored release version.
FileMaker data lives outside the container and the release folder.

## Keep it running

Run one long-running Node.js process. Use systemd or pm2 on Linux, a service wrapper on Windows,
or a container with a restart policy. Start the portal automatically when the host reboots and
restart it after a crash. Start it from the \`runtime-next\` folder.

## The host's environment

Set these in the host's environment. Never put them in the repository, in the bundle you copy
from, or in anything the browser bundle can read. If your host needs a settings file, keep it outside
the files you copy to other places, readable only by the account that runs the website. **Publish
Your Portal** keeps one, \`portal.env\`, in the live version's folder on your own server. That folder
holds a secret: keep it where the publisher put it, do not copy it elsewhere, and do not share it.

| Name | What it is |
| --- | --- |
| \`FMWEB_DATA_API_URL\` | The Data API root, e.g. \`https://fm.example.com/fmi/data/vLatest\` |
| \`FMWEB_DATA_DATABASE\` | The database that holds the form's layout |
| \`FMWEB_INTAKE_STATE_DIR\` | Absolute private writable state directory on persistent local storage. Keep the same path on upgrades and rollback. Defaults to \`.fmweb-intake-state\` beside \`runtime-next\`. |
| \`FMWEB_DATA_USERNAME\` | A dedicated, least-privilege account for this portal |
| \`FMWEB_DATA_PASSWORD\` | Its password |
| \`FMWEB_ALLOW_INSECURE_DATA_API\` | Use HTTPS for the Data API. Plain HTTP is refused except on localhost, 127.0.0.1 or ::1, or when this setting is explicitly set to \`1\`. |
| \`FMWEB_INTAKE_MAX_PER_MINUTE\` | A positive whole number of new submissions allowed per minute per form. The default is 60. |
| \`FMWEB_LIST_MAX_PER_MINUTE\` | A positive whole number of public record reads allowed per minute per server process, shared by public list and detail pages and their JSON routes. Staff-only views and rejected view URLs do not use this budget. The default is 120. |
| \`FMWEB_STAFF_SECRET\` | The staff sign-in password for \`/staff/${formId}\` |
| \`FMWEB_STAFF_ACCOUNTS\` | Named staff accounts with roles: \`alice=<secret>:edit,bob=<secret>:view\`. An account is revoked by taking it out and restarting; its sessions die with it. A name or a secret may not be given twice. |
| \`FMWEB_STAFF_EMAILS\` | The address each named account signs in with: \`alice=alice@example.com\`. The code is mailed there, never to an address a request brought. Only for sign-in by a one-time code. |
| \`FMWEB_STAFF_EMAIL_SIGNIN\` | Set to \`1\` to offer sign-in by a one-time code. It stays off unless the mail settings are there as well. |
| \`FMWEB_WORKSPACES_FILE\` | Optional path to the workspace manifest. Defaults to \`workspaces.json\` beside \`portal.meta.json\`. |
| \`FMWEB_INTAKE_EMBEDDINGS_FILE\` | Optional path to the public intake embedding manifest. Defaults to \`intake-embeddings.json\` beside \`portal.meta.json\`. |
| \`FMWEB_MAIL_SMTP_URL\` | The operator's own mail relay (\`smtp://host:587\` or \`smtps://host:465\`) for confirmation emails and customer sign-in codes. Set this and the sender address for published customer sign-in. The private preview displays the customer code on the page. |
| \`FMWEB_MAIL_USER\` / \`FMWEB_MAIL_PASSWORD\` | The relay account, when the relay needs one. |
| \`FMWEB_MAIL_FROM\` | The sender address for confirmation emails and customer sign-in codes. |
| \`FMWEB_MAIL_CA\` | The PEM text of the relay's certificate authority, for a relay on a private one. It replaces the list Node trusts (that is how Node's own option works), so include any other authority the chain needs. |

## Staff workspaces

A workspace groups existing staff views for named staff accounts at \`/workspaces/<id>\`. To set one up:

1. Save \`.fmweb/workspaces.json\` in the project and run **Prepare for publishing**, selecting every form the manifest names. The bundle carries the manifest as \`workspaces.json\` beside \`portal.meta.json\`.
2. List each workspace's exact account names from \`FMWEB_STAFF_ACCOUNTS\` and the form ids it may open. A form named in any workspace is restricted to those workspaces' accounts; a form in no workspace keeps its current access. When a form appears in two workspaces, a grant in either workspace opens it. Set optional \`restrictedViews\` to restrict only a subset of the listed forms.
3. Activate the new release and restart the app. Signed-in staff open \`/workspaces\` to see their workspaces. A grant never turns a \`view\` account into an editor.

Example (\`Dispatch\` and \`Office\` share \`shared-map\`, while \`dispatch-jobs\` is private to Dispatch):

\`\`\`json
{
  "version": 1,
  "workspaces": [
    { "id": "dispatch", "title": "Dispatch", "accounts": ["alice"], "views": ["dispatch-jobs", "shared-map"] },
    { "id": "office", "title": "Office", "accounts": ["bob"], "views": ["shared-map"] }
  ]
}
\`\`\`

To revoke a grant, remove the account from \`accounts\` in \`.fmweb/workspaces.json\`, run **Prepare for publishing**, and activate the release. Never edit files inside \`.fmweb/deploy/\` directly: the extension verifies the active bundle against its archived digest before every Prepare, Promote, or Roll back. On a copied host bundle (outside \`.fmweb/deploy/\`), you can update \`workspaces.json\` in that copied folder and restart the process, or set \`FMWEB_WORKSPACES_FILE\` to an operator-managed manifest outside the bundle and restart; in Docker the file is copied to \`/portal/workspaces.json\`, or you can bind-mount an operator-managed file read-only (\`-v "$PWD/workspaces.json:/portal/workspaces.json:ro"\`) and restart the container. Every request re-reads the active manifest on the server, so existing sessions lose the revoked view on their next request. Never put passwords or secrets in \`workspaces.json\`. An invalid manifest refuses staff access rather than leaving a private view open.

## Embed a public intake on an approved website

By default every page refuses framing (\`X-Frame-Options: DENY\` and \`Content-Security-Policy: frame-ancestors 'none'\`). To embed one published public intake on a website you control:

1. Save \`.fmweb/intake-embeddings.json\` in the project naming the exact HTTPS origins of the parent pages, and run **Prepare for publishing**, selecting every form the manifest names. The bundle carries the manifest as \`intake-embeddings.json\` beside \`portal.meta.json\`.
2. Activate the release and restart the app. Only the opted-in \`/intake/<id>\` document omits \`X-Frame-Options\` and sends one \`Content-Security-Policy\` whose \`frame-ancestors\` lists those exact origins. Staff pages, record pages, APIs, file uploads, unlisted forms and the private preview stay protected against framing.
3. Paste the form's iframe markup into the approved parent page, replacing \`https://portal.example.com\` with this portal's public HTTPS origin:

\`\`\`html
${iframeExamples || '    (No form in this release accepts new records, so there is nothing to embed.)'}
\`\`\`

${embeddingExample}List exact origins only: \`https://\` scheme, host and optional port, with no wildcards (\`*.example.com\`), user names or passwords, paths, query strings or fragments. A trailing slash and the default \`:443\` port are normalized away. Plain HTTP origins are refused (a loopback-only \`FMWEB_ALLOW_LOOPBACK_EMBED=1\` exists solely for automated browser fixtures). Never derive or widen this list from request headers. Inside the iframe the form still submits and uploads to the portal's own origin, so do not add a \`sandbox\` attribute that blocks scripts, forms or same-origin storage. Serve the portal over HTTPS: plain HTTP cannot be embedded by modern browsers.

To change or revoke embedding, edit \`.fmweb/intake-embeddings.json\`, run **Prepare for publishing**, and activate the release. Never edit files inside \`.fmweb/deploy/\` directly. On a copied host bundle, update \`intake-embeddings.json\` (or point \`FMWEB_INTAKE_EMBEDDINGS_FILE\` at an operator-managed file; in Docker bind-mount it read-only at \`/portal/intake-embeddings.json\`). The proxy re-reads and validates the manifest on every intake request, so changes on a copied host bundle apply on the next request without a rebuild or restart.

## FileMaker Server certificate

The published portal connects to FileMaker Server from your web host. Trusting a certificate
in VS Code applies only to the extension. In FileMaker Server Admin Console, go to
**Configuration → SSL Certificate** and install a certificate from a public authority. The
default self-signed certificate will not work. For a company certificate authority, set
\`NODE_EXTRA_CA_CERTS\` on the host to the path of its PEM file and restart the app.

${accessChecklistMarkdown(portalAccessNeeds(forms))}

The portal's record rule filters what it shows. The FileMaker privilege set is the limit that
holds if anything else fails. Real-server testing so far used a full-access account. Test your
dedicated account before sharing the portal.

The app sends dates as ISO 8601 (\`dateformats: 2\`), matching the YYYY-MM-DD its forms validate.

## What the deployment serves

${publicForms.length ? `- Anyone with a link to one of these public forms can submit. Each form writes only its mapped fields.\n${publicForms.join('\n')}` : '- No form in this release accepts new records.'}
${recordPageLines}- To exclude a form from a release, leave it unselected in Prepare for publishing.
- The built-in submission limit applies per server process. Set a per-IP limit at your reverse proxy or web application firewall.
- If your public form sends confirmation emails, add a bot check at the proxy or host, such as Cloudflare Turnstile. Anyone can type any email address.
- Open \`/staff/${formId}\` and sign in with \`FMWEB_STAFF_SECRET\` or a named account. Staff can list
  and export records that the portal account can read on the form's layout. Staff with edit
  access can edit mapped fields, except on a form that shows records only for staff too. Every edit carries the record version so a newer change is preserved.
  The sign-in cookie is a random server-side token that dies with its expiry - the password never travels in a cookie - and a leaked cookie can be revoked at sign-out. A restart of the host clears every session, and repeated sign-in guesses are held off across the deployment for a window. The sessions live in the server's memory: run the app as the one process these instructions describe (two replicas behind the proxy would each hold their own sessions). Choose a long, random \`FMWEB_STAFF_SECRET\` anyway: it is the password a guesser attacks.
- Copy the active bundle as ONE unit, including \`portal.meta.json\`, \`runtime-next\`, \`intakes\`
  and \`intake-layouts\`. Build each release in its own folder and start that build.
  Request \`/api/health\` at the public origin and check for HTTP 200 and the copied version.
  The version is embedded during the build. HTTP 503 means the host account settings are
  missing or invalid. This check does not contact FileMaker.
- The post-submission script the app names (if any) runs once per accepted submission, on the
  record just created, through the account above. It is the ONE approved script - no request
  can name a different one - and a failure is a note on a saved record, never a lost answer.
  The script receives the submission's receipt (the same \`fm-...\` value the response returned,
  the record's id behind it) as its script parameter.
- A file field carries its own bounds (largest size, allowed types) and they are enforced on the
  server: a file that does not fit is refused before anything is stored. Uploaded files go to
  their FileMaker container field through the deployment's own account, after the record is
  created; they are never on a public page, and staff reach them through the staff area alone.

## Before the first submission

${publicFormIds.length ? `- Submit a test registration and open \`/staff/${embeddedId}\` to see it arrive.` : `- Open \`/staff/${formId}\` and check that it shows the records you expect.`}
- Sign in with the portal account and confirm it can use only the records, layouts and scripts you approved.
- If the test fails, check the portal's log on the host. [Published portal troubleshooting](https://github.com/SureForgeTech/sureforge-fm-data-api/blob/main/extension/docs/TROUBLESHOOTING.md#my-published-portal-does-not-work)
`;
}

/**
 * Warn when the account behind the selected connection reaches more than the saved portals use.
 * The probe is the read-only layout and script listing the connection test already makes: it
 * never writes or deletes a record, and it never logs the account, the password or record data.
 */
async function verifyPortalAccountScope(
  environment: FmWebEnvironmentProfile | undefined,
  deps: {
    fmWebProjectService: FmWebProjectService;
    profileStore: ProfileStore;
    fmClient: FMClient;
  }
): Promise<void> {
  const { fmWebProjectService, profileStore, fmClient } = deps;
  const root = fmWebProjectService.getWorkspaceRoot();
  if (!root) return;
  const project = await fmWebProjectService.readProjectConfig();
  const profileId =
    environment?.profileId ?? project?.activeProfileId ?? profileStore.getActiveProfileId();
  const storedProfile = profileId ? await profileStore.getProfile(profileId) : undefined;
  const profile = storedProfile ? structuredClone(storedProfile) : undefined;
  // Every saved portal counts, not only the ones in this release: the account is shared by them.
  const described = await describeReleaseForms(root);
  // A saved portal that cannot be read contributes no layout. Its script still counts when it was
  // read, and the portal itself is counted, so the check says what it did not cover.
  const requirements = described.map((form) => ({
    layoutName: form.layoutName,
    scriptName: form.scriptName
  }));
  const skippedPortals = described.filter((form) => !form.layoutName).length;
  if (!profile || (!requirements.length && !skippedPortals)) return;
  let layouts: string[] | undefined;
  let scripts: string[] | undefined;
  try {
    layouts = await fmClient.listLayouts(profile);
  } catch {
    layouts = undefined;
  }
  try {
    scripts = await fmClient.listScripts(profile);
  } catch {
    scripts = undefined;
  }
  const report = compareAccountScope(requirements, { layouts, scripts }, { skippedPortals });
  const summary = accountScopeSummary(report);
  // The list of what this check cannot tell travels with the message, so the reader does not take
  // the result - an all-clear as much as a warning - for more than it says.
  const cannotTell = report.cannotTell.join(' ');
  if (report.allClear) {
    void vscode.window.showInformationMessage(
      `FileMaker account scope: ${summary} The checked account is the selected connection's account. ${cannotTell}`
    );
    return;
  }
  void vscode.window.showWarningMessage(
    `FileMaker account scope: ${summary} The checked account is the selected connection's account. ${cannotTell}`
  );
}

/** The environment contract as a file to copy from - names and explanations, never values. */
export function deployEnvExample(): string {
  return `# Copy these names into the host's environment and fill them in there. This file is an
# example: keep real values out of this folder, the repository and the browser bundle.
# The Data API root, e.g. https://fm.example.com/fmi/data/vLatest
FMWEB_DATA_API_URL=
FMWEB_DATA_DATABASE=
FMWEB_DATA_USERNAME=
FMWEB_DATA_PASSWORD=
# Optional. Set the same absolute private directory across releases and restarts.
FMWEB_INTAKE_STATE_DIR=
# Optional. Use 1 only for a private network that requires plain HTTP.
FMWEB_ALLOW_INSECURE_DATA_API=
# Optional. New submissions per minute per form. Default: 60.
FMWEB_INTAKE_MAX_PER_MINUTE=
# Optional. Public record reads per minute, per server process. Default: 120.
FMWEB_LIST_MAX_PER_MINUTE=
# The staff sign-in password for /staff/<form>.
FMWEB_STAFF_SECRET=
FMWEB_STAFF_ACCOUNTS=
# Optional. The address each named account signs in with, for sign-in by a one-time code.
FMWEB_STAFF_EMAILS=
# Optional. Set to 1 to offer sign-in by a one-time code. It stays off unless the mail settings are there as well.
FMWEB_STAFF_EMAIL_SIGNIN=
# Optional. Path to workspaces.json (defaults to ../workspaces.json beside portal.meta.json).
FMWEB_WORKSPACES_FILE=
# Optional. Path to intake-embeddings.json (defaults to ../intake-embeddings.json beside portal.meta.json).
FMWEB_INTAKE_EMBEDDINGS_FILE=
FMWEB_MAIL_SMTP_URL=
FMWEB_MAIL_USER=
FMWEB_MAIL_PASSWORD=
FMWEB_MAIL_FROM=
FMWEB_MAIL_CA=
`;
}

/** Explain why explicit generation preserved edited managed files. */
function warnAboutEditedManagedFiles(files: string[] | undefined): void {
  if (!files || files.length === 0) {
    return;
  }
  void vscode.window.showWarningMessage(
    `These generated preview files were edited (or are symbolic links), so they were not updated: ${files.join(', ')}. Preview uses a clean temporary copy. Your edits remain available for manual use.`
  );
}

function extractLayoutIdArg(arg: unknown): string | undefined {
  if (!arg || typeof arg !== 'object' || Array.isArray(arg)) {
    return undefined;
  }

  const raw = (arg as Record<string, unknown>).layoutId;
  return typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : undefined;
}
